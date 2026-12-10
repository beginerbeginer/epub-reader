import { describe, expect, it } from 'vitest';
import baseCss from '../../src/renderer/styles/base.css?raw';
import indexCss from '../../src/renderer/styles/index.css?raw';
import tokensCss from '../../src/renderer/styles/tokens.css?raw';
import type { Theme } from '../../src/shared/types/settings.ts';
import { contrastRatio, parseHex, relativeLuminance, toCssRgb } from './support/contrast.ts';
import { type CssRule, parseCssRules } from './support/css-rules.ts';
import {
  COLOR_NAMES,
  COLOR_SCHEME,
  colorVariable,
  HIGHLIGHT_NAMES,
  highlightVariable,
  THEME_COLORS,
  THEME_HIGHLIGHTS,
  THEMES,
} from './support/theme-values.ts';

// tokens.css（色と文字の変数）が、UI設計書§4・§5 の値と、必要なコントラスト比を満たすこと（詳細設計§11.4）。
// 色の値の「正」は設計書（tests/unit/support/theme-values.ts に写した表）。ここで確かめるのは、CSS に書いた値。
// 実際の画面に効いているか（読み込み・切り替え・計算済みスタイル・axe）は、UI試験（tests/ui/theme.spec.ts）が確かめる。

// WCAG 2.2 の達成基準 1.4.3（通常の文字は 4.5 対 1）と 1.4.11（文字以外の UI 部品は 3 対 1）。
const TEXT_CONTRAST_MIN = 4.5;
const UI_COMPONENT_CONTRAST_MIN = 3;

const rules = parseCssRules(tokensCss);

// `:root` に限らず、`data-theme` を持つ要素なら、どこでも効く書き方（M3-06c-1）。本文の iframe は、別の文書で、変数を継げない
// ので、エンジンが、入れ物の中に、テーマを指定した要素を作って、変数を読む。`<html data-theme>` と、別々に決められる。
function themeSelector(theme: Theme): string {
  return `[data-theme=${theme}]`;
}

/** そのテーマの色の規則。ライトは、属性がないとき（`:root`）と、同じ規則に書く。 */
function ruleOf(theme: Theme): CssRule {
  const found = rules.filter((rule) => rule.selectors.includes(themeSelector(theme)));
  expect(found, `${themeSelector(theme)} の規則が、ちょうど1つある`).toHaveLength(1);
  const [rule] = found;
  if (rule === undefined) {
    throw new Error('到達しない（上の期待で止まる）');
  }
  return rule;
}

/** 変数の値を、大文字の `#RRGGBB` にそろえて読む。定義がなければ、それと分かる文字を返す。 */
function colorOf(rule: CssRule, variable: string): string {
  return rule.declarations.get(variable)?.toUpperCase() ?? `(${variable} が未定義)`;
}

function colorsOf(theme: Theme): Record<string, string> {
  const rule = ruleOf(theme);
  return Object.fromEntries(COLOR_NAMES.map((name) => [name, colorOf(rule, colorVariable(name))]));
}

function highlightsOf(theme: Theme): Record<string, string> {
  const rule = ruleOf(theme);
  return Object.fromEntries(
    HIGHLIGHT_NAMES.map((name) => [name, colorOf(rule, highlightVariable(name))]),
  );
}

describe('tokens.css：色の変数の値（UI設計書§4.1）', () => {
  it.each(THEMES)('%s：7つの色の変数が、設計書の表の値と一致する', (theme) => {
    expect(colorsOf(theme)).toStrictEqual(THEME_COLORS[theme]);
  });

  it('属性がないとき（:root）は、ライトと同じ規則になる', () => {
    expect(ruleOf('light').selectors).toContain(':root');
  });

  it.each(['dark', 'sepia'] as const)(
    '%s：規則の選択子は `[data-theme]` だけ（`:root` に限らない。`data-theme` を持つ要素の中でも、変数が効く）',
    (theme) => {
      expect(ruleOf(theme).selectors).toStrictEqual([themeSelector(theme)]);
    },
  );

  it.each(THEMES)(
    '%s：color-scheme が、設計書のとおり（ライト・セピアは light、ダークは dark）',
    (theme) => {
      expect(ruleOf(theme).declarations.get('color-scheme')).toBe(COLOR_SCHEME[theme]);
    },
  );

  it('色の変数の規則は、3つのテーマの分だけ（値の置き場所が、ほかにない）', () => {
    const colorRules = rules.filter((rule) => rule.declarations.has(colorVariable('bg')));

    expect(colorRules).toHaveLength(THEMES.length);
  });
});

