import { expect, type Page, test } from '@playwright/test';
import { parseHex, toCssRgb } from '../unit/support/contrast.ts';
import { THEME_COLORS, THEMES } from '../unit/support/theme-values.ts';
import {
  bootLibraryApp,
  type Box,
  boxOf,
  centerX,
  centerY,
  drag,
  type DragPayload,
  dropCalls,
  droppedFileName,
  droppedNames,
  expectRows,
  holdDrops,
  holdImports,
  holdPick,
  importCalls,
  importOutsideScreen,
  type LibraryBookSpec,
  type LibraryImportOutcomeSpec,
  libraryBookId,
  libraryLocators,
  noticeCodes,
  parseComputedColor,
  pickCalls,
  releaseDrop,
  releaseImport,
  releasePick,
  removeBookFromStore,
  setPick,
} from './support/library-app.ts';
import { APP_UNDER_TEST } from './support/reader-app.ts';

// ドロップの枠（M3-04b3。詳細設計§11.8「ドロップの枠」、UI設計書§3.1「S-01 のドロップの枠」・§9、テスト計画書§5.42）。
// アプリの殻（`mountApp`）を、メモリ用のポートで動かし、ファイルのドラッグのイベントを、画面の要素へ送って、枠の出入りと、
// ドロップで取り込まれることを確かめる。ドラッグのイベントの作り方と、ファイル選択・ドロップの結果は、足場
// （tests/ui/support/library-app.ts）が決める。画像比較は library-screen.vrt.spec.ts。
//
// あえてやらなかったこと：
// - 本物の OS のドラッグ。ブラウザは、ページの中から、本物のファイルのドラッグを作れない。ドラッグのイベントを、`DataTransfer` に
//   `File` を入れて作り、画面へ送る。ドロップされた `File` から、パスを取り出して識別子にする仕事は、実 Electron の試験
//   （tests/e2e/drop-import.spec.ts）が確かめる。
// - ドラッグ中のカーソルの形。OS が描く。アプリが決めた `dropEffect`（`copy`・`none`）の値で確かめる。
// - 画面の外（`document`）へのドラッグ。受け口を、画面の一番外の要素に置くか、`document` に置くかは、見た目の違いにならない
//   （画面が、ウインドウ全体を占めることを、1 件目の試験が確かめる）ので、置き場所を決めつける試験は書かない。

/** 画面は 1280×800（playwright.config.ts の ui プロジェクト）。 */
const VIEWPORT_WIDTH = 1280;
const VIEWPORT_HEIGHT = 800;
/** 点線の枠：ウインドウの縁からの距離、線の太さ、角の丸み（UI設計書§3.1）。 */
const FRAME_INSET = 12;
const FRAME_BORDER = '2px';
const FRAME_RADIUS = '8px';
/** 文言の入れ物：文字の大きさ・太さ、枠の太さ、角の丸み、内側の余白（縦・横）。 */
const MESSAGE_FONT_SIZE = '16px';
const MESSAGE_FONT_WEIGHT = '600';
const MESSAGE_BORDER = '1px';
const MESSAGE_RADIUS = '4px';
const MESSAGE_PADDING_Y = '12px';
const MESSAGE_PADDING_X = '24px';
/** 覆いの濃さ（`--color-bg` を、この割合で出す）。 */
const SCRIM_ALPHA = 0.7;
/** 位置と大きさの、許す誤差（px）。 */
const TOLERANCE = 1;
/** 枠の中の文言（UI設計書§3.1）。 */
const DROP_MESSAGE = 'ドロップして取り込む';
const DRM_MESSAGE = '取り込めません：DRMで保護されたEPUBは開けません';

/** 蔵書にある 2 冊（番号 0・1）。 */
const EXISTING: LibraryBookSpec[] = [
  {
    title: '吾輩は猫である',
    authors: ['夏目漱石'],
    progress: 0.35,
    lastOpenedAt: '2026-03-01T00:00:00.000Z',
  },
  { title: '坊っちゃん', authors: ['夏目漱石'], progress: null },
];

