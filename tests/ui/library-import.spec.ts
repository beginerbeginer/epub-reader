import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { contrastRatio, toCssRgb } from '../unit/support/contrast.ts';
import { THEME_COLORS, THEMES } from '../unit/support/theme-values.ts';
import {
  bootLibraryApp,
  failImportAt,
  holdImports,
  holdPick,
  importCalls,
  importOutsideScreen,
  libraryBookId,
  libraryLocators,
  type LibraryBookSpec,
  noticeCodes,
  pickCalls,
  releaseImport,
  releaseLibraryLoad,
  releasePick,
  setPick,
  showScreen,
} from './support/library-app.ts';
import { APP_UNDER_TEST } from './support/reader-app.ts';

// 蔵書の画面の、取り込みの入口（M3-04b1。詳細設計§11.8、UI設計書§3.1「S-01 の取り込みの入口」・§6.1、テスト計画書§5.37）。
// アプリの殻（`mountApp`）を、メモリ用のポートで動かし、［取り込む］（ツールバー・0 冊の案内）・`Cmd+O`・進行表示・取り込み中の
// 押せない状態を確かめる。ファイル選択（`pickEpubs`）の結果と、1 冊ごとの `importBooks` の保留・失敗は、足場
// （tests/ui/support/library-app.ts）が、ページの中で決める。画像比較は library-screen.vrt.spec.ts。
//
// あえてやらなかったこと：
// - `Cmd+O` が、キーをブラウザに渡さないこと（`preventDefault()` を呼ぶこと）。試験のページには、本体の起動処理（main.tsx）の
//   アプリの蔵書の画面も付いていて、そちらも `Cmd+O` で `preventDefault()` を呼ぶので、`defaultPrevented` が、どちらの
//   結果か分からない。単体の試験（tests/unit/ui-library-keys.test.ts）が、作り物の `document` で確かめる。
// - 取り込みの結果の画面（D-01。M3-04b2）、ドロップ（M3-04b3）。ここでは、取り込んだ本が一覧に出るところまで。
// - 実 Electron で、ダイアログから取り込めること（M3-04c の E2E）。

/** 画面は 1280×800（playwright.config.ts の ui プロジェクト）。ツールバーの高さは 40px で、下に 1px の枠がある。 */
const TOOLBAR_HEIGHT = 40;
const TOOLBAR_BORDER = 1;
/** ツールバーの左右の余白と、部品のすき間（UI設計書§3.1）。 */
const TOOLBAR_PADDING = 12;
const TOOLBAR_GAP = 12;
/** 0 冊の案内の、文と［取り込む］のすき間。 */
const EMPTY_GAP = 12;
const UI_FONT_SIZE = '13px';
const FOCUS_RING_WIDTH = '2px';
/** フォーカス枠の線は、要素から 2px 離す（`outline-offset`。UI設計書§6.4）。 */
const FOCUS_RING_OFFSET = '2px';
/** 背景を透明にしたときの、計算済みの `background-color`。 */
const TRANSPARENT = 'rgba(0, 0, 0, 0)';

const IMPORT_LABEL = '取り込む';
const EMPTY_MESSAGE = 'EPUBファイルをここにドロップするか、［取り込む］を選んでください';

/** 蔵書にある 2 冊（番号 0・1）。0 は既読（最後に開いた日がある）、1 は未読。 */
const EXISTING: LibraryBookSpec[] = [
  {
    title: '吾輩は猫である',
    authors: ['夏目漱石'],
    progress: 0.35,
    lastOpenedAt: '2026-03-01T00:00:00.000Z',
  },
  {
    title: '羅生門',
    authors: ['芥川龍之介'],
    progress: null,
    importedAt: '2026-02-01T00:00:00.000Z',
  },
];

/** ファイル選択で選べる 3 冊（`setPick` の番号 0・1・2）。取り込むと、蔵書の番号は、続きの番号になる（`EXISTING` のあとの 2・3・4）。 */
const IMPORTABLE: LibraryBookSpec[] = [
  {
    title: '山椒大夫',
    authors: ['森鴎外'],
    progress: null,
    importedAt: '2026-06-01T00:00:00.000Z',
  },
  {
    title: '舞姫',
    authors: ['森鴎外'],
    progress: null,
    importedAt: '2026-06-02T00:00:00.000Z',
  },
  {
    title: '高瀬舟',
    authors: ['森鴎外'],
    progress: null,
    importedAt: '2026-06-03T00:00:00.000Z',
  },
];

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('要素が、画面にない（位置が取れない）');
  return box;
}

