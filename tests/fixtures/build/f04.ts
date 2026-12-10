import {
  buildChapterBody,
  buildToc,
  type ChapterDefinition,
  chapterHref,
  chapterResourceId,
  CREATOR,
  type ExpectedChapterWithMode,
  type ExpectedOccurrence,
  type ExpectedTocEntry,
  fillerSentences,
  findOccurrences,
  LANGUAGE,
  navResource,
  paragraphId,
  paragraphLabel,
  standardParagraph,
  WORD,
  XHTML_TYPE,
} from './book-parts.ts';
import { buildEpub, type EpubResource, type EpubSpec, fixtureIdentifier } from './epub.ts';
import { inlineText, type InlineRuby, type InlineSpan, xhtmlDocument } from './xhtml.ts';

// F-04 縦書き合成本（docs/05 §3.1、§3.8）の生成。M1-01 で作る。
//
// 縦書き（`html` に `writing-mode: vertical-rl`）、右開き（`page-progression-direction="rtl"`）、
// ルビ5か所、縦中横3か所と、組まない2桁の数字1か所（対照）、同語の反復、節つき目次を持つ。
// EPUB のバイト列と、試験が正解として使う期待値（F04Expected。JSON にして書き出す）を、同じ元のデータから作る。
//
// あえてやらなかったこと：
// - 位置（ルビ・縦中横・同語）を、生成したXHTMLを読み直して数えない。段落を作る元のデータ（paragraphParts）
//   を、先頭から数える。XHTMLと食い違っていないことは、試験が、別に書いた読み手で突き合わせる。
// - 位置を、`textContent` で数えない。ルビの読み（rt）と括弧（rp）の分だけ、ずれてしまう。位置は、読みを
//   除いた本文テキストで数える（検索の対象と同じ。docs/05 §3.2、基本設計§7、Q12）。
// - 古い接頭辞つきの書き方（`-epub-writing-mode`、`-epub-text-combine`）を使わない。標準の `writing-mode`
//   と `text-combine-upright` で、エンジンの素の挙動を確かめる。草枕（F-01）は古い書き方で、そのままでは
//   縦中横が効かない。その書き換えは、アダプタの仕事（M3-06）で、F-01 で確かめる。
// - ルビを、`<rb>`・`<rtc>` で書かない。EPUB 3 が使う HTML の `<ruby>`・`<rp>`・`<rt>` だけにする。
// - 読みに、ひらがな以外と同語（灯台）を入れない。読みに入った同語が、本文の件数に数えられていないこと
//   （数えるのは、親文字だけ）を、試験が確かめるため。
// - 章の定義（題・段落の数・節）を、F-03 と共有しない。F-03 を変えても、F-04 が変わらないようにする。
//   同じ値であることは、試験が、値で確かめる。
// - 表紙・図・脚注・外部リンクは入れない。それは F-03 の役目で、縦書きの試験が確かめることを増やさない。

const ID = 'F-04';
const TITLE = '縦書き合成本 F-04';
const STYLESHEET = 'css/book.css';
const WRITING_MODE = 'vertical-rl';
const PAGE_PROGRESSION_DIRECTION = 'rtl';

/** 縦中横で組む数字の class と、組まない数字（対照）の class。スタイルシートと、期待値の突き合わせで使う。 */
const TCY_CLASS = 'tcy';
const PLAIN_CLASS = 'plain';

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

// ---------------------------------------------------------------------------------------------
// 期待値（JSON にして書き出す）
// ---------------------------------------------------------------------------------------------

export interface ExpectedRuby {
  readonly id: string;
  readonly paragraphId: string;
  /** 親文字。 */
  readonly base: string;
  /** 読み（ひらがな）。本文テキストには入らない。 */
  readonly reading: string;
  /** 段落の本文テキスト（読みを除く）の中の、親文字の位置（UTF-16 の符号単位。end は含まない）。 */
  readonly start: number;
  readonly end: number;
}

/** 縦中横で組む数字、または、組まない数字（対照）。 */
export interface ExpectedDigits {
  readonly id: string;
  readonly paragraphId: string;
  readonly text: string;
  /** 段落の本文テキスト（読みを除く）の中の位置（UTF-16 の符号単位。end は含まない）。 */
  readonly start: number;
  readonly end: number;
}

