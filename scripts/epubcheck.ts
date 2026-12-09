import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

// EPUBCheck の取得と実行（docs/05 §3.2、docs/10 §6.1・§6.4）。
// 使い方：node scripts/epubcheck.ts [--dir <本のフォルダ>] [--tools <道具のフォルダ>]
//
// 手順：
// 1. このファイルに固定した版の EPUBCheck を、GitHub Releases から取得する。tools/ に展開済みなら、
//    取得しない。
// 2. 取得したものの SHA-256 が、このファイルに固定した値と合うことを確かめてから、展開する。
// 3. 本のフォルダの一覧（manifest.json。tests/fixtures/build/main.ts が書く）にある本を、すべて検査する。
//    正常本（fixtures）は、エラーが0件なら合格。壊した本（controls）は、想定したエラーを報告すれば合格。
//    報告しなければ、検査が何も見ていないのかもしれないので、不合格にする。
// 4. 不合格の本がひとつでもあれば、終了コード 1。
//
// あえてやらなかったこと：
// - curl や Homebrew、npm のパッケージで入れない。取得先は、公式の配布物（GitHub Releases）だけにして、
//   SHA-256 を固定して照合する。Homebrew は macOS にしかなく、CI（Linux）と手順が分かれる。npm の
//   ラッパーは、配布物の出どころと版の追従が、確かめにくい。
// - ZIP の展開を、Node で書かない。システムの unzip に任せる。配布物は SHA-256 で固定してあるので、
//   展開を、既製の道具に任せて足りる。自前で書くと、名前の検査（../ や絶対パス）やリンクの扱いなど、
//   確かめることが増える。
// - 警告を、失敗にしない（--failonwarnings を付けない）。表示だけにする。完了の条件は「エラー0件」で、
//   EPUBCheck の版を上げるたびに、警告が増えて、検査が落ちるのは、この検査の目的から外れる。
// - 標準出力の文面を、読まない。結果は、--json で書かせたファイルから読む。文面の書式は、版で変わる。
// - 古い版のフォルダを、消さない。tools/ は Git に入れないので、要らなくなれば手で消す。消す処理は、
//   指定を誤ったときの被害が大きい。
// - 取得を、やり直さない。一時的な失敗で落ちたら、人が再実行する。勝手に再試行すると、不安定さが
//   見えなくなる。
// - 同時に2つ動かすことを、考えない。排他の制御はしない。
// - CI で、取得したものを、キャッシュしない。取得は数秒で済む。キャッシュは、鍵と中身のずれという、
//   別の失敗を持ち込む。

/** 固定する外部の道具：版、取得先、配布物（zip）の SHA-256。 */
export interface EpubcheckPin {
  readonly version: string;
  readonly url: string;
  readonly sha256: string;
}

/**
 * 固定する EPUBCheck の版。上げるときは、docs/10 §6.4 の手順で、SHA-256 と一緒に変える。
 */
export const EPUBCHECK_VERSION = '5.4.0';

/** 配布物（zip）の取得先。 */
export const EPUBCHECK_URL = `https://github.com/w3c/epubcheck/releases/download/v${EPUBCHECK_VERSION}/epubcheck-${EPUBCHECK_VERSION}.zip`;

/**
 * 配布物（zip）の SHA-256（小文字の16進）。取得したものが、これと合わなければ、展開しない。
 * 値は、公式のリリースページと、別の出どころ（Homebrew の定義など）の両方と突き合わせて決める。
 */
export const EPUBCHECK_SHA256 = '33350c61038e71dfb3d45a76aed04bf5481e6d5500cb780f6e98db8bbd15a28c';

export const EPUBCHECK_PIN: EpubcheckPin = {
  version: EPUBCHECK_VERSION,
  url: EPUBCHECK_URL,
  sha256: EPUBCHECK_SHA256,
};

/** 道具を置く場所：リポジトリの tools/（Git に入れない）。 */
export const DEFAULT_TOOLS_DIRECTORY = resolve(import.meta.dirname, '..', 'tools');

/**
 * 検査する本が入っている場所：リポジトリの tests/fixtures/generated/。
 * 生成の入り口（tests/fixtures/build/main.ts）の出力先の既定と同じ。この試験が、同じであることを確かめる。
 * その入り口を import しないのは、検査が、生成の中身（F-03 の組み立てなど）に依存しないため。
 */
export const DEFAULT_FIXTURES_DIRECTORY = resolve(
  import.meta.dirname,
  '..',
  'tests',
  'fixtures',
  'generated',
);

