import { app, BrowserWindow, ipcMain, protocol, session } from 'electron';
import { join } from 'node:path';
import { APP_UI_ENTRY_URL, EXIT_CODE_TEST_BUILD_MISUSE } from '../shared/constants.ts';
import { registerIpc } from './ipc/register.ts';
import type { IpcHandlers } from './ipc/register.ts';
import { createErrorReporter } from './ipc/report.ts';
import { createSenderCheck } from './ipc/sender.ts';
import { installAppProtocol } from './protocol/handler.ts';
import { registerAppScheme } from './protocol/scheme.ts';
import { guardWebContents } from './security/guard-web-contents.ts';
import { installSecurity } from './security/install-security.ts';
import { resolveDevServerOrigin } from './security/policy.ts';
import type { SecurityOptions } from './security/types.ts';
import { testDataRoot } from './test-hooks/data-root.ts';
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
function createWindow(): void {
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
  // 閉じたら、参照を手放す。壊れたウインドウの `webContents` を、読まないため（Electron の決まり）。
  window.on('closed', () => {
    mainWindow = null;
  });

  void window.loadURL(securityOptions.devServerOrigin ?? APP_UI_ENTRY_URL);
}

// 本番の、経路ごとの処理。M2-07〜M2-10 が、経路ごとに足す。いまは、どの経路も登録しない（呼ぶと、Electron が「ハンドラがない」で
// 失敗させ、preload が IO の失敗にそろえる。詳細設計§6.3）。
//
// あえてやらなかったこと：何もせずに成功を返す、仮の処理を置くこと。呼ぶ側（画面）に、「成功したが、何もしていない」と見える。
const productionHandlers: Partial<IpcHandlers> = {};

// 処理が投げた例外を、main のログ（標準エラー）へ、1 行で書く（画面には渡らない。画面には、固定の文言の失敗だけが返る）。
// ロガーは、まだない。
const reportUnexpectedError = createErrorReporter((line) => {
  process.stderr.write(line);
});

// 起動の順序（詳細設計§7.1）の 4：IPC の登録（§6.5）。プロトコルのハンドラのあと、ウインドウを作る前に呼ぶ。
// 試験用ビルドだけが、経路ごとの処理を、試験が差し替えられるようにする（詳細設計§7.1「IPC の処理の差し替え」）。
// 本番のビルドでは、`__READER_TEST_HOOKS__` が偽に置き換わり、`hook` は常に `undefined` で、仕掛けは、バンドルから消える。
function setUpIpc(): void {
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

// 起動の順序（詳細設計§7.1）の 3：準備完了の前に、カスタムスキーム app を、権限つきで登録する。
registerAppScheme(protocol);

// 同じく 4：webContents ごとの守り（遷移・新規窓）は、準備完了の前に登録して、作られた直後の最初の読み込みから守る。
app.on('web-contents-created', (_event, contents) => {
  guardWebContents(contents, securityOptions);
});

void app.whenReady().then(() => {
  // セキュリティ設定（CSP、通信の遮断、権限）→ プロトコルのハンドラ → IPC の登録 → ウインドウ。
  // データフォルダの検証（M2-03）は、このあとの作業で、IPC の登録とウインドウの間に入る。
  installSecurity(session.defaultSession, securityOptions);
  installAppProtocol(protocol, {
    // データフォルダの検証と有効世代（M2-03）ができるまでは、使えない（本・表紙の要求は 503 になる）。
    // 試験用ビルドだけは、試験が置いた本を読めるように、仮の置き場を返す（詳細設計§7.1「本の置き場（仮）」。M2-04 で消す）。
    // 本番のビルドでは、`__READER_TEST_HOOKS__` が偽に置き換わり、この分岐と import は、バンドルから消える。
    dataRoot: () => {
      if (__READER_TEST_HOOKS__) return testDataRoot(app.getPath('userData'));
      throw new Error('データフォルダは、まだ使えない（M2-03）');
    },
    appRoot: join(import.meta.dirname, '../renderer'),
  });
  setUpIpc();
  createWindow();
  app.on('window-all-closed', () => {
    app.quit();
  });
});
