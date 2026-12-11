import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpenedDataFolder, openDataFolder } from '../../src/main/storage/data-folder.ts';
import {
  createDataFolderHolder,
  describeUnavailable,
} from '../../src/main/storage/data-folder-holder.ts';
import { GENERATION_ID_PATTERN, SCHEMA_VERSION } from '../../src/shared/constants.ts';
import { err, ok } from '../../src/shared/result.ts';
import type { Result } from '../../src/shared/result.ts';
import type { AppError } from '../../src/shared/types/errors.ts';
import type { GenerationId } from '../../src/shared/types/ids.ts';
import { SEEDED_BOOK_ID, seedBrokenDataFolder, snapshotTree } from './support/data-folder-tree.ts';

// 起動時に開いたデータフォルダの結果を持つ部品（詳細設計§7.1「データフォルダを開く」。M2-04）。
// 開く関数（`open`）を差し替えて、失敗と例外を起こす。実際に開く試験（一時フォルダ、本物の `openDataFolder`）は、
// 「本物の openDataFolder」の群が行う。
//
// あえてやらなかったこと：
// - 開く関数に、`now`・`newGenerationId`・`fs` を渡せるようにして、世代 ID を固定すること。部品が渡すのは、場所と版だけに
//   してある（`openDataFolder` に渡る引数を、この試験が、そのまま確かめる）。世代 ID は、規則に合うことと、同じフォルダを
//   開き直すと同じになることで確かめる。
// - 開けない状態からの開き直し（再試行）を試すこと。部品は、開くのを 1 回にしてある。復元による世代の切り替え（M5）は、
//   そのとき、必要な形で足す。

const ROOT = '/data/ReaderData';
const APP_VERSION = '0.1.0';
const GENERATION = '20261211T093000Z-00000001' as GenerationId;

const OPENED: OpenedDataFolder = {
  root: ROOT,
  generationId: GENERATION,
  generationRoot: `${ROOT}/sets/${GENERATION}`,
  library: { schemaVersion: SCHEMA_VERSION, books: [] },
  recovery: { removed: 0, failed: 0 },
};

/** 予期しない例外のとき、`error` に入る固定の文言（詳細設計§7.1）。元のメッセージは入らない。 */
const UNEXPECTED_DETAIL = 'データフォルダを開く処理で、予期しない例外が起きた';

/** 開けていないときの `generationRoot()` の例外の文言。意図して投げた例外であることを、文言で確かめる（型の誤りで、偶然に投げた例外と、区別する）。 */
const NOT_OPEN_MESSAGE = 'データフォルダを、開けていない';

const succeeding = (): ReturnType<typeof vi.fn<typeof openDataFolder>> =>
  vi.fn<typeof openDataFolder>(() => Promise.resolve(ok(OPENED)));

const failing = (error: AppError): ReturnType<typeof vi.fn<typeof openDataFolder>> =>
  vi.fn<typeof openDataFolder>(() => Promise.resolve(err(error)));

/** 呼ぶまで終わらない `open`。開いている途中の状態を、確かめるために使う。 */
function pendingOpen(): {
  readonly open: ReturnType<typeof vi.fn<typeof openDataFolder>>;
  readonly finish: (result: Result<OpenedDataFolder, AppError>) => void;
} {
  let finish: (result: Result<OpenedDataFolder, AppError>) => void = () => undefined;
  const promise = new Promise<Result<OpenedDataFolder, AppError>>((resolve) => {
    finish = resolve;
  });
  return {
    open: vi.fn<typeof openDataFolder>(() => promise),
    finish: (result) => {
      finish(result);
    },
  };
}

describe('createDataFolderHolder：開く前', () => {
  it('state() は pending。generationRoot() は、例外を投げる。open は、まだ呼ばれていない', () => {
    const open = succeeding();
    const holder = createDataFolderHolder({ root: ROOT, appVersion: APP_VERSION, open });

    expect(holder.state()).toEqual({ kind: 'pending' });
    expect(() => holder.generationRoot()).toThrow(NOT_OPEN_MESSAGE);
    expect(open).not.toHaveBeenCalled();
  });
});

