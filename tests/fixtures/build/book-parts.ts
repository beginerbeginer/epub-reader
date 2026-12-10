import { escapeXml, type EpubResource } from './epub.ts';
import { type Inline, inlineText, inlineXhtml, navDocument } from './xhtml.ts';

// 合成EPUBの本（F-03〜F-06）の間で共通の部品（docs/05 §3.2）。
// 段落の id と冒頭の文、段落を埋める文、章の文書の本文、目次、語の出現、期待値の型。
// F-03 の生成（f03.ts）に、M0-07 で作ったものを、F-04〜F-06 が同じものを要るので、ここへ移した。
//
// あえてやらなかったこと：
// - 章の数、段落の数、同語などを引数にした、「本をまるごと作る」汎用の関数にしない。本の中身（何章か、
//   どの段落にルビを置くか）は、本ごとの決まりで、本のファイル（f03.ts、f04.ts…）が持つ。ここに置くのは、
//   どの本でも同じ作り方になる部品だけ。本の中身を、設定の表にして渡す形にすると、設計書（§3.4、§3.8）の
//   表と、コードの表の、二重管理になる。
// - F-09・F-10 は、この部品を使わない。本文の作りが違う（字形の幅、悪意のある仕掛け）。使わせるために
//   部品を広げると、どちらの本も、読みにくくなる。
// - 期待値の型を、f03.ts から再び公開（re-export）しない。使う側が、ここから import する。同じ型に、入口が
//   2つあると、どちらを直すか迷う。

/** すべての合成本の言語・著者・本文の種類。 */
export const LANGUAGE = 'ja';
export const CREATOR = '試験用の著者';
export const XHTML_TYPE = 'application/xhtml+xml';

/** F-03・F-04 で、本全体に何度も出てくる語。見出し・目次・脚注・図の説明・ルビの読みには、入れない。 */
export const WORD = '灯台';

export interface SectionDefinition {
  readonly title: string;
  /** この番号の段落の直前に、節の見出しを置く。 */
  readonly beforeParagraph: number;
}

export interface ChapterDefinition {
  readonly title: string;
  readonly paragraphCount: number;
  readonly sections: readonly SectionDefinition[];
}

/**
 * 段落を埋める文。どれも、基本多言語面の文字だけで、NFKC で変わらない（全角英数・半角カナ・「…」などを使わない）。
 * 同語（灯台）は含めない。
 */
export const FILLER_SENTENCES = [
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
// 期待値（JSON にして書き出す）の部品
// ---------------------------------------------------------------------------------------------

export interface ExpectedParagraph {
  readonly id: string;
  /** 段落の本文テキスト（脚注の参照 `[1]` やリンクの文字を含み、タグと整形の空白を含まない。ルビは、親文字だけ）。 */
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

/** 本文ルート（`body`）の計算済み `writing-mode` の期待値。 */
export type WritingMode = 'horizontal-tb' | 'vertical-rl';

/** 組み方向を持つ本（F-04〜F-06）の章。 */
export interface ExpectedChapterWithMode extends ExpectedChapter {
  readonly writingMode: WritingMode;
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

// ---------------------------------------------------------------------------------------------
// 段落・章
// ---------------------------------------------------------------------------------------------

export const paragraphId = (chapter: number, paragraph: number): string =>
  `p-${String(chapter)}-${String(paragraph)}`;

/** 段落の冒頭の文。画面を見て、どの段落かがわかる。 */
export const paragraphLabel = (chapter: number, paragraph: number): string =>
  `第${String(chapter)}章・第${String(paragraph)}段落。`;

/** 章の文書の、パッケージ文書（EPUB/package.opf）からの相対の場所。 */
export const chapterHref = (number: number): string => `text/ch${String(number)}.xhtml`;

/** 章の文書の、マニフェストの id。 */
export const chapterResourceId = (number: number): string => `ch${String(number)}`;

export function pick<T>(items: readonly T[], index: number): T {
  const item = items[index % items.length];
  if (item === undefined) {
    throw new RangeError('空の一覧からは、選べない');
  }
  return item;
}

/** 4つの文を、章と段落ごとに、ずらして選ぶ。4つは重ならない（16個の中で、5つずつ離れている）。 */
export function fillerSentences(chapter: number, paragraph: number): string {
  const base = chapter * 5 + paragraph * 3;
  return [0, 1, 2, 3].map((step) => pick(FILLER_SENTENCES, base + step * 5)).join('');
}

/** ふつうの段落の中身：冒頭の文のあとに、4つの文を並べる（1つの文字列）。 */
export function standardParagraph(chapter: number, paragraph: number): readonly [string] {
  return [`${paragraphLabel(chapter, paragraph)}${fillerSentences(chapter, paragraph)}`];
}

export interface ChapterBodyOptions {
  /** 章の番号（1から）。見出し・節・段落の id に入る。 */
  readonly number: number;
  readonly definition: ChapterDefinition;
  /** 段落の中身。章の番号と段落の番号（どちらも1から）を受け取る。 */
  readonly inlines: (chapter: number, paragraph: number) => readonly Inline[];
  /** 段落のすぐ後ろに足す要素（図など）。XML として正しい文字列を渡す。段落の番号は、足しても数え直さない。 */
  readonly after?: (paragraph: number) => readonly string[];
  /** 最後の段落のあとに足す要素（脚注など）。 */
  readonly tail?: readonly string[];
}

export interface ChapterBody {
  /** `<body>` の中身（見出し、節の見出し、段落、足した要素。要素ごとに改行）。 */
  readonly body: string;
  readonly headingId: string;
  readonly paragraphs: readonly ExpectedParagraph[];
  readonly sections: readonly ExpectedSection[];
}

/** 章の文書の本文と、その期待値（段落・節）を、同じ元のデータから作る。 */
export function buildChapterBody(options: ChapterBodyOptions): ChapterBody {
  const { number, definition, inlines, after, tail } = options;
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
    const content = inlines(number, paragraph);
    body.push(`<p id="${id}">${inlineXhtml(content)}</p>`);
    paragraphs.push({ id, text: inlineText(content) });
    body.push(...(after?.(paragraph) ?? []));
  }
  body.push(...(tail ?? []));

  return { body: body.join('\n'), headingId, paragraphs, sections };
}

// ---------------------------------------------------------------------------------------------
// 目次・語の出現
// ---------------------------------------------------------------------------------------------

export function buildToc(chapters: readonly ExpectedChapter[]): ExpectedTocEntry[] {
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

/** 目次の文書（nav.xhtml）の資源。 */
export function navResource(toc: readonly ExpectedTocEntry[]): EpubResource {
  return {
    id: 'nav',
    href: 'nav.xhtml',
    mediaType: XHTML_TYPE,
    properties: ['nav'],
    data: navDocument({ title: '目次', language: LANGUAGE, toc }),
  };
}

/** 語の出現を、読む順に、重ならないように数える。位置は、段落の本文テキストの中の UTF-16 の位置。 */
export function findOccurrences(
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
