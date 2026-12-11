import { describe, expect, it } from 'vitest';
import type { StoragePort } from '../../src/renderer/application/ports/storage-port.ts';
import { createLibraryService } from '../../src/renderer/application/services/library-service.ts';
import type { LibrarySink } from '../../src/renderer/application/services/library-service.ts';
import { SCHEMA_VERSION } from '../../src/shared/constants.ts';
import { err, ok } from '../../src/shared/result.ts';
import type { Result } from '../../src/shared/result.ts';
import type { Book } from '../../src/shared/types/book.ts';
import type { AppError } from '../../src/shared/types/errors.ts';
import type { BookId } from '../../src/shared/types/ids.ts';
import type { BookUserData } from '../../src/shared/types/user-data.ts';
import { bookIdOf, makeBook, makePosition } from './support/memory-fixtures.ts';

// 蔵書の窓口（LibraryService。詳細設計§11.2「LibraryService の作り」。M3-03b）。
// 保存先は、使う 2 つの関数（loadLibrary・loadUserData）だけの作り物。結果と、返す時機を、試験が決める。
// 画面の状態の書き込み先（LibrarySink）は、呼ばれたことを順に記録するだけの作り物にする。

const BOOK_A = makeBook(bookIdOf('a'), '吾輩は猫である');
const BOOK_B = makeBook(bookIdOf('b'), '坊っちゃん');
const BOOK_C = makeBook(bookIdOf('c'), 'こころ');

const IO_FAILURE: AppError = { code: 'IO', detail: '蔵書を読めない' };
const NEWER_FORMAT_FAILURE: AppError = {
  code: 'SCHEMA_UNKNOWN',
  detail: '新しい版で保存された蔵書',
};

/** 読書位置の進捗。`null` は、読書位置なし（まだ読み始めていない本）。 */
const userDataOf = (bookId: BookId, progress: number | null): BookUserData => ({
  schemaVersion: SCHEMA_VERSION,
  bookId,
  position: progress === null ? null : makePosition('/6/8!/4/2/1:0', progress),
  bookmarks: [],
  highlights: [],
});

type Eventually<T> = T | Promise<T>;
type LibraryResult = Result<Book[], AppError>;
type UserDataResult = Result<BookUserData, AppError>;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolveFn: ((value: T) => void) | undefined;
  const promise = new Promise<T>((resolve) => {
    resolveFn = resolve;
  });
  return {
    promise,
    resolve: (value) => {
      resolveFn?.(value);
    },
  };
}

/**
 * 待っている処理が、すべて進むのを待つ。この試験の処理は、Promise だけでタイマーを使わないので、
 * タイマーを1つ挟めば、Promise の続きは、すべて終わっている。「まだ進んでいないこと」を確かめるために使う。
 */
const settled = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

interface FakeStorageSetup {
  /** `loadLibrary` の結果。呼ばれた順に、先頭から使う。 */
  libraries: Eventually<LibraryResult>[];
  /** 本ごとの読書データの結果。なければ、読書位置なし。 */
  userData?: Map<BookId, Eventually<UserDataResult>>;
}

interface FakeStorage {
  storage: Pick<StoragePort, 'loadLibrary' | 'loadUserData'>;
  /** `loadUserData` が呼ばれた、本の ID（呼ばれた順）。 */
  userDataCalls: BookId[];
  /** `loadLibrary` が呼ばれた回数。 */
  libraryCalls: () => number;
}

function fakeStorage(setup: FakeStorageSetup): FakeStorage {
  const queue = [...setup.libraries];
  const userDataCalls: BookId[] = [];
  let libraryCalls = 0;
  return {
    userDataCalls,
    libraryCalls: () => libraryCalls,
    storage: {
      loadLibrary: () => {
        libraryCalls += 1;
        const next = queue.shift();
        if (next === undefined) throw new Error('loadLibrary が、用意した結果より多く呼ばれた');
        return Promise.resolve(next);
      },
      loadUserData: (bookId) => {
        userDataCalls.push(bookId);
        return Promise.resolve(setup.userData?.get(bookId) ?? ok(userDataOf(bookId, null)));
      },
    },
  };
}

type SinkCall =
  | { name: 'loading' }
  | { name: 'loaded'; books: Book[]; progress: ReadonlyMap<BookId, number> }
  | { name: 'loadFailed'; error: AppError };

