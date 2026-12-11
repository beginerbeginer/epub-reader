import { open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';

// ZIP を読むための入力（詳細設計§9.5。M2-07b）。
// ZIP の読み手（epub-zip.ts）が必要とするのは、位置を指定して読むことと、閉じることだけ。ファイルを読む部分を
// この形に分けるので、読み手の試験は、読み出しの失敗や、閉じた回数を、偽の入力で確かめられる。
//
// あえてやらなかったこと：
// - ファイルをまるごとメモリに読むこと。取り込みの上限は 200 MiB（`IMPORT_MAX_FILE_BYTES`）で、読むのは
//   `container.xml`・OPF・表紙など、ごく一部。必要な所だけを、位置を指定して読む。
// - `Blob`（`fs.openAsBlob`）を通して読むこと。読み出しの失敗が、読み手に、判定の理由と区別できる形で
//   届くか、はっきりしない。
// - 通常のファイルかどうかの検査。入力は、取り込みが作った作業コピー（M2-08）で、通常のファイル。
//   ディレクトリを渡されても、最初の読み出しが、`EISDIR` の例外で失敗する。
// - 要求どおりの大きさの領域を、先に用意すること。ZIP の終端の記録は、中央ディレクトリの大きさに、巨大な
//   嘘の値（4 GiB 近く）を書けて、ZIP の読み手は、その大きさで読もうとする。ファイルの終わりまでに
//   切り詰めてから用意するので、嘘の値で、メモリを使い切らされない。

/** ZIP を読むための入力（位置を指定して読む）。 */
export interface ZipSource {
  /** ファイルの大きさ（バイト）。 */
  readonly size: number;
  /**
   * `offset` から `length` バイトを読む。ファイルの終わりを超える分は返さない（短くなる。終わりより後ろなら空）。
   * 読めなければ、例外を投げる（入出力の失敗。判定の理由にはしない）。
   */
  readonly readAt: (offset: number, length: number) => Promise<Uint8Array>;
  /** ファイルを閉じる。何度呼んでも、閉じるのは 1 回だけ。 */
  readonly close: () => Promise<void>;
}

/** 読み出し先の `ZipSource` を、開いたファイルから作る。 */
function sourceOf(handle: FileHandle, size: number): ZipSource {
  let closing: Promise<void> | undefined;
  return {
    size,
    readAt: async (offset, length) => {
      const wanted = Math.max(0, Math.min(length, size - offset));
      const buffer = new Uint8Array(wanted);
      let filled = 0;
      while (filled < wanted) {
        // 位置を明示して読む（ファイルの現在位置に頼らない）。同時に読んでも、互いに邪魔しない
        const { bytesRead } = await handle.read(buffer, filled, wanted - filled, offset + filled);
        if (bytesRead === 0) {
          break;
        }
        filled += bytesRead;
      }
      return filled === wanted ? buffer : buffer.subarray(0, filled);
    },
    close: () => {
      closing ??= handle.close();
      return closing;
    },
  };
}

/** ファイルを読み取り専用で開き、`ZipSource` にする。開けなければ、例外（`ENOENT` など）を投げる。 */
export async function openFileSource(path: string): Promise<ZipSource> {
  const handle = await open(path, 'r');
  let source: ZipSource | undefined;
  try {
    const { size } = await handle.stat();
    source = sourceOf(handle, size);
    return source;
  } finally {
    // 大きさを調べるのに失敗したときだけ、ここで閉じる（呼ぶ側は、`ZipSource` を受け取れないので、閉じられない）
    if (source === undefined) {
      await handle.close();
    }
  }
}
