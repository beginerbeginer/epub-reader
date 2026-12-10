import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import { resolve } from 'node:path';

export default defineConfig(({ mode }) => {
  // 出力先は、ビルドの種類（モード）で決める。試験用ビルド（--mode e2e。pnpm build:e2e）は out-e2e/ に出し、
  // 本番の out/（パッケージに入るもの）を上書きしない。
  //
  // あえてやらなかったこと：build:e2e のコマンドラインに `--outDir out-e2e`（相対パス）を渡す作り。
  // electron-vite 6.0.0 は、相対パスの outDir を、renderer だけ、その root（src/renderer）から解決する。
  // main・preload は out-e2e/ に出るのに、renderer は src/renderer/out-e2e/ に出て、画面の出ないアプリになる。
  // 絶対パスで渡せば直るが、package.json にシェルの書き方（$PWD）が入る。出力先は、設定に置いた。
  // （scripts/build-modes.test.ts が、出力先を確かめる。--outDir に絶対パスを渡す使い方は、変わらず使える）
  const outputOf = (processName: 'main' | 'preload' | 'renderer'): string =>
    resolve(mode === 'e2e' ? 'out-e2e' : 'out', processName);

  return {
    main: {
      // 試験用の仕掛け（詳細設計§7.1）は、試験用ビルドにだけ入れる。
      // 実行時の環境変数だけで切り替える作りにすると、仕掛けが本番のバンドルに残り、本番のアプリが、
      // 環境変数ひとつで、データの置き場所を変えられてしまう。ビルド時の定数にして、本番では、
      // 仕掛けのコードごと消す（消えたことは scripts/build-modes.test.ts が確かめる）。
      // 試験用の仕掛けが要るのは main だけなので、preload・renderer には、この定数を渡さない。
      define: { __READER_TEST_HOOKS__: JSON.stringify(mode === 'e2e') },
      build: {
        outDir: outputOf('main'),
        rolldownOptions: { input: { index: resolve('src/main/index.ts') } },
      },
    },
    preload: {
      build: {
        outDir: outputOf('preload'),
        rolldownOptions: {
          input: { index: resolve('src/preload/index.ts') },
          // sandbox: true の preload は CommonJS でなければ読み込めない。
          output: { format: 'cjs', entryFileNames: '[name].cjs' },
        },
      },
    },
    renderer: {
      root: resolve('src/renderer'),
      build: {
        outDir: outputOf('renderer'),
        rolldownOptions: {
          input: {
            index: resolve('src/renderer/index.html'),
            ...(mode === 'e2e'
              ? { 'e2e-host': resolve('src/renderer/adapters/foliate/e2e-host.html') }
              : {}),
          },
        },
      },
      plugins: [react()],
    },
  };
});