function recordingSink(): { sink: LibrarySink; calls: SinkCall[]; names: () => string[] } {
  const calls: SinkCall[] = [];
  return {
    calls,
    names: () => calls.map((call) => call.name),
    sink: {
      loading: () => {
        calls.push({ name: 'loading' });
      },
      loaded: (books, progress) => {
        calls.push({ name: 'loaded', books, progress });
      },
      loadFailed: (error) => {
        calls.push({ name: 'loadFailed', error });
      },
    },
  };
}

/** 保存先と書き込み先を作り、窓口を組み立てる。 */
function setUp(setup: FakeStorageSetup) {
  const recorded = recordingSink();
  const fake = fakeStorage(setup);
  const service = createLibraryService({ storage: fake.storage, sink: recorded.sink });
  return { service, ...recorded, ...fake };
}

/** `loaded` の呼び出しを取り出す。なければ、試験を落とす。 */
const loadedCall = (calls: SinkCall[]): Extract<SinkCall, { name: 'loaded' }> => {
  const found = calls.find((call) => call.name === 'loaded');
  if (found?.name !== 'loaded') throw new Error('loaded が呼ばれていない');
  return found;
};

describe('LibraryService.load：成功', () => {
  it('呼ばれたらすぐ（保存先の返事を待たずに）loading を呼び、読み込めたら loaded を呼ぶ', async () => {
    const gate = deferred<LibraryResult>();
    const { service, names } = setUp({ libraries: [gate.promise] });

    const loading = service.load();
    expect(names()).toStrictEqual(['loading']);

    gate.resolve(ok([BOOK_A]));
    await loading;
    expect(names()).toStrictEqual(['loading', 'loaded']);
  });

  it('loaded に渡す本は、loadLibrary が返した順のまま', async () => {
    const { service, calls } = setUp({ libraries: [ok([BOOK_C, BOOK_A, BOOK_B])] });

    await service.load();

    expect(loadedCall(calls).books).toStrictEqual([BOOK_C, BOOK_A, BOOK_B]);
  });

  it('読書位置のある本だけが進捗になる（進捗 0 の本も、進捗）', async () => {
    const { service, calls } = setUp({
      libraries: [ok([BOOK_A, BOOK_B, BOOK_C])],
      userData: new Map([
        [BOOK_A.id, ok(userDataOf(BOOK_A.id, 0.35))],
        [BOOK_B.id, ok(userDataOf(BOOK_B.id, 0))],
        [BOOK_C.id, ok(userDataOf(BOOK_C.id, 1))],
      ]),
    });

    await service.load();

    expect(loadedCall(calls).progress).toStrictEqual(
      new Map([
        [BOOK_A.id, 0.35],
        [BOOK_B.id, 0],
        [BOOK_C.id, 1],
      ]),
    );
  });

  it('読書位置のない本（position が null）は、進捗に入らない', async () => {
    const { service, calls } = setUp({
      libraries: [ok([BOOK_A, BOOK_B])],
      userData: new Map([[BOOK_A.id, ok(userDataOf(BOOK_A.id, 0.5))]]),
    });

    await service.load();

    const { progress } = loadedCall(calls);
    expect(progress.has(BOOK_B.id)).toBe(false);
    expect([...progress.keys()]).toStrictEqual([BOOK_A.id]);
  });

  it('loadUserData は、本ごとに、その本の ID で、1 回ずつ呼ぶ', async () => {
    const { service, userDataCalls } = setUp({ libraries: [ok([BOOK_A, BOOK_B, BOOK_C])] });

    await service.load();

    expect([...userDataCalls].sort()).toStrictEqual([BOOK_A.id, BOOK_B.id, BOOK_C.id].sort());
  });

  it('読書データは、先の本の返事を待たずに、すべての本について頼む（並行）', async () => {
    const first = deferred<UserDataResult>();
    const { service, userDataCalls } = setUp({
      libraries: [ok([BOOK_A, BOOK_B, BOOK_C])],
      userData: new Map<BookId, Eventually<UserDataResult>>([[BOOK_A.id, first.promise]]),
    });

    const loading = service.load();
    await settled();

    expect(userDataCalls).toStrictEqual([BOOK_A.id, BOOK_B.id, BOOK_C.id]);
    first.resolve(ok(userDataOf(BOOK_A.id, 0.1)));
    await loading;
  });

  it('成功は、loadLibrary が返した本の配列を返す', async () => {
    const { service } = setUp({ libraries: [ok([BOOK_B, BOOK_A])] });

    const result = await service.load();

    expect(result).toStrictEqual(ok([BOOK_B, BOOK_A]));
  });

  it('蔵書が空なら、空の本と空の進捗で loaded を呼び、loadUserData は呼ばない', async () => {
    const { service, calls, userDataCalls } = setUp({ libraries: [ok([])] });

    const result = await service.load();

    expect(result).toStrictEqual(ok([]));
    expect(calls).toStrictEqual([
      { name: 'loading' },
      { name: 'loaded', books: [], progress: new Map() },
    ]);
    expect(userDataCalls).toStrictEqual([]);
  });
});

