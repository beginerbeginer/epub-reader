import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, test } from 'node:test';
import { fixtureIdentifier } from './epub.ts';
import { buildF09, F09_FONT, type F09Expected } from './f09.ts';
import { deobfuscateIdpf, readFont, textAdvance } from './font-readers.ts';
import { buildFont, IDPF_OBFUSCATED_BYTES } from './font.ts';
import { readZip } from './readers.ts';
import { readAttributeValues, readElements, readIds } from './xhtml-readers.ts';

// tests/fixtures/build/f09.ts（F-09 フォント難読化本の生成。docs/05 §3.1、§3.5）の試験。
// 実行：node --test "tests/fixtures/build/*.test.ts"（pnpm test:scripts）。
//
// 確かめることは、3つある。
// 1. EPUB の中のフォントが、IDPF 方式で難読化されている（そのままでは読めず、パッケージ文書の識別子で戻すと、
//    設計どおりのフォントになる）。encryption.xml が、そのフォントだけを指す。
// 2. 期待値のJSON（段落の本文、フォントの指定、描画される幅）が、XHTML・CSS・戻したフォントと食い違わない。
//    幅は、戻したフォントを、別に書いた読み手で読んで数え直す。
// 3. 同じ入力から、同じバイト列になる。
// 仕様への適合（EPUBCheck）は `pnpm fixtures` が、ブラウザが戻したフォントで描くことは、実Electron の試験
// （M1-05c）が、確かめる。

const book = buildF09();
const { expected } = book;
const zip = readZip(book.epub);
const files = new Map(zip.entries.map((entry) => [entry.name, entry.data]));

function file(path: string): Buffer {
  const data = files.get(path);
  assert.ok(data !== undefined, `${path} が ZIP にない`);
  return data;
}

function textFile(path: string): string {
  return file(path).toString('utf8');
}

const FONT_PATH = 'EPUB/fonts/f09.ttf';
const identifier = readElements(textFile('EPUB/package.opf'), 'dc:identifier')[0]?.text ?? '';
const restoredFont = readFont(deobfuscateIdpf(file(FONT_PATH), identifier));

describe('F-09：EPUBの組み立て', () => {
  test('ZIP の項目は、決まった名前を、決まった順に並べる（先頭は mimetype。encryption.xml は最後）', () => {
    assert.deepEqual(
      zip.entries.map((entry) => entry.name),
      [
        'mimetype',
        'META-INF/container.xml',
        'EPUB/package.opf',
        'EPUB/nav.xhtml',
        'EPUB/text/ch1.xhtml',
        'EPUB/css/book.css',
        FONT_PATH,
        'META-INF/encryption.xml',
      ],
    );
  });

  test('パッケージ文書：識別子は本の名前 F-09 から決まる値。題・著者・言語', () => {
    const opf = textFile('EPUB/package.opf');
    assert.equal(identifier, fixtureIdentifier('F-09'));
    assert.equal(readElements(opf, 'dc:title')[0]?.text, 'フォント難読化本 F-09');
    assert.equal(readElements(opf, 'dc:creator')[0]?.text, '試験用の著者');
    assert.equal(readElements(opf, 'dc:language')[0]?.text, 'ja');
  });

  test('マニフェスト：フォントは font/ttf。章・CSS・目次と、spine（章だけ）', () => {
    const opf = textFile('EPUB/package.opf');
    const items = readElements(opf, 'item').map((item) => item.attributes);
    assert.deepEqual(
      items.map((item) => [item.id, item.href, item['media-type'], item.properties]),
      [
        ['nav', 'nav.xhtml', 'application/xhtml+xml', 'nav'],
        ['ch1', 'text/ch1.xhtml', 'application/xhtml+xml', undefined],
        ['css', 'css/book.css', 'text/css', undefined],
        ['font', 'fonts/f09.ttf', 'font/ttf', undefined],
      ],
    );
    assert.deepEqual(
      readElements(opf, 'itemref').map((itemref) => itemref.attributes.idref),
      ['ch1'],
    );
  });
});

