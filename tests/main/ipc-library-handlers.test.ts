import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLibraryHandlers } from '../../src/main/ipc/library-handlers.ts';
import type { AtomicFs } from '../../src/main/storage/atomic-write.ts';
import { parseLibraryFile } from '../../src/main/storage/data-files.ts';
import { createLibraryStore } from '../../src/main/storage/library-store.ts';
import type { LibraryStore } from '../../src/main/storage/library-store.ts';
import { err, ok } from '../../src/shared/result.ts';
import type { Book } from '../../src/shared/types/book.ts';
import type { AppError } from '../../src/shared/types/errors.ts';
import type { BookId, IsoDateTime } from '../../src/shared/types/ids.ts';
import {
  bookOf,
  createFixture,
  errno,
  failingFs,
  listTree,
  sessionFor,
} from './support/library-fixture.ts';
import type { Fixture } from './support/library-fixture.ts';

// `library:load`（詳細設計§6.5「取り込みと蔵書の経路の処理」。M2-08e1）と、`library:markOpened`（M2-10c）。束（`DataSession`）は、
// 試験が差し込む。索引は、本物（`createLibraryStore`）を、一時フォルダの有効世代に置く。
//
// あえてやらなかったこと：
// - 並べ替え（最終閲覧日時の降順など。FR-LIB-03）。並べるのは、画面の側（M3-03）。経路は、索引の並びのまま返す。
// - `library:markOpened` の入力の検証（`bookId`・`at` の形）。受け口（`registerIpc`）の仕事で、tests/unit/ipc-input.test.ts が確かめる。
//   ここへ届くのは、検証ずみの値。
// - 実Electronの呼び出し（画面 → preload → main）。tests/e2e/import-books.spec.ts（`library:load`）と、M2-10d の E2E
//   （`library:markOpened`。再起動をまたぐ保存）が確かめる。

let fixture: Fixture;
let store: LibraryStore;

beforeEach(async () => {
  fixture = await createFixture();
  store = createLibraryStore({
    generationRoot: fixture.generationRoot,
    books: [bookOf('b'), bookOf('a')],
  });
});

afterEach(() => {
  fixture.cleanup();
});

const idOf = (char: string): string => char.repeat(64);

/** 索引 `target` を持つ束を返す処理を作り、`library:load` の処理を取り出す。 */
function loadOf(
  target: LibraryStore,
): () => ReturnType<ReturnType<typeof createLibraryHandlers>['library:load']> {
  const handlers = createLibraryHandlers({ session: () => ok(sessionFor(fixture, target)) });
  return () => handlers['library:load'](undefined);
}

describe('library:load', () => {
  it('使えないとき（データフォルダを開けていない）は、束の失敗を、そのまま返す', async () => {
    const failure: AppError = { code: 'IO', detail: 'DATA_FOLDER_NOT_OPEN' };
    const handlers = createLibraryHandlers({ session: () => err(failure) });

    expect(await handlers['library:load'](undefined)).toStrictEqual(err(failure));
  });

  it('索引の本を、並びのまま返す', async () => {
    const result = await loadOf(store)();

    if (!result.ok) throw new Error('成功のはず');
    expect(result.value.map((book) => book.id)).toEqual([idOf('b'), idOf('a')]);
    expect(result.value).toStrictEqual([...store.list()]);
  });

  it('空の蔵書は、空の配列を返す', async () => {
    const empty = createLibraryStore({ generationRoot: fixture.generationRoot, books: [] });

    expect(await loadOf(empty)()).toStrictEqual(ok([]));
  });

  it('索引が変わったあと（本を足したあと）の呼び出しは、新しい索引を返す（呼ぶたびに読む）', async () => {
    const load = loadOf(store);
    const before = await load();
    if (!before.ok) throw new Error('成功のはず');
    expect(before.value).toHaveLength(2);

    const replaced = await store.transact((transaction) =>
      transaction.replace([...transaction.books, bookOf('c')]),
    );
    expect(replaced.ok).toBe(true);
    const after = await load();

    if (!after.ok) throw new Error('成功のはず');
    expect(after.value.map((book) => book.id)).toEqual([idOf('b'), idOf('a'), idOf('c')]);
  });

  it('返した配列を書き換えても、索引は変わらない', async () => {
    const load = loadOf(store);
    const first = await load();
    if (!first.ok) throw new Error('成功のはず');

    first.value.length = 0;
    first.value.push(bookOf('z'));
    const second = await load();

    if (!second.ok) throw new Error('成功のはず');
    expect(second.value.map((book) => book.id)).toEqual([idOf('b'), idOf('a')]);
    expect(store.list().map((book) => book.id)).toEqual([idOf('b'), idOf('a')]);
  });
});

