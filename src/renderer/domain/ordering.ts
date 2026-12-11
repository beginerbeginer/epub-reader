import type { Book } from '../../shared/types/book.ts';

// 蔵書の並び順（FR-LIB-03。詳細設計§11.7）。既読（最終閲覧の日時がある本）が先で、新しい順。未読は、既読のあとに、
// 取り込みの新しい順。同じ瞬間は、書籍 ID の昇順。
//
// 日時は、文字列ではなく、`Date.parse` の瞬間（ミリ秒）で比べる。`IsoDateTime` は `Z` と `±hh:mm` の両方を通す（§4.1）ので、
// 書き方が違うと、文字列の順と、時間の順が食い違う。並べる前に、本ごとに 1 回だけ解釈する（比較のたびにしない）。
//
// あえてやらなかったこと：
// - 日時の検証と、`NaN` になる日時の救済。蔵書は、読み込むときに検証済みで（`parseLibraryFile`。§8）、ここでも見ると検証が
//   2 か所になる。`NaN` が混ざると、順は決まらない（例外にはならない）。
// - ID を `localeCompare` で比べること。実行する環境の言語の設定で、順が変わりうる。文字コードの順にする。
// - 並べた結果のキャッシュ、差分の更新。蔵書は数千冊までを見込む（個人用）。遅いと分かってから足す。
// - 入力の配列の並べ替え（`sort` をそのまま呼ぶこと）。呼ぶ側（ストア）の持つ配列を、書き換えてしまう。

/** 並べる前に、本ごとに 1 回だけ作る、比べるための値。 */
interface SortKey {
  book: Book;
  /** 既読か（`lastOpenedAt` が `null` でない）。 */
  read: boolean;
  /** 並べる基準の瞬間（ミリ秒）。既読は最終閲覧、未読は取り込み。 */
  at: number;
}

const keyOf = (book: Book): SortKey =>
  book.lastOpenedAt === null
    ? { book, read: false, at: Date.parse(book.importedAt) }
    : { book, read: true, at: Date.parse(book.lastOpenedAt) };

const compareKeys = (a: SortKey, b: SortKey): number => {
  if (a.read !== b.read) {
    return a.read ? -1 : 1;
  }
  if (a.at !== b.at) {
    return a.at > b.at ? -1 : 1;
  }
  if (a.book.id < b.book.id) {
    return -1;
  }
  return a.book.id > b.book.id ? 1 : 0;
};

/** 蔵書を、FR-LIB-03 の順に並べた、新しい配列を返す。入力の配列も、中の本も、書き換えない。 */
export function sortBooks(books: readonly Book[]): Book[] {
  return books
    .map(keyOf)
    .sort(compareKeys)
    .map((key) => key.book);
}