describe('tokens.css：ハイライトの色の変数（UI設計書§4.2）', () => {
  it.each(THEMES)('%s：5つのハイライトの変数が、設計書の表の値と一致する', (theme) => {
    expect(highlightsOf(theme)).toStrictEqual(THEME_HIGHLIGHTS[theme]);
  });
});

/** 空白を除き、引用符を単引用符にそろえる（Prettier の設定が変わっても、試験が割れないように）。 */
function compact(value: string): string {
  return value.replace(/\s+/g, '').replace(/"/g, "'");
}

describe('tokens.css：文字の変数（UI設計書§5）', () => {
  const fontRule = rules.find((rule) => rule.declarations.has('--font-ui'));

  it('UI の文字・大きさ・補足の大きさ・明朝・ゴシックの変数を、テーマに依らず持つ', () => {
    expect(fontRule?.selectors).toStrictEqual([':root']);
    const compacted = [...(fontRule?.declarations ?? [])].map(
      ([name, value]) => [name, compact(value)] as const,
    );
    expect(Object.fromEntries(compacted)).toStrictEqual({
      '--font-ui': "-apple-system,'HiraginoSans',sans-serif",
      '--font-size-ui': '13px',
      '--font-size-sub': '12px',
      '--font-body-mincho': "'HiraginoMinchoProN',serif",
      '--font-body-gothic': "'HiraginoSans',sans-serif",
    });
  });
});

describe('tokens.css：コントラスト比（WCAG 2.2。CSS に書いた値で測る）', () => {
  const TEXT_VARIABLES = ['text', 'text-sub', 'accent', 'danger'] as const;
  const BACKGROUND_VARIABLES = ['bg', 'surface'] as const;

  it.each(THEMES)('%s：文字の色が、背景・面の上で、4.5 対 1 以上', (theme) => {
    const rule = ruleOf(theme);
    const tooLow = TEXT_VARIABLES.flatMap((text) =>
      BACKGROUND_VARIABLES.map((background) => ({
        pair: `${text} / ${background}`,
        ratio: contrastRatio(
          colorOf(rule, colorVariable(text)),
          colorOf(rule, colorVariable(background)),
        ),
      })),
    ).filter(({ ratio }) => ratio < TEXT_CONTRAST_MIN);

    expect(tooLow).toStrictEqual([]);
  });

  it.each(THEMES)('%s：枠の色が、背景・面の上で、3 対 1 以上（文字以外の UI 部品）', (theme) => {
    const rule = ruleOf(theme);
    const tooLow = BACKGROUND_VARIABLES.map((background) => ({
      pair: `border / ${background}`,
      ratio: contrastRatio(
        colorOf(rule, colorVariable('border')),
        colorOf(rule, colorVariable(background)),
      ),
    })).filter(({ ratio }) => ratio < UI_COMPONENT_CONTRAST_MIN);

    expect(tooLow).toStrictEqual([]);
  });

  it.each(THEMES)('%s：本文の文字が、5色のハイライトの塗りの上で、4.5 対 1 以上', (theme) => {
    const rule = ruleOf(theme);
    const tooLow = HIGHLIGHT_NAMES.map((name) => ({
      pair: `text / highlight-${name}`,
      ratio: contrastRatio(
        colorOf(rule, colorVariable('text')),
        colorOf(rule, highlightVariable(name)),
      ),
    })).filter(({ ratio }) => ratio < TEXT_CONTRAST_MIN);

    expect(tooLow).toStrictEqual([]);
  });
});

describe('contrastRatio（この試験の道具。WCAG の文書の例と合うこと）', () => {
  it('黒と白は 21 対 1、同じ色どうしは 1 対 1', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
    expect(contrastRatio('#1F2328', '#1F2328')).toBeCloseTo(1, 5);
  });

  it('2色の順番を問わない', () => {
    expect(contrastRatio('#1F2328', '#FFFFFF')).toBe(contrastRatio('#FFFFFF', '#1F2328'));
  });

  it('白の上で、4.5 対 1 をちょうど満たす灰色（#767676）は満たし、1段明るい灰色（#777777）は満たさない', () => {
    expect(contrastRatio('#767676', '#FFFFFF')).toBeGreaterThanOrEqual(TEXT_CONTRAST_MIN);
    expect(contrastRatio('#777777', '#FFFFFF')).toBeLessThan(TEXT_CONTRAST_MIN);
  });

  it('設計書の表の値（ライトの文字と背景は、15.8 対 1）と、小数第1位まで合う', () => {
    expect(contrastRatio('#1F2328', '#FFFFFF')).toBeCloseTo(15.8, 1);
  });

  it('相対輝度：黒は 0、白は 1', () => {
    expect(relativeLuminance('#000000')).toBe(0);
    expect(relativeLuminance('#FFFFFF')).toBeCloseTo(1, 10);
  });

  it('#RRGGBB を、大文字・小文字のどちらでも読み、ブラウザの計算済みスタイルの形に直せる', () => {
    expect(parseHex('#1f2328')).toStrictEqual([31, 35, 40]);
    expect(parseHex('#1F2328')).toStrictEqual([31, 35, 40]);
    expect(toCssRgb('#1F2328')).toBe('rgb(31, 35, 40)');
  });

  it('#RRGGBB の形でない値は、例外にする（読み違えて、通ってしまわない）', () => {
    expect(() => parseHex('#FFF')).toThrow();
    expect(() => parseHex('white')).toThrow();
  });
});