describe('LibraryService.load：蔵書を読み込めないとき', () => {
  it('loading のあと、loadFailed を（保存先が返した失敗のまま）呼び、loaded は呼ばない', async () => {
    const { service, calls } = setUp({ libraries: [err(IO_FAILURE)] });

    await service.load();

    expect(calls).toStrictEqual([{ name: 'loading' }, { name: 'loadFailed', error: IO_FAILURE }]);
  });

  it('同じ失敗を返す。保存形式の版が新しい失敗（SCHEMA_UNKNOWN）も、種類を変えない', async () => {
    const io = setUp({ libraries: [err(IO_FAILURE)] });
    const newer = setUp({ libraries: [err(NEWER_FORMAT_FAILURE)] });

    expect(await io.service.load()).toStrictEqual(err(IO_FAILURE));
    expect(await newer.service.load()).toStrictEqual(err(NEWER_FORMAT_FAILURE));
    expect(newer.calls).toStrictEqual([
      { name: 'loading' },
      { name: 'loadFailed', error: NEWER_FORMAT_FAILURE },
    ]);
  });

  it('蔵書を読めなければ、読書データは読まない', async () => {
    const { service, userDataCalls } = setUp({ libraries: [err(IO_FAILURE)] });

    await service.load();

    expect(userDataCalls).toStrictEqual([]);
  });

  it('失敗のあとに、もう一度呼ぶと、読み込める（再試行）', async () => {
    const { service, calls, libraryCalls } = setUp({
      libraries: [err(IO_FAILURE), ok([BOOK_A])],
    });

    const first = await service.load();
    const second = await service.load();

    expect(first).toStrictEqual(err(IO_FAILURE));
    expect(second).toStrictEqual(ok([BOOK_A]));
    expect(libraryCalls()).toBe(2);
    expect(calls.map((call) => call.name)).toStrictEqual([
      'loading',
      'loadFailed',
      'loading',
      'loaded',
    ]);
  });
});

describe('LibraryService.load：1 冊の読書データを読めないとき', () => {
  it('その本だけ進捗がなく、ほかの本の進捗は入り、loaded が呼ばれ、成功が返る', async () => {
    const { service, calls } = setUp({
      libraries: [ok([BOOK_A, BOOK_B, BOOK_C])],
      userData: new Map<BookId, UserDataResult>([
        [BOOK_A.id, ok(userDataOf(BOOK_A.id, 0.2))],
        [BOOK_B.id, err(IO_FAILURE)],
        [BOOK_C.id, ok(userDataOf(BOOK_C.id, 0.9))],
      ]),
    });

    const result = await service.load();

    expect(result).toStrictEqual(ok([BOOK_A, BOOK_B, BOOK_C]));
    expect(calls.map((call) => call.name)).toStrictEqual(['loading', 'loaded']);
    expect(loadedCall(calls).progress).toStrictEqual(
      new Map([
        [BOOK_A.id, 0.2],
        [BOOK_C.id, 0.9],
      ]),
    );
  });

  it('全部の読書データを読めなくても、蔵書は読み込めた（進捗は空）', async () => {
    const { service, calls } = setUp({
      libraries: [ok([BOOK_A, BOOK_B])],
      userData: new Map<BookId, UserDataResult>([
        [BOOK_A.id, err(IO_FAILURE)],
        [BOOK_B.id, err(NEWER_FORMAT_FAILURE)],
      ]),
    });

    const result = await service.load();

    expect(result).toStrictEqual(ok([BOOK_A, BOOK_B]));
    expect(loadedCall(calls).progress).toStrictEqual(new Map());
  });
});

