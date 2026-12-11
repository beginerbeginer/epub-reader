import type { ReaderApi } from '../shared/ipc/reader-api.ts';

// renderer の全域の宣言：preload が公開する窓口（`window.readerApi`。詳細設計§6.3）。
// Vite 開発サーバー上の画面（UI 試験、`pnpm dev:web`）には、preload がないので、ない。だから `undefined` を含める
// （`main.tsx` が、あれば Electron 用、なければメモリ用のポートを組み立てる。§11.1）。
declare global {
  interface Window {
    readonly readerApi?: ReaderApi;
  }
}
