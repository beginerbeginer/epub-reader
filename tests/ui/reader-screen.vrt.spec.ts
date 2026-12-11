import { expect, type Locator, type Page, test, type TestInfo } from '@playwright/test';
import type { Settings, Theme } from '../../src/shared/types/settings.ts';
import {
  bodyComputed,
  expectInViewport,
  paragraphBoxes,
} from '../engine/support/engine-harness.ts';
import { toCssRgb } from '../unit/support/contrast.ts';
import { THEME_COLORS } from '../unit/support/theme-values.ts';
import {
  APP_UNDER_TEST,
  bootReaderApp,
  type ExpectedBook,
  horizontalFlowOf,
  loadExpectedBook,
  openBook,
  readerLocators,
  readerSection,
  settlePosition,
  type UiBookId,
} from './support/reader-app.ts';
import {
  measureDigits,
  measureRuby,
  rubyProblems,
  sideBySideProblems,
  stackedProblems,
} from './support/vertical-text.ts';
import { expectOnlyTestFonts, forceTestFonts } from './support/vrt-fonts.ts';

// 読書の画面（S-02）の画像比較（M3-07c・M3-08b。UI設計書§9、テスト計画書§5.8）。本を開いた直後（第1章の先頭）の
// 画面全体を、次の3組で撮る。パネル・ポップアップは、それぞれのタスクで足す。
// - 横書き・ページ送り（合成本 F-03）：3つのテーマ。
// - 横書き・スクロール（F-03。設定の `horizontalFlow` を `scrolled`）：ダーク。
// - 縦書き（合成本 F-04。ルビ・縦中横を含む段落が、最初の画面に入る）：3つのテーマ。
//
// 基準画像（tests/ui/__screenshots__/）は、手元で作らない。CI の専用ジョブ（Update snapshots）が、macOS で作る
// （テスト計画書§5.2）。手元の Linux では、基準画像が無いので、最後の画像の比較だけが落ちる。
//
// 画像の前に、同じ試験の中で、次の3つを確かめる（UI設計書§9.3）。画像だけに頼ると、「違う状態を撮ったまま、
// 基準画像にした」ことに、気づけない。
// - 描画に使った書体が、同梱のフォントだけであること（OS のフォントに落ちた字が、画像を、OS の版に縛る）。
// - 位置：上部バーが上端、下部の進捗が下端、本文の領域が、その間の残り。本文の最初の段落が、画面の中。
// - 計算済みスタイル：本文の文字色と、画面・本文の領域の背景が、テーマの値。
// 画像ごとの状態（スクロール表示になっている、縦書きでルビが親文字の右・縦中横が横に並ぶ）も、画像の前に位置で確かめる。
// 画像比較の許容差（threshold 0.2、maxDiffPixelRatio 0.002）では、小さなルビや2桁の数字の崩れが、画像に出ても、差として
// 数えられないことがある（テスト計画書§5.8）。
//
// あえてやらなかったこと：
// - 配置・色・文字の大きさ・axe の詳しい検査。UI試験（reader-screen.spec.ts）が受け持つ。ここでは、画像に写って
//   いるものが、正しい状態から撮ったものであることを確かめる分だけを書く。
// - 3テーマを、1つの試験の中で、順に撮ること。1つ落ちると、残りが撮られず、どのテーマの画像が違うのか、
//   一度では分からない。テーマごとに、試験を分ける（タイトルは静的な文字列にする。`pnpm check:trace` の都合）。
// - 縦書きの草枕（F-01）の先頭を撮ること。実物の配布物は、リポジトリに入れない（CLAUDE.md の必ず守ること12）。
//   手持ちの本の試験は、`tests/local-only/` の任意試験が持つ。
// - 縦書きの本を、スクロール表示と頁をめくる表示の両方で撮ること。縦書きは、設定に依らず、スクロール表示に固定される
//   （詳細設計§5.4）。設定の違いで、画像は変わらない。違いは、UI試験（reader-axis-flow.spec.ts）が確かめる。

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

