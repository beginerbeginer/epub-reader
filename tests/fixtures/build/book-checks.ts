import assert from 'node:assert/strict';
import { posix } from 'node:path';
import type { ExpectedChapter, ExpectedTocEntry } from './book-parts.ts';
import { readZip } from './readers.ts';
import {
  readAttributeValues,
  readElements,
  readIds,
  readToc,
  textOf,
  textWithoutReadings,
} from './xhtml-readers.ts';

// 試験の中でだけ使う、合成EPUB（F-04〜F-06）に共通の検査。
// 生成したEPUBを、別に書いた読み手（readers.ts、xhtml-readers.ts）で読み、期待値のJSONと突き合わせる。
//
// あえてやらなかったこと：
// - 本ごとの決まった値（ZIP の項目の並び、書誌、段落の本文、位置）を、ここに置かない。それは、本ごとの試験が、
//   手で確かめた値として、自分で書く。ここに置くのは、どの本にも言える「食い違わない」の検査だけ。
// - F-03 の試験（f03.test.ts）は、これを使うように書き換えない。M0-07 で作った、自前の同じ検査を持っている。
//   そろえるなら、別の作業（イシュー）でやる。

export function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  assert.ok(item !== undefined, `${String(index)} 番目がない`);
  return item;
}

/** 組み立てたEPUB（ZIP）の中身。 */
export interface OpenedEpub {
  /** ZIP の項目の名前（並びは、ZIP のまま）。 */
  readonly names: readonly string[];
  has(path: string): boolean;
  file(path: string): Buffer;
  text(path: string): string;
}

export function openEpub(epub: Uint8Array): OpenedEpub {
  const zip = readZip(Buffer.from(epub));
  const files = new Map(zip.entries.map((entry) => [entry.name, entry.data]));
  const file = (path: string): Buffer => {
    const data = files.get(path);
    assert.ok(data !== undefined, `${path} が ZIP にない`);
    return data;
  };
  return {
    names: zip.entries.map((entry) => entry.name),
    has: (path) => files.has(path),
    file,
    text: (path) => file(path).toString('utf8'),
  };
}

/** 章の文書の、ZIP の中の場所。 */
export const chapterPath = (chapter: ExpectedChapter): string => `EPUB/${chapter.href}`;

/** 本の中のXHTML（目次と、すべての章）。 */
export function xhtmlPaths(chapters: readonly ExpectedChapter[]): string[] {
  return ['EPUB/nav.xhtml', ...chapters.map(chapterPath)];
}

/** マニフェストの資源は、すべて ZIP にあり、ZIP の資源は、すべてマニフェストにある。nav の項目は、ちょうど1つ。 */
export function assertManifestMatchesZip(epub: OpenedEpub): void {
  const opf = epub.text('EPUB/package.opf');
  const items = readElements(opf, 'item');
  const hrefs = items.map((item) => `EPUB/${item.attributes.href ?? ''}`);
  for (const href of hrefs) {
    assert.ok(epub.has(href), `マニフェストの ${href} が ZIP にない`);
  }
  const listed = new Set([...hrefs, 'mimetype', 'META-INF/container.xml', 'EPUB/package.opf']);
  for (const name of epub.names) {
    assert.ok(listed.has(name), `ZIP の ${name} が、マニフェストにない`);
  }
  const withNav = items.filter((item) =>
    (item.attributes.properties ?? '').split(' ').includes('nav'),
  );
  assert.equal(withNav.length, 1, 'nav の項目が、ちょうど1つでない');
}

export interface ReadingOptions {
  /** true なら、本文テキストから、ルビの読み（rt・rp）を除いて比べる。 */
  readonly withoutReadings: boolean;
}

export interface ChapterCheckOptions extends ReadingOptions {
  /** どの章の XHTML も、`lang`・`xml:lang` に書いているはずの言語（本の言語）。 */
  readonly language: string;
}

/**
 * 章ごとに、XHTML の言語（lang・xml:lang）と題（title）、段落の id と本文テキスト、見出し（h1）と節の見出し（h2）が、
 * 期待値と一致する。
 * 本文の段落は、すべて id を持ち（id のない段落がない）、id は p-<章>-<段落> で、1から連番。
 */
