import { expect, type Locator, type Page, test, type TestInfo } from '@playwright/test';
import type { Theme } from '../../src/shared/types/settings.ts';
import { toCssRgb } from '../unit/support/contrast.ts';
import { THEME_COLORS } from '../unit/support/theme-values.ts';
import {
  bootLibraryApp,
  cardParts,
  type LibraryBookSpec,
  libraryBookId,
  libraryLocators,
} from './support/library-app.ts';
import { APP_UNDER_TEST } from './support/reader-app.ts';
import { expectOnlyTestHostFonts, forceTestFonts } from './support/vrt-fonts.ts';

// 蔵書の画面（S-01。M3-03c）の画像比較（UI設計書§9.1「S-01 蔵書一覧：3テーマ × 0冊・5冊（表紙あり・代替表紙あり・未読あり）」、
// テスト計画書§5.1・§5.34）。ウインドウ全体（1280×800、2 倍）を撮る。
// - 0 冊：ツールバーの下の領域の中央に、案内が出る。`library-empty-<テーマ>.png`。
// - 5 冊：表紙の画像 3 冊、代替表紙 2 冊、未読 2 冊、著者不明 1 冊、書名が 2 行を超える本 1 冊。`library-five-books-<テーマ>.png`。
//
// 基準画像（tests/ui/__screenshots__/）は、手元で作らない。CI の専用ジョブ（Update snapshots）が、macOS で作る
// （テスト計画書§5.2）。手元の Linux では、基準画像が無いので、最後の画像の比較だけが落ちる。
//
// 画像の前に、同じ試験の中で、次の3つを確かめる（UI設計書§9.3）。画像だけに頼ると、「違う状態を撮ったまま、
// 基準画像にした」ことに、気づけない。
// - 描画に使った書体が、同梱のフォントだけであること（本が開いていないので、本文の明朝は確かめない）。
// - 位置：ツールバー（40px）、0 冊の案内の領域、カードの並び（7 列。余白 24px、列のすき間 16px）、表紙の箱（2:3）。
// - 計算済みスタイル：画面・ツールバー・書名・著者・進捗・代替表紙・棒の色が、そのテーマの値。
// 画像ごとの状態（カードの順、書名・著者・進捗の文字、表紙の種類）も、画像の前に確かめる。
//
// あえてやらなかったこと：
// - カードの位置から、画像に写る細かな見た目（書名が 2 行で切れる位置、代替表紙の文字の折り返し）を、検査すること。
//   UI試験（library-screen.spec.ts）が、行数・折り返し・省略記号を、計算済みスタイルで確かめている。ここでは、
//   画像に写っているものが、正しい状態から撮ったものであることを確かめる分だけを書く。
// - 表紙の画像を、本物の EPUB から取り出すこと。色だけの SVG（文字なし）を使う。画像の中の字が、フォントに左右されない。
// - 選んでいるカードのフォーカス枠を、画像に写すこと。フォーカスの有無で、画像が変わる。枠は、UI試験が、3 つのテーマで
//   計算済みスタイルを確かめている。ここでは、フォーカスのない状態を撮る。
// - 絞り込み 0 件の状態。絞り込みは M4-08 が作るので、その状態の画像は、そのときに足す（UI設計書§9.1）。
// - 試験の題名を、ループで作ること。題名が文字列の定数でないと、タグ（@AC-xx）を読めない（pnpm check:trace）。

/** ツールバーの高さ（px）。UI設計書§3.1。 */
const TOOLBAR_HEIGHT_PX = 40;
/** 一覧の余白（px）。 */
const GRID_PADDING_PX = 24;
/** カードの列のすき間（px）。 */
const GRID_COLUMN_GAP_PX = 16;
/** 1280px の幅に並ぶカードの列の数（最小の幅 160px、余白 24px、すき間 16px から決まる）。 */
const GRID_COLUMNS = 7;
/** 表紙の箱の縦横比（縦 ÷ 横）。2:3。 */
const COVER_ASPECT = 1.5;
/** 進捗の棒の枠の太さ（px。左右で 2 倍）。進んだ分の割合は、枠の内側の幅に対する。 */
const BAR_BORDER_PX = 1;
/** 矩形の比較の許容（px）。サブピクセルの丸め。 */
const BOX_TOLERANCE_PX = 0.5;

