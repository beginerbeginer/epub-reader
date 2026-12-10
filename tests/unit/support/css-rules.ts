// CSS の規則（`セレクタ { 宣言 }`）を読む、試験用の小さな読み取り。tokens.css の値を、試験で確かめるために使う。
//
// 対応する範囲：コメント、セレクタのリスト（カンマ区切り）、`プロパティ: 値;` の宣言。
// 対応しない範囲：入れ子の規則と、`@media` などの @ 規則。tokens.css に足すときは、`parseCssRules` が、
// 対応しない形を、黙って読み飛ばさず、例外にする（読み飛ばすと、試験が通ったまま、値の確かめが抜ける）。
//
// あえてやらなかったこと：`postcss` などの CSS の構文解析の依存を入れること。確かめたいのは、変数の名前と値だけで、
// 依存の更新を追う費用に見合わない。

export interface CssRule {
  /** 空白と引用符を除いたセレクタ（例：`:root[data-theme=dark]`）。 */
  readonly selectors: readonly string[];
  /** 宣言（プロパティ名 → 値。値は、前後の空白を除いたもの）。 */
  readonly declarations: ReadonlyMap<string, string>;
}

const COMMENT_PATTERN = /\/\*[\s\S]*?\*\//g;
const RULE_PATTERN = /([^{}]+)\{([^{}]*)\}/g;

export function parseCssRules(css: string): CssRule[] {
  const source = css.replace(COMMENT_PATTERN, '');
  if (source.includes('@')) {
    throw new Error('@ 規則には、対応していません（css-rules.ts の対応する範囲を広げてください）');
  }
  const rules: CssRule[] = [];
  for (const match of source.matchAll(RULE_PATTERN)) {
    const [, selectorText = '', body = ''] = match;
    const declarations = new Map<string, string>();
    for (const declaration of body.split(';')) {
      const colon = declaration.indexOf(':');
      if (colon < 0) {
        continue;
      }
      declarations.set(declaration.slice(0, colon).trim(), declaration.slice(colon + 1).trim());
    }
    rules.push({
      selectors: selectorText.split(',').map((selector) => selector.replace(/["'\s]/g, '')),
      declarations,
    });
  }
  const braces = source.match(/[{}]/g)?.length ?? 0;
  if (braces !== rules.length * 2) {
    throw new Error(
      '入れ子の規則には、対応していません（css-rules.ts の対応する範囲を広げてください）',
    );
  }
  return rules;
}
