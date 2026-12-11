import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openEpubZip, openEpubZipFile } from '../../src/main/import/epub-zip.ts';
import type {
  EpubZip,
  ZipLimits,
  ZipOpenFailure,
  ZipReadFailure,
} from '../../src/main/import/epub-zip.ts';
import { err } from '../../src/shared/result.ts';
import type { Result } from '../../src/shared/result.ts';
import {
  ZIP_MAX_ENTRIES,
  ZIP_MAX_ENTRY_BYTES,
  ZIP_MAX_TOTAL_BYTES_BOOK,
} from '../../src/shared/constants.ts';
import { openFdCount } from './support/open-fds.ts';
import { SOURCE_FAILURE, craftZip, memorySource } from './support/zip-craft.ts';
import type { CraftEntry, FailureSpec, FakeSource } from './support/zip-craft.ts';

// EPUB（ZIP）の読み出し（詳細設計§9.5。M2-07b）。試験計画書§5.22。
// ZIP は、`craftZip` が、1 項目ずつの申告（展開サイズ・CRC-32・圧縮方式・フラグ）と本体を偽って作る。
// 入力は、`memorySource`（読み出しの依頼と閉じた回数を記録し、決めた依頼を失敗させられる偽物）で渡す。
// 本物のファイルを読む入口（`openEpubZipFile`）だけ、一時フォルダのファイルで確かめる。
//
// あえてやらなかったこと：
// - 判定表のほかの行（container.xml・OPF・保護・固定レイアウト）の試験。M2-07c の仕事で、ここは ZIP を読む部品だけ。
// - zip.js 自身の試験（展開・CRC-32 の計算そのもの）。見るのは、こちらが決めた対応（どの失敗が、どの理由になるか）と、
//   上限・入力の閉じ方・読み出しの失敗の扱い。
// - ZIP64 の ZIP を作ること。EPUB の上限（項目 10,000 件・本 200 MiB）では、ZIP64 が要る本は、まず現れない。

const MIB = 1024 * 1024;
const MIMETYPE_TEXT = 'application/epub+zip';
const MIMETYPE_ENTRY: CraftEntry = { name: 'mimetype', data: MIMETYPE_TEXT };
const MIMETYPE_BYTES = MIMETYPE_TEXT.length;
/** 汎用ビットフラグの 0 番目（暗号化されている）。 */
const ENCRYPTED_FLAG = 0x0001;
/** 汎用ビットフラグの 11 番目（名前が UTF-8）。 */
const UTF8_NAME_FLAG = 0x0800;
/** 圧縮方式：Deflate・Deflate64・bzip2（EPUB が認めるのは、無圧縮（0）と Deflate だけ）。 */
const METHOD_DEFLATED = 8;
const METHOD_DEFLATE64 = 9;
const METHOD_BZIP2 = 12;
/** 4 バイトの ZIP の署名（`PK\x03\x04`）。 */
const SIGNATURE_BYTES = 4;
/** 中身を読むときの、ゆとりのある上限（バイト）。 */
const READ_LIMIT = 1 * MIB;
/** 境界の試験で、実際に作れる大きさにするための、小さな上限。 */
const SMALL_LIMITS: ZipLimits = {
  maxEntries: 5,
  maxEntryBytes: 30,
  maxTotalBytes: 100,
};
/** 小さな上限のうち、ほかを緩めて、1 つだけを確かめるための、ゆとりのある値。 */
const ROOM_ENTRIES = 100;
const ROOM_ENTRY_BYTES = 10 * MIB;
const ROOM_TOTAL_BYTES = 100 * MIB;
/** 申告の展開サイズを、わざと大きくする値（UInt32 に収まる、2 GiB − 1）。 */
const HUGE_DECLARED_BYTES = 0x7fffffff;
/** 記述子の漏れを見つけるための、繰り返しの回数と、数の差の許容。 */
const CYCLES = 20;
const FD_TOLERANCE = 3;
/** 圧縮すると小さくなる、大きな中身（同じ文字の繰り返し）の大きさ。 */
const BOMB_BYTES = 5 * MIB;
/** 外部の属性：上位 16 ビットが、Unix のモード（ディレクトリ、権限 0755）。 */
const UNIX_DIRECTORY_ATTRIBUTES = 0x41ed0000;
/** `Error` でない値として、読み出しの失敗に使う文字列。 */
const THROWN_TEXT = 'Error ではない値';

function entries(...extra: readonly CraftEntry[]): CraftEntry[] {
  return [MIMETYPE_ENTRY, ...extra];
}

/** 開けるはずの ZIP を開く。開けなければ、試験を落とす。 */
async function openOk(
  bytes: Uint8Array,
  limits?: ZipLimits,
): Promise<{ zip: EpubZip; source: FakeSource }> {
  const source = memorySource(bytes);
  const result = await openEpubZip(source, limits);
  if (!result.ok) {
    throw new Error(`開けるはずの ZIP が、${result.error} で開けませんでした`);
  }
  return { zip: result.value, source };
}

