import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { parseHex, toCssRgb } from '../unit/support/contrast.ts';
import { THEME_COLORS, THEMES } from '../unit/support/theme-values.ts';
import type { ImportOutcome, ImportRejectReason } from '../../src/shared/types/import.ts';
import {
  boxOf,
  bootLibraryApp,
  centerX,
  centerY,
  failImportAt,
  type LibraryBookSpec,
  type LibraryImportOutcomeSpec,
  type LibraryLocators,
  libraryLocators,
  noticeCodes,
  pickCalls,
  pressUntilPicked,
  removeBookFromStore,
  resultRowParts,
  setPick,
  stubDismissImportResult,
} from './support/library-app.ts';
import { APP_UNDER_TEST } from './support/reader-app.ts';

// 取り込み結果（D-01）（M3-04b2。詳細設計§11.8、UI設計書§3.5「D-01 取り込み結果の作り」・§6.4・§8、テスト計画書§5.38）。
// アプリの殻（`mountApp`）を、メモリ用のポートで動かし、取り込みが終わったあとの結果のダイアログを確かめる。ファイル選択の結果と、
// 取り込める本・すでにある本・取り込めない本の結果は、足場（tests/ui/support/library-app.ts）が決める。画像比較は
// library-screen.vrt.spec.ts。
//
// あえてやらなかったこと：
// - 取り込めない理由が、実際の取り込み（main）で、10 種類のそれぞれになること。M2 のコンポーネントテスト（MT・EC）が確かめた。
//   ここは、取り込みの結果を受けた画面が、ファイルごとに、正しく並べること。
// - 文言を、製品の表（messages.ts）から読んで、期待値にすること。表と画面のつなぎ違いを、見逃す。期待する文言は、UI設計書§8 の
//   とおりに、ここに書き写す（表そのものの突き合わせは、tests/unit/ui-import-result-messages.test.ts）。
// - ドロップ（M3-04b3）の間に D-01 が開いているときの扱い。ドロップの枠が決める。
// - 実 Electron で、ダイアログから取り込んだ結果が出ること（M3-04c の E2E）。

/** 画面は 1280×800（playwright.config.ts の ui プロジェクト）。 */
const VIEWPORT_WIDTH = 1280;
const VIEWPORT_HEIGHT = 800;
/** ダイアログの幅の上限、枠、内側の余白、ウインドウの端からの余白（UI設計書§3.5）。 */
const DIALOG_WIDTH = 480;
const DIALOG_BORDER = 1;
const DIALOG_PADDING = 16;
const DIALOG_MARGIN = 24;
/** 見出しと並びの間、行と行の間、行の中のファイル名と結果の間、並びと［閉じる］の間。 */
const TITLE_GAP = 12;
const ROW_GAP = 8;
const NAME_STATUS_GAP = 2;
const FOOTER_GAP = 16;
const FOCUS_RING_WIDTH = '2px';
/** 後ろの覆いの濃さ（`--color-bg` を、この割合で出す）。 */
const BACKDROP_ALPHA = 0.7;
/** 位置と大きさの、許す誤差（px）。 */
const TOLERANCE = 1;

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

/** 取り込める本（`setPick` の番号 0・1）。蔵書の続きの番号（2・3）が付くので、ファイル名は `2.epub`・`3.epub`。 */
const IMPORTABLE: LibraryBookSpec[] = [
  { title: '走れメロス', authors: ['太宰治'], progress: null },
  { title: '雪国', authors: ['川端康成'], progress: null },
];

/** UI設計書§8 の表のとおり。取り込めなかった理由 10 種類と、その文言。 */
const REJECTS: readonly (readonly [ImportRejectReason, string])[] = [
  ['NOT_EPUB', 'EPUBファイルではありません'],
  ['CORRUPT', 'EPUBが壊れているか、構造を読み取れません'],
  ['UNSUPPORTED_VERSION', '対応していない版のEPUBです（EPUB 3だけに対応しています）'],
  ['INVALID_VERSION', 'EPUBの版の指定が正しくありません'],
  ['FIXED_LAYOUT', '固定レイアウトのEPUBには対応していません'],
  ['DRM', 'DRMで保護されたEPUBは開けません'],
  ['UNKNOWN_PROTECTION', '対応していない方法で保護されたEPUBです'],
  ['TOO_LARGE', 'ファイルが大きすぎます'],
  ['DISK_FULL', 'ディスクの空き容量が足りません'],
  ['PERMISSION_DENIED', 'ファイルを読み書きする権限がありません'],
];
const DRM_MESSAGE = '取り込めません：DRMで保護されたEPUBは開けません';

