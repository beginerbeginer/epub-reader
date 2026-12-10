import { describe, expect, it } from 'vitest';
import {
  buildBookStyles,
  type BookStyleSettings,
  type ThemeTokens,
} from '../../src/renderer/adapters/foliate/book-styles.ts';
import {
  BODY_BASE_FONT_SIZE_PX,
  DEFAULT_SETTINGS,
  FONT_SCALE_RANGE,
  LINE_HEIGHT_RANGE,
  MARGIN_RANGE,
  MARGIN_STEP_PX,
} from '../../src/shared/constants.ts';
import { parseCssRules } from './support/css-rules.ts';

// 本文へ当てる CSS の組み立て（M3-06c-1。詳細設計§5.4「applySettings」）。組み立てた文字列を、小さな CSS の読み取り
// （support/css-rules.ts）で規則に分け、宣言を確かめる。実際に本文へ効くか（書籍の CSS に勝つか）は、エンジン契約試験
// （tests/engine/foliate-engine-settings.spec.ts）が、実物の foliate-js で確かめる。
//
// あえてやらなかったこと：組み立てた文字列の全体を、1つの期待値と突き合わせること。宣言の並びや空白を直しただけで
// 落ちる。確かめたいのは、どの設定が、どの宣言になるかだけ。

/** 試験用の値。実際の色ではない（変数の値は、実行時に `tokens.css` から読む）。 */
const TOKENS: ThemeTokens = {
  background: '#101010',
  text: '#e0e0e0',
  accent: '#80b0ff',
  fontMincho: "'Test Mincho', serif",
  fontGothic: "'Test Gothic', sans-serif",
};

const BASE: BookStyleSettings = {
  theme: 'light',
  fontFamily: 'book',
  fontScale: DEFAULT_SETTINGS.fontScale,
  lineHeight: DEFAULT_SETTINGS.lineHeight,
  margin: DEFAULT_SETTINGS.margin,
};

const IMPORTANT = ' !important';

/** 選択子の並び（空白を除いたもの）と、プロパティで、宣言の値を探す。同じ宣言が2つ以上あれば、失敗にする。 */
function declared(css: string, selectors: string[], property: string): string | undefined {
  const found = parseCssRules(css).filter(
    (rule) => rule.selectors.join(',') === selectors.join(',') && rule.declarations.has(property),
  );
  expect(found.length, `${selectors.join(',')} の ${property} は、1つだけ`).toBeLessThanOrEqual(1);
  return found[0]?.declarations.get(property);
}

const ROOT_AND_BODY = ['html', 'body'];
const EVERYTHING = ['html', 'body', 'body*'];
const LINKS = ['a:any-link', 'a:any-link*'];

describe('buildBookStyles：テーマの色', () => {
  it('背景と文字の色は、組で、html と body に指定する（片方だけ書籍の CSS が残らない）', () => {
    const css = buildBookStyles(BASE, TOKENS);

    expect(declared(css, ROOT_AND_BODY, 'background-color')).toBe(
      `${TOKENS.background}${IMPORTANT}`,
    );
    expect(declared(css, ROOT_AND_BODY, 'color')).toBe(`${TOKENS.text}${IMPORTANT}`);
  });

  it('ライトは、書籍の色を残す：body の子孫の文字色は、指定しない', () => {
    const css = buildBookStyles({ ...BASE, theme: 'light' }, TOKENS);

    expect(declared(css, ['body*'], 'color')).toBeUndefined();
  });

  it.each(['dark', 'sepia'] as const)(
    '%s は、書籍の色を、文字の色に置き換える：body の子孫の文字色を指定する',
    (theme) => {
      const css = buildBookStyles({ ...BASE, theme }, TOKENS);

      expect(declared(css, ['body*'], 'color')).toBe(`${TOKENS.text}${IMPORTANT}`);
    },
  );

  it.each(['light', 'dark', 'sepia'] as const)('%s：リンクは、アクセントの色', (theme) => {
    const css = buildBookStyles({ ...BASE, theme }, TOKENS);

    expect(declared(css, LINKS, 'color')).toBe(`${TOKENS.accent}${IMPORTANT}`);
  });
});