// 色の値を持つのは、tokens.css だけ（CLAUDE.md の必ず守ること10）。ほかの CSS は、`var(--color-*)` で使う。
// あえてやらなかったこと：src/renderer の、すべての CSS・TSX を、まとめて走査すること。いまの試験は、M3-02 で作った
// 2つのファイルだけを見る。全体を見る検査は、別のイシューで、lint の規則として入れる（試験のたびに、ファイルの
// 一覧を、手で足さずに済む）。
const COLOR_LITERAL =
  /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\(/i;

describe('base.css・index.css：色の値を、直接書かない', () => {
  it.each([
    ['base.css', baseCss],
    ['index.css', indexCss],
  ])('%s に、色の値（#RRGGBB・rgb()・hsl() など）がない', (_name, css) => {
    expect(COLOR_LITERAL.test(css)).toBe(false);
  });

  it('色の値を見つける正規表現が、#RRGGBB・rgb()・hsl() を見つける（見張りが空振りしない）', () => {
    expect(COLOR_LITERAL.test('a { color: #fff; }')).toBe(true);
    expect(COLOR_LITERAL.test('a { color: #1F2328; }')).toBe(true);
    expect(COLOR_LITERAL.test('a { color: rgb(0 0 0); }')).toBe(true);
    expect(COLOR_LITERAL.test('a { color: RGBA(0, 0, 0, .5); }')).toBe(true);
    expect(COLOR_LITERAL.test('a { color: hsl(0 0% 0%); }')).toBe(true);
    expect(COLOR_LITERAL.test('a { color: var(--color-text); }')).toBe(false);
  });
});

describe('index.css', () => {
  it('tokens.css と base.css を読み込む', () => {
    expect(indexCss).toMatch(/@import\s+(url\()?['"]\.\/tokens\.css['"]/);
    expect(indexCss).toMatch(/@import\s+(url\()?['"]\.\/base\.css['"]/);
  });
});
