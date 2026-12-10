import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, test } from 'node:test';
import {
  buildFont,
  encryptionXml,
  IDPF_OBFUSCATION_ALGORITHM,
  type FontSpec,
  obfuscateIdpf,
} from './font.ts';
import { deobfuscateIdpf, readFont, sumOfWords, textAdvance } from './font-readers.ts';

// tests/fixtures/build/font.ts（試験用フォントの書き手と、IDPF の難読化。docs/05 §3.5）の試験。
// 実行：node --test "tests/fixtures/build/*.test.ts"（pnpm test:scripts）。
//
// 書いたフォントは、別に書いた読み手（font-readers.ts）で読み、1つずつ突き合わせる。書き手の値を
// そのまま読み手の期待にしない。実ブラウザがこのフォントを読めること、難読化を解いたフォントの幅で
// 描かれることは、実Electron の試験（M1-05c）が確かめる。

const SPEC: FontSpec = {
  familyName: 'F09Embedded',
  unitsPerEm: 1000,
  notdefAdvance: 1000,
  glyphs: [
    { char: 'A', advance: 2000 },
    { char: 'B', advance: 1000 },
    { char: ' ', advance: 500 },
  ],
};

const bytes = buildFont(SPEC);
const font = readFont(bytes);

function table(tag: string) {
  const found = font.tables.find((candidate) => candidate.tag === tag);
  assert.ok(found !== undefined, `${tag} の表がない`);
  return found;
}

describe('buildFont：表ディレクトリとチェックサム', () => {
  test('sfnt の版は 0x00010000。表は10個で、名前の昇順（OS/2、cmap、glyf、head、hhea、hmtx、loca、maxp、name、post）', () => {
    assert.equal(font.header.sfntVersion, 0x00010000);
    assert.deepEqual(
      font.tables.map((entry) => entry.tag),
      ['OS/2', 'cmap', 'glyf', 'head', 'hhea', 'hmtx', 'loca', 'maxp', 'name', 'post'],
    );
  });

  test('searchRange・entrySelector・rangeShift は、表の数（10）から決まる値（128、3、32）', () => {
    assert.equal(font.header.numTables, 10);
    assert.equal(font.header.searchRange, 128);
    assert.equal(font.header.entrySelector, 3);
    assert.equal(font.header.rangeShift, 32);
  });

  test('どの表も、4バイトの境界から始まり、重ならず、ファイルの中に収まる。ファイルの長さは4の倍数', () => {
    assert.equal(bytes.length % 4, 0);
    assert.equal(font.fileLength, bytes.length);
    const sorted = [...font.tables].sort((left, right) => left.offset - right.offset);
    let end = 12 + 16 * font.header.numTables;
    for (const entry of sorted) {
      assert.equal(entry.offset % 4, 0, `${entry.tag} の位置が4バイトの境界でない`);
      assert.ok(entry.offset >= end, `${entry.tag} が前の表と重なっている`);
      end = entry.offset + Math.ceil(entry.length / 4) * 4;
    }
    assert.equal(end, bytes.length, '最後の表のあとに、余分なバイトがある');
  });

  test('表ごとのチェックサムが、ディレクトリの値と一致する（head だけは、checkSumAdjustment を 0 として数える）', () => {
    for (const entry of font.tables) {
      const data = Buffer.from(entry.data);
      if (entry.tag === 'head') {
        data.writeUInt32BE(0, 8);
      }
      assert.equal(sumOfWords(data), entry.checksum, `${entry.tag} のチェックサムが違う`);
    }
  });

  test('ファイル全体の32ビット語の和は 0xB1B0AFBA（head の checkSumAdjustment が正しい）', () => {
    assert.equal(font.wholeFileSum, 0xb1b0afba);
  });
});