const EMPTY_TEXT = 'EPUBファイルをここにドロップするか、［取り込む］を選んでください';

const LONG_TITLE =
  '長い長い題名を持つ一冊の本：二行に収まらない場合には省略記号で切られる確認用の書名です';

/**
 * 5 冊。並びは、既読（最後に開いた新しい順）、未読（取り込んだ新しい順）なので、ここに書いた順に並ぶ。
 * 文字は、同梱のフォント（試験用）に入っている字だけを使う。
 */
const FIVE_BOOKS: LibraryBookSpec[] = [
  {
    title: '小さな図書館の作り方',
    authors: ['山田 花子'],
    progress: 0.356,
    lastOpenedAt: '2026-04-01T00:00:00.000Z',
    cover: 'image',
  },
  {
    title: '星空の観測手帳',
    authors: ['佐藤 太郎', '鈴木 一郎'],
    progress: 1,
    lastOpenedAt: '2026-03-15T00:00:00.000Z',
  },
  {
    title: LONG_TITLE,
    authors: ['Jane Doe', 'John Smith', 'Taro Yamada', 'Hanako Suzuki'],
    progress: 0.05,
    lastOpenedAt: '2026-03-01T00:00:00.000Z',
    cover: 'image',
  },
  {
    title: '森の中の小さな喫茶店',
    authors: [],
    progress: null,
    importedAt: '2026-05-01T00:00:00.000Z',
  },
  {
    title: '夏の終わりに',
    authors: ['高橋 美咲'],
    progress: null,
    importedAt: '2026-02-01T00:00:00.000Z',
    cover: 'image',
  },
];

/** `FIVE_BOOKS` の、画面に出るはずの文字と表紙の種類（並んだ順）。`fill` は、棒の進んだ分（%）。未読は `null`。 */
const FIVE_BOOKS_EXPECTED = [
  {
    title: '小さな図書館の作り方',
    authors: '山田 花子',
    progress: '36%',
    fill: 36,
    altCover: null,
  },
  {
    title: '星空の観測手帳',
    authors: '佐藤 太郎、鈴木 一郎',
    progress: '100%',
    fill: 100,
    altCover: '星空の観測手帳',
  },
  {
    title: LONG_TITLE,
    authors: 'Jane Doe、John Smith、Taro Yamada、Hanako Suzuki',
    progress: '5%',
    fill: 5,
    altCover: null,
  },
  {
    title: '森の中の小さな喫茶店',
    authors: '著者不明',
    progress: '未読',
    fill: null,
    altCover: '森の中の小さな喫',
  },
  {
    title: '夏の終わりに',
    authors: '高橋 美咲',
    progress: '未読',
    fill: null,
    altCover: null,
  },
] as const;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('要素が、画面に出ていない');
  return box;
}

function screenOf(page: Page): { width: number; height: number } {
  const size = page.viewportSize();
  if (size === null) throw new Error('画面の大きさが、決まっていない');
  return size;
}

/** 蔵書の画面を、同梱のフォントで開く（フォントの強制は、ページを開く前に済ませる）。 */
async function openLibrary(
  page: Page,
  testInfo: TestInfo,
  theme: Theme,
  books: LibraryBookSpec[],
): Promise<void> {
  await forceTestFonts(page, testInfo);
  await bootLibraryApp(page, { books, theme });
}