const centerX = (box: Box): number => box.x + box.width / 2;
const centerY = (box: Box): number => box.y + box.height / 2;

/** 先に作ったカードの並びの順で、本の番号を取る。 */
function bookIdsOf(cards: Locator): Promise<(string | null)[]> {
  return cards.evaluateAll((elements) =>
    elements.map((element) => element.getAttribute('data-book-id')),
  );
}

/** ファイル選択で、取り込める本を選ぶ（`IMPORTABLE` の添字）。 */
function choose(page: Page, ...indices: number[]): Promise<void> {
  return setPick(page, { kind: 'sources', indices });
}

/**
 * 取り込みを始めて、1 冊目の取り込みが保留になっている（進行表示が出ている）ところまで進める。取り込む冊数は、
 * `indices` の数。以降の `releaseImport` で、1 冊ずつ進める。
 */
async function startHeldImport(page: Page, ...indices: number[]): Promise<void> {
  const ui = libraryLocators(page);
  await choose(page, ...indices);
  await holdImports(page, true);
  await ui.importButton.click();
  await expect(ui.importProgress).toHaveText(`${String(indices.length)}冊中1冊目`);
}

/**
 * ボタンを押して、ファイル選択を開いた回数が `expected` になるまで、押し直す。前の操作（ダイアログを開いている間）が
 * 終わるまで、押しても、開かない（続けての押下は、1 回にまとめる）ので、「また開ける」を、状態で待つ。
 */
async function pressUntilPicked(page: Page, button: Locator, expected: number): Promise<void> {
  await expect
    .poll(
      async () => {
        await button.click();
        return pickCalls(page);
      },
      { message: `［取り込む］を押して、ファイル選択を開いた回数が ${String(expected)} になる` },
    )
    .toBe(expected);
}

