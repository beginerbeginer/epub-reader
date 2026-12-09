import {
  buildEpub,
  escapeXml,
  type EpubResource,
  type EpubSpec,
  fixtureIdentifier,
} from './epub.ts';
import { type Rgb, writePng } from './png.ts';
import { type Inline, inlineText, inlineXhtml, navDocument, xhtmlDocument } from './xhtml.ts';

// F-03 横書き合成本（docs/05 §3.1、§3.4）の生成。M0-07 で作る最小版。
//
// 3章、段落ID、同語の反復、節つき目次、脚注、外部リンク、画像を持つ。EPUB のバイト列と、
// 試験が正解として使う期待値（F03Expected。JSON にして書き出す）を、同じ元のデータから作る。
//
// あえてやらなかったこと：
// - 実在の作品の文章を使わない。著作物をリポジトリに入れない（CLAUDE.md の決まり）。本文は、この下の
//   決まった文を、決まった順に並べて作る。
// - 乱数で本文や数を決めない。生成は、同じ入力から同じバイト列にする（docs/05 §3.2）。
// - 期待値を、生成したXHTMLを読み直して作らない。書き出しの誤りまで、正解になってしまうため。期待値は、
//   XHTMLを作る元のデータから作る。XHTMLと食い違っていないことは、試験が、別に書いた読み手で突き合わせる。
// - 章や段落の数、同語を、引数にしない。F-03 は、中身の決まった1冊。変えたくなったら、設計書（§3.4）と
//   いっしょに、ここを直す。
// - ルビ、縦書き、表記ゆれ、フォントは入れない。それぞれ F-04、F-08、F-09 など、別の本の役目。

const ID = 'F-03';
const TITLE = '横書き合成本 F-03';
const CREATOR = '試験用の著者';
const LANGUAGE = 'ja';
const XHTML_TYPE = 'application/xhtml+xml';

/** 本全体で、何度も出てくる語。見出し・目次・脚注・図の説明には、入れない。 */
const WORD = '灯台';

const STYLESHEET = 'css/book.css';

interface SectionDefinition {
  readonly title: string;
  /** この番号の段落の直前に、節の見出しを置く。 */
  readonly beforeParagraph: number;
}

interface ChapterDefinition {
  readonly title: string;
  readonly paragraphCount: number;
  readonly sections: readonly SectionDefinition[];
}

/** 段落の数は、画面1つ（ページ送りの1ページ）に収まらない長さにするための数。 */
const CHAPTERS: readonly ChapterDefinition[] = [
  { title: '第1章 港の朝', paragraphCount: 24, sections: [] },
  {
    title: '第2章 海沿いの道',
    paragraphCount: 30,
    sections: [
      { title: '2.1 砂浜', beforeParagraph: 5 },
      { title: '2.2 岬へ', beforeParagraph: 15 },
      { title: '2.3 帰りの船', beforeParagraph: 23 },
    ],
  },
  { title: '第3章 夜の窓', paragraphCount: 24, sections: [] },
];

const FOOTNOTE = {
  chapter: 1,
  paragraph: 3,
  referenceId: 'fnref-1',
  noteId: 'fn-1',
  label: '[1]',
  text: 'これは脚注の本文である。港の掲示板に残る注意書きの補足。',
} as const;

const EXTERNAL_LINK = {
  chapter: 3,
  paragraph: 2,
  href: 'https://example.com/f-03/external',
  text: '外部のページ',
} as const;

const FIGURE = {
  chapter: 2,
  afterParagraph: 10,
  id: 'fig-1',
  href: 'images/figure-1.png',
  alt: '港の見取り図を表す、色の帯の画像',
  caption: '図1 港の見取り図',
  width: 120,
  height: 60,
} as const;

const COVER = { href: 'images/cover.png', width: 90, height: 120 } as const;

/**
 * 段落を埋める文。どれも、基本多言語面の文字だけで、NFKC で変わらない（全角英数・半角カナ・「…」などを使わない）。
 * 同語（灯台）は含めない。
 */
const FILLER_SENTENCES = [
  '朝の港には、潮の香りと魚を運ぶ車の音が満ちていた。',
  '石畳の坂道を、ゆっくりと荷車が上っていく。',
  '窓の外では、白い鳥が風に乗って円を描いている。',
  '市場の人たちは、昨日の天気の話を笑いながら交わしていた。',
  '古い時計は、いつも少しだけ遅れて時を告げる。',
  '帽子をかぶった老人が、ベンチで静かに新聞を広げている。',
  '遠くの山には、まだ雪が残っているようだった。',
  '小さな店の軒先に、色とりどりの傘が並んでいる。',
  '川沿いの道には、木の葉が音もなく積もっていた。',
  '子どもたちは、空き地で夕方まで走り回っていた。',
  '冷たい風が吹き抜けて、帆の布がかすかに鳴った。',
  '机の上には、読みかけの本と冷めたお茶が置かれていた。',
  '郵便配達の自転車が、角を曲がって見えなくなった。',
  '夜になると、通りの窓に一つずつ明かりがともった。',
  '彼女は手帳を開き、今日あったことを短く書き留めた。',
  '雨上がりの空に、うっすらと虹がかかっていた。',
] as const;

