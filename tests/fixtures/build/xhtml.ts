import { escapeXml } from './epub.ts';

// 合成EPUBの本文（XHTML）と目次（nav）の、文字列での組み立て（docs/05 §3.2）。
// どんな文書にするか（章の数、段落の中身）は、この部品の仕事ではない。本ごとの生成（f03.ts など）が決める。
//
// あえてやらなかったこと：
// - XML を読み書きするライブラリを使わない。パッケージ文書（epub.ts）と同じで、形が決まった小さな文書は、
//   文字列で組み立てて、試験で期待する全文と比べるほうが、空白や属性の順まで決まって確かめやすい。
//   仕様に合っているか（nav の入れ子、EPUB 3 のXHTMLの決まり）は、EPUBCheck が確かめる（M0-07c）。
// - 字下げの空白を付けない。段落（<p>）の中に整形の空白が入ると、本文テキストの位置が、読み手の見る位置と
//   ずれる。要素ごとに改行するだけにして、段落の中身には、空白も改行も足さない。
// - <p> や <h1> などの要素ごとの組み立て関数を、ここには置かない。F-04 以降が何を要るかが、まだ分からない。
//   先に抽象を作ると、あとで合わなくなる。段落の中身（Inline）と、文書の枠、目次だけを共通にする。
//   段落の中身は、F-04（縦書き）で、ルビとクラスつきの <span>（縦中横）が要ったので足した。ほかの要素
//   （<em>、<br/>、画像など）は、要る本ができるまで足さない。
// - ルビの親文字や読みが空でないか、読みがひらがなかを、ここでは確かめない。どんな読みを入れるかは、本ごとの
//   決まり（f04.ts）で、形が仕様に合っているかは EPUBCheck が確かめる。

/** 段落の中のリンク（脚注の参照、外部へのリンクなど）。 */
export interface InlineLink {
  readonly href: string;
  /** リンクの文字（本文テキストに含まれる）。 */
  readonly text: string;
  /** 要素の id（脚注の参照元のように、戻り先に使う）。 */
  readonly id?: string;
  /** epub:type の値（`noteref` など）。 */
  readonly epubType?: string;
}

/**
 * 段落の中のルビ。`<ruby>親文字<rp>(</rp><rt>読み</rt><rp>)</rp></ruby>` と書く。
 * `rp` は、ルビに対応しない環境で、読みを括弧で囲んで見せるための要素。
 * 本文テキストには、親文字だけが入る（読みと括弧は入らない。検索の対象にしないため。基本設計§7、Q12）。
 */
export interface InlineRuby {
  readonly base: string;
  readonly reading: string;
  /** ruby 要素の id。 */
  readonly id?: string;
}

/** 段落の中の、クラスを付けた `<span>`（縦中横で組む数字など）。 */
export interface InlineSpan {
  /** 本文テキストに含まれる文字。 */
  readonly text: string;
  readonly className: string;
  readonly id?: string;
}

/** 段落の中身の一部。文字列は、そのまま本文の文字になる（書き出すときにエスケープする）。 */
export type Inline = string | InlineLink | InlineRuby | InlineSpan;

function lines(...text: readonly string[]): string {
  return text.join('\n') + '\n';
}

function textOfInline(inline: Inline): string {
  if (typeof inline === 'string') return inline;
  return 'base' in inline ? inline.base : inline.text;
}

/** 段落の本文テキスト（人が読む文字。実体参照にする前のもの。ルビは、親文字だけ）。 */
export function inlineText(inlines: readonly Inline[]): string {
  return inlines.map(textOfInline).join('');
}

function linkXhtml(link: InlineLink): string {
  const id = link.id === undefined ? '' : ` id="${escapeXml(link.id)}"`;
  const epubType = link.epubType === undefined ? '' : ` epub:type="${escapeXml(link.epubType)}"`;
  return `<a href="${escapeXml(link.href)}"${id}${epubType}>${escapeXml(link.text)}</a>`;
}

function rubyXhtml(ruby: InlineRuby): string {
  const id = ruby.id === undefined ? '' : ` id="${escapeXml(ruby.id)}"`;
  return `<ruby${id}>${escapeXml(ruby.base)}<rp>(</rp><rt>${escapeXml(ruby.reading)}</rt><rp>)</rp></ruby>`;
}

function spanXhtml(span: InlineSpan): string {
  const id = span.id === undefined ? '' : ` id="${escapeXml(span.id)}"`;
  return `<span class="${escapeXml(span.className)}"${id}>${escapeXml(span.text)}</span>`;
}

