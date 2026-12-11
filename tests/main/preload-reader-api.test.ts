import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createReaderApi } from '../../src/preload/reader-api.ts';
import type { ReaderApiDeps } from '../../src/preload/reader-api.ts';
import { DEFAULT_SETTINGS } from '../../src/shared/constants.ts';
import { IPC_INVOKE_CHANNELS } from '../../src/shared/ipc/channels.ts';
import type { IpcInvokeChannel, IpcPushChannel } from '../../src/shared/ipc/channels.ts';
import type { ReaderApi } from '../../src/shared/ipc/reader-api.ts';
import { err, ok } from '../../src/shared/result.ts';
import type { AppError } from '../../src/shared/types/errors.ts';
import type {
  AnnotationId,
  BookId,
  BookmarkId,
  Cfi,
  IsoDateTime,
} from '../../src/shared/types/ids.ts';
import type { ImportSource, OpenSource, SaveTarget } from '../../src/shared/types/import.ts';
import type { Bookmark, Highlight, ReadingPosition } from '../../src/shared/types/user-data.ts';

// preload の窓口 `window.readerApi` の中身（詳細設計§6.3。M2-05c1）。Electron を使わず、`invoke`・`getPathForFile`・
// `onPush` の偽物を渡して、次を確かめる。①窓口の形（関数の道筋）、②窓口の関数と経路・payload の対応（22 個）、
// ③失敗は、どんなときも `Result`（拒否される Promise にしない）、④ドロップされたファイルは、preload の中でパスに変わり、
// 画面に返らない、⑤終了時の保存依頼への応え方。実Electronでの確認（contextBridge、本物の隔離）は、E2E（§5.20）。

const BOOK_ID = 'a'.repeat(64) as BookId;
const AT = '2026-12-11T09:30:00.000Z' as IsoDateTime;
const CFI = 'epubcfi(/6/4!/4/2/1:0)' as Cfi;
const BOOKMARK_ID = '3b241101-e2bb-4255-8caf-4136c566a962' as BookmarkId;
const ANNOTATION_ID = '9b2c6d7e-0f43-4a8f-bd1a-5c0f6a2e7d11' as AnnotationId;
const TOKEN = '0123456789abcdef0123456789abcdef';
const SOURCE: ImportSource & OpenSource = { kind: 'token', token: TOKEN };
const TARGET: SaveTarget = { kind: 'token', token: TOKEN };
const POSITION: ReadingPosition = { cfi: CFI, progress: 0.25, chapterTitle: null, updatedAt: AT };
const BOOKMARK: Bookmark = {
  id: BOOKMARK_ID,
  cfi: CFI,
  label: '',
  chapterTitle: '一',
  createdAt: AT,
};
const HIGHLIGHT: Highlight = {
  id: ANNOTATION_ID,
  cfi: CFI,
  text: '吾輩は猫である。',
  color: 'pink',
  note: '',
  chapterTitle: null,
  createdAt: AT,
  updatedAt: AT,
};

// 設計書（詳細設計§6.3）の値。定数やデータから作らず、ここに書いて固定する（作ると、食い違いが、一緒に動いて通ってしまう）
const CALL_FAILED: AppError = { code: 'IO', detail: 'main への呼び出しに失敗した' };
const MARKER = 'SECRET-MARKER-91ab';
const PATH_A = '/Users/me/Books/a.epub';
const PATH_B = '/Users/me/Books/b.epub';

/** 窓口の関数の道筋（設計書の `ReaderApi`。24 個）。 */
const EXPECTED_FUNCTIONS = [
  'app.dataFolderPath',
  'backup.export',
  'backup.pickSave',
  'backup.pickZip',
  'backup.restore',
  'file.pickSave',
  'file.writeText',
  'import.fromDroppedFiles',
  'import.pick',
  'import.run',
  'library.delete',
  'library.load',
  'library.markOpened',
  'lifecycle.onFlushRequest',
  'settings.load',
  'settings.save',
  'shell.openExternal',
  'shell.showDataFolder',
  'userdata.deleteBookmark',
  'userdata.deleteHighlight',
  'userdata.load',
  'userdata.savePosition',
  'userdata.upsertBookmark',
  'userdata.upsertHighlight',
];

