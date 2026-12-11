import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerBook } from '../../src/main/import/register.ts';
import type { BookToRegister, PlaceFs, RegisterContext } from '../../src/main/import/register.ts';
import type { CrashPointName } from '../../src/main/storage/crash-point.ts';
import { parseLibraryFile } from '../../src/main/storage/data-files.ts';
import { createLibraryStore } from '../../src/main/storage/library-store.ts';
import type { LibraryStore } from '../../src/main/storage/library-store.ts';
import { COVER_EXTENSIONS, SCHEMA_VERSION } from '../../src/shared/constants.ts';
import type { Book } from '../../src/shared/types/book.ts';
import {
  bytesOf,
  contentsOf,
  createFixture,
  errno,
  failingFs,
  infoOf,
  libraryIds,
  listTree,
  openFolder,
  snapshotOf,
  writeWorkFile,
} from './support/library-fixture.ts';
import type { FailRule, Fixture } from './support/library-fixture.ts';

// 蔵書への登録（詳細設計§9.4.2。M2-08c）。実際の一時フォルダに、データフォルダを作り、ディスクの状態で確かめる。
// 失敗は、PlaceFs・AtomicFs の偽物で、段階ごとに起こす（実際に容量を埋めたり、権限を外したりしない。root で動く環境では、
// 権限の検査が効かない）。強制終了の地点は、注入した crashPoint が、その時点のデータフォルダの写しを取って、例外で抜けることで
// 再現する（実際に終わるのは、実 Electron の試験。M2-08e）。

const BYTES_A = bytesOf(1);
const BYTES_B = bytesOf(2);
const COVER_BYTES = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const INFO_A = infoOf(BYTES_A);
const INFO_B = infoOf(BYTES_B, { title: '坊っちゃん', originalFileName: 'botchan.epub' });
const ID_A = INFO_A.id;
const ID_B = INFO_B.id;

/** 登録した本の、初期の userdata（詳細設計§9.4.2）。 */
const initialUserData = (bookId: string): string =>
  `${JSON.stringify({ schemaVersion: SCHEMA_VERSION, bookId, position: null, bookmarks: [], highlights: [] }, null, 2)}\n`;

let fixture: Fixture;
let store: LibraryStore;

beforeEach(async () => {
  fixture = await createFixture();
  store = makeStore();
});

afterEach(() => {
  fixture.cleanup();
});

function makeStore(
  fs?: PlaceFs,
  books: readonly Book[] = fixture.opened.library.books,
): LibraryStore {
  return createLibraryStore({
    generationRoot: fixture.generationRoot,
    books,
    ...(fs === undefined ? {} : { fs }),
  });
}

const context = (extra: Partial<RegisterContext> = {}): RegisterContext => ({
  generationRoot: fixture.generationRoot,
  store,
  ...extra,
});

/** 登録する本（作業コピーを作業領域に置く）。 */
function input(
  bytes: Uint8Array,
  info = infoOf(bytes),
  overrides: Partial<BookToRegister> = {},
  workName?: string,
): BookToRegister {
  return {
    book: info,
    workPath: writeWorkFile(fixture, bytes, workName),
    cover: null,
    ...overrides,
  };
}

const gen = (...parts: string[]): string => join(fixture.generationRoot, ...parts);

/** 何も登録していない世代の、フォルダとファイルの一覧。 */
const FRESH_TREE = ['books/', 'library.json', 'meta.json', 'settings.json', 'userdata/'];

/** 1 冊（`id`）を、表紙なしで登録した世代の、一覧。 */
const treeWith = (id: string, cover?: string): string[] =>
  [
    ...FRESH_TREE,
    `books/${id}/`,
    `books/${id}/book.epub`,
    ...(cover === undefined ? [] : [`books/${id}/${cover}`]),
    `userdata/${id}.json`,
  ].sort();

/** 呼ばれた地点を残す crashPoint。 */
function recordingCrashPoint(onPoint?: (name: CrashPointName) => void): {
  crashPoint: (name: CrashPointName) => void;
  names: CrashPointName[];
} {
  const names: CrashPointName[] = [];
  return {
    names,
    crashPoint: (name) => {
      names.push(name);
      onPoint?.(name);
    },
  };
}

