import { epubEntries, fixtureIdentifier, type EpubResource, type EpubSpec } from './epub.ts';
import {
  buildFont,
  encryptionXml,
  type FontGlyph,
  type FontSpec,
  IDPF_OBFUSCATION_ALGORITHM,
  obfuscateIdpf,
} from './font.ts';
import { navDocument, xhtmlDocument } from './xhtml.ts';
import { writeZip } from './zip.ts';

// F-09 フォント難読化本（docs/05 §3.1、§3.5）の生成。M1-05（SP-05 ⑤）で作る。
//
// 本の中のフォントは1つだけ。IDPF の方式（http://www.idpf.org/2008/embedding）で難読化してあり、
// META-INF/encryption.xml が、それだけを指す。リーダーが難読化を戻さなければ、ブラウザはフォントを
// 読めず、代わりの書体で描く。戻したときだけ、フォントの幅で描かれる。この違いを、描画された文字列の
// 幅で判定する（期待値の widthInEm。実Electron の試験 M1-05c）。
//
// あえてやらなかったこと：
// - 実在のフォントを使わない。字形が箱だけの、自前のフォント（font.ts）を使う。送り幅を自由に決められ、
//   ふつうの書体と取り違えようがない。ライセンスつきのファイルも、リポジトリに入らない。
// - 本文に、日本語の文字を使わない。日本語の字は、多くの書体で 1em の幅になる。フォントを、1文字が
//   1em を超える幅にしても、代わりの書体と、幅の差が出にくい文字がある。Latin の字なら、代わりの書体は
//   どれも 1em より狭い。
// - フォントを、1040バイトより小さくしない。IDPF の難読化は、先頭の1040バイトだけを変える。小さいと、
//   「先頭だけ」の境界を、本の中で確かめられない。字を A〜Z まで持たせて、大きくした。
// - 章を増やさない。F-09 の役目は、難読化フォントが使われることだけ。目次・脚注・画像は F-03 の役目。
// - 期待値を、生成した XHTML やフォントを読み直して作らない。元のデータから作る。食い違っていないことは、
//   試験が、別に書いた読み手（font-readers.ts、xhtml-readers.ts）で突き合わせる。

const ID = 'F-09';
const TITLE = 'フォント難読化本 F-09';
const CREATOR = '試験用の著者';
const LANGUAGE = 'ja';
const XHTML_TYPE = 'application/xhtml+xml';

const FONT_FAMILY = 'F09Embedded';
const FONT_HREF = 'fonts/f09.ttf';
const FALLBACK_FAMILY = 'sans-serif';
const UNITS_PER_EM = 1000;

/** フォントの字形：A は 2em、B は 1em、C〜Z は 1.5em、空白は 0.5em。 */
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const GLYPHS: readonly FontGlyph[] = [
  ...Array.from(LETTERS, (char) => ({
    char,
    advance: char === 'A' ? 2000 : char === 'B' ? 1000 : 1500,
  })),
  { char: ' ', advance: 500 },
];

/** 本の中のフォントの設計。試験は、これと、戻したフォントを突き合わせる。 */
export const F09_FONT: FontSpec = {
  familyName: FONT_FAMILY,
  unitsPerEm: UNITS_PER_EM,
  notdefAdvance: 1000,
  glyphs: GLYPHS,
};

const CHAPTER = {
  href: 'text/ch1.xhtml',
  title: '第1章 難読化フォント',
  headingId: 'ch-1',
} as const;

interface ParagraphDefinition {
  readonly text: string;
  /** 本文の class。embedded は難読化フォント、control は対照の書体。 */
  readonly kind: 'embedded' | 'control';
}

/** 段落。p-1-1 と p-1-3 は同じ文字で、書体だけが違う。 */
const PARAGRAPHS: readonly ParagraphDefinition[] = [
  { text: 'ABABABAB', kind: 'embedded' },
  { text: 'BBBBBBBB', kind: 'embedded' },
  { text: 'ABABABAB', kind: 'control' },
];

const STYLESHEET = 'css/book.css';

const CSS = [
  '@font-face {',
  `  font-family: "${FONT_FAMILY}";`,
  `  src: url("../${FONT_HREF}") format("truetype");`,
  '}',
  `.embedded { font-family: "${FONT_FAMILY}", ${FALLBACK_FAMILY}; }`,
  `.control { font-family: ${FALLBACK_FAMILY}; }`,
  '',
].join('\n');

// ---------------------------------------------------------------------------------------------
// 期待値（JSON にして書き出す）
// ---------------------------------------------------------------------------------------------

export interface F09ExpectedParagraph {
  readonly id: string;
  readonly text: string;
  /** CSS で指定する書体。 */
  readonly fontFamily: string;
  /** 難読化フォントで描かれたときの、本文テキストの幅（em）。対照の段落は null。 */
  readonly widthInEm: number | null;
}

