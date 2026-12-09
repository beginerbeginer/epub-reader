import { app, BrowserWindow } from 'electron';
import { join } from 'node:path';
import { EXIT_CODE_TEST_BUILD_MISUSE } from '../shared/constants.ts';
import { prepareTestBuild } from './test-hooks/index.ts';

// セキュリティの設定（CSP、通信遮断、権限の拒否など）は M1-05 で本番どおりに入れる。
// ここでは、緩めてはいけない webPreferences（CLAUDE.md 6）だけを最初から正しい値にしておく。
function createWindow(): void {
  const window = new BrowserWindow({
    width: 1000,
    height: 700,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  const devServerUrl = process.env.ELECTRON_RENDERER_URL;
  if (devServerUrl !== undefined) {
    void window.loadURL(devServerUrl);
  } else {
    void window.loadFile(join(import.meta.dirname, '../renderer/index.html'));
  }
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

void app.whenReady().then(() => {
  createWindow();
  app.on('window-all-closed', () => {
    app.quit();
  });
});