describe('登録（imported）', () => {
  it('本体・初期の userdata・索引ができ、作業コピーは、作業領域から消える', async () => {
    const work = input(BYTES_A);
    const result = await registerBook(work, context());

    expect(result).toEqual({
      ok: true,
      value: { kind: 'imported', book: { ...INFO_A, coverPath: null } },
    });
    expect(readFileSync(gen('books', ID_A, 'book.epub'))).toEqual(Buffer.from(BYTES_A));
    expect(existsSync(work.workPath)).toBe(false);
    expect(listTree(fixture.workDir)).toEqual([]);
    expect(readFileSync(gen('userdata', `${ID_A}.json`), 'utf8')).toBe(initialUserData(ID_A));
    expect(listTree(fixture.generationRoot)).toEqual(treeWith(ID_A));

    // 索引：ディスクにも、メモリにも、1 件が加わる
    const parsed = parseLibraryFile(JSON.parse(readFileSync(gen('library.json'), 'utf8')));
    expect(parsed).toEqual({
      ok: true,
      value: { schemaVersion: SCHEMA_VERSION, books: [{ ...INFO_A, coverPath: null }] },
    });
    expect(store.list()).toEqual([{ ...INFO_A, coverPath: null }]);
  });

  it.each(COVER_EXTENSIONS)(
    '表紙（%s）があれば、books/<id>/cover.%s に置き、coverPath にする',
    async (extension) => {
      const work = input(BYTES_A, INFO_A, { cover: { extension, bytes: COVER_BYTES } });
      const result = await registerBook(work, context());

      const coverPath = `books/${ID_A}/cover.${extension}`;
      expect(result).toEqual({
        ok: true,
        value: { kind: 'imported', book: { ...INFO_A, coverPath } },
      });
      expect(readFileSync(gen(coverPath))).toEqual(Buffer.from(COVER_BYTES));
      expect(listTree(fixture.generationRoot)).toEqual(treeWith(ID_A, `cover.${extension}`));
      expect(store.list()).toEqual([{ ...INFO_A, coverPath }]);
      expect(libraryIds(fixture.generationRoot)).toEqual([ID_A]);
    },
  );

  it('book に coverPath が混ざっていても、cover から決める', async () => {
    const sneaky = { ...INFO_A, coverPath: `books/${ID_A}/cover.png` };
    const result = await registerBook(input(BYTES_A, sneaky), context());
    expect(result).toEqual({
      ok: true,
      value: { kind: 'imported', book: { ...INFO_A, coverPath: null } },
    });
    expect(store.list()[0]?.coverPath).toBeNull();
    expect(listTree(fixture.generationRoot)).toEqual(treeWith(ID_A));
  });

  it('本の項目（書誌・大きさ・日時）は、そのまま索引に入る', async () => {
    const info = infoOf(BYTES_A, {
      title: '',
      authors: [],
      language: null,
      pageProgressionDirection: 'default',
      originalFileName: '',
      fileSize: 0,
      lastOpenedAt: null,
    });
    const result = await registerBook(input(BYTES_A, info), context());
    expect(result).toEqual({
      ok: true,
      value: { kind: 'imported', book: { ...info, coverPath: null } },
    });
    expect(store.list()).toEqual([{ ...info, coverPath: null }]);
  });

  it('返った book の authors も、入力の authors も、あとで書き換えても、索引に響かない（索引の本と、同じ配列を指さない）', async () => {
    const info = infoOf(BYTES_A, { authors: ['夏目漱石'] });
    const result = await registerBook(input(BYTES_A, info), context());
    if (!result.ok || result.value.kind !== 'imported') throw new Error('登録できなかった');
    const { book } = result.value;
    const written = readFileSync(gen('library.json'), 'utf8');
    book.authors.push('芥川龍之介');
    info.authors.push('森鴎外');
    expect(store.list()[0]?.authors).toEqual(['夏目漱石']);
    expect(readFileSync(gen('library.json'), 'utf8')).toBe(written);
  });

  it('2 冊を続けて登録すると、2 件が、登録した順に並ぶ', async () => {
    await registerBook(input(BYTES_A, INFO_A, {}, 'a.epub'), context());
    await registerBook(input(BYTES_B, INFO_B, {}, 'b.epub'), context());
    expect(libraryIds(fixture.generationRoot)).toEqual([ID_A, ID_B]);
    expect(store.list().map((book) => book.id)).toEqual([ID_A, ID_B]);
    expect(readFileSync(gen('books', ID_B, 'book.epub'))).toEqual(Buffer.from(BYTES_B));
  });
});

