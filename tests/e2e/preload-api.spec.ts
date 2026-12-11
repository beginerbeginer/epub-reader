import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type ReaderApp } from './support/reader-app.ts';

// preload の窓口 `window.readerApi`（詳細設計§6.3。M2-05c1）を、実Electronで確かめる。コンポーネントテスト
// （tests/main/preload-reader-api.test.ts）が、窓口の関数と経路・payload の対応を、偽物で確かめる。ここでは、偽物では
// 確かめられない、次の 5 つを見る。①画面の世界に出ている窓口の形、②preload が、画面の世界に足すのは `readerApi` だけで、
// `ipcRenderer`・Node.js の API を持ち込まないこと、③ドロップされたファイルのパスが、preload から main へだけ届き、
// 画面は受け取らないこと、④登録のない経路や、複製できない値でも、拒否されず `Result` の失敗になること、
// ⑤main からの終了時の保存依頼に、画面の処理を呼んで、応えること。
//
// 試験の名前の `@env` は、特定の AC でなく、画面から main までの配線そのものを確かめる、足場の試験（docs/05 §5.20）。
//
// あえてやらなかったこと：
// - main の経路の処理を通すこと。処理は、M2-07〜M2-10 が足す。ここでは、main の側に、受けた値を記録するだけの
//   処理を、試験の中で置く（`ipcMain.handle`）。main の受け口（送信元の検査・入力の検証）をつないだ確認は、M2-05c2。
// - 本物のドラッグ＆ドロップの操作。`<input type="file">` に、Playwright の `setInputFiles` で選ばせた `File` は、
//   ドロップされた `File` と同じく、ディスク上のファイルを指し、`webUtils.getPathForFile` がパスを返す。
//   OS のドラッグを、自動で起こす道具が、Electron にはない。

/** 試験の中で、画面（renderer）から読み書きする、窓口と、`<input>` の、型だけの宣言。このフォルダの型検査は DOM を持たない。 */
interface PageReaderApi {
  readonly import: { readonly fromDroppedFiles: (files: unknown[]) => Promise<unknown> };
  readonly lifecycle: { readonly onFlushRequest: (handler: () => Promise<void>) => () => void };
  readonly library: { readonly load: () => Promise<unknown> };
  readonly settings: { readonly save: (value: unknown) => Promise<unknown> };
}

interface PageGlobals {
  readonly readerApi: PageReaderApi;
  readonly document: {
    createElement(tag: string): { type: string; multiple: boolean; id: string };
    readonly body: { append(node: unknown): void };
    querySelector(selector: string): { readonly files: ArrayLike<unknown> } | null;
  };
}

/** main の globalThis に、試験が置く記録（evaluate の関数の中だけで使う）。 */
interface MainRecords {
  __preloadE2EPaths?: unknown[];
  __preloadE2EFlushDone?: unknown[];
}

interface DropProbeResult {
  readonly result: unknown;
  readonly filePaths: unknown[];
}

/** 画面の世界の、`window` の自分の名前（preload が足すものを見つけるため）。 */
function ownWindowNames(reader: ReaderApp): Promise<string[]> {
  return reader.window.evaluate(() => Object.getOwnPropertyNames(globalThis));
}

/**
 * preload が、画面の世界に足す名前。何も読み込まない窓（about:blank）を、preload あり・なしで作り、名前の差を取る。
 * 本物の画面の名前は、差の取り方に使わない（アプリの処理が、あとから名前を足しても、この試験が揺れないように）。
 */
function namesAddedByPreload(
  reader: ReaderApp,
): Promise<{ readonly added: string[]; readonly removed: string[] }> {
  return reader.app.evaluate(async ({ BrowserWindow }, preloadPath) => {
    const namesOf = async (preload: string | undefined): Promise<string[]> => {
      const probe = new BrowserWindow({
        show: false,
        webPreferences: {
          // 本物の窓（main/index.ts）と同じ設定
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          webSecurity: true,
          ...(preload === undefined ? {} : { preload }),
        },
      });
      try {
        await probe.loadURL('about:blank');
        return (await probe.webContents.executeJavaScript(
          'Object.getOwnPropertyNames(globalThis)',
        )) as string[];
      } finally {
        probe.destroy();
      }
    };
    const without = await namesOf(undefined);
    const withPreload = await namesOf(preloadPath);
    return {
      added: withPreload.filter((name) => !without.includes(name)),
      removed: without.filter((name) => !withPreload.includes(name)),
    };
  }, PRELOAD_ENTRY);
}

/** 画面の関数の道筋を集める（関数でない葉は、`道筋:型`）。 */
function surfaceOf(reader: ReaderApp): Promise<string[]> {
  return reader.window.evaluate(() => {
    const collect = (value: unknown, path: string): string[] => {
      if (typeof value === 'function') return [path];
      if (typeof value === 'object' && value !== null) {
        return Reflect.ownKeys(value).flatMap((key) =>
          collect(Reflect.get(value, key), path === '' ? String(key) : `${path}.${String(key)}`),
        );
      }
      return [`${path}:${typeof value}`];
    };
    return collect((globalThis as unknown as PageGlobals).readerApi, '');
  });
}

