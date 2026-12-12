import { app, BrowserWindow, dialog, ipcMain, protocol, session } from 'electron';
import type { OpenDialogOptions } from 'electron';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import {
  APP_UI_ENTRY_URL,
  EXIT_CODE_SECOND_INSTANCE,
  EXIT_CODE_TEST_BUILD_MISUSE,
  FLUSH_TIMEOUT_MS,
} from '../shared/constants.ts';
import { createImportHandlers } from './ipc/import-handlers.ts';
import type { PickedFiles } from './ipc/import-handlers.ts';
import { createLibraryHandlers } from './ipc/library-handlers.ts';
import { registerIpc } from './ipc/register.ts';
import type { IpcHandlers } from './ipc/register.ts';
import { createErrorReporter, errorMessage } from './ipc/report.ts';
import { createSenderCheck } from './ipc/sender.ts';
import { createTokenRegistry } from './ipc/token-registry.ts';
import { createSettingsHandlers } from './ipc/settings-handlers.ts';
import { createUserDataHandlers } from './ipc/userdata-handlers.ts';
import { createFlushCoordinator, createQuitGate } from './lifecycle/quit-flush.ts';
import type { FlushCoordinator, QuitGate } from './lifecycle/quit-flush.ts';
import { acquireSingleInstance } from './lifecycle/single-instance.ts';
import { installAppProtocol } from './protocol/handler.ts';
import { registerAppScheme } from './protocol/scheme.ts';
import { guardWebContents } from './security/guard-web-contents.ts';
import { installSecurity } from './security/install-security.ts';
import { resolveDevServerOrigin } from './security/policy.ts';
import type { SecurityOptions } from './security/types.ts';
import { createDataFolderHolder, describeUnavailable } from './storage/data-folder-holder.ts';
import type { DataFolderHolder } from './storage/data-folder-holder.ts';
import { dataRootPath } from './storage/data-layout.ts';
import { createDataSessionSource } from './storage/data-session.ts';
import { prepareTestBuild } from './test-hooks/index.ts';
import { installIpcTest } from './test-hooks/ipc-handlers.ts';
import { installSecurityLog } from './test-hooks/security-log.ts';

// 開発サーバーのオリジン（pnpm dev のときだけ。詳細設計§7.1「開発サーバーの扱い」）。配布した .app と試験用ビルドでは null。
// 試験用ビルドが見ないのは、実Electronの試験が、本番と同じ経路（app://ui）を確かめるため。
//
// observer（止めた・断ったことの記録の受け口。詳細設計§7.2）は、試験用ビルドだけが渡す。記録は main の globalThis に置き、
// 実Electronの試験が app.evaluate で読む（SEC-02〜04。テスト計画書§6）。本番のビルドでは、`__READER_TEST_HOOKS__` が偽に
// 置き換わり、この分岐と import は、バンドルから消える。最初の要求（画面の読み込み）より前に置くので、ここで作る。
const securityOptions: SecurityOptions = {
  devServerOrigin: resolveDevServerOrigin({
    env: process.env,
    packaged: app.isPackaged,
    testBuild: __READER_TEST_HOOKS__,
  }),
  ...(__READER_TEST_HOOKS__ ? { observer: installSecurityLog(globalThis) } : {}),
};

// メインウインドウ（ウインドウは 1 つ。詳細設計§7.1）。IPC の送信元の検査が、この `webContents.id` を、信頼する相手とする。
// ウインドウがまだない間と、閉じたあとは `null`（送信元の検査は、すべて断る）。
let mainWindow: BrowserWindow | null = null;

// 緩めてはいけない webPreferences（CLAUDE.md 6）。画面は、app://ui/index.html（開発時だけ、開発サーバー）から読む。
function createWindow(gate: QuitGate): void {
  const window = new BrowserWindow({
    width: 1000,
    height: 700,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  mainWindow = window;
  // ウインドウを閉じる操作（赤いボタン）も、終了の要求と同じ関門を通す：閉じると、画面が先に壊れ、`before-quit` より前に、
  // 保存を頼めなくなる（詳細設計§7.4「main の側」）。待ったあと、`window.close()` で、もう 1 度閉じる（2 度目は、関門を通る）。
  window.on('close', (event) => {
    gate.guard(event, () => {
      window.close();
    });
  });
  // 閉じたら、参照を手放す。壊れたウインドウの `webContents` を、読まないため（Electron の決まり）。
  window.on('closed', () => {
    mainWindow = null;
  });

  void window.loadURL(securityOptions.devServerOrigin ?? APP_UI_ENTRY_URL);
}

// EPUB を選ぶダイアログ（複数選べる。`import:pick` の処理に渡す。詳細設計§6.5）。呼ぶ時点で、`dialog` の持ち物を引く：
// 実Electronの試験が、`dialog.showOpenDialog` を置き換える（§15）。`const { showOpenDialog } = dialog` のように、取り出して
// 持つと、置き換えが届かない。メインウインドウがあれば、そのウインドウに付けて（モーダルで）開く。
//
// あえてやらなかったこと：ダイアログの題名・ボタンの文言を決めること。OS の既定で足りる（UI設計書に、決まりがない）。
function pickEpubFiles(): Promise<PickedFiles> {
  const options: OpenDialogOptions = {
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'EPUB', extensions: ['epub'] }],
  };
  return mainWindow === null
    ? dialog.showOpenDialog(options)
    : dialog.showOpenDialog(mainWindow, options);
}

