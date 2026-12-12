import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createUserDataHandlers } from '../../src/main/ipc/userdata-handlers.ts';
import { userdataDirPath, userdataFilePath } from '../../src/main/storage/data-layout.ts';
import type { DataSession } from '../../src/main/storage/data-session.ts';
import { createLibraryStore } from '../../src/main/storage/library-store.ts';
import type { LibraryStore } from '../../src/main/storage/library-store.ts';
import { createSettingsStore } from '../../src/main/storage/settings-store.ts';
import { createUserDataStore } from '../../src/main/storage/userdata-store.ts';
import type { UserDataStore } from '../../src/main/storage/userdata-store.ts';
import { createWriteQueue } from '../../src/main/storage/write-queue.ts';
import { SCHEMA_VERSION } from '../../src/shared/constants.ts';
import { err, ok } from '../../src/shared/result.ts';
import type { Result } from '../../src/shared/result.ts';
import type { AppError } from '../../src/shared/types/errors.ts';
import type {
  AnnotationId,
  BookId,
  BookmarkId,
  Cfi,
  IsoDateTime,
} from '../../src/shared/types/ids.ts';
import type {
  BookUserData,
  Bookmark,
  Highlight,
  ReadingPosition,
} from '../../src/shared/types/user-data.ts';
import { bookOf, createFixture } from './support/library-fixture.ts';
import type { Fixture } from './support/library-fixture.ts';

// 読書データの 6 経路（`userdata:*`）の処理（詳細設計§6.5「読書データの経路の処理」。M2-10b）。束（`DataSession`）は、試験が差し込む。
// 書き手は、呼ばれた引数を記録して結果を返す偽物（経路が、書き手に何を渡すかを見る）と、本物（つないだ流れ）の両方で確かめる。
//
// あえてやらなかったこと：
// - 入力の検証（送信元・引数の形）。`registerIpc` が、処理の前に行う（tests/main/ipc-register.test.ts、tests/main/ipc-sec07.test.ts）。
//   処理には、検証ずみの入力が届く。
// - 実 Electron の呼び出し（画面 → preload → main）。M2-10d（#248）の実 Electron の試験が確かめる。

const BOOK_A = 'a'.repeat(64) as BookId;
const BOOK_B = 'b'.repeat(64) as BookId;
/** 蔵書にない本。 */
const BOOK_UNKNOWN = 'c'.repeat(64) as BookId;
const AT = '2026-12-11T09:30:00.000Z' as IsoDateTime;
const NOT_IN_LIBRARY: AppError = { code: 'NOT_FOUND', detail: 'BOOK_NOT_IN_LIBRARY' };

const POSITION: ReadingPosition = {
  cfi: 'epubcfi(/6/4!/4/2/1:0)' as Cfi,
  progress: 0.25,
  chapterTitle: '第一章',
  updatedAt: AT,
};
const BOOKMARK: Bookmark = {
  id: '00000000-0000-4000-8000-000000000001' as BookmarkId,
  cfi: 'epubcfi(/6/4!/4/2/1:5)' as Cfi,
  label: 'ここ',
  chapterTitle: null,
  createdAt: AT,
};
const HIGHLIGHT: Highlight = {
  id: '00000000-0000-4000-8000-000000000002' as AnnotationId,
  cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:12)' as Cfi,
  text: '吾輩は猫である。',
  color: 'yellow',
  note: '',
  chapterTitle: '一',
  createdAt: AT,
  updatedAt: AT,
};
const LOADED: BookUserData = {
  schemaVersion: SCHEMA_VERSION,
  bookId: BOOK_A,
  position: POSITION,
  bookmarks: [BOOKMARK],
  highlights: [HIGHLIGHT],
};

type Handlers = ReturnType<typeof createUserDataHandlers>;

/** 書き手が受けた呼び出し。 */
interface Call {
  readonly name: string;
  readonly args: readonly unknown[];
}

/** 呼び出しを記録し、`failure` があればそれを、なければ成功（`load` は `LOADED`）を返す、書き手の偽物。 */
function recordingStore(failure?: AppError): { store: UserDataStore; calls: Call[] } {
  const calls: Call[] = [];
  const result = <T>(name: string, args: readonly unknown[], value: T): Result<T, AppError> => {
    calls.push({ name, args });
    return failure === undefined ? ok(value) : err(failure);
  };
  const store: UserDataStore = {
    load: (...args) => Promise.resolve(result('load', args, LOADED)),
    savePosition: (...args) => Promise.resolve(result('savePosition', args, undefined)),
    upsertBookmark: (...args) => Promise.resolve(result('upsertBookmark', args, undefined)),
    deleteBookmark: (...args) => Promise.resolve(result('deleteBookmark', args, undefined)),
    upsertHighlight: (...args) => Promise.resolve(result('upsertHighlight', args, undefined)),
    deleteHighlight: (...args) => Promise.resolve(result('deleteHighlight', args, undefined)),
  };
  return { store, calls };
}

