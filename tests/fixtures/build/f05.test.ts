import assert from 'node:assert/strict';
import { posix } from 'node:path';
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
  openEpub,
  xhtmlPaths,
} from './book-checks.ts';
import { buildEpub, fixtureIdentifier } from './epub.ts';
import { buildF05, f05Parts, type F05Expected } from './f05.ts';
import { readElements } from './xhtml-readers.ts';

// tests/fixtures/build/f05.ts（F-05 縦横混在本の生成。docs/05 §3.9）の試験。
// 実行：node --test "tests/fixtures/build/*.test.ts"（pnpm test:scripts）。
//
// 確かめることは、F-04（f04.test.ts）と同じ3つ。期待値のJSONと生成したEPUBの突き合わせ、手で確かめた値、
// 決まった結果になること。実際の画面で、文書ごとに組み方向が変わることは、M1-01c のエンジン契約試験が確かめる。

const book = buildF05();
const { expected } = book;
const epub = openEpub(book.epub);
const paths = xhtmlPaths(expected.chapters);

/** 章の文書が読み込むスタイルシートの href（文書からの相対）。1つだけ読み込む。 */
const stylesheetHrefOf = (chapterIndex: number): string => {
  const links = readElements(epub.text(chapterPath(at(expected.chapters, chapterIndex))), 'link');
  assert.equal(links.length, 1);
  return at(links, 0).attributes.href ?? '';
};

