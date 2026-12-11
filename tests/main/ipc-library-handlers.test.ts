import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLibraryHandlers } from '../../src/main/ipc/library-handlers.ts';
import { createLibraryStore } from '../../src/main/storage/library-store.ts';
import type { LibraryStore } from '../../src/main/storage/library-store.ts';
import { err, ok } from '../../src/shared/result.ts';
import type { AppError } from '../../src/shared/types/errors.ts';
import { bookOf, createFixture } from './support/library-fixture.ts';
import type { Fixture } from './support/library-fixture.ts';

// `library:load`（詳細設計§6.5「取り込みと蔵書の経路の処理」。M2-08e1）。束（`DataSession`）は、試験が差し込む。
// 索引は、本物（`createLibraryStore`）を、一時フォルダの有効世代に置く。
//
// あえてやらなかったこと：
// - 並べ替え（最終閲覧日時の降順など。FR-LIB-03）。並べるのは、画面の側（M3-03）。経路は、索引の並びのまま返す。
// - 実Electronの呼び出し（画面 → preload → main）。tests/e2e/import-books.spec.ts が確かめる。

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
  const handlers = createLibraryHandlers({
    session: () =>
      ok({ generationRoot: fixture.generationRoot, workDir: fixture.workDir, store: target }),
  });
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
