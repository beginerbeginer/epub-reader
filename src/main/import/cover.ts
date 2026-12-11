import { IMPORT_MAX_COVER_BYTES } from '../../shared/constants.ts';
import type { COVER_EXTENSIONS } from '../../shared/constants.ts';
import { openEpubZip } from './epub-zip.ts';
import type { EpubZip } from './epub-zip.ts';
import { resolveHref } from './href.ts';
import type { ManifestItem } from './opf.ts';
import { openFileSource } from './zip-source.ts';
import type { ZipSource } from './zip-source.ts';

// 表紙の取り出し（詳細設計§9.8.2。M2-08b）。
// 判定（`inspectEpub`。§9.7）が返した表紙の項目を、ZIP から取り出し、保存するバイト列と拡張子にする。
// 種類（拡張子）は、中身の先頭のバイト列で決める。表紙がない・取り出せない・画像でない、は、すべて `null`（表紙なし。FR-LIB-02）。
// 表紙のファイルへの保存は、ここではしない（M2-08c）。
//
// あえてやらなかったこと：
// - manifest の `media-type` を信じること。宣言と中身が違う本がある。保存名の拡張子と、`app://cover/` が返す
//   `Content-Type`（§7.3）が、中身と食い違わないように、中身で決める。
// - SVG を表紙にすること。画像の中に、スクリプトや外部の参照を持てる。取り込む種類を増やす理由が、ない。
// - 表紙の縮小・変換、画素数の上限。保存するのは、元のバイト列。バイト数の上限（`IMPORT_MAX_COVER_BYTES`）だけを置く。
// - 表紙の先頭だけを読んで、種類を先に確かめること。保存する中身が全部必要で、上限が小さい。種類が合わない本は、まれ。
// - 表紙の項目の `href` の拡張子で、種類を決めること。
// - 同じファイルを、判定の中で、開いたまま読むこと。判定は ZIP を返さない（§9.7）。ここで、もう一度開く。

/** 保存する表紙の拡張子（`COVER_EXTENSIONS` のうち、中身から決められるもの。`jpeg` は、`jpg` に決める）。 */
export type CoverImageExtension = Extract<
  (typeof COVER_EXTENSIONS)[number],
  'jpg' | 'png' | 'gif' | 'webp'
>;

/** 保存する表紙（拡張子は、中身の先頭のバイト列で決める）。 */
export interface CoverImage {
  readonly extension: CoverImageExtension;
  readonly bytes: Uint8Array;
}

const JPEG_SIGNATURE = Uint8Array.of(0xff, 0xd8, 0xff);
const PNG_SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
const GIF_87A_SIGNATURE = new TextEncoder().encode('GIF87a');
const GIF_89A_SIGNATURE = new TextEncoder().encode('GIF89a');
const RIFF_SIGNATURE = new TextEncoder().encode('RIFF');
const WEBP_SIGNATURE = new TextEncoder().encode('WEBP');
/** RIFF の署名のあとの、全体の大きさ（4 バイト）。WebP の署名は、その後ろに来る。値は、見ない。 */
const RIFF_SIZE_BYTES = 4;

/** `bytes` の `offset` から、`expected` と同じバイト列が続くか。足りなければ、範囲の外（`undefined`）と比べて、同じではない。 */
function hasBytesAt(bytes: Uint8Array, offset: number, expected: Uint8Array): boolean {
  return expected.every((value, index) => bytes[offset + index] === value);
}

/** 先頭のバイト列で、画像の種類を決める。対応する種類（JPEG・PNG・GIF・WebP）でなければ `null`。 */
export function detectCoverExtension(bytes: Uint8Array): CoverImageExtension | null {
  if (hasBytesAt(bytes, 0, JPEG_SIGNATURE)) {
    return 'jpg';
  }
  if (hasBytesAt(bytes, 0, PNG_SIGNATURE)) {
    return 'png';
  }
  if (hasBytesAt(bytes, 0, GIF_87A_SIGNATURE) || hasBytesAt(bytes, 0, GIF_89A_SIGNATURE)) {
    return 'gif';
  }
  if (
    hasBytesAt(bytes, 0, RIFF_SIGNATURE) &&
    hasBytesAt(bytes, RIFF_SIGNATURE.length + RIFF_SIZE_BYTES, WEBP_SIGNATURE)
  ) {
    return 'webp';
  }
  return null;
}

/**
 * 表紙の項目を、開いた ZIP から取り出す。取り出せなければ `null`（表紙なし）。
 * ZIP の入力の読み出しの失敗は、例外のまま投げる（判定のあとに、同じファイルが読めなくなるのは、データフォルダの異常）。
 */
export async function readCover(
  zip: Pick<EpubZip, 'readBytes'>,
  packagePath: string,
  item: ManifestItem | null,
): Promise<CoverImage | null> {
  if (item === null) {
    return null;
  }
  const name = resolveHref(packagePath, item.href);
  if (name === null) {
    return null;
  }
  const read = await zip.readBytes(name, IMPORT_MAX_COVER_BYTES);
  if (!read.ok || read.value === null) {
    return null;
  }
  const extension = detectCoverExtension(read.value);
  return extension === null ? null : { extension, bytes: read.value };
}

/**
 * `source`（EPUB の ZIP）を開いて、表紙を取り出し、閉じる。`inspectEpubSource`（§9.7）と同じ持ち主の決まり：
 * `source` の持ち主になり、成功・`null`・例外の、どの場合も、返す前に 1 回だけ閉じる。
 * 読む途中の例外は、閉じるときの失敗より優先して投げる。
 */
export async function extractCoverFromSource(
  source: ZipSource,
  packagePath: string,
  item: ManifestItem | null,
): Promise<CoverImage | null> {
  if (item === null) {
    await source.close();
    return null;
  }
  const opened = await openEpubZip(source);
  if (!opened.ok) {
    // 開けなかったときは、openEpubZip が、すでに source を閉じている
    return null;
  }
  const zip = opened.value;
  let cover: CoverImage | null;
  try {
    cover = await readCover(zip, packagePath, item);
  } catch (error) {
    await zip.close().catch(() => undefined);
    throw error;
  }
  await zip.close();
  return cover;
}

/** 作業コピーのファイルから、表紙を取り出す。`item` が `null` のときは、ファイルを開かない。 */
export async function extractCover(
  path: string,
  packagePath: string,
  item: ManifestItem | null,
): Promise<CoverImage | null> {
  if (item === null) {
    return null;
  }
  return extractCoverFromSource(await openFileSource(path), packagePath, item);
}