/** 開けないはずの ZIP を開き、失敗の理由と、入力を閉じた回数を返す。 */
async function openFail(
  bytes: Uint8Array,
  limits?: ZipLimits,
): Promise<{ reason: ZipOpenFailure; closes: number }> {
  const source = memorySource(bytes);
  const result = await openEpubZip(source, limits);
  if (result.ok) {
    await result.value.close();
    throw new Error('開けないはずの ZIP が、開けてしまいました');
  }
  return { reason: result.error, closes: source.closeCount() };
}

/** 失敗するはずの処理から、投げられた値を取り出す。成功してしまったら、試験を落とす。 */
async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error: unknown) {
    return error;
  }
  throw new Error('失敗するはずの処理が、成功してしまいました');
}

/** 読めるはずの結果から、中身を取り出す。読めなければ、試験を落とす。 */
function valueOf(result: Result<Uint8Array | null, ZipReadFailure>): Uint8Array | null {
  if (!result.ok) {
    throw new Error(`読めるはずの項目が、${result.error} で読めませんでした`);
  }
  return result.value;
}

function textOf(bytes: Uint8Array | null): string | null {
  return bytes === null ? null : new TextDecoder().decode(bytes);
}

/** 先頭の 4 バイトのうち、1 つを書き換えた ZIP。 */
function withBrokenSignature(index: number): Uint8Array {
  const bytes = Uint8Array.from(craftZip(entries()));
  bytes[index] = (bytes[index] ?? 0) ^ 0xff;
  return bytes;
}

describe('openEpubZip：開く（正常）', () => {
  it('mimetype が先頭にある ZIP は開け、名前（完全一致）で、項目（ディレクトリを除く）の有無が分かる', async () => {
    const { zip, source } = await openOk(
      craftZip(
        entries(
          { name: 'META-INF/' },
          { name: 'META-INF/container.xml', data: '<container/>' },
          { name: 'EPUB/package.opf', data: '<package/>'.repeat(20), method: METHOD_DEFLATED },
        ),
      ),
    );

    expect(zip.has('mimetype')).toBe(true);
    expect(zip.has('META-INF/container.xml')).toBe(true);
    expect(zip.has('EPUB/package.opf')).toBe(true);
    expect(zip.has('META-INF/')).toBe(false);
    expect(zip.has('EPUB/missing.xhtml')).toBe(false);
    expect(source.closeCount()).toBe(0);
    await zip.close();
  });

  it('名前の UTF-8 の旗がなくても、日本語の名前を、そのまま見つける', async () => {
    const { zip } = await openOk(
      craftZip(
        entries(
          { name: 'EPUB/本文.xhtml', data: 'a', flags: 0 },
          { name: 'EPUB/表紙.png', data: 'b', flags: UTF8_NAME_FLAG },
        ),
      ),
    );

    expect(zip.has('EPUB/本文.xhtml')).toBe(true);
    expect(zip.has('EPUB/表紙.png')).toBe(true);
    await zip.close();
  });

  it('中央ディレクトリの並びが、局所ヘッダーの並びと違っても、位置 0 の項目で mimetype を判定する', async () => {
    const { zip } = await openOk(
      craftZip(entries({ name: 'a.txt', data: 'a' }, { name: 'b.txt', data: 'b' }), {
        reverseCentralDirectory: true,
      }),
    );

    expect(zip.has('mimetype')).toBe(true);
    expect(zip.has('b.txt')).toBe(true);
    await zip.close();
  });

  it('名前の一部に .. を含むだけ（親をたどる成分ではない）なら、開ける', async () => {
    const { zip } = await openOk(craftZip(entries({ name: '..a/b.txt', data: 'x' })));

    expect(zip.has('..a/b.txt')).toBe(true);
    await zip.close();
  });

  it('終端の記録のあとに、少しの余りがあっても、開ける（厳しさは balanced）', async () => {
    const bytes = Buffer.concat([craftZip(entries()), Buffer.alloc(100, 0x20)]);

    const { zip } = await openOk(bytes);

    expect(zip.has('mimetype')).toBe(true);
    await zip.close();
  });
});

