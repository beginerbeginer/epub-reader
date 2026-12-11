import { expect, type Page, test, type TestInfo } from '@playwright/test';
import { POSITION_MAX_INTERVAL_MS } from '../../src/shared/constants.ts';
import type { Cfi } from '../../src/shared/types/ids.ts';
import type { ReadingPosition } from '../../src/shared/types/user-data.ts';
import { registerPageErrorGuard } from '../engine/support/sp02-common.ts';
import {
  firstVisibleParagraph,
  paragraphOrder,
  visibleParagraphIds,
} from './support/body-position.ts';
import {
  bootReaderApp,
  type ExpectedBook,
  flushPosition,
  goToTocItem,
  loadExpectedBook,
  moveReader,
  openBook,
  readerLocators,
  type SavedPosition,
  savedCfiOf,
  savedPositionOf,
  settlePosition,
} from './support/reader-app.ts';

// 読書位置の保存と復元（M3-12a-2。詳細設計§11.2、テスト計画書§5.11）。
// アプリの殻（`mountApp`）を、実物のアダプタ（FoliateEngine）と、メモリ用の保存先、合成EPUB F-03（横書き）で動かし、
// 位置の通知から保存、保存から復元までが、つながって動くことを確かめる。保存の規則（待ち時間、書き込みの順序、失敗の扱い）は、
// 単体試験（tests/unit/position-saver.test.ts）が済ませている。ここでは、実物のアダプタが出す通知の理由（`user`・`jump`・
// `restore`・`layout`）を、保存の規則が正しく仕分けることを見る。
//
// あえてやらなかったこと：
// - 実際のファイルへの保存、アプリの終了と起動、強制終了。メモリ用の保存先はページの中にあり、再読み込みで消える。
//   「再起動」は、1回目の実行が保存した位置を試験が取り出し、ページを開き直したアプリの蔵書に入れて表す（保存された値
//   そのものを、次の起動へ渡す）。実物の保存と終了時の保存待ちは、M3-12b・M2-06 の E2E。
// - 縦書きの本の復元。エンジン契約試験が、SP-02 の条件（目印と画面の大きさの組み合わせ）で、F-04・草枕まで確かめている。
// - 保存が失敗するとき。単体試験（PositionSaver、ReaderService）が確かめている。
// - 一定の時間（`waitForTimeout`）を待つこと。待つのは、位置の通知が静かになるまで（`settlePosition`）と、結果が変わる
//   まで（`expect.poll`）。
// - 試験の題名を、ループで作ること。題名が文字列の定数でないと、タグ（@AC-xx）を読めない（pnpm check:trace）。

/** 起動し直すときの、画面の大きさ（最初は 1280×800。幅も高さも小さくして、行や頁の切れ目を変える）。 */
const NARROW_VIEWPORT = { width: 900, height: 700 } as const;
/** 起動し直すときの、文字の倍率（最初は 1。UI設計書§5 の範囲内で、頁の数が変わるほど大きくする）。 */
const LARGER_FONT_SCALE = 1.5;
/** 自動の保存を待つ上限（ms）。保存の待ち時間の上限（`POSITION_MAX_INTERVAL_MS`）の2倍で、遅い環境でも足りる。 */
const AUTO_SAVE_TIMEOUT_MS = POSITION_MAX_INTERVAL_MS * 2;
/** 解釈できない位置（CFI ではない文字列）。 */
const UNPARSABLE_CFI = 'これはCFIではない' as Cfi;
/** 存在しない章を指す位置（この本は、章が3つ）。 */
const MISSING_CHAPTER_CFI = 'epubcfi(/6/998!/4/2/1:0)' as Cfi;

/** 保存の目印にする、第2章の中ほどの段落。 */
interface Mark {
  /** 章の見出し（目次の項目の見出し）。 */
  chapterTitle: string;
  paragraphId: string;
}

/** 第2章（30段落）の、真ん中の段落。章の先頭・末尾でも、目次の項目でもない（章の先頭へ戻るだけの復元を、見逃さない）。 */
function markOf(expected: ExpectedBook): Mark {
  const chapter = expected.chapters[1];
  if (chapter === undefined) throw new Error('第2章が、期待値にない');
  const paragraph = chapter.paragraphs[Math.floor(chapter.paragraphs.length / 2)];
  if (paragraph === undefined) throw new Error('第2章に、段落がない');
  return { chapterTitle: chapter.title, paragraphId: paragraph.id };
}

interface Reading {
  expected: ExpectedBook;
  /** 本全体の段落IDを、読む順に並べたもの。 */
  order: string[];
}