export interface F04Expected {
  readonly id: typeof ID;
  readonly identifier: string;
  readonly title: string;
  readonly language: string;
  readonly creators: readonly string[];
  readonly writingMode: typeof WRITING_MODE;
  readonly pageProgressionDirection: typeof PAGE_PROGRESSION_DIRECTION;
  readonly chapters: readonly ExpectedChapterWithMode[];
  readonly toc: readonly ExpectedTocEntry[];
  readonly repeatedWord: {
    readonly word: string;
    readonly occurrences: readonly ExpectedOccurrence[];
  };
  readonly ruby: readonly ExpectedRuby[];
  readonly tcy: readonly ExpectedDigits[];
  readonly plainDigits: readonly ExpectedDigits[];
}

export interface F04Book {
  readonly id: typeof ID;
  readonly epub: Buffer;
  readonly expected: F04Expected;
}

// ---------------------------------------------------------------------------------------------
// 本文
// ---------------------------------------------------------------------------------------------

/** 期待値に載せるので、id を必ず持つルビ・span。 */
type MarkedRuby = InlineRuby & { readonly id: string };
type MarkedSpan = InlineSpan & { readonly id: string };
type Part = string | MarkedRuby | MarkedSpan;

const ruby = (id: string, base: string, reading: string): MarkedRuby => ({ id, base, reading });

const tcy = (id: string, text: string): MarkedSpan => ({ id, text, className: TCY_CLASS });

const plain = (id: string, text: string): MarkedSpan => ({ id, text, className: PLAIN_CLASS });

/**
 * 段落の中身。ルビ・縦中横・同語を持つ段落は、決まった文にする。ほかは、決まった文を並べる。
 * 決まった文のあとに、重ならない4つの文が続く段落（p-1-1、p-1-3、p-1-4、p-2-3、p-3-2）は、
 * ほかの段落と、長さをそろえるため。同語の段落は、F-03 と同じ文（同語の位置を、F-03 と同じにするため）。
 */
function paragraphParts(chapter: number, paragraph: number): readonly Part[] {
  const label = paragraphLabel(chapter, paragraph);
  const filler = fillerSentences(chapter, paragraph);
  switch (paragraphId(chapter, paragraph)) {
    case 'p-1-1':
      return [
        label,
        ruby('ruby-1', '港', 'みなと'),
        `の朝は、潮の香りと魚を運ぶ車の音で始まった。${filler}`,
      ];
    case 'p-1-2':
      // 同じ段落に2件（AC-16：同じ語の2番目だけに注釈する）。1件目は、ルビの親文字
      return [
        `${label}港のはずれに古い`,
        ruby('ruby-2', WORD, 'とうだい'),
        'が立っていて、朝日を受けた灯台の白い壁がまぶしかった。',
      ];
    case 'p-1-3':
      // 縦中横で組む2桁の数字（10、12）と、組まない2桁の数字（25。対照）
      return [
        `${label}船は午前`,
        tcy('tcy-1', '10'),
        '時に港を出て、',
        plain('plain-1', '25'),
        '日の夕方に戻る予定で、積み荷は',
        tcy('tcy-2', '12'),
        `箱だった。${filler}`,
      ];
    case 'p-1-4':
      // 親文字が3字で、読みが4字（親文字と読みの長さが違う）
      return [
        label,
        ruby('ruby-3', '朝焼け', 'あさやけ'),
        `の空の下で、漁師たちは網を繕っていた。${filler}`,
      ];
    case 'p-2-3':
      return [
        `${label}市場は毎月`,
        tcy('tcy-3', '20'),
        `日に開かれ、遠くの村からも人が集まった。${filler}`,
      ];
    case 'p-2-8':
      // 同語の前に、ルビ（岬）がある。読みの分だけ、textContent の位置とずれる
      return [
        label,
        ruby('ruby-4', '岬', 'みさき'),
        'の先まで歩いた彼は、はじめて灯台の扉に手をかけた。',
      ];
    case 'p-3-1':
      // 段落の先頭に同語。範囲の端（0）の扱いを確かめるため、冒頭の文を付けない
      return ['灯台の光が海を照らし、夜の旅人を静かに導いていた。'];
    case 'p-3-2':
      return [label, ruby('ruby-5', '窓', 'まど'), `の外では、風が静かに雲を運んでいた。${filler}`];
    case 'p-3-24':
      // 段落の末尾に同語。範囲の端（段落の長さ）の扱いを確かめるため、句点を付けない
      return [`${label}旅はそこで終わり、最後に見えたのは、丘の上の灯台`];
    default:
      return standardParagraph(chapter, paragraph);
  }
}