/** 表紙の画像のある 1 冊（番号 0）と、表紙のない 1 冊（番号 1）。 */
const COVERED: LibraryBookSpec[] = [
  { title: '吾輩は猫である', authors: ['夏目漱石'], progress: 0.35, cover: 'image' },
  { title: '坊っちゃん', authors: ['夏目漱石'], progress: null },
];

/** 5 冊の蔵書（枠が、一覧の上に出る）。 */
const SHELF: LibraryBookSpec[] = [
  ...EXISTING,
  { title: '走れメロス', authors: ['太宰治'], progress: 0.8 },
  { title: '雪国', authors: ['川端康成'], progress: null },
  { title: '羅生門', authors: ['芥川龍之介'], progress: 1 },
];

/** ドロップで取り込める本（ファイルの番号 0・1）。蔵書の続きの番号（2・3）が付くので、ファイル名は `2.epub`・`3.epub`。 */
const IMPORTABLE: LibraryBookSpec[] = [
  { title: '山月記', authors: ['中島敦'], progress: null },
  { title: '舞姫', authors: ['森鷗外'], progress: null },
];

/** 取り込める本でない結果（ファイルの番号 2・3）：すでにある本（蔵書の 0 番と同じ）と、DRM で取り込めない本。 */
const OTHERS: LibraryImportOutcomeSpec[] = [
  { status: 'duplicate', fileName: 'neko-copy.epub', ofBook: 0 },
  { status: 'rejected', fileName: 'protected.epub', reason: 'DRM' },
];

/** ファイル `indices`（番号は、取り込める本・その他の結果の順に、続けて数える）を運ぶドラッグ。 */
const files = (...indices: number[]): DragPayload => ({ kind: 'files', indices });
const TEXT: DragPayload = { kind: 'text' };
const LINK: DragPayload = { kind: 'link' };
/** 種類は「ファイル」だが、ファイルは 0 件。 */
const EMPTY_FILES: DragPayload = { kind: 'empty-files' };

/** ドラッグを送る、子の部品。 */
const COVER = { selector: '[data-testid="book-card-cover"]' };
const TOOLBAR = { selector: '[data-testid="library-toolbar"]' };
const IMPORT_BUTTON = { selector: '[data-testid="import-button"]' };
const READER_SCREEN = { selector: '[data-testid="reader-screen"]' };
const cardOf = (index: number): { selector: string } => ({
  selector: `[data-book-id="${libraryBookId(index)}"]`,
});

/** 位置と大きさが、期待と、誤差の範囲で合う。 */
function expectBox(actual: Box, expected: Box, label: string): void {
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    expect(
      Math.abs(actual[key] - expected[key]),
      `${label}：${key}（実際 ${String(actual[key])}、期待 ${String(expected[key])}）`,
    ).toBeLessThanOrEqual(TOLERANCE);
  }
}

/** ファイル選択で、取り込める本（ファイルの番号）を選ばせて、［取り込む］を押し、結果（D-01）が開くまで待つ。 */
async function importWithMouse(page: Page, ...indices: number[]): Promise<void> {
  const ui = libraryLocators(page);
  await setPick(page, { kind: 'sources', indices });
  await ui.importButton.click();
  await expect(ui.importResult).toBeVisible();
}