describe('F-09：難読化（IDPF）', () => {
  test('encryption.xml は、このフォント1つだけを、IDPF の方式で指す', () => {
    const xml = textFile('META-INF/encryption.xml');
    assert.equal(readElements(xml, 'enc:EncryptedData').length, 1);
    assert.deepEqual(
      readElements(xml, 'enc:EncryptionMethod').map((method) => method.attributes.Algorithm),
      ['http://www.idpf.org/2008/embedding'],
    );
    assert.deepEqual(
      readElements(xml, 'enc:CipherReference').map((reference) => reference.attributes.URI),
      [FONT_PATH],
    );
  });

  test('そのままでは、フォントとして読めない', () => {
    assert.throws(() => readFont(file(FONT_PATH)), /sfnt の版/);
  });

  test('パッケージ文書の識別子で戻すと、設計どおりのフォントになる（送り幅、文字の対応、名前）', () => {
    assert.equal(restoredFont.names.get(1), 'F09Embedded');
    assert.equal(restoredFont.head.unitsPerEm, 1000);
    assert.equal(restoredFont.advances[restoredFont.cmap.get(0x41) ?? -1], 2000, 'A');
    assert.equal(restoredFont.advances[restoredFont.cmap.get(0x42) ?? -1], 1000, 'B');
    assert.equal(restoredFont.advances[restoredFont.cmap.get(0x43) ?? -1], 1500, 'C');
    assert.equal(restoredFont.advances[restoredFont.cmap.get(0x20) ?? -1], 500, 'space');
    assert.equal(restoredFont.wholeFileSum, 0xb1b0afba);
  });

  test('戻したフォントは、設計（F09_FONT）から書いたフォントと、同じバイト列', () => {
    assert.ok(deobfuscateIdpf(file(FONT_PATH), identifier).equals(buildFont(F09_FONT)));
  });

  // 上の試験は、フォントを書く部品と戻す部品の、どちらも同じ部品を使う。書く部品が間違った
  // バイト列を作っても、そろって間違えるので、通ってしまう。そこで、F-09 のフォントのバイト列の
  // 指紋（SHA-256）を、書く部品とは別の道具で確かめた値として置く。fontTools 4.69.1 で
  // 読み直して、表の検査合計・字形・送り幅・cmap・head と、OS/2 の値が設計どおりであることを
  // 確かめてから、この指紋を決めた。フォントの設計（F09_FONT）を変えたときは、ここも更新する。
  test('戻したフォントのバイト列の指紋（SHA-256）が、別の道具で確かめた値と同じ', () => {
    const restored = deobfuscateIdpf(file(FONT_PATH), identifier);
    assert.equal(
      createHash('sha256').update(restored).digest('hex'),
      '89420eaec3ccf7ce82d882917113dd4ce93deb49714125ff6af9ab788d3455b1',
    );
  });

  test('フォントは1040バイトより大きい。先頭の1040バイトだけが変わり、残りはそのまま（境界を本の中で確かめる）', () => {
    const plain = buildFont(F09_FONT);
    const stored = file(FONT_PATH);
    assert.ok(plain.length > IDPF_OBFUSCATED_BYTES, `フォントが小さい：${String(plain.length)}`);
    assert.equal(stored.length, plain.length);
    assert.ok(
      !stored.subarray(0, IDPF_OBFUSCATED_BYTES).equals(plain.subarray(0, IDPF_OBFUSCATED_BYTES)),
    );
    assert.ok(stored.subarray(IDPF_OBFUSCATED_BYTES).equals(plain.subarray(IDPF_OBFUSCATED_BYTES)));
  });

  test('別の識別子では、戻らない（鍵は、この本の識別子から作る）', () => {
    assert.throws(() => readFont(deobfuscateIdpf(file(FONT_PATH), `${identifier}x`)), /sfnt の版/);
  });
});