interface Marks {
  readonly ruby: ExpectedRuby[];
  readonly tcy: ExpectedDigits[];
  readonly plainDigits: ExpectedDigits[];
}

/** ルビ・縦中横・組まない数字の位置を、段落の中身の並びから数える（読みを除いた本文テキストの中の位置）。 */
function collectMarks(number: number, definition: ChapterDefinition): Marks {
  const marks: Marks = { ruby: [], tcy: [], plainDigits: [] };
  for (let paragraph = 1; paragraph <= definition.paragraphCount; paragraph++) {
    const owner = paragraphId(number, paragraph);
    let start = 0;
    for (const part of paragraphParts(number, paragraph)) {
      const end = start + inlineText([part]).length;
      if (typeof part !== 'string') {
        if ('base' in part) {
          marks.ruby.push({
            id: part.id,
            paragraphId: owner,
            base: part.base,
            reading: part.reading,
            start,
            end,
          });
        } else {
          const target = part.className === TCY_CLASS ? marks.tcy : marks.plainDigits;
          target.push({ id: part.id, paragraphId: owner, text: part.text, start, end });
        }
      }
      start = end;
    }
  }
  return marks;
}

interface BuiltChapter {
  readonly xhtml: string;
  readonly expected: ExpectedChapterWithMode;
  readonly marks: Marks;
}

function buildChapter(index: number, definition: ChapterDefinition): BuiltChapter {
  const number = index + 1;
  const { body, headingId, paragraphs, sections } = buildChapterBody({
    number,
    definition,
    inlines: paragraphParts,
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
      writingMode: WRITING_MODE,
      paragraphs,
      sections,
    },
    marks: collectMarks(number, definition),
  };
}

// ---------------------------------------------------------------------------------------------
// スタイル
// ---------------------------------------------------------------------------------------------

/**
 * 縦書きは `html` に指定する（`body` ではない）。F-05 は `body` に指定するので、2冊で、本文ルート
 * （`body`）の計算済み `writing-mode` が、どちらの書き方でも同じに求まることを確かめられる。色を指定しない。
 */
const BOOK_CSS =
  [
    'html {',
    `  writing-mode: ${WRITING_MODE};`,
    '}',
    'body {',
    '  line-height: 1.8;',
    '}',
    'h1 {',
    '  font-size: 1.4em;',
    '}',
    'h2 {',
    '  font-size: 1.2em;',
    '}',
    `.${TCY_CLASS} {`,
    '  text-combine-upright: all;',
    '}',
    `.${PLAIN_CLASS} {`,
    '  text-combine-upright: none;',
    '}',
  ].join('\n') + '\n';

// ---------------------------------------------------------------------------------------------
// 組み立て
// ---------------------------------------------------------------------------------------------

/** F-04 の、EPUBの元になる仕様（EpubSpec）と、期待値。 */
export interface F04Parts {
  readonly spec: EpubSpec;
  readonly expected: F04Expected;
}

/** F-04 の仕様と期待値を作る。何度呼んでも、同じ内容になる。 */
export function f04Parts(): F04Parts {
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
      writingMode: WRITING_MODE,
      pageProgressionDirection: PAGE_PROGRESSION_DIRECTION,
      chapters,
      toc,
      repeatedWord: {
        word: WORD,
        occurrences: findOccurrences(
          WORD,
          chapters.flatMap((chapter) => chapter.paragraphs),
        ),
      },
      ruby: built.flatMap((chapter) => chapter.marks.ruby),
      tcy: built.flatMap((chapter) => chapter.marks.tcy),
      plainDigits: built.flatMap((chapter) => chapter.marks.plainDigits),
    },
  };
}

/** F-04 のEPUBと、期待値を作る。何度呼んでも、同じバイト列・同じ期待値になる。 */
export function buildF04(): F04Book {
  const { spec, expected } = f04Parts();
  return { id: ID, epub: buildEpub(spec), expected };
}