function xhtmlOfInline(inline: Inline): string {
  if (typeof inline === 'string') return escapeXml(inline);
  if ('href' in inline) return linkXhtml(inline);
  if ('base' in inline) return rubyXhtml(inline);
  return spanXhtml(inline);
}

/** 段落の中身（<p> の中に入れる文字列）。要素の間に、空白も改行も足さない。 */
export function inlineXhtml(inlines: readonly Inline[]): string {
  return inlines.map(xhtmlOfInline).join('');
}

export interface XhtmlDocument {
  /** <title>。EPUB は、空でないタイトルを求める。 */
  readonly title: string;
  /** lang と xml:lang に、同じ値を書く。 */
  readonly language: string;
  /** パッケージの中の、この文書からの相対の場所（`../css/book.css` など）。 */
  readonly stylesheets?: readonly string[];
  /**
   * <head> に足す要素（`<base/>`、`<link rel="preload" …/>`、`<meta/>` など）。XML として正しい文字列を渡す
   * （エスケープは、渡す側の責任）。<title> のあと、スタイルシートの前に、与えた順に書く。
   * <base> は、URL を持つほかの要素より前になければ効かないため、スタイルシートの前にした。
   */
  readonly head?: readonly string[];
  /** <body> の属性（`onload` など）。値はエスケープして、与えた順に書く。名前は、属性名として使える文字だけ。 */
  readonly bodyAttributes?: Readonly<Record<string, string>>;
  /** <body> の中身。XML として正しい文字列を渡す（エスケープは、渡す側の責任）。 */
  readonly body: string;
}

/** XML の属性名として使う文字（名前空間の接頭辞つきの `epub:type` も含む）。名前はエスケープしないので、ここで絞る。 */
const ATTRIBUTE_NAME = /^[A-Za-z_][A-Za-z0-9_.:-]*$/;

function bodyStartTag(attributes: Readonly<Record<string, string>> = {}): string {
  const written = Object.entries(attributes).map(([name, value]) => {
    if (!ATTRIBUTE_NAME.test(name)) {
      throw new RangeError(`属性名として使えない：${JSON.stringify(name)}`);
    }
    return ` ${name}="${escapeXml(value)}"`;
  });
  return `<body${written.join('')}>`;
}

/** EPUB 3 の XHTML 文書（XML 宣言、DOCTYPE、名前空間、言語、文字コード、タイトル、スタイルシート、本文）。 */
export function xhtmlDocument(document: XhtmlDocument): string {
  const language = escapeXml(document.language);
  const stylesheets = (document.stylesheets ?? []).map(
    (href) => `<link rel="stylesheet" type="text/css" href="${escapeXml(href)}"/>`,
  );
  return lines(
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE html>',
    `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${language}" xml:lang="${language}">`,
    '<head>',
    '<meta charset="utf-8"/>',
    `<title>${escapeXml(document.title)}</title>`,
    ...(document.head ?? []),
    ...stylesheets,
    '</head>',
    bodyStartTag(document.bodyAttributes),
    document.body,
    '</body>',
    '</html>',
  );
}

/** 目次の1項目。子（節など）を持てる。 */
export interface TocNode {
  readonly title: string;
  /** nav 文書からの相対の場所。節なら、`#<見出しのid>` が付く。 */
  readonly href: string;
  readonly children?: readonly TocNode[];
}

export interface NavDocument {
  /** <title> と、目次の見出し（h1）に、同じ文字を書く。 */
  readonly title: string;
  readonly language: string;
  readonly toc: readonly TocNode[];
}

function tocList(entries: readonly TocNode[]): string[] {
  return ['<ol>', ...entries.flatMap(tocItem), '</ol>'];
}

function tocItem(entry: TocNode): string[] {
  const link = `<a href="${escapeXml(entry.href)}">${escapeXml(entry.title)}</a>`;
  const children = entry.children ?? [];
  // 子がないのに空の <ol> を書くと、EPUB の目次として不正になる
  if (children.length === 0) {
    return [`<li>${link}</li>`];
  }
  return [`<li>${link}`, ...tocList(children), '</li>'];
}

/** 目次の文書（nav.xhtml）。`<nav epub:type="toc">` の中に、入れ子の ol・li・a を書く。 */
export function navDocument(nav: NavDocument): string {
  return xhtmlDocument({
    title: nav.title,
    language: nav.language,
    body: [
      '<nav epub:type="toc" id="toc">',
      `<h1>${escapeXml(nav.title)}</h1>`,
      ...tocList(nav.toc),
      '</nav>',
    ].join('\n'),
  });
}
