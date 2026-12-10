import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  assertChaptersMatchXhtml,
  assertManifestMatchesZip,
  assertNoWhitespace,
  assertReferencesResolve,
  assertStableCharacters,
  assertTocMatches,
  at,
  chapterPath,
  countWord,
  openEpub,
  xhtmlPaths,
} from './book-checks.ts';
import { buildEpub, fixtureIdentifier } from './epub.ts';
import { buildF04, f04Parts, type F04Expected } from './f04.ts';
import { readElements, textWithoutReadings } from './xhtml-readers.ts';

// tests/fixtures/build/f04.ts（F-04 縦書き合成本の生成。docs/05 §3.8）の試験。
// 実行：node --test "tests/fixtures/build/*.test.ts"（pnpm test:scripts）。
//
// 確かめることは、3つある。F-03（f03.test.ts）と同じ考え方。
// 1. 期待値のJSONが、生成したEPUBの中身と食い違わない（段落、ルビ、縦中横、目次を、別に書いた読み手で読んで、
//    1つずつ突き合わせる。位置は、XHTML の中の並びから数え直す）。
// 2. 期待値の主な値が、手で確かめた値と一致する（位置は、Python で数え直した値）。
// 3. 同じ入力から、同じバイト列になる。
// 仕様への適合（EPUBCheck）は、`pnpm fixtures`（scripts/epubcheck.ts）が確かめる。
// 実際の画面で、縦書き・ルビ・縦中横が、そのとおりに描かれることは、M1-01c のエンジン契約試験が確かめる。

const book = buildF04();
const { expected } = book;
const epub = openEpub(book.epub);

const WORD = '灯台';
const paths = xhtmlPaths(expected.chapters);
const chapterPaths = expected.chapters.map(chapterPath);

/** ルビ・縦中横のために、決まった本文を持つ段落（同語の段落を含む）。本文は、手で確かめた値を別に試験している。 */
const SPECIAL_PARAGRAPH_IDS = [
  'p-1-1',
  'p-1-2',
  'p-1-3',
  'p-1-4',
  'p-2-3',
  'p-2-8',
  'p-3-1',
  'p-3-2',
  'p-3-24',
];
/** 決まった文のあとに、重ならない4つの文が続く段落。 */
const FILLED_SPECIAL_PARAGRAPH_IDS = ['p-1-1', 'p-1-3', 'p-1-4', 'p-2-3', 'p-3-2'];

function paragraphsOf(chapterIndex: number) {
  return readElements(epub.text(chapterPath(at(expected.chapters, chapterIndex))), 'p');
}

describe('F-04：EPUBの組み立て', () => {
  test('ZIP の項目は、決まった名前を、決まった順に並べる（先頭は mimetype）。画像はない', () => {
    assert.deepEqual(epub.names, [
      'mimetype',
      'META-INF/container.xml',
      'EPUB/package.opf',
      'EPUB/nav.xhtml',
      'EPUB/text/ch1.xhtml',
      'EPUB/text/ch2.xhtml',
      'EPUB/text/ch3.xhtml',
      'EPUB/css/book.css',
    ]);
  });

  test('パッケージ文書：識別子・題・著者・言語・更新日時。spine は右開き（rtl）', () => {
    const opf = epub.text('EPUB/package.opf');
    assert.ok(
      opf.includes(
        '<dc:identifier id="pub-id">urn:uuid:90bf99a6-861b-5ab5-959e-3789ecc36cd0</dc:identifier>',
      ),
    );
    assert.ok(opf.includes('<dc:title>縦書き合成本 F-04</dc:title>'));
    assert.ok(opf.includes('<dc:creator>試験用の著者</dc:creator>'));
    assert.ok(opf.includes('<dc:language>ja</dc:language>'));
    assert.ok(opf.includes('<meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>'));
    assert.ok(opf.includes('<spine page-progression-direction="rtl">'));
  });

  test('マニフェストと spine：資源の id・場所・種類・properties と、読む順', () => {
    const opf = epub.text('EPUB/package.opf');
    assert.deepEqual(
      readElements(opf, 'item').map((item) => item.attributes),
      [
        {
          id: 'nav',
          href: 'nav.xhtml',
          'media-type': 'application/xhtml+xml',
          properties: 'nav',
        },
        { id: 'ch1', href: 'text/ch1.xhtml', 'media-type': 'application/xhtml+xml' },
        { id: 'ch2', href: 'text/ch2.xhtml', 'media-type': 'application/xhtml+xml' },
        { id: 'ch3', href: 'text/ch3.xhtml', 'media-type': 'application/xhtml+xml' },
        { id: 'css', href: 'css/book.css', 'media-type': 'text/css' },
      ],
    );
    assert.deepEqual(
      readElements(opf, 'itemref').map((itemref) => itemref.attributes.idref),
      ['ch1', 'ch2', 'ch3'],
    );
  });

  test('マニフェストの資源は、すべて ZIP にあり、ZIP の資源は、すべてマニフェストにある。nav は1つ', () => {
    assertManifestMatchesZip(epub);
  });
});