/** 本を蔵書に置いてアプリを描き（`savedPosition` があれば、保存された位置を持った起動）、本を開いて、位置の通知が静かになるまで待つ。 */
async function openReader(
  page: Page,
  testInfo: TestInfo,
  options: { savedPosition?: SavedPosition; fontScale?: number } = {},
): Promise<Reading> {
  const expected = await loadExpectedBook(page, testInfo);
  await bootReaderApp(page, testInfo, {
    theme: 'light',
    ...(options.fontScale === undefined ? {} : { settings: { fontScale: options.fontScale } }),
    ...(options.savedPosition === undefined ? {} : { savedPosition: options.savedPosition }),
  });
  expect(await openBook(page)).toStrictEqual({ ok: true });
  await expect(readerLocators(page).title).toHaveText(expected.title);
  await settlePosition(page);
  return { expected, order: paragraphOrder(expected) };
}

/** 窓口が作ったエンジンを動かして、位置の通知が静かになるまで待つ。 */
async function turn(page: Page, move: 'next'): Promise<void> {
  await moveReader(page, move);
  await settlePosition(page);
}

/** 通知帯に出る通知（`uiStore`）。 */
function noticesOf(page: Page): Promise<unknown[]> {
  return page.evaluate(() => window.readerApp.mounted.stores.ui.getState().notices);
}

/** 読書のストアの、最後に届いた位置の通知の CFI。 */
function storeCfiOf(page: Page): Promise<string | null> {
  return page.evaluate(
    () => window.readerApp.mounted.stores.reader.getState().position?.cfi ?? null,
  );
}

/** 設定のストアの、文字の倍率を書き換える（表示設定のパネル〔M3-14〕が、同じストアに書く）。 */
function setFontScale(page: Page, fontScale: number): Promise<void> {
  return page.evaluate((scale) => {
    const settings = window.readerApp.mounted.stores.settings;
    settings.getState().setSettings({ ...settings.getState().settings, fontScale: scale });
  }, fontScale);
}

/**
 * 目印の段落が、画面に見えているか。組み直しの最中は、本文の文書が一瞬無いので、そのときは false（結果を待つ
 * `expect.poll` が、例外で止まらないように）。
 */
async function isMarkVisible(page: Page, paragraphId: string): Promise<boolean> {
  try {
    return (await visibleParagraphIds(page)).includes(paragraphId);
  } catch {
    return false;
  }
}

/**
 * 1回目の起動：第2章の中ほどの目印へ移動し、通常終了（`flush`）して、保存された位置を返す。
 * 移動の理由は `jump`（目次と同じ `href#id`）。保存された位置は、保存先から読む。
 */
async function saveMarkPosition(
  page: Page,
  testInfo: TestInfo,
): Promise<{ saved: ReadingPosition; mark: Mark; chapterText: string; reading: Reading }> {
  const reading = await openReader(page, testInfo);
  const mark = markOf(reading.expected);
  expect(await goToTocItem(page, mark.chapterTitle, mark.paragraphId)).toStrictEqual({
    found: true,
    ok: true,
  });
  await settlePosition(page);
  expect(await visibleParagraphIds(page), '移動した先に、目印が見える').toContain(mark.paragraphId);
  const chapterText = (await readerLocators(page).chapter.textContent()) ?? '';
  expect(chapterText, '章名の表示が、空でない').not.toBe('');

  expect(await flushPosition(page), '通常終了：保留中の位置を保存して、成功を返す').toStrictEqual({
    ok: true,
  });
  const saved = await savedPositionOf(page);
  if (saved === null) throw new Error('通常終了のあとに、位置が保存されていない');
  return { saved, mark, chapterText, reading };
}