interface Row {
  /** 窓口の関数の道筋（`library.load` など）。 */
  readonly name: string;
  readonly call: (api: ReaderApi) => Promise<unknown>;
  readonly channel: IpcInvokeChannel;
  /** 経路に渡される、1 つの値。 */
  readonly payload: unknown;
}

// 窓口の関数と、経路・payload の対応（詳細設計§6.3 の表）。`import.fromDroppedFiles` と `lifecycle.onFlushRequest` は、別に確かめる。
const ROWS: readonly Row[] = [
  {
    name: 'library.load',
    call: (api) => api.library.load(),
    channel: 'library:load',
    payload: undefined,
  },
  {
    name: 'library.markOpened',
    call: (api) => api.library.markOpened(BOOK_ID, AT),
    channel: 'library:markOpened',
    payload: { bookId: BOOK_ID, at: AT },
  },
  {
    name: 'library.delete',
    call: (api) => api.library.delete(BOOK_ID),
    channel: 'library:delete',
    payload: { bookId: BOOK_ID },
  },
  {
    name: 'settings.load',
    call: (api) => api.settings.load(),
    channel: 'settings:load',
    payload: undefined,
  },
  {
    name: 'settings.save',
    call: (api) => api.settings.save({ ...DEFAULT_SETTINGS }),
    channel: 'settings:save',
    payload: { ...DEFAULT_SETTINGS },
  },
  {
    name: 'userdata.load',
    call: (api) => api.userdata.load(BOOK_ID),
    channel: 'userdata:load',
    payload: { bookId: BOOK_ID },
  },
  {
    name: 'userdata.savePosition',
    call: (api) => api.userdata.savePosition(BOOK_ID, POSITION),
    channel: 'userdata:savePosition',
    payload: { bookId: BOOK_ID, position: POSITION },
  },
  {
    name: 'userdata.upsertBookmark',
    call: (api) => api.userdata.upsertBookmark(BOOK_ID, BOOKMARK),
    channel: 'userdata:upsertBookmark',
    payload: { bookId: BOOK_ID, bookmark: BOOKMARK },
  },
  {
    name: 'userdata.deleteBookmark',
    call: (api) => api.userdata.deleteBookmark(BOOK_ID, BOOKMARK_ID),
    channel: 'userdata:deleteBookmark',
    payload: { bookId: BOOK_ID, id: BOOKMARK_ID },
  },
  {
    name: 'userdata.upsertHighlight',
    call: (api) => api.userdata.upsertHighlight(BOOK_ID, HIGHLIGHT),
    channel: 'userdata:upsertHighlight',
    payload: { bookId: BOOK_ID, highlight: HIGHLIGHT },
  },
  {
    name: 'userdata.deleteHighlight',
    call: (api) => api.userdata.deleteHighlight(BOOK_ID, ANNOTATION_ID),
    channel: 'userdata:deleteHighlight',
    payload: { bookId: BOOK_ID, id: ANNOTATION_ID },
  },
  {
    name: 'import.pick',
    call: (api) => api.import.pick(),
    channel: 'import:pick',
    payload: undefined,
  },
  {
    name: 'import.run',
    call: (api) => api.import.run([SOURCE]),
    channel: 'import:run',
    payload: { sources: [SOURCE] },
  },
  {
    name: 'backup.pickZip',
    call: (api) => api.backup.pickZip(),
    channel: 'backup:pickZip',
    payload: undefined,
  },
  {
    name: 'backup.pickSave',
    call: (api) => api.backup.pickSave('reader-backup.zip'),
    channel: 'backup:pickSave',
    payload: { suggestedName: 'reader-backup.zip' },
  },
  {
    name: 'backup.export',
    call: (api) => api.backup.export(TARGET),
    channel: 'backup:export',
    payload: { target: TARGET },
  },
  {
    name: 'backup.restore',
    call: (api) => api.backup.restore(SOURCE),
    channel: 'backup:restore',
    payload: { source: SOURCE },
  },
  {
    name: 'file.pickSave',
    call: (api) => api.file.pickSave('markdown', '吾輩は猫である.md'),
    channel: 'file:pickSave',
    payload: { kind: 'markdown', suggestedName: '吾輩は猫である.md' },
  },
  {
    name: 'file.writeText',
    call: (api) => api.file.writeText(TARGET, '# 見出し\n本文'),
    channel: 'file:writeText',
    payload: { target: TARGET, text: '# 見出し\n本文' },
  },
  {
    name: 'shell.openExternal',
    call: (api) => api.shell.openExternal('https://example.com/a?b=1#c'),
    channel: 'shell:openExternal',
    payload: { url: 'https://example.com/a?b=1#c' },
  },
  {
    name: 'shell.showDataFolder',
    call: (api) => api.shell.showDataFolder(),
    channel: 'shell:showDataFolder',
    payload: undefined,
  },
  {
    name: 'app.dataFolderPath',
    call: (api) => api.app.dataFolderPath(),
    channel: 'app:dataFolderPath',
    payload: undefined,
  },
];