describe('buildFont：head・hhea・maxp・OS/2・post', () => {
  test('head：マジック、単位、日時は固定（0）、短い loca、字形の外枠の和', () => {
    assert.equal(font.head.magicNumber, 0x5f0f3cf5);
    assert.equal(font.head.unitsPerEm, 1000);
    assert.equal(font.head.created, 0n);
    assert.equal(font.head.modified, 0n);
    assert.equal(font.head.indexToLocFormat, 0);
    // A：200〜1800、B：100〜900、.notdef：100〜900、高さは 0〜700
    assert.deepEqual(font.head.box, { xMin: 100, yMin: 0, xMax: 1800, yMax: 700 });
  });

  test('hhea：上下の高さと、幅の最大・余白は、字形から数えた値', () => {
    assert.equal(font.hhea.ascender, 800);
    assert.equal(font.hhea.descender, -200);
    assert.equal(font.hhea.advanceWidthMax, 2000);
    const hhea = table('hhea').data;
    assert.equal(hhea.readInt16BE(12), 100, 'minLeftSideBearing');
    assert.equal(hhea.readInt16BE(14), 100, 'minRightSideBearing');
    assert.equal(hhea.readInt16BE(16), 1800, 'xMaxExtent');
    assert.equal(font.hhea.numberOfHMetrics, 4);
  });

  test('maxp：字形の数は、.notdef と、与えた字形の数（4）。点は4、輪郭は1が最大', () => {
    const maxp = table('maxp').data;
    assert.equal(maxp.readUInt32BE(0), 0x00010000);
    assert.equal(font.numGlyphs, 4);
    assert.equal(maxp.readUInt16BE(6), 4, 'maxPoints');
    assert.equal(maxp.readUInt16BE(8), 1, 'maxContours');
    assert.equal(table('maxp').length, 32);
  });

  test('OS/2：版 4、重み 400、使う文字の範囲、平均の幅', () => {
    assert.equal(table('OS/2').length, 96);
    assert.equal(font.os2.version, 4);
    assert.equal(font.os2.weightClass, 400);
    assert.equal(font.os2.firstCharIndex, 0x20);
    assert.equal(font.os2.lastCharIndex, 0x42);
    // (1000 + 2000 + 1000 + 500) / 4
    assert.equal(table('OS/2').data.readInt16BE(2), 1125);
  });

  test('post：形式 3（字形の名前を持たない）', () => {
    assert.equal(font.postFormat, 0x00030000);
    assert.equal(table('post').length, 32);
  });
});

describe('buildFont：字形・送り幅・文字の対応', () => {
  test('送り幅は、.notdef、与えた順の字形。左の余白は、外枠の左端（空白は 0）', () => {
    assert.deepEqual(font.advances, [1000, 2000, 1000, 500]);
    assert.deepEqual(font.leftSideBearings, [100, 200, 100, 0]);
  });

  test('輪郭：空白以外は、点4つ・輪郭1つの四角（送り幅の10%の余白、高さ 0〜700）。空白は輪郭がない', () => {
    assert.deepEqual(font.glyphBoxes, [
      { xMin: 100, yMin: 0, xMax: 900, yMax: 700 },
      { xMin: 200, yMin: 0, xMax: 1800, yMax: 700 },
      { xMin: 100, yMin: 0, xMax: 900, yMax: 700 },
      undefined,
    ]);
    assert.deepEqual(font.contourCounts, [1, 1, 1, 0]);
    assert.deepEqual(font.pointCounts, [4, 4, 4, 0]);
  });

  test('cmap：与えた文字だけが、与えた順の字形番号（1から）に対応する。ほかの文字はない', () => {
    assert.deepEqual(
      [...font.cmap.entries()].sort((left, right) => left[0] - right[0]),
      [
        [0x20, 3],
        [0x41, 1],
        [0x42, 2],
      ],
    );
    // 区間は、文字ごとに1つ＋最後の印（0xFFFF）
    assert.equal(font.cmapSegmentCount, 4);
  });

  test('cmap の形式4：区間の端は昇順で、最後は 0xFFFF。searchRange などが区間の数から決まる', () => {
    const cmap = table('cmap').data;
    const subtable = cmap.subarray(cmap.readUInt32BE(8));
    assert.equal(subtable.readUInt16BE(0), 4);
    assert.equal(subtable.readUInt16BE(2), subtable.length, 'length が、小表の長さと違う');
    assert.equal(subtable.readUInt16BE(6), 8, 'segCountX2');
    assert.equal(subtable.readUInt16BE(8), 8, 'searchRange（2 × 2^floor(log2(4))）');
    assert.equal(subtable.readUInt16BE(10), 2, 'entrySelector');
    assert.equal(subtable.readUInt16BE(12), 0, 'rangeShift（segCountX2 − searchRange）');
    const ends = [0, 1, 2, 3].map((index) => subtable.readUInt16BE(14 + 2 * index));
    assert.deepEqual(ends, [0x20, 0x41, 0x42, 0xffff]);
  });

  test('loca：増えていく並びで、最後が glyf の長さと一致する', () => {
    const loca = table('loca').data;
    const offsets = Array.from({ length: font.numGlyphs + 1 }, (_, index) =>
      loca.readUInt16BE(2 * index),
    );
    for (let index = 1; index < offsets.length; index += 1) {
      assert.ok((offsets[index] ?? 0) >= (offsets[index - 1] ?? 0));
    }
    // 短い形式の loca は、バイトの位置を 2 で割った値。最後の項目は、glyf の長さ（34 バイトの字形が3つで 102）
    assert.equal(2 * (offsets.at(-1) ?? 0), table('glyf').length);
    assert.equal(table('glyf').length, 102);
  });

  test('文字列の幅：送り幅の和（フォント単位）。ABAB は 2000 + 1000 を2回', () => {
    assert.equal(textAdvance(font, 'ABAB'), 6000);
    assert.equal(textAdvance(font, 'A B'), 2000 + 500 + 1000);
  });

  test('フォントにない文字の幅は、数えずに例外にする', () => {
    assert.throws(() => textAdvance(font, 'AZ'), /字形がない/);
  });
});

