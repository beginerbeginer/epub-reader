import { describe, expect, it } from 'vitest';
import { sortBooks } from '../../src/renderer/domain/ordering.ts';
import type { Book } from '../../src/shared/types/book.ts';
import { bookIdOf, isoOf, makeBook } from './support/memory-fixtures.ts';

// 蔵書の並び順（FR-LIB-03。詳細設計§11.7）。既読は最終閲覧日時の新しい順、未読は既読のあとに取り込み日時の新しい順、
// 同じ瞬間は書籍 ID の昇順。日時は、文字列ではなく瞬間で比べる（`IsoDateTime` は `Z` と `±hh:mm` の両方を通す）。

/** 2026 年 1 月の `n` 日の 0 時（UTC）。数が大きいほど、新しい。 */
const day = (n: number): string => `2026-01-${String(n).padStart(2, '0')}T00:00:00Z`;

/** 書籍 ID は、16進の1文字を64回くり返したもの。文字が小さいほど、ID の昇順で先。 */
const bookAt = (digit: string, dates: { imported: string; opened?: string }): Book => ({
  ...makeBook(bookIdOf(digit)),
  importedAt: isoOf(dates.imported),
  lastOpenedAt: dates.opened === undefined ? null : isoOf(dates.opened),
});

/** 結果を、書籍 ID の最初の1文字の並びで見る。 */
const order = (books: readonly Book[]): string[] => books.map((book) => book.id.slice(0, 1));

describe('sortBooks：既読と未読の並び（FR-LIB-03）', () => {
  it('既読だけのときは、最終閲覧日時の新しい順に並ぶ（取り込み日時は関わらない）', () => {
    const books = [
      bookAt('a', { imported: day(30), opened: day(10) }),
      bookAt('b', { imported: day(1), opened: day(20) }),
      bookAt('c', { imported: day(15), opened: day(15) }),
    ];
    expect(order(sortBooks(books))).toStrictEqual(['b', 'c', 'a']);
  });

  it('未読だけのときは、取り込み日時の新しい順に並ぶ', () => {
    const books = [
      bookAt('a', { imported: day(10) }),
      bookAt('b', { imported: day(30) }),
      bookAt('c', { imported: day(20) }),
    ];
    expect(order(sortBooks(books))).toStrictEqual(['b', 'c', 'a']);
  });

  it('既読と未読が混ざるときは、既読が先（未読の取り込みが、既読の閲覧より新しくても）', () => {
    const books = [
      bookAt('a', { imported: day(30) }),
      bookAt('b', { imported: day(1), opened: day(2) }),
      bookAt('c', { imported: day(25) }),
      bookAt('d', { imported: day(1), opened: day(5) }),
    ];
    expect(order(sortBooks(books))).toStrictEqual(['d', 'b', 'a', 'c']);
  });

  it('既読の同時刻は、書籍 ID の昇順に並ぶ（取り込み日時は見ない）', () => {
    const books = [
      bookAt('c', { imported: day(30), opened: day(10) }),
      bookAt('a', { imported: day(1), opened: day(10) }),
      bookAt('b', { imported: day(15), opened: day(10) }),
    ];
    expect(order(sortBooks(books))).toStrictEqual(['a', 'b', 'c']);
  });

  it('未読の同時刻（取り込みが同じ瞬間）は、書籍 ID の昇順に並ぶ', () => {
    const books = [
      bookAt('c', { imported: day(10) }),
      bookAt('a', { imported: day(10) }),
      bookAt('b', { imported: day(10) }),
    ];
    expect(order(sortBooks(books))).toStrictEqual(['a', 'b', 'c']);
  });
});