// ---------------------------------------------------------------------------------------------
// 期待値（JSON にして書き出す）
// ---------------------------------------------------------------------------------------------

export interface ExpectedParagraph {
  readonly id: string;
  /** 段落の本文テキスト（脚注の参照 `[1]` やリンクの文字を含み、タグと整形の空白を含まない）。 */
  readonly text: string;
}

export interface ExpectedSection {
  readonly id: string;
  readonly title: string;
  /** その節の見出しのすぐ後ろの段落。 */
  readonly firstParagraphId: string;
}

export interface ExpectedChapter {
  readonly number: number;
  /** パッケージ文書（EPUB/package.opf）からの相対の場所。 */
  readonly href: string;
  readonly title: string;
  readonly headingId: string;
  readonly paragraphs: readonly ExpectedParagraph[];
  readonly sections: readonly ExpectedSection[];
}

export interface ExpectedTocEntry {
  readonly title: string;
  readonly href: string;
  /** その項目へ移動したとき、画面内に入るはずの最初の段落。 */
  readonly paragraphId: string;
  readonly children: readonly ExpectedTocEntry[];
}

export interface ExpectedOccurrence {
  /** 本全体を読む順の通し番号（1から）。 */
  readonly ordinal: number;
  readonly paragraphId: string;
  /** 段落の本文テキストの中の位置（UTF-16 の符号単位。end は含まない）。 */
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export interface ExpectedImage {
  readonly href: string;
  readonly width: number;
  readonly height: number;
}

export interface F03Expected {
  readonly id: typeof ID;
  readonly identifier: string;
  readonly title: string;
  readonly language: string;
  readonly creators: readonly string[];
  readonly cover: ExpectedImage;
  readonly chapters: readonly ExpectedChapter[];
  readonly toc: readonly ExpectedTocEntry[];
  readonly repeatedWord: {
    readonly word: string;
    readonly occurrences: readonly ExpectedOccurrence[];
  };
  readonly footnote: {
    readonly paragraphId: string;
    readonly referenceId: string;
    readonly noteId: string;
    readonly label: string;
    readonly text: string;
  };
  readonly externalLink: {
    readonly paragraphId: string;
    readonly href: string;
    readonly text: string;
  };
  readonly figure: ExpectedImage & {
    readonly id: string;
    readonly alt: string;
    readonly caption: string;
    readonly afterParagraphId: string;
  };
}

export interface F03Book {
  readonly id: typeof ID;
  readonly epub: Buffer;
  readonly expected: F03Expected;
}

// ---------------------------------------------------------------------------------------------
// 本文
// ---------------------------------------------------------------------------------------------

const paragraphId = (chapter: number, paragraph: number): string =>
  `p-${String(chapter)}-${String(paragraph)}`;

/** 段落の冒頭の文。画面を見て、どの段落かがわかる。 */
const paragraphLabel = (chapter: number, paragraph: number): string =>
  `第${String(chapter)}章・第${String(paragraph)}段落。`;

function pick<T>(items: readonly T[], index: number): T {
  const item = items[index % items.length];
  if (item === undefined) {
    throw new RangeError('空の一覧からは、選べない');
  }
  return item;
}

/** 4つの文を、章と段落ごとに、ずらして選ぶ。4つは重ならない（16個の中で、5つずつ離れている）。 */
function fillerSentences(chapter: number, paragraph: number): string {
  const base = chapter * 5 + paragraph * 3;
  return [0, 1, 2, 3].map((step) => pick(FILLER_SENTENCES, base + step * 5)).join('');
}

/** 段落の中身。同語・脚注・外部リンクを持つ段落は、決まった文にする。ほかは、決まった文を並べる。 */
function paragraphInlines(chapter: number, paragraph: number): readonly Inline[] {
  const label = paragraphLabel(chapter, paragraph);
  if (chapter === FOOTNOTE.chapter && paragraph === FOOTNOTE.paragraph) {
    return [
      `${label}港の掲示板には、古い注意書きが残っていた。`,
      {
        href: `#${FOOTNOTE.noteId}`,
        id: FOOTNOTE.referenceId,
        epubType: 'noteref',
        text: FOOTNOTE.label,
      },
      '海の向こうには、広い空が続いている。',
    ];
  }
  if (chapter === EXTERNAL_LINK.chapter && paragraph === EXTERNAL_LINK.paragraph) {
    return [
      `${label}くわしい話は、`,
      { href: EXTERNAL_LINK.href, text: EXTERNAL_LINK.text },
      'にも書かれている。',
    ];
  }
  switch (paragraphId(chapter, paragraph)) {
    case 'p-1-2':
      // 同じ段落に2件（AC-16：同じ語の2番目だけに注釈する）
      return [`${label}港のはずれに古い灯台が立っていて、朝日を受けた灯台の白い壁がまぶしかった。`];
    case 'p-2-8':
      return [`${label}岬の先まで歩いた彼は、はじめて灯台の扉に手をかけた。`];
    case 'p-3-1':
      // 段落の先頭に同語。範囲の端（0）の扱いを確かめるため、冒頭の文を付けない
      return ['灯台の光が海を照らし、夜の旅人を静かに導いていた。'];
    case 'p-3-24':
      // 段落の末尾に同語。範囲の端（段落の長さ）の扱いを確かめるため、句点を付けない
      return [`${label}旅はそこで終わり、最後に見えたのは、丘の上の灯台`];
    default:
      return [`${label}${fillerSentences(chapter, paragraph)}`];
  }
}

function figureXhtml(): string[] {
  return [
    `<figure id="${FIGURE.id}">`,
    `<img src="../${FIGURE.href}" alt="${escapeXml(FIGURE.alt)}" width="${String(FIGURE.width)}" height="${String(FIGURE.height)}"/>`,
    `<figcaption>${escapeXml(FIGURE.caption)}</figcaption>`,
    '</figure>',
  ];
}

function footnoteXhtml(): string[] {
  return [
    `<aside epub:type="footnote" id="${FOOTNOTE.noteId}">`,
    `<p>${escapeXml(FOOTNOTE.text)}</p>`,
    '</aside>',
  ];
}

interface BuiltChapter {
  readonly xhtml: string;
  readonly expected: ExpectedChapter;
}

function buildChapter(index: number, definition: ChapterDefinition): BuiltChapter {
  const number = index + 1;
  const headingId = `ch-${String(number)}`;
  const body = [`<h1 id="${headingId}">${escapeXml(definition.title)}</h1>`];
  const paragraphs: ExpectedParagraph[] = [];
  const sections: ExpectedSection[] = [];

  for (let paragraph = 1; paragraph <= definition.paragraphCount; paragraph++) {
    const id = paragraphId(number, paragraph);
    const section = definition.sections.find(
      (candidate) => candidate.beforeParagraph === paragraph,
    );
    if (section !== undefined) {
      const sectionId = `sec-${String(number)}-${String(sections.length + 1)}`;
      body.push(`<h2 id="${sectionId}">${escapeXml(section.title)}</h2>`);
      sections.push({ id: sectionId, title: section.title, firstParagraphId: id });
    }
    const inlines = paragraphInlines(number, paragraph);
    body.push(`<p id="${id}">${inlineXhtml(inlines)}</p>`);
    paragraphs.push({ id, text: inlineText(inlines) });
    if (number === FIGURE.chapter && paragraph === FIGURE.afterParagraph) {
      body.push(...figureXhtml());
    }
  }
  if (number === FOOTNOTE.chapter) {
    body.push(...footnoteXhtml());
  }

  return {
    xhtml: xhtmlDocument({
      title: definition.title,
      language: LANGUAGE,
      stylesheets: [`../${STYLESHEET}`],
      body: body.join('\n'),
    }),
    expected: {
      number,
      href: `text/ch${String(number)}.xhtml`,
      title: definition.title,
      headingId,
      paragraphs,
      sections,
    },
  };
}

function buildToc(chapters: readonly ExpectedChapter[]): ExpectedTocEntry[] {
  return chapters.map((chapter) => ({
    title: chapter.title,
    href: chapter.href,
    paragraphId: paragraphId(chapter.number, 1),
    children: chapter.sections.map((section) => ({
      title: section.title,
      href: `${chapter.href}#${section.id}`,
      paragraphId: section.firstParagraphId,
      children: [],
    })),
  }));
}

/** 語の出現を、読む順に、重ならないように数える。位置は、段落の本文テキストの中の UTF-16 の位置。 */
function findOccurrences(
  word: string,
  paragraphs: readonly ExpectedParagraph[],
): ExpectedOccurrence[] {
  const occurrences: ExpectedOccurrence[] = [];
  for (const paragraph of paragraphs) {
    for (
      let start = paragraph.text.indexOf(word);
      start >= 0;
      start = paragraph.text.indexOf(word, start + word.length)
    ) {
      occurrences.push({
        ordinal: occurrences.length + 1,
        paragraphId: paragraph.id,
        start,
        end: start + word.length,
        text: word,
      });
    }
  }
  return occurrences;
}

// ---------------------------------------------------------------------------------------------
// 画像・スタイル
// ---------------------------------------------------------------------------------------------

/** 表紙：左から右へ赤が、上から下へ緑が増える。 */
function coverPixel(x: number, y: number): Rgb {
  return [
    Math.floor((x * 255) / (COVER.width - 1)),
    Math.floor((y * 255) / (COVER.height - 1)),
    128,
  ];
}

/** 図：20画素ごとの縦の帯（赤が段になる）と、20画素ごとの横の段（青が段になる）。 */
function figurePixel(x: number, y: number): Rgb {
  return [Math.floor(x / 20) * 50, 120, 250 - Math.floor(y / 20) * 80];
}

/** 色を指定しない（読む人のテーマに任せる）。 */
const BOOK_CSS =
  [
    'body {',
    '  line-height: 1.8;',
    '}',
    'h1 {',
    '  font-size: 1.4em;',
    '}',
    'h2 {',
    '  font-size: 1.2em;',
    '}',
    'figure {',
    '  margin: 1em 0;',
    '  text-align: center;',
    '}',
    'img {',
    '  max-width: 100%;',
    '  height: auto;',
    '}',
  ].join('\n') + '\n';

// ---------------------------------------------------------------------------------------------
// 組み立て
// ---------------------------------------------------------------------------------------------

/** F-03 の、EPUBの元になる仕様（EpubSpec）と、期待値。 */
export interface F03Parts {
  readonly spec: EpubSpec;
  readonly expected: F03Expected;
}

/**
 * F-03 の仕様と期待値を作る。何度呼んでも、同じ内容になる。
 *
 * EPUBのバイト列まで組み立てずに、仕様を返す。壊した本（controls.ts）は、この仕様から
 * 組み立てた項目の一覧に手を加えて作る。F-03 を、バイト列から解いて作り直すことはしない。
 */
export function f03Parts(): F03Parts {
  const built = CHAPTERS.map((definition, index) => buildChapter(index, definition));
  const chapters = built.map((chapter) => chapter.expected);
  const toc = buildToc(chapters);
  const chapterId = (chapter: ExpectedChapter): string => `ch${String(chapter.number)}`;

  const resources: EpubResource[] = [
    {
      id: 'nav',
      href: 'nav.xhtml',
      mediaType: XHTML_TYPE,
      properties: ['nav'],
      data: navDocument({ title: '目次', language: LANGUAGE, toc }),
    },
    ...built.map(({ expected, xhtml }) => ({
      id: chapterId(expected),
      href: expected.href,
      mediaType: XHTML_TYPE,
      data: xhtml,
    })),
    { id: 'css', href: STYLESHEET, mediaType: 'text/css', data: BOOK_CSS },
    {
      id: 'cover',
      href: COVER.href,
      mediaType: 'image/png',
      properties: ['cover-image'],
      data: writePng(COVER.width, COVER.height, coverPixel),
    },
    {
      id: 'figure-1',
      href: FIGURE.href,
      mediaType: 'image/png',
      data: writePng(FIGURE.width, FIGURE.height, figurePixel),
    },
  ];

  const spec: EpubSpec = {
    identifier: fixtureIdentifier(ID),
    title: TITLE,
    language: LANGUAGE,
    creators: [CREATOR],
    resources,
    spine: chapters.map(chapterId),
  };

  return {
    spec,
    expected: {
      id: ID,
      identifier: spec.identifier,
      title: TITLE,
      language: LANGUAGE,
      creators: [CREATOR],
      cover: { href: COVER.href, width: COVER.width, height: COVER.height },
      chapters,
      toc,
      repeatedWord: {
        word: WORD,
        occurrences: findOccurrences(
          WORD,
          chapters.flatMap((chapter) => chapter.paragraphs),
        ),
      },
      footnote: {
        paragraphId: paragraphId(FOOTNOTE.chapter, FOOTNOTE.paragraph),
        referenceId: FOOTNOTE.referenceId,
        noteId: FOOTNOTE.noteId,
        label: FOOTNOTE.label,
        text: FOOTNOTE.text,
      },
      externalLink: {
        paragraphId: paragraphId(EXTERNAL_LINK.chapter, EXTERNAL_LINK.paragraph),
        href: EXTERNAL_LINK.href,
        text: EXTERNAL_LINK.text,
      },
      figure: {
        id: FIGURE.id,
        href: FIGURE.href,
        alt: FIGURE.alt,
        caption: FIGURE.caption,
        width: FIGURE.width,
        height: FIGURE.height,
        afterParagraphId: paragraphId(FIGURE.chapter, FIGURE.afterParagraph),
      },
    },
  };
}

/** F-03 のEPUBと、期待値を作る。何度呼んでも、同じバイト列・同じ期待値になる。 */
export function buildF03(): F03Book {
  const { spec, expected } = f03Parts();
  return { id: ID, epub: buildEpub(spec), expected };
}