describe('F-04：期待値のJSONと、生成したXHTMLの突き合わせ', () => {
  test('章ごとに、段落の id・本文テキスト（読みを除く）、見出し、節が、一致する', () => {
    assertChaptersMatchXhtml(epub, expected.chapters, {
      withoutReadings: true,
      language: expected.language,
    });
  });

  test('読み（rt・rp）を含む DOM の本文テキストは、期待値より、ルビの読みと括弧の分だけ長い', () => {
    for (const [index, chapter] of expected.chapters.entries()) {
      for (const [number, paragraph] of paragraphsOf(index).entries()) {
        const mine = at(chapter.paragraphs, number);
        const rubies = expected.ruby.filter((ruby) => ruby.paragraphId === mine.id);
        const extra = rubies.reduce((sum, ruby) => sum + ruby.reading.length + 2, 0);
        assert.equal(paragraph.text.length, mine.text.length + extra, mine.id);
      }
    }
  });

  test('目次（nav）が、期待値の toc と、題・href・入れ子まで一致し、移動先は存在する', () => {
    assertTocMatches(epub, expected);
  });

  test('リンクと資源の参照は、すべて存在する先を指す。id は、1つの文書の中で重ならない', () => {
    assertReferencesResolve(epub, paths);
  });

  test('同語：start・end の範囲が、段落の本文テキスト（読みを除く）の中の語と一致し、通し番号は読む順', () => {
    const { word, occurrences } = expected.repeatedWord;
    assert.equal(word, WORD);
    const texts = new Map(
      expected.chapters.flatMap((chapter) =>
        chapter.paragraphs.map((paragraph) => [paragraph.id, paragraph.text] as const),
      ),
    );
    const order = [...texts.keys()];
    let previous = { paragraph: -1, start: -1 };
    for (const [index, occurrence] of occurrences.entries()) {
      assert.equal(occurrence.ordinal, index + 1);
      const text = texts.get(occurrence.paragraphId);
      assert.ok(text !== undefined, `${occurrence.paragraphId} という段落がない`);
      assert.equal(text.slice(occurrence.start, occurrence.end), WORD);
      assert.equal(occurrence.text, WORD);
      const position = {
        paragraph: order.indexOf(occurrence.paragraphId),
        start: occurrence.start,
      };
      assert.ok(
        position.paragraph > previous.paragraph ||
          (position.paragraph === previous.paragraph &&
            position.start >= previous.start + WORD.length),
        `${String(occurrence.ordinal)} 番目が、前の出現と、読む順に並んでいない／重なっている`,
      );
      previous = position;
    }
  });

  test('同語は、本全体で、読みを除いても、読みを含めても、期待値の件数だけ（読みに、同語は入らない）', () => {
    const count = expected.repeatedWord.occurrences.length;
    assert.equal(countWord(epub, paths, WORD, { withoutReadings: true }), count);
    assert.equal(countWord(epub, paths, WORD, { withoutReadings: false }), count);
    for (const path of paths) {
      for (const rt of readElements(epub.text(path), 'rt')) {
        assert.ok(!rt.text.includes(WORD), `読みに同語がある：${rt.text}`);
      }
    }
  });

  test('ルビ：ruby 要素の id・親文字・読み・括弧が一致し、位置は、XHTML の中の並びから数えた位置と同じ', () => {
    const found: unknown[] = [];
    for (const [index] of expected.chapters.entries()) {
      for (const paragraph of paragraphsOf(index)) {
        for (const ruby of readElements(paragraph.inner, 'ruby')) {
          // 親文字、(、読み、) の並び。タグの並びは rp・rp・rt・rt・rp・rp（開始と終了）
          assert.deepEqual(
            [...ruby.inner.matchAll(/<\/?([a-z]+)/g)].map((match) => match[1]),
            ['rp', 'rp', 'rt', 'rt', 'rp', 'rp'],
          );
          assert.deepEqual(
            readElements(ruby.inner, 'rp').map((rp) => rp.text),
            ['(', ')'],
          );
          assert.ok(ruby.inner.startsWith(textWithoutReadings(ruby.inner) + '<rp>'));
          const start = textWithoutReadings(paragraph.inner.slice(0, ruby.index)).length;
          const base = textWithoutReadings(ruby.inner);
          found.push({
            id: ruby.attributes.id,
            paragraphId: paragraph.attributes.id,
            base,
            reading: at(readElements(ruby.inner, 'rt'), 0).text,
            start,
            end: start + base.length,
          });
        }
      }
    }
    assert.deepEqual(found, expected.ruby);
  });

  test('ルビ：期待値の範囲が、段落の本文テキストの中の親文字と一致する。読みは、ひらがなだけ', () => {
    const texts = new Map(
      expected.chapters.flatMap((chapter) =>
        chapter.paragraphs.map((paragraph) => [paragraph.id, paragraph.text] as const),
      ),
    );
    for (const ruby of expected.ruby) {
      assert.equal(texts.get(ruby.paragraphId)?.slice(ruby.start, ruby.end), ruby.base, ruby.id);
      assert.match(ruby.reading, /^[ぁ-ゖ]+$/u, ruby.id);
    }
  });

  test('縦中横・組まない数字：span の class・id・数字が一致し、位置は、XHTML の中の並びから数えた位置と同じ', () => {
    const found: {
      className: string;
      id: string;
      paragraphId: string;
      text: string;
      start: number;
      end: number;
    }[] = [];
    for (const [index] of expected.chapters.entries()) {
      for (const paragraph of paragraphsOf(index)) {
        for (const span of readElements(paragraph.inner, 'span')) {
          const start = textWithoutReadings(paragraph.inner.slice(0, span.index)).length;
          found.push({
            className: span.attributes.class ?? '',
            id: span.attributes.id ?? '',
            paragraphId: paragraph.attributes.id ?? '',
            text: span.text,
            start,
            end: start + span.text.length,
          });
        }
      }
    }
    const withoutClass = (span: (typeof found)[number]) => ({
      id: span.id,
      paragraphId: span.paragraphId,
      text: span.text,
      start: span.start,
      end: span.end,
    });
    assert.deepEqual(
      found.filter((span) => span.className === 'tcy').map(withoutClass),
      expected.tcy,
    );
    assert.deepEqual(
      found.filter((span) => span.className === 'plain').map(withoutClass),
      expected.plainDigits,
    );
    assert.equal(found.length, expected.tcy.length + expected.plainDigits.length);
  });

  test('縦中横・組まない数字：期待値の範囲が、段落の本文テキストの中の数字と一致する。数字は、半角の2桁', () => {
    const texts = new Map(
      expected.chapters.flatMap((chapter) =>
        chapter.paragraphs.map((paragraph) => [paragraph.id, paragraph.text] as const),
      ),
    );
    for (const mark of [...expected.tcy, ...expected.plainDigits]) {
      assert.equal(texts.get(mark.paragraphId)?.slice(mark.start, mark.end), mark.text, mark.id);
      assert.match(mark.text, /^[0-9]{2}$/, mark.id);
    }
  });

  test('本文の組み方向：期待値（本全体・章ごと）と、パッケージ文書の向きが、一致する', () => {
    assert.equal(expected.writingMode, 'vertical-rl');
    assert.equal(expected.pageProgressionDirection, 'rtl');
    for (const chapter of expected.chapters) {
      assert.equal(chapter.writingMode, expected.writingMode);
    }
    const spine = at(readElements(epub.text('EPUB/package.opf'), 'spine'), 0);
    assert.equal(spine.attributes['page-progression-direction'], expected.pageProgressionDirection);
    const css = epub.text('EPUB/css/book.css');
    const rule = /^html \{\n {2}writing-mode: ([a-z-]+);\n\}$/m.exec(css);
    assert.equal(rule?.[1], expected.writingMode);
  });
});

