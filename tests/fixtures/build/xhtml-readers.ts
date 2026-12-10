// 試験の中でだけ使う、XHTML の読み手（要素、属性、id、リンク、nav の目次、本文テキスト）。
//
// 書き出す側（xhtml.ts、f03.ts）の出力を、書き出す側と同じ部品で読んで確かめても、誤りに気づけない。
// そのため、タグの並びを自分で拾う、別の読み手にした（readers.ts の ZIP・PNG と同じ考え方）。
//
// あえてやらなかったこと：
// - XML・HTML のパーサ（依存）を足さない。Node.js には XML のパーサがなく、足すほどの読み取りでもない。
//   読むのは、xhtml.ts が書く、形の決まった文書だけ。次の約束を前提にして、短く書いた：
//   属性の値は二重引用符で囲む、属性の値に < と > を含めない（エスケープされる）、同じ名前の要素を入れ子にしない
//   （p、h1、a、aside、figure などは入れ子にならない。入れ子になる ol と li は、readToc だけが読む）。
// - 正しいXMLかの検査はしない（閉じ忘れなどの誤りは、読んだ値が期待とずれることで気づく。
//   readElements は、閉じタグが見つからなければ例外にする）。仕様への適合は、EPUBCheck が確かめる（M0-07c）。

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/**
 * 実体参照・文字参照を、文字に戻す。1回で戻す（&amp;lt; は、&lt; という文字になる）。知らない参照は、そのまま残す。
 *
 * 名前で戻すのは、XML が決めている5つ（NAMED_ENTITIES）だけ。&nbsp; のような HTML の名前は、XML では定義されておらず、
 * EPUB の XHTML でも使えないので、足さない。`?? whole` は、添字で引いた値が undefined を含む型のために書いている。
 * 正規表現が5つに絞っているので、実際には通らない。
 */
function decodeEntities(text: string): string {
  return text.replace(
    /&(?:#(\d+)|#x([0-9a-fA-F]+)|(amp|lt|gt|quot|apos));/g,
    (
      whole: string,
      decimal: string | undefined,
      hexadecimal: string | undefined,
      name: string | undefined,
    ) => {
      if (name !== undefined) return NAMED_ENTITIES[name] ?? whole;
      const codePoint =
        decimal === undefined
          ? Number.parseInt(hexadecimal ?? '', 16)
          : Number.parseInt(decimal, 10);
      return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : whole;
    },
  );
}

/** マークアップの本文テキスト。タグを除き、実体参照を文字に戻す。空白や改行は、そのまま残す。 */
export function textOf(markup: string): string {
  return decodeEntities(markup.replace(/<[^>]*>/g, ''));
}

/**
 * 本文テキストのうち、ルビの読み（`<rt>…</rt>`）と括弧（`<rp>…</rp>`）を除いたもの。親文字は残る。
 * rt・rp の中に、ほかのタグは入らないものとして読む（xhtml.ts は、文字だけを入れる）。
 * 名前が rt・rp で始まるだけの別の要素（`<rtc>` など）は、除かない。
 */
export function textWithoutReadings(markup: string): string {
  return textOf(markup.replace(/<(rt|rp)(?:\s[^<>]*)?>[^<]*<\/\1>/g, ''));
}

interface Tag {
  readonly name: string;
  readonly closing: boolean;
  readonly selfClosing: boolean;
  readonly attributes: Readonly<Record<string, string>>;
  /** `<` の位置。 */
  readonly index: number;
  /** `>` の次の位置。 */
  readonly end: number;
}

function parseAttributes(source: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const match of source.matchAll(/([A-Za-z_:][\w:.-]*)\s*=\s*"([^"]*)"/g)) {
    const [, name, value] = match;
    if (name !== undefined && value !== undefined) {
      attributes[name] = decodeEntities(value);
    }
  }
  return attributes;
}

/** 文書の中のタグを、出てきた順に拾う。XML 宣言、DOCTYPE、コメントは、タグに数えない。 */
function scanTags(xml: string): Tag[] {
  const tags: Tag[] = [];
  for (const match of xml.matchAll(/<(\/?)([A-Za-z][\w:.-]*)((?:\s[^<>]*?)?)(\/?)>/g)) {
    const [whole, closing, name, source, selfClosing] = match;
    if (name === undefined) continue;
    tags.push({
      name,
      closing: closing === '/',
      selfClosing: selfClosing === '/',
      attributes: parseAttributes(source ?? ''),
      index: match.index,
      end: match.index + whole.length,
    });
  }
  return tags;
}

