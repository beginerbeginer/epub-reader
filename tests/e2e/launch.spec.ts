import { _electron as electron, expect, test } from '@playwright/test';

// パッケージ前のビルド（out/）を起動する。パッケージ済みの .app はヒューズで起動できない（docs/10 §4.3）。
// Linux（開発用コンテナ）では、rootで動かすときにChromiumのサンドボックスを切る必要がある。macOSでは付けない。
const platformArgs = process.platform === 'linux' ? ['--no-sandbox'] : [];

test('ウインドウが開き、Hello が表示される @spike', async () => {
  const app = await electron.launch({ args: [...platformArgs, 'out/main/index.js'] });
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId('hello')).toHaveText('Hello');
  } finally {
    await app.close();
  }
});