describe('LibraryService.load：読み込みが重なったとき', () => {
  it('先に始めた load があとから終わっても、書き込み先は呼ばない（新しい結果を、古い結果で上書きしない）', async () => {
    const older = deferred<LibraryResult>();
    const newer = deferred<LibraryResult>();
    const { service, calls, names } = setUp({ libraries: [older.promise, newer.promise] });

    const first = service.load();
    const second = service.load();
    newer.resolve(ok([BOOK_B]));
    await second;
    older.resolve(ok([BOOK_A]));
    await first;

    expect(names()).toStrictEqual(['loading', 'loading', 'loaded']);
    expect(loadedCall(calls).books).toStrictEqual([BOOK_B]);
  });

  it('先に始めた load が先に終わっても、新しい load が始まっていれば、書き込み先は呼ばない', async () => {
    const older = deferred<LibraryResult>();
    const newer = deferred<LibraryResult>();
    const { service, calls, names } = setUp({ libraries: [older.promise, newer.promise] });

    const first = service.load();
    const second = service.load();
    older.resolve(ok([BOOK_A]));
    await first;
    expect(names()).toStrictEqual(['loading', 'loading']);
    newer.resolve(ok([BOOK_B]));
    await second;

    expect(names()).toStrictEqual(['loading', 'loading', 'loaded']);
    expect(loadedCall(calls).books).toStrictEqual([BOOK_B]);
  });

  it('先に始めた load が、読書データの返事を待っている間に、新しい load が始まっても、書き込み先は呼ばない', async () => {
    const pending = deferred<UserDataResult>();
    const { service, calls, names, userDataCalls } = setUp({
      libraries: [ok([BOOK_A]), ok([BOOK_B])],
      userData: new Map<BookId, Eventually<UserDataResult>>([
        [BOOK_A.id, pending.promise],
        [BOOK_B.id, ok(userDataOf(BOOK_B.id, 0.4))],
      ]),
    });

    const first = service.load();
    await settled();
    expect(userDataCalls).toStrictEqual([BOOK_A.id]);
    const second = service.load();
    await second;
    pending.resolve(ok(userDataOf(BOOK_A.id, 0.8)));
    await first;

    expect(names()).toStrictEqual(['loading', 'loading', 'loaded']);
    expect(loadedCall(calls).books).toStrictEqual([BOOK_B]);
    expect(loadedCall(calls).progress).toStrictEqual(new Map([[BOOK_B.id, 0.4]]));
  });

  it('先に始めた load の失敗も、新しい load が始まっていれば、書き込み先に伝えない', async () => {
    const older = deferred<LibraryResult>();
    const newer = deferred<LibraryResult>();
    const { service, names } = setUp({ libraries: [older.promise, newer.promise] });

    const first = service.load();
    const second = service.load();
    newer.resolve(ok([BOOK_B]));
    await second;
    older.resolve(err(IO_FAILURE));
    await first;

    expect(names()).toStrictEqual(['loading', 'loading', 'loaded']);
  });

  it('新しい load の失敗は、古い load の成功で、上書きしない', async () => {
    const older = deferred<LibraryResult>();
    const newer = deferred<LibraryResult>();
    const { service, calls, names } = setUp({ libraries: [older.promise, newer.promise] });

    const first = service.load();
    const second = service.load();
    newer.resolve(err(IO_FAILURE));
    await second;
    older.resolve(ok([BOOK_A]));
    await first;

    expect(names()).toStrictEqual(['loading', 'loading', 'loadFailed']);
    expect(calls[2]).toStrictEqual({ name: 'loadFailed', error: IO_FAILURE });
  });

  it('書き込み先を呼ばなかった古い load も、自分の結果を返す（成功も失敗も）', async () => {
    const older = deferred<LibraryResult>();
    const newer = deferred<LibraryResult>();
    const { service } = setUp({ libraries: [older.promise, newer.promise] });
    const olderOk = service.load();
    const newerOk = service.load();
    newer.resolve(ok([BOOK_B]));
    older.resolve(ok([BOOK_A]));

    expect(await olderOk).toStrictEqual(ok([BOOK_A]));
    expect(await newerOk).toStrictEqual(ok([BOOK_B]));

    const failing = deferred<LibraryResult>();
    const latest = deferred<LibraryResult>();
    const other = setUp({ libraries: [failing.promise, latest.promise] });
    const olderFailed = other.service.load();
    const latestOk = other.service.load();
    latest.resolve(ok([]));
    failing.resolve(err(IO_FAILURE));

    expect(await olderFailed).toStrictEqual(err(IO_FAILURE));
    expect(await latestOk).toStrictEqual(ok([]));
  });

  it('前の load が終わってから呼べば、そのつど loading → loaded になる', async () => {
    const { service, names } = setUp({ libraries: [ok([BOOK_A]), ok([BOOK_A, BOOK_B])] });

    await service.load();
    await service.load();

    expect(names()).toStrictEqual(['loading', 'loaded', 'loading', 'loaded']);
  });
});
