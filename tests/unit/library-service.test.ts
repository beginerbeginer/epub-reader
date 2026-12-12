import { describe, expect, it } from 'vitest';
import type { FilePort } from '../../src/renderer/application/ports/file-port.ts';
import type { StoragePort } from '../../src/renderer/application/ports/storage-port.ts';
import { createLibraryService } from '../../src/renderer/application/services/library-service.ts';
import type { LibrarySink } from '../../src/renderer/application/services/library-service.ts';
import { SCHEMA_VERSION } from '../../src/shared/constants.ts';
import { err, ok } from '../../src/shared/result.ts';
import type { Result } from '../../src/shared/result.ts';
import type { Book } from '../../src/shared/types/book.ts';
import type { AppError } from '../../src/shared/types/errors.ts';
import type { BookId, IsoDateTime } from '../../src/shared/types/ids.ts';
import type { ImportOutcome, ImportSource } from '../../src/shared/types/import.ts';
import type { BookUserData } from '../../src/shared/types/user-data.ts';
import { bookIdOf, makeBook, makePosition } from './support/memory-fixtures.ts';

// 蔵書の窓口（LibraryService。詳細設計§11.2「LibraryService の作り」。読み込みは M3-03b、取り込みは M3-04a、本を開いた
// ことの記録は M3-03d）。
// 保存先は、使う 4 つの関数（loadLibrary・loadUserData・importBooks・markOpened）だけの作り物、ファイルの選択は、2 つの
// 関数（pickEpubs・fromDroppedFiles）だけの作り物。結果と、返す時機を、試験が決める。時計も、作り物（呼ばれた回数を数える）。
// 画面の状態の書き込み先（LibrarySink）は、呼ばれたことを順に記録するだけの作り物にする。保存先・ファイルの選択・書き込み先の
// 呼び出しは、1 つの記録（events）にも順に残す（「次の本を始める前に、進み具合を知らせた」のような、順序を確かめるため）。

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

type ImportResult = Result<ImportOutcome[], AppError>;

interface FakeStorageSetup {
  /** `loadLibrary` の結果。呼ばれた順に、先頭から使う。 */
  libraries: Eventually<LibraryResult>[];
  /** 本ごとの読書データの結果。なければ、読書位置なし。 */
  userData?: Map<BookId, Eventually<UserDataResult>>;
  /** `importBooks` が 1 つの識別子について返す結果（または、投げる例外）。なければ、試験を落とす。 */
  importBook?: (source: ImportSource) => Eventually<ImportResult>;
  /** `markOpened` が返す結果。なければ、呼ばれたときに、試験を落とす。 */
  markOpened?: (bookId: BookId, at: IsoDateTime) => Eventually<Result<void, AppError>>;
}

interface FakeStorage {
  storage: Pick<StoragePort, 'loadLibrary' | 'loadUserData' | 'importBooks' | 'markOpened'>;
  /** `markOpened` に渡された、本の ID と日時（呼ばれた順）。 */
  markOpenedCalls: { bookId: BookId; at: IsoDateTime }[];
  /** `loadUserData` が呼ばれた、本の ID（呼ばれた順）。 */
  userDataCalls: BookId[];
  /** `loadLibrary` が呼ばれた回数。 */
  libraryCalls: () => number;
  /** `importBooks` に渡された識別子の並び（呼ばれた順）。 */
  importCalls: ImportSource[][];
}

function fakeStorage(setup: FakeStorageSetup, events: string[]): FakeStorage {
  const queue = [...setup.libraries];
  const userDataCalls: BookId[] = [];
  const importCalls: ImportSource[][] = [];
  const markOpenedCalls: { bookId: BookId; at: IsoDateTime }[] = [];
  let libraryCalls = 0;
  return {
    userDataCalls,
    importCalls,
    markOpenedCalls,
    libraryCalls: () => libraryCalls,
    storage: {
      loadLibrary: () => {
        libraryCalls += 1;
        events.push('storage:loadLibrary');
        const next = queue.shift();
        if (next === undefined) throw new Error('loadLibrary が、用意した結果より多く呼ばれた');
        return Promise.resolve(next);
      },
      loadUserData: (bookId) => {
        userDataCalls.push(bookId);
        return Promise.resolve(setup.userData?.get(bookId) ?? ok(userDataOf(bookId, null)));
      },
      importBooks: (sources) => {
        importCalls.push([...sources]);
        events.push(`storage:importBooks(${sources.map((source) => source.token).join(',')})`);
        const [first] = sources;
        if (setup.importBook === undefined || first === undefined) {
          throw new Error('importBooks が、用意していない呼び方をされた');
        }
        return Promise.resolve(setup.importBook(first));
      },
      markOpened: (bookId, at) => {
        markOpenedCalls.push({ bookId, at });
        events.push('storage:markOpened');
        if (setup.markOpened === undefined) {
          throw new Error('markOpened が、用意していないのに呼ばれた');
        }
        return Promise.resolve(setup.markOpened(bookId, at));
      },
    },
  };
}