/** 経路ごとの、呼び方と、書き手に渡るはずの呼び出しと、成功のときの値。 */
interface Case {
  readonly channel: string;
  readonly call: (handlers: Handlers, bookId: BookId) => Promise<Result<unknown, AppError>>;
  readonly expected: (bookId: BookId) => Call;
  readonly value: unknown;
}

const CASES: readonly Case[] = [
  {
    channel: 'userdata:load',
    call: (handlers, bookId) => handlers['userdata:load']({ bookId }),
    expected: (bookId) => ({ name: 'load', args: [bookId] }),
    value: LOADED,
  },
  {
    channel: 'userdata:savePosition',
    call: (handlers, bookId) => handlers['userdata:savePosition']({ bookId, position: POSITION }),
    expected: (bookId) => ({ name: 'savePosition', args: [bookId, POSITION] }),
    value: undefined,
  },
  {
    channel: 'userdata:upsertBookmark',
    call: (handlers, bookId) => handlers['userdata:upsertBookmark']({ bookId, bookmark: BOOKMARK }),
    expected: (bookId) => ({ name: 'upsertBookmark', args: [bookId, BOOKMARK] }),
    value: undefined,
  },
  {
    channel: 'userdata:deleteBookmark',
    call: (handlers, bookId) => handlers['userdata:deleteBookmark']({ bookId, id: BOOKMARK.id }),
    expected: (bookId) => ({ name: 'deleteBookmark', args: [bookId, BOOKMARK.id] }),
    value: undefined,
  },
  {
    channel: 'userdata:upsertHighlight',
    call: (handlers, bookId) =>
      handlers['userdata:upsertHighlight']({ bookId, highlight: HIGHLIGHT }),
    expected: (bookId) => ({ name: 'upsertHighlight', args: [bookId, HIGHLIGHT] }),
    value: undefined,
  },
  {
    channel: 'userdata:deleteHighlight',
    call: (handlers, bookId) => handlers['userdata:deleteHighlight']({ bookId, id: HIGHLIGHT.id }),
    expected: (bookId) => ({ name: 'deleteHighlight', args: [bookId, HIGHLIGHT.id] }),
    value: undefined,
  },
];

let fixture: Fixture;
let library: LibraryStore;

beforeEach(async () => {
  fixture = await createFixture();
  library = createLibraryStore({
    generationRoot: fixture.generationRoot,
    books: [bookOf('a'), bookOf('b')],
  });
});

afterEach(() => {
  fixture.cleanup();
});

/** 蔵書（A・B）と、`userData` を持つ束。 */
function sessionOf(userData: UserDataStore): DataSession {
  return {
    generationRoot: fixture.generationRoot,
    workDir: fixture.workDir,
    store: library,
    userData,
    settings: createSettingsStore({ generationRoot: fixture.generationRoot }),
    queue: createWriteQueue(),
  };
}