describe('F-04：中身（手で確かめた値）', () => {
  test('書誌と、組み方向', () => {
    assert.equal(expected.id, 'F-04');
    assert.equal(expected.identifier, 'urn:uuid:90bf99a6-861b-5ab5-959e-3789ecc36cd0');
    assert.equal(expected.identifier, fixtureIdentifier('F-04'));
    assert.equal(expected.title, '縦書き合成本 F-04');
    assert.equal(expected.language, 'ja');
    assert.deepEqual(expected.creators, ['試験用の著者']);
    assert.equal(expected.writingMode, 'vertical-rl');
    assert.equal(expected.pageProgressionDirection, 'rtl');
  });

  test('章の数、場所、題、見出しの id、段落の数、組み方向', () => {
    assert.deepEqual(
      expected.chapters.map((chapter) => ({
        number: chapter.number,
        href: chapter.href,
        title: chapter.title,
        headingId: chapter.headingId,
        paragraphs: chapter.paragraphs.length,
        writingMode: chapter.writingMode,
      })),
      [
        {
          number: 1,
          href: 'text/ch1.xhtml',
          title: '第1章 港の朝',
          headingId: 'ch-1',
          paragraphs: 24,
          writingMode: 'vertical-rl',
        },
        {
          number: 2,
          href: 'text/ch2.xhtml',
          title: '第2章 海沿いの道',
          headingId: 'ch-2',
          paragraphs: 30,
          writingMode: 'vertical-rl',
        },
        {
          number: 3,
          href: 'text/ch3.xhtml',
          title: '第3章 夜の窓',
          headingId: 'ch-3',
          paragraphs: 24,
          writingMode: 'vertical-rl',
        },
      ],
    );
  });

  test('節は、第2章に3つだけ。目次は2階層で、第2章の下に3つの節（F-03 と同じ）', () => {
    assert.deepEqual(
      expected.chapters.map((chapter) => chapter.sections),
      [
        [],
        [
          { id: 'sec-2-1', title: '2.1 砂浜', firstParagraphId: 'p-2-5' },
          { id: 'sec-2-2', title: '2.2 岬へ', firstParagraphId: 'p-2-15' },
          { id: 'sec-2-3', title: '2.3 帰りの船', firstParagraphId: 'p-2-23' },
        ],
        [],
      ],
    );
    assert.deepEqual(expected.toc, [
      { title: '第1章 港の朝', href: 'text/ch1.xhtml', paragraphId: 'p-1-1', children: [] },
      {
        title: '第2章 海沿いの道',
        href: 'text/ch2.xhtml',
        paragraphId: 'p-2-1',
        children: [
          { title: '2.1 砂浜', href: 'text/ch2.xhtml#sec-2-1', paragraphId: 'p-2-5', children: [] },
          {
            title: '2.2 岬へ',
            href: 'text/ch2.xhtml#sec-2-2',
            paragraphId: 'p-2-15',
            children: [],
          },
          {
            title: '2.3 帰りの船',
            href: 'text/ch2.xhtml#sec-2-3',
            paragraphId: 'p-2-23',
            children: [],
          },
        ],
      },
      { title: '第3章 夜の窓', href: 'text/ch3.xhtml', paragraphId: 'p-3-1', children: [] },
    ]);
  });

  test('同語の語と、5件の位置（F-03 と同じ位置。1件目は、ルビの親文字）', () => {
    assert.deepEqual(expected.repeatedWord, {
      word: '灯台',
      occurrences: [
        { ordinal: 1, paragraphId: 'p-1-2', start: 17, end: 19, text: '灯台' },
        { ordinal: 2, paragraphId: 'p-1-2', start: 32, end: 34, text: '灯台' },
        { ordinal: 3, paragraphId: 'p-2-8', start: 24, end: 26, text: '灯台' },
        { ordinal: 4, paragraphId: 'p-3-1', start: 0, end: 2, text: '灯台' },
        { ordinal: 5, paragraphId: 'p-3-24', start: 32, end: 34, text: '灯台' },
      ],
    });
  });

  test('ルビ5か所：親文字・読み・位置（読みを除いた本文テキストの中の位置）', () => {
    assert.deepEqual(expected.ruby, [
      { id: 'ruby-1', paragraphId: 'p-1-1', base: '港', reading: 'みなと', start: 9, end: 10 },
      { id: 'ruby-2', paragraphId: 'p-1-2', base: '灯台', reading: 'とうだい', start: 17, end: 19 },
      {
        id: 'ruby-3',
        paragraphId: 'p-1-4',
        base: '朝焼け',
        reading: 'あさやけ',
        start: 9,
        end: 12,
      },
      { id: 'ruby-4', paragraphId: 'p-2-8', base: '岬', reading: 'みさき', start: 9, end: 10 },
      { id: 'ruby-5', paragraphId: 'p-3-2', base: '窓', reading: 'まど', start: 9, end: 10 },
    ]);
  });

  test('縦中横3か所と、組まない数字1か所：数字と位置', () => {
    assert.deepEqual(expected.tcy, [
      { id: 'tcy-1', paragraphId: 'p-1-3', text: '10', start: 13, end: 15 },
      { id: 'tcy-2', paragraphId: 'p-1-3', text: '12', start: 39, end: 41 },
      { id: 'tcy-3', paragraphId: 'p-2-3', text: '20', start: 14, end: 16 },
    ]);
    assert.deepEqual(expected.plainDigits, [
      { id: 'plain-1', paragraphId: 'p-1-3', text: '25', start: 22, end: 24 },
    ]);
  });

  test('ルビ・縦中横・同語の段落の本文（読みを除く）。決まった文のあとに4つの文が続く段落は、決まった文まで', () => {
    const texts = new Map(
      expected.chapters.flatMap((chapter) =>
        chapter.paragraphs.map((paragraph) => [paragraph.id, paragraph.text] as const),
      ),
    );
    assert.equal(
      texts.get('p-1-2'),
      '第1章・第2段落。港のはずれに古い灯台が立っていて、朝日を受けた灯台の白い壁がまぶしかった。',
    );
    assert.equal(
      texts.get('p-2-8'),
      '第2章・第8段落。岬の先まで歩いた彼は、はじめて灯台の扉に手をかけた。',
    );
    assert.equal(texts.get('p-3-1'), '灯台の光が海を照らし、夜の旅人を静かに導いていた。');
    assert.equal(
      texts.get('p-3-24'),
      '第3章・第24段落。旅はそこで終わり、最後に見えたのは、丘の上の灯台',
    );
    const prefixes: [string, string][] = [
      ['p-1-1', '第1章・第1段落。港の朝は、潮の香りと魚を運ぶ車の音で始まった。'],
      [
        'p-1-3',
        '第1章・第3段落。船は午前10時に港を出て、25日の夕方に戻る予定で、積み荷は12箱だった。',
      ],
      ['p-1-4', '第1章・第4段落。朝焼けの空の下で、漁師たちは網を繕っていた。'],
      ['p-2-3', '第2章・第3段落。市場は毎月20日に開かれ、遠くの村からも人が集まった。'],
      ['p-3-2', '第3章・第2段落。窓の外では、風が静かに雲を運んでいた。'],
    ];
    for (const [id, prefix] of prefixes) {
      assert.ok(texts.get(id)?.startsWith(prefix), id);
    }
  });
});

