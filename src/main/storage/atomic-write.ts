import { randomBytes } from 'node:crypto';
import { open, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { err, ok } from '../../shared/result.ts';
import type { Result } from '../../shared/result.ts';
import type { AppError } from '../../shared/types/errors.ts';

// 原子的な書き込み（詳細設計§8.2。M2-02）：同じフォルダに一時ファイルを作り、書いて `fsync` し、`rename` で置き換える。
// 途中で失敗しても、置き換え先の元のファイルは、そのまま残る。
//
// あえてやらなかったこと：
// - 親フォルダを作ること。`ENOENT` は `IO` で返す。データフォルダの用意は、M2-03 の仕事。
// - 同じパスへの同時の書き込みを、ここで直列にすること。呼ぶ側が、`WriteQueue`（`write-queue.ts`）で直列にする。
//   直列にしなくても、`rename` が原子的なので、置き換え後の中身は、どれか1つの書き込みの、完全な中身になる。
// - フォルダの `fsync` の失敗を、書き込みの失敗にすること。置き換えは済んでいて、電源が落ちて置き換えが戻っても、
//   古い完全な中身が残るだけで、壊れた中身にはならない。
// - 閉じるのが失敗したときに、閉じ直すこと。閉じる呼び出しは、1回だけ。`close` が失敗したあとの、ファイルの状態は、
//   呼び出しの側からは、分からない。
// - 例外のメッセージを、失敗に入れること。Node の例外のメッセージには、パス（利用者名を含む）が入る。

/** 書き込み中の一時ファイル。 */
export interface AtomicFileHandle {
  /** 文字列は UTF-8 で書く。 */
  write(data: string | Uint8Array): Promise<void>;
  /** `fsync`。 */
  sync(): Promise<void>;
  close(): Promise<void>;
}

/** 原子的な書き込みが使う、ファイルの操作。試験が、段階ごとに、失敗を起こせるように、差し替えられる。 */
export interface AtomicFs {
  /** 新しいファイルを作って開く。同じ名前がすでにあれば、失敗する（`wx`）。 */
  createExclusive(path: string): Promise<AtomicFileHandle>;
  rename(from: string, to: string): Promise<void>;
  /** ファイルを消す。なくても、失敗しない。 */
  remove(path: string): Promise<void>;
  /** フォルダを開いて `fsync` し、閉じる。 */
  syncDirectory(path: string): Promise<void>;
}

/** `node:fs/promises` で動く、既定の実装。 */
export const nodeAtomicFs: AtomicFs = {
  async createExclusive(path) {
    const handle = await open(path, 'wx');
    return {
      write: (data) => handle.writeFile(data),
      sync: () => handle.sync(),
      close: () => handle.close(),
    };
  },
  rename: (from, to) => rename(from, to),
  remove: (path) => rm(path, { force: true }),
  async syncDirectory(path) {
    const directory = await open(path, 'r');
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  },
};

/** 一時ファイルの名前に入れる乱数の、バイト数（16進で2倍の桁数になる）。 */
const TEMP_RANDOM_BYTES = 8;

/** Node の例外の `code`（`ENOSPC` など）の形。これ以外は、ログに出さない（パスなどが入るのを避ける）。 */
const ERRNO_CODE_PATTERN = /^[A-Z][A-Z0-9_]*$/;

/** 例外から、`code` の文字列を取り出す。形が合わなければ `UNKNOWN`。データフォルダの読み取りの失敗の分類（M2-03a）も、これを使う。 */
export function errnoCodeOf(error: unknown): string {
  if (typeof error !== 'object' || error === null || !('code' in error)) return 'UNKNOWN';
  const { code } = error;
  return typeof code === 'string' && ERRNO_CODE_PATTERN.test(code) ? code : 'UNKNOWN';
}

/** 例外を、利用者に見せる失敗の種類にする（詳細設計§8.2 の5）。読み取りの失敗にも、同じ対応を使う（M2-03a）。 */
export function appErrorOf(error: unknown): AppError {
  const detail = errnoCodeOf(error);
  switch (detail) {
    case 'ENOSPC':
      return { code: 'DISK_FULL', detail };
    case 'EACCES':
    case 'EPERM':
      return { code: 'PERMISSION_DENIED', detail };
    default:
      return { code: 'IO', detail };
  }
}

/** 一時ファイルの名前の形：`.<名前>.<乱数の16進>.tmp`。桁数は、乱数のバイト数の 2 倍。 */
const TEMP_NAME_PATTERN = new RegExp(`^\\..+\\.[0-9a-f]{${String(TEMP_RANDOM_BYTES * 2)}}\\.tmp$`);

/** 残った一時ファイルの名前か（起動時の回収が使う。詳細設計§8.5）。 */
export function isAtomicTempName(name: string): boolean {
  return TEMP_NAME_PATTERN.test(name);
}

/**
 * ファイルを、原子的に書く。途中で失敗しても、`path` の元のファイルは変わらず、一時ファイルは残らない。
 * `fs` は、試験が差し替える。
 */
export async function writeFileAtomic(
  path: string,
  data: string | Uint8Array,
  fs: AtomicFs = nodeAtomicFs,
): Promise<Result<void, AppError>> {
  const folder = dirname(path);
  const temp = join(
    folder,
    `.${basename(path)}.${randomBytes(TEMP_RANDOM_BYTES).toString('hex')}.tmp`,
  );
  // 作ったあとだけ、消す。作るのが失敗したとき（同じ名前がすでにあった場合も）、その名前のファイルは、自分のものではない
  let created = false;
  // まだ閉じていない、書き込み中のファイル。閉じる呼び出しの前に、空にする（閉じ直さない）
  let writing: AtomicFileHandle | null = null;
  try {
    writing = await fs.createExclusive(temp);
    created = true;
    await writing.write(data);
    await writing.sync();
    const toClose = writing;
    writing = null;
    await toClose.close();
    await fs.rename(temp, path);
  } catch (error) {
    // 後始末の失敗は、元の失敗を隠さないように、捨てる。残った一時ファイルは、起動時の回収（詳細設計§8.5）が消す
    await writing?.close().catch(() => undefined);
    if (created) await fs.remove(temp).catch(() => undefined);
    return err(appErrorOf(error));
  }
  // 置き換えは済んでいる。フォルダの `fsync` の失敗は、書き込みの失敗にしない
  await fs.syncDirectory(folder).catch(() => undefined);
  return ok(undefined);
}
