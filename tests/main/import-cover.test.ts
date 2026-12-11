import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  detectCoverExtension,
  extractCover,
  extractCoverFromSource,
  readCover,
} from '../../src/main/import/cover.ts';
import type { CoverImage } from '../../src/main/import/cover.ts';
import { inspectEpubSource } from '../../src/main/import/inspect.ts';
import type { ManifestItem } from '../../src/main/import/opf.ts';
import { IMPORT_MAX_COVER_BYTES } from '../../src/shared/constants.ts';
import { buildF03 } from '../fixtures/build/f03.ts';
import { readZip } from '../fixtures/build/readers.ts';
import { fakeZip } from './support/fake-zip.ts';
import type { FakeEntry } from './support/fake-zip.ts';
import { openFdCount } from './support/open-fds.ts';
import { SOURCE_FAILURE, craftZip, memorySource } from './support/zip-craft.ts';
import type { CraftEntry, FakeSource } from './support/zip-craft.ts';

// 表紙の取り出し（詳細設計§9.8.2。M2-08b）。試験計画書§5.27。
// 画像の種類を決める部品（detectCoverExtension）は、バイト列だけで確かめる。取り出す部品は、偽の ZIP（readCover）、
// 本物の ZIP と偽の入力（extractCoverFromSource）、一時フォルダのファイル（extractCover）の順に確かめる。
//
// あえてやらなかったこと：
// - 本物の画像（デコードできる PNG・JPEG）を作ること。種類を決めるのは、先頭のバイト列だけで、デコードはしない
//   （§9.8.2）。実際の合成 EPUB（F-03）の PNG を通す試験を 1 つだけ置く。
// - 画像の大きさ（画素数）の上限の試験。置かない（§9.8.2「あえてやらなかったこと」）。
// - href の解決の細かい書き方の試験。import-href.test.ts が確かめる。ここは、解決した名前で、ZIP を読むところまで。

const OPF = 'OEBPS/content.opf';
const COVER_NAME = 'OEBPS/images/cover.png';
const CYCLES = 20;
const FD_TOLERANCE = 3;
const CLOSE_FAILURE = new Error('閉じるときの失敗（試験用）');

function ascii(text: string): number[] {
  return Array.from(text, (character) => character.charCodeAt(0));
}

