import { describe, expect, it } from 'vitest';
import { createLibrarySink } from '../../src/renderer/state/library-sink.ts';
import { createLibraryStore } from '../../src/renderer/state/library-store.ts';
import { createStores } from '../../src/renderer/state/stores.ts';
import type { AppError } from '../../src/shared/types/errors.ts';
import type { BookId } from '../../src/shared/types/ids.ts';
import type { ImportOutcome } from '../../src/shared/types/import.ts';
import { bookIdOf, makeBook } from './support/memory-fixtures.ts';

// libraryStore の、読み込みの状態と操作（詳細設計§11.3）と、LibraryService が書く先（LibrarySink）をつなぐ部品
// （詳細設計§11.2。M3-03b）。

const BOOK_A = makeBook(bookIdOf('a'), '吾輩は猫である');
const BOOK_B = makeBook(bookIdOf('b'), '坊っちゃん');
const IO_FAILURE: AppError = { code: 'IO', detail: '蔵書を読めない' };
const NEWER_FORMAT_FAILURE: AppError = {
  code: 'SCHEMA_UNKNOWN',
  detail: '新しい版で保存された蔵書',
};

const progressOf = (...entries: [BookId, number][]): ReadonlyMap<BookId, number> =>
  new Map(entries);

describe('libraryStore：読み込みの状態', () => {
  it('初期状態は、まだ読み込んでおらず（idle）、失敗もなく、本も進捗も空', () => {
    const { books, progress, status, error } = createLibraryStore().getState();

    expect({ books, progress, status, error }).toStrictEqual({
      books: [],
      progress: new Map(),
      status: 'idle',
      error: null,
    });
  });

  it('startLoading は、読み込み中にして、前の失敗を消す', () => {
    const store = createLibraryStore();
    store.getState().failLoading(IO_FAILURE);

    store.getState().startLoading();

    expect(store.getState().status).toBe('loading');
    expect(store.getState().error).toBeNull();
  });

  it('startLoading は、前の本と進捗を、そのままにする（読み込み直すあいだも、一覧は残る）', () => {
    const store = createLibraryStore();
    const progress = progressOf([BOOK_A.id, 0.3]);
    store.getState().finishLoading([BOOK_A], progress);

    store.getState().startLoading();

    expect(store.getState().books).toStrictEqual([BOOK_A]);
    expect(store.getState().progress).toBe(progress);
  });

  it('finishLoading は、本と進捗を置き換え、読み込めた状態（ready）にする', () => {
    const store = createLibraryStore();
    store.getState().finishLoading([BOOK_A], progressOf([BOOK_A.id, 0.3]));
    const books = [BOOK_B, BOOK_A];
    const progress = progressOf([BOOK_B.id, 0.9]);

    store.getState().finishLoading(books, progress);

    expect(store.getState().books).toBe(books);
    expect(store.getState().progress).toBe(progress);
    expect(store.getState().status).toBe('ready');
  });

  it('finishLoading は、失敗を消す', () => {
    const store = createLibraryStore();
    store.getState().failLoading(IO_FAILURE);

    store.getState().finishLoading([], progressOf());

    expect(store.getState().error).toBeNull();
    expect(store.getState().status).toBe('ready');
  });

  it('failLoading は、読み込めなかった状態（failed）にして、失敗を入れる（版が新しい失敗も、そのまま）', () => {
    const store = createLibraryStore();

    store.getState().failLoading(IO_FAILURE);
    expect(store.getState().status).toBe('failed');
    expect(store.getState().error).toBe(IO_FAILURE);

    store.getState().failLoading(NEWER_FORMAT_FAILURE);
    expect(store.getState().error).toBe(NEWER_FORMAT_FAILURE);
  });

  it('failLoading は、前に読み込んだ本と進捗を、消さない', () => {
    const store = createLibraryStore();
    const progress = progressOf([BOOK_A.id, 0.3]);
    store.getState().finishLoading([BOOK_A], progress);

    store.getState().failLoading(IO_FAILURE);

    expect(store.getState().books).toStrictEqual([BOOK_A]);
    expect(store.getState().progress).toBe(progress);
  });

  it('読み込みの操作は、絞り込み・取り込み中・直近の取り込みの結果には、触れない', () => {
    const store = createLibraryStore();
    const outcomes: ImportOutcome[] = [];
    store.setState({ filter: 'ねこ', importing: true, lastImport: outcomes });

    store.getState().startLoading();
    store.getState().finishLoading([BOOK_A], progressOf());
    store.getState().failLoading(IO_FAILURE);

    expect(store.getState().filter).toBe('ねこ');
    expect(store.getState().importing).toBe(true);
    expect(store.getState().lastImport).toBe(outcomes);
  });

  it('ストアごとに、状態は別（片方の読み込みが、もう片方に伝わらない）', () => {
    const first = createLibraryStore();
    const second = createLibraryStore();

    first.getState().finishLoading([BOOK_A], progressOf([BOOK_A.id, 0.3]));

    expect(second.getState().books).toStrictEqual([]);
    expect(second.getState().status).toBe('idle');
  });
});

describe('createLibrarySink：libraryStore へのつなぎ', () => {
  it('loading は、読み込み中にする', () => {
    const stores = createStores();

    createLibrarySink(stores).loading();

    expect(stores.library.getState().status).toBe('loading');
  });

  it('loaded は、本と進捗を、そのまま libraryStore に入れて、読み込めた状態にする', () => {
    const stores = createStores();
    const books = [BOOK_B, BOOK_A];
    const progress = progressOf([BOOK_A.id, 0.5]);

    createLibrarySink(stores).loaded(books, progress);

    expect(stores.library.getState().books).toBe(books);
    expect(stores.library.getState().progress).toBe(progress);
    expect(stores.library.getState().status).toBe('ready');
  });

  it('loadFailed は、失敗を libraryStore に入れて、読み込めなかった状態にする', () => {
    const stores = createStores();

    createLibrarySink(stores).loadFailed(NEWER_FORMAT_FAILURE);

    expect(stores.library.getState().status).toBe('failed');
    expect(stores.library.getState().error).toBe(NEWER_FORMAT_FAILURE);
  });

  it('読み込みの失敗を、通知帯（uiStore）には出さない。書くのは libraryStore だけ', () => {
    const stores = createStores();
    const sink = createLibrarySink(stores);

    sink.loading();
    sink.loadFailed(IO_FAILURE);

    expect(stores.ui.getState().notices).toStrictEqual([]);
    expect(stores.ui.getState().screen).toBe('library');
    expect(stores.reader.getState().book).toBeNull();
  });
});
