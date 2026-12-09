import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// pnpm dev:web：renderer だけを、Electron なしのブラウザ向けに Vite 開発サーバーで起動する。
// UI試験・画像比較・エンジン契約（playwright.config.ts）は、この開発サーバーにつなぐ。
//
// electron-vite の dev --rendererOnly は、使わない。main・preload のビルドを省くだけで、
// 前回のビルドの Electron を起動してしまい、ブラウザだけでは動かせない。
// electron.vite.config.ts の renderer と共通なのは、root とプラグインだけなので、
// 設定をまとめる仕組みは作らず、ここに書く。
export default defineConfig({
  root: resolve('src/renderer'),
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    // 使用中のときは、別のポートへ逃げず失敗させる。別のサーバーにつないで試験が通ってしまうのを防ぐ
    strictPort: true,
  },
});
