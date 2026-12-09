import { crc32 } from 'node:zlib';

// 合成EPUBに入れる PNG（本文の図、表紙）の書き出し（docs/05 §3.2）。
//
// 同じ入力から、いつ、どこで書いても、同じバイト列になる PNG を書く。
//
// あえてやらなかったこと：
// - 画像のデータは、圧縮しない。zlib の中身を、圧縮しないブロック（stored）だけで書く。deflate の出力は、
//   zlib の版や CPU の命令で変わることがあり、同じ入力から同じバイト列にならない（zip.ts と同じ理由）。
//   図は小さく単純なので、圧縮しなくても大きさは困らない。
// - IHDR・IDAT・IEND のほかのチャンク（作成時刻の tIME、色空間、文字情報など）を付けない。時刻のように
//   書くたびに変わる値が入る余地を、なくす。
// - 色の種類は RGB（各8ビット）だけ。透明も、パレットも、16ビットも、必要になるまで書かない。
// - 行のフィルターは、使わない（種類 0）。フィルターは圧縮の効きを良くするためのもので、圧縮しないなら要らない。
// - 画像の大きさの上限は決めない。大きすぎれば、メモリが足りずに失敗する。

/** 赤・緑・青。それぞれ 0〜255 の整数。 */
export type Rgb = readonly [number, number, number];

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** stored ブロックの1つに入る、最大のバイト数（長さの欄が16ビットのため）。 */
const MAX_STORED_BLOCK = 0xffff;
/** Adler-32 の法（65521 は、65536 より小さい最大の素数）。 */
const ADLER_MODULUS = 65521;

function checkSize(label: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${label}は1以上の整数にする：${String(value)}`);
  }
}

function checkChannel(value: number, x: number, y: number): void {
  // 範囲外の値を、そのままバイトに入れると、黙って 256 で割った余りになり、画像が壊れる
  if (!Number.isInteger(value) || value < 0 || value > 255) {
    throw new RangeError(
      `画素 (${String(x)}, ${String(y)}) の値が、0〜255 の整数でない：${String(value)}`,
    );
  }
}

function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (const byte of data) {
    a = (a + byte) % ADLER_MODULUS;
    b = (b + a) % ADLER_MODULUS;
  }
  return ((b << 16) | a) >>> 0;
}

/** zlib の形式にする。頭の2バイト、stored ブロックの並び、末尾の Adler-32。 */
function zlibStored(raw: Buffer): Buffer {
  const parts: Buffer[] = [Buffer.from([0x78, 0x01])];
  for (let offset = 0; offset < raw.length; offset += MAX_STORED_BLOCK) {
    const length = Math.min(MAX_STORED_BLOCK, raw.length - offset);
    const header = Buffer.alloc(5);
    // 先頭の3ビット：最後のブロックなら 1（1ビット）、種類は 0 = stored（2ビット）。残りは 0
    header.writeUInt8(offset + length === raw.length ? 1 : 0, 0);
    header.writeUInt16LE(length, 1);
    header.writeUInt16LE(~length & 0xffff, 3); // 長さの否定（誤り検出用）
    parts.push(header, raw.subarray(offset, offset + length));
  }
  const trailer = Buffer.alloc(4);
  trailer.writeUInt32BE(adler32(raw));
  parts.push(trailer);
  return Buffer.concat(parts);
}

function chunk(type: string, data: Buffer): Buffer {
  const typeBytes = Buffer.from(type, 'latin1');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(data, crc32(typeBytes))); // 種類とデータをつないだものの CRC
  return Buffer.concat([length, typeBytes, data, crc]);
}

/** 幅 × 高さの画像を、画素ごとに pixel(x, y)（左上が原点）で色を決めて、PNG にする。 */
export function writePng(
  width: number,
  height: number,
  pixel: (x: number, y: number) => Rgb,
): Buffer {
  checkSize('幅', width);
  checkSize('高さ', height);

  const rowLength = 1 + 3 * width; // 先頭の1バイトは、行のフィルターの種類（0 = なし）
  const raw = Buffer.alloc(rowLength * height); // 0 で埋まる。フィルターの種類もここで 0 になる
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [red, green, blue] = pixel(x, y);
      for (const value of [red, green, blue]) {
        checkChannel(value, x, y);
      }
      const at = y * rowLength + 1 + 3 * x;
      raw[at] = red;
      raw[at + 1] = green;
      raw[at + 2] = blue;
    }
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.writeUInt8(8, 8); // ビット深度
  header.writeUInt8(2, 9); // 色の種類：RGB
  // 10〜12 バイト目（圧縮方式、フィルター方式、インターレース）は、すべて 0

  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', zlibStored(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
