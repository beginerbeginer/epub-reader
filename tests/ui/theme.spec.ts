import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import type { Theme } from '../../src/shared/types/settings.ts';
import { toCssRgb } from '../unit/support/contrast.ts';
import {
  COLOR_SCHEME,
  type ColorName,
  colorVariable,
  HIGHLIGHT_NAMES,
  type HighlightName,
  highlightVariable,
  THEME_COLORS,
  THEME_HIGHLIGHTS,
  THEMES,
} from '../unit/support/theme-values.ts';

// テーマ（M3-02。UI設計書§4・§9.3、詳細設計§11.4）。実際の画面で、色の変数が効いていることを確かめる。
// 値の読み取りと、必要なコントラスト比は、単体試験（tests/unit/theme-tokens.test.ts）が、CSS を読んで確かめる。
// ここは、CSS が読み込まれ、`<html data-theme>` で切り替わり、計算済みスタイルと axe の結果に表れることを確かめる。
//
// あえてやらなかったこと：
// - 設定の画面から、テーマを切り替えること。画面は M3-07 以降で作る。`data-theme` を、直接書き換えて切り替える
//   （アプリが切り替えるのと、同じ属性）。
// - 画像比較。M3-02 には、画面の部品がまだ無い。色の見た目の画像比較は、画面を作るタスク（M3-07 以降）が足す。

interface ComputedStyles {
  readonly background: string;
  readonly color: string;
  readonly colorScheme: string;
  readonly fontFamily: string;
  readonly fontSize: string;
}

/** 空白を除き、引用符を単引用符にそろえる（ブラウザが返す書き方の違いを吸収する）。 */
function compact(value: string): string {
  return value.replace(/\s+/g, '').replace(/"/g, "'");
}

async function readComputedStyles(page: Page): Promise<ComputedStyles> {
  const styles = await page.evaluate(() => {
    const body = getComputedStyle(document.body);
    return {
      background: body.backgroundColor,
      color: body.color,
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
      fontFamily: body.fontFamily,
      fontSize: body.fontSize,
    };
  });
  return { ...styles, fontFamily: compact(styles.fontFamily) };
}

async function setTheme(page: Page, theme: string): Promise<void> {
  await page.evaluate((value) => {
    document.documentElement.dataset.theme = value;
  }, theme);
}

// 文字は、テーマに依らない（UI設計書§5）。UI の文字は 13px、システムフォント（日本語はヒラギノ角ゴシック）。
function expectedStyles(theme: Theme): ComputedStyles {
  return {
    background: toCssRgb(THEME_COLORS[theme].bg),
    color: toCssRgb(THEME_COLORS[theme].text),
    colorScheme: COLOR_SCHEME[theme],
    fontFamily: compact('-apple-system, "Hiragino Sans", sans-serif'),
    fontSize: '13px',
  };
}

test('3つのテーマで、本文の背景色・文字色・color-scheme・文字の計算済みの値が、設計書の値になる @AC-33', async ({
  page,
}) => {
  await page.goto('/');

  for (const theme of THEMES) {
    await setTheme(page, theme);

    expect(await readComputedStyles(page), theme).toStrictEqual(expectedStyles(theme));
  }
});

test('data-theme がないとき、ライトの値になる @AC-33', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    delete document.documentElement.dataset.theme;
  });

  await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.+/);
  expect(await readComputedStyles(page)).toStrictEqual(expectedStyles('light'));
});

// 文字の色と、その背景の組み合わせ。アプリが、文字を置く組み合わせを、すべて並べる（UI設計書§4.1・§4.2）。
// ページには、変数の名前だけを渡す。設計書の値（期待値）は、試験の側に持つ。
interface Swatch {
  readonly text: string;
  readonly background: string;
  readonly expectedText: (theme: Theme) => string;
  readonly expectedBackground: (theme: Theme) => string;
}

function colorSwatch(text: ColorName, background: ColorName): Swatch {
  return {
    text: colorVariable(text),
    background: colorVariable(background),
    expectedText: (theme) => THEME_COLORS[theme][text],
    expectedBackground: (theme) => THEME_COLORS[theme][background],
  };
}