// ---- library:markOpened（M2-10c）

const AT_OLD = '2026-01-01T00:00:00.000Z' as IsoDateTime;
const AT_B = '2026-06-01T00:00:00.000Z' as IsoDateTime;
const AT_1 = '2026-12-12T09:00:00.000Z' as IsoDateTime;
const AT_2 = '2026-12-12T10:30:00.000Z' as IsoDateTime;

const bookIdOf = (char: string): BookId => char.repeat(64) as BookId;
const libraryPath = (): string => join(fixture.generationRoot, 'library.json');
const textOnDisk = (): string => readFileSync(libraryPath(), 'utf8');

/** `library.json` に載っている本（ディスクの状態）。 */
function booksOnDisk(): readonly Book[] {
  const parsed = parseLibraryFile(JSON.parse(textOnDisk()));
  if (!parsed.ok) throw new Error('library.json が読めない');
  return parsed.value.books;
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

/** 索引 `books` を、メモリにも `library.json` にも持つ索引。`fs` を渡すと、書き込みの失敗を起こせる（準備の書き込みが、1 回目）。 */
async function openLibrary(books: readonly Book[], fs?: AtomicFs): Promise<LibraryStore> {
  const library = createLibraryStore({
    generationRoot: fixture.generationRoot,
    books,
    ...(fs === undefined ? {} : { fs }),
  });
  const written = await library.transact((transaction) => transaction.replace(books));
  if (!written.ok) throw new Error('試験の準備に失敗した：library.json を書けない');
  return library;
}

/** 索引 `target` を持つ束を返す処理で、`library:markOpened` を呼ぶ。 */
function markOpened(
  target: LibraryStore,
  bookId: BookId,
  at: IsoDateTime,
): ReturnType<ReturnType<typeof createLibraryHandlers>['library:markOpened']> {
  const handlers = createLibraryHandlers({ session: () => ok(sessionFor(fixture, target)) });
  return handlers['library:markOpened']({ bookId, at });
}

describe('library:markOpened', () => {
  const BOOK_A = bookOf('a');
  const BOOK_B = bookOf('b', {
    title: '坊っちゃん',
    authors: ['夏目漱石', '別の著者'],
    lastOpenedAt: AT_B,
  });
  const BOOK_C = bookOf('c', { title: '三四郎' });

  /** 索引の中の、その本の `lastOpenedAt`。本がなければ `undefined`。 */
  const lastOpenedOf = (library: LibraryStore, char: string): IsoDateTime | null | undefined =>
    library.list().find((book) => book.id === bookIdOf(char))?.lastOpenedAt;

  it('使えないとき（データフォルダを開けていない）は、束の失敗を、そのまま返し、library.json に触れない', async () => {
    const library = await openLibrary([BOOK_A]);
    const before = textOnDisk();
    const failure: AppError = { code: 'IO', detail: 'DATA_FOLDER_NOT_OPEN' };
    const handlers = createLibraryHandlers({ session: () => err(failure) });

    expect(await handlers['library:markOpened']({ bookId: bookIdOf('a'), at: AT_1 })).toStrictEqual(
      err(failure),
    );

    expect(textOnDisk()).toBe(before);
    expect(library.list()).toEqual([BOOK_A]);
  });

  it('蔵書にない本は、NOT_FOUND（BOOK_NOT_IN_LIBRARY）。索引も library.json も、変わらない', async () => {
    const library = await openLibrary([BOOK_A, BOOK_B]);
    const before = textOnDisk();
    const tree = listTree(fixture.generationRoot);

    expect(await markOpened(library, bookIdOf('z'), AT_1)).toStrictEqual(
      err({ code: 'NOT_FOUND', detail: 'BOOK_NOT_IN_LIBRARY' }),
    );

    expect(textOnDisk()).toBe(before);
    expect(listTree(fixture.generationRoot)).toEqual(tree);
    expect(library.list()).toEqual([BOOK_A, BOOK_B]);
  });

  it('NOT_FOUND の失敗を、受け取った側が書き換えても、次の呼び出しの結果に響かない（呼ぶたびに、新しい失敗を返す）', async () => {
    const library = await openLibrary([BOOK_A]);
    const first = await markOpened(library, bookIdOf('z'), AT_1);
    if (first.ok) throw new Error('NOT_FOUND になるはず');
    first.error.detail = '受け取った側が書き換えた';

    expect(await markOpened(library, bookIdOf('z'), AT_1)).toStrictEqual(
      err({ code: 'NOT_FOUND', detail: 'BOOK_NOT_IN_LIBRARY' }),
    );
  });

  it('その本の lastOpenedAt だけが、at に変わる。ほかの項目・ほかの本・並びは、変わらない（メモリも library.json も）', async () => {
    // 並びは、取り込んだ順（最終閲覧日時の順ではない）
    const library = await openLibrary([BOOK_C, BOOK_A, BOOK_B]);
    const tree = listTree(fixture.generationRoot);

    expect(await markOpened(library, bookIdOf('a'), AT_1)).toStrictEqual(ok(undefined));

    const expected = [BOOK_C, { ...BOOK_A, lastOpenedAt: AT_1 }, BOOK_B];
    expect(library.list()).toEqual(expected);
    expect(booksOnDisk()).toEqual(expected);
    // 一時ファイルが残らない
    expect(listTree(fixture.generationRoot)).toEqual(tree);
  });

  it('すでに値のある本は、新しい at に置き換わる（null → 値 → 別の値）。同じ値の再送は、成功で、結果は同じ。いまより古い at でも、置き換わる', async () => {
    const library = await openLibrary([BOOK_A, BOOK_B]);

    expect(await markOpened(library, bookIdOf('a'), AT_1)).toStrictEqual(ok(undefined));
    expect(lastOpenedOf(library, 'a')).toBe(AT_1);
    expect(await markOpened(library, bookIdOf('a'), AT_2)).toStrictEqual(ok(undefined));
    expect(lastOpenedOf(library, 'a')).toBe(AT_2);

    // 同じ値の再送
    const afterSecond = textOnDisk();
    expect(await markOpened(library, bookIdOf('a'), AT_2)).toStrictEqual(ok(undefined));
    expect(lastOpenedOf(library, 'a')).toBe(AT_2);
    expect(textOnDisk()).toBe(afterSecond);

    // いまより古い値（OS の時計が戻ったときなど）。ほかの本は、そのまま
    expect(await markOpened(library, bookIdOf('a'), AT_OLD)).toStrictEqual(ok(undefined));
    expect(lastOpenedOf(library, 'a')).toBe(AT_OLD);
    expect(lastOpenedOf(library, 'b')).toBe(AT_B);
    expect(booksOnDisk()).toEqual([{ ...BOOK_A, lastOpenedAt: AT_OLD }, BOOK_B]);
  });

  it('取り込み（索引の transact）の途中で呼ぶと、その終わりまで待ち、足された本を残したまま、lastOpenedAt を変える', async () => {
    const library = await openLibrary([BOOK_A]);
    const gate = deferred();
    const importing = library.transact(async (transaction) => {
      await gate.promise;
      return transaction.replace([...transaction.books, BOOK_C]);
    });

    const marking = markOpened(library, bookIdOf('a'), AT_1);
    await settle();
    // 取り込みの終わりを待っている間は、索引は、まだ変わらない
    expect(library.list()).toEqual([BOOK_A]);

    gate.resolve();
    expect((await importing).ok).toBe(true);
    expect(await marking).toStrictEqual(ok(undefined));

    const expected = [{ ...BOOK_A, lastOpenedAt: AT_1 }, BOOK_C];
    expect(library.list()).toEqual(expected);
    expect(booksOnDisk()).toEqual(expected);
  });

  it('削除（索引の transact）の途中で呼ぶと、その終わりまで待ち、削除されたあとの索引で確かめる（NOT_FOUND。削除された本は、戻らない）', async () => {
    const library = await openLibrary([BOOK_A, BOOK_B]);
    const gate = deferred();
    const deleting = library.transact(async (transaction) => {
      await gate.promise;
      return transaction.replace(transaction.books.filter((book) => book.id !== bookIdOf('a')));
    });

    const marking = markOpened(library, bookIdOf('a'), AT_1);
    await settle();
    gate.resolve();
    expect((await deleting).ok).toBe(true);

    expect(await marking).toStrictEqual(err({ code: 'NOT_FOUND', detail: 'BOOK_NOT_IN_LIBRARY' }));
    expect(library.list()).toEqual([BOOK_B]);
    expect(booksOnDisk()).toEqual([BOOK_B]);
  });

  it('2 つの本を同時に呼んでも、両方が変わる（片方が、もう一方を、上書きして消さない）。同じ本を同時に 2 回呼ぶと、あとの at が残る', async () => {
    const library = await openLibrary([BOOK_A, BOOK_B]);

    const results = await Promise.all([
      markOpened(library, bookIdOf('a'), AT_1),
      markOpened(library, bookIdOf('b'), AT_2),
      markOpened(library, bookIdOf('a'), AT_2),
    ]);

    expect(results).toStrictEqual([ok(undefined), ok(undefined), ok(undefined)]);
    const expected = [
      { ...BOOK_A, lastOpenedAt: AT_2 },
      { ...BOOK_B, lastOpenedAt: AT_2 },
    ];
    expect(library.list()).toEqual(expected);
    expect(booksOnDisk()).toEqual(expected);
  });

  it('書き込みに失敗したとき（ENOSPC）は、DISK_FULL。索引も library.json も、変わらない。もう一度呼ぶと、成功する（キューが詰まらない）', async () => {
    // 1 回目の置き換え（準備）は通し、2 回目だけ失敗させる
    const fs = failingFs([
      {
        operation: 'rename',
        match: (path) => path.endsWith('/library.json'),
        nth: 2,
        error: errno('ENOSPC'),
      },
    ]);
    const library = await openLibrary([BOOK_A, BOOK_B], fs);
    const before = textOnDisk();
    const tree = listTree(fixture.generationRoot);

    const failed = await markOpened(library, bookIdOf('a'), AT_1);

    expect(failed.ok).toBe(false);
    if (failed.ok) return;
    expect(failed.error.code).toBe('DISK_FULL');
    expect(library.list()).toEqual([BOOK_A, BOOK_B]);
    expect(textOnDisk()).toBe(before);
    expect(listTree(fixture.generationRoot)).toEqual(tree);

    // 失敗は 1 回だけ。同じ呼び出しを、もう一度すると、成功する
    expect(await markOpened(library, bookIdOf('a'), AT_1)).toStrictEqual(ok(undefined));
    expect(lastOpenedOf(library, 'a')).toBe(AT_1);
    expect(booksOnDisk()).toEqual([{ ...BOOK_A, lastOpenedAt: AT_1 }, BOOK_B]);
  });
});
