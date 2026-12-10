import assert from 'node:assert/strict';
import { posix } from 'node:path';
import { describe, test } from 'node:test';
import type { ExpectedTocEntry } from './book-parts.ts';
import { buildEpub, fixtureIdentifier } from './epub.ts';
import { buildF03, f03Parts, type F03Expected } from './f03.ts';
import { readPngChunks, readPngHeader, readZip } from './readers.ts';
import {
  readAttributeValues,
  readElements,
  readIds,
  readLinks,
  readToc,
  textOf,
} from './xhtml-readers.ts';

// tests/fixtures/build/f03.ts（F-03 横書き合成本の生成。docs/05 §3.4）の試験。
// 実行：node --test "tests/fixtures/build/*.test.ts"（pnpm test:scripts）。
//
// 確かめることは、3つある。
// 1. 期待値のJSONが、生成したEPUBの中身と食い違わない（段落、目次、リンク、画像を、別に書いた読み手で読んで、
//    1つずつ突き合わせる）。JSONだけを見て「合っている」とは言えない。
// 2. 期待値の主な値が、手で確かめた値と一致する（同語の位置は、Python で数え直した値）。
// 3. 同じ入力から、同じバイト列になる。
// 仕様への適合（EPUBCheck）は、`pnpm fixtures`（scripts/epubcheck.ts）が、生成した本を実際に検査して
// 確かめる。ここでは、EPUBCheck が指摘しそうな取り違え（存在しない参照先、マニフェストの過不足）を、
// 先に見つける。

const book = buildF03();
const { expected } = book;
const zip = readZip(book.epub);
const files = new Map(zip.entries.map((entry) => [entry.name, entry.data]));

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  assert.ok(item !== undefined, `${String(index)} 番目がない`);
  return item;
}

function file(path: string): Buffer {
  const data = files.get(path);
  assert.ok(data !== undefined, `${path} が ZIP にない`);
  return data;
}

function textFile(path: string): string {
  return file(path).toString('utf8');
}

const WORD = '灯台';
const chapterPath = (index: number): string => `EPUB/${at(expected.chapters, index).href}`;
/** 本の中のXHTML（目次と、3つの章）。 */
const xhtmlPaths = ['EPUB/nav.xhtml', chapterPath(0), chapterPath(1), chapterPath(2)];

/** 同語・脚注・外部リンクのために、決まった本文を持つ段落。本文は、手で確かめた値を別に試験している。 */
const SPECIAL_PARAGRAPH_IDS = ['p-1-2', 'p-1-3', 'p-2-8', 'p-3-1', 'p-3-2', 'p-3-24'];

/** id のある段落（本文の段落）。脚注の中の段落は、id がないので含めない。 */
function paragraphsOf(chapterIndex: number) {
  return readElements(textFile(chapterPath(chapterIndex)), 'p').filter(
    (paragraph) => paragraph.attributes.id !== undefined,
  );
}

function countWord(text: string): number {
  let count = 0;
  for (let from = text.indexOf(WORD); from >= 0; from = text.indexOf(WORD, from + WORD.length)) {
    count += 1;
  }
  return count;
}