describe('openEpubZip：先頭の署名（NOT_EPUB と CORRUPT の分かれ目）', () => {
  it.each([0, 1, 2, 3])(
    '署名の %i 番目のバイトが違うと NOT_EPUB（入力は、返す前に 1 回だけ閉じる）',
    async (index) => {
      const outcome = await openFail(withBrokenSignature(index));

      expect(outcome).toEqual({ reason: 'NOT_EPUB', closes: 1 });
    },
  );

  it.each([0, 1, 2, 3])('%i バイトしかない入力は NOT_EPUB', async (length) => {
    const bytes = craftZip(entries()).subarray(0, length);

    const outcome = await openFail(bytes);

    expect(outcome).toEqual({ reason: 'NOT_EPUB', closes: 1 });
  });

  it('ZIP でない中身（PDF）は NOT_EPUB', async () => {
    const outcome = await openFail(Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n'));

    expect(outcome).toEqual({ reason: 'NOT_EPUB', closes: 1 });
  });

  it('署名はあるが、中央ディレクトリのない（途中で切れた）ZIP は CORRUPT', async () => {
    const full = craftZip(entries({ name: 'a.txt', data: 'a'.repeat(200) }));

    const outcome = await openFail(full.subarray(0, full.length - 80));

    expect(outcome).toEqual({ reason: 'CORRUPT', closes: 1 });
  });

  it('署名で始まるだけの任意のバイト列は CORRUPT', async () => {
    const bytes = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), Buffer.alloc(200, 0xaa)]);

    const outcome = await openFail(bytes);

    expect(outcome).toEqual({ reason: 'CORRUPT', closes: 1 });
  });

  it('署名だけの 4 バイトは CORRUPT', async () => {
    const bytes = Buffer.from('PK\x03\x04', 'latin1');
    expect(bytes.length).toBe(SIGNATURE_BYTES);

    const outcome = await openFail(bytes);

    expect(outcome).toEqual({ reason: 'CORRUPT', closes: 1 });
  });

  it('終端の記録が 2 つある（どちらが本物か決められない）ZIP は CORRUPT', async () => {
    const outcome = await openFail(craftZip(entries(), { doubleEndRecord: true }));

    expect(outcome).toEqual({ reason: 'CORRUPT', closes: 1 });
  });

  it.each([
    ['親をたどる名前', '../evil.txt'],
    ['途中に .. の成分がある名前', 'a/../b.txt'],
    ['絶対パスの名前', '/etc/passwd'],
    ['ドライブ名つきの名前', 'C:/x.txt'],
  ])('%sの項目がある ZIP は CORRUPT', async (_label, name) => {
    const outcome = await openFail(craftZip(entries({ name, data: 'x' })));

    expect(outcome).toEqual({ reason: 'CORRUPT', closes: 1 });
  });
});

describe('openEpubZip：mimetype', () => {
  it.each([
    ['mimetype がない', [{ name: 'a.txt', data: 'x' }]],
    [
      'mimetype が先頭でない',
      [
        { name: 'a.txt', data: 'x' },
        { name: 'mimetype', data: MIMETYPE_TEXT },
      ],
    ],
    [
      '先頭がディレクトリで、mimetype はその次',
      [{ name: 'META-INF/' }, { name: 'mimetype', data: MIMETYPE_TEXT }],
    ],
    ['名前の大文字小文字が違う（Mimetype）', [{ name: 'Mimetype', data: MIMETYPE_TEXT }]],
    ['圧縮されている', [{ name: 'mimetype', data: MIMETYPE_TEXT, method: METHOD_DEFLATED }]],
    ['末尾に改行がある', [{ name: 'mimetype', data: `${MIMETYPE_TEXT}\n` }]],
    ['先頭に空白がある', [{ name: 'mimetype', data: ` ${MIMETYPE_TEXT}` }]],
    ['先頭に BOM がある', [{ name: 'mimetype', data: `\uFEFF${MIMETYPE_TEXT}` }]],
    ['同じ長さで、1 文字だけ違う', [{ name: 'mimetype', data: 'application/epub+zio' }]],
    ['同じ長さで、大文字が混じる', [{ name: 'mimetype', data: 'Application/epub+zip' }]],
    ['短い', [{ name: 'mimetype', data: 'application/epub' }]],
    ['空', [{ name: 'mimetype', data: '' }]],
  ] as const satisfies readonly (readonly [string, readonly CraftEntry[]])[])(
    '%sと NOT_EPUB',
    async (_label, craftEntries) => {
      const outcome = await openFail(craftZip(craftEntries));

      expect(outcome).toEqual({ reason: 'NOT_EPUB', closes: 1 });
    },
  );

  it('mimetype の CRC-32 が合わないと CORRUPT（中身は正しくても、壊れた ZIP）', async () => {
    const outcome = await openFail(
      craftZip([{ name: 'mimetype', data: MIMETYPE_TEXT, crc: 0x12345678 }]),
    );

    expect(outcome).toEqual({ reason: 'CORRUPT', closes: 1 });
  });

  it('mimetype の位置は、中央ディレクトリでなく、ZIP の先頭（位置 0）で決まる', async () => {
    const bytes = craftZip(
      [
        { name: 'a.txt', data: 'x' },
        { name: 'mimetype', data: MIMETYPE_TEXT },
      ],
      { reverseCentralDirectory: true },
    );

    const outcome = await openFail(bytes);

    expect(outcome).toEqual({ reason: 'NOT_EPUB', closes: 1 });
  });

  it('位置 0 を指す項目がない（中央ディレクトリが、先頭の項目を指さない）と NOT_EPUB', async () => {
    const outcome = await openFail(
      craftZip([{ name: 'mimetype', data: MIMETYPE_TEXT, localOffset: SIGNATURE_BYTES }]),
    );

    expect(outcome).toEqual({ reason: 'NOT_EPUB', closes: 1 });
  });

  it('ディレクトリの属性が付いた mimetype は、ディレクトリとして扱い、NOT_EPUB', async () => {
    const outcome = await openFail(
      craftZip([
        { name: 'mimetype', data: MIMETYPE_TEXT, externalAttributes: UNIX_DIRECTORY_ATTRIBUTES },
      ]),
    );

    expect(outcome).toEqual({ reason: 'NOT_EPUB', closes: 1 });
  });

  it('位置 0 を指す項目が 2 つあると、どれが先頭か決まらないので CORRUPT', async () => {
    const outcome = await openFail(craftZip(entries({ name: 'a.txt', data: 'x', localOffset: 0 })));

    expect(outcome).toEqual({ reason: 'CORRUPT', closes: 1 });
  });
});

