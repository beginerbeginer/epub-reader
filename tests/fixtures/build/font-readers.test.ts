import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildFont, type FontSpec } from './font.ts';
import { readFont, sumOfWords } from './font-readers.ts';

// tests/fixtures/build/font-readers.ts（試験用フォントの、独立した読み手。docs/05 §3.2）の試験。
// 実行：node --test "tests/fixtures/build/*.test.ts"（pnpm test:scripts）。
//
// font.ts が書いた正しいフォントを読めることは、font.test.ts と f09.test.ts が、この読み手を使って確かめている。
// ここでは、読み手そのものを確かめる。確かめることは、2つある。
// 1. 読んだ値が、決まった場所のバイトから来ること。font.ts は、日時などの欄を 0 で書くので、読む場所が1バイト
//    ずれても、同じ 0 が読める。そこで、書かれた正しいフォントの欄に、目印の値を書き込んでから読む。
// 2. 読めない形のフォントは、黙って読み飛ばさず、メッセージの決まった例外にすること。メッセージを、そのまま
//    比べる。数や名前をメッセージに書いているので、取り違えも、ここで見つかる。
//
// あえてやらなかったこと：
// - 全部の欄に、目印の値を書かない。書いて読み戻す欄は、font.ts が 0 などの決まった値で書く欄と、読み手が
//   検査して、別の値なら例外にする欄に絞る。ほかの欄は、font.test.ts が、字形ごとに違う値で確かめている。
// - 書き込みに、読み手（readFont）を使わない。表の場所は、表ディレクトリをこのファイルの中で歩いて探す。
//   読み手が間違えていても、書き込みの場所が、いっしょに間違えないようにする。

const SPEC: FontSpec = {
  familyName: 'ReaderCheck',
  unitsPerEm: 1000,
  notdefAdvance: 1000,
  glyphs: [
    { char: 'A', advance: 2000 },
    { char: 'B', advance: 1000 },
    { char: ' ', advance: 500 },
  ],
};
/** 字形の数（.notdef、A、B、空白）。空白だけ、輪郭がない。 */
const GLYPH_COUNT = 4;
/** cmap の区間の数（A、B、空白、最後の印）。 */
const SEGMENT_COUNT = 4;
const GOOD = buildFont(SPEC);

interface Place {
  /** 表ディレクトリの、この表の行の先頭。 */
  readonly entry: number;
  readonly offset: number;
  readonly length: number;
}

/** 表ディレクトリを歩いて、表の場所を探す（読み手を使わない）。 */
function locate(font: Buffer, tag: string): Place {
  const count = font.readUInt16BE(4);
  for (let index = 0; index < count; index += 1) {
    const entry = 12 + 16 * index;
    if (font.toString('latin1', entry, entry + 4) === tag) {
      return {
        entry,
        offset: font.readUInt32BE(entry + 8),
        length: font.readUInt32BE(entry + 12),
      };
    }
  }
  throw new Error(`試験の間違い：${tag} の表がない`);
}

/** 正しいフォントの写しを作って、直す。元は変わらない。 */
function patched(edit: (font: Buffer) => void): Buffer {
  const copy = Buffer.from(GOOD);
  edit(copy);
  return copy;
}

/** 字形 n の、glyf の中の先頭の位置。 */
function glyphStart(font: Buffer, glyph: number): number {
  const loca = locate(font, 'loca').offset;
  return locate(font, 'glyf').offset + 2 * font.readUInt16BE(loca + 2 * glyph);
}

function unreadable(font: Uint8Array, message: string): void {
  assert.throws(() => readFont(font), { message: `フォントを読めない：${message}` });
}

