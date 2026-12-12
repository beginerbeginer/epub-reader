import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { OpenedDataFolder } from '../../src/main/storage/data-folder.ts';
import type { DataFolderState } from '../../src/main/storage/data-folder-holder.ts';
import { libraryFilePath, userdataFilePath } from '../../src/main/storage/data-layout.ts';
import { createDataSessionSource } from '../../src/main/storage/data-session.ts';
import type { DataSession, DataSessionSource } from '../../src/main/storage/data-session.ts';
import { SETTINGS_QUEUE_KEY } from '../../src/main/storage/settings-store.ts';
import { userdataQueueKey } from '../../src/main/storage/userdata-store.ts';
import { DEFAULT_SETTINGS, SCHEMA_VERSION } from '../../src/shared/constants.ts';
import { err } from '../../src/shared/result.ts';
import type { AppError } from '../../src/shared/types/errors.ts';
import type { BookId, Cfi, IsoDateTime } from '../../src/shared/types/ids.ts';
import type { ReadingPosition } from '../../src/shared/types/user-data.ts';
import { bookOf, createFixture } from './support/library-fixture.ts';
import type { Fixture } from './support/library-fixture.ts';

// データフォルダを開いたあとの、書き手の束（詳細設計§6.5「取り込みと蔵書の経路の処理」。M2-08e1）。
// データフォルダの部品（`DataFolderHolder`）は、状態だけを返す偽物にして、状態を試験が書き換える。`open` の状態に入れる
// 結果は、本物の `openDataFolder` で、一時フォルダに開いたもの（有効世代のフォルダと、作業領域の置き場所が、本物）。
//
// あえてやらなかったこと：
// - 本物の `DataFolderHolder`（`open()` が、実際に開く部品）を通すこと。束が読むのは、`state()` だけ。開く部品は、
//   tests/main/data-folder-holder.test.ts が確かめる。
// - 索引の書き込みの細かい規則（検査、失敗、直列）。tests/main/storage-library-store.test.ts が確かめる。ここでは、
//   束の索引が、有効世代の `library.json` に、つながっていることだけを見る。

/** 開く前の失敗の `detail`（詳細設計§6.5）。 */
const NOT_OPEN_DETAIL = 'DATA_FOLDER_NOT_OPEN';

const fixtures: Fixture[] = [];

async function newFixture(): Promise<Fixture> {
  const fixture = await createFixture();
  fixtures.push(fixture);
  return fixture;
}

afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.cleanup();
});

const idOf = (char: string): string => char.repeat(64);

/** 開いた結果に、本を載せた形（索引の、はじめの中身）。 */
function openedWith(fixture: Fixture, ...chars: string[]): OpenedDataFolder {
  return {
    ...fixture.opened,
    library: { ...fixture.opened.library, books: chars.map((char) => bookOf(char)) },
  };
}

interface FakeHolder {
  readonly holder: { readonly state: () => DataFolderState };
  readonly set: (next: DataFolderState) => void;
}

/** 状態を、試験が書き換えられる、データフォルダの部品の偽物。 */
function holderOf(initial: DataFolderState): FakeHolder {
  let current = initial;
  return {
    holder: { state: () => current },
    set: (next) => {
      current = next;
    },
  };
}

/** 束を取る。使えない状態なら、試験の失敗にする。 */
function usable(source: DataSessionSource): DataSession {
  const result = source();
  if (!result.ok) throw new Error(`束が使えるはず：${result.error.code}`);
  return result.value;
}

const idsOf = (session: DataSession): string[] => session.store.list().map((book) => book.id);