describe('openEpubZip：項目の数と大きさの上限', () => {
  it('項目の数が上限ちょうどなら開け、1 つ多いと TOO_LARGE（ディレクトリも数える）', async () => {
    const limits: ZipLimits = { ...SMALL_LIMITS, maxEntries: 3 };
    const atLimit = craftZip(entries({ name: 'a/' }, { name: 'a/b.txt', data: 'b' }));
    const overLimit = craftZip(
      entries({ name: 'a/' }, { name: 'a/b.txt', data: 'b' }, { name: 'c.txt', data: 'c' }),
    );

    const { zip } = await openOk(atLimit, limits);
    await zip.close();
    const outcome = await openFail(overLimit, limits);

    expect(outcome).toEqual({ reason: 'TOO_LARGE', closes: 1 });
  });

  it('1 項目の申告の展開サイズが上限ちょうどなら開け、1 バイト多いと TOO_LARGE', async () => {
    const limits: ZipLimits = { ...SMALL_LIMITS, maxEntryBytes: 30 };
    const atLimit = craftZip(entries({ name: 'a.txt', data: 'a'.repeat(30) }));
    const overLimit = craftZip(entries({ name: 'a.txt', data: 'a'.repeat(31) }));

    const { zip } = await openOk(atLimit, limits);
    await zip.close();
    const outcome = await openFail(overLimit, limits);

    expect(outcome).toEqual({ reason: 'TOO_LARGE', closes: 1 });
  });

  it('申告の展開サイズの合計が上限ちょうどなら開け、1 バイト多いと TOO_LARGE（mimetype も数える）', async () => {
    const atLimit = craftZip(
      entries({ name: 'a.txt', data: 'a'.repeat(10) }, { name: 'b.txt', data: 'b'.repeat(10) }),
    );
    const overLimit = craftZip(
      entries({ name: 'a.txt', data: 'a'.repeat(10) }, { name: 'b.txt', data: 'b'.repeat(11) }),
    );
    const limits: ZipLimits = {
      ...SMALL_LIMITS,
      maxTotalBytes: MIMETYPE_BYTES + 10 + 10,
    };

    const { zip } = await openOk(atLimit, limits);
    await zip.close();
    const outcome = await openFail(overLimit, limits);

    expect(outcome).toEqual({ reason: 'TOO_LARGE', closes: 1 });
  });

  it('ヘッダーの申告が大きい（中身は小さい）項目は、申告で断る（TOO_LARGE）', async () => {
    const outcome = await openFail(
      craftZip(entries({ name: 'bomb.bin', data: 'x', declaredSize: HUGE_DECLARED_BYTES })),
      {
        maxEntries: ROOM_ENTRIES,
        maxEntryBytes: ROOM_ENTRY_BYTES,
        maxTotalBytes: ROOM_TOTAL_BYTES,
      },
    );

    expect(outcome).toEqual({ reason: 'TOO_LARGE', closes: 1 });
  });

  it('同じ名前（完全一致）の項目が 2 つあると CORRUPT', async () => {
    const outcome = await openFail(
      craftZip(entries({ name: 'a.txt', data: 'first' }, { name: 'a.txt', data: 'second' })),
    );

    expect(outcome).toEqual({ reason: 'CORRUPT', closes: 1 });
  });

  it('大文字小文字だけが違う名前は、別の項目として扱い、開ける', async () => {
    const { zip } = await openOk(
      craftZip(entries({ name: 'a.txt', data: 'a' }, { name: 'A.txt', data: 'b' })),
    );

    expect(zip.has('a.txt')).toBe(true);
    expect(zip.has('A.txt')).toBe(true);
    await zip.close();
  });

  it('1 つの項目が、数の上限と重複に同時に当たるときは、数（TOO_LARGE）を先に示す', async () => {
    const limits: ZipLimits = { ...SMALL_LIMITS, maxEntries: 2 };

    const outcome = await openFail(
      craftZip(entries({ name: 'a.txt', data: 'a' }, { name: 'a.txt', data: 'b' })),
      limits,
    );

    expect(outcome).toEqual({ reason: 'TOO_LARGE', closes: 1 });
  });

  it('1 つの項目が、大きさの上限と重複に同時に当たるときは、大きさ（TOO_LARGE）を先に示す', async () => {
    const limits: ZipLimits = { ...SMALL_LIMITS, maxEntryBytes: 30 };

    const outcome = await openFail(
      craftZip(entries({ name: 'a.txt', data: 'a' }, { name: 'a.txt', data: 'b'.repeat(31) })),
      limits,
    );

    expect(outcome).toEqual({ reason: 'TOO_LARGE', closes: 1 });
  });

  it('上限を渡さなければ、項目の数は ZIP_MAX_ENTRIES まで（ちょうどなら開け、1 つ多いと TOO_LARGE）', async () => {
    const others = (count: number): CraftEntry[] =>
      Array.from({ length: count }, (_, index) => ({ name: `f${String(index)}.txt` }));
    const atLimit = craftZip(entries(...others(ZIP_MAX_ENTRIES - 1)));
    const overLimit = craftZip(entries(...others(ZIP_MAX_ENTRIES)));

    const { zip } = await openOk(atLimit);
    await zip.close();
    const outcome = await openFail(overLimit);

    expect(outcome).toEqual({ reason: 'TOO_LARGE', closes: 1 });
  });

  it('上限を渡さなければ、1 項目の展開サイズは ZIP_MAX_ENTRY_BYTES まで', async () => {
    const atLimit = craftZip(
      entries({ name: 'big.bin', data: 'x', declaredSize: ZIP_MAX_ENTRY_BYTES }),
    );
    const overLimit = craftZip(
      entries({ name: 'big.bin', data: 'x', declaredSize: ZIP_MAX_ENTRY_BYTES + 1 }),
    );

    const { zip } = await openOk(atLimit);
    await zip.close();
    const outcome = await openFail(overLimit);

    expect(outcome).toEqual({ reason: 'TOO_LARGE', closes: 1 });
  });

  it('上限を渡さなければ、展開サイズの合計は ZIP_MAX_TOTAL_BYTES_BOOK まで', async () => {
    const full = 5;
    const rest = ZIP_MAX_TOTAL_BYTES_BOOK - full * ZIP_MAX_ENTRY_BYTES - MIMETYPE_BYTES;
    const big = (name: string, size: number): CraftEntry => ({
      name,
      data: 'x',
      declaredSize: size,
    });
    const fullEntries = Array.from({ length: full }, (_, index) =>
      big(`big${String(index)}.bin`, ZIP_MAX_ENTRY_BYTES),
    );
    const atLimit = craftZip(entries(...fullEntries, big('rest.bin', rest)));
    const overLimit = craftZip(entries(...fullEntries, big('rest.bin', rest + 1)));

    const { zip } = await openOk(atLimit);
    await zip.close();
    const outcome = await openFail(overLimit);

    expect(outcome).toEqual({ reason: 'TOO_LARGE', closes: 1 });
  });
});

