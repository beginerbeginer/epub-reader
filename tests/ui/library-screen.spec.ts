import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, test } from '@playwright/test';
import { contrastRatio, toCssRgb } from '../unit/support/contrast.ts';
import { THEME_COLORS, THEMES } from '../unit/support/theme-values.ts';
import {
  bootLibraryApp,
  cardParts,
  coverUrlAskedBookIds,
  libraryBookId,
  libraryLoadCalls,
  libraryLocators,
  type LibraryBookSpec,
  recordedKeydowns,
  releaseLibraryLoad,
  reloadLibrary,
  setLibraryFailure,
} from './support/library-app.ts';
import { APP_UNDER_TEST } from './support/reader-app.ts';

// 蔵書の画面（S-01。M3-03c。詳細設計§11.8、UI設計書§3.1「S-01 の作り」）。アプリの殻（`mountApp`）を、メモリ用のポートで
// 動かし、並び順・カードの中身・表紙・読み込み中と失敗・矢印キー・色を確かめる。足場は tests/ui/support/library-app.ts
// （テスト計画書§5.34）。画像比較は library-screen.vrt.spec.ts。
//
// あえてやらなかったこと：
// - カードを押して本を開くこと（M3-03d）、取り込みの結果の画面・ドロップ（M3-04b2・M3-04b3）、削除（M3-05）、絞り込み（M4-08）。
//   取り込みの入口（［取り込む］・`Cmd+O`・進行表示）は、library-import.spec.ts（M3-04b1。テスト計画書§5.37）。
// - 実 Electron で表紙が出ること。`app://cover/…` の配信は、M1-05c・M2-08 の試験が確かめている。

/** UI試験の画面の大きさ（playwright.config.ts の ui プロジェクト）。 */
const SCREEN = { width: 1280, height: 800 };
/** 1 行に 3 枚並ぶ幅（一覧の余白 24px、カードの幅 160px 以上、すき間 16px。3 枚は 560〜735px）。 */
const THREE_COLUMN_SCREEN = { width: 640, height: 900 };
const TOOLBAR_HEIGHT = 40;
/** 一覧の余白と、カードのすき間（UI設計書§3.1）。 */
const GRID_PADDING = 24;
const GRID_COLUMN_GAP = 16;
/** 画面の幅 1280px で、1 行に並ぶカードの数。 */
const COLUMNS_AT_SCREEN_WIDTH = 7;
const UI_FONT_SIZE = '13px';
const SUB_FONT_SIZE = '12px';
const FOCUS_RING_WIDTH = '2px';
const COVER_ASPECT = 2 / 3;
/** 書名は 2 行まで。 */
const TITLE_MAX_LINES = 2;

const EMPTY_MESSAGE = 'EPUBファイルをここにドロップするか、［取り込む］を選んでください';
const LOADING_MESSAGE = '読み込み中…';
const LOAD_FAILED_HEADLINE = '蔵書を読み込めませんでした';
const SCHEMA_UNKNOWN_MESSAGE =
  'このデータは新しい版のアプリで作られています。アプリを更新してください。データは変更していません';
const UNKNOWN_AUTHOR = '著者不明';
const UNREAD = '未読';

/**
 * 5 冊。並び順の規則（既読は最後に開いた新しい順、未読は取り込んだ新しい順）と、カードの場合分け（表紙あり・なし・壊れた
 * 表紙、著者なし、進捗 0・100%・なし、長い書名・長い著者）を、1 度に見る。入れた順は、並び順と別にしてある。
 */