describe('createDataFolderHolder：開けたとき（開く関数を差し替える）', () => {
  it('open() が open の状態を返し、state() も同じ。generationRoot() は、有効世代のフォルダを返す', async () => {
    const holder = createDataFolderHolder({
      root: ROOT,
      appVersion: APP_VERSION,
      open: succeeding(),
    });

    const state = await holder.open();

    expect(state).toEqual({ kind: 'open', opened: OPENED });
    expect(holder.state()).toEqual({ kind: 'open', opened: OPENED });
    expect(holder.generationRoot()).toBe(OPENED.generationRoot);
  });

  it('開いている途中は pending のまま（generationRoot() は例外）。終わると open になる', async () => {
    const { open, finish } = pendingOpen();
    const holder = createDataFolderHolder({ root: ROOT, appVersion: APP_VERSION, open });

    const opening = holder.open();

    expect(open).toHaveBeenCalledTimes(1);
    expect(holder.state()).toEqual({ kind: 'pending' });
    expect(() => holder.generationRoot()).toThrow(NOT_OPEN_MESSAGE);

    finish(ok(OPENED));
    await opening;

    expect(holder.state()).toEqual({ kind: 'open', opened: OPENED });
    expect(holder.generationRoot()).toBe(OPENED.generationRoot);
  });

  it('開く関数には、{ root, appVersion } だけが、そのまま渡る', async () => {
    const open = succeeding();
    const holder = createDataFolderHolder({ root: ROOT, appVersion: APP_VERSION, open });

    await holder.open();

    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith({ root: ROOT, appVersion: APP_VERSION });
  });
});

describe('createDataFolderHolder：開くのは 1 回だけ', () => {
  it('同時に 2 回呼んでも、開く関数は 1 回しか呼ばれず、同じ状態を返す', async () => {
    const open = succeeding();
    const holder = createDataFolderHolder({ root: ROOT, appVersion: APP_VERSION, open });

    const [first, second] = await Promise.all([holder.open(), holder.open()]);

    expect(open).toHaveBeenCalledTimes(1);
    expect(first).toEqual({ kind: 'open', opened: OPENED });
    expect(second).toEqual(first);
  });

  it('開いたあとに、もう一度呼んでも、開き直さない（同じ状態を返す）', async () => {
    const open = succeeding();
    const holder = createDataFolderHolder({ root: ROOT, appVersion: APP_VERSION, open });

    const first = await holder.open();
    const second = await holder.open();

    expect(open).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
  });

  it('開けなかったあとも、もう一度呼んでも、開き直さない', async () => {
    const open = failing({ code: 'DISK_FULL' });
    const holder = createDataFolderHolder({ root: ROOT, appVersion: APP_VERSION, open });

    const first = await holder.open();
    const second = await holder.open();

    expect(open).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
    expect(second).toEqual({ kind: 'unavailable', error: { code: 'DISK_FULL' } });
  });

  it('予期しない例外のあとも、もう一度呼んでも、開き直さない', async () => {
    const open = vi.fn<typeof openDataFolder>(() => Promise.reject(new Error('boom')));
    const holder = createDataFolderHolder({ root: ROOT, appVersion: APP_VERSION, open });

    const first = await holder.open();
    const second = await holder.open();

    expect(open).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
  });
});

describe('createDataFolderHolder：開けなかったとき（開く関数が、失敗を返す）', () => {
  const FAILURES: readonly (readonly [string, AppError])[] = [
    ['IO（検証できない状態）', { code: 'IO', detail: 'ACTIVE_INVALID' }],
    ['SCHEMA_UNKNOWN（新しい版）', { code: 'SCHEMA_UNKNOWN' }],
    ['DISK_FULL', { code: 'DISK_FULL' }],
    ['PERMISSION_DENIED', { code: 'PERMISSION_DENIED', detail: 'EACCES' }],
  ];

  it.each(FAILURES)(
    '%s：unavailable（error は、返った失敗のまま）。generationRoot() は例外。open() は例外にならない',
    async (_name, error) => {
      const holder = createDataFolderHolder({
        root: ROOT,
        appVersion: APP_VERSION,
        open: failing(error),
      });

      const state = await holder.open();

      expect(state).toEqual({ kind: 'unavailable', error });
      expect(holder.state()).toEqual({ kind: 'unavailable', error });
      expect(() => holder.generationRoot()).toThrow(NOT_OPEN_MESSAGE);
    },
  );
});

