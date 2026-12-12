import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { APP_UI_ENTRY_URL, DEFAULT_SETTINGS } from '../../src/shared/constants.ts';
import type { IpcInvokeChannel } from '../../src/shared/ipc/channels.ts';
import { expect, test, type ReaderApp } from './support/reader-app.ts';

// main の IPC の受け口を、起動の順序の中に配線したこと（詳細設計§6.5・§7.1。M2-05c2）を、実Electronで確かめる。
// 本物のウインドウの、本物の `window.readerApi` から呼び、送信元の検査・引数の数・入力の検証・処理への受け渡し・例外の扱いが、
// つながって動くことを見る。コンポーネントテスト（tests/main/ipc-register.test.ts、ipc-sender.test.ts）は、それぞれを、
// 偽物の `event` で確かめている。ここでは、偽物では確かめられない、次の 4 つを見る。
// ①窓口の 24 の経路が、すべて、main に登録されていて、窓口が送る入力が、main の検証を通る、
// ②メインウインドウ以外の画面からの呼び出しを、本物の `webContents` で、断る、
// ③処理の例外が、画面には固定の文言の失敗として返り、元のメッセージは main の記録にだけ残る、
// ④main から画面への保存依頼と、画面からの応答が、同じ配線の上を通る。
//
// 経路ごとの処理は、M2-07〜M2-10 が足している最中（M2-08e1 で、`library:load` と `import:*` が入った）。試験用ビルドだけが、
// 試験が差し込んだ動き（`reader.ipc.setBehavior`）で処理を差し替える（詳細設計§7.1「IPC の処理の差し替え」）。差し込んだ動きは、
// 本番の処理より優先されるので、この試験は、使う経路すべてに動きを差し込む。あとの工程で、本番の処理が足されても、
// 結果は変わらない。
//
// 試験の名前の `@env` は、特定の AC でなく、画面から main までの配線そのものを確かめる、足場の試験（docs/05 §5.21）。
//
// あえてやらなかったこと：
// - `ipcMain.handle` を、試験が直接呼んで、処理を置くこと。`registerIpc` を通らないので、送信元の検査と入力の検証が、
//   本物の配線で確かめられない（M2-05c1 の試験は、窓口だけを確かめるために、その方法を使う）。
// - 送信元が、最上位でないフレームや、自アプリ以外のページである場合。preload は、最上位のフレームにだけ付くので、
//   画面の側から、その呼び出しを作れない。判定の規則は、tests/main/ipc-sender.test.ts が、偽物の `event` で確かめている。
// - 登録の順序（ウインドウを作る前）だけを取り出した確認。順序を入れ替えても、画面を読み込んだあとの呼び出しは通るので、
//   実Electronの試験では、見分けられない。起動の順序は、`main/index.ts` の並びと、設計書§7.1 で守る。

/** 試験用ビルド（pnpm build:e2e）の preload。本物の窓が読み込むものと同じ（main/index.ts の `../preload/index.cjs`）。 */
const PRELOAD_ENTRY = resolve('out-e2e/preload/index.cjs');

const BOOK_ID = 'a'.repeat(64);
const AT = '2026-12-11T09:30:00.000Z';
const CFI = 'epubcfi(/6/4!/4/2/1:0)';
const TOKEN = '0123456789abcdef0123456789abcdef';
const BOOKMARK_ID = '3b241101-e2bb-4255-8caf-4136c566a962';
const ANNOTATION_ID = '9b2c6d7e-0f43-4a8f-bd1a-5c0f6a2e7d11';
const TOKEN_SOURCE = { kind: 'token', token: TOKEN };
const BOOKMARK = { id: BOOKMARK_ID, cfi: CFI, label: '', chapterTitle: '一', createdAt: AT };
const POSITION = { cfi: CFI, progress: 0.25, chapterTitle: null, updatedAt: AT };

/** 全経路に差し込む失敗の `detail`（本番の処理の失敗や、検証の失敗と、見分けるため）。 */
const STUBBED_DETAIL = '試験が差し込んだ失敗';
/** 例外の経路の、画面に返る固定の文言（src/main/ipc/register.ts の UNEXPECTED_DETAIL と同じ）。 */
const UNEXPECTED_DETAIL = '処理中に予期しない例外が起きた';
/** 例外のメッセージに混ぜる目印。画面に出てはならない（パス・内部の名前の代わり）。 */
const SECRET_MARKER = '/Users/example/secret-book.epub';
const REQUEST_ID = 7;
/** 本文に見立てた、長い日本語（10,000 文字）。 */
const LONG_JAPANESE_TEXT = '吾輩は猫である。名前はまだ無い。'.repeat(625);