describe('F-04：文字', () => {
  const allParagraphs = expected.chapters.flatMap((chapter) =>
    chapter.paragraphs.map((paragraph) => ({ chapter: chapter.number, ...paragraph })),
  );

  test('段落の冒頭には「第<章>章・第<段落>段落。」が付く。ただし、段落の先頭に同語を置く p-3-1 だけは付けない', () => {
    for (const paragraph of allParagraphs) {
      const number = paragraph.id.split('-')[2];
      if (paragraph.id === 'p-3-1') {
        assert.ok(paragraph.text.startsWith(WORD));
      } else {
        assert.ok(
          paragraph.text.startsWith(`第${String(paragraph.chapter)}章・第${number ?? ''}段落。`),
          `${paragraph.id} の冒頭が違う：${paragraph.text.slice(0, 12)}`,
        );
      }
    }
  });

  test('決まった本文を持つ段落以外は、60〜200文字', () => {
    for (const paragraph of allParagraphs) {
      if (SPECIAL_PARAGRAPH_IDS.includes(paragraph.id)) continue;
      assert.ok(
        paragraph.text.length >= 60 && paragraph.text.length <= 200,
        `${paragraph.id} の長さが範囲外：${String(paragraph.text.length)}`,
      );
    }
  });

  test('段落は、空白（改行を含む）も制御文字も含まない', () => {
    assertNoWhitespace(Object.fromEntries(allParagraphs.map((p) => [p.id, p.text])));
  });

  test('すべての文字（段落・題・ルビの親文字と読み・数字）は、基本多言語面で、NFKC で変わらない', () => {
    assertStableCharacters([
      ...allParagraphs.map((paragraph) => paragraph.text),
      expected.title,
      ...expected.chapters.flatMap((chapter) => [
        chapter.title,
        ...chapter.sections.map((section) => section.title),
      ]),
      ...expected.ruby.flatMap((ruby) => [ruby.base, ruby.reading]),
      ...[...expected.tcy, ...expected.plainDigits].map((mark) => mark.text),
    ]);
  });

  test('同語は、見出し・題・読みに入らない（本全体の件数の試験と合わせて、段落の外に出ないことを保つ）', () => {
    const outside = [
      expected.title,
      ...expected.chapters.flatMap((chapter) => [
        chapter.title,
        ...chapter.sections.map((section) => section.title),
      ]),
      ...expected.ruby.map((ruby) => ruby.reading),
    ];
    for (const text of outside) {
      assert.ok(!text.includes(WORD), text);
    }
  });
});