const SAMPLE: LibraryBookSpec[] = [
  {
    title: '吾輩は猫である',
    authors: ['夏目漱石'],
    progress: 0.35,
    lastOpenedAt: '2026-03-01T00:00:00.000Z',
    cover: 'image',
  },
  {
    title: '羅生門',
    authors: ['芥川龍之介', '太宰治'],
    progress: 0,
    lastOpenedAt: '2026-04-01T00:00:00.000Z',
  },
  {
    title: '名前のない本（著者なし）',
    authors: [],
    progress: null,
    importedAt: '2026-02-01T00:00:00.000Z',
  },
  {
    title: 'とても長い書名の本は、二行までで、あとは省略記号になるはずです。ここは、見えない',
    authors: ['森鴎外'],
    progress: null,
    importedAt: '2026-05-01T00:00:00.000Z',
    cover: 'image',
  },
  {
    title: '山椒大夫',
    authors: ['著者の名前がとても長い人物の一', '著者の名前がとても長い人物の二'],
    progress: 1,
    lastOpenedAt: '2026-03-15T00:00:00.000Z',
    cover: 'broken',
  },
];
/** `SAMPLE` を並べた順の、本の番号（入れた順）。既読：1（4/1）、4（3/15）、0（3/1）。未読：3（5/1）、2（2/1）。 */
const SAMPLE_ORDER = [1, 4, 0, 3, 2] as const;

/** 7 冊の未読の本。取り込みの新しい順（番号の大きい順）に並ぶ。 */
const SEVEN_BOOKS: LibraryBookSpec[] = Array.from({ length: 7 }, (_, index) => ({
  title: `本${String(index + 1)}`,
  authors: [],
  progress: null,
  importedAt: `2026-01-0${String(index + 1)}T00:00:00.000Z`,
}));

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

/** 先に作ったカードの並びの順で、本の番号を取る。 */
function bookIdsOf(cards: Locator): Promise<(string | null)[]> {
  return cards.evaluateAll((elements) =>
    elements.map((element) => element.getAttribute('data-book-id')),
  );
}

/** 子の要素が親の要素の中に、(上から数えて) 何行で描かれているか。行の高さ（`line-height`）で割る。 */
function linesOf(locator: Locator): Promise<number> {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return element.getBoundingClientRect().height / Number.parseFloat(style.lineHeight);
  });
}