describe('F-09：本文・CSS と、期待値のJSON', () => {
  const chapter = textFile('EPUB/text/ch1.xhtml');
  const css = textFile('EPUB/css/book.css');

  test('CSS：@font-face が F09Embedded を、本の中のフォントに結びつける。本文のクラスが、これと対照の書体を指す', () => {
    assert.ok(/@font-face\s*\{[^}]*font-family:\s*"F09Embedded"/.test(css), css);
    assert.ok(/src:\s*url\("\.\.\/fonts\/f09\.ttf"\)\s*format\("truetype"\)/.test(css), css);
    assert.ok(/\.embedded\s*\{\s*font-family:\s*"F09Embedded",\s*sans-serif;\s*\}/.test(css), css);
    assert.ok(/\.control\s*\{\s*font-family:\s*sans-serif;\s*\}/.test(css), css);
  });

  test('CSS は、色を指定しない（読む人のテーマに任せる）', () => {
    assert.ok(!/color|background|#[0-9a-f]{3}|rgb|hsl/i.test(css), css);
  });

  test('CSS の全文（手で確かめた値）。改行1つで終わる', () => {
    assert.equal(
      css,
      [
        '@font-face {',
        '  font-family: "F09Embedded";',
        '  src: url("../fonts/f09.ttf") format("truetype");',
        '}',
        '.embedded { font-family: "F09Embedded", sans-serif; }',
        '.control { font-family: sans-serif; }',
        '',
      ].join('\n'),
    );
  });

  test('章は、CSS を1つだけ読み込む。外部の参照を持たない', () => {
    assert.deepEqual(
      readElements(chapter, 'link').map((link) => link.attributes.href),
      ['../css/book.css'],
    );
    for (const value of [
      ...readAttributeValues(chapter, 'href'),
      ...readAttributeValues(chapter, 'src'),
    ]) {
      assert.ok(!/^[a-z][a-z0-9+.-]*:/i.test(value), `外部の参照がある：${value}`);
    }
    assert.ok(!/https?:/.test(css));
  });

  test('段落は p-1-<番号> で、1から連番。見出しは h1#ch-1', () => {
    assert.deepEqual(
      readElements(chapter, 'p').map((paragraph) => paragraph.attributes.id),
      ['p-1-1', 'p-1-2', 'p-1-3'],
    );
    assert.equal(readElements(chapter, 'h1')[0]?.attributes.id, 'ch-1');
    const ids = readIds(chapter);
    assert.equal(new Set(ids).size, ids.length, 'id が重なっている');
  });

  test('期待値の章の番号は、章のファイル名（ch<番号>.xhtml）、見出しの id（ch-<番号>）、段落の id（p-<番号>-…）の番号と同じ', () => {
    const chapterExpected = expected.chapters[0];
    assert.ok(chapterExpected !== undefined);
    assert.equal(chapterExpected.number, 1);
    assert.equal(chapterExpected.href, `text/ch${String(chapterExpected.number)}.xhtml`);
    assert.equal(chapterExpected.headingId, `ch-${String(chapterExpected.number)}`);
    for (const paragraph of chapterExpected.paragraphs) {
      assert.match(paragraph.id, new RegExp(`^p-${String(chapterExpected.number)}-[0-9]+$`));
    }
  });

  test('期待値の段落は、XHTML の id・本文・クラスと一致する。クラスは、フォントの指定に対応する', () => {
    const paragraphs = readElements(chapter, 'p');
    const chapterExpected = expected.chapters[0];
    assert.ok(chapterExpected !== undefined);
    assert.equal(chapterExpected.paragraphs.length, paragraphs.length);
    paragraphs.forEach((paragraph, index) => {
      const item = chapterExpected.paragraphs[index];
      assert.ok(item !== undefined);
      assert.equal(paragraph.attributes.id, item.id);
      assert.equal(paragraph.text, item.text);
      const family = { embedded: 'F09Embedded', control: 'sans-serif' }[
        paragraph.attributes.class ?? ''
      ];
      assert.equal(family, item.fontFamily, `${item.id} のクラスとフォントの指定が合わない`);
    });
  });

  test('期待する幅（em）は、戻したフォントの送り幅の和を、別の読み手で数え直した値と一致する。対照の段落は null', () => {
    for (const paragraph of expected.chapters[0]?.paragraphs ?? []) {
      if (paragraph.fontFamily === 'F09Embedded') {
        const width = textAdvance(restoredFont, paragraph.text) / restoredFont.head.unitsPerEm;
        assert.equal(paragraph.widthInEm, width, paragraph.id);
      } else {
        assert.equal(paragraph.widthInEm, null, paragraph.id);
      }
    }
  });

  // A と B の送り幅は、代わりの書体（sans-serif）では 0.6〜0.7em 前後。1文字あたり 1em 以上にしておけば、
  // フォントが効いていない描画と、幅の差がはっきり出る（p-1-2 は、B だけの8文字で、ちょうど 1em ずつ）。
  test('期待する幅は、1文字あたり 1em 以上（代わりの書体より、はっきり広い）', () => {
    for (const paragraph of expected.chapters[0]?.paragraphs ?? []) {
      if (paragraph.widthInEm !== null) {
        assert.ok(
          paragraph.widthInEm >= paragraph.text.length,
          `${paragraph.id}：${String(paragraph.widthInEm)}em は、${String(paragraph.text.length)} 文字の 1em ずつに届かない`,
        );
      }
    }
  });

  test('対照の段落の本文は、埋め込みの段落と同じ文字（書体だけが違う）', () => {
    const paragraphs = expected.chapters[0]?.paragraphs ?? [];
    const control = paragraphs.find((paragraph) => paragraph.fontFamily === 'sans-serif');
    const embedded = paragraphs.find((paragraph) => paragraph.id === 'p-1-1');
    assert.ok(control !== undefined && embedded !== undefined);
    assert.equal(control.text, embedded.text);
  });

  test('段落の本文は、フォントにある文字だけ。空白・改行・制御文字を含まない', () => {
    for (const paragraph of expected.chapters[0]?.paragraphs ?? []) {
      assert.ok(!/\s/u.test(paragraph.text) && !/\p{Cc}/u.test(paragraph.text), paragraph.id);
      for (const character of paragraph.text) {
        assert.ok(
          restoredFont.cmap.has(character.codePointAt(0) ?? -1),
          `${paragraph.id}：${character}`,
        );
      }
    }
  });

  test('目次（nav）は、第1章の1項目。期待値の toc と一致する', () => {
    const nav = textFile('EPUB/nav.xhtml');
    const links = readElements(nav, 'a');
    assert.equal(links.length, 1);
    const link = links[0];
    assert.ok(link !== undefined);
    assert.equal(link.attributes.href, 'text/ch1.xhtml');
    assert.equal(link.text, expected.chapters[0]?.title);
    assert.deepEqual(expected.toc, [
      { title: expected.chapters[0]?.title, href: 'text/ch1.xhtml', paragraphId: 'p-1-1' },
    ]);
  });
});

describe('F-09：中身（手で確かめた値）', () => {
  test('書誌・フォント・難読化・段落の値', () => {
    assert.equal(expected.id, 'F-09');
    assert.equal(expected.identifier, fixtureIdentifier('F-09'));
    assert.equal(expected.title, 'フォント難読化本 F-09');
    assert.equal(expected.language, 'ja');
    assert.deepEqual(expected.creators, ['試験用の著者']);
    assert.equal(expected.font.family, 'F09Embedded');
    assert.equal(expected.font.href, 'fonts/f09.ttf');
    assert.equal(expected.font.unitsPerEm, 1000);
    assert.deepEqual(expected.font.obfuscation, {
      algorithm: 'http://www.idpf.org/2008/embedding',
      path: FONT_PATH,
    });
    assert.deepEqual(
      expected.chapters[0]?.paragraphs.map((paragraph) => [
        paragraph.id,
        paragraph.text,
        paragraph.fontFamily,
        paragraph.widthInEm,
      ]),
      [
        ['p-1-1', 'ABABABAB', 'F09Embedded', 12],
        ['p-1-2', 'BBBBBBBB', 'F09Embedded', 8],
        ['p-1-3', 'ABABABAB', 'sans-serif', null],
      ],
    );
  });

  test('フォントの字形：A は 2em、B は 1em、C〜Z は 1.5em、空白は 0.5em', () => {
    const advances = new Map(expected.font.glyphs.map((glyph) => [glyph.char, glyph.advance]));
    assert.equal(advances.get('A'), 2000);
    assert.equal(advances.get('B'), 1000);
    assert.equal(advances.get(' '), 500);
    for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
      assert.equal(advances.get(letter), 1500, letter);
    }
    assert.equal(expected.font.glyphs.length, 27);
  });
});

describe('F-09：決まった結果になる', () => {
  test('2回作っても、EPUB のバイト列と期待値が同じ', () => {
    const again = buildF09();
    assert.ok(again.epub.equals(book.epub));
    assert.deepEqual(again.expected, book.expected);
  });

  test('期待値は、JSON にして読み戻しても、同じ', () => {
    assert.deepEqual(JSON.parse(JSON.stringify(book.expected)), book.expected);
  });

  test('本の名前は F-09。期待値の型は F09Expected', () => {
    assert.equal(book.id, 'F-09');
    const typed: F09Expected = book.expected;
    assert.equal(typed.id, 'F-09');
  });
});