/** 取り込める本の次の番号から、`count` 件の `setPick` の番号。 */
function outcomeIndices(count: number): number[] {
  return Array.from({ length: count }, (_, offset) => IMPORTABLE.length + offset);
}

/** 3 つの結果が並ぶ組み合わせ：取り込めた（0）、すでにある（2）、DRM で取り込めない（3）。 */
const MIXED: LibraryImportOutcomeSpec[] = [
  { status: 'duplicate', fileName: 'neko-copy.epub', ofBook: 0 },
  { status: 'rejected', fileName: 'protected.epub', reason: 'DRM' },
];
const MIXED_PICK = [0, 2, 3];

/** ファイル選択で、本（`importable`、`importOutcomes` の順に数えた番号）を選ぶ。 */
function choose(page: Page, ...indices: number[]): Promise<void> {
  return setPick(page, { kind: 'sources', indices });
}

/** `count` 件の、すでにある本の結果（取り込んでも、蔵書は変わらない）。ファイル名は `copy-<番号>.epub`。 */
function duplicates(count: number): LibraryImportOutcomeSpec[] {
  return Array.from({ length: count }, (_, k) => ({
    status: 'duplicate' as const,
    fileName: `copy-${String(k)}.epub`,
    ofBook: 0,
  }));
}

/** 並んだ行の、ファイル名・結果の文言・`data-status`・`data-reject-reason` を確かめる。 */
interface ExpectedRow {
  fileName: string;
  message: string;
  status: ImportOutcome['status'];
  reason?: ImportRejectReason;
}

async function expectRows(ui: LibraryLocators, expected: readonly ExpectedRow[]): Promise<void> {
  await expect(ui.importResultRows).toHaveCount(expected.length);
  for (const [index, row] of expected.entries()) {
    const locator = ui.importResultRows.nth(index);
    const parts = resultRowParts(locator);
    await expect(parts.name, `${String(index)} 行目のファイル名`).toHaveText(row.fileName);
    await expect(parts.status, `${String(index)} 行目の結果`).toHaveText(row.message);
    await expect(locator, `${String(index)} 行目の data-status`).toHaveAttribute(
      'data-status',
      row.status,
    );
    if (row.reason === undefined) {
      await expect(locator, `${String(index)} 行目の data-reject-reason`).not.toHaveAttribute(
        'data-reject-reason',
      );
    } else {
      await expect(locator, `${String(index)} 行目の data-reject-reason`).toHaveAttribute(
        'data-reject-reason',
        row.reason,
      );
    }
  }
}

/** ツールバーの［取り込む］を、マウスで押して、結果（D-01）が開くまで待つ。 */
async function importWithMouse(page: Page, ...indices: number[]): Promise<void> {
  const ui = libraryLocators(page);
  await choose(page, ...indices);
  await ui.importButton.click();
  await expect(ui.importResult).toBeVisible();
}

/** いまフォーカスのある要素が、ダイアログの中か、ページの外（`body`）か、後ろの画面（外）か。 */
function focusPlace(page: Page): Promise<string> {
  return page.evaluate(() => {
    const active = document.activeElement;
    if (active === null || active === document.body) return 'body';
    if (active.closest('[data-testid="import-result"]') !== null) return 'ダイアログの中';
    return `外：${active.getAttribute('data-testid') ?? active.tagName}`;
  });
}

/** `rgba(r, g, b, a)` か `color(srgb r g b / a)` の計算済みの色を、0〜255 の 3 つと、アルファに分ける。 */
function parseComputedColor(value: string): { rgb: number[]; alpha: number } {
  const srgb = /^color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)$/.exec(value);
  if (srgb !== null) {
    return {
      rgb: [srgb[1], srgb[2], srgb[3]].map((channel) => Math.round(Number(channel) * 255)),
      alpha: srgb[4] === undefined ? 1 : Number(srgb[4]),
    };
  }
  const legacy = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(value);
  if (legacy !== null) {
    return {
      rgb: [legacy[1], legacy[2], legacy[3]].map(Number),
      alpha: legacy[4] === undefined ? 1 : Number(legacy[4]),
    };
  }
  throw new Error(`読めない色の形：${value}`);
}