/** 0 冊でも 5 冊でも同じ枠：ツールバーが上端に高さ 40px で、画面・ツールバーの色がそのテーマの値。字は、同梱のフォントだけ。 */
async function expectFrame(page: Page, theme: Theme): Promise<void> {
  const ui = libraryLocators(page);
  const screen = screenOf(page);
  const colors = THEME_COLORS[theme];

  const toolbar = await boxOf(ui.toolbar);
  expect(toolbar.x, 'ツールバーは、左端から').toBeCloseTo(0, 0);
  expect(toolbar.y, 'ツールバーは、上端から').toBeCloseTo(0, 0);
  expect(toolbar.width, 'ツールバーの幅は、画面の幅').toBeCloseTo(screen.width, 0);
  expect(toolbar.height, 'ツールバーの高さ').toBeCloseTo(TOOLBAR_HEIGHT_PX, 0);

  await expect(ui.screen, '画面の背景').toHaveCSS('background-color', toCssRgb(colors.bg));
  await expect(ui.toolbar, 'ツールバーの背景').toHaveCSS(
    'background-color',
    toCssRgb(colors.surface),
  );
  await expect(ui.toolbar, 'ツールバーの下の枠の色').toHaveCSS(
    'border-bottom-color',
    toCssRgb(colors.border),
  );
  await expectOnlyTestHostFonts(page, APP_UNDER_TEST);
}

/** 0 冊の状態：案内だけが出て、ツールバーの下の領域いっぱいに広がり、文字色がそのテーマの値。 */
async function expectEmptyState(page: Page, theme: Theme): Promise<void> {
  const ui = libraryLocators(page);
  const screen = screenOf(page);

  await expect(ui.empty, '0 冊の案内が出る').toHaveText(EMPTY_TEXT);
  await expect(ui.cards, 'カードは 1 枚もない').toHaveCount(0);
  await expect(ui.loading, '読み込み中の表示は出ない').toHaveCount(0);
  await expect(ui.error, '失敗の案内は出ない').toHaveCount(0);

  const empty = await boxOf(ui.empty);
  expect(empty.x, '案内の領域は、左端から').toBeCloseTo(0, 0);
  expect(empty.y, '案内の領域は、ツールバーの下から').toBeCloseTo(TOOLBAR_HEIGHT_PX, 0);
  expect(empty.width, '案内の領域の幅は、画面の幅').toBeCloseTo(screen.width, 0);
  expect(empty.height, '案内の領域は、ツールバーの下から、画面の下端まで').toBeCloseTo(
    screen.height - TOOLBAR_HEIGHT_PX,
    0,
  );
  await expect(ui.empty, '案内の文字色').toHaveCSS('color', toCssRgb(THEME_COLORS[theme].text));
  await expectFrame(page, theme);
}

/** カードの、文字と表紙の種類（`FIVE_BOOKS_EXPECTED`）。 */
async function expectFiveBooksContents(page: Page): Promise<void> {
  const ui = libraryLocators(page);
  await expect(ui.cards, 'カードは 5 枚').toHaveCount(FIVE_BOOKS.length);
  await expect(
    ui.cards.evaluateAll((cards) => cards.map((card) => card.getAttribute('data-book-id'))),
    '並びは、既読（新しい順）、未読（新しい順）',
  ).resolves.toEqual(FIVE_BOOKS.map((_, index) => libraryBookId(index)));

  for (const [index, expected] of FIVE_BOOKS_EXPECTED.entries()) {
    const parts = cardParts(ui.cardOfBook(index));
    const label = `番号 ${String(index)}`;
    await expect(parts.title, `${label}：書名`).toHaveText(expected.title);
    await expect(parts.authors, `${label}：著者`).toHaveText(expected.authors);
    await expect(parts.progress, `${label}：進捗の文字`).toHaveText(expected.progress);
    await expect(parts.progressBar, `${label}：棒は、進捗があるときだけ`).toHaveCount(
      expected.fill === null ? 0 : 1,
    );
    if (expected.altCover === null) {
      await expect(parts.cover, `${label}：表紙の画像`).toHaveCount(1);
      await expect(parts.altCover, `${label}：代替表紙は出ない`).toHaveCount(0);
      // 画像が読み込めていること（壊れた画像のまま、撮らない）
      await expect
        .poll(
          () =>
            parts.cover.evaluate(
              (image) =>
                image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0,
            ),
          `${label}：表紙の画像を読み込めた`,
        )
        .toBe(true);
    } else {
      await expect(parts.cover, `${label}：表紙の画像は出ない`).toHaveCount(0);
      await expect(parts.altCover, `${label}：代替表紙（書名の先頭 8 文字）`).toHaveText(
        expected.altCover,
      );
    }
  }
}

