import type { RenderSettings } from '../../application/ports/reader-engine.ts';

// 本文（書籍の文書）へ当てる CSS の組み立て（詳細設計§5.4「applySettings」）。DOM も foliate-js も使わない、純粋な関数。

/** 本文の色と文字を決める、`tokens.css` の変数の値（実行時に読んだもの）。 */
export interface ThemeTokens {
  /** `--color-bg`。 */
  readonly background: string;
  /** `--color-text`。 */
  readonly text: string;
  /** `--color-accent`。 */
  readonly accent: string;
  /** `--font-body-mincho`。 */
  readonly fontMincho: string;
  /** `--font-body-gothic`。 */
  readonly fontGothic: string;
}

/** 本文の見た目に使う設定。表示方式（`flow`）は、CSS ではなく、renderer の属性で決める（M3-06c-2）。 */
export type BookStyleSettings = Pick<
  RenderSettings,
  'theme' | 'fontFamily' | 'fontScale' | 'lineHeight' | 'margin'
>;

/** 仮の実装（M3-06c-1 の試験を先に書くため）。 */
export function buildBookStyles(settings: BookStyleSettings, tokens: ThemeTokens | null): string {
  return `/* 仮：${settings.theme} ${tokens === null ? '変数なし' : '変数あり'} */`;
}
