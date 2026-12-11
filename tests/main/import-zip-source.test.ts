import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openFileSource } from '../../src/main/import/zip-source.ts';
import { openFdCount } from './support/open-fds.ts';

// ZIP を読むための入力のうち、本物のファイルを読むもの（詳細設計§9.5。M2-07b）。
// 一時フォルダに、実際のファイルを作って確かめる。ZIP としての読み方は、import-epub-zip.test.ts が確かめる。
//
// あえてやらなかったこと：
// - `read` が、要求より短く返したときの、続きを読むループの試験。ふつうのファイルは、終わりまで、
//   要求した分を 1 回で返す。短く返す状況を、本物のファイルでは起こせず、`fs` の差し替えは、本体に
//   差し替えの口を増やす。ループを消しても、ふつうのファイルでは結果が変わらないので、
//   ミューテーション解析では、未検出として報告する。
// - 開いた直後の `fstat` の失敗（記述子を閉じて投げ直す枝）の試験。本物のファイルでは、起こせない。

/** 試験用のファイルの大きさ（バイト）。 */
const FILE_BYTES = 1000;
/** 領域を、要求どおりに用意しようとすると、確保に失敗する大きさ（2^40 バイト）。 */
const HUGE_LENGTH = 2 ** 40;
/** ファイルが、開いたあとに短くなったときの大きさ（バイト）。 */
const SHRUNK_BYTES = 300;
/** 1 回の依頼で読む、大きめの大きさ（1 MiB）。 */
const LARGE_BYTES = 1024 * 1024;
/** 中身を、位置から決まる値にする（読んだ場所を取り違えたら、値が違う）。 */
const PATTERN_MODULO = 251;
/** 読み出しを繰り返す回数（記述子の漏れを、数の増え方で見つける）。 */
const CYCLES = 20;
/** 記述子の数の差の許容（試験の道具が、一時的に開く分）。繰り返しの回数より、十分小さい。 */
const FD_TOLERANCE = 3;

function patternBytes(length: number): Uint8Array {
  return Uint8Array.from({ length }, (_, index) => index % PATTERN_MODULO);
}

function expectedSlice(offset: number, length: number): number[] {
  return Array.from(patternBytes(FILE_BYTES).subarray(offset, offset + length));
}