/** 5 冊の状態の位置：7 列のグリッドの先頭の行に、左から並ぶ。表紙の箱は 2:3。棒の進んだ分は、進捗の割合。 */
async function expectFiveBooksPositions(page: Page): Promise<void> {
  const ui = libraryLocators(page);
  const screen = screenOf(page);

  const cardWidth =
    (screen.width - 2 * GRID_PADDING_PX - (GRID_COLUMNS - 1) * GRID_COLUMN_GAP_PX) / GRID_COLUMNS;
  const grid = await boxOf(ui.grid);
  expect(grid.x, 'カードの並びは、左端から').toBeCloseTo(0, 0);
  expect(grid.y, 'カードの並びは、ツールバーの下から').toBeCloseTo(TOOLBAR_HEIGHT_PX, 0);
  expect(grid.width, 'カードの並びの幅は、画面の幅').toBeCloseTo(screen.width, 0);

  for (const [index, expected] of FIVE_BOOKS_EXPECTED.entries()) {
    const card = ui.cardOfBook(index);
    const parts = cardParts(card);
    const label = `番号 ${String(index)}`;
    const cardBox = await boxOf(card);
    expect(
      Math.abs(cardBox.x - (GRID_PADDING_PX + index * (cardWidth + GRID_COLUMN_GAP_PX))),
      `${label}：カードの左端`,
    ).toBeLessThanOrEqual(BOX_TOLERANCE_PX);
    expect(
      Math.abs(cardBox.y - (TOOLBAR_HEIGHT_PX + GRID_PADDING_PX)),
      `${label}：カードの上端（1 行目）`,
    ).toBeLessThanOrEqual(BOX_TOLERANCE_PX);
    expect(Math.abs(cardBox.width - cardWidth), `${label}：カードの幅`).toBeLessThanOrEqual(
      BOX_TOLERANCE_PX,
    );

    const box = await boxOf(parts.box);
    expect(
      Math.abs(box.height - box.width * COVER_ASPECT),
      `${label}：表紙の箱の縦横比（2:3）`,
    ).toBeLessThanOrEqual(BOX_TOLERANCE_PX);

    if (expected.fill !== null) {
      const bar = await boxOf(parts.progressBar);
      const fill = await boxOf(parts.progressFill);
      expect(
        fill.width / (bar.width - 2 * BAR_BORDER_PX),
        `${label}：棒の進んだ分の割合`,
      ).toBeCloseTo(expected.fill / 100, 2);
    }
  }
}