describe('createDataFolderHolder：予期しない例外', () => {
  const THROWING: readonly (readonly [string, () => Promise<never>])[] = [
    [
      '非同期（拒否される）',
      () => Promise.reject(new Error('boom：/Users/example/secret-book.epub')),
    ],
    [
      '同期（呼んだ瞬間に投げる）',
      () => {
        throw new Error('boom：/Users/example/secret-book.epub');
      },
    ],
  ];

  it.each(THROWING)(
    '%s：unavailable（IO、固定の文言）。元のメッセージは、error に入らず、onUnexpectedError に、元の例外が 1 回だけ渡る',
    async (_name, behavior) => {
      const onUnexpectedError = vi.fn<(error: unknown) => void>();
      const holder = createDataFolderHolder({
        root: ROOT,
        appVersion: APP_VERSION,
        open: vi.fn<typeof openDataFolder>(behavior),
        onUnexpectedError,
      });

      const state = await holder.open();

      expect(state).toEqual({
        kind: 'unavailable',
        error: { code: 'IO', detail: UNEXPECTED_DETAIL },
      });
      expect(holder.state()).toEqual(state);
      expect(() => holder.generationRoot()).toThrow(NOT_OPEN_MESSAGE);
      expect(onUnexpectedError).toHaveBeenCalledTimes(1);
      expect(onUnexpectedError).toHaveBeenCalledWith(
        new Error('boom：/Users/example/secret-book.epub'),
      );
    },
  );

  it('onUnexpectedError を渡さなくても、落ちない', async () => {
    const holder = createDataFolderHolder({
      root: ROOT,
      appVersion: APP_VERSION,
      open: vi.fn<typeof openDataFolder>(() => Promise.reject(new Error('boom'))),
    });

    await expect(holder.open()).resolves.toEqual({
      kind: 'unavailable',
      error: { code: 'IO', detail: UNEXPECTED_DETAIL },
    });
  });

  it('onUnexpectedError が例外を投げても、open() は、unavailable で終わる（記録の失敗で、起動を止めない）', async () => {
    const holder = createDataFolderHolder({
      root: ROOT,
      appVersion: APP_VERSION,
      open: vi.fn<typeof openDataFolder>(() => Promise.reject(new Error('boom'))),
      onUnexpectedError: () => {
        throw new Error('記録の失敗');
      },
    });

    await expect(holder.open()).resolves.toEqual({
      kind: 'unavailable',
      error: { code: 'IO', detail: UNEXPECTED_DETAIL },
    });
    expect(holder.state().kind).toBe('unavailable');
  });

  it('失敗を返したときは、onUnexpectedError を呼ばない（例外ではない）', async () => {
    const onUnexpectedError = vi.fn<(error: unknown) => void>();
    const holder = createDataFolderHolder({
      root: ROOT,
      appVersion: APP_VERSION,
      open: failing({ code: 'IO', detail: 'ACTIVE_INVALID' }),
      onUnexpectedError,
    });

    await holder.open();

    expect(onUnexpectedError).not.toHaveBeenCalled();
  });
});