test.describe('取り込み結果（D-01）（M3-04b2）', () => {
  test.use({ viewport: { width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT } });

  test('1 冊取り込むと、結果が開く：見出し「取り込み結果」・1 行（ファイル名と「追加しました」）・［閉じる］。取り込んだ本は、後ろの一覧に出ている @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: EXISTING, importable: IMPORTABLE });
    const ui = libraryLocators(page);
    await expect(ui.cards).toHaveCount(EXISTING.length);
    await expect(ui.importResult, '取り込む前は、ない').toHaveCount(0);

    await importWithMouse(page, 0);

    await expect(ui.importResult).toHaveJSProperty('open', true);
    await expect(ui.importResult).toHaveRole('dialog');
    await expect(ui.importResult).toHaveAccessibleName('取り込み結果');
    await expect(ui.importResultTitle).toHaveText('取り込み結果');
    await expect(ui.importResultTitle).toHaveRole('heading');
    await expect(ui.importResultList).toHaveRole('list');
    await expect(ui.importResultRows.first()).toHaveRole('listitem');
    await expectRows(ui, [{ fileName: '2.epub', message: '追加しました', status: 'imported' }]);
    await expect(ui.importResultClose).toHaveText('閉じる');
    await expect(ui.importResultClose).toBeFocused();
    await expect(ui.cards).toHaveCount(EXISTING.length + 1);
    await expect(ui.cardOfBook(2)).toBeVisible();
  });

  test('取り込めた・すでにある・取り込めない（DRM）の 3 つは、取り込んだ順に並び、行の種類・理由・文言が、UI設計書のとおり @AC-01 @AC-03', async ({
    page,
  }) => {
    await bootLibraryApp(page, {
      books: EXISTING,
      importable: IMPORTABLE,
      importOutcomes: MIXED,
    });
    const ui = libraryLocators(page);

    await importWithMouse(page, ...MIXED_PICK);

    await expectRows(ui, [
      { fileName: '2.epub', message: '追加しました', status: 'imported' },
      { fileName: 'neko-copy.epub', message: 'すでに蔵書にあります', status: 'duplicate' },
      { fileName: 'protected.epub', message: DRM_MESSAGE, status: 'rejected', reason: 'DRM' },
    ]);
    // 蔵書は、取り込めた 1 冊だけ増える
    await expect(ui.cards).toHaveCount(EXISTING.length + 1);
  });

  test('ファイルを選ばなかったとき（取り消し）は、開かない。2 冊目の取り込みが失敗して止まったときは、1 冊目の結果が開き、失敗の通知（IO）も 1 件出る @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: EXISTING, importable: IMPORTABLE });
    const ui = libraryLocators(page);
    await expect(ui.cards).toHaveCount(EXISTING.length);

    // 取り消し（初めの結果）。次の押下でファイル選択がまた開けた（前の操作が終わった）あとも、開いていない
    await pressUntilPicked(page, ui.importButton, 2);
    await expect(ui.importResult).toHaveCount(0);
    expect(await noticeCodes(page)).toStrictEqual([]);

    // 2 冊を選び、2 冊目（`importBooks` の 2 回目）が失敗する
    await choose(page, 0, 1);
    await failImportAt(page, 2, { code: 'IO' });
    await pressUntilPicked(page, ui.importButton, 3);
    await expect(ui.importResult).toBeVisible();
    await expectRows(ui, [{ fileName: '2.epub', message: '追加しました', status: 'imported' }]);
    expect(await noticeCodes(page)).toStrictEqual(['IO']);
    await expect(ui.cards).toHaveCount(EXISTING.length + 1);
  });

  test('取り込めない理由の 10 種類が、UI設計書§8 の文言で並び、閉じたあと、次の取り込める本が、また取り込める @AC-03', async ({
    page,
  }) => {
    await bootLibraryApp(page, {
      books: EXISTING,
      importable: IMPORTABLE,
      importOutcomes: REJECTS.map(([reason]) => ({
        status: 'rejected' as const,
        fileName: `${reason.toLowerCase()}.epub`,
        reason,
      })),
    });
    const ui = libraryLocators(page);

    await importWithMouse(page, ...outcomeIndices(REJECTS.length));

    await expectRows(
      ui,
      REJECTS.map(([reason, message]) => ({
        fileName: `${reason.toLowerCase()}.epub`,
        message: `取り込めません：${message}`,
        status: 'rejected' as const,
        reason,
      })),
    );
    await expect(ui.cards, '取り込めなかった本は、蔵書に入らない').toHaveCount(EXISTING.length);

    // 閉じて、次の取り込める本（`importable` の 0 番）を取り込む
    await ui.importResultClose.click();
    await expect(ui.importResult).toHaveCount(0);
    await choose(page, 0);
    await pressUntilPicked(page, ui.importButton, 2);
    await expect(ui.importResult).toBeVisible();
    await expectRows(ui, [{ fileName: '2.epub', message: '追加しました', status: 'imported' }]);
    await expect(ui.cards).toHaveCount(EXISTING.length + 1);
  });

  test('［閉じる］のクリック・Enter・Space・Esc のどれでも閉じ、フォーカスは、押した［取り込む］に戻る。続けて取り込むと、新しい結果だけが並ぶ @AC-33', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: EXISTING, importOutcomes: duplicates(4) });
    const ui = libraryLocators(page);
    const closers: readonly (readonly [string, () => Promise<void>])[] = [
      ['クリック', () => ui.importResultClose.click()],
      ['Enter', () => page.keyboard.press('Enter')],
      ['Space', () => page.keyboard.press('Space')],
      ['Esc', () => page.keyboard.press('Escape')],
    ];

    for (const [index, [name, close]] of closers.entries()) {
      await choose(page, index);
      await pressUntilPicked(page, ui.importButton, index + 1);
      await expect(ui.importResult, `${name}：開く`).toBeVisible();
      // 前の結果は、残らない
      await expectRows(ui, [
        {
          fileName: `copy-${String(index)}.epub`,
          message: 'すでに蔵書にあります',
          status: 'duplicate',
        },
      ]);
      await expect(ui.importResultClose, `${name}：開いたとき`).toBeFocused();

      await close();

      await expect(ui.importResult, `${name}：閉じる`).toHaveCount(0);
      await expect(ui.importButton, `${name}：フォーカスの戻り先`).toBeFocused();
    }
  });

  test('Esc では、ブラウザは勝手に閉じない：結果を消す操作（dismissImportResult）が呼ばれるまで、ダイアログは開いたまま。呼ばれると閉じる @AC-33', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: EXISTING, importOutcomes: duplicates(1) });
    const ui = libraryLocators(page);
    await importWithMouse(page, 0);
    // 結果を消す操作を、何もしないものに差し替える。開いているかを決めるのが、ブラウザでなく、蔵書の結果（`lastImport`）だけなら、
    // 結果が残っているかぎり、`Esc` を押しても、開いたまま
    const dismiss = await stubDismissImportResult(page);

    await page.keyboard.press('Escape');

    expect(await dismiss.calls(), 'Esc で、結果を消す操作が、1 回呼ばれる').toBe(1);
    await expect(ui.importResult, 'ブラウザは、閉じない').toHaveJSProperty('open', true);
    await expectRows(ui, [
      { fileName: 'copy-0.epub', message: 'すでに蔵書にあります', status: 'duplicate' },
    ]);
    await expect(ui.importResultClose).toBeFocused();

    // もとの操作に戻して、［閉じる］を押せば、閉じる
    await dismiss.restore();
    await ui.importResultClose.click();
    await expect(ui.importResult).toHaveCount(0);
    await expect(ui.importButton).toBeFocused();
  });

  test('Cmd+O で始めたとき、閉じると、開く前にフォーカスのあったカードに戻る @AC-33', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: EXISTING, importable: IMPORTABLE });
    const ui = libraryLocators(page);
    await expect(ui.cards).toHaveCount(EXISTING.length);
    await choose(page, 0);

    await ui.cardOfBook(1).focus();
    await page.keyboard.press('Meta+o');

    await expect(ui.importResult).toBeVisible();
    await expect(ui.importResultClose).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(ui.importResult).toHaveCount(0);
    await expect(ui.cardOfBook(1)).toBeFocused();
  });

  test('戻り先がなくなったとき（0 冊の案内の［取り込む］は、本が入ると消える）と、フォーカスがどこにもなかったときは、ツールバーの［取り込む］に戻る @AC-33', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: [], importable: IMPORTABLE });
    const ui = libraryLocators(page);
    await expect(ui.empty).toBeVisible();

    // 0 冊の案内の［取り込む］から始める。取り込めた本が入ると、そのボタンは消える
    await choose(page, 0);
    await ui.emptyImportButton.click();
    await expect(ui.importResult).toBeVisible();
    await expect(ui.empty).toHaveCount(0);
    await expect(ui.emptyImportButton).toHaveCount(0);
    await ui.importResultClose.click();
    await expect(ui.importResult).toHaveCount(0);
    await expect(ui.importButton).toBeFocused();

    // フォーカスがどこにもない（`body`）ときに、`Cmd+O` で始める
    await ui.importButton.evaluate((button) => {
      button.blur();
    });
    await expect(ui.importButton).not.toBeFocused();
    await choose(page, 1);
    await page.keyboard.press('Meta+o');
    await expect(ui.importResult).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(ui.importResult).toHaveCount(0);
    await expect(ui.importButton).toBeFocused();
  });

  test('開く前にフォーカスのあったカードが、開いている間に一覧から消えたときは、閉じると、ツールバーの［取り込む］に戻る @AC-33', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: EXISTING, importable: IMPORTABLE });
    const ui = libraryLocators(page);
    await expect(ui.cards).toHaveCount(EXISTING.length);
    await choose(page, 0);
    await ui.cardOfBook(1).focus();
    await page.keyboard.press('Meta+o');
    await expect(ui.importResult).toBeVisible();

    // 戻り先のカード（番号 1）が、蔵書から消える。取り込んだ本が加わったので、一覧は、2 冊のまま
    await removeBookFromStore(page, 1);
    await expect(ui.cardOfBook(1)).toHaveCount(0);
    await expect(ui.cards).toHaveCount(EXISTING.length);

    await ui.importResultClose.click();
    await expect(ui.importResult).toHaveCount(0);
    await expect(ui.importButton).toBeFocused();
  });

  test('開いている間：Tab・Shift+Tab でフォーカスが外に出ない。覆いを押しても閉じない。Cmd+O でも、後ろの［取り込む］を押しても、ファイル選択は開かない @AC-33', async ({
    page,
  }) => {
    await bootLibraryApp(page, {
      books: EXISTING,
      importable: IMPORTABLE,
      importOutcomes: MIXED,
    });
    const ui = libraryLocators(page);
    await importWithMouse(page, ...MIXED_PICK);
    expect(await pickCalls(page)).toBe(1);

    // `Tab`・`Shift+Tab` を 3 回ずつ。フォーカスが行くのは、ダイアログの中か、ページの外（`body`。ブラウザの試験環境では、
    // 最後の要素から `Tab` で、ページの外に出る。Electron は、先頭へ戻す）だけで、後ろの画面の要素には、一度も行かない
    const places: string[] = [];
    for (const key of ['Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
      await page.keyboard.press(key);
      places.push(await focusPlace(page));
    }
    expect(
      places.filter((place) => place.startsWith('外')),
      `押すたびの行き先：${places.join('、')}`,
    ).toStrictEqual([]);
    expect(places, '押し続ければ、ダイアログの中（［閉じる］）に入る').toContain('ダイアログの中');
    await ui.importResultClose.focus();

    // ダイアログの外（覆い）を押しても、閉じない（結果を、見ないまま消さない）
    await page.mouse.click(DIALOG_MARGIN / 2, DIALOG_MARGIN / 2);
    await expect(ui.importResult).toBeVisible();

    // 後ろの［取り込む］のあった位置を押しても、ファイル選択は開かない。そこに当たるのは、ボタンでなく、ダイアログの覆い
    const behind = await boxOf(ui.importButton);
    expect(
      await page.evaluate(
        ([x, y]) => document.elementFromPoint(x ?? 0, y ?? 0)?.getAttribute('data-testid') ?? null,
        [centerX(behind), centerY(behind)],
      ),
      '［取り込む］のあった位置に当たるもの',
    ).toBe('import-result');
    await page.mouse.click(centerX(behind), centerY(behind));
    await page.keyboard.press('Meta+o');
    expect(await pickCalls(page), '開かない').toBe(1);
    await expect(ui.importResult).toBeVisible();
    await expect(ui.importProgress).toHaveCount(0);
    expect(await noticeCodes(page), 'BUSY の通知も出ない').toStrictEqual([]);
  });

  test('狭いウインドウ（幅 400px）では、ダイアログの幅は、ウインドウの幅から左右 24px ずつの余白を引いた幅になり、中央に出る @AC-31', async ({
    page,
  }) => {
    const narrow = 400;
    await page.setViewportSize({ width: narrow, height: VIEWPORT_HEIGHT });
    await bootLibraryApp(page, {
      books: EXISTING,
      importable: IMPORTABLE,
      importOutcomes: MIXED,
    });
    const ui = libraryLocators(page);
    await importWithMouse(page, ...MIXED_PICK);

    const dialog = await boxOf(ui.importResult);
    expect(dialog.width, '幅は、ウインドウの幅から、左右の余白を引いた幅').toBeCloseTo(
      narrow - DIALOG_MARGIN * 2,
      0,
    );
    expect(dialog.x, '左の余白').toBeCloseTo(DIALOG_MARGIN, 0);
    expect(dialog.x + dialog.width, '右の余白').toBeCloseTo(narrow - DIALOG_MARGIN, 0);
    // 狭くなっても、行は、ダイアログの内にある（横にあふれない）
    const sizes = await ui.importResultList.evaluate((element) => ({
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
    }));
    expect(sizes.scrollWidth, '横には、あふれない').toBeLessThanOrEqual(sizes.clientWidth);
  });

  test('配置：ウインドウの中央に、幅 480px（余白 16px）で、見出し・並び・［閉じる］が縦に並び、すき間と文字の大きさがUI設計書のとおり @AC-31', async ({
    page,
  }) => {
    await bootLibraryApp(page, {
      books: EXISTING,
      importable: IMPORTABLE,
      importOutcomes: MIXED,
    });
    const ui = libraryLocators(page);
    await importWithMouse(page, ...MIXED_PICK);

    const dialog = await boxOf(ui.importResult);
    expect(dialog.width).toBeCloseTo(DIALOG_WIDTH, 0);
    expect(centerX(dialog)).toBeCloseTo(VIEWPORT_WIDTH / 2, 0);
    expect(Math.abs(centerY(dialog) - VIEWPORT_HEIGHT / 2)).toBeLessThanOrEqual(TOLERANCE);

    // 内側の余白（枠 1px のうち）。見出し → 並び（12px）→ 行と行（8px）→ ［閉じる］（16px）
    const inset = DIALOG_BORDER + DIALOG_PADDING;
    const title = await boxOf(ui.importResultTitle);
    expect(title.x - dialog.x).toBeCloseTo(inset, 0);
    expect(title.y - dialog.y).toBeCloseTo(inset, 0);
    const rows = await Promise.all([0, 1, 2].map((index) => boxOf(ui.importResultRows.nth(index))));
    const [first, second, third] = rows;
    if (first === undefined || second === undefined || third === undefined) {
      throw new Error('3 行ない');
    }
    // 行は、ダイアログの内側いっぱいに広がる（並びの左右に、余白を足さない）。印（黒丸）も付かない
    expect(first.x - dialog.x).toBeCloseTo(inset, 0);
    expect(first.width).toBeCloseTo(DIALOG_WIDTH - inset * 2, 0);
    await expect(ui.importResultList).toHaveCSS('list-style-type', 'none');
    expect(first.y - (title.y + title.height)).toBeCloseTo(TITLE_GAP, 0);
    expect(second.y - (first.y + first.height)).toBeCloseTo(ROW_GAP, 0);
    expect(third.y - (second.y + second.height)).toBeCloseTo(ROW_GAP, 0);
    const close = await boxOf(ui.importResultClose);
    expect(close.y - (third.y + third.height)).toBeCloseTo(FOOTER_GAP, 0);
    expect(dialog.y + dialog.height - (close.y + close.height)).toBeCloseTo(inset, 0);
    // ［閉じる］は、右寄せで、文字の幅（内側いっぱいには、伸びない）
    expect(dialog.x + dialog.width - (close.x + close.width)).toBeCloseTo(inset, 0);
    expect(close.width, '［閉じる］の幅').toBeLessThan((DIALOG_WIDTH - inset * 2) / 2);

    // 行の中：ファイル名の下に、結果（2px 離す）
    const parts = resultRowParts(ui.importResultRows.first());
    const name = await boxOf(parts.name);
    const status = await boxOf(parts.status);
    expect(status.y - (name.y + name.height)).toBeCloseTo(NAME_STATUS_GAP, 0);
    expect(name.x).toBeCloseTo(first.x, 0);

    // 文字の大きさと太さ：見出しは 13px・600、ファイル名は 13px、結果は 12px、［閉じる］は 13px
    await expect(ui.importResultTitle).toHaveCSS('font-size', '13px');
    await expect(ui.importResultTitle).toHaveCSS('font-weight', '600');
    await expect(parts.name).toHaveCSS('font-size', '13px');
    await expect(parts.status).toHaveCSS('font-size', '12px');
    await expect(ui.importResultClose).toHaveCSS('font-size', '13px');
    // 枠は 1px、角丸は 4px
    await expect(ui.importResult).toHaveCSS('border-top-width', `${String(DIALOG_BORDER)}px`);
    await expect(ui.importResult).toHaveCSS('border-top-left-radius', '4px');
  });

  test('行が多いときは、ダイアログがウインドウの内（上下 24px の余白）に収まり、並びだけがスクロールする。長いファイル名は、折り返す @AC-31', async ({
    page,
  }) => {
    const longName = `${'とても長いファイル名'.repeat(12)}.epub`;
    // 切れ目のない英数字（折り返す位置がない）の長い名前：横にあふれやすい
    const unbrokenName = `${'x'.repeat(90)}.epub`;
    const outcomes: LibraryImportOutcomeSpec[] = [
      { status: 'rejected', fileName: longName, reason: 'CORRUPT' },
      { status: 'rejected', fileName: unbrokenName, reason: 'CORRUPT' },
      ...Array.from({ length: 28 }, (_, k): LibraryImportOutcomeSpec => {
        const [reason] = REJECTS[k % REJECTS.length] ?? REJECTS[0] ?? ['NOT_EPUB'];
        return { status: 'rejected', fileName: `file-${String(k)}.epub`, reason };
      }),
    ];
    await bootLibraryApp(page, { books: EXISTING, importOutcomes: outcomes });
    const ui = libraryLocators(page);
    await importWithMouse(page, ...Array.from(outcomes.keys()));
    await expect(ui.importResultRows).toHaveCount(outcomes.length);
    // 並びがスクロールするときも、最初のフォーカスは、［閉じる］（スクロールする並びに、フォーカスが当たらない）
    await expect(ui.importResultClose).toBeFocused();

    // ウインドウの内に収まる（上下 24px ずつ）
    const dialog = await boxOf(ui.importResult);
    expect(dialog.height).toBeCloseTo(VIEWPORT_HEIGHT - DIALOG_MARGIN * 2, 0);
    expect(dialog.y).toBeCloseTo(DIALOG_MARGIN, 0);

    // 並びだけがスクロールする
    const list = ui.importResultList;
    await expect(list).toHaveCSS('overflow-y', 'auto');
    const sizes = await list.evaluate((element) => ({
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
    }));
    expect(sizes.scrollHeight, '並びは、ダイアログより長い').toBeGreaterThan(sizes.clientHeight);
    expect(sizes.scrollWidth, '横には、あふれない').toBeLessThanOrEqual(sizes.clientWidth);

    // 長いファイル名は、折り返す（ほかの行のファイル名の、2 行ぶん以上の高さ）
    const longRow = resultRowParts(ui.importResultRows.first());
    const normalRow = resultRowParts(ui.importResultRows.nth(2));
    expect((await boxOf(longRow.name)).height).toBeGreaterThanOrEqual(
      (await boxOf(normalRow.name)).height * 2 - TOLERANCE,
    );

    // 切れ目のない長い名前も、折り返して、並びの幅の内に収まる
    const unbroken = await boxOf(resultRowParts(ui.importResultRows.nth(1)).name);
    const listBox = await boxOf(list);
    expect(unbroken.width, '切れ目のない名前の幅').toBeLessThanOrEqual(listBox.width);
    expect(unbroken.height, '折り返して、2 行以上').toBeGreaterThanOrEqual(
      (await boxOf(normalRow.name)).height * 2 - TOLERANCE,
    );

    // 最後までスクロールしても、見出しと［閉じる］は、動かない。最後の行が見え、最初の行は、見えなくなる
    const titleBefore = await boxOf(ui.importResultTitle);
    const closeBefore = await boxOf(ui.importResultClose);
    await list.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(ui.importResultRows.last()).toBeInViewport();
    await expect(ui.importResultRows.first()).not.toBeInViewport();
    expect(await boxOf(ui.importResultTitle)).toStrictEqual(titleBefore);
    expect(await boxOf(ui.importResultClose)).toStrictEqual(closeBefore);
  });

  test('配色：ダイアログの背景・文字・枠、ファイル名、結果の文言（追加・すでにある・取り込めない）、［閉じる］、フォーカス枠、後ろの覆いが、テーマの色の変数どおり（3 つのテーマ） @AC-33', async ({
    page,
  }) => {
    for (const theme of THEMES) {
      const colors = THEME_COLORS[theme];
      await bootLibraryApp(page, {
        books: EXISTING,
        importable: IMPORTABLE,
        importOutcomes: MIXED,
        theme,
      });
      const ui = libraryLocators(page);
      await importWithMouse(page, ...MIXED_PICK);

      const checks: readonly (readonly [string, Locator, string, string])[] = [
        ['背景', ui.importResult, 'background-color', toCssRgb(colors.surface)],
        ['文字', ui.importResult, 'color', toCssRgb(colors.text)],
        ['枠', ui.importResult, 'border-top-color', toCssRgb(colors.border)],
        ['見出し', ui.importResultTitle, 'color', toCssRgb(colors.text)],
        ['［閉じる］の文字', ui.importResultClose, 'color', toCssRgb(colors.text)],
        ['［閉じる］の枠', ui.importResultClose, 'border-top-color', toCssRgb(colors.border)],
        ['［閉じる］の背景', ui.importResultClose, 'background-color', 'rgba(0, 0, 0, 0)'],
        // フォーカスは、開いたとき、［閉じる］にある。枠は、アクセントの色の 2px
        ['フォーカス枠の線', ui.importResultClose, 'outline-style', 'solid'],
        ['フォーカス枠の太さ', ui.importResultClose, 'outline-width', FOCUS_RING_WIDTH],
        ['フォーカス枠の色', ui.importResultClose, 'outline-color', toCssRgb(colors.accent)],
      ];
      for (const [name, locator, property, value] of checks) {
        await expect(locator, `${theme}：${name}`).toHaveCSS(property, value);
      }
      for (const index of [0, 1, 2]) {
        const parts = resultRowParts(ui.importResultRows.nth(index));
        await expect(parts.name, `${theme}：${String(index)} 行目のファイル名`).toHaveCSS(
          'color',
          toCssRgb(colors.text),
        );
        // 取り込めなかった行（2 行目）だけ、危険の色
        await expect(parts.status, `${theme}：${String(index)} 行目の結果`).toHaveCSS(
          'color',
          toCssRgb(index === 2 ? colors.danger : colors['text-sub']),
        );
      }

      // 後ろの覆い：`--color-bg` を 70% に薄めた色
      const backdrop = parseComputedColor(
        await ui.importResult.evaluate(
          (dialog) => getComputedStyle(dialog, '::backdrop').backgroundColor,
        ),
      );
      expect(backdrop.rgb, `${theme}：覆いの色`).toStrictEqual([...parseHex(colors.bg)]);
      expect(backdrop.alpha, `${theme}：覆いの濃さ`).toBeCloseTo(BACKDROP_ALPHA, 2);
    }
  });

  test('3 つのテーマで、axe のコントラスト違反が 0 件、名前の参照（aria-labelledby）が正しい（3 つの結果が並んだ状態） @AC-33', async ({
    page,
  }) => {
    // 検査する文字：見出し 1、ファイル名 3、結果 3、［閉じる］1
    const texts = 8;
    for (const theme of THEMES) {
      await bootLibraryApp(page, {
        books: EXISTING,
        importable: IMPORTABLE,
        importOutcomes: MIXED,
        theme,
      });
      await importWithMouse(page, ...MIXED_PICK);

      const results = await new AxeBuilder({ page })
        .include(`[data-testid="${APP_UNDER_TEST}"] [data-testid="import-result"]`)
        .withRules(['color-contrast', 'aria-valid-attr-value'])
        .analyze();
      expect(results.violations, theme).toStrictEqual([]);
      expect(results.incomplete, theme).toStrictEqual([]);
      const checked =
        results.passes.find((rule) => rule.id === 'color-contrast')?.nodes.length ?? 0;
      expect(checked, `${theme}：検査した文字の数`).toBeGreaterThanOrEqual(texts);
      // 名前は、見出しの参照（`aria-labelledby`）で付ける。参照先がないと、この規則が落とす（名前そのものは、1 件目の試験が確かめる）
      expect(
        results.passes.some((rule) => rule.id === 'aria-valid-attr-value'),
        `${theme}：名前の参照`,
      ).toBe(true);
    }
  });
});