describe('buildFont：名前', () => {
  test('名前ID 1〜6（ファミリー名、スタイル名、固有名、フルネーム、版、PostScript名）', () => {
    assert.equal(font.names.get(1), 'F09Embedded');
    assert.equal(font.names.get(2), 'Regular');
    assert.equal(font.names.get(3), 'F09Embedded;1.000');
    assert.equal(font.names.get(4), 'F09Embedded');
    assert.equal(font.names.get(5), 'Version 1.000');
    assert.equal(font.names.get(6), 'F09Embedded-Regular');
    assert.equal(font.names.size, 6);
  });

  test('PostScript名に空白を含めない（ファミリー名に空白があっても）', () => {
    const spaced = readFont(buildFont({ ...SPEC, familyName: 'F09 Embedded Test' }));
    assert.equal(spaced.names.get(1), 'F09 Embedded Test');
    assert.equal(spaced.names.get(6), 'F09EmbeddedTest-Regular');
  });
});

describe('buildFont：決まった結果になる／入力の検査', () => {
  test('同じ入力から、同じバイト列になる', () => {
    assert.ok(buildFont(SPEC).equals(bytes));
  });

  test('字形の順や送り幅を変えると、フォントも変わる（入力が、出力に届いている）', () => {
    const reordered = buildFont({ ...SPEC, glyphs: [...SPEC.glyphs].reverse() });
    assert.ok(!reordered.equals(bytes));
    assert.deepEqual(readFont(reordered).advances, [1000, 500, 1000, 2000]);
  });

  test('単位（unitsPerEm）に比例して、高さと余白が決まる（2048 では、上端 1434、上昇 1638）', () => {
    const large = readFont(buildFont({ ...SPEC, unitsPerEm: 2048 }));
    assert.equal(large.head.unitsPerEm, 2048);
    assert.equal(large.glyphBoxes[0]?.yMax, 1434);
    assert.equal(large.hhea.ascender, 1638);
    assert.equal(large.hhea.descender, -410);
  });

  test('不正な入力は、RangeError にする（空の字形、重なる文字、基本多言語面の外、範囲外の送り幅・単位、不正な名前）', () => {
    const bad = (override: Partial<FontSpec>) => () => buildFont({ ...SPEC, ...override });
    assert.throws(bad({ glyphs: [] }), RangeError);
    assert.throws(
      bad({
        glyphs: [
          { char: 'A', advance: 1000 },
          { char: 'A', advance: 2000 },
        ],
      }),
      /重なって/,
    );
    assert.throws(bad({ glyphs: [{ char: 'AB', advance: 1000 }] }), /1文字/);
    assert.throws(bad({ glyphs: [{ char: '', advance: 1000 }] }), /1文字/);
    assert.throws(bad({ glyphs: [{ char: '\u{1f600}', advance: 1000 }] }), /基本多言語面/);
    assert.throws(bad({ glyphs: [{ char: '\ud800', advance: 1000 }] }), /基本多言語面/);
    assert.throws(bad({ glyphs: [{ char: '￿', advance: 1000 }] }), /基本多言語面/);
    assert.throws(bad({ glyphs: [{ char: 'A', advance: 0 }] }), /送り幅/);
    assert.throws(bad({ glyphs: [{ char: 'A', advance: 65536 }] }), /送り幅/);
    assert.throws(bad({ glyphs: [{ char: 'A', advance: 10.5 }] }), /送り幅/);
    assert.throws(bad({ notdefAdvance: 0 }), /送り幅/);
    assert.throws(bad({ unitsPerEm: 8 }), /単位/);
    assert.throws(bad({ unitsPerEm: 16385 }), /単位/);
    assert.throws(bad({ unitsPerEm: 1000.5 }), /単位/);
    assert.throws(bad({ familyName: '' }), /名前/);
    assert.throws(bad({ familyName: '1Font' }), /名前/);
    assert.throws(bad({ familyName: 'あ' }), /名前/);
    assert.throws(bad({ familyName: 'A'.repeat(33) }), /名前/);
  });
});