/** 撮る場面：テーマ、本、設定の上書き（テーマ以外）。 */
interface Scene {
  theme: Theme;
  book: UiBookId;
  settings?: Partial<Settings>;
}

/**
 * 本を開いて、画像の前の確かめ（本文が出ている、配置、色、フォント）を済ませる。どの画像でも共通の分。
 * 画像ごとの状態の確かめと、撮ることは、呼んだ側が続ける。
 */
async function openScene(page: Page, testInfo: TestInfo, scene: Scene): Promise<ExpectedBook> {
  const expected = await loadExpectedBook(page, testInfo, scene.book);
  const firstChapter = expected.toc[0];
  if (firstChapter === undefined) throw new Error('目次の最初の項目が、期待値にない');

  // ページを開く前に呼ぶ。開いたあとでは、本文の iframe より遅い
  await forceTestFonts(page, testInfo);
  await bootReaderApp(page, testInfo, {
    theme: scene.theme,
    book: scene.book,
    settings: scene.settings ?? {},
  });
  const ui = readerLocators(page);

  expect(await openBook(page)).toStrictEqual({ ok: true });
  await expect(ui.title).toHaveText(expected.title);
  await expect(ui.chapter).toHaveText(firstChapter.title);
  await expectInViewport(page, FIRST_PARAGRAPH, '本文の最初の段落が、画面の中にある');
  await settlePosition(page);

  await expectLayoutFillsScreen(page);
  await expectThemeColors(page, scene.theme);
  await expectOnlyTestFonts(page, APP_UNDER_TEST);
  return expected;
}

/**
 * 横書き・ページ送り（既定の設定）で F-03 を開き、画像の前の確かめを済ませて、画面全体を撮って、基準画像と比べる。
 * 基準画像の名前は `reader-horizontal-paged-<テーマ>.png`（テスト計画書§5.1）。
 */
async function checkAndCapture(page: Page, testInfo: TestInfo, theme: Theme): Promise<void> {
  await openScene(page, testInfo, { theme, book: 'F-03' });

  await expect(page).toHaveScreenshot(`reader-horizontal-paged-${theme}.png`);
}

/** 本文の `writing-mode`（`body` の計算済みの値）。組み方向の確かめに使う。 */
function bodyWritingMode(page: Page): Promise<Record<'writing-mode', string>> {
  return bodyComputed(page, 'body', ['writing-mode']);
}

/**
 * 横書き・スクロール（設定の `horizontalFlow` が `scrolled`）で、F-03 を開き、画面全体を撮って、基準画像と比べる。
 * 基準画像の名前は `reader-horizontal-scrolled-dark.png`。
 *
 * 画像の前に、スクロール表示になっていることを、位置で確かめる：第1章の最後の段落が、本文の領域の下にある（頁を
 * めくる表示なら、右の段にある）。設定のストアの値だけでは、エンジンへ届いたかが分からない。
 */
async function checkAndCaptureScrolled(page: Page, testInfo: TestInfo): Promise<void> {
  const expected = await openScene(page, testInfo, {
    theme: 'dark',
    book: 'F-03',
    settings: { horizontalFlow: 'scrolled' },
  });
  const lastParagraph = expected.chapters[0]?.paragraphs.at(-1);
  if (lastParagraph === undefined) throw new Error('第1章の最後の段落が、期待値にない');

  expect(await horizontalFlowOf(page), '設定の表示方式').toBe('scrolled');
  expect(await bodyWritingMode(page), '横書き').toStrictEqual({ 'writing-mode': 'horizontal-tb' });
  const view = await boxOf(readerLocators(page).view);
  const { first } = await paragraphBoxes(page, lastParagraph.id);
  expect(
    first.top,
    '第1章の最後の段落は、本文の領域の下にある（スクロール表示）',
  ).toBeGreaterThanOrEqual(view.y + view.height);
  expect(first.left, '右の段には並ばない（頁をめくる表示ではない）').toBeLessThan(
    view.x + view.width,
  );

  await expect(page).toHaveScreenshot('reader-horizontal-scrolled-dark.png');
}