// 本番の、経路ごとの処理。M2-07〜M2-10 が、経路ごとに足す。いま足してあるのは、蔵書を返す `library:load` と、取り込みの
// 3 経路（`import:pick`・`import:fromPaths`・`import:run`。M2-08e1。詳細設計§6.5「取り込みと蔵書の経路の処理」）と、読書データの
// 6 経路（`userdata:*`。M2-10b。同「読書データの経路の処理」）と、設定の 2 経路（`settings:*`。M2-10a。同「設定の経路の処理」）。足していない経路は、登録しない（呼ぶと、Electron が「ハンドラが
// ない」で失敗させ、preload が IO の失敗にそろえる。詳細設計§6.3）。
//
// 処理は、データフォルダを開く部品（M2-04）ができたあとに作る：データフォルダの束は、その部品の状態を、呼ばれたときに見る。
// token の登録簿は、起動のときに 1 つだけ作る。復元・保存の経路（M5）も、同じ登録簿を使う。
//
// あえてやらなかったこと：何もせずに成功を返す、仮の処理を置くこと。呼ぶ側（画面）に、「成功したが、何もしていない」と見える。
function createProductionHandlers(
  dataFolder: DataFolderHolder,
  flush: FlushCoordinator,
): { handlers: Partial<IpcHandlers>; drainWrites: () => Promise<void> } {
  const dataSession = createDataSessionSource(dataFolder);
  const tokens = createTokenRegistry({
    // 単調に増える時計（システムの時計を変えられても、期限が伸び縮みしない）
    now: () => performance.now(),
    randomBytes: (size) => randomBytes(size),
  });
  return {
    handlers: {
      ...createLibraryHandlers({ session: dataSession }),
      ...createImportHandlers({ tokens, session: dataSession, pickEpubFiles }),
      ...createUserDataHandlers({ session: dataSession }),
      ...createSettingsHandlers({ session: dataSession }),
      ...flush.handlers,
    },
    // 終了のときに、書き込みの列が空になるのを待つ（詳細設計§7.4）。データフォルダを開けていなければ、待つものがない
    drainWrites: () => {
      const session = dataSession();
      return session.ok ? session.value.queue.drain() : Promise.resolve();
    },
  };
}

// 処理が投げた例外を、main のログ（標準エラー）へ、1 行で書く（画面には渡らない。画面には、固定の文言の失敗だけが返る）。
// ロガーは、まだない。
const reportUnexpectedError = createErrorReporter((line) => {
  process.stderr.write(line);
});

// 起動の順序（詳細設計§7.1）の 4：IPC の登録（§6.5）。プロトコルのハンドラのあと、ウインドウを作る前に呼ぶ。
// 試験用ビルドだけが、経路ごとの処理を、試験が差し替えられるようにする（詳細設計§7.1「IPC の処理の差し替え」）。
// 本番のビルドでは、`__READER_TEST_HOOKS__` が偽に置き換わり、`hook` は常に `undefined` で、仕掛けは、バンドルから消える。
function setUpIpc(productionHandlers: Partial<IpcHandlers>): void {
  const hook = __READER_TEST_HOOKS__ ? installIpcTest(globalThis, productionHandlers) : undefined;
  registerIpc({
    ipcMain,
    isTrustedSender: createSenderCheck({
      trustedContentsId: () => mainWindow?.webContents.id ?? null,
      devServerOrigin: securityOptions.devServerOrigin,
    }),
    handlers: hook?.handlers ?? productionHandlers,
    onUnexpectedError: (channel, error) => {
      reportUnexpectedError(channel, error);
      hook?.onUnexpectedError(channel, error);
    },
  });
}