test.describe('蔵書の画面（S-01）', () => {
  test('構造：画面の中に、ツールバー（banner）と一覧の領域（main）が 1 つずつあり、カードは一覧の領域の中にある @AC-31', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SAMPLE });
    const ui = libraryLocators(page);
    const main = ui.screen.getByRole('main');

    await expect(ui.screen.getByRole('banner')).toHaveCount(1);
    await expect(ui.screen.getByRole('banner')).toHaveAttribute('data-testid', 'library-toolbar');
    await expect(main).toHaveCount(1);
    await expect(main.getByTestId('library-grid')).toBeVisible();
    await expect(main.getByTestId('book-card')).toHaveCount(SAMPLE.length);
    // カードは、押せるボタン（キーボードで選べる）
    await expect(ui.cards.first()).toHaveJSProperty('tagName', 'BUTTON');
    // 一覧の領域だけが、縦にスクロールする
    await expect(main).toHaveCSS('overflow-y', 'auto');
  });

  test('配置：画面はウインドウいっぱい。ツールバーが上、一覧の領域がその下。カードは 7 列で、余白 24px・列のすき間 16px @AC-31', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SAMPLE });
    const ui = libraryLocators(page);

    expect(await boxOf(ui.screen)).toEqual({ x: 0, y: 0, ...SCREEN });
    expect(await boxOf(ui.toolbar)).toEqual({
      x: 0,
      y: 0,
      width: SCREEN.width,
      height: TOOLBAR_HEIGHT,
    });
    const main = await boxOf(ui.screen.getByRole('main'));
    expect(main).toEqual({
      x: 0,
      y: TOOLBAR_HEIGHT,
      width: SCREEN.width,
      height: SCREEN.height - TOOLBAR_HEIGHT,
    });

    const columns = await ui.grid.evaluate(
      (grid) => getComputedStyle(grid).gridTemplateColumns.split(' ').length,
    );
    expect(columns).toBe(COLUMNS_AT_SCREEN_WIDTH);
    const first = await boxOf(ui.cards.nth(0));
    const second = await boxOf(ui.cards.nth(1));
    expect(first.x).toBe(GRID_PADDING);
    expect(first.y).toBe(TOOLBAR_HEIGHT + GRID_PADDING);
    expect(second.x - (first.x + first.width)).toBeCloseTo(GRID_COLUMN_GAP, 1);
  });

  test('ツールバーは、高さ 40px・面の色・下に 1px の枠 @AC-31', async ({ page }) => {
    await bootLibraryApp(page, { books: SAMPLE });
    const toolbar = libraryLocators(page).toolbar;

    await expect(toolbar).toHaveCSS('height', `${String(TOOLBAR_HEIGHT)}px`);
    await expect(toolbar).toHaveCSS('background-color', toCssRgb(THEME_COLORS.light.surface));
    await expect(toolbar).toHaveCSS('border-bottom-width', '1px');
    await expect(toolbar).toHaveCSS('border-bottom-style', 'solid');
    await expect(toolbar).toHaveCSS('border-bottom-color', toCssRgb(THEME_COLORS.light.border));
  });

  test('並び：既読は最後に開いた新しい順、未読は取り込んだ新しい順で、既読が先 @AC-31', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SAMPLE });
    const ui = libraryLocators(page);

    await expect(ui.cards).toHaveCount(SAMPLE.length);
    expect(await bookIdsOf(ui.cards)).toStrictEqual(
      SAMPLE_ORDER.map((index) => libraryBookId(index)),
    );
  });

  test('各カードに、書名・著者（なければ「著者不明」）・進捗（「35%」「0%」「100%」「未読」）が出る @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SAMPLE });
    const ui = libraryLocators(page);
    const authors = [
      '芥川龍之介、太宰治',
      '著者の名前がとても長い人物の一、著者の名前がとても長い人物の二',
      '夏目漱石',
      '森鴎外',
      UNKNOWN_AUTHOR,
    ];
    const progress = ['0%', '100%', '35%', UNREAD, UNREAD];

    for (const [position, bookIndex] of SAMPLE_ORDER.entries()) {
      const spec = SAMPLE[bookIndex];
      if (spec === undefined) throw new Error('試験の本が足りない');
      const parts = cardParts(ui.cards.nth(position));
      await expect(parts.title, `${String(position)}：書名`).toHaveText(spec.title);
      await expect(parts.authors, `${String(position)}：著者`).toHaveText(authors[position] ?? '');
      await expect(parts.progress, `${String(position)}：進捗`).toHaveText(
        progress[position] ?? '',
      );
    }
  });

  test('進捗の棒：進捗があるカードだけに出て、進んだ分の幅が、進捗の割合になる。未読には棒がない @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SAMPLE });
    const ui = libraryLocators(page);
    const ratio = async (position: number): Promise<number> => {
      const parts = cardParts(ui.cards.nth(position));
      const bar = await boxOf(parts.progressBar);
      const fill = await parts.progressFill.evaluate((element) =>
        Number.parseFloat(getComputedStyle(element).width),
      );
      return fill / (bar.width - 2); // 棒の枠（左右 1px）を除いた、中の幅
    };

    // 位置 0：進捗 0（棒はあり、進んだ分が 0）。位置 1：100%。位置 2：35%
    await expect(cardParts(ui.cards.nth(0)).progressBar).toBeVisible();
    // 棒は飾り：同じ情報を、進捗の文字が伝えるので、読み上げには出さない
    await expect(cardParts(ui.cards.nth(0)).progressBar).toHaveAttribute('aria-hidden', 'true');
    expect(await ratio(0)).toBeCloseTo(0, 2);
    expect(await ratio(1)).toBeCloseTo(1, 2);
    expect(await ratio(2)).toBeCloseTo(0.35, 2);
    // 位置 3・4：未読。棒がない
    await expect(cardParts(ui.cards.nth(3)).progressBar).toHaveCount(0);
    await expect(cardParts(ui.cards.nth(4)).progressBar).toHaveCount(0);
  });

  test('表紙：表紙のある本は画像（blob:）で代替表紙は出ない。表紙のない本は、書名の先頭 8 文字の代替表紙 @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SAMPLE });
    const ui = libraryLocators(page);

    // 吾輩は猫である（番号 0）：表紙あり
    const withCover = cardParts(ui.cardOfBook(0));
    await expect(withCover.cover).toBeVisible();
    await expect(withCover.cover).toHaveAttribute('src', /^blob:/);
    await expect(withCover.cover).toHaveAttribute('alt', '');
    await expect(withCover.cover).toHaveAttribute('loading', 'lazy');
    await expect
      .poll(() =>
        withCover.cover.evaluate(
          (image: HTMLImageElement) => image.complete && image.naturalWidth > 0,
        ),
      )
      .toBe(true);
    await expect(withCover.altCover).toHaveCount(0);

    // 羅生門（番号 1）：表紙なし。書名が 8 文字以下なので、そのまま
    const without = cardParts(ui.cardOfBook(1));
    await expect(without.altCover).toBeVisible();
    await expect(without.altCover).toHaveText('羅生門');
    // 代替表紙は飾り：書名は、書名の欄が伝えるので、読み上げには出さない
    await expect(without.altCover).toHaveAttribute('aria-hidden', 'true');
    await expect(without.cover).toHaveCount(0);

    // 名前のない本（番号 2）：表紙なし。書名は 12 文字で、先頭の 8 文字
    const longTitle = cardParts(ui.cardOfBook(2));
    await expect(longTitle.altCover).toHaveText('名前のない本（著');
    await expect(longTitle.cover).toHaveCount(0);
  });

  test('表紙のない本（coverPath が null）では、保存先に表紙の URL を問い合わせない。表紙のパスがある本だけ、問い合わせる @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SAMPLE });
    await expect(libraryLocators(page).cards).toHaveCount(SAMPLE.length);

    // 表紙のパスがある本：番号 0・3・4（番号 4 は、画像として読めないが、パスはある）
    const withCoverPath = SAMPLE.flatMap((spec, index) =>
      spec.cover === undefined ? [] : [libraryBookId(index)],
    );
    expect(withCoverPath, '前提：表紙のパスがある本').toHaveLength(3);
    // 本番の保存先は、表紙がない本にも URL を返す（`app://cover/…`）。問い合わせると、読み込みが無駄に失敗する
    expect(await coverUrlAskedBookIds(page)).toStrictEqual([...withCoverPath].sort());
  });

  test('表紙の画像が読み込めない本は、そのカードだけ、代替表紙になる。ほかのカードの表紙は、そのまま @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SAMPLE });
    const ui = libraryLocators(page);

    // 山椒大夫（番号 4）：表紙のパスはあるが、画像として読めない
    const broken = cardParts(ui.cardOfBook(4));
    await expect(broken.altCover).toBeVisible();
    await expect(broken.altCover).toHaveText('山椒大夫');
    await expect(broken.cover).toHaveCount(0);
    // 吾輩は猫である（番号 0）は、影響を受けない
    await expect(cardParts(ui.cardOfBook(0)).cover).toBeVisible();
    await expect(cardParts(ui.cardOfBook(0)).altCover).toHaveCount(0);
  });

  test('表紙の箱：縦横比 2:3・枠 1px・角丸 4px。表紙の画像は、箱を満たす @AC-31', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SAMPLE });
    const ui = libraryLocators(page);
    const colors = THEME_COLORS.light;

    for (const bookIndex of [0, 1]) {
      const parts = cardParts(ui.cardOfBook(bookIndex));
      const box = await boxOf(parts.box);
      expect(box.width / box.height, `番号 ${String(bookIndex)}：縦横比`).toBeCloseTo(
        COVER_ASPECT,
        2,
      );
      await expect(parts.box, `番号 ${String(bookIndex)}：枠の太さ`).toHaveCSS(
        'border-top-width',
        '1px',
      );
      await expect(parts.box, `番号 ${String(bookIndex)}：枠の色`).toHaveCSS(
        'border-top-color',
        toCssRgb(colors.border),
      );
      await expect(parts.box, `番号 ${String(bookIndex)}：角丸`).toHaveCSS(
        'border-top-left-radius',
        '4px',
      );
    }
    // 画像は、箱の中を満たす（枠の内側いっぱい）
    const imageBox = await boxOf(cardParts(ui.cardOfBook(0)).cover);
    const frame = await boxOf(cardParts(ui.cardOfBook(0)).box);
    expect(imageBox.width).toBeCloseTo(frame.width - 2, 0);
    expect(imageBox.height).toBeCloseTo(frame.height - 2, 0);
  });

  test('書名は 13px で 2 行まで（長いと省略記号）。著者は 12px で 1 行（長いと省略記号） @AC-31', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SAMPLE });
    const ui = libraryLocators(page);

    // 長い書名（番号 3）は、2 行に収まる。短い書名（番号 1）は、1 行
    const long = cardParts(ui.cardOfBook(3));
    await expect(long.title).toHaveCSS('font-size', UI_FONT_SIZE);
    await expect(long.title).toHaveCSS('overflow', 'hidden');
    expect(await linesOf(long.title)).toBeCloseTo(TITLE_MAX_LINES, 1);
    expect(await linesOf(cardParts(ui.cardOfBook(1)).title)).toBeCloseTo(1, 1);

    // 長い著者（番号 4）は、1 行で、省略記号
    const authors = cardParts(ui.cardOfBook(4)).authors;
    await expect(authors).toHaveCSS('font-size', SUB_FONT_SIZE);
    await expect(authors).toHaveCSS('white-space', 'nowrap');
    await expect(authors).toHaveCSS('text-overflow', 'ellipsis');
    await expect(authors).toHaveCSS('overflow', 'hidden');
    expect(await linesOf(authors)).toBeCloseTo(1, 1);
  });

  test('読み込みが終わるまでは「読み込み中…」だけで、0 冊の案内は出ない。終わって 0 冊なら、0 冊の案内になる @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: [], holdLibraryLoad: true });
    const ui = libraryLocators(page);

    await expect(ui.loading).toBeVisible();
    await expect(ui.loading).toHaveText(LOADING_MESSAGE);
    await expect(ui.screen.getByRole('status')).toHaveCount(1);
    await expect(ui.empty).toHaveCount(0);
    await expect(ui.error).toHaveCount(0);
    await expect(ui.cards).toHaveCount(0);

    await releaseLibraryLoad(page);

    await expect(ui.empty).toBeVisible();
    // 入れ物には、［取り込む］の文字も入る（M3-04b1）。案内の文は、専用の要素で確かめる
    await expect(ui.emptyMessage).toHaveText(EMPTY_MESSAGE);
    await expect(ui.loading).toHaveCount(0);
    await expect(ui.error).toHaveCount(0);
    // 案内は、一覧の領域の中央にある
    const main = await boxOf(ui.screen.getByRole('main'));
    const empty = await boxOf(ui.empty);
    expect(empty.x + empty.width / 2).toBeCloseTo(main.x + main.width / 2, 0);
    expect(empty.y + empty.height / 2).toBeCloseTo(main.y + main.height / 2, 0);
  });

  test('本があるときは、読み込みが終わると、読み込み中の表示も、0 冊の案内も出ない @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SAMPLE, holdLibraryLoad: true });
    const ui = libraryLocators(page);
    await expect(ui.loading).toBeVisible();
    await expect(ui.cards).toHaveCount(0);

    await releaseLibraryLoad(page);

    await expect(ui.cards).toHaveCount(SAMPLE.length);
    await expect(ui.loading).toHaveCount(0);
    await expect(ui.empty).toHaveCount(0);
    await expect(ui.error).toHaveCount(0);
  });

  test('読み込みに失敗すると、案内（失敗の種類つき）と［再試行］が出る。0 冊の案内も読み込み中の表示も出ない。［再試行］で読み込み直せる @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, {
      books: SAMPLE,
      libraryFailure: { code: 'IO', detail: '読めない' },
    });
    const ui = libraryLocators(page);

    await expect(ui.error).toBeVisible();
    await expect(ui.error).toHaveAttribute('data-error-code', 'IO');
    await expect(ui.error).toContainText(LOAD_FAILED_HEADLINE);
    await expect(ui.screen.getByRole('alert')).toHaveCount(1);
    await expect(ui.retry).toHaveText('再試行');
    await expect(ui.errorGuidance).toHaveCount(0);
    await expect(ui.loading).toHaveCount(0);
    await expect(ui.empty).toHaveCount(0);
    await expect(ui.cards).toHaveCount(0);
    expect(await libraryLoadCalls(page)).toBe(1);

    await setLibraryFailure(page, null);
    await ui.retry.click();

    await expect(ui.cards).toHaveCount(SAMPLE.length);
    await expect(ui.error).toHaveCount(0);
    expect(await libraryLoadCalls(page)).toBe(2);
  });

  test('保存形式の版が新しい（SCHEMA_UNKNOWN）ときだけ、専用の案内が、案内の中に出る @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SAMPLE, libraryFailure: { code: 'SCHEMA_UNKNOWN' } });
    const ui = libraryLocators(page);

    await expect(ui.error).toHaveAttribute('data-error-code', 'SCHEMA_UNKNOWN');
    await expect(ui.error.getByTestId('library-error-guidance')).toHaveText(SCHEMA_UNKNOWN_MESSAGE);
    await expect(ui.error).toContainText(LOAD_FAILED_HEADLINE);

    // ほかの失敗になれば、専用の案内は消える
    await setLibraryFailure(page, { code: 'PERMISSION_DENIED' });
    await ui.retry.click();
    await expect(ui.error).toHaveAttribute('data-error-code', 'PERMISSION_DENIED');
    await expect(ui.errorGuidance).toHaveCount(0);
  });

  test('一覧が出たあとの読み込み直しの失敗では、前の一覧が残り、案内が出る。成功すれば、案内が消える @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SAMPLE });
    const ui = libraryLocators(page);
    await expect(ui.cards).toHaveCount(SAMPLE.length);
    await expect(ui.error).toHaveCount(0);

    await setLibraryFailure(page, { code: 'IO' });
    expect(await reloadLibrary(page)).toBe(false);

    await expect(ui.error).toBeVisible();
    await expect(ui.error).toHaveAttribute('data-error-code', 'IO');
    await expect(ui.cards).toHaveCount(SAMPLE.length);
    expect(await bookIdsOf(ui.cards)).toStrictEqual(
      SAMPLE_ORDER.map((index) => libraryBookId(index)),
    );

    await setLibraryFailure(page, null);
    await ui.retry.click();

    await expect(ui.error).toHaveCount(0);
    await expect(ui.cards).toHaveCount(SAMPLE.length);
  });

  test('キーボード：Tab（ツールバーの［取り込む］の次）で最初のカードに入り、矢印キーで選択とフォーカスが動く。下・上は 1 行ずつで、端で止まる @AC-33', async ({
    page,
  }) => {
    await page.setViewportSize(THREE_COLUMN_SCREEN);
    await bootLibraryApp(page, { books: SEVEN_BOOKS });
    const ui = libraryLocators(page);
    // 前提：1 行に 3 枚（3 行：[0 1 2] [3 4 5] [6]）
    const columns = await ui.grid.evaluate(
      (grid) => getComputedStyle(grid).gridTemplateColumns.split(' ').length,
    );
    expect(columns, '前提：1 行のカードの数').toBe(3);
    await expect(ui.cards).toHaveCount(SEVEN_BOOKS.length);

    const press = async (key: string, expected: number): Promise<void> => {
      await page.keyboard.press(key);
      await expect(ui.cards.nth(expected), `${key} のあと`).toBeFocused();
    };

    await expect(ui.cards.nth(0)).not.toBeFocused();
    // 1 回目の Tab は、ツールバーの［取り込む］（DOM の順で、先）。2 回目で、最初のカードに入る
    await page.keyboard.press('Tab');
    await expect(ui.importButton, 'Tab の 1 回目').toBeFocused();
    await page.keyboard.press('Tab');
    await expect(ui.cards.nth(0), 'Tab の 2 回目').toBeFocused();

    await press('ArrowRight', 1);
    await press('ArrowDown', 4);
    // 最後の行が短くて、同じ列のカードがない：最後のカードで止まる
    await press('ArrowDown', 6);
    await press('ArrowDown', 6);
    await press('ArrowUp', 3);
    await press('ArrowLeft', 2);
    await press('ArrowUp', 2);
    await press('ArrowLeft', 1);
    await press('ArrowLeft', 0);
    await press('ArrowLeft', 0);
    await press('ArrowUp', 0);
    await press('ArrowRight', 1);
  });

  test('キーボード：矢印キーは、動けない端でも、ブラウザの既定の動き（一覧のスクロール）を止める。修飾キーつきの矢印と Home は、動かさず、止めない @AC-33', async ({
    page,
  }) => {
    await page.setViewportSize(THREE_COLUMN_SCREEN);
    await bootLibraryApp(page, { books: SEVEN_BOOKS });
    const ui = libraryLocators(page);
    await expect(ui.cards).toHaveCount(SEVEN_BOOKS.length);
    // 1 回目の Tab は、ツールバーの［取り込む］。2 回目で、最初のカードに入る
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(ui.cards.nth(0)).toBeFocused();

    // 先頭で、左と上（動けない）、そして、右（動ける）
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowUp');
    await expect(ui.cards.nth(0), '動けない矢印').toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(ui.cards.nth(1), '動ける矢印').toBeFocused();
    // 修飾キーつきの矢印は、1 つずつ。どれも、動かさない
    for (const modifier of ['Control', 'Alt', 'Shift', 'Meta']) {
      await page.keyboard.press(`${modifier}+ArrowRight`);
      await expect(ui.cards.nth(1), `${modifier} つき`).toBeFocused();
    }
    // 矢印以外のキー（Home）は、受け流す：選択は、そのまま
    await page.keyboard.press('Home');
    await expect(ui.cards.nth(1), 'Home').toBeFocused();

    // window まで届いたときの様子：修飾キーなしの矢印だけ、既定の動きが止められている
    expect(await recordedKeydowns(page)).toStrictEqual([
      { key: 'ArrowLeft', modifiers: [], defaultPrevented: true },
      { key: 'ArrowUp', modifiers: [], defaultPrevented: true },
      { key: 'ArrowRight', modifiers: [], defaultPrevented: true },
      { key: 'ArrowRight', modifiers: ['Control'], defaultPrevented: false },
      { key: 'ArrowRight', modifiers: ['Alt'], defaultPrevented: false },
      { key: 'ArrowRight', modifiers: ['Shift'], defaultPrevented: false },
      { key: 'ArrowRight', modifiers: ['Meta'], defaultPrevented: false },
      { key: 'Home', modifiers: [], defaultPrevented: false },
    ]);
  });

  test('キーボード：選んでいるカードだけが Tab の停止位置（tabindex 0）で、ほかは -1。フォーカスしたカードが選ばれる @AC-33', async ({
    page,
  }) => {
    await page.setViewportSize(THREE_COLUMN_SCREEN);
    await bootLibraryApp(page, { books: SEVEN_BOOKS });
    const ui = libraryLocators(page);

    // 何も選んでいないときは、先頭
    await expect(ui.cards.nth(0)).toHaveAttribute('tabindex', '0');
    for (const position of [1, 2, 3, 4, 5, 6]) {
      await expect(ui.cards.nth(position), String(position)).toHaveAttribute('tabindex', '-1');
    }

    // カードを押すと、本が開く（M3-03d。tests/ui/library-open.spec.ts）ので、選ぶのは、フォーカスで行う
    await ui.cards.nth(4).focus();
    await expect(ui.cards.nth(4)).toBeFocused();
    await expect(ui.cards.nth(4)).toHaveAttribute('tabindex', '0');
    await expect(ui.cards.nth(0)).toHaveAttribute('tabindex', '-1');

    // フォーカスで選んだカードから、矢印キーが動く
    await page.keyboard.press('ArrowUp');
    await expect(ui.cards.nth(1)).toBeFocused();
    await expect(ui.cards.nth(1)).toHaveAttribute('tabindex', '0');
    await expect(ui.cards.nth(4)).toHaveAttribute('tabindex', '-1');
  });

  test('選んでいるカードのフォーカス枠は、アクセントの色の 2px の線（3 つのテーマ） @AC-33', async ({
    page,
  }) => {
    for (const theme of THEMES) {
      await bootLibraryApp(page, { books: SAMPLE, theme });
      const ui = libraryLocators(page);
      await expect(ui.cards).toHaveCount(SAMPLE.length);

      await expect(ui.cards.nth(0), `${theme}：フォーカス前`).not.toBeFocused();
      // 1 回目の Tab は、ツールバーの［取り込む］。2 回目で、最初のカードに入る
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');

      await expect(ui.cards.nth(0), `${theme}：Tab の 2 回目`).toBeFocused();
      await expect(ui.cards.nth(0), theme).toHaveCSS('outline-style', 'solid');
      await expect(ui.cards.nth(0), theme).toHaveCSS('outline-width', FOCUS_RING_WIDTH);
      await expect(ui.cards.nth(0), theme).toHaveCSS(
        'outline-color',
        toCssRgb(THEME_COLORS[theme].accent),
      );
    }
  });

  test('配色：画面・ツールバー・書名・著者・進捗・棒・表紙の箱・代替表紙が、テーマの色の変数どおり（3 つのテーマ） @AC-33', async ({
    page,
  }) => {
    for (const theme of THEMES) {
      await bootLibraryApp(page, { books: SAMPLE, theme });
      const ui = libraryLocators(page);
      const colors = THEME_COLORS[theme];
      // 吾輩は猫である（番号 0。進捗 35%・表紙あり）と、羅生門（番号 1。表紙なし）
      const withCover = cardParts(ui.cardOfBook(0));
      const withoutCover = cardParts(ui.cardOfBook(1));
      const checks: readonly (readonly [string, Locator, string, string])[] = [
        ['画面の背景', ui.screen, 'background-color', toCssRgb(colors.bg)],
        ['ツールバーの背景', ui.toolbar, 'background-color', toCssRgb(colors.surface)],
        ['ツールバーの下の枠', ui.toolbar, 'border-bottom-color', toCssRgb(colors.border)],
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
      for (const [name, locator, property, value] of checks) {
        await expect(locator, `${theme}：${name}`).toHaveCSS(property, value);
      }
      // 色の値そのものの組み合わせ：棒の進んだ分と地は、はっきり区別できる（非テキストの 3:1）
      expect(contrastRatio(colors.accent, colors.surface), `${theme}：棒`).toBeGreaterThanOrEqual(
        3,
      );
      expect(contrastRatio(colors.border, colors.bg), `${theme}：枠`).toBeGreaterThanOrEqual(3);
    }
  });

  test('3 つのテーマで、axe のコントラスト違反が 0 件（本のある状態と、読み込み失敗の状態） @AC-33', async ({
    page,
  }) => {
    // 本のある状態で検査する文字：書名 5・著者 5・進捗 5・代替表紙 3（表紙なし 2 + 壊れた表紙 1）
    const textsWithBooks = 15;
    // 失敗の状態：見出しと、［再試行］、専用の案内
    const textsOnError = 3;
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
      await bootLibraryApp(page, { books: SAMPLE, theme });
      await expect(libraryLocators(page).cards).toHaveCount(SAMPLE.length);
      await expect(cardParts(libraryLocators(page).cardOfBook(4)).altCover).toBeVisible();
      await check(`${theme}：本のある状態`, textsWithBooks);

      await bootLibraryApp(page, {
        books: SAMPLE,
        theme,
        libraryFailure: { code: 'SCHEMA_UNKNOWN' },
      });
      await expect(libraryLocators(page).errorGuidance).toBeVisible();
      await check(`${theme}：読み込み失敗の状態`, textsOnError);
    }
  });
});
