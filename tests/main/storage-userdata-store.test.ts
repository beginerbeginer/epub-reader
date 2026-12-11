import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AtomicFs } from '../../src/main/storage/atomic-write.ts';
import type { CrashPoint, CrashPointName } from '../../src/main/storage/crash-point.ts';
import { parseUserDataFile } from '../../src/main/storage/data-files.ts';
import { userdataDirPath, userdataFilePath } from '../../src/main/storage/data-layout.ts';
import { createLibraryStore } from '../../src/main/storage/library-store.ts';
import { createUserDataStore, userdataQueueKey } from '../../src/main/storage/userdata-store.ts';
import type { UserDataStore } from '../../src/main/storage/userdata-store.ts';
import { createWriteQueue } from '../../src/main/storage/write-queue.ts';
import type { WriteQueue } from '../../src/main/storage/write-queue.ts';
import { SCHEMA_VERSION } from '../../src/shared/constants.ts';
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
import {
  bookOf,
  createFixture,
  errno,
  failingFs,
  openFolder,
  snapshotOf,
} from './support/library-fixture.ts';
import type { Fixture } from './support/library-fixture.ts';

// 本ごとの読書データの書き手（詳細設計§8.4。M2-10b）。実際の一時フォルダの `userdata/<bookId>.json` で、中身を確かめる。
// 失敗は、AtomicFs（§8.2）の偽物で、一時ファイルを作る・置き換える段階ごとに起こす。強制終了の地点は、呼ばれたときの
// データフォルダの写しを取る関数で確かめる（SIGKILL を送らずに、その時点のディスクの状態を残す。tests/main/import-register.test.ts と同じ）。
//
// あえてやらなかったこと：
// - 実際に容量を埋めたり、権限を外したりすること（root で動く環境では、権限の検査が効かない）。
// - 一時ファイルへの書き込み・fsync の失敗の注入。原子的な書き込みの試験（tests/main/storage-atomic-write.test.ts）が確かめる。
// - 蔵書にある本かの確認。書き手は、蔵書を知らない（経路の処理が確かめる。tests/main/ipc-userdata-handlers.test.ts）。

const BOOK_A = 'a'.repeat(64) as BookId;
const BOOK_B = 'b'.repeat(64) as BookId;
const AT = '2026-12-11T09:30:00.000Z' as IsoDateTime;

/** しおり・ハイライトの ID（UUID v4 の形）。 */
const idOf = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const positionOf = (
  progress: number,
  overrides: Partial<ReadingPosition> = {},
): ReadingPosition => ({
  cfi: 'epubcfi(/6/4!/4/2/1:0)' as Cfi,
  progress,
  chapterTitle: '第一章',
  updatedAt: AT,
  ...overrides,
});

const bookmarkOf = (n: number, overrides: Partial<Bookmark> = {}): Bookmark => ({
  id: idOf(n) as BookmarkId,
  cfi: `epubcfi(/6/${String(n * 2)}!/4/2/1:0)` as Cfi,
  label: `しおり${String(n)}`,
  chapterTitle: null,
  createdAt: AT,
  ...overrides,
});

const highlightOf = (n: number, overrides: Partial<Highlight> = {}): Highlight => ({
  id: idOf(n) as AnnotationId,
  cfi: `epubcfi(/6/${String(n * 2)}!/4/2,/1:0,/1:12)` as Cfi,
  text: `本文${String(n)}`,
  color: 'yellow',
  note: '',
  chapterTitle: '一',
  createdAt: AT,
  updatedAt: AT,
  ...overrides,
});

const emptyData = (bookId: BookId): BookUserData => ({
  schemaVersion: SCHEMA_VERSION,
  bookId,
  position: null,
  bookmarks: [],
  highlights: [],
});

/** ファイルに書かれる形（インデント 2・末尾に改行）。 */
const textOf = (data: BookUserData): string => `${JSON.stringify(data, null, 2)}\n`;

let fixture: Fixture;

beforeEach(async () => {
  fixture = await createFixture();
});