type PageFunction = (...args: unknown[]) => Promise<unknown>;

/** 画面の世界の、窓口を、名前（`library.load` など）で呼ぶための見方。このフォルダの型検査は DOM を持たない。 */
interface PageDynamicGlobals {
  readonly readerApi: Readonly<
    Record<string, Readonly<Record<string, PageFunction | undefined>> | undefined>
  >;
}

/** 画面の世界の、窓口のうち、直接使う関数と、`<input>` の、型だけの宣言。 */
interface PageGlobals {
  readonly readerApi: {
    readonly import: { readonly fromDroppedFiles: (files: unknown[]) => Promise<unknown> };
    readonly lifecycle: { readonly onFlushRequest: (handler: () => Promise<void>) => () => void };
  };
  readonly document: {
    createElement(tag: string): { type: string; multiple: boolean; id: string };
    readonly body: { append(node: unknown): void };
    querySelector(selector: string): { readonly files: ArrayLike<unknown> } | null;
  };
}

interface FlushProbe {
  __flushCalls: number;
}

/** 窓口の関数を、名前で呼ぶ。拒否されない（失敗は `Result`）ので、返ってきた値を、そのまま返す。 */
function callWindowFunction(page: Page, name: string, args: readonly unknown[]): Promise<unknown> {
  return page.evaluate(
    ({ functionName, functionArgs }) => {
      const [group, member] = functionName.split('.');
      const target =
        group === undefined || member === undefined
          ? undefined
          : (globalThis as unknown as PageDynamicGlobals).readerApi[group]?.[member];
      if (target === undefined) throw new Error(`窓口に ${functionName} が、ない`);
      return target(...functionArgs);
    },
    { functionName: name, functionArgs: args },
  );
}

/**
 * メインウインドウと同じ設定・同じ preload・同じ場所（app://ui）の、もう 1 つのウインドウから、`library.load()` を呼ぶ。
 * ちがうのは、メインウインドウの `webContents` でないことだけ。`closeMainWindowFirst` が真のときは、呼ぶ前に、
 * メインウインドウを閉じる（`closed` を待つ）。
 */
function callFromOtherWindow(reader: ReaderApp, closeMainWindowFirst: boolean): Promise<unknown> {
  return reader.app.evaluate(
    async ({ BrowserWindow }, { url, preload, closeMain }) => {
      const [main] = BrowserWindow.getAllWindows();
      const other = new BrowserWindow({
        show: false,
        webPreferences: {
          // 本物の窓（main/index.ts）と同じ設定
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          webSecurity: true,
          preload,
        },
      });
      try {
        await other.loadURL(url);
        if (closeMain) {
          if (main === undefined) throw new Error('メインウインドウが、ない');
          const closed = new Promise<void>((resolveClosed) => {
            main.once('closed', () => {
              resolveClosed();
            });
          });
          main.close();
          await closed;
        }
        return (await other.webContents.executeJavaScript(
          'window.readerApi.library.load()',
        )) as unknown;
      } finally {
        // メインウインドウを閉じたあとは、残った窓を閉じない（すべての窓が閉じると、アプリが終わり、この結果が届かない）。
        // 窓は、試験の終わりに、アプリごと閉じる。
        if (!closeMain) other.destroy();
      }
    },
    { url: APP_UI_ENTRY_URL, preload: PRELOAD_ENTRY, closeMain: closeMainWindowFirst },
  );
}

/** 窓口の関数の呼び出し 1 件：呼ぶ関数、渡す引数、main の処理に届くはずの経路と入力。 */
interface WindowCall {
  readonly name: string;
  readonly args: readonly unknown[];
  readonly channel: IpcInvokeChannel;
  readonly input: unknown;
}