const MANIFEST_NAME = 'manifest.json';

/** 展開したフォルダの中の、EPUBCheck の本体。 */
const JAR_NAME = 'epubcheck.jar';

/** 取得と、外部コマンドの実行を、待つ長さの上限。止まったままにならないようにする。 */
const FETCH_TIMEOUT_MS = 5 * 60 * 1000;
const COMMAND_TIMEOUT_MS = 5 * 60 * 1000;

/** 一覧に書かれる、本のファイル名として許す形：フォルダを含まず、先頭が英数字。 */
const SAFE_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9.-]*$/;

// ---------------------------------------------------------------------------------------------
// 外部コマンド
// ---------------------------------------------------------------------------------------------

/** 外部コマンドの結果。動かせなかったときは、error に入る（終了コードは null）。 */
export interface CommandResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly error: Error | undefined;
}

/** 外部コマンドを動かす部品。試験では、偽の部品に差し替える。 */
export type RunCommand = (command: string, args: readonly string[]) => CommandResult;

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/**
 * 外部コマンドを、同期で動かす。入力は与えない（標準入力は、すぐに閉じられるので、確認の入力を
 * 待って止まることはない）。動かせなかったとき（コマンドがない、時間切れ）は、例外にせず、
 * error に入れて返す。
 */
export function runCommand(
  command: string,
  args: readonly string[],
  timeoutMs: number = COMMAND_TIMEOUT_MS,
): CommandResult {
  const result = spawnSync(command, [...args], {
    encoding: 'utf8',
    timeout: timeoutMs,
  });
  // 動かせなかったとき、標準出力と標準エラーは、型の上では文字列だが、実際は null になる
  return {
    status: result.status,
    stdout: textOf(result.stdout),
    stderr: textOf(result.stderr),
    error: result.error,
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 失敗の理由。原因（cause）があれば、続けて示す（fetch は、通信の失敗の詳しい理由を、原因に入れる）。 */
function reason(error: unknown): string {
  const cause =
    error instanceof Error && error.cause instanceof Error ? `：${error.cause.message}` : '';
  return `${messageOf(error)}${cause}`;
}

/** 動かせなかった外部コマンドの、利用者向けの例外。 */
function launchFailure(command: string, hint: string, error: Error): Error {
  if ('code' in error && error.code === 'ENOENT') {
    return new Error(`${command} が見つかりません。${hint}`);
  }
  return new Error(`${command} を動かせませんでした：${error.message}`);
}

/** 失敗したコマンドの出力（標準エラーを先に、なければ標準出力）。 */
function outputOf(result: CommandResult): string {
  return [result.stderr, result.stdout]
    .map((text) => text.trim())
    .filter((text) => text !== '')
    .join('\n');
}

// ---------------------------------------------------------------------------------------------
// 取得と SHA-256
// ---------------------------------------------------------------------------------------------

/** 取得して、本文のバイト列を返す。転送（リダイレクト）はたどる。成功でない応答や、通信の失敗は、例外にする。 */
export async function fetchArchive(
  url: string,
  timeoutMs: number = FETCH_TIMEOUT_MS,
): Promise<Uint8Array> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) {
      throw new Error(`HTTP ${String(response.status)}`);
    }
    return new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    throw new Error(`取得に失敗しました：${url}（${reason(error)}）`, { cause: error });
  }
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** 取得したものの SHA-256 が、固定した値と合わなければ、例外にする。大文字小文字も、区別する。 */
export function verifySha256(bytes: Uint8Array, expected: string): void {
  const actual = sha256Hex(bytes);
  if (actual !== expected) {
    throw new Error(
      `SHA-256が合いません。固定した値：${expected}、取得したものの値：${actual}。` +
        '配布物がすり替えられたか、固定した値が間違っています（docs/10 §7）',
    );
  }
}

// ---------------------------------------------------------------------------------------------
// 取得 → 照合 → 展開
// ---------------------------------------------------------------------------------------------

export interface EnsureOptions {
  /** 道具を置くフォルダ。展開先は、この下の epubcheck-<版>/。 */
  readonly toolsDirectory: string;
  readonly fetchArchive: (url: string) => Promise<Uint8Array>;
  readonly run: RunCommand;
  /** 固定する版・取得先・SHA-256。省けば、このファイルに固定した値。 */
  readonly pin?: EpubcheckPin;
}

