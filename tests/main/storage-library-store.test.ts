import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AtomicFs } from '../../src/main/storage/atomic-write.ts';
import { parseLibraryFile } from '../../src/main/storage/data-files.ts';
import { createLibraryStore, LIBRARY_QUEUE_KEY } from '../../src/main/storage/library-store.ts';
import type { LibraryStore } from '../../src/main/storage/library-store.ts';
import { createWriteQueue } from '../../src/main/storage/write-queue.ts';
import type { WriteQueue } from '../../src/main/storage/write-queue.ts';
import { SCHEMA_VERSION } from '../../src/shared/constants.ts';
import type { Book } from '../../src/shared/types/book.ts';
import { bookOf, createFixture, errno, failingFs, listTree } from './support/library-fixture.ts';
import type { Fixture } from './support/library-fixture.ts';

// 蔵書の索引（詳細設計§8.3.1。M2-08c）。実際の一時フォルダの `library.json` で、中身とメモリを確かめる。
// 失敗は、AtomicFs（詳細設計§8.2）の偽物で、作る・置き換える段階ごとに起こす。実際に容量を埋めたり、権限を外したりしない
// （root で動く環境では、権限の検査が効かない）。

const BOOK_A = bookOf('a');
const BOOK_B = bookOf('b', { title: '坊っちゃん' });
const BOOK_C = bookOf('c', { title: '三四郎' });

let fixture: Fixture;

beforeEach(async () => {
  fixture = await createFixture();
});

afterEach(() => {
  fixture.cleanup();
});

const libraryPath = (): string => join(fixture.generationRoot, 'library.json');
const readLibraryText = (): string => readFileSync(libraryPath(), 'utf8');

function makeStore(
  overrides: { books?: readonly Book[]; queue?: WriteQueue; fs?: AtomicFs } = {},
): LibraryStore {
  return createLibraryStore({ generationRoot: fixture.generationRoot, books: [], ...overrides });
}

/** 約束を、外から解決できるようにする。 */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** 待っている処理が、進めるだけ進む（ほかの処理が、割り込む余地を作る）。 */
const settle = (): Promise<void> => new Promise((done) => setImmediate(done));