interface FakeFileSetup {
  /** `pickEpubs` の結果。 */
  picked?: Eventually<Result<ImportSource[], AppError>>;
  /** `fromDroppedFiles` の結果。 */
  dropped?: Eventually<Result<ImportSource[], AppError>>;
}

interface FakeFile {
  file: Pick<FilePort, 'pickEpubs' | 'fromDroppedFiles'>;
  /** `pickEpubs` が呼ばれた回数。 */
  pickCalls: () => number;
  /** `fromDroppedFiles` に渡された File の並び（呼ばれた順）。 */
  droppedCalls: File[][];
}

function fakeFile(setup: FakeFileSetup, events: string[]): FakeFile {
  const droppedCalls: File[][] = [];
  let pickCalls = 0;
  return {
    droppedCalls,
    pickCalls: () => pickCalls,
    file: {
      pickEpubs: () => {
        pickCalls += 1;
        events.push('file:pickEpubs');
        if (setup.picked === undefined) throw new Error('pickEpubs が、用意していないのに呼ばれた');
        return Promise.resolve(setup.picked);
      },
      fromDroppedFiles: (files) => {
        droppedCalls.push(files);
        events.push('file:fromDroppedFiles');
        if (setup.dropped === undefined) {
          throw new Error('fromDroppedFiles が、用意していないのに呼ばれた');
        }
        return Promise.resolve(setup.dropped);
      },
    },
  };
}

type SinkCall =
  | { name: 'loading' }
  | { name: 'loaded'; books: Book[]; progress: ReadonlyMap<BookId, number> }
  | { name: 'loadFailed'; error: AppError }
  | { name: 'importStarted'; total: number }
  | { name: 'importProgress'; current: number }
  | { name: 'importFinished'; outcomes: ImportOutcome[] }
  | { name: 'importFailed'; error: AppError }
  | { name: 'opened'; bookId: BookId; at: IsoDateTime }
  | { name: 'markOpenedFailed'; error: AppError };

function recordingSink(events: string[]): {
  sink: LibrarySink;
  calls: SinkCall[];
  names: () => string[];
} {
  const calls: SinkCall[] = [];
  const record = (call: SinkCall, label: string = call.name): void => {
    calls.push(call);
    events.push(`sink:${label}`);
  };
  return {
    calls,
    names: () => calls.map((call) => call.name),
    sink: {
      loading: () => {
        record({ name: 'loading' });
      },
      loaded: (books, progress) => {
        record({ name: 'loaded', books, progress });
      },
      loadFailed: (error) => {
        record({ name: 'loadFailed', error });
      },
      importStarted: (total) => {
        record({ name: 'importStarted', total }, `importStarted(${String(total)})`);
      },
      importProgress: (current) => {
        record({ name: 'importProgress', current }, `importProgress(${String(current)})`);
      },
      importFinished: (outcomes) => {
        record({ name: 'importFinished', outcomes });
      },
      importFailed: (error) => {
        record({ name: 'importFailed', error }, `importFailed(${error.code})`);
      },
      opened: (bookId, at) => {
        record({ name: 'opened', bookId, at });
      },
      markOpenedFailed: (error) => {
        record({ name: 'markOpenedFailed', error }, `markOpenedFailed(${error.code})`);
      },
    },
  };
}

interface FakeClockSetup {
  /** `clock()` が返す日時。呼ばれた順に、先頭から使う。使い切ったら、最後の値を返し続ける。なければ、`NOW_1`。 */
  times?: IsoDateTime[];
}

const NOW_1 = '2026-12-12T03:00:00.000Z' as IsoDateTime;
const NOW_2 = '2026-12-12T04:30:00.000Z' as IsoDateTime;