function highlightSwatch(name: HighlightName): Swatch {
  return {
    text: colorVariable('text'),
    background: highlightVariable(name),
    expectedText: (theme) => THEME_COLORS[theme].text,
    expectedBackground: (theme) => THEME_HIGHLIGHTS[theme][name],
  };
}

const TEXT_NAMES = ['text', 'text-sub', 'accent', 'danger'] as const;
const BACKGROUND_NAMES = ['bg', 'surface'] as const;

const SWATCHES: readonly Swatch[] = [
  ...TEXT_NAMES.flatMap((text) =>
    BACKGROUND_NAMES.map((background) => colorSwatch(text, background)),
  ),
  ...HIGHLIGHT_NAMES.map((name) => highlightSwatch(name)),
];

/** 見本の行を、ページの末尾に並べる。色は、CSSOM で変数を指す（CSP に止められる style 属性は使わない）。 */
async function addSwatches(page: Page, swatches: readonly Swatch[]): Promise<void> {
  const names = swatches.map(({ text, background }) => ({ text, background }));
  await page.evaluate((items) => {
    const host = document.createElement('div');
    host.dataset.testid = 'swatches';
    for (const item of items) {
      const row = document.createElement('div');
      row.textContent = `${item.text} / ${item.background}`;
      row.style.color = `var(${item.text})`;
      row.style.backgroundColor = `var(${item.background})`;
      host.append(row);
    }
    document.body.append(host);
  }, names);
}

/** 見本の行の、計算済みの文字色と背景色を、並べた順に読む。 */
async function readSwatchColors(page: Page): Promise<{ color: string; background: string }[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="swatches"] > div')].map((row) => {
      const style = getComputedStyle(row);
      return { color: style.color, background: style.backgroundColor };
    }),
  );
}

test('3つのテーマで、文字と背景のすべての組み合わせに、axe のコントラスト違反が0件 @AC-33', async ({
  page,
}) => {
  await page.goto('/');
  await addSwatches(page, SWATCHES);

  for (const theme of THEMES) {
    await setTheme(page, theme);

    // 測っている色が、設計書の値であること（変数が効いていなければ、既定の黒と透明になり、axe は通ってしまう）
    expect(await readSwatchColors(page), theme).toStrictEqual(
      SWATCHES.map((swatch) => ({
        color: toCssRgb(swatch.expectedText(theme)),
        background: toCssRgb(swatch.expectedBackground(theme)),
      })),
    );
    const results = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();

    expect(results.violations, theme).toStrictEqual([]);
    // 判定できなかったもの（incomplete）も0件にする。0件でなければ、測れていない組み合わせがある。
    expect(results.incomplete, theme).toStrictEqual([]);
    // 見張りが空振りしていないこと：並べた見本のすべてを、検査している
    const checked = results.passes.find((rule) => rule.id === 'color-contrast')?.nodes.length ?? 0;
    expect(checked, theme).toBeGreaterThanOrEqual(SWATCHES.length);
  }
});

test('axe は、コントラストの足りない組み合わせを、違反として見つける（見張りが空振りしない） @AC-33', async ({
  page,
}) => {
  await page.goto('/');
  // 背景（白）の文字を、面（ほぼ白）の上に置く。比は、約 1.1 対 1。
  await addSwatches(page, [colorSwatch('bg', 'surface')]);
  await setTheme(page, 'light');

  const results = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();

  expect(results.violations.map((violation) => violation.id)).toStrictEqual(['color-contrast']);
});

test('設定が「システム」のとき、OS の外観に追従する（起動時と、起動後の何度かの変化） @AC-33', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  const html = page.locator('html');
  const body = page.locator('body');

  await expect(html).toHaveAttribute('data-theme', 'dark');
  await expect(body).toHaveCSS('background-color', toCssRgb(THEME_COLORS.dark.bg));

  await page.emulateMedia({ colorScheme: 'light' });
  await expect(html).toHaveAttribute('data-theme', 'light');
  await expect(body).toHaveCSS('background-color', toCssRgb(THEME_COLORS.light.bg));

  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await expect(body).toHaveCSS('background-color', toCssRgb(THEME_COLORS.dark.bg));
});