describe('重複（duplicate）', () => {
  it('同じ id の 2 回目は、既存の本・注釈・索引を変えず、2 回目の作業コピーに触れない', async () => {
    await registerBook(
      input(BYTES_A, INFO_A, { cover: { extension: 'png', bytes: COVER_BYTES } }, 'first.epub'),
      context(),
    );
    // 利用者が、注釈を書いたあとの状態
    writeFileSync(gen('userdata', `${ID_A}.json`), '{"notes":"利用者の注釈"}\n');
    const before = contentsOf(fixture.generationRoot);
    const listBefore = store.list();

    const second = input(BYTES_A, { ...INFO_A, title: '別の題名', fileSize: 1 }, {}, 'second.epub');
    const { crashPoint, names } = recordingCrashPoint();
    const result = await registerBook(second, context({ crashPoint }));

    expect(result).toEqual({ ok: true, value: { kind: 'duplicate' } });
    expect(contentsOf(fixture.generationRoot)).toEqual(before);
    expect(store.list()).toEqual(listBefore);
    expect(readFileSync(second.workPath)).toEqual(Buffer.from(BYTES_A));
    expect(names).toEqual(['import:after-copy']);
  });

  it('同時に始めた同じ id の 2 件は、1 件が imported、1 件が duplicate（1 冊になる）', async () => {
    const first = input(BYTES_A, INFO_A, {}, 'first.epub');
    const second = input(BYTES_A, { ...INFO_A, title: '別の題名' }, {}, 'second.epub');
    const [r1, r2] = await Promise.all([
      registerBook(first, context()),
      registerBook(second, context()),
    ]);
    expect(r1).toEqual({
      ok: true,
      value: { kind: 'imported', book: { ...INFO_A, coverPath: null } },
    });
    expect(r2).toEqual({ ok: true, value: { kind: 'duplicate' } });
    expect(libraryIds(fixture.generationRoot)).toEqual([ID_A]);
    expect(store.list()[0]?.title).toBe(INFO_A.title);
    expect(existsSync(first.workPath)).toBe(false);
    expect(existsSync(second.workPath)).toBe(true);
    expect(listTree(fixture.generationRoot)).toEqual(treeWith(ID_A));
  });

  it('同時に始めた違う id の 2 件は、どちらも imported（呼んだ順）', async () => {
    const [r1, r2] = await Promise.all([
      registerBook(input(BYTES_A, INFO_A, {}, 'a.epub'), context()),
      registerBook(input(BYTES_B, INFO_B, {}, 'b.epub'), context()),
    ]);
    expect(r1.ok && r1.value.kind).toBe('imported');
    expect(r2.ok && r2.value.kind).toBe('imported');
    expect(libraryIds(fixture.generationRoot)).toEqual([ID_A, ID_B]);
  });
});