describe('F-04：分量と書式', () => {
  test('どの章も、画面1つ（ページ送りの1ページ）に収まらない分量（合わせて2000文字以上）がある', () => {
    for (const chapter of expected.chapters) {
      const length = chapter.paragraphs.reduce((sum, paragraph) => sum + paragraph.text.length, 0);
      assert.ok(length >= 2000, `${chapter.href} は短すぎる：${String(length)} 文字`);
    }
  });

  test('決まった本文を持たない段落は、冒頭の文のあとに、重ならない4つの文が並ぶ', () => {
    for (const chapter of expected.chapters) {
      for (const paragraph of chapter.paragraphs) {
        if (SPECIAL_PARAGRAPH_IDS.includes(paragraph.id)) continue;
        const sentences = paragraph.text.split('。').slice(1, -1);
        assert.equal(sentences.length, 4, paragraph.id);
        assert.equal(new Set(sentences).size, 4, `${paragraph.id} に、同じ文が2度ある`);
        assert.equal(
          paragraph.text.split('。').at(-1),
          '',
          `${paragraph.id} が、句点で終わっていない`,
        );
      }
    }
  });

  test('決まった文のあとに4つの文が続く段落は、冒頭の文・決まった1文・重ならない4つの文が並ぶ', () => {
    for (const chapter of expected.chapters) {
      for (const paragraph of chapter.paragraphs) {
        if (!FILLED_SPECIAL_PARAGRAPH_IDS.includes(paragraph.id)) continue;
        const sentences = paragraph.text.split('。').slice(1, -1);
        assert.equal(sentences.length, 5, paragraph.id);
        assert.equal(new Set(sentences).size, 5, `${paragraph.id} に、同じ文が2度ある`);
        assert.equal(
          paragraph.text.split('。').at(-1),
          '',
          `${paragraph.id} が、句点で終わっていない`,
        );
      }
    }
  });

  test('どの章も、スタイルシート（css/book.css）を1つだけ読み込む。そのファイルは、本の中にある', () => {
    for (const path of chapterPaths) {
      const links = readElements(epub.text(path), 'link');
      assert.equal(links.length, 1, path);
      assert.deepEqual(at(links, 0).attributes, {
        rel: 'stylesheet',
        type: 'text/css',
        href: '../css/book.css',
      });
    }
    assert.ok(epub.has('EPUB/css/book.css'));
  });

  test('スタイルシート：html に縦書き。body には指定しない。縦中横は組み、組まない数字は組まない', () => {
    const css = epub.text('EPUB/css/book.css');
    assert.match(css, /^html \{\n {2}writing-mode: vertical-rl;\n\}$/m);
    assert.ok(!/body \{[^}]*writing-mode/.test(css), 'body に writing-mode がある');
    assert.match(css, /^\.tcy \{\n {2}text-combine-upright: all;\n\}$/m);
    assert.match(css, /^\.plain \{\n {2}text-combine-upright: none;\n\}$/m);
  });

  test('スタイルシートは、色を指定しない（読む人のテーマに任せる。docs/05 §3.4）', () => {
    const css = epub.text('EPUB/css/book.css');
    assert.ok(css.length > 0);
    assert.ok(!/color|background|#[0-9a-f]{3}|rgb|hsl/i.test(css), css);
  });

  test('ルビ・縦中横の要素は、本文の段落の中だけにある（見出し・目次にはない）', () => {
    for (const path of ['EPUB/nav.xhtml']) {
      const xml = epub.text(path);
      assert.equal(readElements(xml, 'ruby').length, 0, path);
      assert.equal(readElements(xml, 'span').length, 0, path);
    }
    for (const path of chapterPaths) {
      const xml = epub.text(path);
      for (const tag of ['h1', 'h2']) {
        for (const heading of readElements(xml, tag)) {
          assert.ok(!/<(ruby|span)/.test(heading.inner), heading.inner);
        }
      }
    }
  });
});

describe('F-04：f04Parts（EPUBの元になる仕様）', () => {
  test('仕様から組み立てたEPUBと、期待値は、buildF04 のものと同じ', () => {
    const parts = f04Parts();
    assert.ok(buildEpub(parts.spec).equals(book.epub));
    assert.deepEqual(parts.expected, book.expected);
  });

  test('2回呼んでも、同じ仕様・同じ期待値', () => {
    const first = f04Parts();
    const second = f04Parts();
    assert.deepEqual(second.spec, first.spec);
    assert.deepEqual(second.expected, first.expected);
  });

  test('仕様の spine は右開き（rtl）で、章の順', () => {
    const { spec } = f04Parts();
    assert.equal(spec.pageProgressionDirection, 'rtl');
    assert.deepEqual(spec.spine, ['ch1', 'ch2', 'ch3']);
  });
});

describe('F-04：決まった結果になる', () => {
  test('2回作っても、EPUB のバイト列と期待値が同じ', () => {
    const again = buildF04();
    assert.ok(again.epub.equals(book.epub));
    assert.deepEqual(again.expected, book.expected);
  });

  test('期待値は、JSON にして読み戻しても、同じ（undefined・NaN・日付などを含まない）', () => {
    const roundTrip: unknown = JSON.parse(JSON.stringify(book.expected));
    assert.deepEqual(roundTrip, book.expected);
  });

  test('本の名前は F-04（ファイル名の元になる）', () => {
    assert.equal(book.id, 'F-04');
  });

  test('期待値の型：F04Expected として扱える', () => {
    const typed: F04Expected = book.expected;
    assert.equal(typed.id, 'F-04');
  });
});