describe('openEpubZip：入力の読み出しの失敗は、判定の理由にしない', () => {
  it('開くときの、どの読み出しが失敗しても、元の例外をそのまま投げ、入力を 1 回だけ閉じる', async () => {
    const bytes = craftZip(
      entries({ name: 'a.txt', data: 'a'.repeat(50) }, { name: 'b.txt', data: 'b' }),
    );
    const probe = memorySource(bytes);
    const opened = await openEpubZip(probe);
    expect(opened.ok).toBe(true);
    if (opened.ok) {
      await opened.value.close();
    }
    const reads = probe.reads().length;
    // 署名・終端の記録・中央ディレクトリ・mimetype の局所ヘッダーと中身。どれが何番目かは、ライブラリの読み方に任せ、
    // 数が少なすぎて、調べる範囲が狭くなっていないことだけを確かめる。
    expect(reads).toBeGreaterThanOrEqual(3);

    for (let failing = 0; failing < reads; failing += 1) {
      const source = memorySource(bytes, (call) => call.index === failing);

      await expect(openEpubZip(source)).rejects.toBe(SOURCE_FAILURE);
      expect(source.closeCount()).toBe(1);
    }
  });

  it('署名の読み出しが失敗すると、NOT_EPUB でなく、元の例外を投げる', async () => {
    const source = memorySource(craftZip(entries()), (call) => call.index === 0);

    await expect(openEpubZip(source)).rejects.toBe(SOURCE_FAILURE);
    expect(source.closeCount()).toBe(1);
  });

  it('署名の読み出しのあと、すべての読み出しが失敗すると、CORRUPT でなく、元の例外を投げる', async () => {
    const source = memorySource(craftZip(entries()), (call) => call.index >= 1);

    await expect(openEpubZip(source)).rejects.toBe(SOURCE_FAILURE);
    expect(source.closeCount()).toBe(1);
  });

  it('Error でない値が、署名の読み出しで投げられても、Error（cause に元の値）にして投げる', async () => {
    const source = memorySource(craftZip(entries()), (call) =>
      call.index === 0 ? { value: THROWN_TEXT } : false,
    );

    const error = await rejectionOf(openEpubZip(source));

    expect(error).toBeInstanceOf(Error);
    expect(error).toHaveProperty('cause', THROWN_TEXT);
    expect(source.closeCount()).toBe(1);
  });

  it('Error でない値が、zip.js の中の読み出しで投げられても、Error（cause に元の値）にして投げる', async () => {
    const source = memorySource(craftZip(entries()), (call) =>
      call.index >= 1 ? { value: THROWN_TEXT } : false,
    );

    const error = await rejectionOf(openEpubZip(source));

    expect(error).toBeInstanceOf(Error);
    expect(error).toHaveProperty('cause', THROWN_TEXT);
    expect(source.closeCount()).toBe(1);
  });
});

