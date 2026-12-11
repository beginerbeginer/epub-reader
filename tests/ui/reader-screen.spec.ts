import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page, test } from '@playwright/test';
import type { Cfi } from '../../src/shared/types/ids.ts';
import type { Theme } from '../../src/shared/types/settings.ts';
import { bodyComputed } from '../engine/support/engine-harness.ts';
import { toCssRgb } from '../unit/support/contrast.ts';
import { THEME_COLORS, THEMES } from '../unit/support/theme-values.ts';
import {
  APP_UNDER_TEST,
  bootReaderApp,
  type ExpectedBook,
  type ExpectedTocItem,
  goToTocItem,
  loadExpectedBook,
  openBook,
  progressPercent,
  readerLocators,
} from './support/reader-app.ts';

// 読書の画面（S-02。M3-07b-2。詳細設計§11.5、UI設計書§3.2）。アプリの殻（`mountApp`）を、実物のアダプタ
// （FoliateEngine）と合成EPUB（F-03）で動かし、章名と進捗、配置、色、蔵書へ戻る操作、設定の反映を確かめる。
// 足場は tests/ui/support/reader-app.ts（テスト計画書§5.7）。画像比較は、M3-07c（#147）。
//
// あえてやらなかったこと：
// - 蔵書の画面から本を選んで開くこと。蔵書の画面（S-01）は M3-03 で作る。いまは、蔵書の画面が呼ぶのと同じ
//   操作（`openBook`）を、ページの中から呼ぶ。
// - 目次のパネルから移動すること。パネルは M3-11。エンジンの移動の操作（goToHref）を、直接呼ぶ。

/** UI試験の画面の大きさ（playwright.config.ts の ui プロジェクト）。 */
const SCREEN = { width: 1280, height: 800 };
/** 上部バーと、下部の進捗の高さ（詳細設計§11.5）。 */
const TOP_BAR_HEIGHT = 40;
const PROGRESS_BAR_HEIGHT = 28;
/** UI の文字の大きさ（UI設計書§5）。 */
const UI_FONT_SIZE = '13px';
const SUB_FONT_SIZE = '12px';
/** 本文の基準の文字の大きさ（UI設計書§5。基準 18px × 倍率）。 */
const BASE_FONT_PX = 18;
/** 設定の文字の大きさの倍率（0.75〜2.0）の、試験に使う値。 */
const SCALED = 1.5;
/** フォーカス枠の太さ（UI設計書§6.4）。 */
const FOCUS_RING_WIDTH = '2px';
/** 進捗の丸めの試験に使う値。四捨五入と、切り捨て・切り上げを、見分けられる小数。 */
const PROGRESS_CASES: readonly { progress: number; expected: string }[] = [
  { progress: 0, expected: '0%' },
  { progress: 0.004, expected: '0%' },
  { progress: 0.424, expected: '42%' },
  { progress: 0.426, expected: '43%' },
  { progress: 0.994, expected: '99%' },
  { progress: 0.996, expected: '100%' },
  { progress: 1, expected: '100%' },
];

function tocItem(expected: ExpectedBook, index: number): ExpectedTocItem {
  const item = expected.toc[index];
  if (item === undefined) throw new Error(`目次の${String(index + 1)}番目が、期待値にない`);
  return item;
}

async function boxOf(
  locator: Locator,
): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('要素が、画面に出ていない');
  return box;
}

/** 本を開き、書名が出るまで待つ（開き終わった目印）。 */
async function openAndWait(page: Page, title: string): Promise<void> {
  expect(await openBook(page)).toStrictEqual({ ok: true });
  await expect(readerLocators(page).title).toHaveText(title);
}