describe('buildFont：入力の境界と、出力の指紋', () => {
  const build = (override: Partial<FontSpec>) => buildFont({ ...SPEC, ...override });
  const oneGlyph = (char: string, advance = 1000): Pick<FontSpec, 'glyphs'> => ({
    glyphs: [{ char, advance }],
  });

  test('単位（unitsPerEm）は 16〜16384。両端は書ける。1つ外は、単位の例外', () => {
    assert.equal(readFont(build({ unitsPerEm: 16 })).head.unitsPerEm, 16);
    assert.equal(readFont(build({ unitsPerEm: 16384 })).head.unitsPerEm, 16384);
    assert.throws(() => build({ unitsPerEm: 15 }), /単位.*16〜16384/);
    assert.throws(() => build({ unitsPerEm: 16385 }), /単位.*16〜16384/);
  });

  // 外枠の座標と、平均の幅は、16ビットの符号つき整数で書く。送り幅が 32767 を超えると、書けない
  test('送り幅は 1〜32767。両端は書ける。1つ外は、送り幅の例外。.notdef も同じ', () => {
    for (const advance of [1, 32767]) {
      const built = readFont(build({ notdefAdvance: advance, ...oneGlyph('A', advance) }));
      assert.deepEqual(built.advances, [advance, advance]);
    }
    for (const advance of [0, 32768]) {
      assert.throws(() => build(oneGlyph('A', advance)), /"A" の送り幅は1〜32767/);
      assert.throws(() => build({ notdefAdvance: advance }), /\.notdef の送り幅は1〜32767/);
    }
  });

  test('ファミリー名は、英字で始まる、英数字と空白の32文字以内。32文字は書ける。33文字は例外', () => {
    const name32 = `A${'b'.repeat(31)}`;
    assert.equal(readFont(build({ familyName: name32 })).names.get(1), name32);
    assert.throws(() => build({ familyName: `${name32}b` }), /ファミリーの名前/);
  });

  test('字形の文字：U+FFFE と、サロゲートの外側（U+D7FF、U+E000）は書ける。U+D800、U+DBFF、U+DC00、U+DFFF、U+FFFF は例外', () => {
    for (const code of [0xfffe, 0xd7ff, 0xe000]) {
      const built = readFont(build(oneGlyph(String.fromCharCode(code))));
      assert.equal(built.cmap.get(code), 1, code.toString(16));
    }
    for (const code of [0xd800, 0xdbff, 0xdc00, 0xdfff, 0xffff]) {
      assert.throws(
        () => build(oneGlyph(String.fromCharCode(code))),
        /基本多言語面/,
        code.toString(16),
      );
    }
  });

  // 字形は 34 バイト。短い形式の loca は、位置の半分を16ビットで書くので、字形の並びが 131070 バイトまで
  test('字形は 1000 個まで（短い形式の loca で書ける範囲）。1000 個は書ける。1001 個は、重なりの検査より先に、多すぎる例外', () => {
    const distinct = Array.from({ length: 1000 }, (_, index) => ({
      char: String.fromCharCode(0x4e00 + index),
      advance: 1000,
    }));
    const built = readFont(build({ glyphs: distinct }));
    assert.equal(built.numGlyphs, 1001);
    assert.equal(built.cmap.size, 1000);
    assert.throws(
      () => build({ glyphs: [...distinct, { char: 'A', advance: 1000 }] }),
      /1000個まで/,
    );
    const same = (length: number) => Array.from({ length }, () => ({ char: 'A', advance: 1000 }));
    assert.throws(() => build({ glyphs: same(1001) }), /1000個まで/);
    assert.throws(() => build({ glyphs: same(1000) }), /重なって/);
  });

  test('空の字形の一覧は、メッセージで分かる例外', () => {
    assert.throws(() => build({ glyphs: [] }), /字形が1つもない/);
  });

  // 3字形（A、B、空白）の小さなフォント。別の道具（Python の fontTools 4.69.1）で、表と全体のチェックサムを
  // 検査して読み込み、字形の外枠・送り幅・文字の対応・名前を、期待値と照合した出力の指紋。表の細かい項目
  // （flags、macStyle、OS/2 の定数など）まで、1バイトの違いも見つける。出力を意図して変えたときだけ、新しい
  // 値に更新する（更新の前に、同じ道具で読めることを、もう一度確かめる）。
  test('出力の指紋（SHA-256）', () => {
    assert.equal(
      createHash('sha256').update(bytes).digest('hex'),
      '050faa9206ab440ed37c8f68a738d60434fb368de1ae42c488d8dab06cc89bfd',
    );
  });
});