describe('強制終了の地点', () => {
  it('after-copy → after-place → after-index の順に、1 回ずつ呼ぶ', async () => {
    const { crashPoint, names } = recordingCrashPoint();
    await registerBook(input(BYTES_A), context({ crashPoint }));
    expect(names).toEqual(['import:after-copy', 'import:after-place', 'import:after-index']);
  });

  it('各地点の時点で、ディスクの状態が、詳細設計§9.4.2 のとおり', async () => {
    const work = input(BYTES_A, INFO_A, { cover: { extension: 'jpg', bytes: COVER_BYTES } });
    const states: Record<string, unknown> = {};
    const { crashPoint } = recordingCrashPoint((name) => {
      states[name] = {
        workCopy: existsSync(work.workPath),
        bookFile: existsSync(gen('books', ID_A, 'book.epub')),
        cover: existsSync(gen('books', ID_A, 'cover.jpg')),
        userdata: existsSync(gen('userdata', `${ID_A}.json`)),
        indexed: libraryIds(fixture.generationRoot).includes(ID_A),
        listed: store.list().some((book) => book.id === ID_A),
      };
    });
    await registerBook(work, context({ crashPoint }));

    const absent = {
      bookFile: false,
      cover: false,
      userdata: false,
      indexed: false,
      listed: false,
    };
    expect(states).toEqual({
      'import:after-copy': { workCopy: true, ...absent },
      'import:after-place': {
        workCopy: false,
        bookFile: true,
        cover: true,
        userdata: true,
        indexed: false,
        listed: false,
      },
      'import:after-index': {
        workCopy: false,
        bookFile: true,
        cover: true,
        userdata: true,
        indexed: true,
        listed: true,
      },
    });
  });

  describe('止まった地点の写しを、開き直す（再起動）', () => {
    /** 地点で、写しを取って、例外で抜ける。 */
    async function crashAt(
      point: CrashPointName,
    ): Promise<{ snapshotRoot: string; work: BookToRegister }> {
      const work = input(BYTES_A, INFO_A, { cover: { extension: 'png', bytes: COVER_BYTES } });
      let snapshotRoot = '';
      const crashPoint = (name: CrashPointName): void => {
        if (name !== point) return;
        snapshotRoot = snapshotOf(fixture, `crash-${basename(point)}`);
        throw new Error('強制終了');
      };
      await expect(registerBook(work, context({ crashPoint }))).rejects.toThrow('強制終了');
      return { snapshotRoot, work };
    }

    /** 開き直した世代で、同じ本を、新しい作業コピーで、もう一度登録する（再試行）。 */
    async function retry(snapshotRoot: string): Promise<{
      kind: string;
      ids: string[];
    }> {
      const reopened = await openFolder(snapshotRoot);
      const retryStore = createLibraryStore({
        generationRoot: reopened.generationRoot,
        books: reopened.library.books,
      });
      mkdirSync(join(snapshotRoot, 'work'), { recursive: true });
      const workPath = join(snapshotRoot, 'work', 'retry.epub');
      writeFileSync(workPath, BYTES_A);
      const result = await registerBook(
        {
          book: INFO_A,
          workPath,
          cover: { extension: 'png', bytes: COVER_BYTES },
        },
        { generationRoot: reopened.generationRoot, store: retryStore },
      );
      if (!result.ok) throw new Error('再試行が失敗した');
      return { kind: result.value.kind, ids: libraryIds(reopened.generationRoot) };
    }

    it.each(['import:after-copy', 'import:after-place'] as const)(
      '%s：開き直すと未登録で、配置したもの・作業コピーが残らない。再試行で 1 冊になる',
      async (point) => {
        const { snapshotRoot, work } = await crashAt(point);
        const reopened = await openFolder(snapshotRoot);

        expect(reopened.library.books).toEqual([]);
        expect(listTree(reopened.generationRoot)).toEqual(FRESH_TREE);
        expect(listTree(join(snapshotRoot, 'work'))).toEqual([]);

        expect(await retry(snapshotRoot)).toEqual({ kind: 'imported', ids: [ID_A] });

        // 例外で抜けた、元のデータフォルダ：配置したものは消え、索引は変わらない
        expect(listTree(fixture.generationRoot)).toEqual(FRESH_TREE);
        expect(store.list()).toEqual([]);
        expect(libraryIds(fixture.generationRoot)).toEqual([]);
        expect(existsSync(work.workPath)).toBe(point === 'import:after-copy');
      },
    );

    it('import:after-index：開き直すと登録ずみ（開ける 1 冊）。再試行は duplicate で、1 冊のまま', async () => {
      const { snapshotRoot } = await crashAt('import:after-index');
      const reopened = await openFolder(snapshotRoot);

      expect(reopened.library.books.map((book) => book.id)).toEqual([ID_A]);
      expect(readFileSync(join(reopened.generationRoot, 'books', ID_A, 'book.epub'))).toEqual(
        Buffer.from(BYTES_A),
      );
      expect(readFileSync(join(reopened.generationRoot, 'userdata', `${ID_A}.json`), 'utf8')).toBe(
        initialUserData(ID_A),
      );
      expect(listTree(join(snapshotRoot, 'work'))).toEqual([]);

      expect(await retry(snapshotRoot)).toEqual({ kind: 'duplicate', ids: [ID_A] });

      // 確定のあとの例外では、登録した本を消さない
      expect(store.list().map((book) => book.id)).toEqual([ID_A]);
      expect(libraryIds(fixture.generationRoot)).toEqual([ID_A]);
      expect(listTree(fixture.generationRoot)).toEqual(treeWith(ID_A, 'cover.png'));
    });
  });
});

