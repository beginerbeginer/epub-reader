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
  type WritingMode,
  XHTML_TYPE,
} from './book-parts.ts';
import { buildEpub, type EpubResource, type EpubSpec, fixtureIdentifier } from './epub.ts';
import { xhtmlDocument } from './xhtml.ts';

// F-05 縦横混在本（docs/05 §3.1、§3.9）の生成。M1-01 で作る。
//
// 横書きの扉 → 縦書きの本文 → 横書きの後書き。文書ごとに、組み方向が変わる。EPUB のバイト列と、
// 試験が正解として使う期待値（F05Expected。JSON にして書き出す）を、同じ元のデータから作る。
//
// あえてやらなかったこと：
// - `page-progression-direction` を指定しない。右開き（rtl）にすると、横書きの文書も左へ進み、文書が
//   変わっても、進む向きが変わらなくなる。AC-28 は、組み方向に応じて、進む向きが変わることを確かめる。
//   指定がなければ、向きは、組み方向（縦書きなら右から左、横書きなら左から右）で決まる。
// - 縦書きを `html` に指定しない。F-04 が `html` に指定するので、F-05 は `body` に指定する。2冊で、
//   本文ルート（`body`）の計算済み `writing-mode` が、どちらの書き方でも同じに求まることを確かめる。
// - 同語・ルビ・縦中横・脚注・図・表紙・節を入れない。組み方向とページ進行方向を確かめる本で、
//   確かめることを増やさない（F-03、F-04 の役目）。
// - 文書の数や段落の数を、引数にしない。F-05 は、中身の決まった1冊。変えたくなったら、設計書（§3.9）と
//   いっしょに、ここを直す。

const ID = 'F-05';
const TITLE = '縦横混在本 F-05';

interface StylesheetDefinition {
  readonly id: string;
  /** パッケージの中の場所（パッケージ文書からの相対）。 */
  readonly href: string;
  readonly data: string;
}

/** 色を指定しない（読む人のテーマに任せる）。 */
const HORIZONTAL_CSS: StylesheetDefinition = {
  id: 'css-horizontal',
  href: 'css/horizontal.css',
  data:
    ['body {', '  line-height: 1.8;', '}', 'h1 {', '  font-size: 1.4em;', '}'].join('\n') + '\n',
};

/** 縦書きは `body` に指定する（`html` ではない）。 */
const VERTICAL_CSS: StylesheetDefinition = {
  id: 'css-vertical',
  href: 'css/vertical.css',
  data:
    [
      'body {',
      '  writing-mode: vertical-rl;',
      '  line-height: 1.8;',
      '}',
      'h1 {',
      '  font-size: 1.4em;',
      '}',
    ].join('\n') + '\n',
};

interface DocumentDefinition extends ChapterDefinition {
  readonly writingMode: WritingMode;
  readonly stylesheet: StylesheetDefinition;
}

/**
 * 本文（縦書き）は、画面1つ（ページ送りの1ページ）に収まらない長さにするための数。扉と後書きは、短くてよい。
 */
const DOCUMENTS: readonly DocumentDefinition[] = [
  {
    title: '扉',
    paragraphCount: 3,
    sections: [],
    writingMode: 'horizontal-tb',
    stylesheet: HORIZONTAL_CSS,
  },
  {
    title: '本文',
    paragraphCount: 30,
    sections: [],
    writingMode: 'vertical-rl',
    stylesheet: VERTICAL_CSS,
  },
  {
    title: '後書き',
    paragraphCount: 12,
    sections: [],
    writingMode: 'horizontal-tb',
    stylesheet: HORIZONTAL_CSS,
  },
];

// ---------------------------------------------------------------------------------------------
// 期待値（JSON にして書き出す）
// ---------------------------------------------------------------------------------------------

export interface F05Expected {
  readonly id: typeof ID;
  readonly identifier: string;
  readonly title: string;
  readonly language: string;
  readonly creators: readonly string[];
  /** spine の `page-progression-direction`。指定しないので、`null`。 */
  readonly pageProgressionDirection: null;
  readonly chapters: readonly ExpectedChapterWithMode[];
  readonly toc: readonly ExpectedTocEntry[];
}

export interface F05Book {
  readonly id: typeof ID;
  readonly epub: Buffer;
  readonly expected: F05Expected;
}

// ---------------------------------------------------------------------------------------------
// 組み立て
// ---------------------------------------------------------------------------------------------

interface BuiltChapter {
  readonly xhtml: string;
  readonly expected: ExpectedChapterWithMode;
}

function buildChapter(index: number, definition: DocumentDefinition): BuiltChapter {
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
      stylesheets: [`../${definition.stylesheet.href}`],
      body,
    }),
    expected: {
      number,
      href: chapterHref(number),
      title: definition.title,
      headingId,
      writingMode: definition.writingMode,
      paragraphs,
      sections,
    },
  };
}

/** F-05 の、EPUBの元になる仕様（EpubSpec）と、期待値。 */
export interface F05Parts {
  readonly spec: EpubSpec;
  readonly expected: F05Expected;
}

/** F-05 の仕様と期待値を作る。何度呼んでも、同じ内容になる。 */
export function f05Parts(): F05Parts {
  const built = DOCUMENTS.map((definition, index) => buildChapter(index, definition));
  const chapters = built.map((chapter) => chapter.expected);
  const toc = buildToc(chapters);
  const stylesheets = [HORIZONTAL_CSS, VERTICAL_CSS];

  const resources: EpubResource[] = [
    navResource(toc),
    ...built.map(({ expected, xhtml }) => ({
      id: chapterResourceId(expected.number),
      href: expected.href,
      mediaType: XHTML_TYPE,
      data: xhtml,
    })),
    ...stylesheets.map(({ id, href, data }) => ({ id, href, mediaType: 'text/css', data })),
  ];

  const spec: EpubSpec = {
    identifier: fixtureIdentifier(ID),
    title: TITLE,
    language: LANGUAGE,
    creators: [CREATOR],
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
      pageProgressionDirection: null,
      chapters,
      toc,
    },
  };
}

/** F-05 のEPUBと、期待値を作る。何度呼んでも、同じバイト列・同じ期待値になる。 */
export function buildF05(): F05Book {
  const { spec, expected } = f05Parts();
  return { id: ID, epub: buildEpub(spec), expected };
}