/** 試験用ビルド（pnpm build:e2e）の preload。本物の窓が読み込むものと同じ（main/index.ts の `../preload/index.cjs`）。 */
const PRELOAD_ENTRY = resolve('out-e2e/preload/index.cjs');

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

/** 画面の世界に、あってはならない名前（Node.js・Electron の入り口）。 */
const FORBIDDEN_NAMES = [
  'require',
  'module',
  'exports',
  'process',
  'Buffer',
  'global',
  'ipcRenderer',
  'electron',
  'electronAPI',
  'webUtils',
  'contextBridge',
];

const CALL_FAILED = { code: 'IO', detail: 'main への呼び出しに失敗した' };
const TOKEN = '0123456789abcdef0123456789abcdef';

test.describe('preload の窓口 window.readerApi（実Electron） @env', () => {
  test('画面の世界の窓口は、設計書の 24 個の関数だけを持つ。関数でない項目は、ない', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    expect((await surfaceOf(reader)).sort()).toStrictEqual(EXPECTED_FUNCTIONS);
  });

  test('preload が画面の世界に足す名前は readerApi だけ。ipcRenderer・Node.js の入り口は、画面の世界に無い', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    expect(await namesAddedByPreload(reader)).toStrictEqual({ added: ['readerApi'], removed: [] });
    // 本物の画面にも、窓口はあり、入り口は無い
    const names = await ownWindowNames(reader);
    expect(names).toContain('readerApi');
    expect(names.filter((name) => FORBIDDEN_NAMES.includes(name))).toStrictEqual([]);
  });

  test('ドロップされたファイルのパスは、preload から main へだけ届く。画面は、パスを受け取らない', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'reader-preload-')));
    try {
      const pathA = join(directory, 'a.epub');
      const pathB = join(directory, 'b.epub');
      await writeFile(pathA, 'a');
      await writeFile(pathB, 'b');

      // 本番の処理（import:fromPaths）は、まだない（M2-08）。受けた値を記録して、token を 1 つ返す処理を、試験の中で置く
      await reader.app.evaluate(({ ipcMain }, token) => {
        const records = globalThis as unknown as MainRecords;
        const received: unknown[] = [];
        records.__preloadE2EPaths = received;
        // あとの工程で、本番の処理が登録されても、この試験が置く処理で受けられるように、先に外す
        ipcMain.removeHandler('import:fromPaths');
        ipcMain.handle('import:fromPaths', (_event, payload: unknown) => {
          received.push(payload);
          return { ok: true, value: [{ kind: 'token', token }] };
        });
      }, TOKEN);

      // 画面に、ファイルを選ばせる（本物のファイルを指す File ができる）
      await reader.window.evaluate(() => {
        const page = globalThis as unknown as PageGlobals;
        const input = page.document.createElement('input');
        input.type = 'file';
        input.multiple = true;
        input.id = 'drop-probe';
        page.document.body.append(input);
      });
      await reader.window.locator('#drop-probe').setInputFiles([pathA, pathB]);

      const probe: DropProbeResult = await reader.window.evaluate(async () => {
        const page = globalThis as unknown as PageGlobals;
        const input = page.document.querySelector('#drop-probe');
        if (input === null) throw new Error('入力欄が、ない');
        const files = Array.from(input.files);
        return {
          result: await page.readerApi.import.fromDroppedFiles(files),
          // Electron 32 以降、File.path は無い。画面から、パスを読む道は、ない
          filePaths: files.map((file) => (file as { path?: unknown }).path),
        };
      });

      expect(probe.result).toStrictEqual({ ok: true, value: [{ kind: 'token', token: TOKEN }] });
      expect(probe.filePaths).toStrictEqual([undefined, undefined]);
      expect(JSON.stringify(probe)).not.toContain(directory);
      const received = await reader.app.evaluate(
        () => (globalThis as unknown as MainRecords).__preloadE2EPaths,
      );
      expect(received).toStrictEqual([{ paths: [pathA, pathB] }]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('登録のない経路・複製できない値でも、拒否されず、IO の失敗の Result になる。元のメッセージは、画面に出ない', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    // 「処理がない」状態は、試験が作る（あとの工程で、本番の処理が登録されても、この試験は変わらない）
    await reader.app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('library:load');
    });
    const outcome = await reader.window.evaluate(async () => {
      const api = (globalThis as unknown as PageGlobals).readerApi;
      return {
        // main に、この経路の処理は、まだない（Electron が「ハンドラがない」で、失敗させる）
        unregistered: await api.library.load(),
        // 関数は、構造化複製（IPC で送る方式）できない
        uncloneable: await api.settings.save(() => 'x'),
      };
    });
    expect(outcome.unregistered).toStrictEqual({ ok: false, error: CALL_FAILED });
    expect(outcome.uncloneable).toStrictEqual({ ok: false, error: CALL_FAILED });
    const text = JSON.stringify(outcome);
    expect(text).not.toContain('No handler');
    expect(text).not.toContain('library:load');
    expect(text).not.toContain('Error invoking');
  });

  test('main からの保存依頼に、画面が登録した処理を呼んで応える。何も登録がなければ、すぐ応える。解除すると、処理は呼ばれない', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    await reader.app.evaluate(({ ipcMain }) => {
      const records = globalThis as unknown as MainRecords;
      const done: unknown[] = [];
      records.__preloadE2EFlushDone = done;
      // あとの工程で、本番の処理が登録されても、この試験が置く処理で受けられるように、先に外す
      ipcMain.removeHandler('lifecycle:flushDone');
      ipcMain.handle('lifecycle:flushDone', (_event, payload: unknown) => {
        done.push(payload);
        return { ok: true, value: undefined };
      });
    });
    const sendRequest = (requestId: number): Promise<void> =>
      reader.app.evaluate(({ BrowserWindow }, id) => {
        const [window] = BrowserWindow.getAllWindows();
        if (window === undefined) throw new Error('ウインドウが、ない');
        window.webContents.send('lifecycle:flushRequest', { requestId: id });
      }, requestId);
    const flushDone = (): Promise<unknown> =>
      reader.app.evaluate(() => (globalThis as unknown as MainRecords).__preloadE2EFlushDone);

    // ①何も登録がないときも、応える
    await sendRequest(1);
    await expect.poll(flushDone).toStrictEqual([{ requestId: 1 }]);

    // ②登録した処理を呼んでから、応える（処理は、画面の世界の関数。窓口を通って、preload が呼ぶ）
    await reader.window.evaluate(() => {
      const page = globalThis as unknown as PageGlobals & { __flushCalls?: string[] };
      const calls: string[] = [];
      page.__flushCalls = calls;
      const unsubscribe = page.readerApi.lifecycle.onFlushRequest(() => {
        calls.push('保存した');
        return Promise.resolve();
      });
      (page as unknown as { __unsubscribe?: () => void }).__unsubscribe = unsubscribe;
    });
    await sendRequest(2);
    await expect.poll(flushDone).toStrictEqual([{ requestId: 1 }, { requestId: 2 }]);
    expect(
      await reader.window.evaluate(
        () => (globalThis as unknown as { __flushCalls?: string[] }).__flushCalls,
      ),
    ).toStrictEqual(['保存した']);

    // ③解除すると、呼ばれない。応えるのは、続ける
    await reader.window.evaluate(() => {
      (globalThis as unknown as { __unsubscribe?: () => void }).__unsubscribe?.();
    });
    await sendRequest(3);
    await expect
      .poll(flushDone)
      .toStrictEqual([{ requestId: 1 }, { requestId: 2 }, { requestId: 3 }]);
    expect(
      await reader.window.evaluate(
        () => (globalThis as unknown as { __flushCalls?: string[] }).__flushCalls,
      ),
    ).toStrictEqual(['保存した']);
  });

  test('保存の処理が失敗したら、応えない。次の依頼には、応える', async ({ launchReaderApp }) => {
    const reader = await launchReaderApp();
    await reader.app.evaluate(({ ipcMain }) => {
      const records = globalThis as unknown as MainRecords;
      const done: unknown[] = [];
      records.__preloadE2EFlushDone = done;
      // あとの工程で、本番の処理が登録されても、この試験が置く処理で受けられるように、先に外す
      ipcMain.removeHandler('lifecycle:flushDone');
      ipcMain.handle('lifecycle:flushDone', (_event, payload: unknown) => {
        done.push(payload);
        return { ok: true, value: undefined };
      });
    });
    await reader.window.evaluate(() => {
      const page = globalThis as unknown as PageGlobals & { __failNext?: boolean };
      page.__failNext = true;
      page.readerApi.lifecycle.onFlushRequest(() => {
        const failing = (page as { __failNext?: boolean }).__failNext === true;
        (page as { __failNext?: boolean }).__failNext = false;
        return failing ? Promise.reject(new Error('保存できない')) : Promise.resolve();
      });
    });
    const sendRequest = (requestId: number): Promise<void> =>
      reader.app.evaluate(({ BrowserWindow }, id) => {
        const [window] = BrowserWindow.getAllWindows();
        if (window === undefined) throw new Error('ウインドウが、ない');
        window.webContents.send('lifecycle:flushRequest', { requestId: id });
      }, requestId);
    const flushDone = (): Promise<unknown> =>
      reader.app.evaluate(() => (globalThis as unknown as MainRecords).__preloadE2EFlushDone);

    // 1 件目は、失敗する処理。応えが来ないことは、2 件目（成功）の応えが届いたとき、1 件目の応えが無い、で確かめる
    // （待つ時間に頼らない：依頼は、順に処理され、2 件目の応えが届けば、1 件目の判断は終わっている）
    await sendRequest(1);
    await sendRequest(2);
    await expect.poll(flushDone).toStrictEqual([{ requestId: 2 }]);
  });
});