describe('F-03：EPUBの組み立て', () => {
  test('ZIP の項目は、決まった名前を、決まった順に並べる（先頭は mimetype）', () => {
    assert.deepEqual(
      zip.entries.map((entry) => entry.name),
      [
        'mimetype',
        'META-INF/container.xml',
        'EPUB/package.opf',
        'EPUB/nav.xhtml',
        'EPUB/text/ch1.xhtml',
        'EPUB/text/ch2.xhtml',
        'EPUB/text/ch3.xhtml',
        'EPUB/css/book.css',
        'EPUB/images/cover.png',
        'EPUB/images/figure-1.png',
      ],
    );
  });

  test('パッケージ文書：識別子・題・著者・言語・更新日時。向きは指定しない', () => {
    const opf = textFile('EPUB/package.opf');
    assert.ok(
      opf.includes(
        '<dc:identifier id="pub-id">urn:uuid:f16f37d8-00c1-5900-859d-ba8f14d991e4</dc:identifier>',
      ),
    );
    assert.ok(opf.includes('<dc:title>横書き合成本 F-03</dc:title>'));
    assert.ok(opf.includes('<dc:creator>試験用の著者</dc:creator>'));
    assert.ok(opf.includes('<dc:language>ja</dc:language>'));
    assert.ok(opf.includes('<meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>'));
    assert.ok(!opf.includes('page-progression-direction'));
  });

  test('マニフェストと spine：資源の id・場所・種類・properties と、読む順', () => {
    const opf = textFile('EPUB/package.opf');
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
        {
          id: 'cover',
          href: 'images/cover.png',
          'media-type': 'image/png',
          properties: 'cover-image',
        },
        { id: 'figure-1', href: 'images/figure-1.png', 'media-type': 'image/png' },
      ],
    );
    assert.deepEqual(
      readElements(opf, 'itemref').map((itemref) => itemref.attributes.idref),
      ['ch1', 'ch2', 'ch3'],
    );
  });

  test('マニフェストの資源は、すべて ZIP にあり、ZIP の資源は、すべてマニフェストにある（EPUBCheck の指摘を先に防ぐ）', () => {
    const opf = textFile('EPUB/package.opf');
    const hrefs = readElements(opf, 'item').map((item) => `EPUB/${item.attributes.href ?? ''}`);
    for (const href of hrefs) {
      assert.ok(files.has(href), `マニフェストの ${href} が ZIP にない`);
    }
    const listed = new Set([...hrefs, 'mimetype', 'META-INF/container.xml', 'EPUB/package.opf']);
    for (const name of files.keys()) {
      assert.ok(listed.has(name), `ZIP の ${name} が、マニフェストにない`);
    }
  });

  test('nav の項目は、ちょうど1つ（EPUB 3 の決まり）', () => {
    const opf = textFile('EPUB/package.opf');
    const withNav = readElements(opf, 'item').filter((item) =>
      (item.attributes.properties ?? '').split(' ').includes('nav'),
    );
    assert.equal(withNav.length, 1);
  });
});

