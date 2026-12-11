import { expect, type Locator, type Page, test, type TestInfo } from '@playwright/test';
import { expectInViewport } from '../engine/support/engine-harness.ts';
import { toCssRgb } from '../unit/support/contrast.ts';
import { THEME_COLORS } from '../unit/support/theme-values.ts';
import {
  APP_UNDER_TEST,
  bootReaderApp,
  type ExpectedBook,
  loadExpectedBook,
  moveReader,
  openBook,
  readerLocators,
  settlePosition,
} from './support/reader-app.ts';
import { expectOnlyTestFonts, forceTestFonts } from './support/vrt-fonts.ts';

// 目次パネル（S-02a。M3-11a）の画像比較（UI設計書§9.1「S-02a〜e 各パネル：ダーク、項目あり・空の状態」、テスト計画書
// §5.8・§5.14）。本を開いた画面に、目次パネルを重ねた、画面全体を撮る。
// - 項目あり：F-03 の第2章の先頭へ移ってから開く（現在の章が、第1章でなく第2章の項目になる）。`reader-toc-dark.png`。
// - 空：目次が空の状態で開く。`reader-toc-empty-dark.png`。
//
// 基準画像（tests/ui/__screenshots__/）は、手元で作らない。CI の専用ジョブ（Update snapshots）が、macOS で作る
// （テスト計画書§5.2）。手元の Linux では、基準画像が無いので、最後の画像の比較だけが落ちる。
//
// 画像の前に、同じ試験の中で、次の3つを確かめる（UI設計書§9.3）。画像だけに頼ると、「違う状態を撮ったまま、
// 基準画像にした」ことに、気づけない。
// - 描画に使った書体が、同梱のフォントだけであること（パネルの字も含む。パネルを開いたあとで確かめる）。
// - 位置：パネルが、右端に幅 320px で、上部バーの下から下部の進捗の上まで。本文の領域は、縮まない。
// - 計算済みスタイル：パネルの背景と文字が、ダークの値。
// 画像ごとの状態（現在の章が第2章の項目、本文が第2章の先頭、項目が0個で空の案内）も、画像の前に確かめる。
//
// あえてやらなかったこと：
// - ［目次］ボタンを押して開くこと。押したあとのフォーカスの輪や、マウスが重なった見た目が、画像に写り、
//   OS・ブラウザの版で変わりうる。キー（Cmd＋1）で開く。ボタンの押し方は、UI試験（reader-toc.spec.ts）が確かめる。
// - 3テーマを撮ること。UI設計書§9.1 が決めた組はダークだけ。3テーマの色は、UI試験が、計算済みスタイルで確かめる。
// - 現在の章の強調（太字・左の線）の詳しい検査。UI試験が受け持つ。ここでは、画像に写っているものが、正しい状態から
//   撮ったものであることを確かめる分だけを書く。
// - 試験の題名を、ループで作ること。題名が文字列の定数でないと、タグ（@AC-xx）を読めない（pnpm check:trace）。

/** パネルの幅（px）。UI設計書§3.2。 */
const PANEL_WIDTH_PX = 320;
/** 矩形の比較の許容（px）。サブピクセルの丸め。 */
const BOX_TOLERANCE_PX = 0.5;

async function boxOf(
  locator: Locator,
): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('要素が、画面に出ていない');
  return box;
}

/** ダークで F-03 を開き、位置の通知が静かになるまで待つ（フォントの強制は、ページを開く前に済ませる）。 */
async function openDarkBook(page: Page, testInfo: TestInfo): Promise<ExpectedBook> {
  const expected = await loadExpectedBook(page, testInfo, 'F-03');
  await forceTestFonts(page, testInfo);
  await bootReaderApp(page, testInfo, { theme: 'dark', book: 'F-03' });
  expect(await openBook(page)).toStrictEqual({ ok: true });
  await expect(readerLocators(page).title).toHaveText(expected.title);
  await settlePosition(page);
  return expected;
}

/**
 * パネルを、キー（Cmd＋1）で開く。ボタンを押さない理由は、ファイルの冒頭に書いた。
 * 開く前に、本文の領域の矩形を返す（開いても、縮まないことの比較に使う）。
 */