describe('openFileSource：本物のファイルを読む入力', () => {
  let directory = '';
  let filePath = '';

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'epub-reader-zip-source-'));
    filePath = join(directory, 'pattern.bin');
    writeFileSync(filePath, patternBytes(FILE_BYTES));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('size は、ファイルの大きさ', async () => {
    const source = await openFileSource(filePath);

    expect(source.size).toBe(FILE_BYTES);
    await source.close();
  });

  it.each([
    ['先頭から', 0, 10],
    ['途中から', 500, 10],
    ['終わりちょうどまで', FILE_BYTES - 10, 10],
    ['全部', 0, FILE_BYTES],
  ] as const)('%s読める', async (_label, offset, length) => {
    const source = await openFileSource(filePath);

    const bytes = await source.readAt(offset, length);

    expect(Array.from(bytes)).toEqual(expectedSlice(offset, length));
    await source.close();
  });

  it.each([
    ['終わりを少し超える依頼は、届く分だけ（短く）返す', FILE_BYTES - 5, 10, 5],
    ['大きすぎる長さの依頼は、ファイルの終わりまでを返す', 0, FILE_BYTES * 5, FILE_BYTES],
    ['終わりちょうどの位置からの依頼は、空', FILE_BYTES, 10, 0],
    ['終わりより後ろの位置からの依頼は、空', FILE_BYTES + 100, 10, 0],
    ['長さ 0 の依頼は、空', 100, 0, 0],
    [
      '巨大な長さの依頼でも、領域を要求どおりに用意せず、ファイルの終わりまでを返す',
      0,
      HUGE_LENGTH,
      FILE_BYTES,
    ],
    ['巨大な位置からの巨大な依頼は、領域を用意せず、空', HUGE_LENGTH, HUGE_LENGTH, 0],
  ] as const)('%s', async (_label, offset, length, expectedLength) => {
    const source = await openFileSource(filePath);

    const bytes = await source.readAt(offset, length);

    expect(bytes.length).toBe(expectedLength);
    expect(Array.from(bytes)).toEqual(expectedSlice(offset, expectedLength));
    await source.close();
  });

  it('順番を前後して読んでも、指定した位置の中身を返す（ファイルの現在位置に頼らない）', async () => {
    const source = await openFileSource(filePath);

    const middle = await source.readAt(500, 10);
    const head = await source.readAt(0, 10);
    const later = await source.readAt(100, 10);

    expect(Array.from(middle)).toEqual(expectedSlice(500, 10));
    expect(Array.from(head)).toEqual(expectedSlice(0, 10));
    expect(Array.from(later)).toEqual(expectedSlice(100, 10));
    await source.close();
  });

  it('同時に読んでも、それぞれ、指定した位置の中身を返す', async () => {
    const source = await openFileSource(filePath);

    const [first, second, third] = await Promise.all([
      source.readAt(700, 20),
      source.readAt(10, 20),
      source.readAt(300, 20),
    ]);

    expect(Array.from(first)).toEqual(expectedSlice(700, 20));
    expect(Array.from(second)).toEqual(expectedSlice(10, 20));
    expect(Array.from(third)).toEqual(expectedSlice(300, 20));
    await source.close();
  });

  it('開いたあとにファイルが短くなっても、読める分だけを返し、止まらない', async () => {
    const source = await openFileSource(filePath);
    truncateSync(filePath, SHRUNK_BYTES);

    const bytes = await source.readAt(0, FILE_BYTES);

    expect(Array.from(bytes)).toEqual(expectedSlice(0, SHRUNK_BYTES));
    await source.close();
  });

  it('1 MiB を、1 回の依頼で読める', async () => {
    const largePath = join(directory, 'large.bin');
    writeFileSync(largePath, patternBytes(LARGE_BYTES));
    const source = await openFileSource(largePath);

    const bytes = await source.readAt(0, LARGE_BYTES);

    expect(Buffer.from(bytes).equals(Buffer.from(patternBytes(LARGE_BYTES)))).toBe(true);
    await source.close();
  });

  it('空のファイルは、size が 0 で、何を読んでも空', async () => {
    const emptyPath = join(directory, 'empty.bin');
    writeFileSync(emptyPath, new Uint8Array(0));
    const source = await openFileSource(emptyPath);

    expect(source.size).toBe(0);
    expect((await source.readAt(0, 4)).length).toBe(0);
    await source.close();
  });

  it('ファイルがなければ、例外（ENOENT）を投げる', async () => {
    await expect(openFileSource(join(directory, 'nothing.bin'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('ディレクトリを開いて読もうとすると、読み出しの例外（EISDIR）を投げる', async () => {
    const folder = join(directory, 'folder');
    mkdirSync(folder);
    const source = await openFileSource(folder);

    await expect(source.readAt(0, 4)).rejects.toMatchObject({ code: 'EISDIR' });
    await source.close();
  });

  it('close を何度呼んでも、例外にならない', async () => {
    const source = await openFileSource(filePath);

    await source.close();
    await source.close();
  });

  it('開いて閉じることを繰り返しても、開いたままの記述子が増えない', async () => {
    const before = openFdCount();

    for (let cycle = 0; cycle < CYCLES; cycle += 1) {
      const source = await openFileSource(filePath);
      expect((await source.readAt(0, 4)).length).toBe(4);
      await source.close();
    }

    expect(openFdCount() - before).toBeLessThanOrEqual(FD_TOLERANCE);
  });

  it('close のあとに読むと、例外を投げる（閉じた記述子を読まない）', async () => {
    const source = await openFileSource(filePath);
    await source.close();

    await expect(source.readAt(0, 4)).rejects.toBeInstanceOf(Error);
  });
});