describe('F-05：EPUBの組み立て', () => {
  test('ZIP の項目は、決まった名前を、決まった順に並べる（先頭は mimetype）。スタイルシートは2つ', () => {
    assert.deepEqual(epub.names, [
      'mimetype',
      'META-INF/container.xml',
      'EPUB/package.opf',
      'EPUB/nav.xhtml',
      'EPUB/text/ch1.xhtml',
      'EPUB/text/ch2.xhtml',
      'EPUB/text/ch3.xhtml',
      'EPUB/css/horizontal.css',
      'EPUB/css/vertical.css',
    ]);
  });

  test('パッケージ文書：識別子・題・著者・言語・更新日時。向きは指定しない（文書ごとに、進む向きが変わるように）', () => {
    const opf = epub.text('EPUB/package.opf');
    assert.ok(
      opf.includes(
        '<dc:identifier id="pub-id">urn:uuid:05d9a885-cda0-5284-9065-ab6997e43d98</dc:identifier>',
      ),
    );
    assert.ok(opf.includes('<dc:title>縦横混在本 F-05</dc:title>'));
    assert.ok(opf.includes('<dc:creator>試験用の著者</dc:creator>'));
    assert.ok(opf.includes('<dc:language>ja</dc:language>'));
    assert.ok(opf.includes('<meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>'));
    assert.ok(!opf.includes('page-progression-direction'));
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
        { id: 'css-horizontal', href: 'css/horizontal.css', 'media-type': 'text/css' },
        { id: 'css-vertical', href: 'css/vertical.css', 'media-type': 'text/css' },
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

describe('F-05：期待値のJSONと、生成したXHTMLの突き合わせ', () => {
  test('章ごとに、段落の id・本文テキスト、見出しが、一致する（節はない）', () => {
    assertChaptersMatchXhtml(epub, expected.chapters, {
      withoutReadings: false,
      language: expected.language,
    });
    for (const chapter of expected.chapters) {
      assert.deepEqual(chapter.sections, []);
    }
  });

  test('目次（nav）が、期待値の toc と一致し、移動先は存在する', () => {
    assertTocMatches(epub, expected);
  });

  test('リンクと資源の参照は、すべて存在する先を指す。id は、1つの文書の中で重ならない', () => {
    assertReferencesResolve(epub, paths);
  });

  test('スタイルシート：横書きの文書（扉・後書き）は横書き用、縦書きの文書（本文）は縦書き用を、1つだけ読み込む', () => {
    assert.deepEqual(
      expected.chapters.map((_, index) => stylesheetHrefOf(index)),
      ['../css/horizontal.css', '../css/vertical.css', '../css/horizontal.css'],
    );
    for (const chapter of expected.chapters) {
      const link = at(readElements(epub.text(chapterPath(chapter)), 'link'), 0);
      assert.deepEqual(link.attributes, {
        rel: 'stylesheet',
        type: 'text/css',
        href: link.attributes.href,
      });
    }
  });

  test('縦書きは、body に指定する（html には指定しない）。横書き用には、writing-mode を書かない', () => {
    const vertical = epub.text('EPUB/css/vertical.css');
    assert.match(vertical, /^body \{\n {2}writing-mode: vertical-rl;\n/m);
    assert.ok(!/html \{[^}]*writing-mode/.test(vertical), 'html に writing-mode がある');
    const horizontal = epub.text('EPUB/css/horizontal.css');
    assert.ok(!horizontal.includes('writing-mode'), horizontal);
  });

  test('スタイルシートは、色を指定しない（読む人のテーマに任せる。docs/05 §3.4）', () => {
    for (const path of ['EPUB/css/horizontal.css', 'EPUB/css/vertical.css']) {
      const css = epub.text(path);
      assert.ok(css.length > 0, path);
      assert.ok(!/color|background|#[0-9a-f]{3}|rgb|hsl/i.test(css), css);
    }
  });

  test('期待値の組み方向が、章のスタイルシート（縦書き用か、横書き用か）と一致する', () => {
    for (const [index, chapter] of expected.chapters.entries()) {
      const css = epub.text(posix.normalize(posix.join('EPUB/text', stylesheetHrefOf(index))));
      const actual = css.includes('writing-mode: vertical-rl;') ? 'vertical-rl' : 'horizontal-tb';
      assert.equal(actual, chapter.writingMode, chapter.href);
    }
  });

  test('ルビ・縦中横・リンク・図・脚注はない（同語もない）', () => {
    for (const path of paths) {
      const xml = epub.text(path);
      for (const tag of ['ruby', 'span', 'figure', 'aside', 'img']) {
        assert.equal(readElements(xml, tag).length, 0, `${path} に <${tag}> がある`);
      }
      assert.ok(!xml.includes('灯台'), path);
    }
    for (const chapter of expected.chapters) {
      assert.equal(readElements(epub.text(chapterPath(chapter)), 'a').length, 0);
    }
  });
});

describe('F-05：中身（手で確かめた値）', () => {
  test('書誌。向き（page-progression-direction）は、指定なし（null）', () => {
    assert.equal(expected.id, 'F-05');
    assert.equal(expected.identifier, 'urn:uuid:05d9a885-cda0-5284-9065-ab6997e43d98');
    assert.equal(expected.identifier, fixtureIdentifier('F-05'));
    assert.equal(expected.title, '縦横混在本 F-05');
    assert.equal(expected.language, 'ja');
    assert.deepEqual(expected.creators, ['試験用の著者']);
    assert.equal(expected.pageProgressionDirection, null);
  });

  test('文書は3つ：扉（横書き・3段落）、本文（縦書き・30段落）、後書き（横書き・12段落）', () => {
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
          title: '扉',
          headingId: 'ch-1',
          paragraphs: 3,
          writingMode: 'horizontal-tb',
        },
        {
          number: 2,
          href: 'text/ch2.xhtml',
          title: '本文',
          headingId: 'ch-2',
          paragraphs: 30,
          writingMode: 'vertical-rl',
        },
        {
          number: 3,
          href: 'text/ch3.xhtml',
          title: '後書き',
          headingId: 'ch-3',
          paragraphs: 12,
          writingMode: 'horizontal-tb',
        },
      ],
    );
  });

  test('目次：階層なしの3項目', () => {
    assert.deepEqual(expected.toc, [
      { title: '扉', href: 'text/ch1.xhtml', paragraphId: 'p-1-1', children: [] },
      { title: '本文', href: 'text/ch2.xhtml', paragraphId: 'p-2-1', children: [] },
      { title: '後書き', href: 'text/ch3.xhtml', paragraphId: 'p-3-1', children: [] },
    ]);
  });
});

describe('F-05：文字と分量', () => {
  const allParagraphs = expected.chapters.flatMap((chapter) =>
    chapter.paragraphs.map((paragraph) => ({ chapter: chapter.number, ...paragraph })),
  );

  test('どの段落も、冒頭の文「第<章>章・第<段落>段落。」のあとに、重ならない4つの文が並び、60〜200文字', () => {
    for (const paragraph of allParagraphs) {
      const number = paragraph.id.split('-')[2];
      assert.ok(
        paragraph.text.startsWith(`第${String(paragraph.chapter)}章・第${number ?? ''}段落。`),
        paragraph.id,
      );
      const sentences = paragraph.text.split('。').slice(1, -1);
      assert.equal(sentences.length, 4, paragraph.id);
      assert.equal(new Set(sentences).size, 4, `${paragraph.id} に、同じ文が2度ある`);
      assert.equal(paragraph.text.split('。').at(-1), '', paragraph.id);
      assert.ok(paragraph.text.length >= 60 && paragraph.text.length <= 200, paragraph.id);
    }
  });

  test('縦書きの本文は、画面1つ（ページ送りの1ページ）に収まらない分量（2000文字以上）がある', () => {
    const body = at(expected.chapters, 1);
    const length = body.paragraphs.reduce((sum, paragraph) => sum + paragraph.text.length, 0);
    assert.ok(length >= 2000, `本文は短すぎる：${String(length)} 文字`);
  });

  test('段落は、空白（改行を含む）も制御文字も含まない', () => {
    assertNoWhitespace(Object.fromEntries(allParagraphs.map((p) => [p.id, p.text])));
  });

  test('すべての文字は、基本多言語面で、NFKC で変わらない', () => {
    assertStableCharacters([
      ...allParagraphs.map((paragraph) => paragraph.text),
      expected.title,
      ...expected.chapters.map((chapter) => chapter.title),
    ]);
  });
});

describe('F-05：f05Parts（EPUBの元になる仕様）', () => {
  test('仕様から組み立てたEPUBと、期待値は、buildF05 のものと同じ', () => {
    const parts = f05Parts();
    assert.ok(buildEpub(parts.spec).equals(book.epub));
    assert.deepEqual(parts.expected, book.expected);
  });

  test('仕様の spine は、向きの指定なしで、章の順', () => {
    const { spec } = f05Parts();
    assert.equal(spec.pageProgressionDirection, undefined);
    assert.deepEqual(spec.spine, ['ch1', 'ch2', 'ch3']);
  });
});

describe('F-05：決まった結果になる', () => {
  test('2回作っても、EPUB のバイト列と期待値が同じ', () => {
    const again = buildF05();
    assert.ok(again.epub.equals(book.epub));
    assert.deepEqual(again.expected, book.expected);
  });

  test('期待値は、JSON にして読み戻しても、同じ（pageProgressionDirection の null も残る）', () => {
    const roundTrip: unknown = JSON.parse(JSON.stringify(book.expected));
    assert.deepEqual(roundTrip, book.expected);
  });

  test('本の名前は F-05（ファイル名の元になる）。期待値の型：F05Expected として扱える', () => {
    assert.equal(book.id, 'F-05');
    const typed: F05Expected = book.expected;
    assert.equal(typed.id, 'F-05');
  });
});
