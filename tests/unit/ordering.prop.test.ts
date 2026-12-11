import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { sortBooks } from '../../src/renderer/domain/ordering.ts';
import type { Book } from '../../src/shared/types/book.ts';
import { parseBookId } from '../../src/shared/types/ids.ts';
import type { IsoDateTime } from '../../src/shared/types/ids.ts';
import { isoOf, makeBook, unwrap } from './support/memory-fixtures.ts';

// 蔵書の並び順の性質（FR-LIB-03。詳細設計§11.7）。例の試験が見落とす組み合わせを、乱数で探す。
// 正解は、実装とは別の書き方で作る：日時は、生成した数値（ミリ秒）のまま持ち、2 冊の前後を、規則の文を1つずつ書いた判定で決める。
// 瞬間は、少数から選んで、同時刻をたくさん出す。書き方（Z・±hh:mm）は乱数で変える。書き方が違っても、瞬間が同じなら、同時刻。

const MS_PER_MINUTE = 60_000;
const BASE_MS = Date.UTC(2026, 0, 1);
const INSTANTS_MS = [
  BASE_MS,
  BASE_MS + 1,
  BASE_MS + 1000,
  BASE_MS + 9 * 60 * MS_PER_MINUTE,
  BASE_MS + 24 * 60 * MS_PER_MINUTE,
  Date.UTC(2026, 11, 31, 23, 59, 59, 999),
];
// null は Z。ほかは、UTC からのずれ（分）
const OFFSETS_MINUTES = [null, 0, 540, -300, 330, -720, 840] as const;

type OffsetMinutes = (typeof OFFSETS_MINUTES)[number];

const pad = (value: number): string => String(value).padStart(2, '0');

/** 瞬間を、指定の書き方（Z か ±hh:mm。ミリ秒が 0 のとき、小数を省くかどうか）の IsoDateTime にする。 */
const render = (ms: number, offset: OffsetMinutes, dropZeroFraction: boolean): IsoDateTime => {
  const shifted = new Date(ms + (offset ?? 0) * MS_PER_MINUTE).toISOString().slice(0, -1);
  const local = dropZeroFraction ? shifted.replace(/\.000$/, '') : shifted;
  if (offset === null) return isoOf(`${local}Z`);
  const sign = offset < 0 ? '-' : '+';
  const abs = Math.abs(offset);
  return isoOf(`${local}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`);
};

interface Entry {
  book: Book;
  /** 既読なら、最終閲覧の瞬間（ミリ秒）。未読は null */
  openedMs: number | null;
  importedMs: number;
}

const instantArb = fc.record({
  ms: fc.constantFrom(...INSTANTS_MS),
  offset: fc.constantFrom(...OFFSETS_MINUTES),
  dropZeroFraction: fc.boolean(),
});

const entryArb: fc.Arbitrary<Entry> = fc
  .record({
    digits: fc.stringMatching(/^[0-9a-f]{64}$/),
    opened: fc.option(instantArb, { nil: null }),
    imported: instantArb,
  })
  .map(({ digits, opened, imported }) => ({
    book: {
      ...makeBook(unwrap(parseBookId(digits))),
      importedAt: render(imported.ms, imported.offset, imported.dropZeroFraction),
      lastOpenedAt:
        opened === null ? null : render(opened.ms, opened.offset, opened.dropZeroFraction),
    },
    openedMs: opened === null ? null : opened.ms,
    importedMs: imported.ms,
  }));

const entriesArb = fc.uniqueArray(entryArb, {
  selector: (entry) => entry.book.id,
  maxLength: 12,
});

/** x が、y より前（FR-LIB-03）。ID が違えば、どちらかが前になる（全順序）。 */
const precedes = (x: Entry, y: Entry): boolean => {
  const xRead = x.openedMs !== null;
  const yRead = y.openedMs !== null;
  if (xRead && !yRead) return true; // 既読が先
  if (!xRead && yRead) return false;
  const xAt = x.openedMs ?? x.importedMs; // 既読は閲覧、未読は取り込み
  const yAt = y.openedMs ?? y.importedMs;
  if (xAt !== yAt) return xAt > yAt; // 新しい順
  return x.book.id < y.book.id; // 同じ瞬間は、書籍 ID の昇順
};

const booksOf = (entries: readonly Entry[]): Book[] => entries.map((entry) => entry.book);
const idsOf = (books: readonly Book[]): string[] => books.map((book) => book.id);

describe('sortBooks の性質', () => {
  it('入力と同じ本を、過不足なく含む', () => {
    fc.assert(
      fc.property(entriesArb, (entries) => {
        const sorted = sortBooks(booksOf(entries));
        expect(idsOf(sorted).sort()).toStrictEqual(idsOf(booksOf(entries)).sort());
      }),
    );
  });

  it('隣り合う 2 冊は、規則どおり（前の本が、後ろの本より先）', () => {
    fc.assert(
      fc.property(entriesArb, (entries) => {
        const byId = new Map(entries.map((entry) => [entry.book.id, entry]));
        const sorted = sortBooks(booksOf(entries)).map((book) => {
          const entry = byId.get(book.id);
          if (entry === undefined) throw new Error('入力にない本が、結果に出た');
          return entry;
        });
        for (let index = 0; index + 1 < sorted.length; index += 1) {
          const before = sorted[index];
          const after = sorted[index + 1];
          if (before === undefined || after === undefined) throw new Error('添字が範囲外');
          expect(precedes(before, after), `${String(index)} 番目と次`).toBe(true);
        }
      }),
    );
  });

  it('入力の並びを入れ替えても、結果は同じ', () => {
    fc.assert(
      fc.property(
        entriesArb.chain((entries) =>
          fc.tuple(
            fc.constant(entries),
            fc.shuffledSubarray(entries, { minLength: entries.length, maxLength: entries.length }),
          ),
        ),
        ([entries, shuffled]) => {
          expect(sortBooks(booksOf(shuffled))).toStrictEqual(sortBooks(booksOf(entries)));
        },
      ),
    );
  });

  it('並べた結果を、もう一度並べても、同じ', () => {
    fc.assert(
      fc.property(entriesArb, (entries) => {
        const once = sortBooks(booksOf(entries));
        expect(sortBooks(once)).toStrictEqual(once);
      }),
    );
  });

  it('入力の配列も、中の本も、変えない', () => {
    fc.assert(
      fc.property(entriesArb, (entries) => {
        const books = booksOf(entries);
        const snapshot = JSON.stringify(books);
        const sameOrder = [...books];
        sortBooks(books);
        expect(JSON.stringify(books)).toBe(snapshot);
        books.forEach((book, index) => {
          expect(book).toBe(sameOrder[index]);
        });
      }),
    );
  });
});