export interface ReadElement {
  readonly attributes: Readonly<Record<string, string>>;
  /** 開始タグと終了タグの間の、そのままの文字列（タグを含む）。 */
  readonly inner: string;
  /** `inner` の本文テキスト。 */
  readonly text: string;
  /** 開始タグの、文書の先頭からの位置。要素の前後を比べるのに使う。 */
  readonly index: number;
}

/** 同じ名前の要素を、出てきた順に返す。同じ名前の入れ子は扱わない（最初の閉じタグで閉じる）。 */
export function readElements(xml: string, name: string): ReadElement[] {
  const tags = scanTags(xml);
  const elements: ReadElement[] = [];
  for (const [position, open] of tags.entries()) {
    if (open.closing || open.name !== name) continue;
    if (open.selfClosing) {
      elements.push({ attributes: open.attributes, inner: '', text: '', index: open.index });
      continue;
    }
    const close = tags.slice(position + 1).find((tag) => tag.closing && tag.name === name);
    if (close === undefined) {
      throw new Error(`<${name}>（${String(open.index)} 文字目）の閉じタグがない`);
    }
    const inner = xml.slice(open.end, close.index);
    elements.push({ attributes: open.attributes, inner, text: textOf(inner), index: open.index });
  }
  return elements;
}

/** すべての要素の id を、出てきた順に返す。 */
export function readIds(xml: string): string[] {
  return readAttributeValues(xml, 'id');
}

/**
 * すべてのタグから、指定した名前の属性の値を、出てきた順に返す（実体参照は戻す）。
 * 終了タグは属性を持たないので、開始タグだけに絞る処理は書かない。
 */
export function readAttributeValues(xml: string, attribute: string): string[] {
  return scanTags(xml).flatMap((tag) => {
    const value = tag.attributes[attribute];
    return value === undefined ? [] : [value];
  });
}

export interface ReadLink {
  readonly href: string;
  /** リンクの文字。 */
  readonly text: string;
  readonly attributes: Readonly<Record<string, string>>;
}

/** href を持つ a 要素を、出てきた順に返す。 */
export function readLinks(xml: string): ReadLink[] {
  return readElements(xml, 'a').flatMap((element) => {
    const href = element.attributes.href;
    return href === undefined ? [] : [{ href, text: element.text, attributes: element.attributes }];
  });
}

export interface ReadTocEntry {
  readonly title: string;
  readonly href: string;
  readonly children: readonly ReadTocEntry[];
}

interface MutableTocEntry {
  title: string;
  href: string;
  children: MutableTocEntry[];
}

/** `<nav epub:type="toc">` の、入れ子の ol・li・a を、題・href・子の木にして返す。 */
export function readToc(xml: string): ReadTocEntry[] {
  const tags = scanTags(xml);
  const start = tags.findIndex(
    (tag) =>
      !tag.closing &&
      tag.name === 'nav' &&
      (tag.attributes['epub:type'] ?? '').split(/\s+/).includes('toc'),
  );
  if (start < 0) throw new Error('epub:type="toc" の nav がない');
  const end = tags.findIndex(
    (tag, position) => position > start && tag.closing && tag.name === 'nav',
  );
  if (end < 0) throw new Error('toc の nav の閉じタグがない');

  const inside = tags.slice(start + 1, end);
  const root: MutableTocEntry[] = [];
  const lists: MutableTocEntry[][] = [];
  const items: MutableTocEntry[] = [];
  for (const [position, tag] of inside.entries()) {
    if (tag.name === 'ol') {
      if (tag.closing) {
        lists.pop();
      } else {
        lists.push(items.at(-1)?.children ?? root);
      }
    } else if (tag.name === 'li') {
      if (tag.closing) {
        items.pop();
      } else {
        const list = lists.at(-1);
        if (list === undefined) throw new Error('ol の外に li がある');
        const entry: MutableTocEntry = { title: '', href: '', children: [] };
        list.push(entry);
        items.push(entry);
      }
    } else if (tag.name === 'a' && !tag.closing) {
      const entry = items.at(-1);
      const href = tag.attributes.href;
      if (entry === undefined || href === undefined) continue;
      const close = inside
        .slice(position + 1)
        .find((candidate) => candidate.closing && candidate.name === 'a');
      if (close === undefined) throw new Error('a の閉じタグがない');
      entry.href = href;
      entry.title = textOf(xml.slice(tag.end, close.index));
    }
  }
  return root;
}
