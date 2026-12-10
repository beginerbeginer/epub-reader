import {
  buildChapterBody,
  buildToc,
  type ChapterDefinition,
  chapterHref,
  chapterResourceId,
  CREATOR,
  type ExpectedChapterWithMode,
  type ExpectedTocEntry,
  LANGUAGE,
  navResource,
  standardParagraph,
  XHTML_TYPE,
} from './book-parts.ts';
import { buildEpub, type EpubResource, type EpubSpec, fixtureIdentifier } from './epub.ts';
import { xhtmlDocument } from './xhtml.ts';

// F-06 右開き横書き本（docs/05 §3.1、§3.9）の生成。M1-01 で作る。
//
// `page-progression-direction="rtl"` で、組み方向は横書き。EPUB のバイト列と、試験が正解として使う
// 期待値（F06Expected。JSON にして書き出す）を、同じ元のデータから作る。
//
// あえてやらなかったこと：
// - 横書きなのに右から左へ進む、という組み合わせだけを確かめる本にする。縦書き・ルビ・縦中横・同語・
//   脚注・図・表紙・節は入れない（F-03〜F-05 の役目）。
// - 章の定義（題・段落の数）を、F-03・F-04 と共有しない。ほかの本を変えても、F-06 が変わらないようにする。
// - 右開きだからといって、本文を右から左へ書かない（`direction: rtl` や、`writing-mode` を指定しない）。
//   組み方向は横書きのまま。変わるのは、ページ（spine）の進む向きだけ。

const ID = 'F-06';
const TITLE = '右開き横書き本 F-06';
const STYLESHEET = 'css/book.css';
const PAGE_PROGRESSION_DIRECTION = 'rtl';

/** 段落の数は、画面1つ（ページ送りの1ページ）に収まらない長さにするための数。 */
const CHAPTERS: readonly ChapterDefinition[] = [
  { title: '第1章 港の朝', paragraphCount: 24, sections: [] },
  { title: '第2章 海沿いの道', paragraphCount: 24, sections: [] },
];

/** 色を指定しない（読む人のテーマに任せる）。 */
const BOOK_CSS =
  ['body {', '  line-height: 1.8;', '}', 'h1 {', '  font-size: 1.4em;', '}'].join('\n') + '\n';

// ---------------------------------------------------------------------------------------------
// 期待値（JSON にして書き出す）
// ---------------------------------------------------------------------------------------------

export interface F06Expected {
  readonly id: typeof ID;
  readonly identifier: string;
  readonly title: string;
  readonly language: string;
  readonly creators: readonly string[];
  readonly pageProgressionDirection: typeof PAGE_PROGRESSION_DIRECTION;
  readonly chapters: readonly ExpectedChapterWithMode[];
  readonly toc: readonly ExpectedTocEntry[];
}

export interface F06Book {
  readonly id: typeof ID;
  readonly epub: Buffer;
  readonly expected: F06Expected;
}

// ---------------------------------------------------------------------------------------------
// 組み立て
// ---------------------------------------------------------------------------------------------

interface BuiltChapter {
  readonly xhtml: string;
  readonly expected: ExpectedChapterWithMode;
}

function buildChapter(index: number, definition: ChapterDefinition): BuiltChapter {
  const number = index + 1;
  const { body, headingId, paragraphs, sections } = buildChapterBody({
    number,
    definition,
    inlines: standardParagraph,
  });
  return {
    xhtml: xhtmlDocument({
      title: definition.title,
      language: LANGUAGE,
      stylesheets: [`../${STYLESHEET}`],
      body,
    }),
    expected: {
      number,
      href: chapterHref(number),
      title: definition.title,
      headingId,
      writingMode: 'horizontal-tb',
      paragraphs,
      sections,
    },
  };
}

/** F-06 の、EPUBの元になる仕様（EpubSpec）と、期待値。 */
export interface F06Parts {
  readonly spec: EpubSpec;
  readonly expected: F06Expected;
}

/** F-06 の仕様と期待値を作る。何度呼んでも、同じ内容になる。 */
export function f06Parts(): F06Parts {
  const built = CHAPTERS.map((definition, index) => buildChapter(index, definition));
  const chapters = built.map((chapter) => chapter.expected);
  const toc = buildToc(chapters);

  const resources: EpubResource[] = [
    navResource(toc),
    ...built.map(({ expected, xhtml }) => ({
      id: chapterResourceId(expected.number),
      href: expected.href,
      mediaType: XHTML_TYPE,
      data: xhtml,
    })),
    { id: 'css', href: STYLESHEET, mediaType: 'text/css', data: BOOK_CSS },
  ];

  const spec: EpubSpec = {
    identifier: fixtureIdentifier(ID),
    title: TITLE,
    language: LANGUAGE,
    creators: [CREATOR],
    pageProgressionDirection: PAGE_PROGRESSION_DIRECTION,
    resources,
    spine: chapters.map((chapter) => chapterResourceId(chapter.number)),
  };

  return {
    spec,
    expected: {
      id: ID,
      identifier: spec.identifier,
      title: TITLE,
      language: LANGUAGE,
      creators: [CREATOR],
      pageProgressionDirection: PAGE_PROGRESSION_DIRECTION,
      chapters,
      toc,
    },
  };
}

/** F-06 のEPUBと、期待値を作る。何度呼んでも、同じバイト列・同じ期待値になる。 */
export function buildF06(): F06Book {
  const { spec, expected } = f06Parts();
  return { id: ID, epub: buildEpub(spec), expected };
}
