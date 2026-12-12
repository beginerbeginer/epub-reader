import { describe, expect, it } from 'vitest';
import { createLibrarySink } from '../../src/renderer/state/library-sink.ts';
import { createLibraryStore } from '../../src/renderer/state/library-store.ts';
import { createStores } from '../../src/renderer/state/stores.ts';
import type { AppError } from '../../src/shared/types/errors.ts';
import type { BookId, IsoDateTime } from '../../src/shared/types/ids.ts';
import type { ImportOutcome } from '../../src/shared/types/import.ts';
import { bookIdOf, makeBook } from './support/memory-fixtures.ts';

// libraryStore の、読み込みの状態と操作・取り込みの状態と操作・最終閲覧日時の操作（詳細設計§11.3）と、LibraryService が
// 書く先（LibrarySink）をつなぐ部品（詳細設計§11.2。読み込みは M3-03b、取り込みは M3-04a、最終閲覧日時は M3-03d）。

const BOOK_A = makeBook(bookIdOf('a'), '吾輩は猫である');
const BOOK_B = makeBook(bookIdOf('b'), '坊っちゃん');
const IO_FAILURE: AppError = { code: 'IO', detail: '蔵書を読めない' };
const NEWER_FORMAT_FAILURE: AppError = {
  code: 'SCHEMA_UNKNOWN',
  detail: '新しい版で保存された蔵書',
};

const progressOf = (...entries: [BookId, number][]): ReadonlyMap<BookId, number> =>
  new Map(entries);

const ADDED_A: ImportOutcome = {
  status: 'imported',
  book: BOOK_A,
  fileName: '吾輩は猫である.epub',
};
const DUPLICATE_B: ImportOutcome = { status: 'duplicate', bookId: BOOK_B.id, fileName: 'b.epub' };
const TOKEN_EXPIRED: AppError = { code: 'VALIDATION', detail: 'TOKEN_EXPIRED' };
const BUSY_FAILURE: AppError = { code: 'BUSY', detail: 'IMPORT_IN_PROGRESS' };
const OPENED_AT = '2026-12-12T03:00:00.000Z' as IsoDateTime;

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
    const importProgress = { current: 2, total: 3 };
    store.setState({ filter: 'ねこ', importing: true, importProgress, lastImport: outcomes });

    store.getState().startLoading();
    store.getState().finishLoading([BOOK_A], progressOf());
    store.getState().failLoading(IO_FAILURE);

    expect(store.getState().filter).toBe('ねこ');
    expect(store.getState().importing).toBe(true);
    expect(store.getState().importProgress).toBe(importProgress);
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