// 窓口の関数のうち、引数だけで呼べる 22 個。残りの 2 つの経路は、別の試験で確かめる：
// `import:fromPaths`（本物の `File` が要る。ドロップの試験）と `lifecycle:flushDone`（main からの依頼への応答。保存依頼の試験）。
// 入力は、窓口が main に送る形（詳細設計§6.3 の表）。
const WINDOW_CALLS: readonly WindowCall[] = [
  { name: 'library.load', args: [], channel: 'library:load', input: undefined },
  {
    name: 'library.markOpened',
    args: [BOOK_ID, AT],
    channel: 'library:markOpened',
    input: { bookId: BOOK_ID, at: AT },
  },
  {
    name: 'library.delete',
    args: [BOOK_ID],
    channel: 'library:delete',
    input: { bookId: BOOK_ID },
  },
  { name: 'settings.load', args: [], channel: 'settings:load', input: undefined },
  {
    name: 'settings.save',
    args: [DEFAULT_SETTINGS],
    channel: 'settings:save',
    input: DEFAULT_SETTINGS,
  },
  {
    name: 'userdata.load',
    args: [BOOK_ID],
    channel: 'userdata:load',
    input: { bookId: BOOK_ID },
  },
  {
    name: 'userdata.savePosition',
    args: [BOOK_ID, POSITION],
    channel: 'userdata:savePosition',
    input: { bookId: BOOK_ID, position: POSITION },
  },
  {
    name: 'userdata.upsertBookmark',
    args: [BOOK_ID, BOOKMARK],
    channel: 'userdata:upsertBookmark',
    input: { bookId: BOOK_ID, bookmark: BOOKMARK },
  },
  {
    name: 'userdata.deleteBookmark',
    args: [BOOK_ID, BOOKMARK_ID],
    channel: 'userdata:deleteBookmark',
    input: { bookId: BOOK_ID, id: BOOKMARK_ID },
  },
  {
    name: 'userdata.upsertHighlight',
    args: [
      BOOK_ID,
      {
        id: ANNOTATION_ID,
        cfi: CFI,
        text: '吾輩は猫である。',
        color: 'pink',
        note: '',
        chapterTitle: null,
        createdAt: AT,
        updatedAt: AT,
      },
    ],
    channel: 'userdata:upsertHighlight',
    input: {
      bookId: BOOK_ID,
      highlight: {
        id: ANNOTATION_ID,
        cfi: CFI,
        text: '吾輩は猫である。',
        color: 'pink',
        note: '',
        chapterTitle: null,
        createdAt: AT,
        updatedAt: AT,
      },
    },
  },
  {
    name: 'userdata.deleteHighlight',
    args: [BOOK_ID, ANNOTATION_ID],
    channel: 'userdata:deleteHighlight',
    input: { bookId: BOOK_ID, id: ANNOTATION_ID },
  },
  { name: 'import.pick', args: [], channel: 'import:pick', input: undefined },
  {
    name: 'import.run',
    args: [[TOKEN_SOURCE]],
    channel: 'import:run',
    input: { sources: [TOKEN_SOURCE] },
  },
  { name: 'backup.pickZip', args: [], channel: 'backup:pickZip', input: undefined },
  {
    name: 'backup.pickSave',
    args: ['reader-backup.zip'],
    channel: 'backup:pickSave',
    input: { suggestedName: 'reader-backup.zip' },
  },
  {
    name: 'backup.export',
    args: [TOKEN_SOURCE],
    channel: 'backup:export',
    input: { target: TOKEN_SOURCE },
  },
  {
    name: 'backup.restore',
    args: [TOKEN_SOURCE],
    channel: 'backup:restore',
    input: { source: TOKEN_SOURCE },
  },
  {
    name: 'file.pickSave',
    args: ['markdown', '吾輩は猫である.md'],
    channel: 'file:pickSave',
    input: { kind: 'markdown', suggestedName: '吾輩は猫である.md' },
  },
  {
    name: 'file.writeText',
    args: [TOKEN_SOURCE, '# 見出し\n本文'],
    channel: 'file:writeText',
    input: { target: TOKEN_SOURCE, text: '# 見出し\n本文' },
  },
  {
    name: 'shell.openExternal',
    args: ['https://example.com/a?b=1#c'],
    channel: 'shell:openExternal',
    input: { url: 'https://example.com/a?b=1#c' },
  },
  { name: 'shell.showDataFolder', args: [], channel: 'shell:showDataFolder', input: undefined },
  { name: 'app.dataFolderPath', args: [], channel: 'app:dataFolderPath', input: undefined },
];

