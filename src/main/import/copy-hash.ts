import { createHash, randomBytes } from 'node:crypto';
import { mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import { IMPORT_COPY_CHUNK_BYTES, IMPORT_MAX_FILE_BYTES } from '../../shared/constants.ts';
import { err, ok } from '../../shared/result.ts';
import type { Result } from '../../shared/result.ts';
import { parseBookId } from '../../shared/types/ids.ts';
import type { BookId } from '../../shared/types/ids.ts';
import { appErrorOf, nodeAtomicFs } from '../storage/atomic-write.ts';
import type { AtomicFileHandle, AtomicFs } from '../storage/atomic-write.ts';

// 作業領域へのコピーと SHA-256（詳細設計§9.4.1。M2-08a）：選んだファイルを、作業領域へ、読んでは書くを繰り返してコピーし、
// 同じ読み出しの結果から、SHA-256 を計算する。ハッシュに加えたバイト列と、書いたバイト列が、同じ 1 回の読み出しの結果なので、
// 元のファイルが途中で書き換わっても、ID（SHA-256）と保存した本体が食い違わない。
//
// あえてやらなかったこと：
// - `fs.copyFile` や `pipeline(createReadStream, ハッシュ, createWriteStream)`：前者は、コピーと同時にハッシュを計算できない。
//   どちらも、失敗が、元の読み取りか、作業領域の書き込みかを、分けられない。失敗の対応は、場所で変わる（下の 2 つの関数）。
// - 元を読んでハッシュを計算してから、もう一度読んでコピーすること：2 回の読み出しの間に、ファイルが変わると、ID と本体が食い違う。
// - 書いたあとの読み返しによる確認：同じバイト列を書いて `fsync` している。読み返しは、読み込みを倍にするだけ。
// - 元のファイルの名前を、作業コピーの名前に使うこと：名前は、長さも文字も自由で、重なることもある。
// - 同じ名前がすでにあるとき（`EEXIST`）の、名前の作り直し：64 ビットの乱数が重なることは、起きない。§8.2 と同じ。
// - 開く前の `stat` で、開くと待ち続ける特殊なファイル（名前つきパイプなど）を除くこと：選ぶのは、利用者が選んだ、通常のファイルかフォルダ。
// - コピーの進み具合の通知・取消、シンボリックリンクをたどらないこと（Finder が、リンクの先のファイルを示す）。

/** 作業コピーの名前に入れる乱数のバイト数（16 進で 2 倍の桁数になる）。 */
const NAME_RANDOM_BYTES = 8;

/** 作業コピーの拡張子。 */
const WORK_FILE_EXTENSION = '.epub';

/** 開いた元のファイル（順に読む）。 */
export interface CopyInput {
  /** 通常のファイルか（フォルダ・特殊なファイルは偽）。 */
  readonly isFile: boolean;
  /** 開いたときの大きさ（バイト）。 */
  readonly size: number;
  /** 先頭から順に、`buffer` へ読む。読んだバイト数を返す。ファイルの終わりでは 0。 */
  readonly read: (buffer: Uint8Array) => Promise<number>;
  readonly close: () => Promise<void>;
}

/** コピーが使う、ファイルの操作。試験が、段階ごとに失敗を起こせるように、差し替えられる。 */
export interface CopyFs {
  /** 元のファイルを、読み取り専用で開く。開けなければ、例外。 */
  readonly openInput: (path: string) => Promise<CopyInput>;
  /** フォルダを（なければ、入れ子でも）作る。 */
  readonly makeDirectory: (path: string) => Promise<void>;
  /** 新しいファイルを作って開く。同じ名前がすでにあれば、失敗する。 */
  readonly createExclusive: AtomicFs['createExclusive'];
  /** ファイルを消す。なくても、失敗しない。 */
  readonly remove: AtomicFs['remove'];
}

export interface CopyOptions {
  /** 既定は `nodeCopyFs`。 */
  readonly fs?: CopyFs;
  /** 既定は §13 の `IMPORT_MAX_FILE_BYTES`。 */
  readonly maxBytes?: number;
  /** 既定は §13 の `IMPORT_COPY_CHUNK_BYTES`。 */
  readonly chunkBytes?: number;
  /** 作業コピーの名前の乱数。既定は `crypto.randomBytes`。 */
  readonly randomBytes?: (size: number) => Uint8Array;
}

export interface CopiedEpub {
  /** 作業コピーのパス（作業領域の直下）。 */
  readonly workPath: string;
  /** 作業コピーのバイト列の SHA-256（小文字の 16 進 64 桁）。 */
  readonly bookId: BookId;
  /** 作業コピーの大きさ（バイト）。 */
  readonly size: number;
}

export type CopyFailure = 'NOT_EPUB' | 'CORRUPT' | 'TOO_LARGE' | 'DISK_FULL' | 'PERMISSION_DENIED';

/** `node:fs/promises` で動く、既定の実装。 */
export const nodeCopyFs: CopyFs = {
  async openInput(path) {
    const handle = await open(path, 'r');
    try {
      const stats = await handle.stat();
      return {
        isFile: stats.isFile(),
        size: stats.size,
        // 位置に `null` を渡すと、ファイルの現在の位置から読む（順に読む）
        read: async (buffer) => (await handle.read(buffer, 0, buffer.length, null)).bytesRead,
        close: () => handle.close(),
      };
    } catch (error) {
      await handle.close();
      throw error;
    }
  },
  makeDirectory: async (path) => {
    await mkdir(path, { recursive: true });
  },
  createExclusive: (path) => nodeAtomicFs.createExclusive(path),
  remove: (path) => nodeAtomicFs.remove(path),
};

/** 元のファイルの読み取りの失敗を、理由にする。権限だけが、はっきりした理由で、ほかは「読み取れない」。 */
function readFailureOf(error: unknown): CopyFailure {
  return appErrorOf(error).code === 'PERMISSION_DENIED' ? 'PERMISSION_DENIED' : 'CORRUPT';
}

/**
 * 作業領域の書き込みの失敗を、理由にする。容量と権限だけが理由になる。それ以外は、選んだファイルのせいではなく、
 * データフォルダの異常なので、例外のまま投げる。
 */
function writeFailureOf(error: unknown): CopyFailure {
  const { code } = appErrorOf(error);
  if (code === 'DISK_FULL') return 'DISK_FULL';
  if (code === 'PERMISSION_DENIED') return 'PERMISSION_DENIED';
  throw error;
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * `sourcePath` を、`workDir`（作業領域）へコピーしながら、SHA-256 を計算する。失敗したときは、途中の作業コピーを消す。
 * 元のファイルには、触らない（読むだけ）。
 */
export async function copyToWorkArea(
  sourcePath: string,
  workDir: string,
  options: CopyOptions = {},
): Promise<Result<CopiedEpub, CopyFailure>> {
  const fs = options.fs ?? nodeCopyFs;
  const maxBytes = options.maxBytes ?? IMPORT_MAX_FILE_BYTES;
  const chunkBytes = options.chunkBytes ?? IMPORT_COPY_CHUNK_BYTES;
  const newRandom = options.randomBytes ?? randomBytes;

  let input: CopyInput;
  try {
    input = await fs.openInput(sourcePath);
  } catch (error) {
    return err(readFailureOf(error));
  }

  // 作ったあとだけ、消す。作るのが失敗したとき（同じ名前がすでにあった場合も）、その名前のファイルは、自分のものではない
  let createdPath: string | null = null;
  // まだ閉じていない、書き込み中のファイル。閉じる呼び出しの前に、空にする（閉じ直さない）
  let writing: AtomicFileHandle | null = null;
  let succeeded = false;
  try {
    if (!input.isFile) return err('NOT_EPUB');
    if (input.size > maxBytes) return err('TOO_LARGE');

    const workPath = join(workDir, `${hex(newRandom(NAME_RANDOM_BYTES))}${WORK_FILE_EXTENSION}`);
    try {
      await fs.makeDirectory(workDir);
      writing = await fs.createExclusive(workPath);
      createdPath = workPath;
    } catch (error) {
      return err(writeFailureOf(error));
    }

    const hash = createHash('sha256');
    const buffer = new Uint8Array(chunkBytes);
    let total = 0;
    for (;;) {
      let bytesRead: number;
      try {
        bytesRead = await input.read(buffer);
      } catch (error) {
        return err(readFailureOf(error));
      }
      if (bytesRead === 0) break;
      total += bytesRead;
      // 開いたあとに大きくなったファイルを、上限を超えたところで止める
      if (total > maxBytes) return err('TOO_LARGE');
      const chunk = buffer.subarray(0, bytesRead);
      hash.update(chunk);
      try {
        await writing.write(chunk);
      } catch (error) {
        return err(writeFailureOf(error));
      }
    }

    try {
      await writing.sync();
      const toClose = writing;
      writing = null;
      await toClose.close();
    } catch (error) {
      return err(writeFailureOf(error));
    }

    const bookId = parseBookId(hash.digest('hex'));
    // 起きない：SHA-256 の 16 進は、必ず `BookId` の形（小文字の 64 桁）になる
    if (!bookId.ok) throw new Error('SHA-256 の 16 進が BookId の形に合わない');
    succeeded = true;
    return ok({ workPath, bookId: bookId.value, size: total });
  } finally {
    // 後始末の失敗は、元の結果（失敗の理由や例外）を隠さないように、捨てる。残った作業コピーは、起動時の回収（§8.5）が消す
    await input.close().catch(() => undefined);
    await writing?.close().catch(() => undefined);
    if (!succeeded && createdPath !== null) await fs.remove(createdPath).catch(() => undefined);
  }
}