afterEach(() => {
  fixture.cleanup();
});

const fileOf = (bookId: BookId): string => userdataFilePath(fixture.generationRoot, bookId);
const userdataDir = (): string => userdataDirPath(fixture.generationRoot);
const readText = (bookId: BookId): string => readFileSync(fileOf(bookId), 'utf8');
const readData = (bookId: BookId): BookUserData => JSON.parse(readText(bookId)) as BookUserData;
/** 試験の準備：読書データのファイルを、そのまま置く。 */
const seed = (data: BookUserData): void => {
  writeFileSync(fileOf(data.bookId), textOf(data));
};
/** `userdata/` の中の、ファイル名（一時ファイルも含む）。 */
const userdataFiles = (): string[] => readdirSync(userdataDir()).sort();
const TEMP_NAME = /^\..+\.json\.[0-9a-f]{16}\.tmp$/;

function makeStore(
  overrides: { queue?: WriteQueue; fs?: AtomicFs; crashPoint?: CrashPoint } = {},
): UserDataStore {
  return createUserDataStore({ generationRoot: fixture.generationRoot, ...overrides });
}

/** 成功なら値を返す。失敗なら、試験を落とす。 */
function valueOf<T>(result: Result<T, AppError>): T {
  if (!result.ok) throw new Error(`成功のはず：${result.error.code}`);
  return result.value;
}