async function openPanelByKey(
  page: Page,
): Promise<{ viewBefore: Awaited<ReturnType<typeof boxOf>> }> {
  const ui = readerLocators(page);
  const viewBefore = await boxOf(ui.view);
  await page.keyboard.press('Meta+1');
  await expect(ui.panel, 'Cmd＋1 で、パネルが出る').toHaveCount(1);
  await expect(ui.panel).toHaveAttribute('data-panel', 'toc');
  return { viewBefore };
}

/** 位置と計算済みスタイル：パネルが、右端に幅 320px で、上部バーと下部の進捗の間に収まり、色がダークの値。 */
async function expectPanelState(
  page: Page,
  viewBefore: Awaited<ReturnType<typeof boxOf>>,
): Promise<void> {
  const ui = readerLocators(page);
  const screen = page.viewportSize();
  if (screen === null) throw new Error('画面の大きさが、決まっていない');
  const colors = THEME_COLORS.dark;

  const panel = await boxOf(ui.panel);
  const topBar = await boxOf(ui.topBar);
  const progressBar = await boxOf(ui.progressBar);
  const viewAfter = await boxOf(ui.view);
  expect(panel.width, 'パネルの幅').toBeCloseTo(PANEL_WIDTH_PX, 0);
  expect(panel.x + panel.width, 'パネルは、右端に接する').toBeCloseTo(screen.width, 0);
  expect(panel.y, 'パネルの上端は、上部バーの下端').toBeCloseTo(topBar.y + topBar.height, 0);
  expect(panel.y + panel.height, 'パネルの下端は、下部の進捗の上端').toBeCloseTo(progressBar.y, 0);
  for (const edge of ['x', 'y', 'width', 'height'] as const) {
    expect(
      Math.abs(viewAfter[edge] - viewBefore[edge]),
      `本文の領域は、パネルを開いても、縮まない：${edge}`,
    ).toBeLessThanOrEqual(BOX_TOLERANCE_PX);
  }

  await expect(ui.panel, 'パネルの背景').toHaveCSS('background-color', toCssRgb(colors.surface));
  await expect(ui.panel, 'パネルの文字色').toHaveCSS('color', toCssRgb(colors.text));
}

test.describe('S-02a 目次パネルの画像比較（ダーク）', () => {
  test('項目あり：現在の章（第2章）が強調された目次パネルが、同梱のフォントで描かれ、基準画像と一致する @AC-11 @AC-33', async ({
    page,
  }, testInfo) => {
    const expected = await openDarkBook(page, testInfo);
    const ui = readerLocators(page);
    const chapter2 = expected.toc[1];
    const firstParagraph = expected.chapters[1]?.paragraphs[0];
    if (chapter2 === undefined || firstParagraph === undefined) {
      throw new Error('第2章の目次の項目と最初の段落が、期待値にない');
    }

    await moveReader(page, 'nextSection');
    await settlePosition(page);
    await expect(ui.chapter, '現在の章は、第2章').toHaveText(chapter2.title);
    await expectInViewport(page, firstParagraph.id, '第2章の最初の段落が、画面の中にある');

    const { viewBefore } = await openPanelByKey(page);
    await expect(ui.tocItems, '項目の数は、期待値の目次のとおり').toHaveCount(
      expected.toc.length + expected.toc.reduce((sum, item) => sum + item.children.length, 0),
    );
    await expect(
      ui.panel.locator('[aria-current="true"]'),
      '強調されている項目は、第2章の1つだけ',
    ).toHaveText([chapter2.title]);
    await expectPanelState(page, viewBefore);
    await expectOnlyTestFonts(page, APP_UNDER_TEST);

    await expect(page).toHaveScreenshot('reader-toc-dark.png');
  });

  test('空：「目次がありません」を出した目次パネルが、同梱のフォントで描かれ、基準画像と一致する @AC-11 @AC-33', async ({
    page,
  }, testInfo) => {
    await openDarkBook(page, testInfo);
    const ui = readerLocators(page);
    await page.evaluate(() => {
      window.readerApp.mounted.stores.reader.setState({ toc: [] });
    });

    const { viewBefore } = await openPanelByKey(page);
    await expect(ui.tocEmpty, '空の案内が出る').toHaveText('目次がありません');
    await expect(ui.tocItems, '項目は、1つも無い').toHaveCount(0);
    await expectPanelState(page, viewBefore);
    await expectOnlyTestFonts(page, APP_UNDER_TEST);

    await expect(page).toHaveScreenshot('reader-toc-empty-dark.png');
  });
});
