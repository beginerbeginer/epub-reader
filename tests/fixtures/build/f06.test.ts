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
  openEpub,
  xhtmlPaths,
} from './book-checks.ts';
import { buildEpub, fixtureIdentifier } from './epub.ts';
import { buildF06, f06Parts, type F06Expected } from './f06.ts';
import { readElements } from './xhtml-readers.ts';

// tests/fixtures/build/f06.ts（F-06 右開き横書き本の生成。docs/05 §3.9）の試験。
// 実行：node --test "tests/fixtures/build/*.test.ts"（pnpm test:scripts）。
//
// 確かめることは、F-04（f04.test.ts）と同じ3つ。実際の画面で、右開きの横書きが、横書きのまま、
// 論理順に進むことは、M1-01c のエンジン契約試験が確かめる。

const book = buildF06();
const { expected } = book;
const epub = openEpub(book.epub);
const paths = xhtmlPaths(expected.chapters);

describe('F-06：EPUBの組み立て', () => {
  test('ZIP の項目は、決まった名前を、決まった順に並べる（先頭は mimetype）', () => {
    assert.deepEqual(epub.names, [
      'mimetype',
      'META-INF/container.xml',
      'EPUB/package.opf',
      'EPUB/nav.xhtml',
      'EPUB/text/ch1.xhtml',
      'EPUB/text/ch2.xhtml',
      'EPUB/css/book.css',
    ]);
  });

  test('パッケージ文書：識別子・題・著者・言語・更新日時。spine は右開き（rtl）', () => {
    const opf = epub.text('EPUB/package.opf');
    assert.ok(
      opf.includes(
        '<dc:identifier id="pub-id">urn:uuid:1e5232fb-43ab-557c-9d85-f2fda76e52f1</dc:identifier>',
      ),
    );
    assert.ok(opf.includes('<dc:title>右開き横書き本 F-06</dc:title>'));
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
        { id: 'css', href: 'css/book.css', 'media-type': 'text/css' },
      ],
    );
    assert.deepEqual(
      readElements(opf, 'itemref').map((itemref) => itemref.attributes.idref),
      ['ch1', 'ch2'],
    );
  });

  test('マニフェストの資源は、すべて ZIP にあり、ZIP の資源は、すべてマニフェストにある。nav は1つ', () => {
    assertManifestMatchesZip(epub);
  });
});

describe('F-06：期待値のJSONと、生成したXHTMLの突き合わせ', () => {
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

  test('期待値の向きが、パッケージ文書と一致し、組み方向は横書き（スタイルシートに writing-mode がない）', () => {
    const spine = at(readElements(epub.text('EPUB/package.opf'), 'spine'), 0);
    assert.equal(spine.attributes['page-progression-direction'], expected.pageProgressionDirection);
    for (const chapter of expected.chapters) {
      assert.equal(chapter.writingMode, 'horizontal-tb');
    }
    assert.ok(!epub.text('EPUB/css/book.css').includes('writing-mode'));
  });

  test('どの章も、スタイルシート（css/book.css）を1つだけ読み込む。色を指定しない（docs/05 §3.4）', () => {
    for (const chapter of expected.chapters) {
      const links = readElements(epub.text(chapterPath(chapter)), 'link');
      assert.equal(links.length, 1, chapter.href);
      assert.deepEqual(at(links, 0).attributes, {
        rel: 'stylesheet',
        type: 'text/css',
        href: '../css/book.css',
      });
    }
    const css = epub.text('EPUB/css/book.css');
    assert.ok(css.length > 0);
    assert.ok(!/color|background|#[0-9a-f]{3}|rgb|hsl/i.test(css), css);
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

describe('F-06：中身（手で確かめた値）', () => {
  test('書誌と、向き（右開き）', () => {
    assert.equal(expected.id, 'F-06');
    assert.equal(expected.identifier, 'urn:uuid:1e5232fb-43ab-557c-9d85-f2fda76e52f1');
    assert.equal(expected.identifier, fixtureIdentifier('F-06'));
    assert.equal(expected.title, '右開き横書き本 F-06');
    assert.equal(expected.language, 'ja');
    assert.deepEqual(expected.creators, ['試験用の著者']);
    assert.equal(expected.pageProgressionDirection, 'rtl');
  });

  test('章は2つ：第1章（24段落）、第2章（24段落）。どちらも横書き', () => {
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
          writingMode: 'horizontal-tb',
        },
        {
          number: 2,
          href: 'text/ch2.xhtml',
          title: '第2章 海沿いの道',
          headingId: 'ch-2',
          paragraphs: 24,
          writingMode: 'horizontal-tb',
        },
      ],
    );
  });

  test('目次：階層なしの2項目', () => {
    assert.deepEqual(expected.toc, [
      { title: '第1章 港の朝', href: 'text/ch1.xhtml', paragraphId: 'p-1-1', children: [] },
      { title: '第2章 海沿いの道', href: 'text/ch2.xhtml', paragraphId: 'p-2-1', children: [] },
    ]);
  });
});

describe('F-06：文字と分量', () => {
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

  test('どの章も、画面1つ（ページ送りの1ページ）に収まらない分量（合わせて2000文字以上）がある', () => {
    for (const chapter of expected.chapters) {
      const length = chapter.paragraphs.reduce((sum, paragraph) => sum + paragraph.text.length, 0);
      assert.ok(length >= 2000, `${chapter.href} は短すぎる：${String(length)} 文字`);
    }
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

describe('F-06：f06Parts（EPUBの元になる仕様）', () => {
  test('仕様から組み立てたEPUBと、期待値は、buildF06 のものと同じ', () => {
    const parts = f06Parts();
    assert.ok(buildEpub(parts.spec).equals(book.epub));
    assert.deepEqual(parts.expected, book.expected);
  });

  test('仕様の spine は右開き（rtl）で、章の順', () => {
    const { spec } = f06Parts();
    assert.equal(spec.pageProgressionDirection, 'rtl');
    assert.deepEqual(spec.spine, ['ch1', 'ch2']);
  });
});

describe('F-06：決まった結果になる', () => {
  test('2回作っても、EPUB のバイト列と期待値が同じ', () => {
    const again = buildF06();
    assert.ok(again.epub.equals(book.epub));
    assert.deepEqual(again.expected, book.expected);
  });

  test('期待値は、JSON にして読み戻しても、同じ', () => {
    const roundTrip: unknown = JSON.parse(JSON.stringify(book.expected));
    assert.deepEqual(roundTrip, book.expected);
  });

  test('本の名前は F-06（ファイル名の元になる）。期待値の型：F06Expected として扱える', () => {
    assert.equal(book.id, 'F-06');
    const typed: F06Expected = book.expected;
    assert.equal(typed.id, 'F-06');
  });
});
