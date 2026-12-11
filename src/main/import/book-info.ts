import {
  BOOK_AUTHOR_MAX_CHARS,
  BOOK_LANGUAGE_MAX_CHARS,
  BOOK_MAX_AUTHORS,
  BOOK_TITLE_MAX_CHARS,
} from '../../shared/constants.ts';
import type { Book } from '../../shared/types/book.ts';
import type { Bibliography } from './opf.ts';

// 書誌の整え方（詳細設計§9.8.3。M2-08b）。
// 判定（`inspectEpub`。§9.7）が返した書誌を、保存できる形（`Book` の一部。§4.2）に整える。
// 書名・著者・言語は、同じ「文字列の整え方」を通る。書誌は、表示のための情報で、判定に使わない（§9.6.8）ので、
// 上限を超えても、断らずに、切って取り込む。
//
// あえてやらなかったこと：
// - 書名がないとき、固定の文字（`無題`）だけにすること。一覧で、書名のない本を見分けられない。ファイル名は、
//   利用者が付けた、見分けるための名前。ファイル名からも作れないときだけ、`無題`。
// - 書名がないことを、空の文字列で保存して、表示のときに置き換えること。置き換えの規則が、画面ごとに散らばる。
//   保存の形（`title` は、空でない文字列）を、1 か所で決める。
// - 上限を超えた文字列を、断ること（取り込みの失敗にすること）。
// - 上限を、UTF-16 の単位で数えること。サロゲートペア（絵文字、まれな漢字）の途中で、切ってしまう。コードポイントで数える。
//   字形の単位（`Intl.Segmenter`）で数えるほどの精度は、要らない。結合文字・絵文字の列の途中では、切れることがある。
// - 全角の空白・`U+00A0`・ゼロ幅の空白（`U+200B`）・`U+FEFF` を取り除くこと。題名の中で、意味を持つことがある。
// - 著者の重複を消すこと、`role` で絞ること、`file-as`（読み）を使うこと。
// - 言語の符号を、こちらの表で別の符号に直すこと（`jpn` → `ja` など）。正規の形は、`Intl.getCanonicalLocales` に任せる。
// - 書名の、ファイル名に使えない文字の置き換え。書き出しのファイル名の作り方（M5）が、自分で決める。

/** `Book`（§4.2）のうち、書誌から決める項目。 */
export type BookInfo = Pick<Book, 'title' | 'authors' | 'language' | 'pageProgressionDirection'>;

/** 書名がなく、ファイル名からも作れないときの書名。 */
export const UNTITLED_BOOK_TITLE = '無題';

const ELLIPSIS = '…';
const SPACE = ' ';
/** 半角の空白 1 つにする制御文字（タブ・改行・垂直タブ・改ページ・復帰・NEL）。単語がつながらないように。 */
const SEPARATING_CONTROLS: ReadonlySet<string> = new Set(['\t', '\n', '\v', '\f', '\r', '\u0085']);
/**
 * 取り除く文字：制御文字（Unicode の分類 `Cc`）と、双方向の制御（`U+202A`〜`U+202E`・`U+2066`〜`U+2069`）。
 * 書字の指定に使う、ゼロ幅の接合子（`U+200C`・`U+200D`）などは、取り除かない（ペルシア語・インドの文字・絵文字に必要）。
 * `g` を付けた式は、`replace` にだけ使う（`test` は、前回の位置を覚える）。
 */
const REMOVED_OR_SEPARATING = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu;
const SPACE_RUN = / {2,}/g;
const EPUB_EXTENSION = /\.epub$/i;

/** 半角の空白の連続を 1 つにし、前後の半角の空白を取る。連続を先にまとめるので、長い連続でも、時間は、長さに比例する。 */
function collapseSpaces(text: string): string {
  const collapsed = text.replace(SPACE_RUN, SPACE);
  const start = collapsed.startsWith(SPACE) ? 1 : 0;
  const end = collapsed.endsWith(SPACE) ? collapsed.length - 1 : collapsed.length;
  return collapsed.slice(start, end);
}

/** 文字列の整え方の 1〜3：制御文字・双方向の制御の扱い、空白の整理、NFC。上限は、見ない。 */
function tidyText(text: string): string {
  const cleaned = text.replace(REMOVED_OR_SEPARATING, (character) =>
    SEPARATING_CONTROLS.has(character) ? SPACE : '',
  );
  return collapseSpaces(cleaned).normalize('NFC');
}

/**
 * 文字列の整え方の 4：コードポイントで `max` を超えるなら、先頭の `max - 1` 個に `…` を付けて、`max` 個にする。
 * 上限を超えるかは、先頭の `max + 1` 個を見れば決まる（16 MiB の入力を、最後まで数えない）。
 */
function capCodePoints(text: string, max: number): string {
  let count = 0;
  let units = 0;
  let keepEnd = 0;
  for (const character of text) {
    if (count === max - 1) {
      keepEnd = units;
    }
    if (count === max) {
      return `${text.slice(0, keepEnd)}${ELLIPSIS}`;
    }
    units += character.length;
    count += 1;
  }
  return text;
}

function tidyAndCap(text: string, max: number): string {
  return capCodePoints(tidyText(text), max);
}

function tidyTitle(title: string | null, fileName: string): string {
  const fromBibliography = tidyAndCap(title ?? '', BOOK_TITLE_MAX_CHARS);
  if (fromBibliography !== '') {
    return fromBibliography;
  }
  const fromFileName = tidyAndCap(fileName.replace(EPUB_EXTENSION, ''), BOOK_TITLE_MAX_CHARS);
  return fromFileName === '' ? UNTITLED_BOOK_TITLE : fromFileName;
}

function tidyAuthors(authors: readonly string[]): string[] {
  const tidied: string[] = [];
  for (const author of authors) {
    const name = tidyAndCap(author, BOOK_AUTHOR_MAX_CHARS);
    if (name === '') {
      continue;
    }
    tidied.push(name);
    if (tidied.length === BOOK_MAX_AUTHORS) {
      // 上限の人数に達したら、あとは見ない
      break;
    }
  }
  return tidied;
}

/**
 * 整えたあと、`_` を `-` にする。空、または長すぎる → `null`。BCP 47 の形として正しければ、正規の形にする。
 * 長さは、`Intl` に渡す前に確かめる（16 MiB の入力を、渡さない）。BCP 47 は ASCII だけで、ASCII でない文字が混じる指定は、
 * `Intl` が断るので、UTF-16 の長さで足りる。
 */
function tidyLanguage(language: string | null): string | null {
  if (language === null) {
    return null;
  }
  const text = tidyText(language).replaceAll('_', '-');
  if (text === '' || text.length > BOOK_LANGUAGE_MAX_CHARS) {
    return null;
  }
  try {
    return Intl.getCanonicalLocales(text)[0] ?? null;
  } catch {
    // 形が正しくない（RangeError）
    return null;
  }
}

/**
 * 書誌を、保存できる形に整える。`fileName` は、選んだファイルの名前（フォルダの部分を含まない）。
 * `Book.originalFileName` には、`fileName` をそのまま使う（呼ぶ側が決める。この部品は、触らない）。
 */
export function tidyBibliography(bibliography: Bibliography, fileName: string): BookInfo {
  return {
    title: tidyTitle(bibliography.title, fileName),
    authors: tidyAuthors(bibliography.authors),
    language: tidyLanguage(bibliography.language),
    pageProgressionDirection: bibliography.pageProgressionDirection,
  };
}