test.describe('読書位置の保存と復元（F-03。メモリ用の保存先）', () => {
  registerPageErrorGuard();

  test('初回（保存した位置がない）は、本の最初の段落が見え、通知は0件。開いただけでは、何も保存しない @AC-29', async ({
    page,
  }, testInfo) => {
    const { order } = await openReader(page, testInfo);

    expect((await firstVisibleParagraph(page, order)).id, '本の最初の段落が見える').toBe(order[0]);
    expect(await noticesOf(page), '位置の復元の通知がない').toStrictEqual([]);
    expect(await flushPosition(page)).toStrictEqual({ ok: true });
    expect(await savedPositionOf(page), '開いただけでは、位置を保存しない').toBeNull();
  });

  test('第2章の中ほどの目印へ移動して通常終了し、画面の幅と文字の大きさを変えて起動し直しても、同じ章の同じ目印が画面に見える。復元の途中の通知は、保存しない @AC-13 @AC-29', async ({
    page,
  }, testInfo) => {
    const { saved, mark, chapterText } = await saveMarkPosition(page, testInfo);

    // 再起動：保存された位置を持って、違う画面の大きさ・文字の大きさで、アプリを起動し直す
    await page.setViewportSize(NARROW_VIEWPORT);
    await openReader(page, testInfo, { savedPosition: saved, fontScale: LARGER_FONT_SCALE });

    expect(await visibleParagraphIds(page), '同じ目印が、画面に見える').toContain(mark.paragraphId);
    await expect(readerLocators(page).chapter, '同じ章の名前が出る').toHaveText(chapterText);
    expect(await noticesOf(page), '位置の復元の通知がない').toStrictEqual([]);
    expect(await flushPosition(page)).toStrictEqual({ ok: true });
    expect(
      await savedCfiOf(page),
      '復元の途中の通知（restore・layout）で、保存された位置を上書きしない',
    ).toBe(saved.cfi);
  });

  test('復元したあとで、文字の大きさと画面の幅を続けて変えても、目印は画面に見え続け、保存された位置は上書きされない @AC-13', async ({
    page,
  }, testInfo) => {
    const { saved, mark } = await saveMarkPosition(page, testInfo);
    await openReader(page, testInfo, { savedPosition: saved });
    expect(await visibleParagraphIds(page), '復元した直後に、目印が見える').toContain(
      mark.paragraphId,
    );

    await setFontScale(page, LARGER_FONT_SCALE);
    await expect
      .poll(() => isMarkVisible(page, mark.paragraphId), {
        message: '文字を大きくしても、目印が見え続ける',
      })
      .toBe(true);
    await page.setViewportSize(NARROW_VIEWPORT);
    await expect
      .poll(() => isMarkVisible(page, mark.paragraphId), {
        message: '画面を狭くしても、目印が見え続ける',
      })
      .toBe(true);
    await settlePosition(page);

    expect(await flushPosition(page)).toStrictEqual({ ok: true });
    expect(await savedCfiOf(page), '組み直しの通知（layout）で、保存された位置を上書きしない').toBe(
      saved.cfi,
    );
  });

  test('保存された位置が無効（解釈できない・存在しない章）でも、本は開き、本の最初の段落が見え、通知が1件。元の位置を上書きせず、利用者が動かしたあとに、新しい位置を保存する @AC-29', async ({
    page,
  }, testInfo) => {
    const invalidPositions: { name: string; cfi: Cfi }[] = [
      { name: '解釈できない文字列', cfi: UNPARSABLE_CFI },
      { name: '存在しない章', cfi: MISSING_CHAPTER_CFI },
    ];

    for (const invalid of invalidPositions) {
      await test.step(invalid.name, async () => {
        const { order } = await openReader(page, testInfo, {
          savedPosition: { cfi: invalid.cfi, progress: 0.5, chapterTitle: '第2章 海沿いの道' },
        });

        expect((await firstVisibleParagraph(page, order)).id, '本の最初の段落が見える').toBe(
          order[0],
        );
        const restoreFailed = [
          {
            id: 'position-restore-failed',
            code: 'POSITION_RESTORE_FAILED',
            retryable: false,
            dismissible: true,
          },
        ];
        expect(await noticesOf(page), '位置の復元ができなかったことを、通知する').toStrictEqual(
          restoreFailed,
        );
        expect(await flushPosition(page)).toStrictEqual({ ok: true });
        expect(await savedCfiOf(page), '開いた直後の仮の位置で、元の位置を上書きしない').toBe(
          invalid.cfi,
        );

        await turn(page, 'next');
        expect(await flushPosition(page)).toStrictEqual({ ok: true });
        const moved = await savedCfiOf(page);
        expect(moved, '利用者が進めたら、新しい位置に置き換わる').not.toBe(invalid.cfi);
        expect(moved?.startsWith('epubcfi('), '新しい位置は、CFI').toBe(true);
        expect(await noticesOf(page), '通知は、利用者が閉じるまで残る').toStrictEqual(
          restoreFailed,
        );
      });
    }
  });

  test('開いて「進む」と、待ち時間のあとで、通常終了を待たずに保存される。保存された位置は、読書のストアの最後の位置と同じ @AC-13', async ({
    page,
  }, testInfo) => {
    await openReader(page, testInfo);
    expect(await savedPositionOf(page), '開いた直後は、まだ保存していない').toBeNull();

    await turn(page, 'next');

    await expect
      .poll(() => savedCfiOf(page), {
        message: '待ち時間のあとで、自動で保存される',
        timeout: AUTO_SAVE_TIMEOUT_MS,
      })
      .not.toBeNull();
    expect(await savedCfiOf(page)).toBe(await storeCfiOf(page));
  });

  test('目印へ移動して蔵書へ戻ると、待ち時間を待たずに保存される。もう一度開くと、同じ目印が画面に見える @AC-13', async ({
    page,
  }, testInfo) => {
    const reading = await openReader(page, testInfo);
    const mark = markOf(reading.expected);
    expect(await goToTocItem(page, mark.chapterTitle, mark.paragraphId)).toStrictEqual({
      found: true,
      ok: true,
    });
    await settlePosition(page);
    expect(await visibleParagraphIds(page)).toContain(mark.paragraphId);

    await page.evaluate(() => window.readerApp.mounted.actions.backToLibrary());
    await expect(readerLocators(page).library, '蔵書の画面に戻る').toBeVisible();
    expect(await savedCfiOf(page), '閉じるときに、保留中の位置を保存する').not.toBeNull();

    expect(await openBook(page)).toStrictEqual({ ok: true });
    await settlePosition(page);
    expect(await visibleParagraphIds(page), '開き直すと、同じ目印が見える').toContain(
      mark.paragraphId,
    );
  });
});