describe('openEpubZip：入力を閉じること', () => {
  it('開けたときは、zip.close() まで入力を閉じず、close は何度呼んでも、入力を 1 回だけ閉じる', async () => {
    const { zip, source } = await openOk(craftZip(entries()));
    expect(source.closeCount()).toBe(0);

    await zip.close();
    await zip.close();

    expect(source.closeCount()).toBe(1);
  });

  it('close のあと、readBytes は、入力を読みに行かない（閉じた入力を読まない）', async () => {
    const { zip, source } = await openOk(craftZip(entries({ name: 'a.txt', data: 'a' })));
    await zip.close();
    const readsBefore = source.reads().length;

    await expect(zip.readBytes('a.txt', READ_LIMIT)).rejects.toBeInstanceOf(Error);

    expect(source.reads().length).toBe(readsBefore);
  });
});

describe('EpubZip.readBytes：項目の中身を読む', () => {
  it('無圧縮の項目と Deflate の項目を、中身どおりに読める', async () => {
    const { zip } = await openOk(
      craftZip(
        entries(
          { name: 'stored.txt', data: 'そのまま保存' },
          { name: 'deflated.txt', data: '圧縮して保存'.repeat(30), method: METHOD_DEFLATED },
        ),
      ),
    );

    expect(textOf(valueOf(await zip.readBytes('stored.txt', READ_LIMIT)))).toBe('そのまま保存');
    expect(textOf(valueOf(await zip.readBytes('deflated.txt', READ_LIMIT)))).toBe(
      '圧縮して保存'.repeat(30),
    );
    await zip.close();
  });

  it('日本語の名前の項目を読める', async () => {
    const { zip } = await openOk(
      craftZip(entries({ name: 'EPUB/本文.xhtml', data: '<p>本文</p>', flags: 0 })),
    );

    expect(textOf(valueOf(await zip.readBytes('EPUB/本文.xhtml', READ_LIMIT)))).toBe('<p>本文</p>');
    await zip.close();
  });

  it('中身が空の項目は、空の配列として読める', async () => {
    const { zip } = await openOk(craftZip(entries({ name: 'empty.txt' })));

    const bytes = valueOf(await zip.readBytes('empty.txt', 0));

    expect(bytes?.length).toBe(0);
    await zip.close();
  });

  it.each([
    ['ない項目', 'EPUB/missing.xhtml'],
    ['ディレクトリ', 'EPUB/'],
    ['ディレクトリの、末尾の / がない名前', 'EPUB'],
    ['大文字小文字が違う名前', 'epub/package.OPF'],
    ['先頭に / がある名前', '/EPUB/package.opf'],
    ['先頭に ./ がある名前', './EPUB/package.opf'],
    ['末尾に空白がある名前', 'EPUB/package.opf '],
    ['百分率で符号化した名前', 'EPUB/package%2Eopf'],
  ])('%sは、ok(null)（名前は、完全一致だけ。正規化しない）', async (_label, name) => {
    const { zip } = await openOk(
      craftZip(entries({ name: 'EPUB/' }, { name: 'EPUB/package.opf', data: '<package/>' })),
    );

    expect(await zip.readBytes(name, READ_LIMIT)).toEqual({ ok: true, value: null });
    expect(zip.has(name)).toBe(false);
    await zip.close();
  });

  it('申告の展開サイズが maxBytes ちょうどなら読め、1 バイト多いと TOO_LARGE', async () => {
    const { zip } = await openOk(craftZip(entries({ name: 'a.txt', data: 'a'.repeat(10) })));

    expect(valueOf(await zip.readBytes('a.txt', 10))?.length).toBe(10);
    expect(await zip.readBytes('a.txt', 9)).toEqual(err('TOO_LARGE'));
    await zip.close();
  });

  it('申告で TOO_LARGE になった項目は、入力の中身を、読みに行かない', async () => {
    const { zip, source } = await openOk(
      craftZip(entries({ name: 'big.bin', data: 'x'.repeat(100) })),
    );
    const readsBefore = source.reads().length;

    expect(await zip.readBytes('big.bin', 99)).toEqual(err('TOO_LARGE'));

    expect(source.reads().length).toBe(readsBefore);
    await zip.close();
  });

  it('ヘッダーの申告が maxBytes より大きい（中身は小さい）項目は、読み始めずに TOO_LARGE', async () => {
    const { zip, source } = await openOk(
      craftZip(entries({ name: 'bomb.bin', data: 'x', declaredSize: HUGE_DECLARED_BYTES })),
      {
        maxEntries: ROOM_ENTRIES,
        maxEntryBytes: HUGE_DECLARED_BYTES,
        maxTotalBytes: HUGE_DECLARED_BYTES * 2,
      },
    );
    const readsBefore = source.reads().length;

    expect(await zip.readBytes('bomb.bin', READ_LIMIT)).toEqual(err('TOO_LARGE'));

    expect(source.reads().length).toBe(readsBefore);
    await zip.close();
  });

  it.each([
    ['bzip2（12）', { method: METHOD_BZIP2, body: Uint8Array.of(1, 2, 3, 4) }],
    [
      'Deflate64（9。保存ブロックだけの、正しい本体）',
      {
        method: METHOD_DEFLATE64,
        body: Uint8Array.of(0x01, 0x03, 0x00, 0xfc, 0xff, 0x61, 0x62, 0x63),
      },
    ],
  ] as const)(
    '圧縮方式が %s の項目は CORRUPT（EPUB が認めるのは、無圧縮と Deflate だけ）',
    async (_label, change) => {
      const { zip } = await openOk(craftZip(entries({ name: 'odd.bin', data: 'abc', ...change })));

      expect(await zip.readBytes('odd.bin', READ_LIMIT)).toEqual(err('CORRUPT'));
      await zip.close();
    },
  );

  it.each([
    ['CRC-32 が合わない', { crc: 0x12345678 }],
    ['申告の展開サイズが、実際より小さい', { declaredSize: 10 }],
    ['申告の展開サイズが、実際より大きい', { declaredSize: 1000 }],
    ['暗号化の旗が立っている', { flags: UTF8_NAME_FLAG | ENCRYPTED_FLAG }],
  ] as const)('%s項目は CORRUPT', async (_label, change) => {
    const { zip } = await openOk(
      craftZip(entries({ name: 'bad.bin', data: 'x'.repeat(100), ...change })),
    );

    expect(await zip.readBytes('bad.bin', READ_LIMIT)).toEqual(err('CORRUPT'));
    await zip.close();
  });

  it('Deflate の本体が壊れている項目は CORRUPT', async () => {
    const { zip } = await openOk(
      craftZip(
        entries({
          name: 'broken.bin',
          data: 'x'.repeat(100),
          method: METHOD_DEFLATED,
          body: Uint8Array.from({ length: 20 }, () => 0xff),
        }),
      ),
    );

    expect(await zip.readBytes('broken.bin', READ_LIMIT)).toEqual(err('CORRUPT'));
    await zip.close();
  });

  it('壊れた項目があっても、ほかの項目は、続けて読める', async () => {
    const { zip } = await openOk(
      craftZip(
        entries(
          { name: 'bad.bin', data: 'x'.repeat(100), crc: 0x12345678 },
          { name: 'good.txt', data: 'good' },
        ),
      ),
    );

    expect(await zip.readBytes('bad.bin', READ_LIMIT)).toEqual(err('CORRUPT'));
    expect(textOf(valueOf(await zip.readBytes('good.txt', READ_LIMIT)))).toBe('good');
    await zip.close();
  });

  it('返した配列を書き換えても、次に同じ項目を読んだ中身には響かない', async () => {
    const { zip } = await openOk(craftZip(entries({ name: 'a.txt', data: 'abc' })));

    valueOf(await zip.readBytes('a.txt', READ_LIMIT))?.fill(0);

    expect(textOf(valueOf(await zip.readBytes('a.txt', READ_LIMIT)))).toBe('abc');
    await zip.close();
  });

  it('中身の読み出しが失敗すると、CORRUPT でなく、元の例外を投げる', async () => {
    let broken = false;
    const source = memorySource(
      craftZip(entries({ name: 'a.txt', data: 'a'.repeat(100) })),
      () => broken,
    );
    const opened = await openEpubZip(source);
    if (!opened.ok) {
      throw new Error('開けるはずの ZIP が開けませんでした');
    }
    broken = true;

    await expect(opened.value.readBytes('a.txt', READ_LIMIT)).rejects.toBe(SOURCE_FAILURE);
    await opened.value.close();
  });

  it('一度、入力の読み出しに失敗すると、そのあとの失敗も、最初の例外で投げる（原因を区別しない）', async () => {
    const first = new Error('1 回目の失敗');
    const second = new Error('2 回目の失敗');
    let failure: FailureSpec = false;
    const source = memorySource(
      craftZip(
        entries({ name: 'a.txt', data: 'a'.repeat(100) }, { name: 'b.txt', data: 'b'.repeat(100) }),
      ),
      () => failure,
    );
    const opened = await openEpubZip(source);
    if (!opened.ok) {
      throw new Error('開けるはずの ZIP が開けませんでした');
    }

    failure = { value: first };
    await expect(opened.value.readBytes('a.txt', READ_LIMIT)).rejects.toBe(first);
    failure = { value: second };
    await expect(opened.value.readBytes('b.txt', READ_LIMIT)).rejects.toBe(first);
    await opened.value.close();
  });
});