export interface F09ExpectedChapter {
  readonly number: number;
  /** パッケージ文書（EPUB/package.opf）からの相対の場所。 */
  readonly href: string;
  readonly title: string;
  readonly headingId: string;
  readonly paragraphs: readonly F09ExpectedParagraph[];
}

export interface F09Expected {
  readonly id: 'F-09';
  readonly identifier: string;
  readonly title: string;
  readonly language: string;
  readonly creators: readonly string[];
  readonly font: {
    readonly family: string;
    /** パッケージ文書からの相対の場所。 */
    readonly href: string;
    readonly unitsPerEm: number;
    readonly glyphs: readonly FontGlyph[];
    readonly obfuscation: {
      readonly algorithm: string;
      /** コンテナの根（ZIP の先頭）からの場所。encryption.xml の URI と同じ。 */
      readonly path: string;
    };
  };
  readonly chapters: readonly F09ExpectedChapter[];
  readonly toc: readonly {
    readonly title: string;
    readonly href: string;
    readonly paragraphId: string;
  }[];
}

export interface F09Book {
  readonly id: string;
  readonly epub: Buffer;
  readonly expected: F09Expected;
}

function widthInEm(text: string): number {
  const advances = new Map(GLYPHS.map((glyph) => [glyph.char, glyph.advance]));
  const total = Array.from(text).reduce((sum, character) => {
    const advance = advances.get(character);
    if (advance === undefined) {
      throw new RangeError(`フォントにない文字：${JSON.stringify(character)}`);
    }
    return sum + advance;
  }, 0);
  return total / UNITS_PER_EM;
}

/** F-09（フォント難読化本）を作る。同じ入力から、同じバイト列になる。 */
export function buildF09(): F09Book {
  const identifier = fixtureIdentifier(ID);
  const fontPath = `EPUB/${FONT_HREF}`;

  const paragraphs = PARAGRAPHS.map((paragraph, index) => ({
    ...paragraph,
    id: `p-1-${String(index + 1)}`,
  }));
  const chapterXhtml = xhtmlDocument({
    title: CHAPTER.title,
    language: LANGUAGE,
    stylesheets: [`../${STYLESHEET}`],
    body: [
      `<h1 id="${CHAPTER.headingId}">${CHAPTER.title}</h1>`,
      ...paragraphs.map(
        (paragraph) => `<p id="${paragraph.id}" class="${paragraph.kind}">${paragraph.text}</p>`,
      ),
    ].join('\n'),
  });

  const resources: EpubResource[] = [
    {
      id: 'nav',
      href: 'nav.xhtml',
      mediaType: XHTML_TYPE,
      data: navDocument({
        title: '目次',
        language: LANGUAGE,
        toc: [{ title: CHAPTER.title, href: CHAPTER.href }],
      }),
      properties: ['nav'],
    },
    { id: 'ch1', href: CHAPTER.href, mediaType: XHTML_TYPE, data: chapterXhtml },
    { id: 'css', href: STYLESHEET, mediaType: 'text/css', data: CSS },
    {
      id: 'font',
      href: FONT_HREF,
      mediaType: 'font/ttf',
      data: obfuscateIdpf(buildFont(F09_FONT), identifier),
    },
  ];
  const spec: EpubSpec = {
    identifier,
    title: TITLE,
    language: LANGUAGE,
    creators: [CREATOR],
    resources,
    spine: ['ch1'],
  };
  const epub = writeZip([
    ...epubEntries(spec),
    { name: 'META-INF/encryption.xml', data: encryptionXml([fontPath]) },
  ]);

  const expected: F09Expected = {
    id: ID,
    identifier,
    title: TITLE,
    language: LANGUAGE,
    creators: [CREATOR],
    font: {
      family: FONT_FAMILY,
      href: FONT_HREF,
      unitsPerEm: UNITS_PER_EM,
      glyphs: GLYPHS,
      obfuscation: { algorithm: IDPF_OBFUSCATION_ALGORITHM, path: fontPath },
    },
    chapters: [
      {
        number: 1,
        href: CHAPTER.href,
        title: CHAPTER.title,
        headingId: CHAPTER.headingId,
        paragraphs: paragraphs.map((paragraph) => ({
          id: paragraph.id,
          text: paragraph.text,
          fontFamily: paragraph.kind === 'embedded' ? FONT_FAMILY : FALLBACK_FAMILY,
          widthInEm: paragraph.kind === 'embedded' ? widthInEm(paragraph.text) : null,
        })),
      },
    ],
    toc: [{ title: CHAPTER.title, href: CHAPTER.href, paragraphId: 'p-1-1' }],
  };
  return { id: ID, epub, expected };
}