describe('createDataSessionSource（開いたあとの、書き手の束）', () => {
  it('開く前（pending）は、IO の失敗（DATA_FOLDER_NOT_OPEN）を返す', () => {
    const { holder } = holderOf({ kind: 'pending' });

    expect(createDataSessionSource(holder)()).toStrictEqual(
      err({ code: 'IO', detail: NOT_OPEN_DETAIL }),
    );
  });

  it('開けたとき（open）は、有効世代のフォルダ・作業領域・蔵書の索引を返す', async () => {
    const fixture = await newFixture();
    const opened = openedWith(fixture, 'a', 'b');

    const session = usable(createDataSessionSource(holderOf({ kind: 'open', opened }).holder));

    expect(session.generationRoot).toBe(fixture.generationRoot);
    expect(session.workDir).toBe(fixture.workDir);
    expect(idsOf(session)).toEqual([idOf('a'), idOf('b')]);
  });

  it('同じ opened の間は、何度呼んでも、同じ索引（同じ store）を返す', async () => {
    const fixture = await newFixture();
    const source = createDataSessionSource(
      holderOf({ kind: 'open', opened: openedWith(fixture, 'a') }).holder,
    );

    const first = usable(source);
    const second = usable(source);

    expect(second.store).toBe(first.store);
    expect(second.generationRoot).toBe(first.generationRoot);
    expect(second.workDir).toBe(first.workDir);
  });

  it('別の opened になったら、新しい索引を作る（新しい世代の本だけが載り、前の索引の本は載らない）', async () => {
    const first = await newFixture();
    const second = await newFixture();
    const { holder, set } = holderOf({ kind: 'open', opened: openedWith(first, 'a') });
    const source = createDataSessionSource(holder);
    const before = usable(source);

    set({ kind: 'open', opened: openedWith(second, 'b') });
    const after = usable(source);

    expect(after.store).not.toBe(before.store);
    expect(after.generationRoot).toBe(second.generationRoot);
    expect(after.workDir).toBe(second.workDir);
    expect(idsOf(after)).toEqual([idOf('b')]);
    expect(idsOf(before)).toEqual([idOf('a')]);
  });

  it('呼ぶたびに、今の状態を見る（pending のあとで open になると使え、unavailable になると失敗を返す）', async () => {
    const fixture = await newFixture();
    const failure: AppError = { code: 'IO', detail: 'ACTIVE_INVALID' };
    const { holder, set } = holderOf({ kind: 'pending' });
    const source = createDataSessionSource(holder);
    expect(source().ok).toBe(false);

    set({ kind: 'open', opened: openedWith(fixture, 'a') });
    expect(source().ok).toBe(true);

    // 本番では、開く処理は 1 回で、open のあとに unavailable にはならない。部品が、状態を覚え込まないことを見る
    set({ kind: 'unavailable', error: failure });
    expect(source()).toStrictEqual(err(failure));
  });

  it('開けなかったとき（unavailable）は、その失敗を、detail・rejectReason も含めて、そのまま返す', () => {
    const errors: readonly AppError[] = [
      { code: 'IO', detail: 'ACTIVE_INVALID' },
      { code: 'SCHEMA_UNKNOWN', detail: 'LIBRARY_SCHEMA' },
      { code: 'DISK_FULL' },
      { code: 'PERMISSION_DENIED', detail: 'DATA_ROOT' },
      { code: 'IMPORT_REJECTED', rejectReason: 'NOT_EPUB' },
    ];

    for (const error of errors) {
      const { holder } = holderOf({ kind: 'unavailable', error });
      expect(createDataSessionSource(holder)(), error.code).toStrictEqual(err(error));
    }
  });

  it('開けなかったときの失敗は、写しで返す（受け取った側が書き換えても、次の結果も、部品の状態も、変わらない）', () => {
    const error: AppError = { code: 'IO', detail: 'ACTIVE_INVALID' };
    const source = createDataSessionSource(holderOf({ kind: 'unavailable', error }).holder);
    const first = source();
    if (first.ok) throw new Error('失敗のはず');

    first.error.code = 'DISK_FULL';
    first.error.detail = '書き換えた';

    expect(source()).toStrictEqual(err({ code: 'IO', detail: 'ACTIVE_INVALID' }));
    expect(error).toStrictEqual({ code: 'IO', detail: 'ACTIVE_INVALID' });
  });

  it('索引への書き込みは、有効世代の library.json に届く', async () => {
    const fixture = await newFixture();
    const session = usable(
      createDataSessionSource(holderOf({ kind: 'open', opened: fixture.opened }).holder),
    );

    const replaced = await session.store.transact((transaction) =>
      transaction.replace([...transaction.books, bookOf('c')]),
    );

    expect(replaced.ok).toBe(true);
    const written = JSON.parse(readFileSync(libraryFilePath(fixture.generationRoot), 'utf8')) as {
      books: { id: string }[];
    };
    expect(written.books.map((book) => book.id)).toEqual([idOf('c')]);
  });
});

// 束の、読書データの書き手（`userData`）と、書き込みのキュー（`queue`）（詳細設計§6.5。M2-10b）。
// 書き手とキューの細かい規則は、tests/main/storage-userdata-store.test.ts・storage-write-queue.test.ts が確かめる。
// ここでは、束が、それらを、索引と同じ持ち主・同じキューで持つことだけを見る。

const POSITION: ReadingPosition = {
  cfi: 'epubcfi(/6/4!/4/2/1:0)' as Cfi,
  progress: 0.5,
  chapterTitle: null,
  updatedAt: '2026-12-11T09:30:00.000Z' as IsoDateTime,
};

/** 約束を、外から解決できるようにする。 */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** 待っている処理が、進めるだけ進む。 */
const settle = (): Promise<void> => new Promise((done) => setImmediate(done));