describe('sortBooks：日時の比べ方（瞬間で比べる）', () => {
  it('同じ瞬間を Z と +09:00 で書いた本は、同時刻として書籍 ID の昇順（文字列の順にしない）', () => {
    // 文字列の降順なら、+09:00 の書き方（b）が先になる。同じ瞬間なので、ID の昇順（a が先）が正しい
    const books = [
      bookAt('b', { imported: day(1), opened: '2026-01-10T09:00:00+09:00' }),
      bookAt('a', { imported: day(1), opened: '2026-01-10T00:00:00Z' }),
    ];
    expect(order(sortBooks(books))).toStrictEqual(['a', 'b']);
  });

  it('文字列の順と時間の順が食い違う書き方でも、時間の新しい順に並ぶ（既読）', () => {
    // x は 2026-11-30T15:00:00Z、y は 2026-11-30T20:00:00Z。文字列では x のほうが大きい
    const books = [
      bookAt('a', { imported: day(1), opened: '2026-12-01T00:00:00+09:00' }),
      bookAt('b', { imported: day(1), opened: '2026-11-30T20:00:00Z' }),
    ];
    expect(order(sortBooks(books))).toStrictEqual(['b', 'a']);
  });

  it('文字列の順と時間の順が食い違う書き方でも、時間の新しい順に並ぶ（未読）', () => {
    const books = [
      bookAt('a', { imported: '2026-12-01T00:00:00+09:00' }),
      bookAt('b', { imported: '2026-11-30T20:00:00Z' }),
    ];
    expect(order(sortBooks(books))).toStrictEqual(['b', 'a']);
  });

  it('ミリ秒の違いは見分ける。小数のない秒と .000 の秒は、同じ瞬間（書籍 ID の順）', () => {
    const books = [
      bookAt('a', { imported: day(1), opened: '2026-01-10T00:00:00.000Z' }),
      bookAt('b', { imported: day(1), opened: '2026-01-10T00:00:00.001Z' }),
      bookAt('c', { imported: day(1), opened: '2026-01-10T00:00:00Z' }),
    ];
    expect(order(sortBooks(books))).toStrictEqual(['b', 'a', 'c']);
  });
});

describe('sortBooks：境界と入力', () => {
  it('空の蔵書は、空の配列（入力とは別の配列）を返す', () => {
    const books: Book[] = [];
    const sorted = sortBooks(books);
    expect(sorted).toStrictEqual([]);
    expect(sorted).not.toBe(books);
  });

  it('1 冊は、その本だけを返す（同じオブジェクト）', () => {
    const only = bookAt('a', { imported: day(1) });
    const sorted = sortBooks([only]);
    expect(sorted).toHaveLength(1);
    expect(sorted[0]).toBe(only);
  });

  it('入力の配列も、中の本も、書き換えない。結果は別の配列で、中の本は、同じオブジェクトのまま', () => {
    const books = [
      bookAt('c', { imported: day(1) }),
      bookAt('a', { imported: day(9), opened: day(3) }),
      bookAt('b', { imported: day(5) }),
    ];
    for (const book of books) {
      Object.freeze(book);
    }
    Object.freeze(books);
    const sorted = sortBooks(books);
    expect(order(books)).toStrictEqual(['c', 'a', 'b']);
    expect(sorted).not.toBe(books);
    for (const book of sorted) {
      expect(books).toContain(book);
    }
    expect(order(sorted)).toStrictEqual(['a', 'b', 'c']);
  });

  it('入力の並びを入れ替えても、結果は同じ', () => {
    const a = bookAt('a', { imported: day(1), opened: day(10) });
    const b = bookAt('b', { imported: day(2), opened: day(10) });
    const c = bookAt('c', { imported: day(3) });
    const d = bookAt('d', { imported: day(3) });
    const expected = ['a', 'b', 'c', 'd'];
    expect(order(sortBooks([a, b, c, d]))).toStrictEqual(expected);
    expect(order(sortBooks([d, c, b, a]))).toStrictEqual(expected);
    expect(order(sortBooks([c, a, d, b]))).toStrictEqual(expected);
  });

  it('並べた結果を、もう一度並べても、同じ', () => {
    const books = [
      bookAt('b', { imported: day(4) }),
      bookAt('a', { imported: day(1), opened: day(2) }),
      bookAt('c', { imported: day(9), opened: day(2) }),
    ];
    const once = sortBooks(books);
    expect(sortBooks(once)).toStrictEqual(once);
  });
});
