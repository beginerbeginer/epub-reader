import { BODY_BASE_FONT_SIZE_PX, MARGIN_STEP_PX } from '../../../shared/constants.ts';
import type { RenderSettings } from '../../application/ports/reader-engine.ts';

// 本文（書籍の文書）へ当てる CSS の組み立て（詳細設計§5.4「applySettings」）。DOM も foliate-js も使わない、純粋な関数。
//
// あえてやらなかったこと：
// - 色や文字の既定値を、ここに持つこと（CLAUDE.md の必ず守ること10）。値は、tokens.css から、実行時に読んだものを受け取る。
//   読めなかったとき（`tokens` が `null`）は、色と文字の指定を足さず、書籍の見た目のまま読める形にする。
// - 選択子の強さを上げて、クラスや id を使う書籍の `!important` の規則にも勝たせること。`:not(#x)` を重ねる細工になり、
//   読みにくい。ここの規則は、書籍の CSS のあとに足されるので、選択子の強さが同じか弱い規則には、あとにあるこちらが勝つ。
// - 本文の外側（頁のまわりの余白）の背景を、別に指定すること。foliate-js が、本文の背景から決めるので、本文の背景を指定
//   すれば、そろう。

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

/** 宣言を1つ。`!important` を付ける（書籍の指定に、順序と強さが許す限り勝つ）。 */
function declaration(property: string, value: string): string {
  return `${property}: ${value} !important;`;
}

function rule(selectors: string, declarations: readonly string[]): string {
  return `${selectors} { ${declarations.join(' ')} }`;
}

function pixels(value: number): string {
  return `${String(value)}px`;
}

/** 文字の種類の設定から、当てる文字の並び。`book` は、書籍の指定のままなので、何も当てない。 */
function fontFamilyOf(
  fontFamily: RenderSettings['fontFamily'],
  tokens: ThemeTokens,
): string | null {
  switch (fontFamily) {
    case 'mincho':
      return tokens.fontMincho;
    case 'gothic':
      return tokens.fontGothic;
    case 'book':
      return null;
  }
}

/**
 * 設定から、本文へ当てる CSS を組み立てる。
 * 色（背景と文字は、組で `html, body` に）・文字の大きさ・行間・余白・文字の種類。どの設定が、どの規則になるかは、
 * 詳細設計§5.4「applySettings」の表のとおり。
 */
export function buildBookStyles(settings: BookStyleSettings, tokens: ThemeTokens | null): string {
  const rules: string[] = [];
  if (tokens !== null) {
    rules.push(
      rule('html, body', [
        declaration('background-color', tokens.background),
        declaration('color', tokens.text),
      ]),
    );
    // ダーク・セピアは、書籍の文字の色まで置き換える。ライトは、書籍の色を残す（UI設計書§4.3）
    if (settings.theme !== 'light') rules.push(rule('body *', [declaration('color', tokens.text)]));
    rules.push(rule('a:any-link, a:any-link *', [declaration('color', tokens.accent)]));
  }
  rules.push(
    rule('html', [declaration('font-size', pixels(BODY_BASE_FONT_SIZE_PX * settings.fontScale))]),
    rule('html, body, body *', [declaration('line-height', String(settings.lineHeight))]),
    // `padding-inline` は、文書の組み方向に従う（横書きは左右、縦書きは上下）
    rule('body', [declaration('padding-inline', pixels(settings.margin * MARGIN_STEP_PX))]),
  );
  const family = tokens === null ? null : fontFamilyOf(settings.fontFamily, tokens);
  if (family !== null) rules.push(rule('html, body, body *', [declaration('font-family', family)]));
  return rules.join('\n');
}