test.describe('ドロップの枠（M3-04b3）', () => {
  test.use({ viewport: { width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT } });

  test('ファイルのドラッグが画面に入ると、枠と「ドロップして取り込む」が出て、画面から出ると消える。画面は、ウインドウ全体を占める（5 冊の蔵書と、0 冊の蔵書） @AC-01', async ({
    page,
  }) => {
    for (const books of [SHELF, []]) {
      const where = `${String(books.length)} 冊`;
      await bootLibraryApp(page, { books });
      const ui = libraryLocators(page);

      // どこにドロップしても、画面の受け口に届くように、画面が、ウインドウ全体を占める
      expectBox(
        await boxOf(ui.screen),
        { x: 0, y: 0, width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT },
        `${where}：画面`,
      );

      await expect(ui.dropZone, `${where}：ドラッグの前は、枠がない`).toHaveCount(0);
      await drag(page, 'dragenter', files(0));
      await expect(ui.dropZone, `${where}：入ると、枠が出る`).toBeVisible();
      await expect(ui.dropZoneMessage, `${where}：文言`).toHaveText(DROP_MESSAGE);
      await drag(page, 'dragleave', files(0));
      await expect(ui.dropZone, `${where}：出ると、枠が消える`).toHaveCount(0);
    }
  });

  test('枠の見た目：覆いはウインドウ全体、点線の枠は縁から 12px 内側、文言は枠の中央。3 つのテーマで、そのテーマの色と寸法になる @AC-33', async ({
    page,
  }) => {
    for (const theme of THEMES) {
      const colors = THEME_COLORS[theme];
      await bootLibraryApp(page, { books: SHELF, theme });
      const ui = libraryLocators(page);
      await drag(page, 'dragenter', files(0));
      await expect(ui.dropZone, theme).toBeVisible();

      // 覆い：ウインドウ全体に固定。マウスにも読み上げにも関わらない。色は、`--color-bg` を 70% に薄めた色
      await expect(ui.dropZone, `${theme}：覆いは画面に固定`).toHaveCSS('position', 'fixed');
      await expect(ui.dropZone, `${theme}：覆いの相手`).toHaveAttribute('aria-hidden', 'true');
      expectBox(
        await boxOf(ui.dropZone),
        { x: 0, y: 0, width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT },
        `${theme}：覆い`,
      );
      const scrim = parseComputedColor(
        await ui.dropZone.evaluate((element) => getComputedStyle(element).backgroundColor),
      );
      expect(scrim.rgb, `${theme}：覆いの色`).toStrictEqual([...parseHex(colors.bg)]);
      expect(scrim.alpha, `${theme}：覆いの濃さ`).toBeCloseTo(SCRIM_ALPHA, 2);
      // マウスの相手にならない：覆いも、点線の枠も、文言も（後ろの部品へのドラッグの出入りが、そのまま届く）
      for (const [name, part] of [
        ['覆い', ui.dropZone],
        ['点線の枠', ui.dropZoneFrame],
        ['文言', ui.dropZoneMessage],
      ] as const) {
        await expect(part, `${theme}：${name}はマウスの相手にならない`).toHaveCSS(
          'pointer-events',
          'none',
        );
      }

      // 点線の枠：縁から 12px 内側。4 辺とも 2px の点線（アクセントの色）、4 つの角は 8px
      const frame = await boxOf(ui.dropZoneFrame);
      expectBox(
        frame,
        {
          x: FRAME_INSET,
          y: FRAME_INSET,
          width: VIEWPORT_WIDTH - 2 * FRAME_INSET,
          height: VIEWPORT_HEIGHT - 2 * FRAME_INSET,
        },
        `${theme}：点線の枠`,
      );
      for (const side of ['top', 'right', 'bottom', 'left']) {
        await expect(ui.dropZoneFrame, `${theme}：${side} の線の種類`).toHaveCSS(
          `border-${side}-style`,
          'dashed',
        );
        await expect(ui.dropZoneFrame, `${theme}：${side} の線の太さ`).toHaveCSS(
          `border-${side}-width`,
          FRAME_BORDER,
        );
        await expect(ui.dropZoneFrame, `${theme}：${side} の線の色`).toHaveCSS(
          `border-${side}-color`,
          toCssRgb(colors.accent),
        );
      }
      for (const corner of ['top-left', 'top-right', 'bottom-right', 'bottom-left']) {
        await expect(ui.dropZoneFrame, `${theme}：${corner} の角`).toHaveCSS(
          `border-${corner}-radius`,
          FRAME_RADIUS,
        );
      }

      // 文言：枠の中央。16px・太さ 600、文字は `--color-text`、入れ物は `--color-surface` に 1px の `--color-border`、角 4px、余白 12px 24px
      const message = await boxOf(ui.dropZoneMessage);
      expect(
        Math.abs(centerX(message) - centerX(frame)),
        `${theme}：文言は、枠の左右の中央`,
      ).toBeLessThanOrEqual(TOLERANCE);
      expect(
        Math.abs(centerY(message) - centerY(frame)),
        `${theme}：文言は、枠の上下の中央`,
      ).toBeLessThanOrEqual(TOLERANCE);
      const checks: readonly (readonly [string, string, string])[] = [
        ['文字の大きさ', 'font-size', MESSAGE_FONT_SIZE],
        ['文字の太さ', 'font-weight', MESSAGE_FONT_WEIGHT],
        ['文字の色', 'color', toCssRgb(colors.text)],
        ['背景', 'background-color', toCssRgb(colors.surface)],
        ['枠の線の種類', 'border-top-style', 'solid'],
        ['枠の線の太さ', 'border-top-width', MESSAGE_BORDER],
        ['枠の線の色', 'border-top-color', toCssRgb(colors.border)],
        ['角の丸み', 'border-top-left-radius', MESSAGE_RADIUS],
        ['上の余白', 'padding-top', MESSAGE_PADDING_Y],
        ['下の余白', 'padding-bottom', MESSAGE_PADDING_Y],
        ['左の余白', 'padding-left', MESSAGE_PADDING_X],
        ['右の余白', 'padding-right', MESSAGE_PADDING_X],
      ];
      for (const [name, property, value] of checks) {
        await expect(ui.dropZoneMessage, `${theme}：文言の${name}`).toHaveCSS(property, value);
      }
    }
  });

  test('ドラッグが、子の部品へ入り、親から出る（入れ子の出入り）間は、枠は出たまま。いちばん奥の部品から出ると消える @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SHELF });
    const ui = libraryLocators(page);

    await drag(page, 'dragenter', files(0));
    await expect(ui.dropZone).toBeVisible();

    // 画面 → ツールバー：ブラウザは、先に子の `dragenter`、あとに親の `dragleave` を送る
    await drag(page, 'dragenter', files(0), TOOLBAR);
    await drag(page, 'dragleave', files(0));
    await expect(ui.dropZone, '画面から、ツールバーへ入っても、枠は出たまま').toHaveCount(1);

    // ツールバー → ［取り込む］
    await drag(page, 'dragenter', files(0), IMPORT_BUTTON);
    await drag(page, 'dragleave', files(0), TOOLBAR);
    await expect(ui.dropZone, 'ツールバーから、［取り込む］へ入っても、枠は出たまま').toHaveCount(
      1,
    );

    // ［取り込む］から、ウインドウの外へ
    await drag(page, 'dragleave', files(0), IMPORT_BUTTON);
    await expect(ui.dropZone, 'いちばん奥の部品から出ると、枠が消える').toHaveCount(0);
  });

  test('ドラッグの途中で、入っていた部品が画面から消えて、その部品の dragleave が届かなくても、画面から出ると、枠は消える @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SHELF });
    const ui = libraryLocators(page);

    await drag(page, 'dragenter', files(0));
    await drag(page, 'dragenter', files(0), cardOf(0));
    await expect(ui.dropZone).toHaveCount(1);

    // カードが、一覧から消える（そのカードの `dragleave` は、届かない）
    await removeBookFromStore(page, 0);
    await expect(ui.cards).toHaveCount(SHELF.length - 1);
    await expect(ui.dropZone, 'カードが消えても、画面の中にいる間は、枠は出たまま').toHaveCount(1);

    await drag(page, 'dragleave', files(0));
    await expect(
      ui.dropZone,
      '画面から出ると、枠は消える（出入りの数え違いで、残らない）',
    ).toHaveCount(0);
  });

  test('ファイル以外（文字列・リンク）のドラッグには、枠が出ず、既定の動きも止めず、ドロップしても取り込まない @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: EXISTING, importable: IMPORTABLE });
    const ui = libraryLocators(page);

    for (const [name, payload] of [
      ['文字列', TEXT],
      ['リンク', LINK],
    ] as const) {
      const entered = await drag(page, 'dragenter', payload);
      await expect(ui.dropZone, `${name}：入っても、枠は出ない`).toHaveCount(0);
      const over = await drag(page, 'dragover', payload);
      await expect(ui.dropZone, `${name}：上にいても、枠は出ない`).toHaveCount(0);
      const dropped = await drag(page, 'drop', payload);

      // ブラウザの既定の動きに任せる（アプリが「受ける」と答えない）
      expect(entered.defaultPrevented, `${name}：dragenter の既定の動き`).toBe(false);
      expect(over.defaultPrevented, `${name}：dragover の既定の動き`).toBe(false);
      expect(over.dropEffect, `${name}：カーソルの動きは、決めない`).toBeNull();
      expect(dropped.defaultPrevented, `${name}：drop の既定の動き`).toBe(false);
      expect(await dropCalls(page), `${name}：取り込みの窓口を呼ばない`).toBe(0);
      await expect(ui.importResult, `${name}：結果は出ない`).toHaveCount(0);
      expect(await noticeCodes(page), `${name}：通知は出ない`).toStrictEqual([]);
    }
  });

  test('ファイルをドロップすると、既定の動きを止めて、落とした順に取り込み、結果（D-01）に取り込めた・すでにある・取り込めない（DRM）が並び、枠は消える @AC-01 @AC-03', async ({
    page,
  }) => {
    await bootLibraryApp(page, {
      books: EXISTING,
      importable: IMPORTABLE,
      importOutcomes: OTHERS,
    });
    const ui = libraryLocators(page);
    await expect(ui.cards).toHaveCount(EXISTING.length);

    await drag(page, 'dragenter', files(0, 1, 2, 3));
    await expect(ui.dropZone).toBeVisible();
    const over = await drag(page, 'dragover', files(0, 1, 2, 3));
    expect(over.defaultPrevented, 'dragover：ブラウザの既定の動き（ファイルを開く）を止める').toBe(
      true,
    );
    expect(over.dropEffect, 'dragover：カーソルは「コピー」').toBe('copy');
    const dropped = await drag(page, 'drop', files(0, 1, 2, 3));
    expect(dropped.defaultPrevented, 'drop：ブラウザの既定の動き（ファイルを開く）を止める').toBe(
      true,
    );

    await expect(ui.dropZone, '離すと、枠が消える').toHaveCount(0);
    await expect(ui.importResult).toBeVisible();
    // 窓口に渡ったファイルは、落とした 4 つが、落とした順
    expect(await droppedNames(page)).toStrictEqual([[0, 1, 2, 3].map(droppedFileName)]);
    await expectRows(ui, [
      { fileName: '2.epub', message: '追加しました', status: 'imported' },
      { fileName: '3.epub', message: '追加しました', status: 'imported' },
      { fileName: 'neko-copy.epub', message: 'すでに蔵書にあります', status: 'duplicate' },
      { fileName: 'protected.epub', message: DRM_MESSAGE, status: 'rejected', reason: 'DRM' },
    ]);
    // 蔵書は、取り込めた 2 冊だけ増える
    await expect(ui.cards).toHaveCount(EXISTING.length + 2);
    expect(await noticeCodes(page)).toStrictEqual([]);
  });

  test('取り込みが続いている間は、ファイルのドラッグに、枠が出ず、カーソルは「落とせない」で、ドロップしても受けない（通知も出ない） @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: EXISTING, importable: IMPORTABLE });
    const ui = libraryLocators(page);

    // 画面の外から取り込みを始めて、1 冊目で止めておく
    await holdImports(page, true);
    await importOutsideScreen(page, 0);
    await expect(ui.importProgress).toBeVisible();
    await expect.poll(() => importCalls(page)).toBe(1);

    await drag(page, 'dragenter', files(1));
    await expect(ui.dropZone, '取り込み中は、枠が出ない').toHaveCount(0);
    const over = await drag(page, 'dragover', files(1));
    expect(over.dropEffect, 'カーソルは「落とせない」').toBe('none');
    expect(over.defaultPrevented, 'ブラウザの既定の動き（ファイルを開く）は止める').toBe(true);
    const dropped = await drag(page, 'drop', files(1));
    expect(dropped.defaultPrevented, 'drop：ブラウザの既定の動きは止める').toBe(true);
    expect(await dropCalls(page), '取り込みの窓口を呼ばない').toBe(0);
    expect(await importCalls(page), '2 つ目の取り込みは始まらない').toBe(1);
    expect(await noticeCodes(page), '「取り込み中」の通知も出さない').toStrictEqual([]);

    // 続いていた取り込みが終わると、結果は、その 1 冊だけ（ドロップしたファイルは、混ざらない）
    await releaseImport(page);
    await expectRows(ui, [{ fileName: '2.epub', message: '追加しました', status: 'imported' }]);
    expect(await droppedNames(page)).toStrictEqual([]);
  });

  test('取り込み結果（D-01）を開いている間は、枠が出ず、ドロップを受けない。閉じると、また受けられて、取り込める @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: EXISTING, importable: IMPORTABLE });
    const ui = libraryLocators(page);
    await importWithMouse(page, 0);
    await expectRows(ui, [{ fileName: '2.epub', message: '追加しました', status: 'imported' }]);

    await drag(page, 'dragenter', files(1));
    await expect(ui.dropZone, '結果を開いている間は、枠が出ない').toHaveCount(0);
    const over = await drag(page, 'dragover', files(1));
    expect(over.dropEffect, 'カーソルは「落とせない」').toBe('none');
    expect(over.defaultPrevented, 'ブラウザの既定の動きは止める').toBe(true);
    const dropped = await drag(page, 'drop', files(1));
    expect(dropped.defaultPrevented, 'drop：ブラウザの既定の動きは止める').toBe(true);
    expect(await dropCalls(page), '取り込みの窓口を呼ばない').toBe(0);
    expect(await noticeCodes(page), '通知も出さない').toStrictEqual([]);
    // 開いている結果は、そのまま（1 行のまま）
    await expectRows(ui, [{ fileName: '2.epub', message: '追加しました', status: 'imported' }]);

    // 閉じると、受けられる
    await ui.importResultClose.click();
    await expect(ui.importResult).toHaveCount(0);
    await drag(page, 'dragenter', files(1));
    await expect(ui.dropZone, '閉じたあとは、枠が出る').toBeVisible();
    await drag(page, 'drop', files(1));
    await expectRows(ui, [{ fileName: '3.epub', message: '追加しました', status: 'imported' }]);
    await expect(ui.cards).toHaveCount(EXISTING.length + 2);
  });

  test('ファイル選択のダイアログを開いている間は、ドロップを受けない（ダイアログで選んだ本だけが取り込まれる） @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: EXISTING, importable: IMPORTABLE });
    const ui = libraryLocators(page);
    await setPick(page, { kind: 'sources', indices: [0] });
    await holdPick(page, true);
    await ui.importButton.click();
    await expect.poll(() => pickCalls(page), { message: 'ファイル選択が開いた' }).toBe(1);

    await drag(page, 'dragenter', files(1));
    await expect(ui.dropZone, 'ダイアログを開いている間は、枠が出ない').toHaveCount(0);
    const dropped = await drag(page, 'drop', files(1));
    expect(dropped.defaultPrevented, 'ブラウザの既定の動きは止める').toBe(true);
    expect(await dropCalls(page), '取り込みの窓口を呼ばない').toBe(0);
    expect(await noticeCodes(page), '通知も出さない').toStrictEqual([]);

    await releasePick(page);
    await expectRows(ui, [{ fileName: '2.epub', message: '追加しました', status: 'imported' }]);
  });

  test('ドロップを受け取っている間（ファイルを識別子に変える呼び出しが続いている間）は、2 つ目のドロップを受けない @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: EXISTING, importable: IMPORTABLE });
    const ui = libraryLocators(page);
    await holdDrops(page, true);

    await drag(page, 'dragenter', files(0));
    await expect(ui.dropZone).toBeVisible();
    await drag(page, 'drop', files(0));
    await expect(ui.dropZone, '離すと、枠が消える').toHaveCount(0);
    await expect.poll(() => dropCalls(page), { message: '1 つ目のドロップを受け取った' }).toBe(1);

    await drag(page, 'dragenter', files(1));
    await expect(ui.dropZone, '受け取っている間は、枠が出ない').toHaveCount(0);
    const dropped = await drag(page, 'drop', files(1));
    expect(dropped.defaultPrevented, 'ブラウザの既定の動きは止める').toBe(true);
    expect(await dropCalls(page), '2 つ目は、受け取らない').toBe(1);
    expect(await noticeCodes(page), '通知も出さない').toStrictEqual([]);

    await releaseDrop(page);
    await expectRows(ui, [{ fileName: '2.epub', message: '追加しました', status: 'imported' }]);
    expect(await droppedNames(page)).toStrictEqual([[droppedFileName(0)]]);

    // 終われば、また受ける（受け取っている間の印が、戻る）
    await holdDrops(page, false);
    await ui.importResultClose.click();
    await expect(ui.importResult).toHaveCount(0);
    await drag(page, 'dragenter', files(1));
    await expect(ui.dropZone, '終われば、枠が出る').toBeVisible();
    await drag(page, 'drop', files(1));
    await expectRows(ui, [{ fileName: '3.epub', message: '追加しました', status: 'imported' }]);
  });

  test('画面の中のドラッグ（表紙の画像をつかむ）は、始めさせない：dragstart の既定の動きを止める。ほかの要素から始まるドラッグは、止めない @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: COVERED });
    const ui = libraryLocators(page);
    await expect(ui.cards).toHaveCount(COVERED.length);
    await expect(ui.cardOfBook(0).getByTestId('book-card-cover')).toBeVisible();

    // 表紙の画像のドラッグは、画像のファイル（`Files`）を運ぶことがある。ファイルのドラッグと、見分けられない
    const cover = await drag(page, 'dragstart', files(0), COVER);
    expect(cover.defaultPrevented, '表紙の画像のドラッグは、始めさせない').toBe(true);
    const card = await drag(page, 'dragstart', TEXT, cardOf(1));
    expect(card.defaultPrevented, 'カードからのドラッグも、始めさせない').toBe(true);
    await expect(ui.dropZone).toHaveCount(0);
    expect(await dropCalls(page), '取り込みの窓口を呼ばない').toBe(0);
  });

  test('種類は「ファイル」でも、ファイルが 0 件のドロップは、窓口に渡さず、結果も出さない（枠は消える） @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: EXISTING, importable: IMPORTABLE });
    const ui = libraryLocators(page);

    await drag(page, 'dragenter', EMPTY_FILES, TOOLBAR);
    await expect(ui.dropZone, '種類が「ファイル」なら、中身が見えなくても、枠が出る').toBeVisible();
    const dropped = await drag(page, 'drop', EMPTY_FILES, TOOLBAR);
    expect(dropped.defaultPrevented, 'ブラウザの既定の動きは止める').toBe(true);
    await expect(ui.dropZone, '離すと、枠が消える').toHaveCount(0);
    expect(await dropCalls(page), '窓口に渡さない').toBe(0);
    await expect(ui.importResult).toHaveCount(0);
    expect(await noticeCodes(page)).toStrictEqual([]);

    // 離したあとは、入っていた部品の記録も消える：次のドラッグが、画面を出れば、枠は消える
    await drag(page, 'dragenter', files(0));
    await expect(ui.dropZone).toBeVisible();
    await drag(page, 'dragleave', files(0));
    await expect(ui.dropZone, '前のドロップの相手が、残っていない').toHaveCount(0);
  });

  test('読書の画面（S-02）には、ドロップの枠も受け口もない：ファイルのドラッグに、枠が出ず、既定の動きも止めない @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SHELF, importable: IMPORTABLE });
    const ui = libraryLocators(page);
    const reader = page.getByTestId(APP_UNDER_TEST).getByTestId('reader-screen');
    await ui.cardOfBook(0).click();
    await expect(reader).toBeVisible();
    await expect(ui.screen, '蔵書の画面は、外れている').toHaveCount(0);

    const entered = await drag(page, 'dragenter', files(0), READER_SCREEN);
    const over = await drag(page, 'dragover', files(0), READER_SCREEN);
    const dropped = await drag(page, 'drop', files(0), READER_SCREEN);

    await expect(ui.dropZone).toHaveCount(0);
    expect(entered.defaultPrevented, 'dragenter の既定の動き').toBe(false);
    expect(over.defaultPrevented, 'dragover の既定の動き').toBe(false);
    expect(dropped.defaultPrevented, 'drop の既定の動き').toBe(false);
    expect(await dropCalls(page), '取り込みの窓口を呼ばない').toBe(0);
  });
});