describe('展開爆弾（小さな ZIP が、巨大に展開される）', () => {
  it('申告が正直で大きい項目は、読み始めずに TOO_LARGE', async () => {
    const { zip, source } = await openOk(
      craftZip(
        entries({
          name: 'bomb.bin',
          data: Buffer.alloc(BOMB_BYTES, 0x61),
          method: METHOD_DEFLATED,
        }),
      ),
    );
    const readsBefore = source.reads().length;

    expect(await zip.readBytes('bomb.bin', READ_LIMIT)).toEqual(err('TOO_LARGE'));

    expect(source.reads().length).toBe(readsBefore);
    await zip.close();
  });

  it('申告を小さく偽った項目は、申告より多く展開されず、CORRUPT で終わる', async () => {
    const { zip } = await openOk(
      craftZip(
        entries({
          name: 'bomb.bin',
          data: Buffer.alloc(BOMB_BYTES, 0x61),
          method: METHOD_DEFLATED,
          declaredSize: 100,
        }),
      ),
    );

    expect(await zip.readBytes('bomb.bin', READ_LIMIT)).toEqual(err('CORRUPT'));
    await zip.close();
  });
});

describe('openEpubZipFile：本物のファイルを開く', () => {
  let directory = '';

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'epub-reader-epub-zip-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  function writeBook(name: string, bytes: Uint8Array): string {
    const path = join(directory, name);
    writeFileSync(path, bytes);
    return path;
  }

  it('ファイルの ZIP を開き、項目を読み、閉じられる', async () => {
    const path = writeBook(
      'book.epub',
      craftZip(entries({ name: 'META-INF/container.xml', data: '<container/>' })),
    );

    const opened = await openEpubZipFile(path);

    if (!opened.ok) {
      throw new Error(`開けるはずのファイルが、${opened.error} で開けませんでした`);
    }
    expect(opened.value.has('META-INF/container.xml')).toBe(true);
    expect(
      textOf(valueOf(await opened.value.readBytes('META-INF/container.xml', READ_LIMIT))),
    ).toBe('<container/>');
    await opened.value.close();
  });

  it('ZIP でないファイルは NOT_EPUB、壊れたファイルは CORRUPT、上限を超えるファイルは TOO_LARGE', async () => {
    const pdf = writeBook('book.pdf', Buffer.from('%PDF-1.7\n'));
    const full = craftZip(entries({ name: 'a.txt', data: 'a'.repeat(200) }));
    const cut = writeBook('cut.epub', full.subarray(0, full.length - 80));
    const many = writeBook('many.epub', craftZip(entries({ name: 'a.txt' }, { name: 'b.txt' })));

    expect(await openEpubZipFile(pdf)).toEqual(err('NOT_EPUB'));
    expect(await openEpubZipFile(cut)).toEqual(err('CORRUPT'));
    expect(await openEpubZipFile(many, { ...SMALL_LIMITS, maxEntries: 2 })).toEqual(
      err('TOO_LARGE'),
    );
  });

  it('ファイルがなければ ENOENT、ディレクトリなら EISDIR の例外を投げる（判定の理由にしない）', async () => {
    const folder = join(directory, 'folder');
    mkdirSync(folder);

    await expect(openEpubZipFile(join(directory, 'nothing.epub'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await expect(openEpubZipFile(folder)).rejects.toMatchObject({ code: 'EISDIR' });
  });

  it('成功も失敗も繰り返して、開いたままの記述子が増えない', async () => {
    const good = writeBook('good.epub', craftZip(entries({ name: 'a.txt', data: 'a' })));
    const pdf = writeBook('book.pdf', Buffer.from('%PDF-1.7\n'));
    const full = craftZip(entries({ name: 'a.txt', data: 'a'.repeat(200) }));
    const cut = writeBook('cut.epub', full.subarray(0, full.length - 80));
    const folder = join(directory, 'folder');
    mkdirSync(folder);
    const before = openFdCount();

    for (let cycle = 0; cycle < CYCLES; cycle += 1) {
      const opened = await openEpubZipFile(good);
      if (!opened.ok) {
        throw new Error('開けるはずのファイルが開けませんでした');
      }
      expect(textOf(valueOf(await opened.value.readBytes('a.txt', READ_LIMIT)))).toBe('a');
      await opened.value.close();
      expect(await openEpubZipFile(pdf)).toEqual(err('NOT_EPUB'));
      expect(await openEpubZipFile(cut)).toEqual(err('CORRUPT'));
      expect(await openEpubZipFile(good, { ...SMALL_LIMITS, maxEntries: 1 })).toEqual(
        err('TOO_LARGE'),
      );
      await expect(openEpubZipFile(folder)).rejects.toMatchObject({ code: 'EISDIR' });
    }

    expect(openFdCount() - before).toBeLessThanOrEqual(FD_TOLERANCE);
  });
});
