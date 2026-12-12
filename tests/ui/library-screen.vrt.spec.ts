import { expect, type Locator, type Page, test, type TestInfo } from '@playwright/test';
import type { Theme } from '../../src/shared/types/settings.ts';
import { parseHex, toCssRgb } from '../unit/support/contrast.ts';
import { THEME_COLORS } from '../unit/support/theme-values.ts';
import {
  bootLibraryApp,
  cardParts,
  drag,
  holdImports,
  type LibraryBookSpec,
  libraryBookId,
  type LibraryImportOutcomeSpec,
  libraryLocators,
  parseComputedColor,
  releaseImport,
  resultRowParts,
  setPick,
} from './support/library-app.ts';
import { APP_UNDER_TEST } from './support/reader-app.ts';
import { expectOnlyTestHostFonts, forceTestFonts } from './support/vrt-fonts.ts';

// 蔵書の画面（S-01。M3-03c）の画像比較（UI設計書§9.1「S-01 蔵書一覧：3テーマ × 0冊・5冊（表紙あり・代替表紙あり・未読あり）」、
// テスト計画書§5.1・§5.34）。ウインドウ全体（1280×800、2 倍）を撮る。
// - 0 冊：ツールバーの下の領域の中央に、案内が出る。`library-empty-<テーマ>.png`。
// - 5 冊：表紙の画像 3 冊、代替表紙 2 冊、未読 2 冊、著者不明 1 冊、書名が 2 行を超える本 1 冊。`library-five-books-<テーマ>.png`。
// - 取り込み中（M3-04b1）：5 冊の一覧に、進行表示「3冊中2冊目」と、押せない状態の［取り込む］が出る。ダークだけ。
//   `library-importing-dark.png`。ツールバーの［取り込む］は、0 冊・5 冊の画像にも写る（0 冊の画像には、案内の［取り込む］も写る）。
// - 取り込み結果（M3-04b2）：取り込みが終わって、結果のダイアログ（D-01）が、取り込めた 1 冊・すでにある 1 冊・DRM で取り込めない
//   1 冊の 3 件を出す。後ろは、取り込んだ 1 冊が加わった 6 冊の一覧（覆いで薄くなる）。ダークだけ。`import-result-dark.png`。
// - ドラッグ中（M3-04b3）：5 冊の一覧の上に、ファイルのドラッグの枠（ウインドウ全体の覆い、縁から 12px 内側の点線の枠、中央の
//   「ドロップして取り込む」）が出る。ダークだけ。`library-dragging-dark.png`。
//
// 基準画像（tests/ui/__screenshots__/）は、手元で作らない。CI の専用ジョブ（Update snapshots）が、macOS で作る
// （テスト計画書§5.2）。手元の Linux では、基準画像が無いので、最後の画像の比較だけが落ちる。
//
// 画像の前に、同じ試験の中で、次の3つを確かめる（UI設計書§9.3）。画像だけに頼ると、「違う状態を撮ったまま、
// 基準画像にした」ことに、気づけない。
// - 描画に使った書体が、同梱のフォントだけであること（本が開いていないので、本文の明朝は確かめない）。
// - 位置：ツールバー（40px）、ツールバーの［取り込む］、0 冊の案内の領域と、案内の文・［取り込む］、取り込み中の進行表示、
//   カードの並び（7 列。余白 24px、列のすき間 16px）、表紙の箱（2:3）。
// - 計算済みスタイル：画面・ツールバー・［取り込む］・進行表示・書名・著者・進捗・代替表紙・棒の色が、そのテーマの値。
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
// - 結果のダイアログの画像を、ライトとセピアでも撮ること。色の変数の取り違えは、UI試験（library-import-result.spec.ts）が、
//   3 つのテーマの計算済みスタイルと、後ろの覆いの色まで、確かめている。画像を増やすと、基準画像の更新と macOS の実行が、
//   そのぶん増える。
// - 結果のダイアログの、行が多いときのスクロールや、長いファイル名の折り返しを、画像にすること。これも UI試験の担当
//   （位置と大きさ）。画像は、いちばんよくある形（3 件）の、見た目の一式。
// - ドラッグ中の画像を、ライトとセピアでも撮ること。色の変数の取り違えは、UI試験（library-drop.spec.ts）が、3 つのテーマの
//   計算済みスタイルと、覆いの色まで、確かめている。
// - 試験の題名を、ループで作ること。題名が文字列の定数でないと、タグ（@AC-xx）を読めない（pnpm check:trace）。