describe('失敗の注入（未登録のまま、配置したものを消す）', () => {
  interface Step {
    name: string;
    /** 置き換えの失敗を、PlaceFs（配置）と AtomicFs（索引）の、どちらに入れるか。 */
    target: 'place' | 'index';
    operation: FailRule['operation'];
    match: (path: string) => boolean;
    /** 失敗のあと、作業コピーが、作業領域に残るか（本体を移す前の失敗なら、残る）。 */
    workCopyRemains: boolean;
  }
  const STEPS: Step[] = [
    {
      name: 'books/<id> を作る',
      target: 'place',
      operation: 'makeDirectory',
      match: (path) => path.endsWith(`/books/${ID_A}`),
      workCopyRemains: true,
    },
    {
      name: '表紙の一時ファイルを作る',
      target: 'place',
      operation: 'createExclusive',
      match: (path) => basename(path).startsWith('.cover.png.'),
      workCopyRemains: true,
    },
    {
      name: '表紙を置き換える',
      target: 'place',
      operation: 'rename',
      match: (path) => path.endsWith('/cover.png'),
      workCopyRemains: true,
    },
    {
      name: 'userdata のフォルダを作る',
      target: 'place',
      operation: 'makeDirectory',
      match: (path) => path.endsWith('/userdata'),
      workCopyRemains: true,
    },
    {
      name: 'userdata の一時ファイルを作る',
      target: 'place',
      operation: 'createExclusive',
      match: (path) => basename(path).startsWith(`.${ID_A}.json.`),
      workCopyRemains: true,
    },
    {
      name: 'userdata を置き換える',
      target: 'place',
      operation: 'rename',
      match: (path) => path.endsWith(`/${ID_A}.json`),
      workCopyRemains: true,
    },
    {
      name: '本体を、作業領域から移す',
      target: 'place',
      operation: 'rename',
      match: (path) => path.endsWith('/book.epub'),
      workCopyRemains: true,
    },
    {
      name: '索引の一時ファイルを作る',
      target: 'index',
      operation: 'createExclusive',
      match: (path) => basename(path).startsWith('.library.json.'),
      workCopyRemains: false,
    },
    {
      name: '索引を置き換える',
      target: 'index',
      operation: 'rename',
      match: (path) => path.endsWith('/library.json'),
      workCopyRemains: false,
    },
  ];
  const ERRORS: [string, 'DISK_FULL' | 'PERMISSION_DENIED' | 'THROWN'][] = [
    ['ENOSPC', 'DISK_FULL'],
    ['EACCES', 'PERMISSION_DENIED'],
    ['EPERM', 'PERMISSION_DENIED'],
    ['EIO', 'THROWN'],
  ];
  const CASES = STEPS.flatMap((step) =>
    ERRORS.map(([code, expected]) => [step, code, expected] as const),
  );

  it.each(CASES)('%o で %s が起きると', async (step, code, expected) => {
    const rule: FailRule = { operation: step.operation, match: step.match, error: errno(code) };
    const placeFs = failingFs(step.target === 'place' ? [rule] : []);
    store = makeStore(step.target === 'index' ? failingFs([rule]) : undefined);
    const work = input(BYTES_A, INFO_A, { cover: { extension: 'png', bytes: COVER_BYTES } });
    const listBefore = store.list();
    const libraryBefore = readFileSync(gen('library.json'), 'utf8');

    const attempt = registerBook(work, context({ fs: placeFs }));
    if (expected === 'THROWN') {
      await expect(attempt).rejects.toThrow();
    } else {
      expect(await attempt).toEqual({ ok: false, error: expected });
    }

    // 未登録のまま、配置したものは、残らない
    expect(store.list()).toEqual(listBefore);
    expect(readFileSync(gen('library.json'), 'utf8')).toBe(libraryBefore);
    expect(listTree(fixture.generationRoot)).toEqual(FRESH_TREE);
    expect(existsSync(work.workPath)).toBe(step.workCopyRemains);

    // 失敗は 1 回だけ。登録し直すと、1 冊になる
    const again = input(
      BYTES_A,
      INFO_A,
      { cover: { extension: 'png', bytes: COVER_BYTES } },
      'again.epub',
    );
    const result = await registerBook(again, context());
    expect(result.ok && result.value.kind).toBe('imported');
    expect(libraryIds(fixture.generationRoot)).toEqual([ID_A]);
    expect(listTree(fixture.generationRoot)).toEqual(treeWith(ID_A, 'cover.png'));
  });

  it('後始末の消す操作が失敗しても、元の失敗を返す。同じ世代で、登録し直せる', async () => {
    const placeFs = failingFs([
      { operation: 'rename', match: (path) => path.endsWith('/book.epub'), error: errno('ENOSPC') },
      // 1 回目の消す操作は、配置の前の「前の残り」。2 回目が、失敗のあとの後始末
      { operation: 'removeTree', nth: 2, error: errno('EIO') },
    ]);
    const work = input(BYTES_A);
    const result = await registerBook(work, context({ fs: placeFs }));
    expect(result).toEqual({ ok: false, error: 'DISK_FULL' });
    expect(store.list()).toEqual([]);

    // 消せなかった前の残り（books/<id>/）があっても、登録し直せる（残りは、登録の前に消す）
    expect(existsSync(gen('books', ID_A))).toBe(true);
    const again = await registerBook(input(BYTES_A, INFO_A, {}, 'again.epub'), context());
    expect(again.ok && again.value.kind).toBe('imported');
    expect(listTree(fixture.generationRoot)).toEqual(treeWith(ID_A));
  });
});