export interface Installed {
  /** epubcheck.jar の場所。 */
  readonly jar: string;
  /** 今回、取得して展開したか（すでに展開済みなら false）。 */
  readonly downloaded: boolean;
}

/**
 * EPUBCheck を、使える状態にする。展開済みなら、何もしない。
 * なければ、取得し、SHA-256 を照合し、作業用のフォルダ（道具のフォルダの中）に展開してから、
 * 所定の場所へ移す。途中で失敗しても、所定の場所には、半端なものを残さない。
 */
export async function ensureEpubcheck(options: EnsureOptions): Promise<Installed> {
  const { toolsDirectory, run, pin = EPUBCHECK_PIN } = options;
  const installDirectory = join(toolsDirectory, `epubcheck-${pin.version}`);
  const jar = join(installDirectory, JAR_NAME);
  if (existsSync(jar)) {
    return { jar, downloaded: false };
  }

  const archive = await options.fetchArchive(pin.url);
  verifySha256(archive, pin.sha256);

  mkdirSync(toolsDirectory, { recursive: true });
  const work = mkdtempSync(join(toolsDirectory, '.work-'));
  try {
    const zipFile = join(work, 'epubcheck.zip');
    const extracted = join(work, 'extracted');
    writeFileSync(zipFile, archive);

    const result = run('unzip', ['-q', zipFile, '-d', extracted]);
    if (result.error !== undefined) {
      throw launchFailure('unzip', 'unzip を入れて、PATH を通してください', result.error);
    }
    if (result.status !== 0) {
      throw new Error(
        `EPUBCheck の展開に失敗しました（unzip の終了コード ${String(result.status)}）：${outputOf(result)}`,
      );
    }

    const folder = join(extracted, `epubcheck-${pin.version}`);
    if (!existsSync(join(folder, JAR_NAME))) {
      throw new Error(
        `展開した構成が想定と違います：epubcheck-${pin.version}/${JAR_NAME} がありません`,
      );
    }
    // 途中で壊れた展開先（jar がない）が残っていれば、先に消す。移す先が空でないと、移せない
    rmSync(installDirectory, { recursive: true, force: true });
    renameSync(folder, installDirectory);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return { jar, downloaded: true };
}

// ---------------------------------------------------------------------------------------------
// レポートの解釈
// ---------------------------------------------------------------------------------------------

export interface ReportLocation {
  readonly path: string;
  /** 行。不明なら -1。 */
  readonly line: number;
  /** 列。不明なら -1。 */
  readonly column: number;
}

export interface ReportMessage {
  /** EPUBCheck のメッセージID（`PKG-006` など）。 */
  readonly id: string;
  /** FATAL、ERROR、WARNING、INFO、USAGE、SUPPRESSED のどれか。 */
  readonly severity: string;
  readonly message: string;
  readonly locations: readonly ReportLocation[];
}

export interface Report {
  readonly fatal: number;
  readonly errors: number;
  readonly warnings: number;
  readonly messages: readonly ReportMessage[];
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function reportShape(what: string): Error {
  return new Error(`レポートの形が想定と違います：${what}`);
}

function reportCount(checker: JsonObject, key: string): number {
  const value = checker[key];
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw reportShape(`checker.${key} が、0以上の整数ではありません`);
  }
  return value;
}

function reportText(source: JsonObject, key: string): string {
  const value = source[key];
  if (typeof value !== 'string') {
    throw reportShape(`messages[].${key} が、文字列ではありません`);
  }
  return value;
}

function parseLocation(value: unknown): ReportLocation {
  if (!isObject(value)) {
    throw reportShape('messages[].locations[] が、オブジェクトではありません');
  }
  return {
    path: typeof value.path === 'string' ? value.path : '',
    line: typeof value.line === 'number' ? value.line : -1,
    column: typeof value.column === 'number' ? value.column : -1,
  };
}

function parseMessage(value: unknown): ReportMessage {
  if (!isObject(value)) {
    throw reportShape('messages[] が、オブジェクトではありません');
  }
  const locations = value.locations ?? [];
  if (!Array.isArray(locations)) {
    throw reportShape('messages[].locations が、配列ではありません');
  }
  return {
    id: reportText(value, 'ID'),
    severity: reportText(value, 'severity'),
    message: reportText(value, 'message'),
    locations: locations.map((location: unknown) => parseLocation(location)),
  };
}

/**
 * EPUBCheck の --json のレポートを読む。使う項目（件数とメッセージ）だけを、取り出す。
 * 形が想定と違えば、例外にする。読めないレポートを、エラー0件と見なして、合格にしてはならない。
 */
export function parseReport(value: unknown): Report {
  if (!isObject(value)) {
    throw reportShape('全体が、オブジェクトではありません');
  }
  const { checker, messages } = value;
  if (!isObject(checker)) {
    throw reportShape('checker が、オブジェクトではありません');
  }
  if (!Array.isArray(messages)) {
    throw reportShape('messages が、配列ではありません');
  }
  return {
    fatal: reportCount(checker, 'nFatal'),
    errors: reportCount(checker, 'nError'),
    warnings: reportCount(checker, 'nWarning'),
    messages: messages.map((message: unknown) => parseMessage(message)),
  };
}

/** 重大度が、挙げた名前のどれかか。文字の大きさは、区別しない。 */
function severityIs(message: ReportMessage, ...names: string[]): boolean {
  return names.includes(message.severity.toUpperCase());
}

/** エラーや致命的なエラーとして報告されたメッセージ。出てきた順。 */
export function errorMessages(report: Report): ReportMessage[] {
  return report.messages.filter((message) => severityIs(message, 'ERROR', 'FATAL'));
}

/**
 * エラーがあるか。件数にも、メッセージにも、見る。どちらかにあれば「あり」とする。
 * 食い違ったときは、厳しいほうに倒す（エラーを見逃して、合格にしない）。
 */
export function hasErrors(report: Report): boolean {
  return report.fatal > 0 || report.errors > 0 || errorMessages(report).length > 0;
}

// ---------------------------------------------------------------------------------------------
// 1冊の検査
// ---------------------------------------------------------------------------------------------

/** 実行コマンドの引数：java -jar <jar> <EPUB> --json <レポート>。 */
export function javaArguments(jar: string, epub: string, reportFile: string): string[] {
  return ['-jar', jar, epub, '--json', reportFile];
}

export interface CheckOutcome {
  /** 終了コードが 0 で、レポートにエラーがない。 */
  readonly passed: boolean;
  readonly exitStatus: number | null;
  readonly report: Report;
}

/**
 * 1冊を、EPUBCheck で検査する。レポートは、使い捨てのフォルダに書かせて、終わったら消す。
 * java を動かせない、レポートが書かれない・読めないときは、例外にする（エラーの報告とは区別する）。
 */
export function checkEpub(options: {
  readonly jar: string;
  readonly epub: string;
  readonly run: RunCommand;
}): CheckOutcome {
  const directory = mkdtempSync(join(tmpdir(), 'epubcheck-'));
  try {
    const reportFile = join(directory, 'report.json');
    const result = options.run('java', javaArguments(options.jar, options.epub, reportFile));
    if (result.error !== undefined) {
      throw launchFailure('java', 'Java を入れて、PATH を通してください', result.error);
    }
    if (!existsSync(reportFile)) {
      throw new Error(
        `EPUBCheck がレポートを書きませんでした（終了コード ${String(result.status)}）：${outputOf(result)}`,
      );
    }
    let value: unknown;
    try {
      value = JSON.parse(readFileSync(reportFile, 'utf8'));
    } catch (error) {
      throw new Error(`レポートが JSON として読めません：${reason(error)}`, { cause: error });
    }
    const report = parseReport(value);
    return {
      passed: result.status === 0 && !hasErrors(report),
      exitStatus: result.status,
      report,
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------------------------
// 一覧（manifest.json）
// ---------------------------------------------------------------------------------------------

export interface ManifestBook {
  readonly id: string;
  readonly epub: string;
}

export interface ManifestControl extends ManifestBook {
  /** 何を壊したか。 */
  readonly defect: string;
  /** 報告されるはずのエラーのID。 */
  readonly expectedErrorId: string;
}

export interface ParsedManifest {
  readonly fixtures: readonly ManifestBook[];
  readonly controls: readonly ManifestControl[];
}

function manifestShape(what: string): Error {
  return new Error(`一覧（${MANIFEST_NAME}）の形が想定と違います：${what}`);
}

function manifestText(source: unknown, key: string, where: string): string {
  const value = isObject(source) ? source[key] : undefined;
  if (typeof value !== 'string' || value === '') {
    throw manifestShape(`${where}[].${key} が、空でない文字列ではありません`);
  }
  return value;
}

function manifestEpub(source: unknown, where: string): string {
  const name = manifestText(source, 'epub', where);
  if (!SAFE_FILE_NAME.test(name)) {
    throw manifestShape(`${where}[].epub が、フォルダを含まないファイル名ではありません：${name}`);
  }
  return name;
}

function manifestList(value: JsonObject, key: string): unknown[] {
  const list = value[key];
  if (!Array.isArray(list)) {
    throw manifestShape(`${key} が、配列ではありません`);
  }
  if (list.length === 0) {
    // 空の一覧を合格にすると、何も検査しないまま「すべて合格」と出る。壊した本がなければ、検査が
    // 何かを見ているかを、確かめられない
    throw manifestShape(`${key} が、空です`);
  }
  return list as unknown[];
}

/** 一覧を読む。正常本と壊した本は、どちらも1冊以上が要る。ファイル名は、フォルダを含まない名前だけ。 */
export function parseManifest(value: unknown): ParsedManifest {
  if (!isObject(value)) {
    throw manifestShape('全体が、オブジェクトではありません');
  }
  return {
    fixtures: manifestList(value, 'fixtures').map((entry) => ({
      id: manifestText(entry, 'id', 'fixtures'),
      epub: manifestEpub(entry, 'fixtures'),
    })),
    controls: manifestList(value, 'controls').map((entry) => ({
      id: manifestText(entry, 'id', 'controls'),
      epub: manifestEpub(entry, 'controls'),
      defect: manifestText(entry, 'defect', 'controls'),
      expectedErrorId: manifestText(entry, 'expectedErrorId', 'controls'),
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// 一覧の本の検査と、結果の文面
// ---------------------------------------------------------------------------------------------

/** 1冊の結果。 */
export interface Verdict {
  readonly id: string;
  /** 想定どおりか。正常本ならエラー0件、壊した本なら想定したエラーの報告。 */
  readonly ok: boolean;
  /** 出力する行。先頭が見出し、続きが詳細。 */
  readonly lines: readonly string[];
}

function whereOf(message: ReportMessage): string {
  const first = message.locations[0];
  if (first === undefined || first.path === '') {
    return '';
  }
  // 行は1から数える。EPUBCheck は、行がわからないとき -1 を返す
  return first.line > 0 ? `${first.path}:${String(first.line)}` : first.path;
}

function describeMessage(message: ReportMessage): string {
  const where = whereOf(message);
  return `    ${message.severity} ${message.id}${where === '' ? '' : ` ${where}`}：${message.message}`;
}

function warningMessages(report: Report): ReportMessage[] {
  return report.messages.filter((message) => severityIs(message, 'WARNING'));
}

function fixtureVerdict(id: string, outcome: CheckOutcome): Verdict {
  const { report } = outcome;
  const mark = outcome.passed ? '✔' : '✘';
  const lines = [
    `${mark} ${id}：エラー ${String(report.fatal + report.errors)}、警告 ${String(report.warnings)}`,
    ...errorMessages(report).map(describeMessage),
    ...warningMessages(report).map(describeMessage),
  ];
  if (!outcome.passed && !hasErrors(report)) {
    lines.push(
      `    レポートにエラーはありませんが、終了コードが 0 ではありません（${String(outcome.exitStatus)}）`,
    );
  }
  return { id, ok: outcome.passed, lines };
}

function controlVerdict(control: ManifestControl, outcome: CheckOutcome): Verdict {
  const reported = [...new Set(errorMessages(outcome.report).map((message) => message.id))];
  const label = `${control.id}（壊した本）`;
  const ok = reported.includes(control.expectedErrorId);
  if (ok) {
    return {
      id: control.id,
      ok,
      lines: [`✔ ${label}：想定どおり ${control.expectedErrorId} を報告した（${control.defect}）`],
    };
  }
  const lines =
    reported.length === 0
      ? [
          `✘ ${label}：エラーを報告しなかった。検査が、何も見ていないかもしれない` +
            `（想定したエラー：${control.expectedErrorId}。${control.defect}）`,
        ]
      : [
          `✘ ${label}：想定したエラー ${control.expectedErrorId} が報告されなかった（${control.defect}）`,
          `    報告されたエラー：${reported.join('、')}`,
        ];
  return { id: control.id, ok, lines };
}

function epubPath(directory: string, name: string): string {
  const path = join(directory, name);
  if (!existsSync(path)) {
    throw new Error(
      `本のファイルがありません：${path}（先に node tests/fixtures/build/main.ts で生成してください）`,
    );
  }
  return path;
}

/**
 * 一覧の本を、すべて検査する。正常本、壊した本の順。
 * 本のファイルがない、java を動かせない、レポートを読めないときは、その時点で例外にする。
 */
export function verifyManifest(options: {
  readonly directory: string;
  readonly manifest: ParsedManifest;
  readonly jar: string;
  readonly run: RunCommand;
}): Verdict[] {
  const { directory, manifest, jar, run } = options;
  const verdicts: Verdict[] = [];
  for (const book of manifest.fixtures) {
    const outcome = checkEpub({ jar, epub: epubPath(directory, book.epub), run });
    verdicts.push(fixtureVerdict(book.id, outcome));
  }
  for (const control of manifest.controls) {
    const outcome = checkEpub({ jar, epub: epubPath(directory, control.epub), run });
    verdicts.push(controlVerdict(control, outcome));
  }
  return verdicts;
}

// ---------------------------------------------------------------------------------------------
// コマンド
// ---------------------------------------------------------------------------------------------

/** 外の世界との接点。試験では、偽の部品に差し替える。 */
export interface Environment {
  readonly fetchArchive: (url: string) => Promise<Uint8Array>;
  readonly run: RunCommand;
  /** 取得する EPUBCheck の、版・取得先・SHA-256。 */
  readonly pin: EpubcheckPin;
  readonly log: (message: string) => void;
  readonly error: (message: string) => void;
}

export interface Options {
  readonly directory: string;
  readonly toolsDirectory: string;
}

/** 引数を読む。知らない引数や余分な引数は、例外にする（黙って既定の場所を使わない）。 */
export function parseOptions(args: readonly string[]): Options {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: { dir: { type: 'string' }, tools: { type: 'string' } },
  });
  if (positionals.length > 0) {
    throw new Error(
      `余分な引数があります：${positionals.join(' ')}（指定できるのは --dir <本のフォルダ> と --tools <道具のフォルダ> だけです）`,
    );
  }
  return {
    directory: values.dir === undefined ? DEFAULT_FIXTURES_DIRECTORY : resolve(values.dir),
    toolsDirectory: values.tools === undefined ? DEFAULT_TOOLS_DIRECTORY : resolve(values.tools),
  };
}

function readManifest(directory: string): ParsedManifest {
  const path = join(directory, MANIFEST_NAME);
  if (!existsSync(path)) {
    throw new Error(
      `一覧（${path}）がありません。先に node tests/fixtures/build/main.ts で本を生成してください`,
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`一覧（${path}）が JSON として読めません：${reason(error)}`, { cause: error });
  }
  return parseManifest(value);
}

/** 本物の接点：ネットワーク、外部コマンド、このファイルに固定した EPUBCheck、標準出力・標準エラー。 */
export const REAL_ENVIRONMENT: Environment = {
  fetchArchive,
  run: runCommand,
  pin: EPUBCHECK_PIN,
  log: (message) => {
    console.log(message);
  },
  error: (message) => {
    console.error(message);
  },
};

/** 終了コードを返す：すべて想定どおりなら 0、そうでなければ 1。 */
export async function main(
  args: readonly string[],
  environment: Environment = REAL_ENVIRONMENT,
): Promise<number> {
  try {
    const options = parseOptions(args);
    const manifest = readManifest(options.directory);

    const installed = await ensureEpubcheck({
      toolsDirectory: options.toolsDirectory,
      fetchArchive: environment.fetchArchive,
      run: environment.run,
      pin: environment.pin,
    });
    const { version } = environment.pin;
    environment.log(
      installed.downloaded
        ? `EPUBCheck ${version} を取得して、展開しました：${installed.jar}`
        : `EPUBCheck ${version}：${installed.jar}`,
    );

    const verdicts = verifyManifest({
      directory: options.directory,
      manifest,
      jar: installed.jar,
      run: environment.run,
    });
    for (const verdict of verdicts) {
      for (const line of verdict.lines) {
        environment.log(line);
      }
    }

    const failed = verdicts.filter((verdict) => !verdict.ok);
    if (failed.length > 0) {
      environment.error(
        `エラー：想定と違う本があります：${failed.map((verdict) => verdict.id).join('、')}`,
      );
      return 1;
    }
    environment.log(
      `すべて想定どおりでした（正常本 ${String(manifest.fixtures.length)} 冊、壊した本 ${String(manifest.controls.length)} 冊）`,
    );
    return 0;
  } catch (error) {
    environment.error(`エラー：${messageOf(error)}`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