/** 保存先とファイルの選択と書き込み先と時計を作り、窓口を組み立てる。 */
function setUp(setup: FakeStorageSetup & FakeFileSetup & FakeClockSetup) {
  const events: string[] = [];
  const recorded = recordingSink(events);
  const fake = fakeStorage(setup, events);
  const files = fakeFile(setup, events);
  const times = setup.times ?? [NOW_1];
  let clockCalls = 0;
  const service = createLibraryService({
    storage: fake.storage,
    file: files.file,
    sink: recorded.sink,
    clock: () => {
      const at = times[Math.min(clockCalls, times.length - 1)];
      clockCalls += 1;
      if (at === undefined) throw new Error('時計の日時が、用意されていない');
      return at;
    },
  });
  return {
    service,
    events,
    ...recorded,
    ...fake,
    pickCalls: files.pickCalls,
    droppedCalls: files.droppedCalls,
    clockCalls: () => clockCalls,
  };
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

// ---- 取り込み（M3-04a） ----

const BOOK_D = makeBook(bookIdOf('d'), '三四郎');
const sourceOf = (token: string): ImportSource => ({ kind: 'token', token });
const SOURCE_1 = sourceOf('token-1');
const SOURCE_2 = sourceOf('token-2');
const SOURCE_3 = sourceOf('token-3');

const importedOutcome = (book: Book): ImportOutcome => ({
  status: 'imported',
  book,
  fileName: `${book.title}.epub`,
});
const ADDED_A = importedOutcome(BOOK_A);
const ADDED_B = importedOutcome(BOOK_B);
const ADDED_C = importedOutcome(BOOK_C);
const DUPLICATE_D: ImportOutcome = { status: 'duplicate', bookId: BOOK_D.id, fileName: 'd.epub' };
const REJECTED_TEXT: ImportOutcome = { status: 'rejected', reason: 'NOT_EPUB', fileName: 'e.txt' };

const TOKEN_EXPIRED: AppError = { code: 'VALIDATION', detail: 'TOKEN_EXPIRED' };
const BUSY_FAILURE: AppError = { code: 'BUSY', detail: 'IMPORT_IN_PROGRESS' };
const CANCELLED: AppError = { code: 'CANCELLED' };

/** 識別子ごとの `importBooks` の結果（1 冊ずつ）。 */
const importsOf = (
  entries: readonly (readonly [ImportSource, Eventually<ImportResult>])[],
): ((source: ImportSource) => Eventually<ImportResult>) => {
  const table = new Map<string, Eventually<ImportResult>>(
    entries.map(([source, result]) => [source.token, result] as const),
  );
  return (source) => {
    const found = table.get(source.token);
    if (found === undefined) throw new Error(`用意していない識別子：${source.token}`);
    return found;
  };
};

/** `importFinished` の呼び出しを取り出す。なければ、試験を落とす。 */
const finishedCall = (calls: SinkCall[]): Extract<SinkCall, { name: 'importFinished' }> => {
  const found = calls.find((call) => call.name === 'importFinished');
  if (found?.name !== 'importFinished') throw new Error('importFinished が呼ばれていない');
  return found;
};

describe('LibraryService.import：成功', () => {
  it('始める前に importStarted（全部の冊数）、1 冊ずつ importBooks、読み直して、最後に importFinished、の順', async () => {
    const { service, events } = setUp({
      libraries: [ok([BOOK_A])],
      importBook: importsOf([[SOURCE_1, ok([ADDED_A])]]),
    });

    await service.import([SOURCE_1]);

    expect(events).toStrictEqual([
      'sink:importStarted(1)',
      'storage:importBooks(token-1)',
      'sink:loading',
      'storage:loadLibrary',
      'sink:loaded',
      'sink:importFinished',
    ]);
  });

  it('importBooks は、1 冊（識別子 1 つ）ずつ、前の返事を待ってから呼ぶ。2 冊目からは、始める前に importProgress（何冊目か）', async () => {
    const first = deferred<ImportResult>();
    const second = deferred<ImportResult>();
    const { service, events, importCalls } = setUp({
      libraries: [ok([BOOK_A, BOOK_B, BOOK_C])],
      importBook: importsOf([
        [SOURCE_1, first.promise],
        [SOURCE_2, second.promise],
        [SOURCE_3, ok([ADDED_C])],
      ]),
    });

    const running = service.import([SOURCE_1, SOURCE_2, SOURCE_3]);
    await settled();
    expect(events, '1 冊目の返事を待っている').toStrictEqual([
      'sink:importStarted(3)',
      'storage:importBooks(token-1)',
    ]);

    first.resolve(ok([ADDED_A]));
    await settled();
    expect(events, '2 冊目の返事を待っている').toStrictEqual([
      'sink:importStarted(3)',
      'storage:importBooks(token-1)',
      'sink:importProgress(2)',
      'storage:importBooks(token-2)',
    ]);

    second.resolve(ok([ADDED_B]));
    await running;
    expect(events).toStrictEqual([
      'sink:importStarted(3)',
      'storage:importBooks(token-1)',
      'sink:importProgress(2)',
      'storage:importBooks(token-2)',
      'sink:importProgress(3)',
      'storage:importBooks(token-3)',
      'sink:loading',
      'storage:loadLibrary',
      'sink:loaded',
      'sink:importFinished',
    ]);
    expect(importCalls).toStrictEqual([[SOURCE_1], [SOURCE_2], [SOURCE_3]]);
  });

  it('成功は、試した本の結果を、試した順に返す（追加・重複・拒否が混ざっても）。importFinished にも、同じ結果を渡す', async () => {
    const { service, calls } = setUp({
      libraries: [ok([BOOK_A])],
      importBook: importsOf([
        [SOURCE_1, ok([DUPLICATE_D])],
        [SOURCE_2, ok([ADDED_A])],
        [SOURCE_3, ok([REJECTED_TEXT])],
      ]),
    });

    const result = await service.import([SOURCE_1, SOURCE_2, SOURCE_3]);

    expect(result).toStrictEqual(ok([DUPLICATE_D, ADDED_A, REJECTED_TEXT]));
    expect(finishedCall(calls).outcomes).toStrictEqual([DUPLICATE_D, ADDED_A, REJECTED_TEXT]);
  });

  it('追加された本が 1 冊でもあれば、蔵書を読み直す（loaded に、読み直した本が入る）', async () => {
    const { service, calls, libraryCalls } = setUp({
      libraries: [ok([BOOK_A, BOOK_B])],
      importBook: importsOf([
        [SOURCE_1, ok([REJECTED_TEXT])],
        [SOURCE_2, ok([ADDED_B])],
      ]),
    });

    await service.import([SOURCE_1, SOURCE_2]);

    expect(libraryCalls()).toBe(1);
    expect(loadedCall(calls).books).toStrictEqual([BOOK_A, BOOK_B]);
  });

  it('追加された本がなければ（重複・拒否だけ）、蔵書を読み直さない', async () => {
    const { service, names, libraryCalls } = setUp({
      libraries: [],
      importBook: importsOf([
        [SOURCE_1, ok([DUPLICATE_D])],
        [SOURCE_2, ok([REJECTED_TEXT])],
      ]),
    });

    await service.import([SOURCE_1, SOURCE_2]);

    expect(libraryCalls()).toBe(0);
    expect(names()).toStrictEqual(['importStarted', 'importProgress', 'importFinished']);
  });

  it('読み直しが失敗しても、取り込みの結果は変わらない（成功を返す。失敗は、読み込みの失敗として、書き込み先へ）', async () => {
    const { service, names, calls } = setUp({
      libraries: [err(IO_FAILURE)],
      importBook: importsOf([[SOURCE_1, ok([ADDED_A])]]),
    });

    const result = await service.import([SOURCE_1]);

    expect(result).toStrictEqual(ok([ADDED_A]));
    expect(names()).toStrictEqual(['importStarted', 'loading', 'loadFailed', 'importFinished']);
    expect(finishedCall(calls).outcomes).toStrictEqual([ADDED_A]);
  });

  it('識別子が空なら、何も呼ばず、書き込み先も呼ばず、空の結果を返す', async () => {
    const { service, events, importCalls } = setUp({ libraries: [] });

    const result = await service.import([]);

    expect(result).toStrictEqual(ok([]));
    expect(events).toStrictEqual([]);
    expect(importCalls).toStrictEqual([]);
  });
});

describe('LibraryService.import：途中で失敗したとき', () => {
  it('その本で止め、残りは試さない。それまでの結果を importFinished に渡し、importFailed を呼び、同じ失敗を返す', async () => {
    const { service, events, importCalls, calls } = setUp({
      libraries: [ok([BOOK_A])],
      importBook: importsOf([
        [SOURCE_1, ok([ADDED_A])],
        [SOURCE_2, err(TOKEN_EXPIRED)],
        [SOURCE_3, ok([ADDED_C])],
      ]),
    });

    const result = await service.import([SOURCE_1, SOURCE_2, SOURCE_3]);

    expect(result).toStrictEqual(err(TOKEN_EXPIRED));
    expect(importCalls).toStrictEqual([[SOURCE_1], [SOURCE_2]]);
    expect(events).toStrictEqual([
      'sink:importStarted(3)',
      'storage:importBooks(token-1)',
      'sink:importProgress(2)',
      'storage:importBooks(token-2)',
      'sink:loading',
      'storage:loadLibrary',
      'sink:loaded',
      'sink:importFinished',
      'sink:importFailed(VALIDATION)',
    ]);
    expect(finishedCall(calls).outcomes).toStrictEqual([ADDED_A]);
    expect(calls.at(-1)).toStrictEqual({ name: 'importFailed', error: TOKEN_EXPIRED });
  });

  it('止まる前に追加された本がなければ、読み直さない（1 冊目の失敗）', async () => {
    const { service, events, libraryCalls } = setUp({
      libraries: [],
      importBook: importsOf([[SOURCE_1, err(IO_FAILURE)]]),
    });

    const result = await service.import([SOURCE_1, SOURCE_2]);

    expect(result).toStrictEqual(err(IO_FAILURE));
    expect(libraryCalls()).toBe(0);
    expect(events).toStrictEqual([
      'sink:importStarted(2)',
      'storage:importBooks(token-1)',
      'sink:importFinished',
      'sink:importFailed(IO)',
    ]);
  });

  it('止まる前に重複・拒否だけだったときも、読み直さない', async () => {
    const { service, libraryCalls, calls } = setUp({
      libraries: [],
      importBook: importsOf([
        [SOURCE_1, ok([DUPLICATE_D])],
        [SOURCE_2, err(IO_FAILURE)],
      ]),
    });

    await service.import([SOURCE_1, SOURCE_2]);

    expect(libraryCalls()).toBe(0);
    expect(finishedCall(calls).outcomes).toStrictEqual([DUPLICATE_D]);
  });

  it('ポートが例外を投げたら、取り込み中の表示は終わらせ（importFinished）、例外は、そのまま出す。そのあとも、取り込みを始められる', async () => {
    const { service, names } = setUp({
      libraries: [],
      importBook: () => {
        throw new Error('アダプタの不具合');
      },
    });

    await expect(service.import([SOURCE_1])).rejects.toThrow('アダプタの不具合');
    expect(names()).toStrictEqual(['importStarted', 'importFinished']);

    // 取り込み中のまま止まらない：もう一度、始められる（BUSY にならない）
    await expect(service.import([SOURCE_1])).rejects.toThrow('アダプタの不具合');
    expect(names()).toStrictEqual([
      'importStarted',
      'importFinished',
      'importStarted',
      'importFinished',
    ]);
  });
});

describe('LibraryService：取り込み中の、もう 1 つの取り込み', () => {
  it('import の途中で import を呼ぶと、何も始めず、BUSY を importFailed に出し、同じ失敗を返す。最初の取り込みは、そのまま終わる', async () => {
    const gate = deferred<ImportResult>();
    const { service, events, importCalls } = setUp({
      libraries: [ok([BOOK_A])],
      importBook: importsOf([
        [SOURCE_1, gate.promise],
        [SOURCE_2, ok([ADDED_B])],
      ]),
    });
    const first = service.import([SOURCE_1]);
    await settled();

    const second = await service.import([SOURCE_2]);

    expect(second).toStrictEqual(err(BUSY_FAILURE));
    expect(importCalls, '2 つ目は、保存先を呼ばない').toStrictEqual([[SOURCE_1]]);
    expect(events).toStrictEqual([
      'sink:importStarted(1)',
      'storage:importBooks(token-1)',
      'sink:importFailed(BUSY)',
    ]);

    gate.resolve(ok([ADDED_A]));
    expect(await first).toStrictEqual(ok([ADDED_A]));
  });

  it('BUSY は、importFailed に、BUSY と理由（IMPORT_IN_PROGRESS）を、そのまま渡す', async () => {
    const gate = deferred<ImportResult>();
    const { service, calls } = setUp({
      libraries: [],
      importBook: importsOf([[SOURCE_1, gate.promise]]),
    });
    void service.import([SOURCE_1]);
    await settled();

    await service.import([SOURCE_2]);

    expect(calls.at(-1)).toStrictEqual({ name: 'importFailed', error: BUSY_FAILURE });
  });

  it('import の途中で pick を呼んでも、ダイアログは開かず、BUSY を返す', async () => {
    const gate = deferred<ImportResult>();
    const { service, events, pickCalls } = setUp({
      libraries: [],
      importBook: importsOf([[SOURCE_1, gate.promise]]),
    });
    void service.import([SOURCE_1]);
    await settled();

    const result = await service.pick();

    expect(result).toStrictEqual(err(BUSY_FAILURE));
    expect(pickCalls()).toBe(0);
    expect(events.at(-1)).toBe('sink:importFailed(BUSY)');
  });

  it('import の途中で dropped を呼んでも、fromDroppedFiles は呼ばず、BUSY を返す', async () => {
    const gate = deferred<ImportResult>();
    const { service, droppedCalls } = setUp({
      libraries: [],
      importBook: importsOf([[SOURCE_1, gate.promise]]),
    });
    void service.import([SOURCE_1]);
    await settled();

    const result = await service.dropped([new File(['x'], 'a.epub')]);

    expect(result).toStrictEqual(err(BUSY_FAILURE));
    expect(droppedCalls).toStrictEqual([]);
  });

  it('pick のダイアログを開いている間に、別の取り込みを呼ぶと、BUSY（保存先を呼ばない）。ダイアログが閉じれば、また始められる', async () => {
    const dialog = deferred<Result<ImportSource[], AppError>>();
    const { service, importCalls } = setUp({
      libraries: [],
      picked: dialog.promise,
      importBook: importsOf([[SOURCE_1, ok([REJECTED_TEXT])]]),
    });
    const picking = service.pick();
    await settled();

    expect(await service.import([SOURCE_1])).toStrictEqual(err(BUSY_FAILURE));
    expect(importCalls).toStrictEqual([]);

    dialog.resolve(err(CANCELLED));
    expect(await picking).toStrictEqual(err(CANCELLED));
    expect(await service.import([SOURCE_1])).toStrictEqual(ok([REJECTED_TEXT]));
  });

  it('取り込みが終われば、次の取り込みを始められる（BUSY にならない）', async () => {
    const { service, names } = setUp({
      libraries: [],
      importBook: importsOf([[SOURCE_1, ok([REJECTED_TEXT])]]),
    });

    await service.import([SOURCE_1]);
    const again = await service.import([SOURCE_1]);

    expect(again).toStrictEqual(ok([REJECTED_TEXT]));
    expect(names()).toStrictEqual([
      'importStarted',
      'importFinished',
      'importStarted',
      'importFinished',
    ]);
  });

  it('取り込みが失敗で止まったあとも、次の取り込みを始められる（BUSY にならない）', async () => {
    const { service } = setUp({
      libraries: [],
      importBook: importsOf([
        [SOURCE_1, err(IO_FAILURE)],
        [SOURCE_2, ok([REJECTED_TEXT])],
      ]),
    });

    expect(await service.import([SOURCE_1])).toStrictEqual(err(IO_FAILURE));
    expect(await service.import([SOURCE_2])).toStrictEqual(ok([REJECTED_TEXT]));
  });

  it('load は、取り込み中でも呼べる（BUSY にならず、蔵書を読み込む）', async () => {
    const gate = deferred<ImportResult>();
    const { service, names } = setUp({
      libraries: [ok([BOOK_A])],
      importBook: importsOf([[SOURCE_1, gate.promise]]),
    });
    void service.import([SOURCE_1]);
    await settled();

    const result = await service.load();

    expect(result).toStrictEqual(ok([BOOK_A]));
    expect(names()).toStrictEqual(['importStarted', 'loading', 'loaded']);
  });
});

describe('LibraryService.pick', () => {
  it('ダイアログで選んだ識別子を、選んだ順に、そのまま取り込む', async () => {
    const { service, events } = setUp({
      libraries: [ok([BOOK_A, BOOK_B])],
      picked: ok([SOURCE_1, SOURCE_2]),
      importBook: importsOf([
        [SOURCE_1, ok([ADDED_A])],
        [SOURCE_2, ok([ADDED_B])],
      ]),
    });

    const result = await service.pick();

    expect(result).toStrictEqual(ok([ADDED_A, ADDED_B]));
    expect(events).toStrictEqual([
      'file:pickEpubs',
      'sink:importStarted(2)',
      'storage:importBooks(token-1)',
      'sink:importProgress(2)',
      'storage:importBooks(token-2)',
      'sink:loading',
      'storage:loadLibrary',
      'sink:loaded',
      'sink:importFinished',
    ]);
  });

  it('取り消し（CANCELLED）は、何も変えない：書き込み先も保存先も呼ばず、同じ失敗を返す', async () => {
    const { service, events, importCalls } = setUp({ libraries: [], picked: err(CANCELLED) });

    const result = await service.pick();

    expect(result).toStrictEqual(err(CANCELLED));
    expect(events).toStrictEqual(['file:pickEpubs']);
    expect(importCalls).toStrictEqual([]);
  });

  it('取り消し以外の失敗は、importFailed に出して（importStarted は呼ばない）、同じ失敗を返す', async () => {
    const { service, events } = setUp({ libraries: [], picked: err(IO_FAILURE) });

    const result = await service.pick();

    expect(result).toStrictEqual(err(IO_FAILURE));
    expect(events).toStrictEqual(['file:pickEpubs', 'sink:importFailed(IO)']);
  });

  it('何も選ばれなければ（空の成功）、何も始めず、空の結果を返す', async () => {
    const { service, events } = setUp({ libraries: [], picked: ok([]) });

    const result = await service.pick();

    expect(result).toStrictEqual(ok([]));
    expect(events).toStrictEqual(['file:pickEpubs']);
  });

  it('取り消しのあとも、次の取り込みを始められる（BUSY にならない）', async () => {
    const { service } = setUp({
      libraries: [],
      picked: err(CANCELLED),
      importBook: importsOf([[SOURCE_1, ok([REJECTED_TEXT])]]),
    });

    await service.pick();

    expect(await service.import([SOURCE_1])).toStrictEqual(ok([REJECTED_TEXT]));
  });
});

describe('LibraryService.dropped', () => {
  it('ドロップされた File の並びを、そのまま fromDroppedFiles に渡し、返った識別子を取り込む', async () => {
    const files = [new File(['a'], 'a.epub'), new File(['b'], 'b.epub')];
    const { service, droppedCalls, events } = setUp({
      libraries: [ok([BOOK_A])],
      dropped: ok([SOURCE_1]),
      importBook: importsOf([[SOURCE_1, ok([ADDED_A])]]),
    });

    const result = await service.dropped(files);

    expect(result).toStrictEqual(ok([ADDED_A]));
    expect(droppedCalls).toHaveLength(1);
    expect(droppedCalls[0]).toBe(files);
    expect(events.slice(0, 3)).toStrictEqual([
      'file:fromDroppedFiles',
      'sink:importStarted(1)',
      'storage:importBooks(token-1)',
    ]);
  });

  it('fromDroppedFiles の失敗は、importFailed に出して（importStarted は呼ばない）、同じ失敗を返す', async () => {
    const { service, events } = setUp({ libraries: [], dropped: err(IO_FAILURE) });

    const result = await service.dropped([new File(['a'], 'a.epub')]);

    expect(result).toStrictEqual(err(IO_FAILURE));
    expect(events).toStrictEqual(['file:fromDroppedFiles', 'sink:importFailed(IO)']);
  });

  it('取り消し（CANCELLED）は、通知にしない（pick と同じ）', async () => {
    const { service, events } = setUp({ libraries: [], dropped: err(CANCELLED) });

    const result = await service.dropped([]);

    expect(result).toStrictEqual(err(CANCELLED));
    expect(events).toStrictEqual(['file:fromDroppedFiles']);
  });
});

describe('LibraryService.markOpened：本を開けたことを、索引に記録する（M3-03d）', () => {
  it('保存先に、本の ID と、そのときの時計の日時を渡し、成功なら opened を知らせて、成功を返す（保存先、書き込み先の順）', async () => {
    const { service, events, calls, markOpenedCalls } = setUp({
      libraries: [],
      times: [NOW_1],
      markOpened: () => ok(undefined),
    });

    const result = await service.markOpened(BOOK_B.id);

    expect(result).toStrictEqual(ok(undefined));
    expect(markOpenedCalls).toStrictEqual([{ bookId: BOOK_B.id, at: NOW_1 }]);
    expect(calls).toStrictEqual([{ name: 'opened', bookId: BOOK_B.id, at: NOW_1 }]);
    expect(events).toStrictEqual(['storage:markOpened', 'sink:opened']);
  });

  it('保存先が失敗を返したら、markOpenedFailed を 1 回知らせ（opened は知らせない）、同じ失敗を返す', async () => {
    const { service, events, calls } = setUp({
      libraries: [],
      markOpened: () => err(IO_FAILURE),
    });

    const result = await service.markOpened(BOOK_A.id);

    expect(result).toStrictEqual(err(IO_FAILURE));
    expect(calls).toStrictEqual([{ name: 'markOpenedFailed', error: IO_FAILURE }]);
    expect(events).toStrictEqual(['storage:markOpened', 'sink:markOpenedFailed(IO)']);
  });

  it('呼ぶたびに、時計を読む。同じ本を続けて呼んでも、まとめずに、そのつど保存先に渡す', async () => {
    const { service, calls, markOpenedCalls, clockCalls } = setUp({
      libraries: [],
      times: [NOW_1, NOW_2],
      markOpened: () => ok(undefined),
    });

    await service.markOpened(BOOK_A.id);
    expect(clockCalls()).toBe(1);
    await service.markOpened(BOOK_A.id);

    expect(clockCalls()).toBe(2);
    expect(markOpenedCalls).toStrictEqual([
      { bookId: BOOK_A.id, at: NOW_1 },
      { bookId: BOOK_A.id, at: NOW_2 },
    ]);
    expect(calls).toStrictEqual([
      { name: 'opened', bookId: BOOK_A.id, at: NOW_1 },
      { name: 'opened', bookId: BOOK_A.id, at: NOW_2 },
    ]);
  });

  it('保存先の markOpened のほかは、呼ばない（蔵書・読書データの読み直し、取り込み、ファイルの選択、読み込み・取り込みの書き込み）', async () => {
    const { service, names, libraryCalls, userDataCalls, importCalls, pickCalls, droppedCalls } =
      setUp({ libraries: [], markOpened: () => ok(undefined) });

    await service.markOpened(BOOK_A.id);

    expect(names()).toStrictEqual(['opened']);
    expect(libraryCalls()).toBe(0);
    expect(userDataCalls).toStrictEqual([]);
    expect(importCalls).toStrictEqual([]);
    expect(pickCalls()).toBe(0);
    expect(droppedCalls).toStrictEqual([]);
  });

  it('取り込みの途中でも、断らずに記録する。取り込みの書き込みの順は乱さず、もう 1 つの取り込みは、これまでどおり BUSY', async () => {
    const gate = deferred<ImportResult>();
    const { service, events } = setUp({
      libraries: [ok([BOOK_A])],
      importBook: importsOf([[SOURCE_1, gate.promise]]),
      markOpened: () => ok(undefined),
    });
    const importing = service.import([SOURCE_1]);
    await settled();

    const marked = await service.markOpened(BOOK_B.id);
    const refused = await service.import([SOURCE_2]);

    expect(marked).toStrictEqual(ok(undefined));
    expect(refused).toStrictEqual(err(BUSY_FAILURE));
    gate.resolve(ok([ADDED_A]));
    expect(await importing).toStrictEqual(ok([ADDED_A]));
    expect(events).toStrictEqual([
      'sink:importStarted(1)',
      'storage:importBooks(token-1)',
      'storage:markOpened',
      'sink:opened',
      'sink:importFailed(BUSY)',
      'sink:loading',
      'storage:loadLibrary',
      'sink:loaded',
      'sink:importFinished',
    ]);
  });

  it('記録の返事を待たずに、別の本の記録を呼べる（順番待ちにしない）。書き込み先には、返事が来た順に知らせる', async () => {
    const first = deferred<Result<void, AppError>>();
    const { service, calls, markOpenedCalls } = setUp({
      libraries: [],
      times: [NOW_1, NOW_2],
      markOpened: (bookId) => (bookId === BOOK_A.id ? first.promise : ok(undefined)),
    });

    const slow = service.markOpened(BOOK_A.id);
    const fast = service.markOpened(BOOK_B.id);
    await fast;

    expect(markOpenedCalls.map((call) => call.bookId)).toStrictEqual([BOOK_A.id, BOOK_B.id]);
    expect(calls, 'A の返事は、まだ').toStrictEqual([
      { name: 'opened', bookId: BOOK_B.id, at: NOW_2 },
    ]);

    first.resolve(ok(undefined));
    await slow;
    expect(calls.map((call) => call.name)).toStrictEqual(['opened', 'opened']);
    expect(calls[1]).toStrictEqual({ name: 'opened', bookId: BOOK_A.id, at: NOW_1 });
  });
});
