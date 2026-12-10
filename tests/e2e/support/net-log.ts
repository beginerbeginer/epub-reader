import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from '@playwright/test';

// Chromium の通信の記録（net log）を読む補助。実Electronの試験は、起動引数 `--log-net-log=<ファイル>` で、アプリを起動し、
// 終了したあとに、このファイルを読んで、ブラウザプロセスを含む「アプリ全体」の外向きの要求を数える。
// main の通信の遮断（`webRequest`。詳細設計§7.2）は、画面・本文・遷移の要求だけを見るので、ブラウザプロセスが自分で出す
// 要求（Linux のスペルチェックの辞書の取得など）は、見えない。net log は、ネットワークの層で記録するので、どちらも見える。
//
// 見えるのは、ネットワークの層に出た要求だけ。main の遮断が取り消した要求は、ネットワークの層に届く前に止まるので、
// net log に出ない（`net.fetch`・`session.fetch`・`net.request` のどれも、`ERR_BLOCKED_BY_CLIENT` になり、記録が残らない。
// SP-05 の対照の試験で確かめた）。カスタムプロトコル（`app:`）の応答は、main が作るので、これも出ない。
// だから、外向きの URL が1件でも残れば、それは、遮断を通り抜けて出た要求か、ブラウザプロセスが自分で出した要求。
//
// あえてやらなかったこと：
// - F-10（攻撃用の本）の試験を、net log に置き換えること。M1-05d は、受け口が受けた要求と接続の数まで見ており、足りている。
//   net log は、ふつうの起動と表示で、外向きの要求が0件かを、アプリ全体で確かめるために使う。
// - DNS の名前の問い合わせ（`host`）の確認。要求の URL が0件なら、問い合わせも要らない。足すと、ループバックなど、
//   許してよい名前の一覧を持つことになる。
// - 別のセッション（`session.fromPartition`）を作る製品のコードの検査。遮断は、既定のセッションにだけ掛かる
//   （別のパーティションのセッションから出した要求は、遮断されずに出る。SP-05 の対照の試験で確かめた）。製品は、
//   別のセッションを作らない。作って出した要求は、このファイルの検査（外向きの URL が0件）が、見つける。

/** 外向きの要求とみなさない URL の種類。アプリが自分の中で使うもの。 */
export const ALLOWED_SCHEMES: readonly string[] = ['app:', 'blob:', 'data:', 'devtools:'];

interface NetLogEvent {
  readonly params?: { readonly url?: unknown };
}

/** net log の JSON（`--log-net-log` が書くもの）の、読む部分。 */
interface NetLog {
  readonly events: readonly NetLogEvent[];
}

function isNetLog(value: unknown): value is NetLog {
  return (
    typeof value === 'object' && value !== null && 'events' in value && Array.isArray(value.events)
  );
}

/**
 * net log に記録された要求の URL を、初めて出た順に、重複なしで返す。
 * どの種類のイベントでも、`params.url`（文字列）を持つものを拾う。要求を作った記録と、接続の準備（preconnect）の
 * 記録の両方に URL が付くので、種類を絞ると、片方を見落とす。
 */
export function requestedUrls(netLog: unknown): string[] {
  if (!isNetLog(netLog)) {
    throw new Error(
      'net log の形式が違う：events の配列が無い（記録が、途中で切れたか、別のファイル）',
    );
  }
  const urls = new Set<string>();
  for (const event of netLog.events) {
    const url = event.params?.url;
    if (typeof url === 'string') urls.add(url);
  }
  return [...urls];
}

/** URL の種類（`https:` など）。URL として読めない文字列は、`null`。 */
function schemeOf(url: string): string | null {
  try {
    return new URL(url).protocol;
  } catch {
    return null;
  }
}

