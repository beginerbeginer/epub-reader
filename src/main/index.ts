import { app, BrowserWindow } from 'electron';
import { join } from 'node:path';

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

  const devServerUrl = process.env['ELECTRON_RENDERER_URL'];
  if (devServerUrl !== undefined) {
    void window.loadURL(devServerUrl);
  } else {
    void window.loadFile(join(import.meta.dirname, '../renderer/index.html'));
  }
}

void app.whenReady().then(() => {
  createWindow();
  app.on('window-all-closed', () => {
    app.quit();
  });
});