interface Harness {
  readonly api: ReaderApi;
  readonly invoke: ReturnType<typeof vi.fn<ReaderApiDeps['invoke']>>;
  readonly getPathForFile: ReturnType<typeof vi.fn<ReaderApiDeps['getPathForFile']>>;
  readonly onPush: ReturnType<typeof vi.fn<ReaderApiDeps['onPush']>>;
  /** main からの通知を、窓口に届ける（受け始めている聞き手すべてに）。 */
  readonly push: (channel: IpcPushChannel, payload: unknown) => void;
  /** `lifecycle:flushDone` の呼び出し（引数の組）。 */
  readonly flushDoneCalls: () => unknown[];
}

/** 偽の `File`：`getPathForFile` は、実体のあるファイル（`File`）にだけパスを返す。本物の `webUtils.getPathForFile` も、`File` 以外には例外を投げる。 */
const fileOf = (name: string): File => new File(['x'], name);
const fakePathOf = (file: File): string => {
  if (!(file instanceof File)) throw new TypeError('File ではない');
  return `/Users/me/Books/${file.name}`;
};

function setup(): Harness {
  const listeners = new Map<IpcPushChannel, Set<(payload: unknown) => void>>();
  const invoke = vi.fn<ReaderApiDeps['invoke']>(() => Promise.resolve(ok(undefined)));
  const getPathForFile = vi.fn<ReaderApiDeps['getPathForFile']>(fakePathOf);
  const onPush = vi.fn<ReaderApiDeps['onPush']>((channel, listener) => {
    const set = listeners.get(channel) ?? new Set<(payload: unknown) => void>();
    set.add(listener);
    listeners.set(channel, set);
  });
  const api = createReaderApi({ invoke, getPathForFile, onPush });
  return {
    api,
    invoke,
    getPathForFile,
    onPush,
    push: (channel, payload) => {
      for (const listener of listeners.get(channel) ?? []) listener(payload);
    },
    flushDoneCalls: () =>
      invoke.mock.calls.filter(([channel]) => channel === 'lifecycle:flushDone'),
  };
}

/** 1 回の「待たずに終わる処理」が、すべて終わるまで、イベントループを 1 周する（時間では待たない）。 */
const settle = (): Promise<void> =>
  new Promise<void>((resolve) => {
    setImmediate(resolve);
  });

interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
}
function deferred(): Deferred {
  let resolve: () => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

/** 窓口の、関数の道筋を集める。関数でない葉（文字列・数など）は、`道筋:型` で示す（窓口が、関数だけを持つことを確かめるため）。 */
function surfaceOf(value: unknown, path = ''): string[] {
  if (typeof value === 'function') return [path];
  if (typeof value === 'object' && value !== null) {
    return Reflect.ownKeys(value).flatMap((key) =>
      surfaceOf(Reflect.get(value, key), path === '' ? String(key) : `${path}.${String(key)}`),
    );
  }
  return [`${path}:${typeof value}`];
}

describe('窓口の形', () => {
  it('関数の道筋は、設計書の 24 個だけ。ほかの項目（deps の invoke・getPathForFile・onPush を含む）は持たない', () => {
    expect(surfaceOf(setup().api).sort()).toStrictEqual(EXPECTED_FUNCTIONS);
  });

  it('経路と対応する 22 個の表と、fromDroppedFiles・onFlushRequest で、窓口の 24 個になる。表は、経路の一覧のうち、2 つ（import:fromPaths・lifecycle:flushDone）を除く、すべてを使う', () => {
    expect(
      [
        ...ROWS.map((row) => row.name),
        'import.fromDroppedFiles',
        'lifecycle.onFlushRequest',
      ].sort(),
    ).toStrictEqual(EXPECTED_FUNCTIONS);
    expect(ROWS.map((row) => row.channel).sort()).toStrictEqual(
      IPC_INVOKE_CHANNELS.filter(
        (channel) => channel !== 'import:fromPaths' && channel !== 'lifecycle:flushDone',
      ).sort(),
    );
  });

  it('呼ぶたびに、新しい窓口を作る（保存の処理の一覧は、窓口ごとに別）', async () => {
    const first = setup();
    const second = setup();
    expect(first.api).not.toBe(second.api);
    const handler = vi.fn(() => Promise.resolve());
    first.api.lifecycle.onFlushRequest(handler);
    second.push('lifecycle:flushRequest', { requestId: 1 });
    await vi.waitFor(() => {
      expect(second.flushDoneCalls()).toHaveLength(1);
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it('作られたときに、通知（lifecycle:flushRequest）を受け始める。1 回だけ。保存の処理を登録しても、増えない', () => {
    const harness = setup();
    expect(harness.onPush).toHaveBeenCalledTimes(1);
    expect(harness.onPush).toHaveBeenCalledWith('lifecycle:flushRequest', expect.any(Function));
    harness.api.lifecycle.onFlushRequest(() => Promise.resolve());
    expect(harness.onPush).toHaveBeenCalledTimes(1);
  });

  it('preload の部品（reader-api.ts）は、Electron を import しない', () => {
    const source = readFileSync(
      new URL('../../src/preload/reader-api.ts', import.meta.url),
      'utf8',
    );
    expect(source).not.toMatch(/from\s+['"]electron['"]/);
    expect(source).not.toMatch(/require\(\s*['"]electron['"]\s*\)/);
  });
});

describe('窓口の関数と、経路・payload の対応', () => {
  it.each(ROWS)('$name は、$channel を、1 回だけ、決まった payload で呼ぶ', async (row) => {
    const harness = setup();
    await row.call(harness.api);
    expect(harness.invoke).toHaveBeenCalledTimes(1);
    expect(harness.invoke).toHaveBeenCalledWith(row.channel, row.payload);
  });

  it.each(ROWS)('$name は、main が返した Result を、そのまま（同じ値を）返す', async (row) => {
    const harness = setup();
    const success = ok('成功の値');
    harness.invoke.mockResolvedValueOnce(success);
    expect(await row.call(harness.api)).toBe(success);
    const failure = err({ code: 'NOT_FOUND', detail: 'bookId: なし' } satisfies AppError);
    harness.invoke.mockResolvedValueOnce(failure);
    expect(await row.call(harness.api)).toBe(failure);
  });

  it('settings.save は、渡された設定そのものを payload にする（写さない）', async () => {
    const harness = setup();
    const settings = { ...DEFAULT_SETTINGS };
    await harness.api.settings.save(settings);
    expect(harness.invoke.mock.calls[0]?.[1]).toBe(settings);
  });

  it('入力のない関数も、payload は undefined の 1 つ（引数を省かない）', async () => {
    const harness = setup();
    await harness.api.library.load();
    expect(harness.invoke.mock.calls[0]).toHaveLength(2);
  });
});

describe('呼び出しの失敗は、Result の失敗にそろえる', () => {
  it.each(ROWS)('$name は、呼び出しが拒否されても、IO の失敗を返す（拒否しない）', async (row) => {
    const harness = setup();
    harness.invoke.mockRejectedValueOnce(
      new Error(`Error invoking remote method '${row.channel}': No handler registered ${MARKER}`),
    );
    expect(await row.call(harness.api)).toStrictEqual(err(CALL_FAILED));
  });

  it.each(ROWS)('$name は、呼び出しが同期で投げても、IO の失敗を返す', async (row) => {
    const harness = setup();
    harness.invoke.mockImplementationOnce(() => {
      throw new Error('An object could not be cloned.');
    });
    expect(await row.call(harness.api)).toStrictEqual(err(CALL_FAILED));
  });

  it('Error でないものが拒否されても（文字列、undefined、null）、同じ失敗になる', async () => {
    const harness = setup();
    for (const reason of ['文字列', undefined, null, 42]) {
      harness.invoke.mockRejectedValueOnce(reason);
      expect(await harness.api.library.load()).toStrictEqual(err(CALL_FAILED));
    }
  });

  it('失敗の detail は、固定の文言。元のメッセージ・スタック・経路名を含まない', async () => {
    const harness = setup();
    const error = new Error(`Error invoking remote method 'library:load': ${MARKER}`);
    harness.invoke.mockRejectedValueOnce(error);
    const result = await harness.api.library.load();
    const text = JSON.stringify(result);
    expect(text).not.toContain(MARKER);
    expect(text).not.toContain('library:load');
    expect(text).not.toContain('No handler');
    expect(text).not.toContain(String(error.stack).slice(0, 40));
    expect(result).toStrictEqual({ ok: false, error: { code: 'IO', detail: CALL_FAILED.detail } });
  });

  it('1 回失敗しても、次の呼び出しは、普通に動く', async () => {
    const harness = setup();
    harness.invoke.mockRejectedValueOnce(new Error('失敗'));
    expect((await harness.api.library.load()).ok).toBe(false);
    const success = ok([]);
    harness.invoke.mockResolvedValueOnce(success);
    expect(await harness.api.library.load()).toBe(success);
  });
});

describe('import.fromDroppedFiles', () => {
  it('ファイルの順に、パスを取り出し、import:fromPaths に { paths } を渡す。main が返した Result を、そのまま返す', async () => {
    const harness = setup();
    const files = [fileOf('a.epub'), fileOf('b.epub')];
    const reply = ok([SOURCE]);
    harness.invoke.mockResolvedValueOnce(reply);
    expect(await harness.api.import.fromDroppedFiles(files)).toBe(reply);
    expect(harness.getPathForFile.mock.calls).toStrictEqual([[files[0]], [files[1]]]);
    expect(harness.invoke).toHaveBeenCalledTimes(1);
    expect(harness.invoke).toHaveBeenCalledWith('import:fromPaths', { paths: [PATH_A, PATH_B] });
  });

  it('0 件の配列は、そのまま main に渡す（断るのは、main の検証）', async () => {
    const harness = setup();
    await harness.api.import.fromDroppedFiles([]);
    expect(harness.invoke).toHaveBeenCalledWith('import:fromPaths', { paths: [] });
  });

  it('パスが空の文字列のファイル（実体がない）があると、VALIDATION（files[番号]）で断り、main は呼ばない', async () => {
    const harness = setup();
    harness.getPathForFile.mockImplementation((file) =>
      file.name === 'virtual' ? '' : fakePathOf(file),
    );
    const result = await harness.api.import.fromDroppedFiles([
      fileOf('a.epub'),
      fileOf('virtual'),
      fileOf('b.epub'),
    ]);
    expect(result).toStrictEqual(
      err({ code: 'VALIDATION', detail: 'files[1]: パスを取り出せない' }),
    );
    expect(harness.invoke).not.toHaveBeenCalled();
  });

  it('パスを取り出す関数が例外を投げても、同じ失敗になる。先頭で止まり、後ろのファイルは調べない', async () => {
    const harness = setup();
    harness.getPathForFile.mockImplementation(() => {
      throw new TypeError(`Expected a File ${MARKER}`);
    });
    const result = await harness.api.import.fromDroppedFiles([fileOf('a.epub'), fileOf('b.epub')]);
    expect(result).toStrictEqual(
      err({ code: 'VALIDATION', detail: 'files[0]: パスを取り出せない' }),
    );
    expect(JSON.stringify(result)).not.toContain(MARKER);
    expect(harness.getPathForFile).toHaveBeenCalledTimes(1);
    expect(harness.invoke).not.toHaveBeenCalled();
  });

  it('失敗の detail は、取り出せたパスもファイル名も含まない', async () => {
    const harness = setup();
    const result = await harness.api.import.fromDroppedFiles([
      fileOf('a.epub'),
      fileOf('b.epub'),
      new File([], ''),
    ]);
    harness.getPathForFile.mockClear();
    const failure = await harness.api.import.fromDroppedFiles([
      fileOf('secret-name.epub'),
      'File ではない' as unknown as File,
    ]);
    expect(result.ok).toBe(true);
    expect(failure).toStrictEqual(
      err({ code: 'VALIDATION', detail: 'files[1]: パスを取り出せない' }),
    );
    expect(JSON.stringify(failure)).not.toContain('secret-name');
    expect(JSON.stringify(failure)).not.toContain('/Users/me');
  });

  it('File でない要素と、配列の穴は、パスを取り出せないものとして断る', async () => {
    const harness = setup();
    // 配列の穴（要素が無い位置）。`[a, , b]` の書き方は、lint（no-sparse-arrays）が禁じるので、長さを広げて作る
    const sparse: File[] = [fileOf('a.epub')];
    sparse.length = 3;
    sparse[2] = fileOf('b.epub');
    expect(await harness.api.import.fromDroppedFiles(sparse)).toStrictEqual(
      err({ code: 'VALIDATION', detail: 'files[1]: パスを取り出せない' }),
    );
    expect(harness.invoke).not.toHaveBeenCalled();
  });

  it.each([
    null,
    undefined,
    'a.epub',
    7,
    {},
    { length: 1, 0: fileOf('a.epub') },
    new Set([fileOf('a.epub')]),
  ])(
    '配列でない値（%s）は、VALIDATION（files）で断り、パスの取り出しも main の呼び出しもしない',
    async (value) => {
      const harness = setup();
      const result = await harness.api.import.fromDroppedFiles(value as unknown as File[]);
      expect(result).toStrictEqual(
        err({ code: 'VALIDATION', detail: 'files: 配列でなければならない' }),
      );
      expect(harness.getPathForFile).not.toHaveBeenCalled();
      expect(harness.invoke).not.toHaveBeenCalled();
    },
  );

  it('main の呼び出しが失敗したら、IO の失敗を返す（拒否しない）。返す値に、パスは入らない', async () => {
    const harness = setup();
    harness.invoke.mockRejectedValueOnce(new Error(`No handler ${PATH_A}`));
    const result = await harness.api.import.fromDroppedFiles([fileOf('a.epub')]);
    expect(result).toStrictEqual(err(CALL_FAILED));
    expect(JSON.stringify(result)).not.toContain('/Users/me');
  });

  it('成功のときも、窓口が返すのは main の返した値だけ（パスを足さない）', async () => {
    const harness = setup();
    harness.invoke.mockResolvedValueOnce(ok([SOURCE]));
    const result = await harness.api.import.fromDroppedFiles([fileOf('a.epub')]);
    expect(JSON.stringify(result)).not.toContain('/Users/me');
    expect(JSON.stringify(result)).not.toContain('a.epub');
  });
});

describe('lifecycle.onFlushRequest', () => {
  it('依頼を受けると、登録した処理を呼び、終わったら、lifecycle:flushDone を { requestId } で呼ぶ。処理が先', async () => {
    const harness = setup();
    const handler = vi.fn(() => Promise.resolve());
    harness.api.lifecycle.onFlushRequest(handler);
    harness.push('lifecycle:flushRequest', { requestId: 5 });
    await vi.waitFor(() => {
      expect(harness.invoke).toHaveBeenCalledWith('lifecycle:flushDone', { requestId: 5 });
    });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(harness.flushDoneCalls()).toHaveLength(1);
    const handlerOrder = handler.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY;
    const doneOrder = harness.invoke.mock.invocationCallOrder[0] ?? Number.NEGATIVE_INFINITY;
    expect(handlerOrder).toBeLessThan(doneOrder);
  });

  it('何も登録されていないときも、応える（応えないと、main が、毎回、時間切れまで待つ）', async () => {
    const harness = setup();
    harness.push('lifecycle:flushRequest', { requestId: 9 });
    await vi.waitFor(() => {
      expect(harness.invoke).toHaveBeenCalledWith('lifecycle:flushDone', { requestId: 9 });
    });
    expect(harness.flushDoneCalls()).toHaveLength(1);
  });

  it('登録した処理は、すべて同時に呼ぶ。すべてが終わってから、1 回だけ応える', async () => {
    const harness = setup();
    const first = deferred();
    const second = deferred();
    const handlerA = vi.fn(() => first.promise);
    const handlerB = vi.fn(() => second.promise);
    harness.api.lifecycle.onFlushRequest(handlerA);
    harness.api.lifecycle.onFlushRequest(handlerB);
    harness.push('lifecycle:flushRequest', { requestId: 3 });
    // どちらも、まだ終わらないうちに、呼ばれている（1 つずつ待たない）。呼ばれる瞬間（同期か、少しあとか）は、決めない
    await vi.waitFor(() => {
      expect(handlerA).toHaveBeenCalledTimes(1);
      expect(handlerB).toHaveBeenCalledTimes(1);
    });
    await settle();
    expect(harness.flushDoneCalls()).toHaveLength(0);
    first.resolve();
    await settle();
    expect(harness.flushDoneCalls()).toHaveLength(0);
    second.resolve();
    await vi.waitFor(() => {
      expect(harness.flushDoneCalls()).toHaveLength(1);
    });
    expect(harness.flushDoneCalls()[0]).toStrictEqual(['lifecycle:flushDone', { requestId: 3 }]);
  });

  it('どれかが拒否したら、応えない（保存できていないのに、終わったと伝えない）。ほかの処理は、呼ばれる', async () => {
    const harness = setup();
    const succeeded = vi.fn(() => Promise.resolve());
    harness.api.lifecycle.onFlushRequest(succeeded);
    harness.api.lifecycle.onFlushRequest(() => Promise.reject(new Error('保存できない')));
    harness.push('lifecycle:flushRequest', { requestId: 1 });
    await settle();
    await settle();
    expect(succeeded).toHaveBeenCalledTimes(1);
    expect(harness.flushDoneCalls()).toHaveLength(0);
  });

  it('処理が同期で投げても、応えない。例外は、外へ出ない', async () => {
    const harness = setup();
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      harness.api.lifecycle.onFlushRequest((): Promise<void> => {
        throw new Error('同期の例外');
      });
      expect(() => {
        harness.push('lifecycle:flushRequest', { requestId: 1 });
      }).not.toThrow();
      await settle();
      await settle();
      expect(harness.flushDoneCalls()).toHaveLength(0);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('失敗した依頼のあとも、次の依頼には、普通に応える', async () => {
    const harness = setup();
    let shouldFail = true;
    harness.api.lifecycle.onFlushRequest(() =>
      shouldFail ? Promise.reject(new Error('1 回目は失敗')) : Promise.resolve(),
    );
    harness.push('lifecycle:flushRequest', { requestId: 1 });
    await settle();
    await settle();
    expect(harness.flushDoneCalls()).toHaveLength(0);
    shouldFail = false;
    harness.push('lifecycle:flushRequest', { requestId: 2 });
    await vi.waitFor(() => {
      expect(harness.flushDoneCalls()).toStrictEqual([['lifecycle:flushDone', { requestId: 2 }]]);
    });
  });

  it('登録の解除：解除した処理は、呼ばれない。応えるのは、続ける。2 回解除しても、害はない', async () => {
    const harness = setup();
    const handler = vi.fn(() => Promise.resolve());
    const unsubscribe = harness.api.lifecycle.onFlushRequest(handler);
    unsubscribe();
    expect(() => {
      unsubscribe();
    }).not.toThrow();
    harness.push('lifecycle:flushRequest', { requestId: 4 });
    await vi.waitFor(() => {
      expect(harness.flushDoneCalls()).toHaveLength(1);
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it('同じ関数を 2 回登録すると、2 回呼ぶ。片方を解除しても、もう片方は残る', async () => {
    const harness = setup();
    const handler = vi.fn(() => Promise.resolve());
    const first = harness.api.lifecycle.onFlushRequest(handler);
    harness.api.lifecycle.onFlushRequest(handler);
    harness.push('lifecycle:flushRequest', { requestId: 1 });
    await vi.waitFor(() => {
      expect(harness.flushDoneCalls()).toHaveLength(1);
    });
    expect(handler).toHaveBeenCalledTimes(2);
    first();
    first();
    harness.push('lifecycle:flushRequest', { requestId: 2 });
    await vi.waitFor(() => {
      expect(harness.flushDoneCalls()).toHaveLength(2);
    });
    expect(handler).toHaveBeenCalledTimes(3);
  });

  it.each([
    null,
    undefined,
    'lifecycle',
    7,
    [],
    {},
    { requestId: 0 },
    { requestId: -1 },
    { requestId: 1.5 },
    { requestId: '1' },
    { requestId: Number.NaN },
    { requestId: null },
  ])('不正な通知（%j）は、無視する：処理を呼ばず、応えない', async (payload) => {
    const harness = setup();
    const handler = vi.fn(() => Promise.resolve());
    harness.api.lifecycle.onFlushRequest(handler);
    expect(() => {
      harness.push('lifecycle:flushRequest', payload);
    }).not.toThrow();
    await settle();
    await settle();
    expect(handler).not.toHaveBeenCalled();
    expect(harness.flushDoneCalls()).toHaveLength(0);
  });

  it('通知の余計な項目は無視し、requestId だけを使う', async () => {
    const harness = setup();
    harness.push('lifecycle:flushRequest', { requestId: 6, extra: MARKER });
    await vi.waitFor(() => {
      expect(harness.flushDoneCalls()).toStrictEqual([['lifecycle:flushDone', { requestId: 6 }]]);
    });
  });

  it('依頼が重なったら、依頼ごとに別に処理し、それぞれの requestId で応える', async () => {
    const harness = setup();
    const pending = [deferred(), deferred()];
    let call = 0;
    harness.api.lifecycle.onFlushRequest(() => pending[call++]?.promise ?? Promise.resolve());
    harness.push('lifecycle:flushRequest', { requestId: 1 });
    harness.push('lifecycle:flushRequest', { requestId: 2 });
    pending[1]?.resolve();
    await vi.waitFor(() => {
      expect(harness.flushDoneCalls()).toStrictEqual([['lifecycle:flushDone', { requestId: 2 }]]);
    });
    pending[0]?.resolve();
    await vi.waitFor(() => {
      expect(harness.flushDoneCalls()).toHaveLength(2);
    });
    expect(harness.flushDoneCalls()[1]).toStrictEqual(['lifecycle:flushDone', { requestId: 1 }]);
  });

  it('lifecycle:flushDone の呼び出しが失敗しても（拒否、同期の例外、失敗の Result）、例外も未処理の拒否も出ない', async () => {
    const harness = setup();
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      harness.invoke.mockRejectedValueOnce(new Error('main が応じない'));
      harness.push('lifecycle:flushRequest', { requestId: 1 });
      await vi.waitFor(() => {
        expect(harness.flushDoneCalls()).toHaveLength(1);
      });
      harness.invoke.mockImplementationOnce(() => {
        throw new Error('同期の例外');
      });
      harness.push('lifecycle:flushRequest', { requestId: 2 });
      await vi.waitFor(() => {
        expect(harness.flushDoneCalls()).toHaveLength(2);
      });
      harness.invoke.mockResolvedValueOnce(err({ code: 'VALIDATION', detail: 'requestId: 不正' }));
      harness.push('lifecycle:flushRequest', { requestId: 3 });
      await vi.waitFor(() => {
        expect(harness.flushDoneCalls()).toHaveLength(3);
      });
      await settle();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('登録の関数は、処理の呼び出しに、引数を渡さない', async () => {
    const harness = setup();
    const handler = vi.fn(() => Promise.resolve());
    harness.api.lifecycle.onFlushRequest(handler);
    harness.push('lifecycle:flushRequest', { requestId: 1, extra: MARKER });
    await vi.waitFor(() => {
      expect(harness.flushDoneCalls()).toHaveLength(1);
    });
    expect(handler.mock.calls[0]).toStrictEqual([]);
  });
});
