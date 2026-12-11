import { defineConfig } from 'vitest/config';

// 単体（UT・PT）と main単体（MT）のプロジェクト定義（テスト計画書§2）。
// どちらも Node 環境で動かし、jsdom や happy-dom は入れない。domain は DOM を使えない（詳細設計§3.1 D-01）
// ので、DOM を置くと、DOM に依存したコードが試験の中だけ通ってしまう。画面を使う試験は Playwright に任せる。
//
// 採らなかった方式：
//  - vitest.workspace.ts：ワークスペースのファイルは、設定ファイルの projects に置き換わった
//  - プロジェクトごとに設定ファイルを分ける：2つしかなく、共通の設定も無いので、1か所にまとめた
//  - globals: true：describe・it・expect を暗黙の全域変数にすると、型情報つきの lint が効きにくくなる。明示的に import する
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          // プロパティ試験（*.prop.test.ts）も、ここに含まれる
          include: ['tests/unit/**/*.test.ts'],
          environment: 'node',
          // CSS を `?raw`（中身の文字列）で読む試験（tokens.css の値の確かめ。M3-02）のために、`?raw` の CSS だけ、
          // 中身を返す。既定では、CSS は、空の文字列に置き換わる。
          // あえてやらなかったこと：すべての CSS を処理に回すこと（`/.+/`）。CSS の変換が、ほかの試験でも走り、
          // 試験が遅くなる。読みたいのは、書いてある文字だけ。
          css: { include: [/\.css\?raw$/] },
        },
      },
      {
        test: {
          name: 'main',
          include: ['tests/main/**/*.test.ts'],
          environment: 'node',
        },
      },
    ],
  },
});
