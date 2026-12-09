import { defineConfig } from '@playwright/test';

// いまは実Electronの試験（e2e）だけ。UI・エンジン・画像比較のプロジェクトは M0-04 で足す。
export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  forbidOnly: !!process.env['CI'],
  retries: 0,
  reporter: [['list']],
  projects: [{ name: 'e2e', testDir: './tests/e2e' }],
});