/** ツールバーの高さ（px）と、下の枠の太さ。UI設計書§3.1。 */
const TOOLBAR_HEIGHT_PX = 40;
const TOOLBAR_BORDER_PX = 1;
/** ツールバーの左右の余白と、部品のすき間（px。M3-04b1）。 */
const TOOLBAR_PADDING_PX = 12;
const TOOLBAR_GAP_PX = 12;
/** 0 冊の案内の、文と［取り込む］のすき間（px。M3-04b1）。 */
const EMPTY_GAP_PX = 12;
/** 背景を透明にしたときの、計算済みの `background-color`。 */
const TRANSPARENT = 'rgba(0, 0, 0, 0)';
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

/** 取り込み中の画像で、ファイル選択が返す 3 冊（番号は、`FIVE_BOOKS` の続きの 5・6・7）。取り込みが終わるまで、一覧には出ない。 */
const IMPORTABLE: LibraryBookSpec[] = [1, 2, 3].map((number) => ({
  title: `取り込む本${String(number)}`,
  authors: [],
  progress: null,
  importedAt: `2026-06-0${String(number)}T00:00:00.000Z`,
}));

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 結果のダイアログ（D-01）の画像で、ファイル選択が返す 3 件のうちの、取り込めない 2 件（番号は、取り込める本の続きの 3・4）。 */
const RESULT_OUTCOMES: LibraryImportOutcomeSpec[] = [
  { status: 'duplicate', fileName: 'duplicate.epub', ofBook: 0 },
  { status: 'rejected', fileName: 'protected.epub', reason: 'DRM' },
];
/** 結果のダイアログの 3 件：取り込める本（`IMPORTABLE` の 0 番）、すでにある本（3 番）、取り込めない本（4 番）。 */
const RESULT_PICK = [0, 3, 4];

/** ドラッグ中の枠（M3-04b3。UI設計書§3.1）：縁からの距離、線の太さ、角の丸み。文言の入れ物の線の太さ、角の丸み、内側の余白（縦・横）。 */
const DROP_FRAME_INSET_PX = 12;
const DROP_FRAME_BORDER_PX = 2;
const DROP_FRAME_RADIUS_PX = 8;
const DROP_MESSAGE_BORDER_PX = 1;
const DROP_MESSAGE_RADIUS_PX = 4;
const DROP_MESSAGE_PADDING_Y_PX = 12;
const DROP_MESSAGE_PADDING_X_PX = 24;
/** ドラッグ中の覆いの濃さ（`--color-bg` を、この割合で出す）と、枠の中の文言。 */
const DROP_SCRIM_ALPHA = 0.7;
const DROP_MESSAGE_TEXT = 'ドロップして取り込む';
/** 中央の許容（px。文言の幅が小数のときの丸め）。 */
const DROP_CENTER_TOLERANCE_PX = 1;

/** 結果のダイアログ（D-01）の幅と、枠と内側の余白を合わせた、端からの距離（px）。UI設計書§3.5。 */
const RESULT_DIALOG_WIDTH_PX = 480;
const RESULT_DIALOG_INSET_PX = 17;
/** 結果のダイアログを、画面の中央に置いたときの、中心の位置の許容（px。高さが小数のときの丸め）。 */
const CENTER_TOLERANCE_PX = 1;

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
  importable: LibraryBookSpec[] = [],
): Promise<void> {
  await forceTestFonts(page, testInfo);
  await bootLibraryApp(page, { books, theme, importable });
}