describe('readFont：読んだ値は、決まった場所のバイトから来る', () => {
  test('元にした正しいフォントは、字形4つ、区間4つ。目印の値を書き込む前の確認', () => {
    const font = readFont(GOOD);
    assert.equal(font.numGlyphs, GLYPH_COUNT);
    assert.equal(font.cmapSegmentCount, SEGMENT_COUNT);
    assert.deepEqual(font.pointCounts, [4, 4, 4, 0]);
  });

  test('head：checkSumAdjustment、flags、created、modified、外枠は、目印の値を書き込むと、そのとおりに読める', () => {
    const font = readFont(
      patched((bytes) => {
        const head = locate(bytes, 'head').offset;
        bytes.writeUInt32BE(0x11223344, head + 8);
        bytes.writeUInt16BE(0x5566, head + 16);
        bytes.writeBigUInt64BE(0x0102030405060708n, head + 20);
        bytes.writeBigUInt64BE(0x1112131415161718n, head + 28);
        bytes.writeInt16BE(-0x0102, head + 36);
        bytes.writeInt16BE(0x0304, head + 38);
        bytes.writeInt16BE(0x0506, head + 40);
        bytes.writeInt16BE(0x0708, head + 42);
      }),
    );
    assert.equal(font.head.checkSumAdjustment, 0x11223344);
    assert.equal(font.head.flags, 0x5566);
    assert.equal(font.head.created, 0x0102030405060708n);
    assert.equal(font.head.modified, 0x1112131415161718n);
    assert.deepEqual(font.head.box, { xMin: -0x0102, yMin: 0x0304, xMax: 0x0506, yMax: 0x0708 });
  });

  test('head の indexToLocFormat は、0 だけを読む。上位バイトだけ、下位バイトだけが 0 でなくても、例外', () => {
    const message = 'loca は、短い形式（indexToLocFormat 0）だけを読む';
    unreadable(
      patched((bytes) => (bytes[locate(bytes, 'head').offset + 50] = 1)),
      message,
    );
    unreadable(
      patched((bytes) => (bytes[locate(bytes, 'head').offset + 51] = 1)),
      message,
    );
  });

  test('輪郭が2つの字形：輪郭の数と、最後の輪郭の終わりの点（= 点の数 - 1）を、決まった場所から読む', () => {
    const font = readFont(
      patched((bytes) => {
        const start = glyphStart(bytes, 1);
        bytes.writeInt16BE(2, start); // numberOfContours
        bytes.writeUInt16BE(3, start + 10); // endPtsOfContours[0]
        bytes.writeUInt16BE(7, start + 12); // endPtsOfContours[1]
      }),
    );
    assert.equal(font.contourCounts[1], 2);
    assert.equal(font.pointCounts[1], 8);
    // 隣の字形は、影響を受けない
    assert.deepEqual(font.contourCounts, [1, 2, 1, 0]);
    assert.deepEqual(font.pointCounts, [4, 8, 4, 0]);
  });

  test('cmap の区間：始まりから終わりまでの文字を、1つずつ、字形番号（文字 + 差。16ビットで折り返す）に対応させる', () => {
    // 区間は、文字の昇順（空白、A、B、最後の印）。A の区間の終わりを D に伸ばす。A〜D が、字形 1〜4 になる
    const font = readFont(
      patched((bytes) => {
        const endCodes = locate(bytes, 'cmap').offset + 12 + 14;
        bytes.writeUInt16BE(0x44, endCodes + 2);
      }),
    );
    assert.deepEqual(
      font.cmap,
      new Map([
        [0x20, 3],
        [0x41, 1],
        [0x42, 2],
        [0x43, 3],
        [0x44, 4],
      ]),
    );
  });

  test('読み取りの入力が、大きな Buffer の一部（byteOffset が 0 でない）でも、同じ結果になる', () => {
    const wrapped = Buffer.concat([Buffer.alloc(8, 0xff), GOOD]).subarray(8);
    assert.notEqual(wrapped.byteOffset, 0);
    assert.deepEqual(readFont(wrapped), readFont(GOOD));
  });
});