export function assertChaptersMatchXhtml(
  epub: OpenedEpub,
  chapters: readonly ExpectedChapter[],
  options: ChapterCheckOptions,
): void {
  for (const chapter of chapters) {
    const xml = epub.text(chapterPath(chapter));

    const root = readElements(xml, 'html');
    assert.equal(root.length, 1, `${chapter.href} の html が1つでない`);
    assert.equal(at(root, 0).attributes.lang, options.language, `${chapter.href} の lang`);
    assert.equal(
      at(root, 0).attributes['xml:lang'],
      options.language,
      `${chapter.href} の xml:lang`,
    );
    const titles = readElements(xml, 'title');
    assert.equal(titles.length, 1, `${chapter.href} の title が1つでない`);
    assert.equal(at(titles, 0).text, chapter.title, `${chapter.href} の title`);

    const paragraphs = readElements(xml, 'p');
    assert.ok(
      paragraphs.every((paragraph) => paragraph.attributes.id !== undefined),
      `${chapter.href} に、id のない段落がある`,
    );
    assert.deepEqual(
      paragraphs.map((paragraph) => ({
        id: paragraph.attributes.id,
        text: options.withoutReadings ? textWithoutReadings(paragraph.inner) : paragraph.text,
      })),
      chapter.paragraphs,
      `${chapter.href} の段落が違う`,
    );
    assert.deepEqual(
      chapter.paragraphs.map((paragraph) => paragraph.id),
      chapter.paragraphs.map((_, index) => `p-${String(chapter.number)}-${String(index + 1)}`),
    );

    const h1 = readElements(xml, 'h1');
    assert.equal(h1.length, 1, `${chapter.href} の h1 が1つでない`);
    assert.equal(at(h1, 0).attributes.id, chapter.headingId);
    assert.equal(at(h1, 0).text, chapter.title);
    assert.equal(chapter.headingId, `ch-${String(chapter.number)}`);
    assert.ok(at(h1, 0).index < at(paragraphs, 0).index, '見出しが、最初の段落より後ろにある');

    const h2 = readElements(xml, 'h2');
    assert.deepEqual(
      h2.map((heading) => ({ id: heading.attributes.id, title: heading.text })),
      chapter.sections.map((section) => ({ id: section.id, title: section.title })),
    );
    for (const [number, section] of chapter.sections.entries()) {
      const heading = at(h2, number);
      const next = paragraphs.find((paragraph) => paragraph.index > heading.index);
      assert.equal(next?.attributes.id, section.firstParagraphId);
      assert.equal(section.id, `sec-${String(chapter.number)}-${String(number + 1)}`);
    }
  }
}

/** 目次（nav）が、期待値の toc と、題・href・入れ子まで一致し、各項目は、存在する先を指す。 */
export function assertTocMatches(
  epub: OpenedEpub,
  expected: {
    readonly chapters: readonly ExpectedChapter[];
    readonly toc: readonly ExpectedTocEntry[];
  },
): void {
  const dropParagraphId = (entries: readonly ExpectedTocEntry[]): unknown[] =>
    entries.map((entry) => ({
      title: entry.title,
      href: entry.href,
      children: dropParagraphId(entry.children),
    }));
  assert.deepEqual(readToc(epub.text('EPUB/nav.xhtml')), dropParagraphId(expected.toc));

  const check = (entries: readonly ExpectedTocEntry[]): void => {
    for (const entry of entries) {
      const [target = '', fragment] = entry.href.split('#');
      const chapter = expected.chapters.find((candidate) => candidate.href === target);
      assert.ok(chapter, `${entry.href} が、章の文書を指していない`);
      if (fragment === undefined) {
        assert.equal(entry.paragraphId, at(chapter.paragraphs, 0).id);
      } else {
        assert.ok(readIds(epub.text(`EPUB/${target}`)).includes(fragment));
        const section = chapter.sections.find((candidate) => candidate.id === fragment);
        assert.ok(section, `${entry.href} が、節の見出しを指していない`);
        assert.equal(entry.paragraphId, section.firstParagraphId);
      }
      check(entry.children);
    }
  };
  check(expected.toc);
}

/** リンクと資源の参照（href・src）は、すべて存在する先を指す。同じ文書の #id は、その id がある。id は、文書の中で重ならない。 */
export function assertReferencesResolve(epub: OpenedEpub, paths: readonly string[]): void {
  for (const path of paths) {
    const xml = epub.text(path);
    for (const value of [...readAttributeValues(xml, 'href'), ...readAttributeValues(xml, 'src')]) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(value)) continue;
      const [reference = '', fragment] = value.split('#');
      const target =
        reference === '' ? path : posix.normalize(posix.join(posix.dirname(path), reference));
      assert.ok(epub.has(target), `${path} の ${value} が、ZIP にない ${target} を指している`);
      if (fragment !== undefined) {
        assert.ok(
          readIds(epub.text(target)).includes(fragment),
          `${path} の ${value} が、存在しない id を指している`,
        );
      }
    }
    const ids = readIds(xml);
    assert.equal(new Set(ids).size, ids.length, `${path} に、重なる id がある`);
  }
}

/**
 * 本全体（すべてのXHTML）の、本文テキストに、語が何度出てくるか（重ならない出現）。
 * `withoutReadings` が true なら、ルビの読み（rt・rp）を除いた本文テキストで数える。
 */
export function countWord(
  epub: OpenedEpub,
  paths: readonly string[],
  word: string,
  options: ReadingOptions,
): number {
  let count = 0;
  for (const path of paths) {
    const markup = epub.text(path);
    const text = options.withoutReadings ? textWithoutReadings(markup) : textOf(markup);
    for (let from = text.indexOf(word); from >= 0; from = text.indexOf(word, from + word.length)) {
      count += 1;
    }
  }
  return count;
}

/** 段落は、空白（改行を含む）も制御文字も含まない。描画で空白が畳まれても、本文の位置が変わらないようにする。 */
export function assertNoWhitespace(texts: Readonly<Record<string, string>>): void {
  for (const [name, text] of Object.entries(texts)) {
    assert.ok(!/\s/u.test(text), `${name} に空白がある`);
    assert.ok(!/\p{Cc}/u.test(text), `${name} に制御文字がある`);
  }
}

/** すべての文字は、基本多言語面（サロゲートペアなし）で、NFKC で変わらない。 */
export function assertStableCharacters(texts: readonly string[]): void {
  for (const text of texts) {
    assert.ok(!/[\ud800-\udfff]/.test(text), `基本多言語面の外の文字がある：${text}`);
    assert.equal(text.normalize('NFKC'), text, `NFKC で変わる：${text}`);
  }
}