describe('F-03：期待値のJSONと、生成したXHTMLの突き合わせ', () => {
  test('章ごとに、段落の id と本文テキストが、一致する', () => {
    for (const [index, chapter] of expected.chapters.entries()) {
      const actual = paragraphsOf(index).map((paragraph) => ({
        id: paragraph.attributes.id,
        text: paragraph.text,
      }));
      assert.deepEqual(actual, chapter.paragraphs, `${chapter.href} の段落が違う`);
    }
  });

  test('段落の id は p-<章>-<段落>。段落は1から連番で、章の中の通し番号', () => {
    for (const chapter of expected.chapters) {
      assert.deepEqual(
        chapter.paragraphs.map((paragraph) => paragraph.id),
        chapter.paragraphs.map((_, index) => `p-${String(chapter.number)}-${String(index + 1)}`),
      );
    }
  });

  test('id のない段落は、第1章の脚注の中の1つだけ（本文の段落は、すべて id を持つ）', () => {
    const noId = expected.chapters.map(
      (_, index) =>
        readElements(textFile(chapterPath(index)), 'p').filter(
          (paragraph) => paragraph.attributes.id === undefined,
        ).length,
    );
    assert.deepEqual(noId, [1, 0, 0]);
  });

  test('章の見出し（h1）と節の見出し（h2）の id・題が一致し、節の firstParagraphId は、見出しのすぐ後ろの段落', () => {
    for (const [index, chapter] of expected.chapters.entries()) {
      const xml = textFile(chapterPath(index));
      const h1 = readElements(xml, 'h1');
      assert.equal(h1.length, 1);
      assert.equal(at(h1, 0).attributes.id, chapter.headingId);
      assert.equal(at(h1, 0).text, chapter.title);
      assert.equal(chapter.headingId, `ch-${String(chapter.number)}`);

      const h2 = readElements(xml, 'h2');
      assert.deepEqual(
        h2.map((heading) => ({ id: heading.attributes.id, title: heading.text })),
        chapter.sections.map((section) => ({ id: section.id, title: section.title })),
      );
      const paragraphs = readElements(xml, 'p').filter((p) => p.attributes.id !== undefined);
      for (const [number, section] of chapter.sections.entries()) {
        const heading = at(h2, number);
        const next = paragraphs.find((paragraph) => paragraph.index > heading.index);
        assert.equal(next?.attributes.id, section.firstParagraphId);
        assert.equal(section.id, `sec-${String(chapter.number)}-${String(number + 1)}`);
      }
      // 見出しは、最初の段落より前にある
      assert.ok(at(h1, 0).index < at(paragraphs, 0).index);
    }
  });

  test('目次（nav）が、期待値の toc と、題・href・入れ子まで一致する', () => {
    const dropParagraphId = (entries: readonly ExpectedTocEntry[]): unknown[] =>
      entries.map((entry) => ({
        title: entry.title,
        href: entry.href,
        children: dropParagraphId(entry.children),
      }));
    assert.deepEqual(readToc(textFile('EPUB/nav.xhtml')), dropParagraphId(expected.toc));
  });

  test('目次の項目は、存在する先を指し、paragraphId は、移動先の最初の段落になる', () => {
    function check(entries: readonly ExpectedTocEntry[]): void {
      for (const entry of entries) {
        const [target = '', fragment] = entry.href.split('#');
        const chapter = expected.chapters.find((candidate) => candidate.href === target);
        assert.ok(chapter, `${entry.href} が、章の文書を指していない`);
        if (fragment === undefined) {
          assert.equal(entry.paragraphId, at(chapter.paragraphs, 0).id);
        } else {
          assert.ok(readIds(textFile(`EPUB/${target}`)).includes(fragment));
          const section = chapter.sections.find((candidate) => candidate.id === fragment);
          assert.ok(section, `${entry.href} が、節の見出しを指していない`);
          assert.equal(entry.paragraphId, section.firstParagraphId);
        }
        check(entry.children);
      }
    }
    check(expected.toc);
  });

  test('同語：start・end の範囲が、段落の原文の中の語と一致し、通し番号は読む順', () => {
    const { word, occurrences } = expected.repeatedWord;
    assert.equal(word, WORD);
    const order = expected.chapters.flatMap((chapter) => chapter.paragraphs.map((p) => p.id));
    let previous = { paragraph: -1, start: -1 };
    for (const [index, occurrence] of occurrences.entries()) {
      assert.equal(occurrence.ordinal, index + 1);
      const paragraph = expected.chapters
        .flatMap((chapter) => chapter.paragraphs)
        .find((candidate) => candidate.id === occurrence.paragraphId);
      assert.ok(paragraph, `${occurrence.paragraphId} という段落がない`);
      assert.equal(paragraph.text.slice(occurrence.start, occurrence.end), WORD);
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

  test('同語は、本全体（見出し・目次・脚注・図の説明を含む、すべてのXHTML）で、期待値の件数だけ', () => {
    const found = xhtmlPaths.reduce((sum, path) => sum + countWord(textOf(textFile(path))), 0);
    assert.equal(found, expected.repeatedWord.occurrences.length);
  });

  test('脚注：参照（noteref）と、同じ文書の末尾の脚注（aside）が対応する', () => {
    const { footnote } = expected;
    const chapterIndex = expected.chapters.findIndex((chapter) =>
      chapter.paragraphs.some((paragraph) => paragraph.id === footnote.paragraphId),
    );
    assert.equal(chapterIndex, 0);
    const xml = textFile(chapterPath(chapterIndex));
    const paragraph = paragraphsOf(chapterIndex).find(
      (candidate) => candidate.attributes.id === footnote.paragraphId,
    );
    assert.ok(paragraph);
    const references = readLinks(paragraph.inner).filter(
      (link) => link.attributes['epub:type'] === 'noteref',
    );
    assert.equal(references.length, 1);
    assert.deepEqual(at(references, 0).attributes, {
      href: `#${footnote.noteId}`,
      id: footnote.referenceId,
      'epub:type': 'noteref',
    });
    assert.equal(at(references, 0).text, footnote.label);

    const asides = readElements(xml, 'aside');
    assert.equal(asides.length, 1);
    const aside = at(asides, 0);
    assert.deepEqual(aside.attributes, { 'epub:type': 'footnote', id: footnote.noteId });
    assert.equal(at(readElements(aside.inner, 'p'), 0).text, footnote.text);
    const lastParagraph = at(paragraphsOf(chapterIndex), paragraphsOf(chapterIndex).length - 1);
    assert.ok(aside.index > lastParagraph.index, '脚注が、章の末尾にない');
  });

  test('外部リンク：段落の中に1つだけあり、本の中の外部のURLは、これだけ', () => {
    const { externalLink } = expected;
    const chapterIndex = expected.chapters.findIndex((chapter) =>
      chapter.paragraphs.some((paragraph) => paragraph.id === externalLink.paragraphId),
    );
    assert.equal(chapterIndex, 2);
    const paragraph = paragraphsOf(chapterIndex).find(
      (candidate) => candidate.attributes.id === externalLink.paragraphId,
    );
    assert.ok(paragraph);
    assert.deepEqual(
      readLinks(paragraph.inner).map((link) => ({ href: link.href, text: link.text })),
      [{ href: externalLink.href, text: externalLink.text }],
    );
    assert.equal(externalLink.href, 'https://example.com/f-03/external');

    const absolute = xhtmlPaths.flatMap((path) =>
      readAttributeValues(textFile(path), 'href').filter((value) =>
        /^[a-z][a-z0-9+.-]*:/i.test(value),
      ),
    );
    assert.deepEqual(absolute, [externalLink.href]);
  });

  test('図：figure の中に、画像・代替テキスト・説明があり、決まった段落の直後にある', () => {
    const { figure } = expected;
    const xml = textFile(chapterPath(1));
    const figures = readElements(xml, 'figure');
    assert.equal(figures.length, 1);
    const element = at(figures, 0);
    assert.deepEqual(element.attributes, { id: figure.id });
    assert.deepEqual(at(readElements(element.inner, 'img'), 0).attributes, {
      src: `../${figure.href}`,
      alt: figure.alt,
      width: String(figure.width),
      height: String(figure.height),
    });
    assert.equal(at(readElements(element.inner, 'figcaption'), 0).text, figure.caption);

    const paragraphs = paragraphsOf(1);
    const before = paragraphs.filter((paragraph) => paragraph.index < element.index);
    const after = paragraphs.filter((paragraph) => paragraph.index > element.index);
    assert.equal(at(before, before.length - 1).attributes.id, figure.afterParagraphId);
    assert.equal(
      at(after, 0).attributes.id,
      `p-2-${String(Number(figure.afterParagraphId.split('-')[2]) + 1)}`,
    );
  });

  test('画像：ZIP の中の PNG の大きさが、期待値（表紙と図）と一致する', () => {
    for (const image of [expected.cover, expected.figure]) {
      const chunks = readPngChunks(file(`EPUB/${image.href}`));
      const header = readPngHeader(at(chunks, 0));
      assert.equal(header.width, image.width);
      assert.equal(header.height, image.height);
    }
  });

  test('リンクと資源の参照（href・src）は、すべて存在する先を指す。同じ文書の #id は、その id がある', () => {
    for (const path of xhtmlPaths) {
      const xml = textFile(path);
      for (const value of [
        ...readAttributeValues(xml, 'href'),
        ...readAttributeValues(xml, 'src'),
      ]) {
        if (/^[a-z][a-z0-9+.-]*:/i.test(value)) continue; // 外部のURLは、別の試験で確かめる
        const [reference = '', fragment] = value.split('#');
        const target =
          reference === '' ? path : posix.normalize(posix.join(posix.dirname(path), reference));
        assert.ok(files.has(target), `${path} の ${value} が、ZIP にない ${target} を指している`);
        if (fragment !== undefined) {
          assert.ok(
            readIds(textFile(target)).includes(fragment),
            `${path} の ${value} が、存在しない id を指している`,
          );
        }
      }
    }
  });

  test('id は、1つの文書の中で重ならない', () => {
    for (const path of xhtmlPaths) {
      const ids = readIds(textFile(path));
      assert.equal(new Set(ids).size, ids.length, `${path} に、重なる id がある`);
    }
  });
});

describe('F-03：中身（手で確かめた値）', () => {
  test('書誌と、表紙・図の大きさ', () => {
    assert.equal(expected.id, 'F-03');
    assert.equal(expected.identifier, 'urn:uuid:f16f37d8-00c1-5900-859d-ba8f14d991e4');
    assert.equal(expected.identifier, fixtureIdentifier('F-03'));
    assert.equal(expected.title, '横書き合成本 F-03');
    assert.equal(expected.language, 'ja');
    assert.deepEqual(expected.creators, ['試験用の著者']);
    assert.deepEqual(expected.cover, { href: 'images/cover.png', width: 90, height: 120 });
    assert.equal(expected.figure.href, 'images/figure-1.png');
    assert.equal(expected.figure.width, 120);
    assert.equal(expected.figure.height, 60);
  });

  test('章の数、場所、題、見出しの id、段落の数', () => {
    assert.deepEqual(
      expected.chapters.map((chapter) => ({
        number: chapter.number,
        href: chapter.href,
        title: chapter.title,
        headingId: chapter.headingId,
        paragraphs: chapter.paragraphs.length,
      })),
      [
        {
          number: 1,
          href: 'text/ch1.xhtml',
          title: '第1章 港の朝',
          headingId: 'ch-1',
          paragraphs: 24,
        },
        {
          number: 2,
          href: 'text/ch2.xhtml',
          title: '第2章 海沿いの道',
          headingId: 'ch-2',
          paragraphs: 30,
        },
        {
          number: 3,
          href: 'text/ch3.xhtml',
          title: '第3章 夜の窓',
          headingId: 'ch-3',
          paragraphs: 24,
        },
      ],
    );
  });

  test('節は、第2章に3つだけ', () => {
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
  });

  test('目次：2階層。第2章の下に3つの節', () => {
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

  test('同語の語と、5件の位置（同じ段落に2件、段落の先頭に1件、末尾に1件）', () => {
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

  test('同語・脚注・外部リンクの段落の本文', () => {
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
      texts.get('p-1-3'),
      '第1章・第3段落。港の掲示板には、古い注意書きが残っていた。[1]海の向こうには、広い空が続いている。',
    );
    assert.equal(
      texts.get('p-2-8'),
      '第2章・第8段落。岬の先まで歩いた彼は、はじめて灯台の扉に手をかけた。',
    );
    assert.equal(texts.get('p-3-1'), '灯台の光が海を照らし、夜の旅人を静かに導いていた。');
    assert.equal(
      texts.get('p-3-2'),
      '第3章・第2段落。くわしい話は、外部のページにも書かれている。',
    );
    assert.equal(
      texts.get('p-3-24'),
      '第3章・第24段落。旅はそこで終わり、最後に見えたのは、丘の上の灯台',
    );
  });

  test('脚注・外部リンク・図の値', () => {
    assert.deepEqual(expected.footnote, {
      paragraphId: 'p-1-3',
      referenceId: 'fnref-1',
      noteId: 'fn-1',
      label: '[1]',
      text: 'これは脚注の本文である。港の掲示板に残る注意書きの補足。',
    });
    assert.deepEqual(expected.externalLink, {
      paragraphId: 'p-3-2',
      href: 'https://example.com/f-03/external',
      text: '外部のページ',
    });
    assert.deepEqual(expected.figure, {
      id: 'fig-1',
      href: 'images/figure-1.png',
      alt: '港の見取り図を表す、色の帯の画像',
      caption: '図1 港の見取り図',
      width: 120,
      height: 60,
      afterParagraphId: 'p-2-10',
    });
  });
});

describe('F-03：文字', () => {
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

  test('段落は、空白（改行を含む）も制御文字も含まない。描画で空白が畳まれても、本文の位置が変わらないようにする', () => {
    for (const paragraph of allParagraphs) {
      assert.ok(!/\s/u.test(paragraph.text), `${paragraph.id} に空白がある`);
      assert.ok(!/\p{Cc}/u.test(paragraph.text), `${paragraph.id} に制御文字がある`);
    }
  });

  test('すべての文字は、基本多言語面（サロゲートペアなし）で、NFKC で変わらない', () => {
    const texts = [
      ...allParagraphs.map((paragraph) => paragraph.text),
      expected.title,
      ...expected.chapters.flatMap((chapter) => [
        chapter.title,
        ...chapter.sections.map((section) => section.title),
      ]),
      expected.footnote.text,
      expected.figure.alt,
      expected.figure.caption,
      expected.externalLink.text,
    ];
    for (const text of texts) {
      assert.ok(!/[\ud800-\udfff]/.test(text), `基本多言語面の外の文字がある：${text}`);
      assert.equal(text.normalize('NFKC'), text, `NFKC で変わる：${text}`);
    }
  });

  test('同語は、見出し・目次・脚注・図の説明に入らない（本全体の件数の試験と合わせて、段落の外に出ないことを保つ）', () => {
    const outside = [
      expected.title,
      ...expected.chapters.flatMap((chapter) => [
        chapter.title,
        ...chapter.sections.map((section) => section.title),
      ]),
      expected.footnote.text,
      expected.figure.alt,
      expected.figure.caption,
    ];
    for (const text of outside) {
      assert.ok(!text.includes(WORD), text);
    }
  });
});

describe('F-03：分量と書式', () => {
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

  test('どの章も、スタイルシート（css/book.css）を1つだけ読み込む。そのファイルは、本の中にある', () => {
    for (const [index] of expected.chapters.entries()) {
      const links = readElements(textFile(chapterPath(index)), 'link');
      assert.equal(links.length, 1, chapterPath(index));
      assert.deepEqual(at(links, 0).attributes, {
        rel: 'stylesheet',
        type: 'text/css',
        href: '../css/book.css',
      });
    }
    assert.ok(files.has('EPUB/css/book.css'));
  });

  test('スタイルシートは、色を指定しない（読む人のテーマに任せる。docs/05 §3.4）', () => {
    const css = textFile('EPUB/css/book.css');
    assert.ok(css.length > 0);
    assert.ok(!/color|background|#[0-9a-f]{3}|rgb|hsl/i.test(css), css);
  });
});

describe('F-03：f03Parts（EPUBの元になる仕様）', () => {
  test('仕様から組み立てたEPUBと、期待値は、buildF03 のものと同じ（壊した本は、この仕様から作る）', () => {
    const parts = f03Parts();
    assert.ok(buildEpub(parts.spec).equals(book.epub));
    assert.deepEqual(parts.expected, book.expected);
  });

  test('2回呼んでも、同じ仕様・同じ期待値', () => {
    const first = f03Parts();
    const second = f03Parts();
    assert.deepEqual(second.spec, first.spec);
    assert.deepEqual(second.expected, first.expected);
  });
});

describe('F-03：決まった結果になる', () => {
  test('2回作っても、EPUB のバイト列と期待値が同じ', () => {
    const again = buildF03();
    assert.ok(again.epub.equals(book.epub));
    assert.deepEqual(again.expected, book.expected);
  });

  test('期待値は、JSON にして読み戻しても、同じ（undefined・NaN・日付などを含まない）', () => {
    const roundTrip: unknown = JSON.parse(JSON.stringify(book.expected));
    assert.deepEqual(roundTrip, book.expected);
  });

  test('本の名前は F-03（ファイル名の元になる）', () => {
    assert.equal(book.id, 'F-03');
  });

  test('期待値の型：F03Expected として扱える', () => {
    const typed: F03Expected = book.expected;
    assert.equal(typed.id, 'F-03');
  });
});