describe('libraryStore：取り込みの状態と操作（M3-04a）', () => {
  it('初期状態は、取り込み中でなく、進み具合も、直近の結果もない', () => {
    const { importing, importProgress, lastImport } = createLibraryStore().getState();

    expect({ importing, importProgress, lastImport }).toStrictEqual({
      importing: false,
      importProgress: null,
      lastImport: null,
    });
  });

  it('startImport は、取り込み中にして、進み具合を 1 冊目（全部の冊数つき）にする', () => {
    const store = createLibraryStore();

    store.getState().startImport(3);

    expect(store.getState().importing).toBe(true);
    expect(store.getState().importProgress).toStrictEqual({ current: 1, total: 3 });
  });

  it('startImport は、前の取り込みの結果（lastImport）を消す', () => {
    const store = createLibraryStore();
    store.getState().startImport(1);
    store.getState().finishImport([ADDED_A]);
    expect(store.getState().lastImport).toStrictEqual([ADDED_A]);

    store.getState().startImport(2);

    expect(store.getState().lastImport).toBeNull();
  });

  it('advanceImport は、進み具合の current だけを替える（total は、そのまま）', () => {
    const store = createLibraryStore();
    store.getState().startImport(3);

    store.getState().advanceImport(2);
    expect(store.getState().importProgress).toStrictEqual({ current: 2, total: 3 });

    store.getState().advanceImport(3);
    expect(store.getState().importProgress).toStrictEqual({ current: 3, total: 3 });
    expect(store.getState().importing).toBe(true);
  });

  it('advanceImport は、取り込み中でなければ（進み具合がなければ）、何もしない', () => {
    const store = createLibraryStore();

    store.getState().advanceImport(2);

    expect(store.getState().importProgress).toBeNull();
    expect(store.getState().importing).toBe(false);
  });

  it('finishImport は、取り込み中を終わらせ、進み具合を消して、結果を入れる', () => {
    const store = createLibraryStore();
    store.getState().startImport(2);
    store.getState().advanceImport(2);
    const outcomes = [ADDED_A, DUPLICATE_B];

    store.getState().finishImport(outcomes);

    expect(store.getState().importing).toBe(false);
    expect(store.getState().importProgress).toBeNull();
    expect(store.getState().lastImport).toBe(outcomes);
  });

  it('finishImport は、結果が 0 件なら、lastImport を null にする（D-01 に出すものがない）', () => {
    const store = createLibraryStore();
    store.getState().startImport(1);

    store.getState().finishImport([]);

    expect(store.getState().lastImport).toBeNull();
    expect(store.getState().importing).toBe(false);
  });

  it('dismissImportResult は、結果（lastImport）を消す（D-01 を閉じる）', () => {
    const store = createLibraryStore();
    store.getState().startImport(2);
    store.getState().finishImport([ADDED_A, DUPLICATE_B]);
    expect(store.getState().lastImport).toStrictEqual([ADDED_A, DUPLICATE_B]);

    store.getState().dismissImportResult();

    expect(store.getState().lastImport).toBeNull();
  });

  it('dismissImportResult は、取り込み中の状態・本・読み込みの状態・絞り込みには、触れない', () => {
    const store = createLibraryStore();
    const progress = progressOf([BOOK_A.id, 0.3]);
    store.getState().finishLoading([BOOK_A], progress);
    store.setState({ filter: 'ねこ' });
    store.getState().startImport(3);
    store.getState().advanceImport(2);
    // 結果（前の取り込みの分）が残っている状態を作る。`startImport` は結果を消すので、あとから入れる：この状態で閉じても、
    // 結果だけが消え、ほかは、そのまま
    store.setState({ lastImport: [ADDED_A] });

    store.getState().dismissImportResult();

    expect(store.getState().lastImport).toBeNull();
    expect(store.getState().importing).toBe(true);
    expect(store.getState().importProgress).toStrictEqual({ current: 2, total: 3 });
    expect(store.getState().books).toStrictEqual([BOOK_A]);
    expect(store.getState().progress).toBe(progress);
    expect(store.getState().status).toBe('ready');
    expect(store.getState().filter).toBe('ねこ');
  });

  it('dismissImportResult は、結果がないとき、状態を変えない（購読している側に、知らせない）', () => {
    const store = createLibraryStore();
    let notified = 0;
    store.subscribe(() => {
      notified += 1;
    });

    store.getState().dismissImportResult();

    expect(notified).toBe(0);
    expect(store.getState().lastImport).toBeNull();
  });

  it('取り込みの操作は、本・進捗・読み込みの状態・失敗・絞り込みには、触れない', () => {
    const store = createLibraryStore();
    const progress = progressOf([BOOK_A.id, 0.3]);
    store.getState().finishLoading([BOOK_A], progress);
    store.getState().failLoading(IO_FAILURE);
    store.setState({ filter: 'ねこ' });

    store.getState().startImport(2);
    store.getState().advanceImport(2);
    store.getState().finishImport([ADDED_A]);

    expect(store.getState().books).toStrictEqual([BOOK_A]);
    expect(store.getState().progress).toBe(progress);
    expect(store.getState().status).toBe('failed');
    expect(store.getState().error).toBe(IO_FAILURE);
    expect(store.getState().filter).toBe('ねこ');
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

describe('createLibrarySink：取り込み（M3-04a）', () => {
  it('importStarted は、取り込み中にして、進み具合を 1 冊目（全部の冊数つき）にする', () => {
    const stores = createStores();

    createLibrarySink(stores).importStarted(3);

    expect(stores.library.getState().importing).toBe(true);
    expect(stores.library.getState().importProgress).toStrictEqual({ current: 1, total: 3 });
  });

  it('importProgress は、進み具合の何冊目かを替える', () => {
    const stores = createStores();
    const sink = createLibrarySink(stores);
    sink.importStarted(3);

    sink.importProgress(2);

    expect(stores.library.getState().importProgress).toStrictEqual({ current: 2, total: 3 });
  });

  it('importFinished は、取り込み中を終わらせ、結果を libraryStore に入れる', () => {
    const stores = createStores();
    const sink = createLibrarySink(stores);
    sink.importStarted(1);
    const outcomes = [ADDED_A];

    sink.importFinished(outcomes);

    expect(stores.library.getState().importing).toBe(false);
    expect(stores.library.getState().importProgress).toBeNull();
    expect(stores.library.getState().lastImport).toBe(outcomes);
  });

  it('importFailed は、取り込みの失敗を、通知帯に出す（id は import-failed。再試行なし、閉じられる）', () => {
    const stores = createStores();

    createLibrarySink(stores).importFailed(TOKEN_EXPIRED);

    expect(stores.ui.getState().notices).toStrictEqual([
      {
        id: 'import-failed',
        code: 'VALIDATION',
        detail: 'TOKEN_EXPIRED',
        retryable: false,
        dismissible: true,
      },
    ]);
  });

  it('importFailed は、理由（detail）がない失敗なら、通知にも detail を入れない', () => {
    const stores = createStores();

    createLibrarySink(stores).importFailed({ code: 'IO' });

    const [notice] = stores.ui.getState().notices;
    expect(notice).toStrictEqual({
      id: 'import-failed',
      code: 'IO',
      retryable: false,
      dismissible: true,
    });
    expect(notice !== undefined && 'detail' in notice).toBe(false);
  });

  it('続けて importFailed しても、通知は 1 件（同じ id なので、置き換わる）', () => {
    const stores = createStores();
    const sink = createLibrarySink(stores);

    sink.importFailed(TOKEN_EXPIRED);
    sink.importFailed(BUSY_FAILURE);

    expect(stores.ui.getState().notices).toStrictEqual([
      {
        id: 'import-failed',
        code: 'BUSY',
        detail: 'IMPORT_IN_PROGRESS',
        retryable: false,
        dismissible: true,
      },
    ]);
  });

  it('importFailed は、libraryStore を変えない（取り込みの失敗は、蔵書の画面の読み込みの失敗ではない）', () => {
    const stores = createStores();
    const sink = createLibrarySink(stores);
    sink.importStarted(2);
    const before = stores.library.getState();

    sink.importFailed(TOKEN_EXPIRED);

    const after = stores.library.getState();
    expect(after.status).toBe(before.status);
    expect(after.error).toBeNull();
    expect(after.importing).toBe(true);
    expect(after.importProgress).toStrictEqual({ current: 1, total: 2 });
  });

  it('ほかの取り込みの書き込み（importStarted・importProgress・importFinished）は、通知帯に出さない', () => {
    const stores = createStores();
    const sink = createLibrarySink(stores);

    sink.importStarted(2);
    sink.importProgress(2);
    sink.importFinished([ADDED_A]);

    expect(stores.ui.getState().notices).toStrictEqual([]);
  });
});

describe('libraryStore：最終閲覧日時（M3-03d）', () => {
  it('markBookOpened は、その本の lastOpenedAt だけを替える（ほかの本は、同じ参照のまま）', () => {
    const store = createLibraryStore();
    store.getState().finishLoading([BOOK_A, BOOK_B], progressOf());

    store.getState().markBookOpened(BOOK_B.id, OPENED_AT);

    const [first, second] = store.getState().books;
    expect(first).toBe(BOOK_A);
    expect(second).toStrictEqual({ ...BOOK_B, lastOpenedAt: OPENED_AT });
    expect(second).not.toBe(BOOK_B);
    expect(BOOK_B.lastOpenedAt, 'もとの本の値は、書き換えない').toBeNull();
  });

  it('markBookOpened は、蔵書（books）以外の状態には、触れない', () => {
    const store = createLibraryStore();
    const progress = progressOf([BOOK_A.id, 0.3]);
    store.getState().finishLoading([BOOK_A, BOOK_B], progress);
    store.getState().failLoading(IO_FAILURE);
    store.setState({ filter: 'ねこ' });
    store.getState().startImport(3);
    store.getState().advanceImport(2);
    store.setState({ lastImport: [ADDED_A] });

    store.getState().markBookOpened(BOOK_A.id, OPENED_AT);

    const state = store.getState();
    expect(state.progress).toBe(progress);
    expect(state.status).toBe('failed');
    expect(state.error).toBe(IO_FAILURE);
    expect(state.filter).toBe('ねこ');
    expect(state.importing).toBe(true);
    expect(state.importProgress).toStrictEqual({ current: 2, total: 3 });
    expect(state.lastImport).toStrictEqual([ADDED_A]);
  });

  it('markBookOpened は、蔵書にない本のとき、状態を変えない（購読している側に、知らせない）', () => {
    const store = createLibraryStore();
    store.getState().finishLoading([BOOK_A], progressOf());
    let notified = 0;
    store.subscribe(() => {
      notified += 1;
    });
    const before = store.getState();

    store.getState().markBookOpened(BOOK_B.id, OPENED_AT);

    expect(notified).toBe(0);
    expect(store.getState()).toBe(before);
  });

  it('markBookOpened は、すでにその日時のとき、状態を変えない（購読している側に、知らせない）', () => {
    const store = createLibraryStore();
    store.getState().finishLoading([{ ...BOOK_A, lastOpenedAt: OPENED_AT }], progressOf());
    let notified = 0;
    store.subscribe(() => {
      notified += 1;
    });
    const before = store.getState();

    store.getState().markBookOpened(BOOK_A.id, OPENED_AT);

    expect(notified).toBe(0);
    expect(store.getState()).toBe(before);
  });
});

describe('createLibrarySink：本を開いたことの記録（M3-03d）', () => {
  it('opened は、蔵書の中のその本の最終閲覧日時を替える。通知帯には出さない', () => {
    const stores = createStores();
    stores.library.getState().finishLoading([BOOK_A, BOOK_B], progressOf());

    createLibrarySink(stores).opened(BOOK_A.id, OPENED_AT);

    expect(stores.library.getState().books.map((book) => book.lastOpenedAt)).toStrictEqual([
      OPENED_AT,
      null,
    ]);
    expect(stores.ui.getState().notices).toStrictEqual([]);
  });

  it('markOpenedFailed は、記録の失敗を、通知帯に出す（id は mark-opened-failed。再試行なし、閉じられる）。libraryStore は変えない', () => {
    const stores = createStores();
    stores.library.getState().finishLoading([BOOK_A], progressOf());
    const before = stores.library.getState();

    createLibrarySink(stores).markOpenedFailed(IO_FAILURE);

    expect(stores.ui.getState().notices).toStrictEqual([
      {
        id: 'mark-opened-failed',
        code: 'IO',
        detail: '蔵書を読めない',
        retryable: false,
        dismissible: true,
      },
    ]);
    expect(stores.library.getState()).toBe(before);
  });

  it('markOpenedFailed は、理由（detail）がない失敗なら、通知にも detail を入れない。続けて呼んでも、通知は 1 件（置き換わる）', () => {
    const stores = createStores();
    const sink = createLibrarySink(stores);

    sink.markOpenedFailed(TOKEN_EXPIRED);
    sink.markOpenedFailed({ code: 'DISK_FULL' });

    const { notices } = stores.ui.getState();
    expect(notices).toStrictEqual([
      { id: 'mark-opened-failed', code: 'DISK_FULL', retryable: false, dismissible: true },
    ]);
    const [notice] = notices;
    expect(notice !== undefined && 'detail' in notice).toBe(false);
  });
});