type ImportState = 'idle' | 'busy';

/**
 * ツールバーの［取り込む］：左端から 12px、縦は中央。枠は `--color-border`、背景は透明。文字の色は、押せるとき `--color-text`、
 * 取り込み中（押せない状態。`aria-disabled="true"`）は `--color-text-sub`。
 */
async function expectToolbarImportButton(
  page: Page,
  theme: Theme,
  state: ImportState,
): Promise<void> {
  const ui = libraryLocators(page);
  const colors = THEME_COLORS[theme];
  const toolbar = await boxOf(ui.toolbar);
  const button = await boxOf(ui.importButton);

  expect(button.x, '［取り込む］は、ツールバーの左端から').toBeCloseTo(TOOLBAR_PADDING_PX, 0);
  expect(button.y + button.height / 2, '［取り込む］は、ツールバーの縦の中央').toBeCloseTo(
    toolbar.y + (TOOLBAR_HEIGHT_PX - TOOLBAR_BORDER_PX) / 2,
    0,
  );
  await expect(ui.importButton, '［取り込む］の文字の色').toHaveCSS(
    'color',
    toCssRgb(state === 'idle' ? colors.text : colors['text-sub']),
  );
  await expect(ui.importButton, '［取り込む］の枠の色').toHaveCSS(
    'border-top-color',
    toCssRgb(colors.border),
  );
  await expect(ui.importButton, '［取り込む］の背景').toHaveCSS('background-color', TRANSPARENT);
  if (state === 'busy') {
    await expect(ui.importButton, '取り込み中は、押せない').toHaveAttribute(
      'aria-disabled',
      'true',
    );
  } else {
    await expect(ui.importButton, '取り込み中でなければ、押せる').not.toHaveAttribute(
      'aria-disabled',
      'true',
    );
  }
}

/**
 * 0 冊でも 5 冊でも同じ枠：ツールバーが上端に高さ 40px で、画面・ツールバーの色がそのテーマの値。ツールバーの［取り込む］の
 * 位置と色。字は、同梱のフォントだけ。
 */
async function expectFrame(page: Page, theme: Theme, state: ImportState = 'idle'): Promise<void> {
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
  await expectToolbarImportButton(page, theme, state);
  await expectOnlyTestHostFonts(page, APP_UNDER_TEST);
}

/**
 * 0 冊の状態：案内（文と［取り込む］）だけが出て、ツールバーの下の領域いっぱいに広がり、文は、領域の中央に、［取り込む］は、その下に
 * すき間 12px で並ぶ。文字色・枠・背景がそのテーマの値。
 */