test.describe('main への IPC の配線（実Electron） @env', () => {
  test('窓口の 22 の関数の呼び出しが、それぞれの経路の処理に、窓口が送った入力のまま届く（送信元の検査と入力の検証を通る）', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    // 全経路に、失敗を返す動きを差し込む（本番の処理が足された経路でも、同じ形で、処理に届いたことを見るため）
    for (const call of WINDOW_CALLS) {
      await reader.ipc.setBehavior(call.channel, {
        kind: 'fail',
        error: { code: 'IO', detail: STUBBED_DETAIL },
      });
    }

    for (const call of WINDOW_CALLS) {
      const result = await callWindowFunction(reader.window, call.name, call.args);
      // 差し込んだ失敗が、そのまま返る。検証が断った（VALIDATION）のではなく、処理に届いたことを、ここで見る
      expect(result, call.name).toStrictEqual({
        ok: false,
        error: { code: 'IO', detail: STUBBED_DETAIL },
      });
    }

    expect(await reader.ipc.calls()).toStrictEqual(
      WINDOW_CALLS.map((call) => ({ channel: call.channel, input: call.input })),
    );
    expect(await reader.ipc.errors()).toStrictEqual([]);
  });

  test('処理が返した成功の値と失敗は、そのまま窓口の戻り値になる', async ({ launchReaderApp }) => {
    const reader = await launchReaderApp();
    await reader.ipc.setBehavior('app:dataFolderPath', { kind: 'ok', value: '/data/Reader' });
    await reader.ipc.setBehavior('library:load', { kind: 'ok', value: [] });
    await reader.ipc.setBehavior('userdata:upsertBookmark', { kind: 'ok' });
    await reader.ipc.setBehavior('settings:load', {
      kind: 'fail',
      error: { code: 'PERMISSION_DENIED', detail: '差し込んだ失敗' },
    });

    expect(await callWindowFunction(reader.window, 'app.dataFolderPath', [])).toStrictEqual({
      ok: true,
      value: '/data/Reader',
    });
    expect(await callWindowFunction(reader.window, 'library.load', [])).toStrictEqual({
      ok: true,
      value: [],
    });
    expect(
      await callWindowFunction(reader.window, 'userdata.upsertBookmark', [BOOK_ID, BOOKMARK]),
    ).toStrictEqual({ ok: true, value: undefined });
    expect(await callWindowFunction(reader.window, 'settings.load', [])).toStrictEqual({
      ok: false,
      error: { code: 'PERMISSION_DENIED', detail: '差し込んだ失敗' },
    });
  });

  test('入れ子の入力と、長い日本語の文字列は、欠けも、文字化けもなく、処理に届く', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    await reader.ipc.setBehavior('userdata:upsertHighlight', { kind: 'ok' });
    const highlight = {
      id: ANNOTATION_ID,
      cfi: CFI,
      text: LONG_JAPANESE_TEXT,
      color: 'yellow',
      note: 'メモ\n二行目 😀',
      chapterTitle: '第一章',
      createdAt: AT,
      updatedAt: AT,
    };

    const result = await callWindowFunction(reader.window, 'userdata.upsertHighlight', [
      BOOK_ID,
      highlight,
    ]);

    expect(result).toStrictEqual({ ok: true, value: undefined });
    const calls = await reader.ipc.calls();
    expect(calls).toStrictEqual([
      { channel: 'userdata:upsertHighlight', input: { bookId: BOOK_ID, highlight } },
    ]);
  });

  test('不正な入力は、VALIDATION の失敗で返り、処理に届かない。失敗に、入力の値は入らない', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    const badBookId = 'not-a-book-id-MARKER';

    const result = await callWindowFunction(reader.window, 'userdata.load', [badBookId]);

    expect(result).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
    expect(JSON.stringify(result)).not.toContain('MARKER');
    expect(await reader.ipc.calls()).toStrictEqual([]);
    // 検証の失敗は、想定どおりの断り方であり、処理の例外ではない
    expect(await reader.ipc.errors()).toStrictEqual([]);
  });

  test('メインウインドウでない画面（同じ preload を持つ、自アプリのページ）からの呼び出しは、送信元の検査で止まり、処理に届かない', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    await reader.ipc.setBehavior('library:load', { kind: 'ok', value: [] });

    // ページの場所（app://ui）は、信頼する場所と同じ。ちがうのは、メインウインドウの `webContents` でないことだけ
    const fromOtherWindow = await callFromOtherWindow(reader, false);

    expect(fromOtherWindow).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION', detail: expect.stringMatching(/^sender:/) as unknown },
    });
    expect(await reader.ipc.calls()).toStrictEqual([]);

    // 断ったあとも、メインウインドウからの呼び出しは、通る
    expect(await callWindowFunction(reader.window, 'library.load', [])).toStrictEqual({
      ok: true,
      value: [],
    });
    expect(await reader.ipc.calls()).toStrictEqual([{ channel: 'library:load', input: undefined }]);
  });

  test('メインウインドウを閉じたあとは、ほかの画面からの呼び出しを、すべて断る（閉じた窓を、信頼し続けない）', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    await reader.ipc.setBehavior('library:load', { kind: 'ok', value: [] });

    const afterClosed = await callFromOtherWindow(reader, true);

    expect(afterClosed).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION', detail: expect.stringMatching(/^sender:/) as unknown },
    });
    // 閉じる操作は、終了時の保存待ち（詳細設計§7.4。M2-06b）を通り、画面（preload）が `lifecycle:flushDone` で応える。
    // それは、メインウインドウ自身の呼び出しなので、除く。ほかの画面からの呼び出しが、1 つも処理に届かないことを見る
    const calls = await reader.ipc.calls();
    expect(calls.filter((call) => call.channel !== 'lifecycle:flushDone')).toStrictEqual([]);
    // 閉じた窓の `webContents` を読んで落ちた（例外になった）のではなく、「信頼する窓がない」として、断った
    expect(await reader.ipc.errors()).toStrictEqual([]);
  });

  test('処理が投げた例外は、固定の文言の IO の失敗で返る。元のメッセージは、画面に出ず、main の記録にだけ残る', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    // main のログ（標準エラー）に書かれる行を、集める。本番に残る、処理の失敗の唯一の手がかり
    const stderr: string[] = [];
    reader.app.process().stderr?.on('data', (chunk: Buffer | string) => {
      stderr.push(String(chunk));
    });
    await reader.ipc.setBehavior('library:delete', {
      kind: 'throw',
      message: `読めない：${SECRET_MARKER}`,
    });

    const result = await callWindowFunction(reader.window, 'library.delete', [BOOK_ID]);

    expect(result).toStrictEqual({ ok: false, error: { code: 'IO', detail: UNEXPECTED_DETAIL } });
    expect(JSON.stringify(result)).not.toContain('secret-book');
    expect(await reader.ipc.errors()).toStrictEqual([
      { channel: 'library:delete', message: `読めない：${SECRET_MARKER}` },
    ]);
    // 標準エラーへは、経路の名前と元のメッセージが、1 行で書かれる（画面には出ない）
    await expect
      .poll(() => stderr.join(''))
      .toContain(`IPC の処理が、例外で終わった（library:delete）：読めない：${SECRET_MARKER}\n`);

    // 例外のあとも、受け口は生きていて、次の呼び出しは通る
    await reader.ipc.setBehavior('library:delete', { kind: 'ok' });
    expect(await callWindowFunction(reader.window, 'library.delete', [BOOK_ID])).toStrictEqual({
      ok: true,
      value: undefined,
    });
  });

  test('ドロップされたファイル：本物のパスが、preload から main の検証を通って、import:fromPaths の処理に届く', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'reader-ipc-wiring-')));
    try {
      const pathA = join(directory, 'a.epub');
      const pathB = join(directory, 'b.epub');
      await writeFile(pathA, 'a');
      await writeFile(pathB, 'b');
      await reader.ipc.setBehavior('import:fromPaths', { kind: 'ok', value: [TOKEN_SOURCE] });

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

      const result = await reader.window.evaluate(() => {
        const page = globalThis as unknown as PageGlobals;
        const input = page.document.querySelector('#drop-probe');
        if (input === null) throw new Error('入力欄が、ない');
        return page.readerApi.import.fromDroppedFiles(Array.from(input.files));
      });

      expect(result).toStrictEqual({ ok: true, value: [TOKEN_SOURCE] });
      expect(await reader.ipc.calls()).toStrictEqual([
        { channel: 'import:fromPaths', input: { paths: [pathA, pathB] } },
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('終了時の保存依頼：main が送ると、画面の処理が呼ばれ、画面の応答が、lifecycle:flushDone の処理に届く', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    await reader.window.evaluate(() => {
      const page = globalThis as unknown as PageGlobals & FlushProbe;
      page.__flushCalls = 0;
      page.readerApi.lifecycle.onFlushRequest(() => {
        page.__flushCalls += 1;
        return Promise.resolve();
      });
    });

    await reader.app.evaluate(({ BrowserWindow }, requestId) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send('lifecycle:flushRequest', { requestId });
    }, REQUEST_ID);

    // 応答は、画面の処理が終わってから、非同期で届く。届くのを、状態で待つ
    await expect
      .poll(() => reader.ipc.calls())
      .toStrictEqual([{ channel: 'lifecycle:flushDone', input: { requestId: REQUEST_ID } }]);
    expect(
      await reader.window.evaluate(() => (globalThis as unknown as FlushProbe).__flushCalls),
    ).toBe(1);
  });
});
