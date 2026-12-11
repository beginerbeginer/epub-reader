import { expect, test } from '@playwright/test';

// UI試験の雛形。Vite 開発サーバー（pnpm dev:web）に、Playwright の Chromium でつなぐ。
// 実Electronの試験（tests/e2e/）とは、起動する対象が違う。こちらはメモリ保存で動く renderer だけを見る。
test('Vite 開発サーバー上の renderer が表示される @env', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('library-screen')).toBeVisible();
});
