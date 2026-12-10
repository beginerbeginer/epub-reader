/**
 * 試験用ビルド（`electron-vite build --mode e2e`。pnpm build:e2e）のときだけ true になる、ビルド時の定数。
 * electron.vite.config.ts が、main の define で置き換える。本番ビルドでは false になり、
 * `if (__READER_TEST_HOOKS__) { … }` の中身と、その中でだけ呼ぶ試験用の仕掛けが、バンドルから消える
 * （詳細設計§7.1、検査は scripts/build-modes.test.ts）。
 */
declare const __READER_TEST_HOOKS__: boolean;