describe('buildBookStyles：文字の大きさ・行間・余白', () => {
  it.each([
    [FONT_SCALE_RANGE.min, '13.5px'],
    [1, '18px'],
    [1.125, '20.25px'],
    [1.5, '27px'],
    [FONT_SCALE_RANGE.max, '36px'],
  ])(
    '文字の倍率 %s は、基準の大きさ（18px）の倍：html の font-size が %s',
    (fontScale, expected) => {
      const css = buildBookStyles({ ...BASE, fontScale }, TOKENS);

      expect(BODY_BASE_FONT_SIZE_PX).toBe(18);
      expect(declared(css, ['html'], 'font-size')).toBe(`${expected}${IMPORTANT}`);
    },
  );

  it.each([LINE_HEIGHT_RANGE.min, DEFAULT_SETTINGS.lineHeight, LINE_HEIGHT_RANGE.max])(
    '行間 %s は、単位なしの倍率で、すべての要素に指定する',
    (lineHeight) => {
      const css = buildBookStyles({ ...BASE, lineHeight }, TOKENS);

      expect(declared(css, EVERYTHING, 'line-height')).toBe(`${String(lineHeight)}${IMPORTANT}`);
    },
  );

  it.each([MARGIN_RANGE.min, DEFAULT_SETTINGS.margin, MARGIN_RANGE.max])(
    '余白の段階 %s は、段階 × 1段階の大きさ：body の padding-inline（組み方向に従う）',
    (margin) => {
      const css = buildBookStyles({ ...BASE, margin }, TOKENS);

      expect(MARGIN_STEP_PX).toBe(16);
      expect(declared(css, ['body'], 'padding-inline')).toBe(
        `${String(margin * MARGIN_STEP_PX)}px${IMPORTANT}`,
      );
    },
  );
});

describe('buildBookStyles：文字の種類', () => {
  it('明朝：変数の値（文字の並び）を、すべての要素に指定する', () => {
    const css = buildBookStyles({ ...BASE, fontFamily: 'mincho' }, TOKENS);

    expect(declared(css, EVERYTHING, 'font-family')).toBe(`${TOKENS.fontMincho}${IMPORTANT}`);
  });

  it('ゴシック：変数の値（文字の並び）を、すべての要素に指定する', () => {
    const css = buildBookStyles({ ...BASE, fontFamily: 'gothic' }, TOKENS);

    expect(declared(css, EVERYTHING, 'font-family')).toBe(`${TOKENS.fontGothic}${IMPORTANT}`);
  });

  it('本の指定：何も足さない（書籍の指定のまま）', () => {
    const css = buildBookStyles({ ...BASE, fontFamily: 'book' }, TOKENS);

    expect(css).not.toContain('font-family');
  });
});

describe('buildBookStyles：すべての宣言と、変数が読めないとき', () => {
  it.each(['light', 'dark', 'sepia'] as const)(
    '%s：すべての宣言が、`!important`（書籍の `!important` にも負けない）',
    (theme) => {
      const css = buildBookStyles({ ...BASE, theme, fontFamily: 'mincho' }, TOKENS);

      const values = parseCssRules(css).flatMap((rule) => [...rule.declarations.values()]);
      expect(values.length).toBeGreaterThan(0);
      for (const value of values) expect(value.endsWith(IMPORTANT), value).toBe(true);
    },
  );

  it('変数が読めない（null）：色と文字の種類は足さず、大きさ・行間・余白は当てる', () => {
    const css = buildBookStyles({ ...BASE, theme: 'dark', fontFamily: 'mincho' }, null);

    expect(css).not.toContain('color');
    expect(css).not.toContain('font-family');
    expect(declared(css, ['html'], 'font-size')).toBe(
      `${String(BODY_BASE_FONT_SIZE_PX)}px${IMPORTANT}`,
    );
    expect(declared(css, EVERYTHING, 'line-height')).toBe(
      `${String(DEFAULT_SETTINGS.lineHeight)}${IMPORTANT}`,
    );
    expect(declared(css, ['body'], 'padding-inline')).toBe(
      `${String(DEFAULT_SETTINGS.margin * MARGIN_STEP_PX)}px${IMPORTANT}`,
    );
  });
});