// 起動の順序（詳細設計§7.1）の 1：試験用ビルドだけが、データフォルダを、環境変数が指す一時フォルダへ切り替える。
// 単一インスタンスのロック（M2-06）は、userData の中に作られるので、これより前に取らない。
// 本番ビルドでは、__READER_TEST_HOOKS__ が false に置き換わり、この分岐は、呼ぶ先の仕掛けごと、バンドルから消える。
//
// あえてやらなかったこと：app.exit のあとで、起動の処理に進まないための旗（startable のようなもの）。
// この時点（準備完了の前）の app.exit は、その場でプロセスを終え、あとの行は動かない（Linux・Electron 45.6.2 で
// 確かめた）。旗を付けても外しても、どの試験の結果も変わらなかった（変異解析 I05）。macOS で、断られた起動が
// 既定のデータフォルダを作らないことは、SP-07a の試験②が見張る。
if (__READER_TEST_HOOKS__) {
  const preparation = prepareTestBuild(process.env, app);
  if (preparation.kind === 'refused') {
    process.stderr.write(`${preparation.message}\n`);
    app.exit(EXIT_CODE_TEST_BUILD_MISUSE);
  }
}

// 起動の順序（詳細設計§7.1）の 2：単一インスタンスのロック。1（userData の切り替え）のあと、準備完了の前に取る：ロックの
// ファイルは、そのときの userData の中に作られる（SP-07a）。取れなければ（同じデータフォルダで、すでに動いている）、その場で
// 終える。準備完了の前の app.exit は、あとの行を動かさず、データフォルダにも触れない（上の説明のとおり）。
// 取れたら、2 回目の起動を受けて、メインウインドウを前面に出す（詳細設計§7.1「単一インスタンス」）。
if (acquireSingleInstance({ app, window: () => mainWindow }) === 'refused') {
  app.exit(EXIT_CODE_SECOND_INSTANCE);
}

// 起動の順序（詳細設計§7.1）の 3：準備完了の前に、カスタムスキーム app を、権限つきで登録する。
registerAppScheme(protocol);

// 同じく 4：webContents ごとの守り（遷移・新規窓）は、準備完了の前に登録して、作られた直後の最初の読み込みから守る。
app.on('web-contents-created', (_event, contents) => {
  guardWebContents(contents, securityOptions);
});

// 起動の順序（詳細設計§7.1）の 4：セキュリティ設定（CSP、通信の遮断、権限）→ プロトコルのハンドラ → IPC の登録 →
// データフォルダを開く（検証と回収。§8.5）→ ウインドウ。開く処理は、ウインドウより前：「新規操作を受け付ける前に、
// 有効世代・索引を検証する」（基本設計§6.4）。画面が先に出ると、画面からの IPC が、検証の前に届く。
//
// 開けなくても（`active.json` が壊れている、新しい版など）、ウインドウは作る：復元の案内（基本設計§6.4）は、アプリの中でしか
// できない。データには、何も書かず、何も消していない（`openDataFolder` の決まり）。`book`・`cover` は 503 になる。
//
// あえてやらなかったこと：開けなかったとき、アプリを終了すること。終了すると、利用者は、壊れたデータを前にして、何もできない。
void app.whenReady().then(async () => {
  installSecurity(session.defaultSession, securityOptions);
  const dataFolder = createDataFolderHolder({
    root: dataRootPath(app.getPath('userData')),
    appVersion: app.getVersion(),
    onUnexpectedError: (error) => {
      process.stderr.write(
        `データフォルダを開く処理で、予期しない例外が起きた：${errorMessage(error)}\n`,
      );
    },
  });
  installAppProtocol(protocol, {
    // 有効世代のフォルダ。開けていない間（開く前・開けなかったとき）は、例外を投げ、本・表紙の要求は 503 になる（§7.3）。
    // 世代が替わる（復元。M5）ので、値でなく、要求のたびに読む関数を渡す。
    dataRoot: dataFolder.generationRoot,
    appRoot: join(import.meta.dirname, '../renderer'),
  });
  const flush = createFlushCoordinator({
    // 画面へ保存を頼む。ウインドウがない・壊れているときは、頼まない（待たない）
    send: (payload) => {
      const window = mainWindow;
      if (window === null || window.isDestroyed()) return false;
      window.webContents.send('lifecycle:flushRequest', payload);
      return true;
    },
    timeoutMs: FLUSH_TIMEOUT_MS,
  });
  const production = createProductionHandlers(dataFolder, flush);
  setUpIpc(production.handlers);
  // 終了の関門（詳細設計§7.4）：終了の要求（Cmd-Q・メニュー・`app.quit()`）と、ウインドウを閉じる操作の、どちらも通す
  const gate = createQuitGate({
    flush: () => flush.request(),
    drain: () => production.drainWrites(),
    timeoutMs: FLUSH_TIMEOUT_MS,
    onError: (error) => {
      process.stderr.write(`終了時の保存待ちで、予期しない例外が起きた：${errorMessage(error)}\n`);
    },
  });
  app.on('before-quit', (event) => {
    gate.guard(event, () => {
      app.quit();
    });
  });
  const opened = await dataFolder.open();
  if (opened.kind === 'unavailable') process.stderr.write(describeUnavailable(opened.error));
  createWindow(gate);
  app.on('window-all-closed', () => {
    app.quit();
  });
});