/** 失敗なら、そのエラーを返す。成功なら、試験を落とす。 */
function failureOf<T>(result: Result<T, AppError>): AppError {
  if (result.ok) throw new Error('失敗のはず');
  return result.error;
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

/** しおりとハイライトに、同じ規則を確かめるための、種類ごとの操作。 */
interface Kind {
  readonly key: 'bookmarks' | 'highlights';
  /** n 番の項目を、足す・同じ ID で置き換える・除く。 */
  readonly add: (
    store: UserDataStore,
    bookId: BookId,
    n: number,
  ) => Promise<Result<void, AppError>>;
  readonly edit: (
    store: UserDataStore,
    bookId: BookId,
    n: number,
  ) => Promise<Result<void, AppError>>;
  readonly remove: (
    store: UserDataStore,
    bookId: BookId,
    n: number,
  ) => Promise<Result<void, AppError>>;
  readonly item: (n: number) => Bookmark | Highlight;
  readonly edited: (n: number) => Bookmark | Highlight;
}

const KINDS: readonly Kind[] = [
  {
    key: 'bookmarks',
    add: (store, bookId, n) => store.upsertBookmark(bookId, bookmarkOf(n)),
    edit: (store, bookId, n) =>
      store.upsertBookmark(bookId, bookmarkOf(n, { label: '直した名前' })),
    remove: (store, bookId, n) => store.deleteBookmark(bookId, idOf(n) as BookmarkId),
    item: (n) => bookmarkOf(n),
    edited: (n) => bookmarkOf(n, { label: '直した名前' }),
  },
  {
    key: 'highlights',
    add: (store, bookId, n) => store.upsertHighlight(bookId, highlightOf(n)),
    edit: (store, bookId, n) =>
      store.upsertHighlight(bookId, highlightOf(n, { note: '直したメモ', color: 'blue' })),
    remove: (store, bookId, n) => store.deleteHighlight(bookId, idOf(n) as AnnotationId),
    item: (n) => highlightOf(n),
    edited: (n) => highlightOf(n, { note: '直したメモ', color: 'blue' }),
  },
];

/** 試験の準備：位置・しおり・ハイライトを持つ読書データを、ディスクに置いて、返す。 */
function seedFull(bookId: BookId = BOOK_A): BookUserData {
  const data: BookUserData = {
    schemaVersion: SCHEMA_VERSION,
    bookId,
    position: positionOf(0.25),
    bookmarks: [bookmarkOf(1), bookmarkOf(2)],
    highlights: [highlightOf(1), highlightOf(2)],
  };
  seed(data);
  return data;
}

describe('読む（load）', () => {
  it('キューのキーは userdata:<bookId>', () => {
    expect(userdataQueueKey(BOOK_A)).toBe(`userdata:${BOOK_A}`);
    expect(userdataQueueKey(BOOK_B)).toBe(`userdata:${BOOK_B}`);
  });

  it('ファイルがなければ、空の読書データを返し、ファイルは作らない', async () => {
    const result = await makeStore().load(BOOK_A);

    expect(result).toStrictEqual({ ok: true, value: emptyData(BOOK_A) });
    expect(userdataFiles()).toEqual([]);
  });

  it('あれば、その中身を返す', async () => {
    const data = seedFull();

    expect(await makeStore().load(BOOK_A)).toStrictEqual({ ok: true, value: data });
  });

  it('壊れた JSON は VALIDATION。ファイルは変わらない', async () => {
    writeFileSync(fileOf(BOOK_A), '{ここで途切れ');

    const error = failureOf(await makeStore().load(BOOK_A));

    expect(error.code).toBe('VALIDATION');
    expect(readText(BOOK_A)).toBe('{ここで途切れ');
  });

  it('形の違うものは VALIDATION、新しい版は SCHEMA_UNKNOWN、別の本の bookId が入ったものは VALIDATION', async () => {
    const store = makeStore();
    const broken = { ...emptyData(BOOK_A), position: { cfi: 'x', progress: 2 } };
    writeFileSync(fileOf(BOOK_A), JSON.stringify(broken));
    expect(failureOf(await store.load(BOOK_A)).code).toBe('VALIDATION');

    writeFileSync(fileOf(BOOK_A), JSON.stringify({ ...emptyData(BOOK_A), schemaVersion: 99 }));
    expect(failureOf(await store.load(BOOK_A))).toStrictEqual({ code: 'SCHEMA_UNKNOWN' });

    writeFileSync(fileOf(BOOK_A), JSON.stringify(emptyData(BOOK_B)));
    expect(failureOf(await store.load(BOOK_A)).code).toBe('VALIDATION');
  });

  it('<id>.json の場所がフォルダなら IO', async () => {
    mkdirSync(fileOf(BOOK_A));

    expect(failureOf(await makeStore().load(BOOK_A)).code).toBe('IO');
  });

  it('返した値を書き換えても、次の load・ファイルは変わらない', async () => {
    const data = seedFull();
    const before = readText(BOOK_A);
    const store = makeStore();

    const first = valueOf(await store.load(BOOK_A));
    first.bookmarks.push(bookmarkOf(9));
    first.highlights.length = 0;
    if (first.position !== null) first.position.progress = 0.99;

    expect(await store.load(BOOK_A)).toStrictEqual({ ok: true, value: data });
    expect(readText(BOOK_A)).toBe(before);
  });
});

describe('位置（savePosition）', () => {
  it('位置だけを置き換える。しおり・ハイライトは、そのまま', async () => {
    const before = seedFull();

    const result = await makeStore().savePosition(BOOK_A, positionOf(0.75, { chapterTitle: null }));

    expect(result).toStrictEqual({ ok: true, value: undefined });
    expect(readData(BOOK_A)).toStrictEqual({
      ...before,
      position: positionOf(0.75, { chapterTitle: null }),
    });
  });

  it('ファイルがなければ、空の読書データに位置を入れて作る。2 回目は、置き換える', async () => {
    const store = makeStore();

    valueOf(await store.savePosition(BOOK_A, positionOf(0.1)));
    expect(readData(BOOK_A)).toStrictEqual({ ...emptyData(BOOK_A), position: positionOf(0.1) });

    valueOf(await store.savePosition(BOOK_A, positionOf(0.9)));
    expect(readData(BOOK_A)).toStrictEqual({ ...emptyData(BOOK_A), position: positionOf(0.9) });
    expect(userdataFiles()).toEqual([`${BOOK_A}.json`]);
  });

  it('書いたファイルは、インデント 2・末尾に改行で、parseUserDataFile で読める', async () => {
    seedFull();

    valueOf(await makeStore().savePosition(BOOK_A, positionOf(0.5)));

    const expected: BookUserData = { ...readData(BOOK_A), position: positionOf(0.5) };
    expect(readText(BOOK_A)).toBe(textOf(expected));
    expect(parseUserDataFile(JSON.parse(readText(BOOK_A)), BOOK_A)).toStrictEqual({
      ok: true,
      value: expected,
    });
  });

  it('ほかの本のファイルは、変わらない', async () => {
    seedFull(BOOK_B);
    const before = readText(BOOK_B);

    valueOf(await makeStore().savePosition(BOOK_A, positionOf(0.5)));

    expect(readText(BOOK_B)).toBe(before);
    expect(userdataFiles()).toEqual([`${BOOK_A}.json`, `${BOOK_B}.json`]);
  });
});

describe('しおり・ハイライト（upsert・delete）', () => {
  it('upsert は、同じ id がなければ末尾に足し、あれば、その場所で置き換える（並びが変わらない）', async () => {
    for (const kind of KINDS) {
      rmSync(fileOf(BOOK_A), { force: true });
      const store = makeStore();
      for (const n of [1, 2, 3]) valueOf(await kind.add(store, BOOK_A, n));
      expect(readData(BOOK_A)[kind.key], kind.key).toEqual([
        kind.item(1),
        kind.item(2),
        kind.item(3),
      ]);

      valueOf(await kind.edit(store, BOOK_A, 2));

      expect(readData(BOOK_A)[kind.key], kind.key).toEqual([
        kind.item(1),
        kind.edited(2),
        kind.item(3),
      ]);
    }
  });

  it('upsert は、位置と、もう一方の集まりを変えない', async () => {
    for (const kind of KINDS) {
      const before = seedFull();

      valueOf(await kind.add(makeStore(), BOOK_A, 7));

      const after = readData(BOOK_A);
      expect(after.position, kind.key).toEqual(before.position);
      const otherKey = kind.key === 'bookmarks' ? 'highlights' : 'bookmarks';
      expect(after[otherKey], kind.key).toEqual(before[otherKey]);
      expect(after[kind.key], kind.key).toHaveLength(3);
    }
  });

  it('同じ内容を 2 回送っても、ファイルの中身が同じ（冪等）', async () => {
    for (const kind of KINDS) {
      rmSync(fileOf(BOOK_A), { force: true });
      const store = makeStore();

      valueOf(await kind.add(store, BOOK_A, 1));
      const once = readText(BOOK_A);
      valueOf(await kind.add(store, BOOK_A, 1));

      expect(readText(BOOK_A), kind.key).toBe(once);
      expect(readData(BOOK_A)[kind.key], kind.key).toHaveLength(1);
    }
  });

  it('delete は、その id を除く。位置と、もう一方の集まりは、変えない', async () => {
    for (const kind of KINDS) {
      const before = seedFull();

      valueOf(await kind.remove(makeStore(), BOOK_A, 1));

      const after = readData(BOOK_A);
      expect(after[kind.key], kind.key).toEqual([kind.item(2)]);
      expect(after.position, kind.key).toEqual(before.position);
      const otherKey = kind.key === 'bookmarks' ? 'highlights' : 'bookmarks';
      expect(after[otherKey], kind.key).toEqual(before[otherKey]);
    }
  });

  it('delete は、id がなければ成功して、ファイルは変わらない。ファイルがなければ、作らない', async () => {
    for (const kind of KINDS) {
      seedFull();
      const before = readText(BOOK_A);
      const store = makeStore();

      expect(await kind.remove(store, BOOK_A, 99), kind.key).toStrictEqual({
        ok: true,
        value: undefined,
      });
      expect(readText(BOOK_A), kind.key).toBe(before);

      expect(await kind.remove(store, BOOK_B, 1), kind.key).toStrictEqual({
        ok: true,
        value: undefined,
      });
      expect(existsSync(fileOf(BOOK_B)), kind.key).toBe(false);
    }
  });

  it('しおりとハイライトで、同じ文字列の id があっても、互いに響かない', async () => {
    const store = makeStore();
    valueOf(await store.upsertBookmark(BOOK_A, bookmarkOf(1)));
    valueOf(await store.upsertHighlight(BOOK_A, highlightOf(1)));

    valueOf(await store.deleteBookmark(BOOK_A, idOf(1) as BookmarkId));
    expect(readData(BOOK_A).bookmarks).toEqual([]);
    expect(readData(BOOK_A).highlights).toEqual([highlightOf(1)]);

    valueOf(await store.upsertBookmark(BOOK_A, bookmarkOf(1)));
    valueOf(await store.deleteHighlight(BOOK_A, idOf(1) as AnnotationId));
    expect(readData(BOOK_A).bookmarks).toEqual([bookmarkOf(1)]);
    expect(readData(BOOK_A).highlights).toEqual([]);
  });
});

describe('検査と、読めないファイル', () => {
  it('形の違う値を渡すと、VALIDATION で、何も書かない（ファイルも、一時ファイルも、変わらない）', async () => {
    const fs = failingFs([]);
    const store = makeStore({ fs });
    seedFull();
    const before = readText(BOOK_A);

    const badPosition = positionOf(2);
    const badBookmark = bookmarkOf(5, { id: 'not-a-uuid' as BookmarkId });
    const badHighlight = highlightOf(5, { color: 'red' as Highlight['color'] });

    expect(failureOf(await store.savePosition(BOOK_A, badPosition)).code).toBe('VALIDATION');
    expect(failureOf(await store.upsertBookmark(BOOK_A, badBookmark)).code).toBe('VALIDATION');
    expect(failureOf(await store.upsertHighlight(BOOK_A, badHighlight)).code).toBe('VALIDATION');
    expect(readText(BOOK_A)).toBe(before);
    expect(userdataFiles()).toEqual([`${BOOK_A}.json`]);
    expect(fs.calls.filter((call) => call.startsWith('createExclusive'))).toEqual([]);
  });

  it('ファイルに書くのは、検査が返した値：知らない項目を持つ位置・しおり・ハイライトを渡しても、ファイルには、知らない項目が書かれない', async () => {
    const store = makeStore();
    const noisy = <T extends object>(value: T): T => ({ ...value, extra: 'x' });

    valueOf(await store.savePosition(BOOK_A, noisy(positionOf(0.4))));
    valueOf(await store.upsertBookmark(BOOK_A, noisy(bookmarkOf(1))));
    valueOf(await store.upsertHighlight(BOOK_A, noisy(highlightOf(1))));

    expect(readData(BOOK_A)).toStrictEqual({
      ...emptyData(BOOK_A),
      position: positionOf(0.4),
      bookmarks: [bookmarkOf(1)],
      highlights: [highlightOf(1)],
    });
    expect(readText(BOOK_A)).not.toContain('extra');
  });

  it('読めないファイル（壊れた JSON・形の違うもの・新しい版・別の本）は、書く操作が、その失敗を返し、書き換えない', async () => {
    const unreadable: [string, string, string][] = [
      ['壊れた JSON', '{ここで途切れ', 'VALIDATION'],
      ['形の違うもの', JSON.stringify({ ...emptyData(BOOK_A), bookmarks: 'x' }), 'VALIDATION'],
      ['新しい版', JSON.stringify({ ...emptyData(BOOK_A), schemaVersion: 99 }), 'SCHEMA_UNKNOWN'],
      ['別の本', JSON.stringify(emptyData(BOOK_B)), 'VALIDATION'],
    ];
    const store = makeStore();
    for (const [label, text, code] of unreadable) {
      writeFileSync(fileOf(BOOK_A), text);
      const writes = [
        store.savePosition(BOOK_A, positionOf(0.5)),
        store.upsertBookmark(BOOK_A, bookmarkOf(1)),
        store.deleteBookmark(BOOK_A, idOf(1) as BookmarkId),
        store.upsertHighlight(BOOK_A, highlightOf(1)),
        store.deleteHighlight(BOOK_A, idOf(1) as AnnotationId),
      ];
      for (const result of await Promise.all(writes)) {
        expect(failureOf(result).code, label).toBe(code);
      }
      expect(readText(BOOK_A), label).toBe(text);
      expect(userdataFiles(), label).toEqual([`${BOOK_A}.json`]);
    }
  });
});

describe('直列', () => {
  it('同じ本に、待たずに 20 回 upsertBookmark を呼ぶと、20 件が、呼んだ順に残る（取りこぼしがない）', async () => {
    const store = makeStore();
    const numbers = Array.from({ length: 20 }, (_, index) => index + 1);

    const results = await Promise.all(
      numbers.map((n) => store.upsertBookmark(BOOK_A, bookmarkOf(n))),
    );

    expect(results.every((result) => result.ok)).toBe(true);
    expect(readData(BOOK_A).bookmarks).toEqual(numbers.map((n) => bookmarkOf(n)));
  });

  it('load は、それまでに呼んだ書き込みの結果を見る', async () => {
    const store = makeStore();

    const saving = store.savePosition(BOOK_A, positionOf(0.4));
    const adding = store.upsertBookmark(BOOK_A, bookmarkOf(1));
    const loading = store.load(BOOK_A);
    await Promise.all([saving, adding]);

    expect(await loading).toStrictEqual({
      ok: true,
      value: { ...emptyData(BOOK_A), position: positionOf(0.4), bookmarks: [bookmarkOf(1)] },
    });
  });

  it('違う本は、互いを待たない。同じ本は、キー userdata:<bookId> の処理が終わるまで待つ', async () => {
    const queue = createWriteQueue();
    const store = makeStore({ queue });
    const gate = deferred();
    void queue.run(userdataQueueKey(BOOK_A), () => gate.promise);

    const blocked = store.savePosition(BOOK_A, positionOf(0.3));
    const other = await store.savePosition(BOOK_B, positionOf(0.6));
    await settle();

    expect(other).toStrictEqual({ ok: true, value: undefined });
    expect(existsSync(fileOf(BOOK_B))).toBe(true);
    expect(existsSync(fileOf(BOOK_A))).toBe(false);

    gate.resolve();
    expect(await blocked).toStrictEqual({ ok: true, value: undefined });
    expect(readData(BOOK_A).position).toEqual(positionOf(0.3));
  });

  it('失敗した操作のあとの操作は、動く', async () => {
    const fs = failingFs([{ operation: 'createExclusive', error: errno('ENOSPC') }]);
    const store = makeStore({ fs });

    const first = store.savePosition(BOOK_A, positionOf(0.2));
    const second = store.upsertBookmark(BOOK_A, bookmarkOf(1));

    expect(failureOf(await first).code).toBe('DISK_FULL');
    expect(await second).toStrictEqual({ ok: true, value: undefined });
    expect(readData(BOOK_A)).toStrictEqual({ ...emptyData(BOOK_A), bookmarks: [bookmarkOf(1)] });
  });
});

describe('差し替えた fs（AtomicFs）', () => {
  it('書くとき、一時ファイルを作る・置き換える・フォルダを fsync する、の 3 つが、差し替えた fs を通る。成功のときは、消す操作は呼ばれない', async () => {
    seedFull();
    const fs = failingFs([]);

    expect(await makeStore({ fs }).savePosition(BOOK_A, positionOf(0.9))).toStrictEqual({
      ok: true,
      value: undefined,
    });

    const operations = fs.calls.map((call) => call.slice(0, call.indexOf(':')));
    expect(operations).toEqual(['createExclusive', 'rename', 'syncDirectory']);
    expect(fs.calls.find((call) => call.startsWith('rename:'))).toBe(`rename:${fileOf(BOOK_A)}`);
    expect(fs.calls.find((call) => call.startsWith('syncDirectory:'))).toBe(
      `syncDirectory:${userdataDir()}`,
    );
  });

  it('置き換えに失敗すると、残った一時ファイルを消す操作も、差し替えた fs を通る', async () => {
    seedFull();
    const fs = failingFs([{ operation: 'rename', error: errno('EIO') }]);

    failureOf(await makeStore({ fs }).savePosition(BOOK_A, positionOf(0.9)));

    const removed = fs.calls.filter((call) => call.startsWith('remove:'));
    expect(removed).toHaveLength(1);
    const tempPath = (removed[0] ?? '').slice('remove:'.length);
    expect(dirname(tempPath)).toBe(userdataDir());
    expect(basename(tempPath)).toMatch(TEMP_NAME);
  });
});

describe('失敗', () => {
  const FAILURES: [string, string][] = [
    ['ENOSPC', 'DISK_FULL'],
    ['EACCES', 'PERMISSION_DENIED'],
    ['EPERM', 'PERMISSION_DENIED'],
    ['EIO', 'IO'],
  ];

  it('一時ファイルを作る・置き換える（rename）のそれぞれで失敗すると、種類に対応した失敗を返し、中身は変わらず、一時ファイルは残らない', async () => {
    for (const operation of ['createExclusive', 'rename'] as const) {
      for (const [errnoCode, code] of FAILURES) {
        const label = `${operation}:${errnoCode}`;
        const data = seedFull();
        const before = readText(BOOK_A);
        const fs = failingFs([{ operation, error: errno(errnoCode) }]);
        const store = makeStore({ fs });

        const error = failureOf(await store.savePosition(BOOK_A, positionOf(0.9)));

        expect(error.code, label).toBe(code);
        expect(readText(BOOK_A), label).toBe(before);
        expect(userdataFiles(), label).toEqual([`${BOOK_A}.json`]);

        // 失敗のあとの操作は、成功する（注入は、1 回だけ）
        expect(await store.savePosition(BOOK_A, positionOf(0.9)), label).toStrictEqual({
          ok: true,
          value: undefined,
        });
        expect(readData(BOOK_A), label).toStrictEqual({ ...data, position: positionOf(0.9) });
      }
    }
  });

  it('userdata フォルダがなければ、書く操作は IO（ENOENT）で、フォルダを作らない', async () => {
    rmSync(userdataDir(), { recursive: true });

    const error = failureOf(await makeStore().savePosition(BOOK_A, positionOf(0.5)));

    expect(error).toStrictEqual({ code: 'IO', detail: 'ENOENT' });
    expect(existsSync(userdataDir())).toBe(false);
  });
});

describe('強制終了の地点（userdata:before-rename）', () => {
  /** 地点に来るたびに、名前と、そのときのディスクの状態を残す。 */
  function recorder(): {
    crashPoint: CrashPoint;
    names: CrashPointName[];
    states: { file: string | null; files: string[]; temp: string | null; snapshot: string }[];
  } {
    const names: CrashPointName[] = [];
    const states: {
      file: string | null;
      files: string[];
      temp: string | null;
      snapshot: string;
    }[] = [];
    return {
      names,
      states,
      crashPoint: (name) => {
        names.push(name);
        const files = userdataFiles();
        const tempName = files.find((file) => TEMP_NAME.test(file));
        states.push({
          file: existsSync(fileOf(BOOK_A)) ? readText(BOOK_A) : null,
          files,
          temp: tempName === undefined ? null : readFileSync(join(userdataDir(), tempName), 'utf8'),
          snapshot: snapshotOf(fixture, `crash-${String(names.length)}`),
        });
      },
    };
  }

  /** 蔵書に、本を載せる（回収は、索引に載らない userdata を消す）。 */
  async function registerBooks(): Promise<void> {
    const library = createLibraryStore({ generationRoot: fixture.generationRoot, books: [] });
    await library.transact((transaction) => transaction.replace([bookOf('a'), bookOf('b')]));
  }

  it('書くたびに 1 回、一時ファイルを書いたあと・rename の前に呼ばれる。そのとき、<id>.json は変更前のまま', async () => {
    seedFull();
    const before = readText(BOOK_A);
    const { crashPoint, names, states } = recorder();

    valueOf(await makeStore({ crashPoint }).savePosition(BOOK_A, positionOf(0.8)));

    expect(names).toEqual(['userdata:before-rename']);
    const [state] = states;
    expect(state?.file).toBe(before);
    expect(state?.files.filter((file) => TEMP_NAME.test(file))).toHaveLength(1);
    // 一時ファイルは、変更後の中身を、すでに書き終えている
    expect(state?.temp).toBe(textOf({ ...readData(BOOK_A), position: positionOf(0.8) }));
    // 呼び終えたあとは、置き換わっていて、一時ファイルは残らない
    expect(readData(BOOK_A).position).toEqual(positionOf(0.8));
    expect(userdataFiles()).toEqual([`${BOOK_A}.json`]);
  });

  it('upsert・delete のどれでも、変えて書くときは 1 回ずつ呼ばれる', async () => {
    const { crashPoint, names } = recorder();
    const store = makeStore({ crashPoint });

    valueOf(await store.savePosition(BOOK_A, positionOf(0.1)));
    valueOf(await store.upsertBookmark(BOOK_A, bookmarkOf(1)));
    valueOf(await store.deleteBookmark(BOOK_A, idOf(1) as BookmarkId));
    valueOf(await store.upsertHighlight(BOOK_A, highlightOf(1)));
    valueOf(await store.deleteHighlight(BOOK_A, idOf(1) as AnnotationId));

    expect(names).toEqual(Array.from({ length: 5 }, () => 'userdata:before-rename'));
  });

  it('読むだけの操作と、何も書かない操作（ない id の delete）では、呼ばれない', async () => {
    seedFull();
    const { crashPoint, names } = recorder();
    const store = makeStore({ crashPoint });

    valueOf(await store.load(BOOK_A));
    valueOf(await store.load(BOOK_B));
    valueOf(await store.deleteBookmark(BOOK_A, idOf(99) as BookmarkId));
    valueOf(await store.deleteHighlight(BOOK_B, idOf(99) as AnnotationId));

    expect(names).toEqual([]);
  });

  it('地点の時点の写しを開き直すと（回収を含む）、<id>.json は変更前の中身で、一時ファイルは残らない', async () => {
    seedFull();
    await registerBooks();
    const before = readText(BOOK_A);
    const { crashPoint, states } = recorder();

    valueOf(await makeStore({ crashPoint }).upsertBookmark(BOOK_A, bookmarkOf(5)));

    const snapshot = states[0]?.snapshot;
    if (snapshot === undefined) throw new Error('地点の写しがあるはず');
    const reopened = await openFolder(snapshot);
    const restored = join(reopened.generationRoot, 'userdata');
    expect(readdirSync(restored).sort()).toEqual([`${BOOK_A}.json`]);
    expect(readFileSync(join(restored, `${BOOK_A}.json`), 'utf8')).toBe(before);
    // 同じ操作を、もう一度行うと、1 件だけ増える（再試行）
    const retried = createUserDataStore({ generationRoot: reopened.generationRoot });
    valueOf(await retried.upsertBookmark(BOOK_A, bookmarkOf(5)));
    valueOf(await retried.upsertBookmark(BOOK_A, bookmarkOf(5)));
    expect(valueOf(await retried.load(BOOK_A)).bookmarks).toEqual([
      bookmarkOf(1),
      bookmarkOf(2),
      bookmarkOf(5),
    ]);
  });

  it('地点のあとで rename が失敗すると、失敗を返し、中身は変わらず、一時ファイルが残らない', async () => {
    seedFull();
    const before = readText(BOOK_A);
    const { crashPoint, names } = recorder();
    const fs = failingFs([{ operation: 'rename', error: errno('ENOSPC') }]);

    const error = failureOf(
      await makeStore({ crashPoint, fs }).savePosition(BOOK_A, positionOf(0.8)),
    );

    expect(names).toEqual(['userdata:before-rename']);
    expect(error.code).toBe('DISK_FULL');
    expect(readText(BOOK_A)).toBe(before);
    expect(userdataFiles()).toEqual([`${BOOK_A}.json`]);
  });
});