describe('readFont：読めない形のフォントは、メッセージの決まった例外にする', () => {
  test('12バイトより短ければ例外。ちょうど12バイトは、短さの例外にしない（表がないことの例外になる）', () => {
    unreadable(Buffer.alloc(11), '12バイトより短い');
    const header = Buffer.alloc(12);
    header.writeUInt32BE(0x00010000, 0);
    unreadable(header, 'head の表がない');
  });

  test('sfnt の版が違えば、版の値（16進）をメッセージに書いて、例外にする', () => {
    unreadable(
      patched((bytes) => bytes.writeUInt32BE(0x4f54544f, 0)),
      'sfnt の版が 0x00010000 でない（0x4f54544f）',
    );
  });

  test('表ディレクトリがファイルより長ければ例外。ちょうど収まるなら、その検査は通る（1表で 28 バイト、2表で 44 バイト）', () => {
    const only = (tables: number, length: number): Buffer => {
      const bytes = Buffer.alloc(length);
      bytes.writeUInt32BE(0x00010000, 0);
      bytes.writeUInt16BE(tables, 4);
      return bytes;
    };
    unreadable(only(1, 27), '表ディレクトリがファイルより長い');
    unreadable(only(1, 28), 'head の表がない');
    unreadable(only(2, 43), '表ディレクトリがファイルより長い');
    unreadable(only(2, 44), 'head の表がない');
  });

  test('表がファイルの外に出ていれば、表の名前（4バイトを Latin-1 で読む）を書いて、例外にする', () => {
    const outside = (edit?: (bytes: Buffer, entry: number) => void): Buffer =>
      patched((bytes) => {
        const { entry } = locate(bytes, 'glyf');
        edit?.(bytes, entry);
        bytes.writeUInt32BE(0xffff, entry + 12);
      });
    unreadable(outside(), 'glyf の表がファイルの外に出ている');
    // 名前の4バイト目が ASCII でなくても、1バイトを1文字として読む（UTF-8 なら、1文字にまとまらない）
    unreadable(
      outside((bytes, entry) => (bytes[entry + 3] = 0xe9)),
      'glyé の表がファイルの外に出ている',
    );
  });

  test('必要な10の表のどれかがなければ、その表の名前を書いて、例外にする', () => {
    const required = [
      'head',
      'hhea',
      'maxp',
      'hmtx',
      'loca',
      'glyf',
      'cmap',
      'name',
      'OS/2',
      'post',
    ];
    for (const tag of required) {
      const font = patched((bytes) => (bytes[locate(bytes, tag).entry] = 0x58));
      unreadable(font, `${tag} の表がない`);
    }
  });

  test('numberOfHMetrics が字形の数と違えば、例外（送り幅だけの省略形は読まない）', () => {
    unreadable(
      patched((bytes) => bytes.writeUInt16BE(GLYPH_COUNT - 1, locate(bytes, 'hhea').offset + 34)),
      'numberOfHMetrics が字形の数と違う（送り幅だけの省略形は読まない）',
    );
  });

  test('hmtx の長さが、字形の数の4倍（16）と違えば、2つの長さを書いて、例外にする', () => {
    const resized = (length: number): Buffer =>
      patched((bytes) => bytes.writeUInt32BE(length, locate(bytes, 'hmtx').entry + 12));
    unreadable(resized(20), 'hmtx の長さが 16 でない（20）');
    unreadable(resized(12), 'hmtx の長さが 16 でない（12）');
  });

  test('loca の長さが、(字形の数 + 1) の2倍（10）と違えば、2つの長さを書いて、例外にする', () => {
    const resized = (length: number): Buffer =>
      patched((bytes) => bytes.writeUInt32BE(length, locate(bytes, 'loca').entry + 12));
    unreadable(resized(12), 'loca の長さが 10 でない（12）');
    unreadable(resized(8), 'loca の長さが 10 でない（8）');
  });

  test('字形の終わりが始まりより前なら例外。終わりが glyf の外でも例外（どちらか一方だけでも）', () => {
    const range = 'の範囲が逆、または glyf の外に出ている';
    const setLoca = (bytes: Buffer, index: number, value: number): void => {
      bytes.writeUInt16BE(value, locate(bytes, 'loca').offset + 2 * index);
    };
    // 字形 1 は、始まり 80、終わり 68（glyf の中）。逆だけ
    unreadable(
      patched((bytes) => {
        setLoca(bytes, 1, 40);
      }),
      `字形 1 ${range}`,
    );
    // 字形 3 は、始まり 102（glyf の長さ）、終わり 400。外だけ
    unreadable(
      patched((bytes) => {
        setLoca(bytes, 4, 200);
      }),
      `字形 3 ${range}`,
    );
  });

  test('複合字形（輪郭の数が負）は例外。輪郭の数が 0 で、データがある字形も、例外（点の数を決められない）', () => {
    unreadable(
      patched((bytes) => bytes.writeInt16BE(-1, glyphStart(bytes, 1))),
      '字形 1 は複合字形（読まない）',
    );
    unreadable(
      patched((bytes) => bytes.writeInt16BE(0, glyphStart(bytes, 1))),
      '字形 1 は、データがあるのに輪郭が 0 個（読まない）',
    );
  });

  test('cmap の版は 0、符号化レコードは 1 件だけ。どの1バイトが違っても、例外', () => {
    const message = 'cmap は、版 0・符号化レコード 1 件だけを読む';
    const cases: readonly (readonly [number, number])[] = [
      [0, 1], // 版の上位バイト
      [1, 1], // 版の下位バイト
      [2, 1], // レコード数の上位バイト
      [3, 2], // レコード数の下位バイト
    ];
    for (const [position, value] of cases) {
      unreadable(
        patched((bytes) => (bytes[locate(bytes, 'cmap').offset + position] = value)),
        message,
      );
    }
  });

  test('cmap のレコードは Windows・Unicode BMP（3, 1）だけ。どの1バイトが違っても、例外', () => {
    const message = 'cmap のレコードは、Windows・Unicode BMP（3, 1）だけを読む';
    const cases: readonly (readonly [number, number])[] = [
      [4, 1], // プラットフォームの上位バイト
      [5, 0], // プラットフォームの下位バイト
      [6, 1], // 符号化の上位バイト
      [7, 0], // 符号化の下位バイト
    ];
    for (const [position, value] of cases) {
      unreadable(
        patched((bytes) => (bytes[locate(bytes, 'cmap').offset + position] = value)),
        message,
      );
    }
  });

  test('cmap の形式は 4 だけ。上位バイトが違っても、下位バイトが違っても、例外', () => {
    const message = 'cmap の形式は 4 だけを読む';
    // 部分表の場所は、cmap の先頭から 12 バイト目（font.ts が決めている）
    unreadable(
      patched((bytes) => (bytes[locate(bytes, 'cmap').offset + 12] = 1)),
      message,
    );
    unreadable(
      patched((bytes) => (bytes[locate(bytes, 'cmap').offset + 13] = 12)),
      message,
    );
  });

  test('cmap の idRangeOffset が 0 でなければ、例外（どの区間でも）', () => {
    // 部分表の中の idRangeOffset の並びは、14 + 2n（終わり）+ 2 + 2n（始まり）+ 2n（差）の先
    const idRangeOffsets = 12 + 14 + 2 * SEGMENT_COUNT + 2 + 2 * SEGMENT_COUNT + 2 * SEGMENT_COUNT;
    for (let segment = 0; segment < SEGMENT_COUNT; segment += 1) {
      unreadable(
        patched((bytes) =>
          bytes.writeUInt16BE(2, locate(bytes, 'cmap').offset + idRangeOffsets + 2 * segment),
        ),
        'cmap の idRangeOffset は 0 だけを読む',
      );
    }
  });

  test('name のレコードは Windows・Unicode BMP・英語（米国）だけ。どの欄が違っても、どのレコードでも、例外', () => {
    const message = 'name のレコードは、Windows・Unicode BMP・英語（米国）だけを読む';
    for (const record of [0, 5]) {
      for (const field of [0, 2, 4]) {
        unreadable(
          patched((bytes) =>
            bytes.writeUInt16BE(0x0002, locate(bytes, 'name').offset + 6 + 12 * record + field),
          ),
          message,
        );
      }
    }
  });

  test('name の文字列の長さが奇数なら、例外（UTF-16BE は2バイトで1文字）', () => {
    unreadable(
      patched((bytes) => {
        const record = locate(bytes, 'name').offset + 6;
        bytes.writeUInt16BE(bytes.readUInt16BE(record + 8) + 1, record + 8);
      }),
      'UTF-16BE の文字列の長さが奇数',
    );
  });
});

describe('sumOfWords：32ビット語の和', () => {
  test('語ごとに足す。4バイトに満たない末尾は、0 で埋めて数える', () => {
    assert.equal(sumOfWords(Buffer.from([0, 0, 0, 1, 0, 0, 0, 2])), 3);
    assert.equal(sumOfWords(Buffer.from([0, 0, 0, 1, 0x80])), 0x80000001);
    assert.equal(sumOfWords(Buffer.from([0, 0, 0, 0, 0xab, 0xcd])), 0xabcd0000);
  });

  test('和は 2 の 32 乗で折り返す', () => {
    assert.equal(sumOfWords(Buffer.from([0xff, 0xff, 0xff, 0xff, 0, 0, 0, 2])), 1);
  });

  test('空なら 0。Buffer の一部（byteOffset が 0 でない）でも、その範囲だけを数える', () => {
    assert.equal(sumOfWords(Buffer.alloc(0)), 0);
    assert.equal(sumOfWords(Buffer.from([9, 9, 0, 0, 0, 1]).subarray(2)), 1);
  });
});