describe('後始末の失敗', () => {
  it('userdata の後始末が失敗しても、元の失敗を返す。残った userdata は、登録し直すと、初期の中身になる', async () => {
    const placeFs = failingFs([
      { operation: 'rename', match: (path) => path.endsWith('/book.epub'), error: errno('ENOSPC') },
      // 配置の失敗のあとの、userdata の後始末（ほかに、この操作を呼ぶ処理は、動かない）
      { operation: 'remove', error: errno('EIO') },
    ]);
    const result = await registerBook(input(BYTES_A), context({ fs: placeFs }));
    expect(result).toEqual({ ok: false, error: 'DISK_FULL' });
    expect(store.list()).toEqual([]);
    expect(existsSync(gen('userdata', `${ID_A}.json`))).toBe(true);

    writeFileSync(gen('userdata', `${ID_A}.json`), '{"notes":"残り"}\n');
    const again = await registerBook(input(BYTES_A, INFO_A, {}, 'again.epub'), context());
    expect(again.ok && again.value.kind).toBe('imported');
    expect(readFileSync(gen('userdata', `${ID_A}.json`), 'utf8')).toBe(initialUserData(ID_A));
  });
});

describe('前の残り', () => {
  it('索引にない id の books/<id>/ が残っていれば消し、userdata/<id>.json が残っていれば置き換えてから登録する（前の注釈を、引き継がない）', async () => {
    mkdirSync(gen('books', ID_A), { recursive: true });
    writeFileSync(gen('books', ID_A, 'book.epub'), 'OLD BOOK');
    writeFileSync(gen('books', ID_A, 'cover.webp'), 'OLD COVER');
    writeFileSync(gen('books', ID_A, 'stale.txt'), 'STALE');
    writeFileSync(gen('userdata', `${ID_A}.json`), '{"notes":"前の持ち主の注釈"}\n');

    const result = await registerBook(input(BYTES_A), context());

    expect(result.ok && result.value.kind).toBe('imported');
    expect(readFileSync(gen('books', ID_A, 'book.epub'))).toEqual(Buffer.from(BYTES_A));
    expect(readFileSync(gen('userdata', `${ID_A}.json`), 'utf8')).toBe(initialUserData(ID_A));
    expect(listTree(fixture.generationRoot)).toEqual(treeWith(ID_A));
  });

  it('前の残りを消せなかったときは、配置せずに、失敗を返す（権限）', async () => {
    mkdirSync(gen('books', ID_A), { recursive: true });
    const placeFs = failingFs([{ operation: 'removeTree', error: errno('EACCES') }]);
    const work = input(BYTES_A);
    const result = await registerBook(work, context({ fs: placeFs }));
    expect(result).toEqual({ ok: false, error: 'PERMISSION_DENIED' });
    expect(store.list()).toEqual([]);
    expect(existsSync(work.workPath)).toBe(true);
    expect(existsSync(gen('books', ID_A, 'book.epub'))).toBe(false);
  });
});

describe('呼ぶ側のまちがい（形の違う本）', () => {
  const INVALID: [string, Partial<Omit<Book, 'coverPath'>>][] = [
    ['id が、小文字の 16 進 64 桁でない', { id: 'zz' as Book['id'] }],
    ['日時が、日時でない', { importedAt: 'きのう' as Book['importedAt'] }],
    ['大きさが負', { fileSize: -1 }],
  ];

  it.each(INVALID)(
    '%s → 例外。何も配置せず、作業コピーも、索引も、そのまま',
    async (_name, overrides) => {
      const work = input(BYTES_A, { ...INFO_A, ...overrides });
      const listBefore = store.list();
      const { crashPoint, names } = recordingCrashPoint();
      await expect(registerBook(work, context({ crashPoint }))).rejects.toThrow(
        '登録する本の形が違う',
      );
      expect(names).toEqual(['import:after-copy']);
      expect(listTree(fixture.generationRoot)).toEqual(FRESH_TREE);
      expect(existsSync(work.workPath)).toBe(true);
      expect(store.list()).toEqual(listBefore);
      expect(libraryIds(fixture.generationRoot)).toEqual([]);
    },
  );
});