describe('蔵書の索引（LibraryStore）', () => {
  it('キューのキーは library', () => {
    expect(LIBRARY_QUEUE_KEY).toBe('library');
  });

  it('list() は、作ったときの索引を返す。渡した配列を、あとで書き換えても響かない', () => {
    const initial = [BOOK_A, BOOK_B];
    const store = makeStore({ books: initial });
    initial.push(BOOK_C);
    expect(store.list()).toEqual([BOOK_A, BOOK_B]);
  });

  it('replace が成功すると、library.json が置き換わり、list() と、同じ transact の中の books が、新しい索引になる', async () => {
    const store = makeStore({ books: [BOOK_A] });
    const seen: string[][] = [];
    const result = await store.transact(async (transaction) => {
      const replaced = await transaction.replace([...transaction.books, BOOK_B]);
      seen.push(transaction.books.map((book) => book.title));
      return replaced;
    });
    expect(result).toEqual({ ok: true, value: undefined });
    expect(store.list()).toEqual([BOOK_A, BOOK_B]);
    expect(seen).toEqual([['吾輩は猫である', '坊っちゃん']]);
    // インデント 2・末尾に改行（利用者が Finder で開いても読める形）
    expect(readLibraryText()).toBe(
      `${JSON.stringify({ schemaVersion: SCHEMA_VERSION, books: [BOOK_A, BOOK_B] }, null, 2)}\n`,
    );
    const parsed = parseLibraryFile(JSON.parse(readLibraryText()));
    expect(parsed).toEqual({
      ok: true,
      value: { schemaVersion: SCHEMA_VERSION, books: [BOOK_A, BOOK_B] },
    });
  });

  it('置き換えるまでは、transact の中でも、確定した索引のまま', async () => {
    const store = makeStore({ books: [BOOK_A] });
    const before = await store.transact((transaction) => {
      return Promise.resolve(transaction.books.map((book) => book.id));
    });
    expect(before).toEqual([BOOK_A.id]);
  });

  it('replace を呼ばない transact は、何も変えず、task の結果を返す', async () => {
    const store = makeStore({ books: [BOOK_A] });
    const before = readLibraryText();
    const result = await store.transact(() => Promise.resolve('task の結果'));
    expect(result).toBe('task の結果');
    expect(readLibraryText()).toBe(before);
    expect(store.list()).toEqual([BOOK_A]);
  });

  it('待たずに続けて呼んだ transact は、呼んだ順に、重ならずに動く。あとのものは、前の置き換えを見る', async () => {
    const store = makeStore();
    const events: string[] = [];
    const gate = deferred();
    const first = store.transact(async (transaction) => {
      events.push(`1:start:${String(transaction.books.length)}`);
      await gate.promise;
      await transaction.replace([BOOK_A]);
      events.push('1:end');
    });
    const second = store.transact(async (transaction) => {
      events.push(`2:start:${String(transaction.books.length)}`);
      await transaction.replace([...transaction.books, BOOK_B]);
      events.push('2:end');
    });
    await settle();
    expect(events).toEqual(['1:start:0']);
    gate.resolve();
    await Promise.all([first, second]);
    expect(events).toEqual(['1:start:0', '1:end', '2:start:1', '2:end']);
    expect(store.list()).toEqual([BOOK_A, BOOK_B]);
  });

  it('渡した queue に、キー library で積まれる', async () => {
    const inner = createWriteQueue();
    const keys: string[] = [];
    const queue: WriteQueue = {
      run: (key, task) => {
        keys.push(key);
        return inner.run(key, task);
      },
      drain: () => inner.drain(),
    };
    const store = makeStore({ queue });
    await store.transact(() => Promise.resolve());
    expect(keys).toEqual(['library']);
  });

  it('task が拒否されても、あとの transact は動き、索引は変わらない', async () => {
    const store = makeStore({ books: [BOOK_A] });
    await expect(store.transact(() => Promise.reject(new Error('task の失敗')))).rejects.toThrow(
      'task の失敗',
    );
    expect(store.list()).toEqual([BOOK_A]);
    const result = await store.transact((transaction) =>
      transaction.replace([...transaction.books, BOOK_B]),
    );
    expect(result.ok).toBe(true);
    expect(store.list()).toEqual([BOOK_A, BOOK_B]);
  });

  it('置き換えのあとで task が拒否されても、置き換えは確定している', async () => {
    const store = makeStore();
    await expect(
      store.transact(async (transaction) => {
        await transaction.replace([BOOK_A]);
        throw new Error('置き換えのあとの失敗');
      }),
    ).rejects.toThrow('置き換えのあとの失敗');
    expect(store.list()).toEqual([BOOK_A]);
    expect(libraryIdsOnDisk()).toEqual([BOOK_A.id]);
  });

  it('replace に渡した配列を、あとで書き換えても、索引に響かない。list() が返した配列は、前のまま', async () => {
    const store = makeStore();
    const next: Book[] = [BOOK_A];
    await store.transact((transaction) => transaction.replace(next));
    next.push(BOOK_B);
    expect(store.list()).toEqual([BOOK_A]);
    const earlier = store.list();
    await store.transact((transaction) => transaction.replace([...transaction.books, BOOK_B]));
    expect(earlier).toEqual([BOOK_A]);
    expect(store.list()).toEqual([BOOK_A, BOOK_B]);
  });

  describe('索引が持つ本は、呼ぶ側の本と、同じ配列を指さない（複製して、凍結する）', () => {
    const AUTHORS = ['夏目漱石', '森鴎外'];
    const authorsBook = (): Book => bookOf('d', { authors: [...AUTHORS] });

    /** 索引の 1 冊目。なければ、試験の準備の失敗。 */
    function firstOf(books: readonly Book[]): Book {
      const [first] = books;
      if (first === undefined) throw new Error('索引が空');
      return first;
    }

    it('replace に渡した本の authors を、あとで書き換えても、list() にも library.json にも響かない', async () => {
      const store = makeStore();
      const book = authorsBook();
      await store.transact((transaction) => transaction.replace([book]));
      const written = readLibraryText();
      book.authors.push('芥川龍之介');
      expect(firstOf(store.list()).authors).toEqual(AUTHORS);
      expect(readLibraryText()).toBe(written);
      // 次の置き換えが、書き換えた配列を、持ち込まない
      await store.transact((transaction) => transaction.replace([...transaction.books, BOOK_B]));
      expect(firstOf(store.list()).authors).toEqual(AUTHORS);
      expect(readLibraryText()).not.toContain('芥川龍之介');
    });

    it('作ったときの索引の本の authors を、あとで書き換えても、響かない', () => {
      const book = authorsBook();
      const store = makeStore({ books: [book] });
      book.authors.push('芥川龍之介');
      expect(firstOf(store.list()).authors).toEqual(AUTHORS);
    });

    it('list() の、配列・本・authors は、凍結されている。書き換えようとすると、例外', () => {
      const store = makeStore({ books: [authorsBook()] });
      const listed = store.list();
      const first = firstOf(listed);
      expect(Object.isFrozen(listed)).toBe(true);
      expect(Object.isFrozen(first)).toBe(true);
      expect(Object.isFrozen(first.authors)).toBe(true);
      expect(() => first.authors.push('芥川龍之介')).toThrow(TypeError);
      expect(() => {
        first.title = '別の書名';
      }).toThrow(TypeError);
      expect(firstOf(store.list()).authors).toEqual(AUTHORS);
    });

    it('replace のあとの索引も、transaction.books も、同じに凍結されている', async () => {
      const store = makeStore({ books: [BOOK_A] });
      const frozen = (books: readonly Book[]): boolean =>
        Object.isFrozen(books) &&
        books.every((book) => Object.isFrozen(book) && Object.isFrozen(book.authors));
      await store.transact((transaction) => {
        expect(frozen(transaction.books)).toBe(true);
        return transaction.replace([...transaction.books, authorsBook()]);
      });
      expect(store.list()).toHaveLength(2);
      expect(frozen(store.list())).toBe(true);
      await store.transact((transaction) => {
        expect(frozen(transaction.books)).toBe(true);
        return Promise.resolve();
      });
    });
  });

  it('replace は、検査を通った写しだけを書き、持つ（知らない項目は、書かず、持たない）', async () => {
    const store = makeStore();
    const withExtra = { ...BOOK_A, extra: '知らない項目' } as Book;
    await store.transact((transaction) => transaction.replace([withExtra]));
    expect(readLibraryText()).not.toContain('extra');
    expect(store.list()).toEqual([BOOK_A]);
    expect(store.list()[0]).not.toHaveProperty('extra');
  });

  describe('書く前の検査（読むときと同じ検査。壊れた索引を、書かない）', () => {
    const INVALID: [string, Book[]][] = [
      ['同じ id の本が 2 件', [BOOK_A, { ...BOOK_B, id: BOOK_A.id }]],
      ['id が、小文字の 16 進 64 桁でない', [{ ...BOOK_A, id: 'zz' as Book['id'] }]],
      ['大きさが負', [{ ...BOOK_A, fileSize: -1 }]],
      [
        'coverPath が、その本の id の表紙の形でない',
        [{ ...BOOK_A, coverPath: `books/${BOOK_B.id}/cover.png` }],
      ],
    ];

    it.each(INVALID)('%s → VALIDATION。何も書かない', async (_name, books) => {
      const store = makeStore({ books: [BOOK_C] });
      await store.transact((transaction) => transaction.replace([BOOK_C]));
      const textBefore = readLibraryText();
      const treeBefore = listTree(fixture.generationRoot);
      const result = await store.transact((transaction) => transaction.replace(books));
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.code).toBe('VALIDATION');
      expect(readLibraryText()).toBe(textBefore);
      expect(listTree(fixture.generationRoot)).toEqual(treeBefore);
      expect(store.list()).toEqual([BOOK_C]);
    });
  });

  describe('置き換えの失敗（メモリも library.json も、変わらない）', () => {
    const STEPS: [string, 'createExclusive' | 'rename', (path: string) => boolean][] = [
      [
        '一時ファイルを作る',
        'createExclusive',
        (path) => path.includes('/.library.json.') && path.endsWith('.tmp'),
      ],
      ['library.json へ置き換える', 'rename', (path) => path.endsWith('/library.json')],
    ];
    const ERRORS: [string, string, string][] = [
      ['ENOSPC', 'ENOSPC', 'DISK_FULL'],
      ['EACCES', 'EACCES', 'PERMISSION_DENIED'],
      ['EPERM', 'EPERM', 'PERMISSION_DENIED'],
      ['EIO', 'EIO', 'IO'],
    ];
    const CASES = STEPS.flatMap(([step, operation, match]) =>
      ERRORS.map(
        ([name, code, expected]) => [step, operation, match, name, code, expected] as const,
      ),
    );

    it.each(CASES)(
      '%s で、%s が失敗すると、%s',
      async (_step, operation, match, _name, code, expected) => {
        // 1 回目の置き換え（下の準備）は通し、2 回目だけ失敗させる
        const fs = failingFs([{ operation, match, nth: 2, error: errno(code) }]);
        const store = makeStore({ books: [BOOK_A], fs });
        await store.transact((transaction) => transaction.replace([BOOK_A]));
        const textBefore = readLibraryText();
        const treeBefore = listTree(fixture.generationRoot);

        const result = await store.transact(async (transaction) => {
          const replaced = await transaction.replace([...transaction.books, BOOK_B]);
          return { replaced, booksInside: transaction.books.map((book) => book.id) };
        });
        expect(result.replaced.ok).toBe(false);
        if (result.replaced.ok) return;
        expect(result.replaced.error.code).toBe(expected);
        expect(result.booksInside).toEqual([BOOK_A.id]);
        expect(readLibraryText()).toBe(textBefore);
        expect(listTree(fixture.generationRoot)).toEqual(treeBefore);
        expect(store.list()).toEqual([BOOK_A]);

        // 失敗は 1 回だけ。同じ置き換えを、もう一度すると、成功する
        const retry = await store.transact((transaction) =>
          transaction.replace([...transaction.books, BOOK_B]),
        );
        expect(retry.ok).toBe(true);
        expect(store.list()).toEqual([BOOK_A, BOOK_B]);
        expect(libraryIdsOnDisk()).toEqual([BOOK_A.id, BOOK_B.id]);
      },
    );
  });
});

/** `library.json` に載る本の id（ディスクの状態）。 */
function libraryIdsOnDisk(): string[] {
  const parsed = parseLibraryFile(JSON.parse(readLibraryText()));
  if (!parsed.ok) throw new Error('library.json が読めない');
  return parsed.value.books.map((book) => book.id);
}