/** アプリが自分の中で使う種類（`ALLOWED_SCHEMES`）ではない URL。読めない URL も、外向きとして返す（見落とさない）。 */
export function externalUrls(urls: readonly string[]): string[] {
  return urls.filter((url) => {
    const scheme = schemeOf(url);
    return scheme === null || !ALLOWED_SCHEMES.includes(scheme);
  });
}

/**
 * 開発環境（Linux）だけで起きる、既知の外向きの要求：スペルチェックの辞書を、Chromium のブラウザプロセスが、自分で取りに行く。
 * macOS は、OS のスペルチェックを使うので、取りに行かない。製品は macOS 専用なので、製品の動きではなく、開発環境の差。
 * 宛先・種類・パスの形まで、完全に合うものだけを、既知にする（似た URL は、外向きの要求のままにする）。
 */
const LINUX_SPELLCHECK_DICTIONARY =
  /^https:\/\/redirector\.gvt1\.com\/edgedl\/chrome\/dict\/[a-z0-9_-]+\.bdic$/;

export interface KnownDifferences {
  /** 既知の差（このプラットフォームでだけ起きる、外向きの要求）。 */
  readonly known: string[];
  /** 既知ではない、外向きの要求。0件であるべきもの。 */
  readonly unexpected: string[];
}

/** 外向きの URL を、`platform` の既知の差と、そうでないものに分ける。どちらも、渡した順を保つ。 */
export function splitKnownDifferences(
  urls: readonly string[],
  platform: NodeJS.Platform,
): KnownDifferences {
  const known: string[] = [];
  const unexpected: string[] = [];
  for (const url of urls) {
    const isKnown = platform === 'linux' && LINUX_SPELLCHECK_DICTIONARY.test(url);
    (isKnown ? known : unexpected).push(url);
  }
  return { known, unexpected };
}

/** net log のファイルを読んで、記録された要求の URL を返す。書き終わっていない記録（JSON として読めない）は、例外にする。 */
export async function readRequestedUrls(path: string): Promise<string[]> {
  return requestedUrls(JSON.parse(await readFile(path, 'utf8')) as unknown);
}

/** 記録が書き終わるのを待つ上限（ミリ秒）。アプリを閉じたあと、終了のときに書き終わる。 */
const NET_LOG_WAIT_MS = 10_000;

/**
 * アプリを閉じたあとの net log を読む。記録は、アプリが終了するときに書き終わるので、JSON として読めるまで待つ
 * （待つのは、読めるようになる、という状態。閉じる呼び出しが返った直後は、まだ書き終わっていないことがある）。
 * 上限までに読めなければ、読めなかった理由をつけて、例外にする。
 */
export async function readFinishedNetLog(
  path: string,
  timeoutMs: number = NET_LOG_WAIT_MS,
): Promise<string[]> {
  let urls: string[] = [];
  await expect(async () => {
    urls = await readRequestedUrls(path);
  }, 'net log が、書き終わる').toPass({ timeout: timeoutMs });
  return urls;
}

/** net log の置き場。 */
export interface NetLogFile {
  /** 記録の書き出し先。まだ無い（アプリが作る）。 */
  readonly path: string;
  /** アプリの起動に足す引数（`launchReaderApp({ args })` に渡す）。 */
  readonly args: readonly string[];
}

/** 一時フォルダを消すときの設定。アプリがまだ閉じ切っていないときに備えて、数回やり直す。 */
const REMOVE_OPTIONS = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 } as const;

/**
 * net log の置き場（新しい一時フォルダの中）を作って、試験の本体に渡す。終わると、本体が失敗しても、フォルダを消す。
 * 一時フォルダは、呼ぶたびに別。2つのアプリを同時に動かしても、記録が混ざらない。
 */
export async function withNetLogFile(body: (netLog: NetLogFile) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'reader-netlog-'));
  const path = join(directory, 'net-log.json');
  try {
    await body({ path, args: [`--log-net-log=${path}`] });
  } finally {
    await rm(directory, REMOVE_OPTIONS);
  }
}
