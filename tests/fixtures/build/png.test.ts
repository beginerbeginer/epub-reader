import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { readPngChunks, readPngHeader } from './readers.ts';
import { type Rgb, writePng } from './png.ts';

// tests/fixtures/build/png.ts（本文の図・表紙に使う PNG の書き出し。docs/05 §3.2）の試験。
// 実行：node --test "tests/fixtures/build/*.test.ts"（pnpm test:scripts）。
//
// 書き出した結果は、readers.ts の独立した読み手でチャンクに分け、zlib（inflateSync）で中身を
// 取り出して確かめる。inflateSync は、zlib の頭の2バイトと、末尾の Adler-32 も確かめるので、
// 書き出す側の計算の誤りは、そこで例外になる。

const gradient = (x: number, y: number): Rgb => [x % 256, y % 256, (x + y) % 256];

function hex(text: string): Buffer {
  return Buffer.from(text.replaceAll(/\s+/g, ''), 'hex');
}

function idatOf(png: Buffer): Buffer {
  const chunks = readPngChunks(png).filter((chunk) => chunk.type === 'IDAT');
  assert.equal(chunks.length, 1, 'IDAT は1つだけ');
  return chunks[0]?.data ?? Buffer.alloc(0);
}

interface StoredBlock {
  readonly final: boolean;
  readonly length: number;
}

/**
 * zlib のデータを、圧縮しない（stored）ブロックだけでできているものとして読む。
 * 頭の2バイト、ブロックの並び、末尾の Adler-32（4バイト）に分ける。
 * 圧縮するブロックが混じっていたら、例外にする。
 */
function readStoredZlib(stream: Buffer): {
  header: Buffer;
  blocks: StoredBlock[];
  trailerLength: number;
} {
  const blocks: StoredBlock[] = [];
  let offset = 2;
  for (;;) {
    const head = stream.readUInt8(offset);
    // 先頭の3ビット：最後のブロックか（1ビット）、種類（2ビット。0 が stored）。残りの5ビットは、0
    assert.ok(
      head === 0 || head === 1,
      `位置 ${String(offset)} のブロックは、stored ではない（${String(head)}）`,
    );
    const length = stream.readUInt16LE(offset + 1);
    assert.equal(stream.readUInt16LE(offset + 3), ~length & 0xffff, '長さの否定（NLEN）が合わない');
    blocks.push({ final: head === 1, length });
    offset += 5 + length;
    if (head === 1) break;
  }
  return { header: stream.subarray(0, 2), blocks, trailerLength: stream.length - offset };
}

describe('読み手の確認（書き出す側を確かめる前に、読み手を確かめる）', () => {
  test('よく知られた 1×1 の PNG（別の道具が作ったもの）を、正しく読む', () => {
    const png = hex(`
      89504e470d0a1a0a
      0000000d 49484452 00000001 00000001 08 06 00 00 00 1f15c489
      0000000d 49444154 78da636460f85f0f0002870180 eb47ba92
      00000000 49454e44 ae426082
    `);
    const chunks = readPngChunks(png);
    assert.deepEqual(
      chunks.map((chunk) => chunk.type),
      ['IHDR', 'IDAT', 'IEND'],
    );
    assert.ok(chunks.every((chunk) => chunk.crcOk));
    assert.deepEqual(readPngHeader(chunks[0] ?? assert.fail()), {
      width: 1,
      height: 1,
      bitDepth: 8,
      colorType: 6,
      compression: 0,
      filter: 0,
      interlace: 0,
    });
  });

  test('署名の違い、途中で切れたチャンク、末尾の余り、CRC の違いを、見逃さない', () => {
    const good = writePng(2, 2, gradient);
    assert.throws(() => readPngChunks(Buffer.from('not a png')), /署名/);
    assert.throws(
      () => readPngChunks(good.subarray(0, good.length - 1)),
      /途中で切れている|足りない/,
    );
    assert.throws(() => readPngChunks(Buffer.concat([good, Buffer.from([0])])), /途中で切れている/);
    const broken = Buffer.from(good);
    broken.writeUInt8(broken.readUInt8(broken.length - 1) ^ 0xff, broken.length - 1);
    assert.equal(readPngChunks(broken).at(-1)?.crcOk, false);
  });
});