describe('userdata:*（6 経路）', () => {
  it('束が使えないとき（データフォルダを開けていない）は、束の失敗を、そのまま返す（6 経路とも）', async () => {
    const failure: AppError = { code: 'IO', detail: 'DATA_FOLDER_NOT_OPEN' };
    const handlers = createUserDataHandlers({ session: () => err(failure) });

    for (const { channel, call } of CASES) {
      expect(await call(handlers, BOOK_A), channel).toStrictEqual(err(failure));
    }
  });

  it('束は、呼ぶたびに尋ねる（データフォルダの今の状態を見る）', async () => {
    let asked = 0;
    const { store } = recordingStore();
    const handlers = createUserDataHandlers({
      session: () => {
        asked += 1;
        return ok(sessionOf(store));
      },
    });

    for (const { call } of CASES) await call(handlers, BOOK_A);

    expect(asked).toBe(CASES.length);
  });

  it('蔵書の索引にない bookId は、NOT_FOUND（BOOK_NOT_IN_LIBRARY）。書き手を呼ばない（6 経路とも）', async () => {
    const { store, calls } = recordingStore();
    const handlers = createUserDataHandlers({ session: () => ok(sessionOf(store)) });

    for (const { channel, call } of CASES) {
      expect(await call(handlers, BOOK_UNKNOWN), channel).toStrictEqual(err(NOT_IN_LIBRARY));
    }
    expect(calls).toEqual([]);
  });

  it('索引は、呼ぶたびに見る：あとから索引に載った本は、使える', async () => {
    const { store, calls } = recordingStore();
    const handlers = createUserDataHandlers({ session: () => ok(sessionOf(store)) });
    expect(await handlers['userdata:load']({ bookId: BOOK_UNKNOWN })).toStrictEqual(
      err(NOT_IN_LIBRARY),
    );

    await library.transact((transaction) =>
      transaction.replace([...transaction.books, bookOf('c')]),
    );

    expect(await handlers['userdata:load']({ bookId: BOOK_UNKNOWN })).toStrictEqual(ok(LOADED));
    expect(calls).toEqual([{ name: 'load', args: [BOOK_UNKNOWN] }]);
  });

  it('蔵書にある本は、書き手の同じ名前の操作に、入力を、そのまま渡し、結果を返す', async () => {
    for (const { channel, call, expected, value } of CASES) {
      const { store, calls } = recordingStore();
      const handlers = createUserDataHandlers({ session: () => ok(sessionOf(store)) });

      const result = await call(handlers, BOOK_B);

      expect(result, channel).toStrictEqual(ok(value));
      expect(calls, channel).toEqual([expected(BOOK_B)]);
    }
  });

  it('書き手の失敗は、そのまま返る（6 経路とも）', async () => {
    const failures: AppError[] = [
      { code: 'DISK_FULL', detail: 'ENOSPC' },
      { code: 'PERMISSION_DENIED', detail: 'EACCES' },
      { code: 'VALIDATION', detail: 'userdata の position: 形が違う' },
      { code: 'SCHEMA_UNKNOWN' },
    ];
    for (const failure of failures) {
      const { store, calls } = recordingStore(failure);
      const handlers = createUserDataHandlers({ session: () => ok(sessionOf(store)) });

      for (const { channel, call, expected } of CASES) {
        calls.length = 0;
        expect(await call(handlers, BOOK_A), `${channel}:${failure.code}`).toStrictEqual(
          err(failure),
        );
        expect(calls, channel).toEqual([expected(BOOK_A)]);
      }
    }
  });

  it('つないだ流れ（本物の索引と書き手）：保存した位置・しおり・ハイライトが、load に載り、有効世代の userdata/<id>.json に届く', async () => {
    const session = sessionOf(createUserDataStore({ generationRoot: fixture.generationRoot }));
    const handlers = createUserDataHandlers({ session: () => ok(session) });

    expect(await handlers['userdata:load']({ bookId: BOOK_A })).toStrictEqual(
      ok({ ...LOADED, position: null, bookmarks: [], highlights: [] }),
    );
    expect(
      await handlers['userdata:savePosition']({ bookId: BOOK_A, position: POSITION }),
    ).toStrictEqual(ok(undefined));
    expect(
      await handlers['userdata:upsertBookmark']({ bookId: BOOK_A, bookmark: BOOKMARK }),
    ).toStrictEqual(ok(undefined));
    expect(
      await handlers['userdata:upsertHighlight']({ bookId: BOOK_A, highlight: HIGHLIGHT }),
    ).toStrictEqual(ok(undefined));

    expect(await handlers['userdata:load']({ bookId: BOOK_A })).toStrictEqual(ok(LOADED));
    expect(
      JSON.parse(readFileSync(userdataFilePath(fixture.generationRoot, BOOK_A), 'utf8')),
    ).toStrictEqual(LOADED);

    await handlers['userdata:deleteBookmark']({ bookId: BOOK_A, id: BOOKMARK.id });
    await handlers['userdata:deleteHighlight']({ bookId: BOOK_A, id: HIGHLIGHT.id });
    expect(await handlers['userdata:load']({ bookId: BOOK_A })).toStrictEqual(
      ok({ ...LOADED, bookmarks: [], highlights: [] }),
    );
    // ほかの本は、変わらない（ファイルを作らない）
    expect(existsSync(userdataFilePath(fixture.generationRoot, BOOK_B))).toBe(false);
  });

  it('つないだ流れ：索引にない本への書き込みは、NOT_FOUND で、ファイルを作らない', async () => {
    const session = sessionOf(createUserDataStore({ generationRoot: fixture.generationRoot }));
    const handlers = createUserDataHandlers({ session: () => ok(session) });

    for (const { channel, call } of CASES) {
      expect(await call(handlers, BOOK_UNKNOWN), channel).toStrictEqual(err(NOT_IN_LIBRARY));
    }

    expect(readdirSync(userdataDirPath(fixture.generationRoot))).toEqual([]);
  });
});