describe('IDPF の難読化（http://www.idpf.org/2008/embedding）', () => {
  const identifier = 'urn:uuid:12345678-1234-1234-1234-123456789abc';

  test('鍵は、識別子（空白を除く）の SHA-1。別の実装（Python の hashlib）で数えた値と一致する', () => {
    // python3 -c "import hashlib; print(hashlib.sha1(b'urn:uuid:12345678-1234-1234-1234-123456789abc').hexdigest())"
    const expectedKey = 'c12d11495401cf12256a830ecde8a78b17879cc3';
    assert.equal(createHash('sha1').update(identifier, 'utf8').digest('hex'), expectedKey);
  });

  test('先頭の1040バイトだけが、鍵を繰り返した XOR で変わる。残りは、そのまま', () => {
    const plain = Buffer.alloc(3000, 0);
    const obfuscated = obfuscateIdpf(plain, identifier);
    const key = createHash('sha1').update(identifier, 'utf8').digest();
    assert.equal(obfuscated.length, 3000);
    for (let index = 0; index < 1040; index += 1) {
      assert.equal(obfuscated[index], key[index % 20], `${String(index)} バイト目`);
    }
    assert.ok(obfuscated.subarray(1040).equals(plain.subarray(1040)));
  });

  test('1040バイトに満たないデータは、全体が変わる', () => {
    const plain = Buffer.alloc(100, 7);
    const obfuscated = obfuscateIdpf(plain, identifier);
    assert.equal(obfuscated.length, 100);
    assert.ok(deobfuscateIdpf(obfuscated, identifier).equals(plain));
    assert.ok(!obfuscated.equals(plain));
  });

  test('識別子の空白（U+0020、U+0009、U+000D、U+000A）は、鍵に影響しない', () => {
    const plain = buildFont(SPEC);
    const withSpaces = obfuscateIdpf(plain, `  ${identifier}\r\n\t `);
    assert.ok(withSpaces.equals(obfuscateIdpf(plain, identifier)));
  });

  test('別の識別子は、別の結果になる。元に戻せるのは、同じ識別子だけ', () => {
    const plain = buildFont(SPEC);
    const obfuscated = obfuscateIdpf(plain, identifier);
    assert.ok(!obfuscated.equals(plain));
    assert.ok(!obfuscateIdpf(plain, `${identifier}x`).equals(obfuscated));
    assert.ok(deobfuscateIdpf(obfuscated, identifier).equals(plain));
    assert.ok(!deobfuscateIdpf(obfuscated, `${identifier}x`).equals(plain));
  });

  test('難読化したフォントは、そのままでは読めない（sfnt の版が、変わっている）', () => {
    const obfuscated = obfuscateIdpf(buildFont(SPEC), identifier);
    assert.throws(() => readFont(obfuscated), /sfnt の版/);
    const restored = readFont(deobfuscateIdpf(obfuscated, identifier));
    assert.deepEqual(restored.advances, font.advances);
  });

  test('元のデータは書き換えない', () => {
    const plain = buildFont(SPEC);
    const copy = Buffer.from(plain);
    obfuscateIdpf(plain, identifier);
    assert.ok(plain.equals(copy));
  });
});

describe('encryptionXml（META-INF/encryption.xml）', () => {
  test('難読化した資源ごとに、方式（IDPF）と、コンテナの根からの場所を書く', () => {
    assert.equal(IDPF_OBFUSCATION_ALGORITHM, 'http://www.idpf.org/2008/embedding');
    assert.equal(
      encryptionXml(['EPUB/fonts/f09.ttf']),
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">',
        '  <enc:EncryptedData>',
        '    <enc:EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/>',
        '    <enc:CipherData>',
        '      <enc:CipherReference URI="EPUB/fonts/f09.ttf"/>',
        '    </enc:CipherData>',
        '  </enc:EncryptedData>',
        '</encryption>',
        '',
      ].join('\n'),
    );
  });

  test('複数の資源は、EncryptedData を並べる。場所は XML の属性として、エスケープする', () => {
    const xml = encryptionXml(['EPUB/a.ttf', 'EPUB/b&"c.ttf']);
    assert.equal(xml.match(/<enc:EncryptedData>/g)?.length, 2);
    assert.ok(xml.includes('URI="EPUB/b&amp;&quot;c.ttf"'));
  });

  test('資源がないときは、RangeError（空の encryption.xml は、仕様に合わない）', () => {
    assert.throws(() => encryptionXml([]), RangeError);
  });
});
