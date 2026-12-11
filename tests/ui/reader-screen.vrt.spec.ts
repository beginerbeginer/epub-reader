import { expect, type Locator, type Page, test, type TestInfo } from '@playwright/test';
import type { Theme } from '../../src/shared/types/settings.ts';
import { bodyComputed, expectInViewport } from '../engine/support/engine-harness.ts';
import { toCssRgb } from '../unit/support/contrast.ts';
import { THEME_COLORS } from '../unit/support/theme-values.ts';
import {
  APP_UNDER_TEST,
  bootReaderApp,
  loadExpectedBook,
  openBook,
  readerLocators,
  settlePosition,
} from './support/reader-app.ts';
import { expectOnlyTestFonts, forceTestFonts } from './support/vrt-fonts.ts';

// 読書の画面（S-02）の画像比較（M3-07c。UI設計書§9、テスト計画書§5.8）。横書き・ページ送りで、合成本 F-03 を開いた
// 直後（第1章の先頭）の画面全体を、3つのテーマで撮る。縦書き・スクロールの画像は M3-08、パネル・ポップアップは、
// それぞれのタスクで足す。
//
// 基準画像（tests/ui/__screenshots__/）は、手元で作らない。CI の専用ジョブ（Update snapshots）が、macOS で作る
// （テスト計画書§5.2）。手元の Linux では、基準画像が無いので、最後の画像の比較だけが落ちる。
//
// 画像の前に、同じ試験の中で、次の3つを確かめる（UI設計書§9.3）。画像だけに頼ると、「違う状態を撮ったまま、
// 基準画像にした」ことに、気づけない。
// - 描画に使った書体が、同梱のフォントだけであること（OS のフォントに落ちた字が、画像を、OS の版に縛る）。
// - 位置：上部バーが上端、下部の進捗が下端、本文の領域が、その間の残り。本文の最初の段落が、画面の中。
// - 計算済みスタイル：本文の文字色と、画面・本文の領域の背景が、テーマの値。
//
// あえてやらなかったこと：
// - 配置・色・文字の大きさ・axe の詳しい検査。UI試験（reader-screen.spec.ts）が受け持つ。ここでは、画像に写って
//   いるものが、正しい状態から撮ったものであることを確かめる分だけを書く。
// - 3テーマを、1つの試験の中で、順に撮ること。1つ落ちると、残りが撮られず、どのテーマの画像が違うのか、
//   一度では分からない。テーマごとに、試験を分ける（タイトルは静的な文字列にする。`pnpm check:trace` の都合）。

/** 第1章の先頭の、最初の段落の ID（合成EPUB F-03。CLAUDE.md「本文の位置は、段落IDが画面内にあるかで判定する」）。 */
const FIRST_PARAGRAPH = 'p-1-1';

async function boxOf(
  locator: Locator,
): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('要素が、画面に出ていない');
  return box;
}

/** 位置：上部バーが上端、下部の進捗が下端に、画面の幅いっぱいに並び、本文の領域が、その間の残りを占める。 */
async function expectLayoutFillsScreen(page: Page): Promise<void> {
  const screen = page.viewportSize();
  if (screen === null) throw new Error('画面の大きさが、決まっていない');
  const ui = readerLocators(page);
  const topBar = await boxOf(ui.topBar);
  const progressBar = await boxOf(ui.progressBar);

  expect(topBar, '上部バーは、上端に、画面の幅いっぱい').toMatchObject({
    x: 0,
    y: 0,
    width: screen.width,
  });
  expect(progressBar, '下部の進捗は、画面の幅いっぱい').toMatchObject({
    x: 0,
    width: screen.width,
  });
  expect(progressBar.y + progressBar.height, '下部の進捗は、下端').toBe(screen.height);
  expect(await boxOf(ui.view), '本文の領域は、上部バーと下部の進捗の間の残り').toStrictEqual({
    x: 0,
    y: topBar.height,
    width: screen.width,
    height: progressBar.y - topBar.height,
  });
}

/** 計算済みスタイル：画面と本文の領域の背景、本文の文字色が、テーマの値。 */
async function expectThemeColors(page: Page, theme: Theme): Promise<void> {
  const ui = readerLocators(page);
  const colors = THEME_COLORS[theme];

  await expect(ui.screen, `${theme}：画面の背景`).toHaveCSS(
    'background-color',
    toCssRgb(colors.bg),
  );
  await expect(ui.view, `${theme}：本文の領域の背景`).toHaveCSS(
    'background-color',
    toCssRgb(colors.bg),
  );
  await expect
    .poll(() => bodyComputed(page, `#${FIRST_PARAGRAPH}`, ['color']), {
      message: `${theme}：本文の文字色`,
    })
    .toStrictEqual({ color: toCssRgb(colors.text) });
}

/**
 * 横書き・ページ送り（既定の設定）で F-03 を開き、画像の前の確かめを済ませて、画面全体を撮って、基準画像と比べる。
 * 基準画像の名前は `reader-horizontal-paged-<テーマ>.png`（テスト計画書§5.1）。
 */
async function checkAndCapture(page: Page, testInfo: TestInfo, theme: Theme): Promise<void> {
  const expected = await loadExpectedBook(page, testInfo);
  const firstChapter = expected.toc[0];
  if (firstChapter === undefined) throw new Error('目次の最初の項目が、期待値にない');

  // ページを開く前に呼ぶ。開いたあとでは、本文の iframe より遅い
  await forceTestFonts(page, testInfo);
  await bootReaderApp(page, testInfo, { theme });
  const ui = readerLocators(page);

  expect(await openBook(page)).toStrictEqual({ ok: true });
  await expect(ui.title).toHaveText(expected.title);
  await expect(ui.chapter).toHaveText(firstChapter.title);
  await expectInViewport(page, FIRST_PARAGRAPH, '本文の最初の段落が、画面の中にある');
  await settlePosition(page);

  await expectLayoutFillsScreen(page);
  await expectThemeColors(page, theme);
  await expectOnlyTestFonts(page, APP_UNDER_TEST);

  await expect(page).toHaveScreenshot(`reader-horizontal-paged-${theme}.png`);
}

test.describe('S-02 読書の画面の画像比較（横書き・ページ送り）', () => {
  test('ライト：同梱のフォントで描かれ、配置と色が正しい状態の画面が、基準画像と一致する @AC-33', async ({
    page,
  }, testInfo) => {
    await checkAndCapture(page, testInfo, 'light');
  });

  test('ダーク：同梱のフォントで描かれ、配置と色が正しい状態の画面が、基準画像と一致する @AC-33', async ({
    page,
  }, testInfo) => {
    await checkAndCapture(page, testInfo, 'dark');
  });

  test('セピア：同梱のフォントで描かれ、配置と色が正しい状態の画面が、基準画像と一致する @AC-33', async ({
    page,
  }, testInfo) => {
    await checkAndCapture(page, testInfo, 'sepia');
  });
});