function bytes(...values: readonly number[]): Uint8Array {
  return Uint8Array.from(values);
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = bytes(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, ...ascii('JFIF'), 0x00, 0x01);
const PNG = bytes(...PNG_SIGNATURE, 0x00, 0x00, 0x00, 0x0d, ...ascii('IHDR'));
const GIF89 = bytes(...ascii('GIF89a'), 0x01, 0x00, 0x01, 0x00);
const GIF87 = bytes(...ascii('GIF87a'), 0x01, 0x00, 0x01, 0x00);
const WEBP = bytes(...ascii('RIFF'), 0x1a, 0x00, 0x00, 0x00, ...ascii('WEBPVP8 '));

type Detected = 'jpg' | 'png' | 'gif' | 'webp';

const IMAGES: readonly (readonly [string, Uint8Array, Detected])[] = [
  ['JPEG', JPEG, 'jpg'],
  ['PNG', PNG, 'png'],
  ['GIF89a', GIF89, 'gif'],
  ['GIF87a', GIF87, 'gif'],
  ['WebP', WEBP, 'webp'],
];

/** 先頭が `head` で、全体が `length` バイトの入力（残りは 0）。 */
function paddedTo(head: Uint8Array, length: number): Uint8Array {
  const result = new Uint8Array(length);
  result.set(head);
  return result;
}

function item(href: string, mediaType = 'image/jpeg'): ManifestItem {
  return { id: 'cover', href, mediaType, properties: ['cover-image'] };
}

describe('detectCoverExtension：先頭のバイト列で、画像の種類を決める', () => {
  it.each(IMAGES)('%s の署名は、決まる', (_name, data, expected) => {
    expect(detectCoverExtension(data)).toBe(expected);
  });

  it.each<[string, readonly number[], Detected]>([
    ['JPEG：署名の 3 バイトだけ', [0xff, 0xd8, 0xff], 'jpg'],
    ['JPEG：4 バイト目が E1（Exif）', [0xff, 0xd8, 0xff, 0xe1, 0x00], 'jpg'],
    ['JPEG：4 バイト目が DB', [0xff, 0xd8, 0xff, 0xdb, 0x00], 'jpg'],
    ['PNG：署名の 8 バイトだけ', PNG_SIGNATURE, 'png'],
    ['GIF87a：署名の 6 バイトだけ', ascii('GIF87a'), 'gif'],
    ['GIF89a：署名の 6 バイトだけ', ascii('GIF89a'), 'gif'],
    ['WebP：12 バイトだけ（大きさは 0）', [...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBP')], 'webp'],
    [
      'WebP：大きさの 4 バイトは何でもよい',
      [...ascii('RIFF'), 0xff, 0xff, 0xff, 0xff, ...ascii('WEBP')],
      'webp',
    ],
  ])('署名だけの短い入力でも決まる：%s', (_name, values, expected) => {
    expect(detectCoverExtension(bytes(...values))).toBe(expected);
  });

  it.each<[string, readonly number[]]>([
    ['空', []],
    ['1 バイト', [0xff]],
    ['JPEG：2 バイトだけ', [0xff, 0xd8]],
    ['JPEG：3 バイト目が違う', [0xff, 0xd8, 0x00]],
    ['JPEG：2 バイト目が違う', [0xff, 0x00, 0xff]],
    ['JPEG：1 バイト目が違う', [0x00, 0xd8, 0xff]],
    ['JPEG：1 バイト目が FE', [0xfe, 0xd8, 0xff]],
    ['PNG：7 バイトだけ（1 バイト足りない）', PNG_SIGNATURE.slice(0, 7)],
    ['GIF：5 バイトだけ', ascii('GIF89')],
    ['GIF：版が 88a', ascii('GIF88a')],
    ['GIF：最後が b', ascii('GIF89b')],
    ['GIF：小文字', ascii('gif89a')],
    ['GIF：最後が大文字の A', ascii('GIF89A')],
    ['WebP：11 バイトだけ（1 バイト足りない）', [...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEB')]],
    ['RIFF だが WAVE', [...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WAVE')]],
    ['WEBP の最後が違う', [...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBX')]],
    ['RIFF が RIFX', [...ascii('RIFX'), 0, 0, 0, 0, ...ascii('WEBP')]],
    ['RIFF が小文字', [...ascii('riff'), 0, 0, 0, 0, ...ascii('WEBP')]],
    ['WEBP が小文字', [...ascii('RIFF'), 0, 0, 0, 0, ...ascii('webp')]],
    ['WEBP が、大きさの前にある', [...ascii('RIFF'), ...ascii('WEBP'), 0, 0, 0, 0]],
    ['SVG', ascii('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ['XML 宣言つきの SVG', ascii('<?xml version="1.0"?><svg/>')],
    ['BMP', ascii('BM6\u0000\u0000')],
    ['TIFF（リトルエンディアン）', [0x49, 0x49, 0x2a, 0x00, 0x08]],
    ['TIFF（ビッグエンディアン）', [0x4d, 0x4d, 0x00, 0x2a, 0x00]],
    ['AVIF', [0x00, 0x00, 0x00, 0x20, ...ascii('ftypavif')]],
    ['ICO', [0x00, 0x00, 0x01, 0x00, 0x01]],
    ['PDF', ascii('%PDF-1.7')],
    ['HTML', ascii('<!DOCTYPE html><html></html>')],
    ['文字だけ（署名の 1 文字目だけ同じ）', ascii('JFIF')],
  ])('決まらない：%s', (_name, values) => {
    expect(detectCoverExtension(bytes(...values))).toBeNull();
  });

  it('見るのは先頭だけ：署名のあとが、何であっても決まる', () => {
    expect(detectCoverExtension(paddedTo(JPEG, 1000))).toBe('jpg');
    expect(detectCoverExtension(paddedTo(PNG, 1000))).toBe('png');
    expect(detectCoverExtension(paddedTo(GIF89, 1000))).toBe('gif');
    expect(detectCoverExtension(paddedTo(WEBP, 1000))).toBe('webp');
  });

  it('PNG の署名は、8 バイトの 1 つずつを見る', () => {
    PNG_SIGNATURE.forEach((_value, index) => {
      const broken = Uint8Array.from(PNG_SIGNATURE);
      broken[index] = (broken[index] ?? 0) ^ 0x01;
      expect(detectCoverExtension(broken)).toBeNull();
    });
  });

  it('GIF と WebP の署名も、1 バイトずつを見る', () => {
    for (const [, data] of [GIF89, GIF87, WEBP].map((value) => ['', value] as const)) {
      const length = data === WEBP ? 12 : 6;
      for (let index = 0; index < length; index += 1) {
        if (data === WEBP && index >= 4 && index < 8) {
          continue; // 大きさの 4 バイトは、見ない
        }
        const broken = Uint8Array.from(data);
        broken[index] = (broken[index] ?? 0) ^ 0x20;
        expect(detectCoverExtension(broken)).toBeNull();
      }
    }
  });

  it('途中から始まる入力（subarray）でも、その先頭を見る', () => {
    const large = new Uint8Array(40);
    large.set(PNG, 7);
    expect(detectCoverExtension(large.subarray(7))).toBe('png');
    expect(detectCoverExtension(large.subarray(8))).toBeNull();
  });

  it('入力を書き換えない', () => {
    const copy = Uint8Array.from(JPEG);
    detectCoverExtension(copy);
    expect(copy).toEqual(JPEG);
  });
});

describe('readCover：開いた ZIP から、表紙を取り出す', () => {
  it.each(IMAGES)(
    '%s：種類と、読んだ中身を返す。読む依頼は 1 回で、上限は IMPORT_MAX_COVER_BYTES',
    async (_name, data, expected) => {
      const zip = fakeZip({ 'OEBPS/images/cover.dat': data });
      const cover = await readCover(zip, OPF, item('images/cover.dat'));
      expect(cover).toEqual({ extension: expected, bytes: data });
      expect(zip.requests()).toEqual([
        { name: 'OEBPS/images/cover.dat', maxBytes: IMPORT_MAX_COVER_BYTES },
      ]);
    },
  );

  it.each<[string, string, string, string]>([
    ['OPF と同じフォルダ', OPF, 'cover.jpg', 'OEBPS/cover.jpg'],
    ['OPF が本の直下', 'content.opf', 'images/cover.png', 'images/cover.png'],
    ['1 つ上のフォルダ（`..`）', 'OEBPS/text/content.opf', '../images/c.png', 'OEBPS/images/c.png'],
    ['`%` の列（日本語）', OPF, '%E8%A1%A8%E7%B4%99.png', 'OEBPS/表紙.png'],
    ['`%20`（空白）', OPF, 'my%20cover.jpg', 'OEBPS/my cover.jpg'],
  ])('名前の解決：%s', async (_name, packagePath, href, expectedName) => {
    const zip = fakeZip({ [expectedName]: PNG });
    const cover = await readCover(zip, packagePath, item(href));
    expect(cover).toEqual({ extension: 'png', bytes: PNG });
    expect(zip.requests().map((request) => request.name)).toEqual([expectedName]);
  });

  it('href の拡張子は、種類に関係しない（`.png` の名前で、中身が JPEG）', async () => {
    const zip = fakeZip({ 'OEBPS/c.png': JPEG });
    expect(await readCover(zip, OPF, item('c.png', 'image/png'))).toEqual({
      extension: 'jpg',
      bytes: JPEG,
    });
  });

  it.each<[string, string, Uint8Array, Detected]>([
    ['宣言が image/png で、中身が JPEG', 'image/png', JPEG, 'jpg'],
    ['宣言が image/jpeg で、中身が PNG', 'image/jpeg', PNG, 'png'],
    ['宣言が image/svg+xml で、中身が PNG', 'image/svg+xml', PNG, 'png'],
    ['宣言が text/html で、中身が GIF', 'text/html', GIF89, 'gif'],
    ['宣言が空で、中身が WebP', '', WEBP, 'webp'],
  ])('media-type は、見ない：%s', async (_name, mediaType, data, expected) => {
    const zip = fakeZip({ 'OEBPS/c.dat': data });
    expect(await readCover(zip, OPF, item('c.dat', mediaType))).toEqual({
      extension: expected,
      bytes: data,
    });
  });

  it('表紙の項目がなければ（null）、ZIP を読まず、null', async () => {
    const zip = fakeZip({ 'OEBPS/c.png': PNG });
    expect(await readCover(zip, OPF, null)).toBeNull();
    expect(zip.requests()).toEqual([]);
  });

  it.each<[string, string]>([
    ['URL', 'http://example.com/cover.jpg'],
    ['data:', 'data:image/png;base64,AAAA'],
    ['本の外へ出る', '../../cover.jpg'],
    ['空', ''],
    ['問い合わせつき', 'cover.jpg?x=1'],
    ['絶対パス', '/OEBPS/cover.jpg'],
  ])('href を解決できなければ、ZIP を読まず、null：%s', async (_name, href) => {
    const zip = fakeZip({ 'OEBPS/cover.jpg': JPEG, 'cover.jpg': JPEG, '/OEBPS/cover.jpg': JPEG });
    expect(await readCover(zip, OPF, item(href))).toBeNull();
    expect(zip.requests()).toEqual([]);
  });

  it('解決した名前の項目がなければ、null（読む依頼は 1 回）', async () => {
    const zip = fakeZip({ 'OEBPS/other.jpg': JPEG });
    expect(await readCover(zip, OPF, item('cover.jpg'))).toBeNull();
    expect(zip.requests()).toHaveLength(1);
  });

  it('名前は完全一致で探す（大文字小文字が違えば、ない）', async () => {
    const zip = fakeZip({ 'OEBPS/Cover.JPG': JPEG });
    expect(await readCover(zip, OPF, item('cover.jpg'))).toBeNull();
  });

  it.each<[string, FakeEntry]>([
    ['壊れている（CORRUPT）', { failure: 'CORRUPT' }],
    ['上限を超える（TOO_LARGE）', { failure: 'TOO_LARGE' }],
  ])('項目が %s ときは、null', async (_name, entry) => {
    const zip = fakeZip({ 'OEBPS/cover.jpg': entry });
    expect(await readCover(zip, OPF, item('cover.jpg'))).toBeNull();
  });

  it.each<[string, Uint8Array | string]>([
    ['HTML（エラーページ）', '<!DOCTYPE html><html><body>404</body></html>'],
    ['SVG', '<svg xmlns="http://www.w3.org/2000/svg"/>'],
    ['空', new Uint8Array(0)],
    ['文字だけ', 'JFIF'],
  ])('画像でない中身は、null：%s', async (_name, data) => {
    const zip = fakeZip({ 'OEBPS/cover.jpg': data });
    expect(await readCover(zip, OPF, item('cover.jpg'))).toBeNull();
  });

  it('上限ちょうどの大きさは、取り出せ、1 バイト多いと、null', async () => {
    const atLimit = paddedTo(JPEG, IMPORT_MAX_COVER_BYTES);
    const overLimit = paddedTo(JPEG, IMPORT_MAX_COVER_BYTES + 1);
    const accepted = await readCover(fakeZip({ 'OEBPS/c.jpg': atLimit }), OPF, item('c.jpg'));
    expect(accepted?.extension).toBe('jpg');
    expect(accepted?.bytes.length).toBe(IMPORT_MAX_COVER_BYTES);
    expect(await readCover(fakeZip({ 'OEBPS/c.jpg': overLimit }), OPF, item('c.jpg'))).toBeNull();
  });

  it('ZIP が投げた例外（入力の読み出しの失敗）は、そのまま投げる', async () => {
    const failing = { readBytes: () => Promise.reject(SOURCE_FAILURE) };
    await expect(readCover(failing, OPF, item('cover.jpg'))).rejects.toBe(SOURCE_FAILURE);
  });
});

/** 表紙（PNG）を `OEBPS/images/cover.png` に持つ、小さな EPUB の ZIP。 */
function epubWithCover(
  cover: Uint8Array | string = PNG,
  extra: readonly CraftEntry[] = [],
): Buffer {
  return craftZip([
    { name: 'mimetype', data: 'application/epub+zip' },
    { name: OPF, data: '<package/>' },
    { name: COVER_NAME, data: cover },
    ...extra,
  ]);
}

const COVER_ITEM = item('images/cover.png', 'image/png');

/** 閉じるときに、失敗する入力（閉じる処理そのものは、元の入力に任せる）。 */
function withFailingClose(source: FakeSource): FakeSource {
  return {
    ...source,
    close: async () => {
      await source.close();
      throw CLOSE_FAILURE;
    },
  };
}

describe('extractCoverFromSource：入力を開いて、取り出して、閉じる', () => {
  it('表紙を取り出す。入力は、1 回だけ閉じる', async () => {
    const source = memorySource(epubWithCover());
    expect(await extractCoverFromSource(source, OPF, COVER_ITEM)).toEqual({
      extension: 'png',
      bytes: PNG,
    });
    expect(source.closeCount()).toBe(1);
  });

  it('圧縮（deflate）した表紙も、取り出せる', async () => {
    const compressible = paddedTo(PNG, 5000);
    const source = memorySource(
      craftZip([
        { name: 'mimetype', data: 'application/epub+zip' },
        { name: OPF, data: '<package/>' },
        { name: COVER_NAME, data: compressible, method: 8 },
      ]),
    );
    const cover = await extractCoverFromSource(source, OPF, COVER_ITEM);
    expect(cover).toEqual({ extension: 'png', bytes: compressible });
    expect(source.closeCount()).toBe(1);
  });

  it('表紙の項目が null なら、ZIP を読まずに、閉じて、null', async () => {
    const source = memorySource(epubWithCover());
    expect(await extractCoverFromSource(source, OPF, null)).toBeNull();
    expect(source.reads()).toEqual([]);
    expect(source.closeCount()).toBe(1);
  });

  it('href を解決できなければ、表紙の項目を読まず、null。入力は 1 回閉じる', async () => {
    const source = memorySource(epubWithCover());
    expect(await extractCoverFromSource(source, OPF, item('http://example.com/c.png'))).toBeNull();
    expect(source.closeCount()).toBe(1);
  });

  it('項目がなければ null。入力は 1 回閉じる', async () => {
    const source = memorySource(epubWithCover());
    expect(await extractCoverFromSource(source, OPF, item('images/none.png'))).toBeNull();
    expect(source.closeCount()).toBe(1);
  });

  it('画像でない項目は null', async () => {
    const source = memorySource(epubWithCover('<html></html>'));
    expect(await extractCoverFromSource(source, OPF, COVER_ITEM)).toBeNull();
    expect(source.closeCount()).toBe(1);
  });

  it.each<[string, Uint8Array]>([
    ['ZIP でない（PDF）', Buffer.from('%PDF-1.7\n')],
    ['空', new Uint8Array(0)],
    [
      'mimetype がない ZIP',
      craftZip([
        { name: OPF, data: '<package/>' },
        { name: COVER_NAME, data: PNG },
      ]),
    ],
  ])(
    'EPUB として開けない入力は、null。入力は 1 回だけ閉じる（二重に閉じない）：%s',
    async (_name, data) => {
      const source = memorySource(data);
      expect(await extractCoverFromSource(source, OPF, COVER_ITEM)).toBeNull();
      expect(source.closeCount()).toBe(1);
    },
  );

  it('壊れた表紙の項目（CRC-32 が合わない）は、null', async () => {
    const entries: CraftEntry[] = [
      { name: 'mimetype', data: 'application/epub+zip' },
      { name: COVER_NAME, data: PNG, crc: 0x12345678 },
    ];
    const source = memorySource(craftZip(entries));
    expect(await extractCoverFromSource(source, OPF, COVER_ITEM)).toBeNull();
    expect(source.closeCount()).toBe(1);
  });

  it('上限ちょうどの表紙は取り出せ、1 バイト多いと null（本物の ZIP で）', async () => {
    const atLimit = memorySource(epubWithCover(paddedTo(JPEG, IMPORT_MAX_COVER_BYTES)));
    const accepted = await extractCoverFromSource(atLimit, OPF, COVER_ITEM);
    expect(accepted?.extension).toBe('jpg');
    expect(accepted?.bytes.length).toBe(IMPORT_MAX_COVER_BYTES);
    expect(atLimit.closeCount()).toBe(1);

    const over = memorySource(epubWithCover(paddedTo(JPEG, IMPORT_MAX_COVER_BYTES + 1)));
    expect(await extractCoverFromSource(over, OPF, COVER_ITEM)).toBeNull();
    expect(over.closeCount()).toBe(1);
  });

  it('実際の合成 EPUB（F-03）：判定が返した値で、表紙（PNG）を取り出す', async () => {
    const book = buildF03();
    const inspected = await inspectEpubSource(memorySource(book.epub));
    if (!inspected.ok) {
      throw new Error(`F-03 の判定が、${inspected.error} で断りました`);
    }
    const { packagePath, bibliography } = inspected.value;
    expect(bibliography.cover).not.toBeNull();

    const cover = await extractCoverFromSource(
      memorySource(book.epub),
      packagePath,
      bibliography.cover,
    );

    const entry = readZip(book.epub).entries.find((candidate) =>
      candidate.name.endsWith(book.expected.cover.href),
    );
    expect(entry).toBeDefined();
    expect(cover?.extension).toBe('png');
    expect(cover?.bytes).toEqual(new Uint8Array(entry?.data ?? []));
    expect([...(cover?.bytes.subarray(0, 8) ?? [])]).toEqual(PNG_SIGNATURE);
  });

  describe('入力の読み出しの失敗と、閉じること', () => {
    const book = epubWithCover();

    /** 取り出すまでに、入力が受ける読み出しの数。 */
    async function totalReads(): Promise<number> {
      const probe = memorySource(book);
      await extractCoverFromSource(probe, OPF, COVER_ITEM);
      return probe.reads().length;
    }

    it('読み出しの依頼を、1 つずつ失敗させる（すべての依頼で）：元の例外が、そのまま投げられ、入力は 1 回閉じる', async () => {
      const total = await totalReads();
      expect(total).toBeGreaterThan(3);
      for (let index = 0; index < total; index += 1) {
        const source = memorySource(book, (call) => call.index === index);
        await expect(extractCoverFromSource(source, OPF, COVER_ITEM)).rejects.toBe(SOURCE_FAILURE);
        expect(source.closeCount()).toBe(1);
      }
    });

    it('読み出しの失敗と、閉じるときの失敗が重なると、読み出しの失敗が優先される', async () => {
      const total = await totalReads();
      const source = memorySource(book, (call) => call.index === total - 1);
      const failing = withFailingClose(source);
      await expect(extractCoverFromSource(failing, OPF, COVER_ITEM)).rejects.toBe(SOURCE_FAILURE);
      expect(source.closeCount()).toBe(1);
    });

    it('成功したあとの、閉じるときの失敗は、そのまま投げる', async () => {
      const source = memorySource(book);
      await expect(extractCoverFromSource(withFailingClose(source), OPF, COVER_ITEM)).rejects.toBe(
        CLOSE_FAILURE,
      );
      expect(source.closeCount()).toBe(1);
    });

    it('null を返すときの、閉じるときの失敗も、そのまま投げる（項目がない・表紙の項目が null）', async () => {
      const missing = memorySource(book);
      await expect(
        extractCoverFromSource(withFailingClose(missing), OPF, item('images/none.png')),
      ).rejects.toBe(CLOSE_FAILURE);
      expect(missing.closeCount()).toBe(1);

      const noItem = memorySource(book);
      await expect(extractCoverFromSource(withFailingClose(noItem), OPF, null)).rejects.toBe(
        CLOSE_FAILURE,
      );
      expect(noItem.closeCount()).toBe(1);
    });
  });
});

describe('extractCover：作業コピーのファイルから、取り出す', () => {
  let directory = '';

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'reader-cover-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  function writeBook(name: string, data: Uint8Array): string {
    const path = join(directory, name);
    writeFileSync(path, data);
    return path;
  }

  it('表紙を取り出す', async () => {
    const path = writeBook('book.epub', epubWithCover());
    const cover: CoverImage | null = await extractCover(path, OPF, COVER_ITEM);
    expect(cover).toEqual({ extension: 'png', bytes: PNG });
  });

  it('表紙の項目が null なら、ファイルを開かない（ファイルがなくても、null）', async () => {
    expect(await extractCover(join(directory, 'none.epub'), OPF, null)).toBeNull();
  });

  it('表紙の項目があるのに、ファイルがなければ ENOENT の例外', async () => {
    await expect(extractCover(join(directory, 'none.epub'), OPF, COVER_ITEM)).rejects.toMatchObject(
      {
        code: 'ENOENT',
      },
    );
  });

  it('ディレクトリなら EISDIR の例外', async () => {
    const folder = join(directory, 'folder');
    mkdirSync(folder);
    await expect(extractCover(folder, OPF, COVER_ITEM)).rejects.toMatchObject({ code: 'EISDIR' });
  });

  it('EPUB でないファイルは、null', async () => {
    const path = writeBook('book.pdf', Buffer.from('%PDF-1.7\n'));
    expect(await extractCover(path, OPF, COVER_ITEM)).toBeNull();
  });

  it('成功も、null も、例外も繰り返して、開いたままの記述子が増えない', async () => {
    const good = writeBook('good.epub', epubWithCover());
    const pdf = writeBook('book.pdf', Buffer.from('%PDF-1.7\n'));
    const folder = join(directory, 'folder');
    mkdirSync(folder);
    const before = openFdCount();

    for (let cycle = 0; cycle < CYCLES; cycle += 1) {
      expect((await extractCover(good, OPF, COVER_ITEM))?.extension).toBe('png');
      expect(await extractCover(good, OPF, item('images/none.png'))).toBeNull();
      expect(await extractCover(good, OPF, null)).toBeNull();
      expect(await extractCover(pdf, OPF, COVER_ITEM)).toBeNull();
      await expect(extractCover(folder, OPF, COVER_ITEM)).rejects.toMatchObject({ code: 'EISDIR' });
    }

    expect(openFdCount() - before).toBeLessThanOrEqual(FD_TOLERANCE);
  });
});