async function expectEmptyState(page: Page, theme: Theme): Promise<void> {
  const ui = libraryLocators(page);
  const screen = screenOf(page);
  const colors = THEME_COLORS[theme];

  await expect(ui.emptyMessage, '0 冊の案内の文が出る').toHaveText(EMPTY_TEXT);
  await expect(ui.emptyImportButton, '0 冊の案内の［取り込む］が出る').toHaveText('取り込む');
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
  await expect(ui.empty, '案内の入れ物の文字色').toHaveCSS('color', toCssRgb(colors.text));
  await expect(ui.emptyMessage, '案内の文の色').toHaveCSS('color', toCssRgb(colors.text));
  await expect(ui.emptyImportButton, '案内の［取り込む］の文字の色').toHaveCSS(
    'color',
    toCssRgb(colors.text),
  );
  await expect(ui.emptyImportButton, '案内の［取り込む］の枠の色').toHaveCSS(
    'border-top-color',
    toCssRgb(colors.border),
  );
  await expect(ui.emptyImportButton, '案内の［取り込む］の背景').toHaveCSS(
    'background-color',
    TRANSPARENT,
  );

  // 案内の文の下に、すき間をあけて［取り込む］。2 つとも、画面の左右の中央。2 つの塊が、ツールバーの下の領域の上下の中央
  const message = await boxOf(ui.emptyMessage);
  const button = await boxOf(ui.emptyImportButton);
  expect(button.y - (message.y + message.height), '案内の文と［取り込む］のすき間').toBeCloseTo(
    EMPTY_GAP_PX,
    0,
  );
  expect(message.x + message.width / 2, '案内の文は、左右の中央').toBeCloseTo(screen.width / 2, 0);
  expect(button.x + button.width / 2, '案内の［取り込む］は、左右の中央').toBeCloseTo(
    screen.width / 2,
    0,
  );
  expect((message.y + button.y + button.height) / 2, '2 つの塊は、領域の上下の中央').toBeCloseTo(
    TOOLBAR_HEIGHT_PX + (screen.height - TOOLBAR_HEIGHT_PX) / 2,
    0,
  );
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

/** 取り込み中の進行表示：文言は `text`。［取り込む］の右 12px、ツールバーの縦の中央に、補足の色で出る。 */
async function expectImportingProgress(page: Page, theme: Theme, text: string): Promise<void> {
  const ui = libraryLocators(page);
  await expect(ui.importProgress, '進行表示の文言').toHaveText(text);
  await expect(ui.importProgress, '進行表示は、読み上げの状態').toHaveAttribute('role', 'status');
  await expect(ui.importProgress, '進行表示の文字の色').toHaveCSS(
    'color',
    toCssRgb(THEME_COLORS[theme]['text-sub']),
  );
  const toolbar = await boxOf(ui.toolbar);
  const button = await boxOf(ui.importButton);
  const progress = await boxOf(ui.importProgress);
  expect(progress.x, '進行表示は、［取り込む］の右').toBeCloseTo(
    button.x + button.width + TOOLBAR_GAP_PX,
    0,
  );
  expect(progress.y + progress.height / 2, '進行表示は、ツールバーの縦の中央').toBeCloseTo(
    toolbar.y + (TOOLBAR_HEIGHT_PX - TOOLBAR_BORDER_PX) / 2,
    0,
  );
}

/**
 * 結果のダイアログ（D-01）：画面の中央に、幅 480px。見出し・3 つの結果・［閉じる］が、上から並び、［閉じる］にフォーカスの枠が出ている。
 * 色は、そのテーマの値（取り込めない行の結果だけ、危険の色）。後ろの一覧は、取り込んだ 1 冊が加わった 6 冊。
 */
async function expectImportResult(page: Page, theme: Theme): Promise<void> {
  const ui = libraryLocators(page);
  const screen = screenOf(page);
  const colors = THEME_COLORS[theme];

  // 3 件：取り込んだ順。文言と色
  const expected = [
    { fileName: '5.epub', message: '追加しました', status: 'imported', color: colors['text-sub'] },
    {
      fileName: 'duplicate.epub',
      message: 'すでに蔵書にあります',
      status: 'duplicate',
      color: colors['text-sub'],
    },
    {
      fileName: 'protected.epub',
      message: '取り込めません：DRMで保護されたEPUBは開けません',
      status: 'rejected',
      color: colors.danger,
    },
  ] as const;
  await expect(ui.importResultRows).toHaveCount(expected.length);
  for (const [index, row] of expected.entries()) {
    const locator = ui.importResultRows.nth(index);
    const parts = resultRowParts(locator);
    await expect(locator, `${String(index)} 行目の種類`).toHaveAttribute('data-status', row.status);
    await expect(parts.name, `${String(index)} 行目のファイル名`).toHaveText(row.fileName);
    await expect(parts.name, `${String(index)} 行目のファイル名の色`).toHaveCSS(
      'color',
      toCssRgb(colors.text),
    );
    await expect(parts.status, `${String(index)} 行目の結果`).toHaveText(row.message);
    await expect(parts.status, `${String(index)} 行目の結果の色`).toHaveCSS(
      'color',
      toCssRgb(row.color),
    );
  }
  await expect(ui.importResultTitle, '見出し').toHaveText('取り込み結果');
  await expect(ui.importResultClose, '［閉じる］').toHaveText('閉じる');

  // 位置：画面の中央、幅 480px。中は、左上から、枠と余白の分だけ内側。［閉じる］は、右下の隅
  const dialog = await boxOf(ui.importResult);
  expect(dialog.width, 'ダイアログの幅').toBeCloseTo(RESULT_DIALOG_WIDTH_PX, 0);
  expect(
    Math.abs(dialog.x + dialog.width / 2 - screen.width / 2),
    'ダイアログは、画面の中央（横）',
  ).toBeLessThanOrEqual(CENTER_TOLERANCE_PX);
  expect(
    Math.abs(dialog.y + dialog.height / 2 - screen.height / 2),
    'ダイアログは、画面の中央（縦）',
  ).toBeLessThanOrEqual(CENTER_TOLERANCE_PX);
  const title = await boxOf(ui.importResultTitle);
  expect(title.x - dialog.x, '見出しの左').toBeCloseTo(RESULT_DIALOG_INSET_PX, 0);
  expect(title.y - dialog.y, '見出しの上').toBeCloseTo(RESULT_DIALOG_INSET_PX, 0);
  const close = await boxOf(ui.importResultClose);
  expect(dialog.x + dialog.width - (close.x + close.width), '［閉じる］の右').toBeCloseTo(
    RESULT_DIALOG_INSET_PX,
    0,
  );
  expect(dialog.y + dialog.height - (close.y + close.height), '［閉じる］の下').toBeCloseTo(
    RESULT_DIALOG_INSET_PX,
    0,
  );

  // 計算済みスタイル：ダイアログの背景・文字・枠、［閉じる］の文字・枠・フォーカスの枠（開いたとき、フォーカスは、ここにある）
  await expect(ui.importResult, 'ダイアログの背景').toHaveCSS(
    'background-color',
    toCssRgb(colors.surface),
  );
  await expect(ui.importResult, 'ダイアログの文字').toHaveCSS('color', toCssRgb(colors.text));
  await expect(ui.importResult, 'ダイアログの枠').toHaveCSS(
    'border-top-color',
    toCssRgb(colors.border),
  );
  await expect(ui.importResultClose, '［閉じる］の文字').toHaveCSS('color', toCssRgb(colors.text));
  await expect(ui.importResultClose, '［閉じる］の背景').toHaveCSS('background-color', TRANSPARENT);
  await expect(ui.importResultClose, '［閉じる］のフォーカスの枠の色').toHaveCSS(
    'outline-color',
    toCssRgb(colors.accent),
  );
  await expect(ui.importResultClose, '［閉じる］のフォーカスの枠の太さ').toHaveCSS(
    'outline-width',
    '2px',
  );
  await expect(ui.importResultClose, '［閉じる］は、フォーカスのある要素').toBeFocused();

  // 後ろの一覧：取り込んだ 1 冊が加わって、6 冊
  await expect(ui.cards, '後ろの一覧').toHaveCount(FIVE_BOOKS.length + 1);
  await expectOnlyTestHostFonts(page, APP_UNDER_TEST);
}

/**
 * ドラッグ中：覆いがウインドウ全体を覆い、点線の枠が縁から 12px 内側に、4 辺とも 2px の点線（アクセントの色）で、角は 8px。
 * 文言は、枠の左右・上下の中央で、文字・背景・枠の色がそのテーマの値。覆いは `--color-bg` を 70% に薄めた色。後ろの一覧は、そのまま。
 */
async function expectDragging(page: Page, theme: Theme): Promise<void> {
  const ui = libraryLocators(page);
  const screen = screenOf(page);
  const colors = THEME_COLORS[theme];

  await expect(ui.dropZoneMessage, '枠の中の文言').toHaveText(DROP_MESSAGE_TEXT);

  const zone = await boxOf(ui.dropZone);
  expect(zone.x, '覆いは、左端から').toBeCloseTo(0, 0);
  expect(zone.y, '覆いは、上端から').toBeCloseTo(0, 0);
  expect(zone.width, '覆いの幅は、画面の幅').toBeCloseTo(screen.width, 0);
  expect(zone.height, '覆いの高さは、画面の高さ').toBeCloseTo(screen.height, 0);
  const scrim = parseComputedColor(
    await ui.dropZone.evaluate((element) => getComputedStyle(element).backgroundColor),
  );
  expect(scrim.rgb, '覆いの色は、`--color-bg`').toStrictEqual([...parseHex(colors.bg)]);
  expect(scrim.alpha, '覆いの濃さ').toBeCloseTo(DROP_SCRIM_ALPHA, 2);

  const frame = await boxOf(ui.dropZoneFrame);
  expect(frame.x, '点線の枠は、左の縁から').toBeCloseTo(DROP_FRAME_INSET_PX, 0);
  expect(frame.y, '点線の枠は、上の縁から').toBeCloseTo(DROP_FRAME_INSET_PX, 0);
  expect(frame.width, '点線の枠の幅').toBeCloseTo(screen.width - 2 * DROP_FRAME_INSET_PX, 0);
  expect(frame.height, '点線の枠の高さ').toBeCloseTo(screen.height - 2 * DROP_FRAME_INSET_PX, 0);
  for (const side of ['top', 'right', 'bottom', 'left']) {
    await expect(ui.dropZoneFrame, `点線の枠の ${side} の線の種類`).toHaveCSS(
      `border-${side}-style`,
      'dashed',
    );
    await expect(ui.dropZoneFrame, `点線の枠の ${side} の線の太さ`).toHaveCSS(
      `border-${side}-width`,
      `${String(DROP_FRAME_BORDER_PX)}px`,
    );
    await expect(ui.dropZoneFrame, `点線の枠の ${side} の線の色`).toHaveCSS(
      `border-${side}-color`,
      toCssRgb(colors.accent),
    );
  }
  await expect(ui.dropZoneFrame, '点線の枠の角').toHaveCSS(
    'border-top-left-radius',
    `${String(DROP_FRAME_RADIUS_PX)}px`,
  );

  const message = await boxOf(ui.dropZoneMessage);
  expect(
    Math.abs(message.x + message.width / 2 - (frame.x + frame.width / 2)),
    '文言は、枠の左右の中央',
  ).toBeLessThanOrEqual(DROP_CENTER_TOLERANCE_PX);
  expect(
    Math.abs(message.y + message.height / 2 - (frame.y + frame.height / 2)),
    '文言は、枠の上下の中央',
  ).toBeLessThanOrEqual(DROP_CENTER_TOLERANCE_PX);
  await expect(ui.dropZoneMessage, '文言の色').toHaveCSS('color', toCssRgb(colors.text));
  await expect(ui.dropZoneMessage, '文言の入れ物の背景').toHaveCSS(
    'background-color',
    toCssRgb(colors.surface),
  );
  await expect(ui.dropZoneMessage, '文言の入れ物の枠の色').toHaveCSS(
    'border-top-color',
    toCssRgb(colors.border),
  );
  await expect(ui.dropZoneMessage, '文言の入れ物の枠の太さ').toHaveCSS(
    'border-top-width',
    `${String(DROP_MESSAGE_BORDER_PX)}px`,
  );
  await expect(ui.dropZoneMessage, '文言の入れ物の角').toHaveCSS(
    'border-top-left-radius',
    `${String(DROP_MESSAGE_RADIUS_PX)}px`,
  );
  await expect(ui.dropZoneMessage, '文言の入れ物の上の余白').toHaveCSS(
    'padding-top',
    `${String(DROP_MESSAGE_PADDING_Y_PX)}px`,
  );
  await expect(ui.dropZoneMessage, '文言の入れ物の左の余白').toHaveCSS(
    'padding-left',
    `${String(DROP_MESSAGE_PADDING_X_PX)}px`,
  );
  await expectOnlyTestHostFonts(page, APP_UNDER_TEST);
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

test.describe('S-01 蔵書の画面の画像比較（取り込み中）', () => {
  test('取り込み中：5 冊の一覧に、進行表示と、押せない状態の［取り込む］が出る蔵書の画面が、ダークで、同梱のフォントで描かれ、基準画像と一致する @AC-33', async ({
    page,
  }, testInfo) => {
    await openLibrary(page, testInfo, 'dark', FIVE_BOOKS, IMPORTABLE);
    const ui = libraryLocators(page);
    await expectFiveBooksContents(page);

    // 3 冊の取り込みを、キーで始め（フォーカスの枠が、画像に写らない）、1 冊ごとの取り込みを保留にして、2 冊目で止める
    await setPick(page, { kind: 'sources', indices: [0, 1, 2] });
    await holdImports(page, true);
    await page.keyboard.press('Meta+o');
    await expect(ui.importProgress).toHaveText('3冊中1冊目');
    await releaseImport(page);
    await expectImportingProgress(page, 'dark', '3冊中2冊目');

    // 取り込み中も、一覧は、そのまま（取り込んだ本は、終わってから、読み直して並ぶ）
    await expectFiveBooksPositions(page);
    await expectFiveBooksColors(page, 'dark');
    await expectFrame(page, 'dark', 'busy');

    await expect(page).toHaveScreenshot('library-importing-dark.png');
  });
});

test.describe('S-01 蔵書の画面の画像比較（取り込み結果）', () => {
  test('取り込み結果：取り込めた・すでにある・DRM で取り込めない 3 件の結果のダイアログが、5 冊の一覧の上に出る蔵書の画面が、ダークで、同梱のフォントで描かれ、基準画像と一致する @AC-33', async ({
    page,
  }, testInfo) => {
    await forceTestFonts(page, testInfo);
    await bootLibraryApp(page, {
      books: FIVE_BOOKS,
      theme: 'dark',
      importable: IMPORTABLE,
      importOutcomes: RESULT_OUTCOMES,
    });
    const ui = libraryLocators(page);
    await expectFiveBooksContents(page);

    // キーで始める（［取り込む］を押すと、マウスの位置が画像に写りうる）。取り込みが終わると、結果が開く
    await setPick(page, { kind: 'sources', indices: RESULT_PICK });
    await page.keyboard.press('Meta+o');
    await expect(ui.importResult).toBeVisible();
    await expectImportResult(page, 'dark');

    await expect(page).toHaveScreenshot('import-result-dark.png');
  });
});

test.describe('S-01 蔵書の画面の画像比較（ドラッグ中）', () => {
  test('ドラッグ中：5 冊の一覧の上に、点線の枠と「ドロップして取り込む」が出る蔵書の画面が、ダークで、同梱のフォントで描かれ、基準画像と一致する @AC-33', async ({
    page,
  }, testInfo) => {
    await openLibrary(page, testInfo, 'dark', FIVE_BOOKS);
    const ui = libraryLocators(page);
    await expectFiveBooksContents(page);

    // ファイルのドラッグが、画面に入った状態（ドラッグのイベントだけを送る。マウスの位置が、画像に写らない）
    await drag(page, 'dragenter', { kind: 'files', indices: [0] });
    await expect(ui.dropZone).toBeVisible();
    await expectDragging(page, 'dark');

    // 後ろの一覧は、そのまま（覆いで薄くなる）
    await expectFiveBooksPositions(page);
    await expectFiveBooksColors(page, 'dark');
    await expectFrame(page, 'dark');

    await expect(page).toHaveScreenshot('library-dragging-dark.png');
  });
});