/**
 * 縦書き（F-04）を開き、画像の前の確かめを済ませて、画面全体を撮って、基準画像と比べる。
 * 基準画像の名前は `reader-vertical-ruby-<テーマ>.png`。最初の画面に、ルビ（3か所）と縦中横（2か所）、縦中横にしない
 * 2桁の数字（1か所。対照）が入る。
 *
 * 画像の前に、位置で確かめる（UI設計書§9.3、要件 AC-08・AC-09）：
 * - 本文の `writing-mode` が `vertical-rl`、読書のストアの組み方向が `vertical`。
 * - ルビ・縦中横・対照の数字が、すべて画面の中にある（画像に写っている）。
 * - ルビは親文字の右にある。縦中横の2桁は横に並び、縦中横にしない2桁は縦に並ぶ。
 */
async function checkAndCaptureVertical(
  page: Page,
  testInfo: TestInfo,
  theme: Theme,
): Promise<void> {
  const expected = await openScene(page, testInfo, { theme, book: 'F-04' });
  const inFirstChapter = (item: { paragraphId: string }): boolean =>
    item.paragraphId.startsWith('p-1-');
  const rubies = (expected.ruby ?? []).filter(inFirstChapter);
  const combined = (expected.tcy ?? []).filter(inFirstChapter);
  const plain = (expected.plainDigits ?? []).filter(inFirstChapter);
  expect(rubies.length, '期待値に、第1章のルビがある').toBeGreaterThan(0);
  expect(combined.length, '期待値に、第1章の縦中横がある').toBeGreaterThan(0);
  expect(plain.length, '期待値に、第1章の、縦中横にしない数字がある').toBeGreaterThan(0);

  expect(await bodyWritingMode(page), '縦書き').toStrictEqual({ 'writing-mode': 'vertical-rl' });
  expect(await readerSection(page), '読書のストアの組み方向').toMatchObject({ axis: 'vertical' });
  for (const item of [...rubies, ...combined, ...plain]) {
    await expectInViewport(page, item.id, `${item.id} が、画面の中にある（画像に写る）`);
  }
  for (const item of rubies) {
    expect(
      rubyProblems(await measureRuby(page, item.id), item.id),
      'ルビは、親文字の右',
    ).toStrictEqual([]);
  }
  for (const item of combined) {
    expect(
      sideBySideProblems(await measureDigits(page, item.id), item.id),
      '縦中横の2桁は、横に並ぶ',
    ).toStrictEqual([]);
  }
  for (const item of plain) {
    expect(
      stackedProblems(await measureDigits(page, item.id), item.id),
      '縦中横にしない2桁は、縦に並ぶ',
    ).toStrictEqual([]);
  }

  await expect(page).toHaveScreenshot(`reader-vertical-ruby-${theme}.png`);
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

test.describe('S-02 読書の画面の画像比較（横書き・スクロール）', () => {
  test('ダーク：スクロール表示になっている画面が、同梱のフォントで描かれ、基準画像と一致する @AC-05 @AC-33', async ({
    page,
  }, testInfo) => {
    await checkAndCaptureScrolled(page, testInfo);
  });
});

test.describe('S-02 読書の画面の画像比較（縦書き。ルビ・縦中横）', () => {
  test('ライト：ルビが親文字の右、縦中横が横に並ぶ縦書きの画面が、基準画像と一致する @AC-08 @AC-09 @AC-33', async ({
    page,
  }, testInfo) => {
    await checkAndCaptureVertical(page, testInfo, 'light');
  });

  test('ダーク：ルビが親文字の右、縦中横が横に並ぶ縦書きの画面が、基準画像と一致する @AC-08 @AC-09 @AC-33', async ({
    page,
  }, testInfo) => {
    await checkAndCaptureVertical(page, testInfo, 'dark');
  });

  test('セピア：ルビが親文字の右、縦中横が横に並ぶ縦書きの画面が、基準画像と一致する @AC-08 @AC-09 @AC-33', async ({
    page,
  }, testInfo) => {
    await checkAndCaptureVertical(page, testInfo, 'sepia');
  });
});