/** 5 冊の状態の色：書名・著者・進捗の文字、棒、表紙の箱の枠、代替表紙が、そのテーマの値。 */
async function expectFiveBooksColors(page: Page, theme: Theme): Promise<void> {
  const ui = libraryLocators(page);
  const colors = THEME_COLORS[theme];
  // 0 番は、表紙の画像と棒がある。1 番は、代替表紙と棒（100%）がある
  const withCover = cardParts(ui.cardOfBook(0));
  const withoutCover = cardParts(ui.cardOfBook(1));

  const checks: [string, Locator, string, string][] = [
    ['書名の色', withCover.title, 'color', toCssRgb(colors.text)],
    ['著者の色', withCover.authors, 'color', toCssRgb(colors['text-sub'])],
    ['進捗の文字の色', withCover.progress, 'color', toCssRgb(colors['text-sub'])],
    ['棒の地の色', withCover.progressBar, 'background-color', toCssRgb(colors.surface)],
    ['棒の枠の色', withCover.progressBar, 'border-top-color', toCssRgb(colors.border)],
    ['棒の進んだ分の色', withCover.progressFill, 'background-color', toCssRgb(colors.accent)],
    ['表紙の箱の枠の色', withCover.box, 'border-top-color', toCssRgb(colors.border)],
    ['代替表紙の背景', withoutCover.altCover, 'background-color', toCssRgb(colors.surface)],
    ['代替表紙の文字の色', withoutCover.altCover, 'color', toCssRgb(colors.text)],
  ];
  for (const [label, locator, property, value] of checks) {
    await expect(locator, label).toHaveCSS(property, value);
  }
}

async function expectFiveBooksState(page: Page, theme: Theme): Promise<void> {
  await expectFiveBooksContents(page);
  await expectFiveBooksPositions(page);
  await expectFiveBooksColors(page, theme);
  await expectFrame(page, theme);
}

test.describe('S-01 蔵書の画面の画像比較（0 冊）', () => {
  test('0 冊：案内が領域の中央に出る蔵書の画面が、ライトで、同梱のフォントで描かれ、基準画像と一致する @AC-33', async ({
    page,
  }, testInfo) => {
    await openLibrary(page, testInfo, 'light', []);
    await expectEmptyState(page, 'light');

    await expect(page).toHaveScreenshot('library-empty-light.png');
  });

  test('0 冊：案内が領域の中央に出る蔵書の画面が、ダークで、同梱のフォントで描かれ、基準画像と一致する @AC-33', async ({
    page,
  }, testInfo) => {
    await openLibrary(page, testInfo, 'dark', []);
    await expectEmptyState(page, 'dark');

    await expect(page).toHaveScreenshot('library-empty-dark.png');
  });

  test('0 冊：案内が領域の中央に出る蔵書の画面が、セピアで、同梱のフォントで描かれ、基準画像と一致する @AC-33', async ({
    page,
  }, testInfo) => {
    await openLibrary(page, testInfo, 'sepia', []);
    await expectEmptyState(page, 'sepia');

    await expect(page).toHaveScreenshot('library-empty-sepia.png');
  });
});

test.describe('S-01 蔵書の画面の画像比較（5 冊）', () => {
  test('5 冊：表紙あり・代替表紙あり・未読あり・著者不明ありの蔵書の画面が、ライトで、同梱のフォントで描かれ、基準画像と一致する @AC-01 @AC-33', async ({
    page,
  }, testInfo) => {
    await openLibrary(page, testInfo, 'light', FIVE_BOOKS);
    await expectFiveBooksState(page, 'light');

    await expect(page).toHaveScreenshot('library-five-books-light.png');
  });

  test('5 冊：表紙あり・代替表紙あり・未読あり・著者不明ありの蔵書の画面が、ダークで、同梱のフォントで描かれ、基準画像と一致する @AC-01 @AC-33', async ({
    page,
  }, testInfo) => {
    await openLibrary(page, testInfo, 'dark', FIVE_BOOKS);
    await expectFiveBooksState(page, 'dark');

    await expect(page).toHaveScreenshot('library-five-books-dark.png');
  });

  test('5 冊：表紙あり・代替表紙あり・未読あり・著者不明ありの蔵書の画面が、セピアで、同梱のフォントで描かれ、基準画像と一致する @AC-01 @AC-33', async ({
    page,
  }, testInfo) => {
    await openLibrary(page, testInfo, 'sepia', FIVE_BOOKS);
    await expectFiveBooksState(page, 'sepia');

    await expect(page).toHaveScreenshot('library-five-books-sepia.png');
  });
});