test.describe('蔵書の画面の、取り込みの入口（M3-04b1）', () => {
  // ---- 形 ----

  test('配置：ツールバーの左端に［取り込む］（余白 12px・縦は中央・13px・枠 1px・角丸 4px）、取り込み中は、その右 12px に進行表示 @AC-31', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: EXISTING, importable: IMPORTABLE });
    const ui = libraryLocators(page);
    await expect(ui.cards).toHaveCount(EXISTING.length);

    // 取り込み中でなければ、進行表示は出ない。本があるので、0 冊の案内のボタンも出ない
    await expect(ui.importProgress).toHaveCount(0);
    await expect(ui.emptyImportButton).toHaveCount(0);

    await expect(ui.importButton).toBeVisible();
    await expect(ui.importButton).toHaveText(IMPORT_LABEL);
    await expect(ui.importButton).toHaveJSProperty('tagName', 'BUTTON');
    await expect(ui.importButton).toHaveAttribute('type', 'button');
    await expect(ui.toolbar.getByRole('button')).toHaveCount(1);
    const toolbar = await boxOf(ui.toolbar);
    // ボタンを入れても、ツールバーの高さは変わらない
    expect(toolbar.height).toBe(TOOLBAR_HEIGHT);
    const contentCenterY = toolbar.y + (TOOLBAR_HEIGHT - TOOLBAR_BORDER) / 2;
    const button = await boxOf(ui.importButton);
    expect(button.x).toBeCloseTo(TOOLBAR_PADDING, 1);
    expect(centerY(button)).toBeCloseTo(contentCenterY, 1);
    const style: readonly (readonly [string, string])[] = [
      ['font-size', UI_FONT_SIZE],
      ['border-top-style', 'solid'],
      ['border-top-width', '1px'],
      ['border-right-width', '1px'],
      ['border-bottom-width', '1px'],
      ['border-left-width', '1px'],
      ['border-top-left-radius', '4px'],
      ['border-top-right-radius', '4px'],
      ['border-bottom-right-radius', '4px'],
      ['border-bottom-left-radius', '4px'],
      ['padding-top', '4px'],
      ['padding-bottom', '4px'],
      ['padding-left', '10px'],
      ['padding-right', '10px'],
    ];
    for (const [property, value] of style) {
      await expect(ui.importButton, property).toHaveCSS(property, value);
    }

    // 取り込み中：［取り込む］の右 12px に、進行表示。［取り込む］の大きさと位置は、変わらない
    await startHeldImport(page, 0, 1, 2);
    const progress = await boxOf(ui.importProgress);
    expect(await boxOf(ui.importButton)).toStrictEqual(button);
    expect(progress.x).toBeCloseTo(button.x + button.width + TOOLBAR_GAP, 1);
    expect(centerY(progress)).toBeCloseTo(contentCenterY, 1);
    await expect(ui.importProgress).toHaveCSS('font-size', UI_FONT_SIZE);
    expect((await boxOf(ui.toolbar)).height).toBe(TOOLBAR_HEIGHT);
  });

  test('0 冊の案内：案内の文の下に、すき間 12px で［取り込む］が並び、2 つとも一覧の領域の中央にある。ツールバーの［取り込む］は、読み込み中・失敗のときも出る @AC-31', async ({
    page,
  }) => {
    // 読み込み中：ツールバーの［取り込む］は出ていて、0 冊の案内のボタンは、まだない
    await bootLibraryApp(page, { books: [], importable: IMPORTABLE, holdLibraryLoad: true });
    const ui = libraryLocators(page);
    await expect(ui.loading).toBeVisible();
    await expect(ui.importButton).toBeVisible();
    await expect(ui.emptyImportButton).toHaveCount(0);

    await releaseLibraryLoad(page);

    await expect(ui.empty).toBeVisible();
    await expect(ui.emptyMessage).toHaveText(EMPTY_MESSAGE);
    await expect(ui.emptyMessage).toHaveCSS('font-size', UI_FONT_SIZE);
    await expect(ui.emptyImportButton).toHaveText(IMPORT_LABEL);
    await expect(ui.emptyImportButton).toHaveJSProperty('tagName', 'BUTTON');
    await expect(ui.emptyImportButton).toHaveAttribute('type', 'button');
    // ツールバーの［取り込む］も、そのまま残る
    await expect(ui.importButton).toBeVisible();
    await expect(ui.loading).toHaveCount(0);

    const main = await boxOf(ui.screen.getByRole('main'));
    const message = await boxOf(ui.emptyMessage);
    const button = await boxOf(ui.emptyImportButton);
    // 案内の文の下に、すき間をあけて、［取り込む］
    expect(button.y - (message.y + message.height)).toBeCloseTo(EMPTY_GAP, 1);
    // 2 つとも、一覧の領域の左右の中央。2 つをまとめた塊が、上下の中央
    expect(centerX(message)).toBeCloseTo(centerX(main), 0);
    expect(centerX(button)).toBeCloseTo(centerX(main), 0);
    expect((message.y + button.y + button.height) / 2).toBeCloseTo(centerY(main), 0);

    // 読み込みに失敗したとき：ツールバーの［取り込む］は出ていて、0 冊の案内のボタンは出ない
    await bootLibraryApp(page, {
      books: EXISTING,
      importable: IMPORTABLE,
      libraryFailure: { code: 'IO' },
    });
    await expect(ui.error).toBeVisible();
    await expect(ui.importButton).toBeVisible();
    await expect(ui.emptyImportButton).toHaveCount(0);
  });

  // ---- 入口 ----

  test('［取り込む］（ツールバー）を押すと、ファイル選択が 1 回開く。取り消すと、蔵書も、進行表示も、通知も変わらず、また開ける @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: EXISTING, importable: IMPORTABLE });
    const ui = libraryLocators(page);
    await expect(ui.cards).toHaveCount(EXISTING.length);
    const before = await bookIdsOf(ui.cards);
    expect(await pickCalls(page)).toBe(0);

    await ui.importButton.click();
    expect(await pickCalls(page)).toBe(1);

    // マウスで押したときも、フォーカス枠は消えない（UI設計書§6.4。キーのときだけの `:focus-visible` にしない）
    await expect(ui.importButton).toBeFocused();
    await expect(ui.importButton).toHaveCSS('outline-style', 'solid');
    await expect(ui.importButton).toHaveCSS('outline-width', FOCUS_RING_WIDTH);

    // 取り消し（初めの結果）のあと、また開ける。取り消しは、失敗ではない：何も変わらない
    await pressUntilPicked(page, ui.importButton, 2);
    await expect(ui.cards).toHaveCount(EXISTING.length);
    expect(await bookIdsOf(ui.cards)).toStrictEqual(before);
    await expect(ui.importProgress).toHaveCount(0);
    await expect(ui.importButton).not.toHaveAttribute('aria-disabled', 'true');
    expect(await noticeCodes(page)).toStrictEqual([]);
    expect(await importCalls(page)).toBe(0);
  });

  test('0 冊の案内の［取り込む］を押すと、ファイル選択が 1 回開く。取り消すと、案内のまま。選ぶと、取り込んだ本が出て、案内が消える @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: [], importable: IMPORTABLE });
    const ui = libraryLocators(page);
    await expect(ui.empty).toBeVisible();
    expect(await pickCalls(page)).toBe(0);

    await ui.emptyImportButton.click();
    expect(await pickCalls(page)).toBe(1);

    // 取り消しのあと：案内のまま。通知も出ない
    await pressUntilPicked(page, ui.emptyImportButton, 2);
    await expect(ui.empty).toBeVisible();
    await expect(ui.cards).toHaveCount(0);
    expect(await noticeCodes(page)).toStrictEqual([]);

    // 1 冊（取り込める本の 1 番。蔵書が空なので、蔵書の番号も 1）を選ぶと、取り込んだ本が一覧に出て、0 冊の案内（とそのボタン）は、消える
    await choose(page, 1);
    await pressUntilPicked(page, ui.emptyImportButton, 3);

    await expect(ui.cards).toHaveCount(1);
    await expect(ui.cardOfBook(1)).toBeVisible();
    await expect(ui.empty).toHaveCount(0);
    await expect(ui.emptyImportButton).toHaveCount(0);
    await expect(ui.importButton).toBeVisible();
    expect(await importCalls(page)).toBe(1);
  });

  test('キーボード：Tab で、ツールバーの［取り込む］、0 冊の案内の［取り込む］の順にフォーカスが入り、Enter と Space で押せて、フォーカスは外れない @AC-33', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: [], importable: IMPORTABLE });
    const ui = libraryLocators(page);
    await expect(ui.empty).toBeVisible();
    await expect(ui.importButton).not.toBeFocused();

    await page.keyboard.press('Tab');
    await expect(ui.importButton, 'Tab の 1 回目').toBeFocused();
    await page.keyboard.press('Tab');
    await expect(ui.emptyImportButton, 'Tab の 2 回目').toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(ui.importButton, 'Shift+Tab').toBeFocused();

    await page.keyboard.press('Enter');
    await expect.poll(() => pickCalls(page), 'ツールバー：Enter').toBe(1);
    await expect(ui.importButton).toBeFocused();
    await page.keyboard.press('Space');
    await expect.poll(() => pickCalls(page), 'ツールバー：Space').toBe(2);
    await expect(ui.importButton).toBeFocused();

    await page.keyboard.press('Tab');
    await expect(ui.emptyImportButton).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(() => pickCalls(page), '案内：Enter').toBe(3);
    await expect(ui.emptyImportButton).toBeFocused();
    await page.keyboard.press('Space');
    await expect.poll(() => pickCalls(page), '案内：Space').toBe(4);
    await expect(ui.emptyImportButton).toBeFocused();
  });

  test('Cmd+O：ファイル選択が 1 回開く（カードにフォーカスがあっても）。Shift・Ctrl・Option をおした Cmd+O、Cmd をおさない O、変換の途中の Cmd+O では、開かない @AC-33', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: EXISTING, importable: IMPORTABLE });
    const ui = libraryLocators(page);
    await expect(ui.cards).toHaveCount(EXISTING.length);
    expect(await pickCalls(page)).toBe(0);

    // 開かないキーを先に押す（開くキーのあとでは、開いた 1 回と区別できない）
    for (const key of ['Meta+Shift+O', 'Control+Meta+o', 'Alt+Meta+o', 'o', 'Meta+p']) {
      await page.keyboard.press(key);
      expect(await pickCalls(page), `${key} では、開かない`).toBe(0);
    }
    await page.evaluate(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'o',
          metaKey: true,
          isComposing: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(await pickCalls(page), '変換の途中の Cmd+O では、開かない').toBe(0);

    await page.keyboard.press('Meta+o');
    await expect.poll(() => pickCalls(page), 'Cmd+O').toBe(1);

    // カードにフォーカスがあっても、効く
    await ui.cards.nth(0).focus();
    await expect(ui.cards.nth(0)).toBeFocused();
    await page.keyboard.press('Meta+o');
    await expect.poll(() => pickCalls(page), 'カードにフォーカスがあるときの Cmd+O').toBe(2);
    expect(await noticeCodes(page)).toStrictEqual([]);
  });

  test('蔵書の画面でないとき（データ管理の仮の画面）の Cmd+O は、開かない。蔵書の画面に戻ると、また開く @AC-33', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: EXISTING, importable: IMPORTABLE });
    const ui = libraryLocators(page);
    await expect(ui.cards).toHaveCount(EXISTING.length);

    await showScreen(page, 'data');
    await expect(page.getByTestId(APP_UNDER_TEST).getByTestId('data-placeholder')).toBeVisible();
    await expect(ui.screen).toHaveCount(0);
    await page.keyboard.press('Meta+o');
    expect(await pickCalls(page), 'データ管理の画面').toBe(0);

    await showScreen(page, 'library');
    await expect(ui.cards).toHaveCount(EXISTING.length);
    await page.keyboard.press('Meta+o');
    await expect.poll(() => pickCalls(page), '蔵書の画面に戻ったあと').toBe(1);
  });

  // ---- 取り込み中 ----

  test('3 冊を選ぶと、進行表示が「3冊中1冊目」→「3冊中2冊目」→「3冊中3冊目」と進み（role=status）、終わると消えて、取り込んだ本が一覧に出る @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: EXISTING, importable: IMPORTABLE });
    const ui = libraryLocators(page);
    await expect(ui.cards).toHaveCount(EXISTING.length);

    await startHeldImport(page, 0, 1, 2);
    await expect(ui.importProgress).toHaveAttribute('role', 'status');
    await expect(ui.screen.getByRole('status')).toHaveCount(1);
    await expect(ui.importButton).toHaveAttribute('aria-disabled', 'true');
    expect(await pickCalls(page)).toBe(1);
    expect(await importCalls(page)).toBe(1);

    await releaseImport(page);
    await expect(ui.importProgress).toHaveText('3冊中2冊目');
    await releaseImport(page);
    await expect(ui.importProgress).toHaveText('3冊中3冊目');
    await expect(ui.cards).toHaveCount(EXISTING.length);
    await releaseImport(page);

    // 終わると、進行表示が消え、［取り込む］が戻り、取り込んだ 3 冊が一覧に出る。
    // 並び：既読（0）、未読は取り込みの新しい順（4・3・2・1）
    await expect(ui.importProgress).toHaveCount(0);
    await expect(ui.cards).toHaveCount(EXISTING.length + IMPORTABLE.length);
    expect(await bookIdsOf(ui.cards)).toStrictEqual([0, 4, 3, 2, 1].map(libraryBookId));
    await expect(ui.importButton).not.toHaveAttribute('aria-disabled', 'true');
    expect(await importCalls(page)).toBe(3);
    expect(await noticeCodes(page)).toStrictEqual([]);
  });

  test('取り込み中の［取り込む］（ツールバー・0 冊の案内）は、押しても Cmd+O でも開かず、フォーカスは外れない。終わると、また開ける @AC-33', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: [], importable: IMPORTABLE });
    const ui = libraryLocators(page);
    await expect(ui.empty).toBeVisible();

    // 押せる状態：カーソルは指（押せるものの目印）
    for (const button of [ui.importButton, ui.emptyImportButton]) {
      await expect(button).toHaveCSS('cursor', 'pointer');
    }

    await ui.importButton.focus();
    await choose(page, 0, 1);
    await holdImports(page, true);
    await page.keyboard.press('Enter');
    await expect(ui.importProgress).toHaveText('2冊中1冊目');
    expect(await pickCalls(page)).toBe(1);

    // 押せない状態：`disabled` でなく `aria-disabled`（フォーカスを残す）。文字は補足の色
    const textSub = toCssRgb(THEME_COLORS.light['text-sub']);
    for (const button of [ui.importButton, ui.emptyImportButton]) {
      await expect(button).toHaveAttribute('aria-disabled', 'true');
      await expect(button).not.toHaveAttribute('disabled');
      await expect(button).toHaveCSS('color', textSub);
      // カーソルは矢印（押せない）。薄くはしない：押せないことは、文字の色だけで示す（薄くすると、コントラストが下がる）
      await expect(button).toHaveCSS('cursor', 'default');
      await expect(button).toHaveCSS('opacity', '1');
    }
    await expect(ui.importButton).toBeFocused();

    // 押しても、キーでも、クリックでも、`Cmd+O` でも、開かない（強制のクリック：Playwright は、aria-disabled を押せないものとして待つ）
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await ui.importButton.click({ force: true });
    await ui.emptyImportButton.click({ force: true });
    await page.keyboard.press('Meta+o');
    expect(await pickCalls(page), '取り込み中は、開かない').toBe(1);
    expect(await noticeCodes(page), 'BUSY の通知も出ない').toStrictEqual([]);
    await expect(ui.importProgress).toHaveText('2冊中1冊目');

    // 終わると、押せる状態に戻る（フォーカスは、そのまま）
    await setPick(page, { kind: 'cancel' });
    await ui.importButton.focus();
    await releaseImport(page);
    await expect(ui.importProgress).toHaveText('2冊中2冊目');
    await releaseImport(page);
    await expect(ui.importProgress).toHaveCount(0);
    await expect(ui.cards).toHaveCount(2);
    await expect(ui.importButton).not.toHaveAttribute('aria-disabled', 'true');
    await expect(ui.importButton).toHaveCSS('color', toCssRgb(THEME_COLORS.light.text));
    await expect(ui.importButton).toHaveCSS('cursor', 'pointer');
    await expect(ui.importButton).toBeFocused();
    await pressUntilPicked(page, ui.importButton, 2);
  });

  test('画面の外（ドロップなど）で始まった取り込みの間も、Cmd+O と［取り込む］は開かず、BUSY の通知も出ない。終わると、また開ける @AC-33', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: [], importable: IMPORTABLE });
    const ui = libraryLocators(page);
    await expect(ui.empty).toBeVisible();

    // 画面の［取り込む］を通さずに始める（ドロップの取り込みと同じ入口。M3-04b3）。ファイル選択を開いている間の印は、立たない：
    // 取り込み中であることは、ストアの `importing` だけで分かる。このとき `Cmd+O` が、窓口まで届くと、`BUSY` の通知が出る
    await holdImports(page, true);
    await importOutsideScreen(page, 0, 1);
    await expect(ui.importProgress).toHaveText('2冊中1冊目');
    for (const button of [ui.importButton, ui.emptyImportButton]) {
      await expect(button).toHaveAttribute('aria-disabled', 'true');
    }

    await page.keyboard.press('Meta+o');
    await ui.importButton.click({ force: true });
    await ui.emptyImportButton.click({ force: true });
    expect(await pickCalls(page), '取り込み中は、開かない').toBe(0);
    expect(await noticeCodes(page), 'BUSY の通知も出ない').toStrictEqual([]);
    await expect(ui.importProgress).toHaveText('2冊中1冊目');

    // 終わると、押せる状態に戻り、開ける
    await releaseImport(page);
    await expect(ui.importProgress).toHaveText('2冊中2冊目');
    await releaseImport(page);
    await expect(ui.importProgress).toHaveCount(0);
    await expect(ui.cards).toHaveCount(2);
    expect(await noticeCodes(page)).toStrictEqual([]);
    await pressUntilPicked(page, ui.importButton, 1);
  });

  test('ダイアログを開いている間の、続けての押下（ボタンの連打と Cmd+O）は、ファイル選択を 1 回しか開かず、BUSY の通知も出ない。閉じれば、また開ける @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: [], importable: IMPORTABLE });
    const ui = libraryLocators(page);
    await expect(ui.empty).toBeVisible();
    await holdPick(page, true);

    await ui.importButton.click();
    await expect.poll(() => pickCalls(page), '1 回目').toBe(1);

    // ダイアログを開いている間：連打しても、Cmd+O でも、開き直さない。通知も出ない
    await ui.importButton.click();
    await ui.importButton.click();
    await ui.emptyImportButton.click();
    await page.keyboard.press('Meta+o');
    expect(await pickCalls(page), '開いている間は、1 回のまま').toBe(1);
    expect(await noticeCodes(page)).toStrictEqual([]);
    // ダイアログを開いているだけ：取り込みは始まっていない（押せない状態にはならない）
    await expect(ui.importProgress).toHaveCount(0);
    await expect(ui.importButton).not.toHaveAttribute('aria-disabled', 'true');

    // ダイアログを閉じる（取り消す）と、また開ける（2 回目も保留にしたまま：開いた回数だけを数える）
    await releasePick(page);
    await pressUntilPicked(page, ui.importButton, 2);
    expect(await noticeCodes(page)).toStrictEqual([]);
  });

  test('2 冊目の取り込みが失敗して止まると、進行表示は消え、［取り込む］はまた押せ、1 冊目は一覧に出て、失敗の通知が 1 件出る @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: EXISTING, importable: IMPORTABLE });
    const ui = libraryLocators(page);
    await expect(ui.cards).toHaveCount(EXISTING.length);
    await failImportAt(page, 2, { code: 'IO', detail: '書き込めない' });

    await startHeldImport(page, 0, 1, 2);
    await releaseImport(page);
    await expect(ui.importProgress).toHaveText('3冊中2冊目');
    // 2 冊目（失敗）を通す。3 冊目には進まない
    await releaseImport(page);

    await expect(ui.importProgress).toHaveCount(0);
    await expect.poll(() => noticeCodes(page)).toStrictEqual(['IO']);
    // 1 冊目だけが、蔵書に入った（取り込んだ番号は、2）。並び：既読（0）、未読は取り込みの新しい順（2・1）
    await expect(ui.cards).toHaveCount(EXISTING.length + 1);
    expect(await bookIdsOf(ui.cards)).toStrictEqual([0, 2, 1].map(libraryBookId));
    expect(await importCalls(page)).toBe(2);
    await expect(ui.importButton).not.toHaveAttribute('aria-disabled', 'true');

    // また押せる
    await setPick(page, { kind: 'cancel' });
    await pressUntilPicked(page, ui.importButton, 2);
  });

  test('取り込み中も、一覧の矢印キーで、カードの選択が動く @AC-33', async ({ page }) => {
    await bootLibraryApp(page, { books: EXISTING, importable: IMPORTABLE });
    const ui = libraryLocators(page);
    await expect(ui.cards).toHaveCount(EXISTING.length);

    await startHeldImport(page, 0, 1);

    await ui.cards.nth(0).focus();
    await expect(ui.cards.nth(0)).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(ui.cards.nth(1), 'ArrowRight').toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(ui.cards.nth(0), 'ArrowLeft').toBeFocused();
    // 取り込みは、続いている
    await expect(ui.importProgress).toHaveText('2冊中1冊目');
  });

  // ---- 色 ----

  test('配色：［取り込む］の文字・枠・背景・フォーカス枠、押せない状態の文字、進行表示の文字、案内の文が、テーマの色の変数どおり（3 つのテーマ） @AC-33', async ({
    page,
  }) => {
    for (const theme of THEMES) {
      const colors = THEME_COLORS[theme];
      await bootLibraryApp(page, { books: [], importable: IMPORTABLE, theme });
      const ui = libraryLocators(page);
      await expect(ui.empty).toBeVisible();

      const idle: readonly (readonly [string, Locator, string, string])[] = [
        ['案内の文の色', ui.emptyMessage, 'color', toCssRgb(colors.text)],
        ['ツールバーの［取り込む］の文字', ui.importButton, 'color', toCssRgb(colors.text)],
        [
          'ツールバーの［取り込む］の枠',
          ui.importButton,
          'border-top-color',
          toCssRgb(colors.border),
        ],
        ['ツールバーの［取り込む］の背景', ui.importButton, 'background-color', TRANSPARENT],
        ['案内の［取り込む］の文字', ui.emptyImportButton, 'color', toCssRgb(colors.text)],
        [
          '案内の［取り込む］の枠',
          ui.emptyImportButton,
          'border-top-color',
          toCssRgb(colors.border),
        ],
        ['案内の［取り込む］の背景', ui.emptyImportButton, 'background-color', TRANSPARENT],
      ];
      for (const [name, locator, property, value] of idle) {
        await expect(locator, `${theme}：${name}`).toHaveCSS(property, value);
      }

      // フォーカス枠：アクセントの色の 2px の線。Tab で、ツールバー、案内の順に入る
      for (const [name, button] of [
        ['ツールバー', ui.importButton],
        ['案内', ui.emptyImportButton],
      ] as const) {
        await page.keyboard.press('Tab');
        await expect(button, `${theme}：${name}の［取り込む］に Tab`).toBeFocused();
        await expect(button, `${theme}：${name}`).toHaveCSS('outline-style', 'solid');
        await expect(button, `${theme}：${name}`).toHaveCSS('outline-width', FOCUS_RING_WIDTH);
        await expect(button, `${theme}：${name}`).toHaveCSS('outline-offset', FOCUS_RING_OFFSET);
        await expect(button, `${theme}：${name}`).toHaveCSS(
          'outline-color',
          toCssRgb(colors.accent),
        );
      }

      // 取り込み中：押せない状態の文字と、進行表示の文字は、補足の色。枠と背景は、そのまま
      await startHeldImport(page, 0);
      const busy: readonly (readonly [string, Locator, string, string])[] = [
        ['進行表示の文字', ui.importProgress, 'color', toCssRgb(colors['text-sub'])],
        [
          '押せないツールバーの［取り込む］の文字',
          ui.importButton,
          'color',
          toCssRgb(colors['text-sub']),
        ],
        [
          '押せないツールバーの［取り込む］の枠',
          ui.importButton,
          'border-top-color',
          toCssRgb(colors.border),
        ],
        [
          '押せない案内の［取り込む］の文字',
          ui.emptyImportButton,
          'color',
          toCssRgb(colors['text-sub']),
        ],
        ['押せない案内の［取り込む］の背景', ui.emptyImportButton, 'background-color', TRANSPARENT],
      ];
      for (const [name, locator, property, value] of busy) {
        await expect(locator, `${theme}：${name}`).toHaveCSS(property, value);
      }
      // 値そのものの組み合わせ：補足の色は、ツールバーの背景（進行表示・ツールバーのボタン）にも、画面の背景（案内のボタン）にも、
      // 本文の文字のコントラスト（4.5:1）を満たす。押せない状態の文字は、axe の検査から外れる（aria-disabled）ので、ここで確かめる
      expect(
        contrastRatio(colors['text-sub'], colors.surface),
        `${theme}：ツールバー`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(colors['text-sub'], colors.bg), `${theme}：画面`).toBeGreaterThanOrEqual(
        4.5,
      );
    }
  });

  test('3 つのテーマで、axe のコントラスト違反が 0 件（0 冊の状態と、取り込み中の状態） @AC-33', async ({
    page,
  }) => {
    // 0 冊の状態で検査する文字：案内の文、ツールバーと案内の［取り込む］
    const textsWhenEmpty = 3;
    // 取り込み中の状態：進行表示と、カードの文字（書名・著者・進捗・代替表紙）。押せない［取り込む］は、検査から外れる
    const textsWhileImporting = 5;
    const check = async (label: string, minimum: number): Promise<void> => {
      const results = await new AxeBuilder({ page })
        .include(`[data-testid="${APP_UNDER_TEST}"]`)
        .withRules(['color-contrast'])
        .analyze();
      expect(results.violations, label).toStrictEqual([]);
      expect(results.incomplete, label).toStrictEqual([]);
      const checked =
        results.passes.find((rule) => rule.id === 'color-contrast')?.nodes.length ?? 0;
      expect(checked, `${label}：検査した文字の数`).toBeGreaterThanOrEqual(minimum);
    };

    for (const theme of THEMES) {
      await bootLibraryApp(page, { books: [], importable: IMPORTABLE, theme });
      await expect(libraryLocators(page).emptyImportButton).toBeVisible();
      await check(`${theme}：0 冊の状態`, textsWhenEmpty);

      await bootLibraryApp(page, { books: EXISTING, importable: IMPORTABLE, theme });
      await expect(libraryLocators(page).cards).toHaveCount(EXISTING.length);
      await startHeldImport(page, 0, 1);
      await check(`${theme}：取り込み中の状態`, textsWhileImporting);
    }
  });
});