describe('writePng', () => {
  test('署名のあと、IHDR → IDAT → IEND の順に、すべて CRC が正しく、余りがない', () => {
    const png = writePng(5, 3, gradient);
    assert.deepEqual(
      readPngChunks(png).map((chunk) => chunk.type),
      ['IHDR', 'IDAT', 'IEND'],
    );
    assert.ok(readPngChunks(png).every((chunk) => chunk.crcOk));
    assert.equal(readPngChunks(png).at(-1)?.data.length, 0, 'IEND は空');
  });

  test('IHDR：幅・高さ、8ビット、RGB（色の種類 2）、圧縮 0、フィルター 0、インターレースなし', () => {
    const header = readPngHeader(readPngChunks(writePng(5, 3, gradient))[0] ?? assert.fail());
    assert.deepEqual(header, {
      width: 5,
      height: 3,
      bitDepth: 8,
      colorType: 2,
      compression: 0,
      filter: 0,
      interlace: 0,
    });
  });

  test('画素が、与えた関数どおりに取り出せる（各行の先頭は、フィルター 0）', () => {
    const width = 5;
    const height = 3;
    const raw = inflateSync(idatOf(writePng(width, height, gradient)));
    assert.equal(raw.length, height * (1 + 3 * width));
    for (let y = 0; y < height; y++) {
      const row = y * (1 + 3 * width);
      assert.equal(raw[row], 0, `${String(y)} 行目のフィルター`);
      for (let x = 0; x < width; x++) {
        assert.deepEqual(
          [...raw.subarray(row + 1 + 3 * x, row + 4 + 3 * x)],
          [...gradient(x, y)],
          `(${String(x)}, ${String(y)})`,
        );
      }
    }
  });

  test('zlib の頭の2バイトは 78 01。最小の 1×1 は、1つの最後のブロックになる', () => {
    const { header, blocks, trailerLength } = readStoredZlib(idatOf(writePng(1, 1, gradient)));
    assert.equal(header.toString('hex'), '7801');
    assert.deepEqual(blocks, [{ final: true, length: 4 }]);
    assert.equal(trailerLength, 4, '末尾は Adler-32 の4バイトだけ');
  });

  // stored ブロックは、1つに 65535 バイトまで。境目の前後で、分け方を確かめる。
  // 元のデータの大きさは、高さ × (1 + 3 × 幅)。
  for (const [name, width, height, rawLength, expected] of [
    ['ちょうど 65535 バイト', 28, 771, 65535, [{ final: true, length: 65535 }]],
    [
      '65536 バイト（1バイトだけ次のブロックへ）',
      1,
      16384,
      65536,
      [
        { final: false, length: 65535 },
        { final: true, length: 1 },
      ],
    ],
    [
      '131070 バイト（ちょうど2ブロック。空の3つ目は作らない）',
      28,
      1542,
      131070,
      [
        { final: false, length: 65535 },
        { final: true, length: 65535 },
      ],
    ],
  ] as const) {
    test(`ブロックの分け方：${name}`, () => {
      const idat = idatOf(writePng(width, height, gradient));
      const { blocks, trailerLength } = readStoredZlib(idat);
      assert.deepEqual(blocks, expected);
      assert.equal(trailerLength, 4);
      const raw = inflateSync(idat);
      assert.equal(raw.length, rawLength);
      // 最後の画素まで、取り出せる
      const lastRow = (height - 1) * (1 + 3 * width);
      assert.deepEqual(
        [...raw.subarray(lastRow + 1 + 3 * (width - 1))],
        [...gradient(width - 1, height - 1)],
      );
    });
  }

  test('別の実装（Python の zlib、圧縮レベル 0）で組んだ見本と、バイト単位で一致する', () => {
    // 3×2 の6色。python3 -I で、署名・IHDR・IDAT（zlib.compress(raw, 0)）・IEND を、struct と zlib.crc32 で組んだ
    const colors: Rgb[][] = [
      [
        [255, 0, 0],
        [0, 255, 0],
        [0, 0, 255],
      ],
      [
        [255, 255, 255],
        [128, 128, 128],
        [0, 0, 0],
      ],
    ];
    const expected = hex(`
      89504e470d0a1a0a
      0000000d49484452000000030000000208020000001216f14d
      0000001f494441547801011400ebff00ff000000ff000000ff00ffffff8080800000004c4f077b45e48740
      0000000049454e44ae426082
    `);
    const png = writePng(3, 2, (x, y) => colors[y]?.[x] ?? assert.fail());
    assert.equal(png.toString('hex'), expected.toString('hex'));
  });

  test('同じ入力から、同じバイト列になる', () => {
    assert.deepEqual(writePng(7, 4, gradient), writePng(7, 4, gradient));
  });

  test('幅や高さが、1以上の整数でないと、例外にする', () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() => writePng(bad, 1, gradient), RangeError, `幅 ${String(bad)}`);
      assert.throws(() => writePng(1, bad, gradient), RangeError, `高さ ${String(bad)}`);
    }
  });

  test('画素の値が、0〜255 の整数でないと、どの画素の、どの色かを添えて例外にする', () => {
    // 範囲外の値を、そのままバイトに入れると、黙って 256 で割った余りになり、画像が壊れる
    const channels = ['赤', '緑', '青'] as const;
    for (const [channel, label] of channels.entries()) {
      for (const bad of [256, -1, 1.5, Number.NaN]) {
        assert.throws(
          () =>
            writePng(3, 3, (x, y): Rgb => {
              const rgb: [number, number, number] = [0, 0, 0];
              if (x === 2 && y === 1) rgb[channel] = bad;
              return rgb;
            }),
          { name: 'RangeError', message: /\(2, 1\)/ },
          `${label} ${String(bad)}`,
        );
      }
    }
  });

  test('0 と 255 は、範囲の中（境目の値）', () => {
    const raw = inflateSync(idatOf(writePng(2, 1, (x) => (x === 0 ? [0, 0, 0] : [255, 255, 255]))));
    assert.deepEqual([...raw], [0, 0, 0, 0, 255, 255, 255]);
  });

  test('Adler-32 の上位ビットが立つ画像（4×4 の真っ白）でも、書ける', () => {
    // 末尾の Adler-32 は 32ビットの符号なし整数。JavaScript のビット演算は符号つきなので、
    // 上位ビットが立つとき（このデータの b = 56208 ≥ 32768）に、符号が付いたまま書こうとして失敗しないか
    const raw = inflateSync(idatOf(writePng(4, 4, () => [255, 255, 255])));
    assert.equal(raw.length, 4 * (1 + 3 * 4));
    assert.equal(
      raw.subarray(1, 13).every((byte) => byte === 255),
      true,
    );
  });
});