test.describe('S-02 読書の画面', () => {
  // 第2章の章名は、ここでは確かめない。第2章には節があり、章の先頭へ移動しても、エンジンが返す章名は、最初のページに
  // 入った節の名前（「2.1 砂浜」）になる（#152。章名を、表示範囲の先頭を基準に決める）。直したら、この試験に足す。
  test('章名と進捗：開くと第1章の目次名が出る。第2章を経て、第3章の目印へ移動すると、進捗の数値が増え続け、章名が第3章の目次名と一致する @AC-07', async ({
    page,
  }, testInfo) => {
    const expected = await loadExpectedBook(page, testInfo);
    const chapter1 = tocItem(expected, 0);
    const chapter2 = tocItem(expected, 1);
    const chapter3 = tocItem(expected, 2);
    await bootReaderApp(page, testInfo, { theme: 'light' });
    const ui = readerLocators(page);

    await openAndWait(page, expected.title);

    await expect(ui.chapter).toHaveText(chapter1.title);
    const atChapter1 = await progressPercent(ui.progress);

    expect(await goToTocItem(page, chapter2.title)).toStrictEqual({ found: true, ok: true });

    await expect
      .poll(() => progressPercent(ui.progress), { message: '第2章の進捗' })
      .toBeGreaterThan(atChapter1);
    const atChapter2 = await progressPercent(ui.progress);

    expect(await goToTocItem(page, chapter3.title)).toStrictEqual({ found: true, ok: true });

    await expect(ui.chapter).toHaveText(chapter3.title);
    await expect
      .poll(() => progressPercent(ui.progress), { message: '第3章の進捗' })
      .toBeGreaterThan(atChapter2);
  });

  test('進捗の表示は、位置の通知の進捗（0〜1）を、四捨五入して百分率にしたもの。章名は、通知のとおり（目次にない節は空） @AC-07', async ({
    page,
  }, testInfo) => {
    await bootReaderApp(page, testInfo, { theme: 'light' });
    const ui = readerLocators(page);
    // 本は開かない（エンジンの通知を混ぜない）。画面だけを出して、ストアに、位置の通知を直接入れる
    await page.evaluate(() => {
      window.readerApp.mounted.stores.ui.getState().showScreen('reader');
    });
    await expect(ui.screen).toBeVisible();
    await expect(ui.progress).toHaveText('0%');
    await expect(ui.chapter).toHaveText('');

    for (const { progress, expected } of PROGRESS_CASES) {
      await page.evaluate((next) => {
        window.readerApp.mounted.stores.reader.getState().setPosition({
          cfi: 'epubcfi(/6/2)' as Cfi,
          cause: 'user',
          progress: next,
          chapterTitle: '試験の章',
          sectionIndex: 0,
        });
      }, progress);

      await expect(ui.progress, `進捗 ${String(progress)}`).toHaveText(expected);
      await expect(ui.chapter, `進捗 ${String(progress)} の章名`).toHaveText('試験の章');
    }

    await page.evaluate(() => {
      window.readerApp.mounted.stores.reader.getState().setPosition({
        cfi: 'epubcfi(/6/2)' as Cfi,
        cause: 'user',
        progress: 0.5,
        chapterTitle: null,
        sectionIndex: 0,
      });
    });

    await expect(ui.chapter, '目次にない節').toHaveText('');
    await expect(ui.progress).toHaveText('50%');
  });

  test('配置：上部バーが上端、下部の進捗が下端に、画面の幅いっぱいに並び、本文の領域が、その間の残りを占める。エンジンの入れ物は、本文の領域を満たす @AC-07', async ({
    page,
  }, testInfo) => {
    const expected = await loadExpectedBook(page, testInfo);
    await bootReaderApp(page, testInfo, { theme: 'light' });
    const ui = readerLocators(page);

    await openAndWait(page, expected.title);
    await expect(ui.view.locator('foliate-view')).toBeVisible();

    const middleHeight = SCREEN.height - TOP_BAR_HEIGHT - PROGRESS_BAR_HEIGHT;
    expect(await boxOf(ui.topBar), '上部バー').toStrictEqual({
      x: 0,
      y: 0,
      width: SCREEN.width,
      height: TOP_BAR_HEIGHT,
    });
    expect(await boxOf(ui.view), '本文の領域').toStrictEqual({
      x: 0,
      y: TOP_BAR_HEIGHT,
      width: SCREEN.width,
      height: middleHeight,
    });
    expect(await boxOf(ui.progressBar), '下部の進捗').toStrictEqual({
      x: 0,
      y: SCREEN.height - PROGRESS_BAR_HEIGHT,
      width: SCREEN.width,
      height: PROGRESS_BAR_HEIGHT,
    });
    expect(await boxOf(ui.view.locator('foliate-view')), 'エンジンの入れ物').toStrictEqual(
      await boxOf(ui.view),
    );
    // 蔵書へ戻るボタンと書名は、上部バーの中。書名は、ボタンの右
    const topBar = await boxOf(ui.topBar);
    const back = await boxOf(ui.back);
    const title = await boxOf(ui.title);
    for (const [name, box] of [
      ['蔵書へ戻るボタン', back],
      ['書名', title],
    ] as const) {
      expect(box.y, `${name}の上端`).toBeGreaterThanOrEqual(topBar.y);
      expect(box.y + box.height, `${name}の下端`).toBeLessThanOrEqual(topBar.y + topBar.height);
    }
    expect(title.x, '書名は、ボタンの右').toBeGreaterThanOrEqual(back.x + back.width);
    // 章名と進捗は、下部の進捗の中。進捗は、章名の右
    const progressBar = await boxOf(ui.progressBar);
    const chapter = await boxOf(ui.chapter);
    const progress = await boxOf(ui.progress);
    for (const [name, box] of [
      ['章名', chapter],
      ['進捗', progress],
    ] as const) {
      expect(box.y, `${name}の上端`).toBeGreaterThanOrEqual(progressBar.y);
      expect(box.y + box.height, `${name}の下端`).toBeLessThanOrEqual(
        progressBar.y + progressBar.height,
      );
    }
    expect(progress.x, '進捗は、章名の右').toBeGreaterThanOrEqual(chapter.x + chapter.width);
  });

  test('3つのテーマで、上部バー・下部の進捗・本文の領域の色と、UI の文字の大きさが、設計書の値になる。書名・章名・進捗も表示される @AC-33', async ({
    page,
  }, testInfo) => {
    const expected = await loadExpectedBook(page, testInfo);
    for (const theme of THEMES) {
      await bootReaderApp(page, testInfo, { theme });
      const ui = readerLocators(page);
      await openAndWait(page, expected.title);
      await expect(ui.chapter, theme).toHaveText(tocItem(expected, 0).title);
      const colors = THEME_COLORS[theme];

      const styles: readonly [string, Locator, string, string][] = [
        ['画面の背景', ui.screen, 'background-color', toCssRgb(colors.bg)],
        ['上部バーの背景', ui.topBar, 'background-color', toCssRgb(colors.surface)],
        ['上部バーの下の境界の色', ui.topBar, 'border-bottom-color', toCssRgb(colors.border)],
        ['上部バーの下の境界の太さ', ui.topBar, 'border-bottom-width', '1px'],
        ['書名の色', ui.title, 'color', toCssRgb(colors.text)],
        ['書名の大きさ', ui.title, 'font-size', UI_FONT_SIZE],
        ['蔵書へ戻るボタンの色', ui.back, 'color', toCssRgb(colors.text)],
        ['蔵書へ戻るボタンの背景', ui.back, 'background-color', 'rgba(0, 0, 0, 0)'],
        ['蔵書へ戻るボタンの縁の色', ui.back, 'border-top-color', toCssRgb(colors.border)],
        ['蔵書へ戻るボタンの大きさ', ui.back, 'font-size', UI_FONT_SIZE],
        ['本文の領域の背景', ui.view, 'background-color', toCssRgb(colors.bg)],
        ['下部の進捗の背景', ui.progressBar, 'background-color', toCssRgb(colors.surface)],
        ['下部の進捗の上の境界の色', ui.progressBar, 'border-top-color', toCssRgb(colors.border)],
        ['下部の進捗の上の境界の太さ', ui.progressBar, 'border-top-width', '1px'],
        ['章名の色', ui.chapter, 'color', toCssRgb(colors['text-sub'])],
        ['章名の大きさ', ui.chapter, 'font-size', SUB_FONT_SIZE],
        ['進捗の色', ui.progress, 'color', toCssRgb(colors['text-sub'])],
        ['進捗の大きさ', ui.progress, 'font-size', SUB_FONT_SIZE],
      ];
      for (const [name, locator, property, value] of styles) {
        await expect(locator, `${theme}：${name}`).toHaveCSS(property, value);
      }
    }
  });

  test('3つのテーマで、axe のコントラスト違反が0件（画面の部品。本文の iframe は、エンジン契約試験が測る） @AC-33', async ({
    page,
  }, testInfo) => {
    const expected = await loadExpectedBook(page, testInfo);
    // 書名・章名・進捗・ボタンの4つの文字を、検査している（見張りが、空振りしない）
    const textCount = 4;
    for (const theme of THEMES) {
      await bootReaderApp(page, testInfo, { theme });
      const ui = readerLocators(page);
      await openAndWait(page, expected.title);
      await expect(ui.chapter, theme).toHaveText(tocItem(expected, 0).title);

      const results = await new AxeBuilder({ page })
        .include(`[data-testid="${APP_UNDER_TEST}"]`)
        .exclude('[data-testid="reader-view"]')
        .withRules(['color-contrast'])
        .analyze();

      expect(results.violations, theme).toStrictEqual([]);
      expect(results.incomplete, theme).toStrictEqual([]);
      const checked =
        results.passes.find((rule) => rule.id === 'color-contrast')?.nodes.length ?? 0;
      expect(checked, `${theme}：検査した文字の数`).toBeGreaterThanOrEqual(textCount);
    }
  });

  test('蔵書へ戻るボタンは、Tab で最初にフォーカスされ、フォーカス枠は、アクセントの色の2pxの線（3つのテーマ） @AC-33', async ({
    page,
  }, testInfo) => {
    const expected = await loadExpectedBook(page, testInfo);
    for (const theme of THEMES) {
      await bootReaderApp(page, testInfo, { theme });
      const ui = readerLocators(page);
      await openAndWait(page, expected.title);

      await expect(ui.back, `${theme}：フォーカス前`).not.toBeFocused();
      await page.keyboard.press('Tab');

      await expect(ui.back, `${theme}：Tab の1回目`).toBeFocused();
      await expect(ui.back, theme).toHaveCSS('outline-style', 'solid');
      await expect(ui.back, theme).toHaveCSS('outline-width', FOCUS_RING_WIDTH);
      await expect(ui.back, theme).toHaveCSS('outline-color', toCssRgb(THEME_COLORS[theme].accent));
    }
  });

  test('キーボードの Enter で蔵書へ戻ると、本が閉じ、読書の画面が取り除かれ、蔵書の画面（仮）になる。もう一度開ける @AC-33', async ({
    page,
  }, testInfo) => {
    const expected = await loadExpectedBook(page, testInfo);
    await bootReaderApp(page, testInfo, { theme: 'light' });
    const ui = readerLocators(page);
    await openAndWait(page, expected.title);
    await expect(ui.view.locator('foliate-view')).toBeVisible();

    await page.keyboard.press('Tab');
    await expect(ui.back).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(ui.hello).toBeVisible();
    await expect(ui.screen).toHaveCount(0);
    const afterBack = await page.evaluate(() => {
      const { stores, actions } = window.readerApp.mounted;
      return {
        screen: stores.ui.getState().screen,
        book: stores.reader.getState().book,
        views: window.readerApp.engine()?.element().querySelectorAll('foliate-view').length,
        actions: typeof actions.openBook,
      };
    });
    expect(afterBack, '蔵書へ戻ったあと').toStrictEqual({
      screen: 'library',
      book: null,
      views: 0,
      actions: 'function',
    });

    // 入れ物を、もう一度、取り付けても、本が開く（エンジンの入れ物は、同じ要素のまま）
    await openAndWait(page, expected.title);
    await expect(ui.view.locator('foliate-view')).toBeVisible();
    await expect(ui.chapter).toHaveText(tocItem(expected, 0).title);
  });

  test('設定のテーマを変えると、<html data-theme> と、読書の画面の色が変わる（設定の反映のつなぎ） @AC-33', async ({
    page,
  }, testInfo) => {
    const expected = await loadExpectedBook(page, testInfo);
    await bootReaderApp(page, testInfo, { theme: 'light' });
    const ui = readerLocators(page);
    await openAndWait(page, expected.title);

    const themes: readonly Theme[] = ['dark', 'sepia', 'light'];
    for (const theme of themes) {
      await page.evaluate((next) => {
        const settings = window.readerApp.mounted.stores.settings;
        settings.getState().setSettings({ ...settings.getState().settings, theme: next });
      }, theme);

      await expect(page.locator('html'), theme).toHaveAttribute('data-theme', theme);
      await expect(ui.topBar, theme).toHaveCSS(
        'background-color',
        toCssRgb(THEME_COLORS[theme].surface),
      );
      await expect(ui.view, theme).toHaveCSS('background-color', toCssRgb(THEME_COLORS[theme].bg));
    }
  });

  test('開いている本で、設定の文字の大きさを変えると、本文の計算済みの font-size が変わる（設定の反映のつなぎ。保存と再起動後の照合は M3-14） @AC-20', async ({
    page,
  }, testInfo) => {
    const expected = await loadExpectedBook(page, testInfo);
    await bootReaderApp(page, testInfo, { theme: 'light' });
    await openAndWait(page, expected.title);

    await expect
      .poll(() => bodyComputed(page, '#p-1-1', ['font-size']), { message: '倍率1（既定）' })
      .toStrictEqual({ 'font-size': `${String(BASE_FONT_PX)}px` });

    await page.evaluate((fontScale) => {
      const settings = window.readerApp.mounted.stores.settings;
      settings.getState().setSettings({ ...settings.getState().settings, fontScale });
    }, SCALED);

    await expect
      .poll(() => bodyComputed(page, '#p-1-1', ['font-size']), { message: `倍率${String(SCALED)}` })
      .toStrictEqual({ 'font-size': `${String(BASE_FONT_PX * SCALED)}px` });
  });
});