describe('createDataSessionSource（読書データの書き手と、書き込みのキュー。M2-10b）', () => {
  it('同じ opened の間は、同じ userData・同じ queue を返す。別の opened になったら、新しいものを作る', async () => {
    const first = await newFixture();
    const second = await newFixture();
    const { holder, set } = holderOf({ kind: 'open', opened: openedWith(first, 'a') });
    const source = createDataSessionSource(holder);
    const before = usable(source);

    expect(usable(source).userData).toBe(before.userData);
    expect(usable(source).queue).toBe(before.queue);

    set({ kind: 'open', opened: openedWith(second, 'b') });
    const after = usable(source);

    expect(after.userData).not.toBe(before.userData);
    expect(after.queue).not.toBe(before.queue);
  });

  it('読書データの書き込みは、有効世代の userdata/<id>.json に届く', async () => {
    const fixture = await newFixture();
    const session = usable(
      createDataSessionSource(holderOf({ kind: 'open', opened: openedWith(fixture, 'a') }).holder),
    );
    const bookId = idOf('a') as BookId;

    const saved = await session.userData.savePosition(bookId, POSITION);

    expect(saved.ok).toBe(true);
    expect(
      JSON.parse(readFileSync(userdataFilePath(fixture.generationRoot, bookId), 'utf8')),
    ).toStrictEqual({
      schemaVersion: SCHEMA_VERSION,
      bookId,
      position: POSITION,
      bookmarks: [],
      highlights: [],
    });
  });

  it('索引の transact は、束の queue に積まれる：queue.drain() は、transact の終わりを待つ', async () => {
    const fixture = await newFixture();
    const session = usable(
      createDataSessionSource(holderOf({ kind: 'open', opened: openedWith(fixture, 'a') }).holder),
    );
    const gate = deferred();
    const running = session.store.transact(() => gate.promise);
    const drained = session.queue.drain();
    let finished = false;
    void drained.then(() => {
      finished = true;
    });

    await settle();
    expect(finished).toBe(false);

    gate.resolve();
    await running;
    await drained;
    expect(finished).toBe(true);
  });

  it('読書データの操作は、束の queue の、キー userdata:<bookId> に積まれる（同じ本は、そのキーの処理が終わるまで待ち、違う本は進む）', async () => {
    const fixture = await newFixture();
    const session = usable(
      createDataSessionSource(
        holderOf({ kind: 'open', opened: openedWith(fixture, 'a', 'b') }).holder,
      ),
    );
    const bookA = idOf('a') as BookId;
    const bookB = idOf('b') as BookId;
    const gate = deferred();
    void session.queue.run(userdataQueueKey(bookA), () => gate.promise);

    const blocked = session.userData.savePosition(bookA, POSITION);
    const other = await session.userData.savePosition(bookB, POSITION);
    await settle();

    expect(other.ok).toBe(true);
    expect(existsSync(userdataFilePath(fixture.generationRoot, bookB))).toBe(true);
    expect(existsSync(userdataFilePath(fixture.generationRoot, bookA))).toBe(false);

    gate.resolve();
    expect((await blocked).ok).toBe(true);
    expect(existsSync(userdataFilePath(fixture.generationRoot, bookA))).toBe(true);
  });
});

describe('createDataSessionSource（設定の書き手。M2-10a）', () => {
  it('同じ opened の間は、同じ settings を返す。別の opened になったら、新しいものを作る', async () => {
    const first = await newFixture();
    const second = await newFixture();
    const { holder, set } = holderOf({ kind: 'open', opened: openedWith(first, 'a') });
    const source = createDataSessionSource(holder);
    const before = usable(source);

    expect(usable(source).settings).toBe(before.settings);

    set({ kind: 'open', opened: openedWith(second, 'b') });

    expect(usable(source).settings).not.toBe(before.settings);
  });

  it('設定の書き込みは、有効世代の settings.json に届き、束の queue のキー settings に積まれる', async () => {
    const fixture = await newFixture();
    const session = usable(
      createDataSessionSource(holderOf({ kind: 'open', opened: openedWith(fixture, 'a') }).holder),
    );
    const changed = { ...DEFAULT_SETTINGS, theme: 'dark' as const };
    const gate = deferred();
    void session.queue.run(SETTINGS_QUEUE_KEY, () => gate.promise);

    const blocked = session.settings.save(changed);
    let finished = false;
    void blocked.then(() => {
      finished = true;
    });
    // 書き込みは、何度かに分けて進む。十分に待っても終わらないことで、キューに積まれていることを確かめる
    for (let turn = 0; turn < 50; turn += 1) await settle();
    expect(finished).toBe(false);
    expect(
      JSON.parse(readFileSync(join(fixture.generationRoot, 'settings.json'), 'utf8')),
    ).toStrictEqual(DEFAULT_SETTINGS);

    gate.resolve();
    expect((await blocked).ok).toBe(true);
    expect(
      JSON.parse(readFileSync(join(fixture.generationRoot, 'settings.json'), 'utf8')),
    ).toStrictEqual(changed);
  });
});
