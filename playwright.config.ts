import { defineConfig, devices } from '@playwright/test';

// pnpm dev:web が起動する Vite 開発サーバー（vite.web.config.ts で固定したポート）。
const webUrl = 'http://127.0.0.1:5173';

// 試験の層ごとのプロジェクト（テスト計画書§2）。
//  - ui：Vite 開発サーバー上の Chromium（メモリ保存）
//  - vrt：画像比較。ui と同じ場所の *.vrt.spec.ts。描画の条件はテスト計画書§5.1
//  - engine：エンジン契約。Chromium の中で foliate-js のアダプタを動かす
//  - e2e：実Electron（パッケージ前の試験用ビルド out-e2e/。先に pnpm build:e2e。起動は tests/e2e/support/reader-app.ts）
export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  // 試験が使う合成EPUB（tests/fixtures/generated/）は、試験の前に1回、ここで書く。生成物は Git に入れず、
  // macOS のCIのジョブは pnpm fixtures（EPUBCheck に Java が要る）を動かさないため（テスト計画書§3.2）
  globalSetup: './tests/fixtures/build/global-setup.ts',
  // CI では HTML のレポートも出し、失敗したときの成果物として保存する（docs/10 §5）。
  // playwright-report/ は .gitignore に入れてあり、リポジトリにはコミットしない
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  // 開発サーバーは、どのプロジェクトを選んでも起動する。ui・vrt だけで起動するようにすると、
  // 実行するプロジェクトを引数から読み取る仕組みが要り、--project の書き方の違いで壊れる。
  // e2e のときは使わないが、起動の数秒を払うほうが、設定が単純で確実なので採った。
  webServer: {
    // --bypass-lock：Vite は、同じプロジェクトで開発サーバーを二重に起動させない。ところが、前回の試験で
    // 終了した開発サーバーが、init の無いコンテナ（Dockerの既定など）でゾンビとして残ると、生きていると
    // 判定され、続けて実行した試験が起動できない。ポートは strictPort で固定してあり、二重の起動はそちらで防げる。
    // 人が起動する pnpm dev:web には付けず、Vite の保護はそのまま残す
    command: 'pnpm dev:web --bypass-lock',
    url: webUrl,
    // 手元では、すでに起動している開発サーバーを使い回す。CIでは毎回まっさらにする
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
  projects: [
    {
      name: 'ui',
      testDir: './tests/ui',
      testIgnore: '**/*.vrt.spec.ts',
      use: {
        ...devices['Desktop Chrome'],
        baseURL: webUrl,
        viewport: { width: 1280, height: 800 },
      },
    },
    {
      name: 'vrt',
      testDir: './tests/ui',
      testMatch: '**/*.vrt.spec.ts',
      use: {
        ...devices['Desktop Chrome'],
        baseURL: webUrl,
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
      },
      // 基準画像の名前は <画面>-<状態>-<テーマ>.png（テスト計画書§5.1）。名前だけで決まるように、
      // OS やプロジェクト名を含む既定の置き場所は使わない。基準画像は macOS（Apple Silicon）の
      // CI だけで作るので、OS ごとに分ける必要が無い
      snapshotPathTemplate: '{testDir}/__screenshots__/{arg}{ext}',
      expect: {
        // 既定値と同じ値も、画像比較の条件として明示する（テスト計画書§5.1）
        toHaveScreenshot: {
          animations: 'disabled',
          caret: 'hide',
          threshold: 0.2,
          maxDiffPixelRatio: 0.002,
        },
      },
    },
    {
      name: 'engine',
      testDir: './tests/engine',
      use: { ...devices['Desktop Chrome'], baseURL: webUrl },
    },
    {
      name: 'e2e',
      testDir: './tests/e2e',
      // 実Electronの起動は、macOS の CI で、初回は数秒かかる。1つの試験で、アプリを3つ起動するものもある
      timeout: 90_000,
    },
  ],
});