describe('createDataFolderHolder：本物の openDataFolder（一時フォルダ）', () => {
  let base: string;
  let root: string;

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'data-folder-holder-'));
    root = join(base, 'ReaderData');
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8')) as unknown;

  it('空のフォルダを開く：有効世代が作られ、generationRoot() は、その世代のフォルダを返す', async () => {
    const holder = createDataFolderHolder({ root, appVersion: APP_VERSION });

    const state = await holder.open();

    if (state.kind !== 'open') throw new Error(`開けなかった：${JSON.stringify(state)}`);
    const { generationId } = state.opened;
    expect(GENERATION_ID_PATTERN.test(generationId)).toBe(true);
    expect(holder.generationRoot()).toBe(join(root, 'sets', generationId));
    expect(state.opened.generationRoot).toBe(join(root, 'sets', generationId));
    expect(state.opened.library.books).toEqual([]);
    expect(readJson(join(root, 'active.json'))).toMatchObject({ generationId });
    expect(readdirSync(join(root, 'sets'))).toEqual([generationId]);
    for (const name of ['meta.json', 'library.json', 'settings.json']) {
      expect(existsSync(join(root, 'sets', generationId, name)), name).toBe(true);
    }
    expect(readJson(join(root, 'sets', generationId, 'meta.json'))).toMatchObject({
      appVersion: APP_VERSION,
    });
  });

  it('同じフォルダを、別の部品で開くと、同じ世代を開く（世代は増えない）', async () => {
    const first = await createDataFolderHolder({ root, appVersion: APP_VERSION }).open();
    const second = await createDataFolderHolder({ root, appVersion: APP_VERSION }).open();

    if (first.kind !== 'open' || second.kind !== 'open') {
      throw new Error(`開けなかった：${JSON.stringify([first, second])}`);
    }
    expect(second.opened.generationId).toBe(first.opened.generationId);
    expect(readdirSync(join(root, 'sets'))).toEqual([first.opened.generationId]);
  });

  it('開いたあとに、もう一度 open() を呼んでも、回収は走らない（開いたあとに置いた、索引にない本が、消えない）', async () => {
    const holder = createDataFolderHolder({ root, appVersion: APP_VERSION });
    const state = await holder.open();
    if (state.kind !== 'open') throw new Error(`開けなかった：${JSON.stringify(state)}`);
    const orphan = join(state.opened.generationRoot, 'books', SEEDED_BOOK_ID, 'book.epub');
    mkdirSync(join(state.opened.generationRoot, 'books', SEEDED_BOOK_ID), { recursive: true });
    writeFileSync(orphan, 'EPUB-BYTES');

    await holder.open();

    expect(existsSync(orphan)).toBe(true);
  });

  it('索引にない本は、開くときの回収が消す（上の試験が、回収の走らなかったことを見分けられることの確認）', async () => {
    const first = await createDataFolderHolder({ root, appVersion: APP_VERSION }).open();
    if (first.kind !== 'open') throw new Error(`開けなかった：${JSON.stringify(first)}`);
    const orphanDirectory = join(first.opened.generationRoot, 'books', SEEDED_BOOK_ID);
    mkdirSync(orphanDirectory, { recursive: true });
    writeFileSync(join(orphanDirectory, 'book.epub'), 'EPUB-BYTES');

    const second = await createDataFolderHolder({ root, appVersion: APP_VERSION }).open();

    expect(second.kind).toBe('open');
    expect(existsSync(orphanDirectory)).toBe(false);
  });

  it('壊れた active.json：unavailable（IO・ACTIVE_INVALID）。フォルダの中身は、バイト列まで、開く前と同じ', async () => {
    seedBrokenDataFolder(root);
    const before = snapshotTree(root);
    const onUnexpectedError = vi.fn<(error: unknown) => void>();
    const holder = createDataFolderHolder({ root, appVersion: APP_VERSION, onUnexpectedError });

    const state = await holder.open();

    expect(state).toEqual({
      kind: 'unavailable',
      error: { code: 'IO', detail: 'ACTIVE_INVALID' },
    });
    expect(() => holder.generationRoot()).toThrow(NOT_OPEN_MESSAGE);
    expect(onUnexpectedError).not.toHaveBeenCalled();
    expect(snapshotTree(root)).toEqual(before);
  });
});

describe('describeUnavailable：標準エラーへ書く 1 行', () => {
  it('code と detail から、改行で終わる 1 行を作る', () => {
    expect(describeUnavailable({ code: 'IO', detail: 'ACTIVE_INVALID' })).toBe(
      'データフォルダを開けなかった：IO（ACTIVE_INVALID）\n',
    );
  });

  it('detail がないときは、括弧を付けない', () => {
    expect(describeUnavailable({ code: 'DISK_FULL' })).toBe(
      'データフォルダを開けなかった：DISK_FULL\n',
    );
  });

  it('detail が空の文字列のときも、括弧を付けない', () => {
    expect(describeUnavailable({ code: 'SCHEMA_UNKNOWN', detail: '' })).toBe(
      'データフォルダを開けなかった：SCHEMA_UNKNOWN\n',
    );
  });

  it('1 行だけ（途中に改行を含まない）', () => {
    const line = describeUnavailable({ code: 'IO', detail: 'META_INVALID' });

    expect(line.endsWith('\n')).toBe(true);
    expect(line.slice(0, -1)).not.toContain('\n');
  });
});
