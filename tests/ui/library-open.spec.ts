import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  bookUrlAskedBookIds,
  bootLibraryApp,
  engineOpenCalls,
  failMarkOpened,
  holdImports,
  libraryBookId,
  libraryLocators,
  type LibraryBookSpec,
  markOpenedAsked,
  noticeCodes,
  releaseImport,
  setNow,
  setPick,
} from './support/library-app.ts';
import { APP_UNDER_TEST } from './support/reader-app.ts';

// 蔵書のカードから、本を開く（M3-03d。詳細設計§11.5・§11.8「本を開く」、UI設計書§3.1「S-01 から本を開く」、テスト計画書§5.39）。
// アプリの殻（`mountApp`）を、メモリ用のポートと偽エンジン（本文は描かない）で動かし、カードを押す（クリック・`Enter`・`Space`）と、
// 読書の画面（S-02）に替わり、［蔵書へ戻る］で戻ると、いま開いた本が先頭に並ぶことを確かめる。時計（`Ports.clock`）・偽エンジンの
// `open` の失敗・保存先の `markOpened` の失敗は、足場（tests/ui/support/library-app.ts）が、ページの中で決める。
// 見た目は変えていない（カードも読書の画面も、そのまま）ので、画像比較はない。
//
// あえてやらなかったこと：
// - 本物のエンジン（foliate-js）と合成EPUBで、本文が出るところまで確かめること。本文の表示は reader-*.spec.ts、実 Electron での
//   通しは M3-04c の E2E。ここで確かめるのは、カードと読書の画面の切り替えと、蔵書の並びの更新。
// - 戻ったあとの、カードの進捗の更新（M3-03e）。
// - 戻ったときのフォーカス（M3-10c）。選択が先頭に戻る（取り付け直し）ことだけを、`Tab` の停止位置で確かめる。

/** 蔵書の 3 冊（番号 0・1・2）。0・1 は既読（最後に開いた日がある）、2 は未読。並びは、最後に開いた日の新しい順、未読は、そのあと。 */
const SHELF: LibraryBookSpec[] = [
  {
    title: '吾輩は猫である',
    authors: ['夏目漱石'],
    progress: 0.35,
    lastOpenedAt: '2026-03-01T00:00:00.000Z',
    cover: 'image',
  },
  {
    title: '羅生門',
    authors: ['芥川龍之介'],
    progress: 0.1,
    lastOpenedAt: '2026-02-01T00:00:00.000Z',
  },
  {
    title: '山椒大夫',
    authors: ['森鴎外'],
    progress: null,
    importedAt: '2026-01-15T00:00:00.000Z',
  },
];

/** 取り込み中に、蔵書へ加わる本（ファイル選択の番号 0。蔵書の番号は、`SHELF` の続きの 3）。 */
const IMPORTABLE: LibraryBookSpec[] = [
  {
    title: '舞姫',
    authors: ['森鴎外'],
    progress: null,
    importedAt: '2026-06-02T00:00:00.000Z',
  },
];

/** 表紙も著者もない本（代替表紙・著者なしの表示）。 */
const BARE_BOOK: LibraryBookSpec = { title: '無名の本', authors: [], progress: null };

/** 時計の日時。最初の 1 冊目、2 冊目の順に、進める。どちらも、蔵書のどの本の最後に開いた日よりも、あと。 */
const FIRST_AT = '2026-12-12T03:00:00.000Z';
const SECOND_AT = '2026-12-12T04:00:00.000Z';

/** 偽エンジンの `open` が返す失敗。 */
const OPEN_FAILURE = { code: 'NOT_FOUND', detail: '壊れた本' } as const;
/** 保存先の `markOpened` が返す失敗。 */
const MARK_OPENED_FAILURE = { code: 'IO', detail: '索引に書けない' } as const;

/** 読書の画面の部品（UI設計書§7）。 */
function readerLocators(page: Page): { screen: Locator; title: Locator; back: Locator } {
  const root = page.getByTestId(APP_UNDER_TEST);
  return {
    screen: root.getByTestId('reader-screen'),
    title: root.getByTestId('book-title'),
    back: root.getByTestId('back-to-library'),
  };
}

/** 並んでいるカードの本の番号（`libraryBookId` の番号）を、並びの順に。 */
function cardOrder(page: Page): Promise<(string | null)[]> {
  return libraryLocators(page).cards.evaluateAll((elements) =>
    elements.map((element) => element.getAttribute('data-book-id')),
  );
}

const idsOf = (...indices: number[]): string[] => indices.map((index) => libraryBookId(index));

/** ストアの本の番号の並び（ストアの順。画面の外から、取り込みが終わったことを待つため）。 */
function bookIdsInStore(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    window.libraryApp.mounted.stores.library.getState().books.map((book) => book.id),
  );
}

/** 蔵書のストアの、その本の `lastOpenedAt`。 */
function lastOpenedAtOf(page: Page, bookIndex: number): Promise<string | null | undefined> {
  return page.evaluate(
    (id) =>
      window.libraryApp.mounted.stores.library.getState().books.find((book) => book.id === id)
        ?.lastOpenedAt,
    libraryBookId(bookIndex),
  );
}

/** 先頭のカードに、`Tab` でフォーカスを入れる（1 回目の `Tab` は、ツールバーの［取り込む］）。 */
async function tabToFirstCard(page: Page): Promise<void> {
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(libraryLocators(page).cards.nth(0)).toBeFocused();
}

test.describe('蔵書から本を開く（M3-03d）', () => {
  // ---- 開く ----

  test('クリック：カードを押すと、読書の画面に替わり、蔵書の画面は外れる。押した本を、1 回だけ開く @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SHELF });
    const ui = libraryLocators(page);
    const reader = readerLocators(page);

    await ui.cardOfBook(1).click();

    await expect(reader.title).toHaveText('羅生門');
    await expect(reader.screen).toBeVisible();
    await expect(ui.screen).toHaveCount(0);
    expect(await engineOpenCalls(page)).toBe(1);
    expect(await bookUrlAskedBookIds(page)).toStrictEqual(idsOf(1));
  });

  test('選んでいるカード（先頭）とは別のカードが押されたら（フォーカスが移らなくても）、押したカードの本を開く @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SHELF });
    const ui = libraryLocators(page);
    const reader = readerLocators(page);
    // 先頭のカードにフォーカスを入れて、選択を、先頭にしておく。選択が空の最初の状態では、「選択のカードを開く」誤りと、
    // 「押したカードを開く」正しい動きの、どちらも、押したカードを開くので、区別がつかない
    await tabToFirstCard(page);

    // フォーカスを動かさずに、クリックのイベントだけを、3 番目のカードに届ける
    await ui.cardOfBook(2).dispatchEvent('click');

    await expect(reader.title).toHaveText('山椒大夫');
    expect(await bookUrlAskedBookIds(page)).toStrictEqual(idsOf(2));
  });

  test('表紙も著者もない本（代替表示）も、同じように開ける @AC-01', async ({ page }) => {
    await bootLibraryApp(page, { books: [BARE_BOOK] });
    const ui = libraryLocators(page);
    const reader = readerLocators(page);

    await ui.cards.nth(0).click();

    await expect(reader.title).toHaveText('無名の本');
    await expect(ui.screen).toHaveCount(0);
    expect(await bookUrlAskedBookIds(page)).toStrictEqual(idsOf(0));
  });

  test('取り込み中でも、カードを押せば開く。取り込みは続き、終わると、取り込んだ本が、戻った蔵書に並ぶ @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SHELF, importable: IMPORTABLE, now: FIRST_AT });
    const ui = libraryLocators(page);
    const reader = readerLocators(page);
    await setPick(page, { kind: 'sources', indices: [0] });
    await holdImports(page, true);
    await ui.importButton.click();
    await expect(ui.importProgress).toHaveText('1冊中1冊目');

    // 先頭ではない本（2 番目）を開く：記録が断られると、戻ったときに先頭へ上がらないので、記録の有無が、並びに出る
    await ui.cardOfBook(1).click();
    await expect(reader.title).toHaveText('羅生門');
    // 取り込みの途中でも、開いた記録は、断られずに、その場で保存先へ渡る
    await expect
      .poll(() => markOpenedAsked(page))
      .toStrictEqual([{ bookId: libraryBookId(1), at: FIRST_AT }]);

    await releaseImport(page);
    await expect.poll(async () => (await bookIdsInStore(page)).length).toBe(4);
    await reader.back.click();

    // 取り込みの結果（D-01）が、戻った蔵書の画面で開く。閉じてから、並びを見る
    await expect(ui.importResult).toBeVisible();
    await ui.importResultClose.click();
    await expect(ui.cards).toHaveCount(4);
    const order = await cardOrder(page);
    expect(order[0]).toBe(libraryBookId(1));
    expect(order).toContain(libraryBookId(3));
    expect(await lastOpenedAtOf(page, 1)).toBe(FIRST_AT);
  });

  // ---- キーボード ----

  test('キーボード：`Tab` でカードにフォーカスを入れ、`Enter` を押すと、その本を開く @AC-33', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SHELF });
    const reader = readerLocators(page);
    await tabToFirstCard(page);

    await page.keyboard.press('Enter');

    await expect(reader.title).toHaveText('吾輩は猫である');
    expect(await bookUrlAskedBookIds(page)).toStrictEqual(idsOf(0));
  });

  test('キーボード：`Space` でも、その本を開く @AC-33', async ({ page }) => {
    await bootLibraryApp(page, { books: SHELF });
    const reader = readerLocators(page);
    await tabToFirstCard(page);

    await page.keyboard.press('Space');

    await expect(reader.title).toHaveText('吾輩は猫である');
    expect(await bookUrlAskedBookIds(page)).toStrictEqual(idsOf(0));
  });

  test('キーボード：矢印キーで動かした先のカードで `Enter` を押すと、動かした先の本を開く @AC-33', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SHELF });
    const ui = libraryLocators(page);
    const reader = readerLocators(page);
    await tabToFirstCard(page);
    await page.keyboard.press('ArrowRight');
    await expect(ui.cards.nth(1)).toBeFocused();

    await page.keyboard.press('Enter');

    await expect(reader.title).toHaveText('羅生門');
    expect(await bookUrlAskedBookIds(page)).toStrictEqual(idsOf(1));
  });

  // ---- 戻ったとき ----

  test('未読の本を開いて戻ると、その本が先頭に並び、もとの先頭は 2 番目になる。ほかの本の順は、そのまま @AC-31', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SHELF, now: FIRST_AT });
    const ui = libraryLocators(page);
    const reader = readerLocators(page);
    expect(await cardOrder(page), '開く前').toStrictEqual(idsOf(0, 1, 2));

    await ui.cardOfBook(2).click();
    await expect(reader.title).toHaveText('山椒大夫');
    await reader.back.click();

    await expect(ui.screen).toBeVisible();
    expect(await cardOrder(page)).toStrictEqual(idsOf(2, 0, 1));
    expect(await lastOpenedAtOf(page, 2)).toBe(FIRST_AT);
    expect(await lastOpenedAtOf(page, 0), 'ほかの本は、そのまま').toBe('2026-03-01T00:00:00.000Z');
    expect(await markOpenedAsked(page)).toStrictEqual([{ bookId: libraryBookId(2), at: FIRST_AT }]);
    expect(await noticeCodes(page)).toStrictEqual([]);
  });

  test('続けて 2 冊を開いて戻ると、あとに開いた本が先頭、その次が先に開いた本になる @AC-31', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SHELF, now: FIRST_AT });
    const ui = libraryLocators(page);
    const reader = readerLocators(page);

    await ui.cardOfBook(2).click();
    await expect(reader.title).toHaveText('山椒大夫');
    await reader.back.click();
    await expect(ui.screen).toBeVisible();

    await setNow(page, SECOND_AT);
    await ui.cardOfBook(1).click();
    await expect(reader.title).toHaveText('羅生門');
    await reader.back.click();

    await expect(ui.screen).toBeVisible();
    expect(await cardOrder(page)).toStrictEqual(idsOf(1, 2, 0));
    expect(await markOpenedAsked(page)).toStrictEqual([
      { bookId: libraryBookId(2), at: FIRST_AT },
      { bookId: libraryBookId(1), at: SECOND_AT },
    ]);
  });

  test('戻ったとき、`Tab` の停止位置は、先頭のカード（いま開いた本）。選択は、取り付け直しで先頭に戻る @AC-31', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SHELF, now: FIRST_AT });
    const ui = libraryLocators(page);
    const reader = readerLocators(page);
    // 3 番目のカードを選んでから、開く
    await ui.cards.nth(2).focus();
    await expect(ui.cards.nth(2)).toHaveAttribute('tabindex', '0');
    await page.keyboard.press('Enter');
    await expect(reader.title).toHaveText('山椒大夫');

    await reader.back.click();

    await expect(ui.screen).toBeVisible();
    await expect(ui.cards.nth(0)).toHaveAttribute('data-book-id', libraryBookId(2));
    await expect(ui.cards.nth(0)).toHaveAttribute('tabindex', '0');
    await expect(ui.cards.nth(1)).toHaveAttribute('tabindex', '-1');
    await expect(ui.cards.nth(2)).toHaveAttribute('tabindex', '-1');
  });

  // ---- 失敗 ----

  test('開けなかったとき（エンジンの open が失敗）は、蔵書の画面に戻り、失敗の通知が 1 件。記録はせず、並びは変わらない @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SHELF, now: FIRST_AT, openFailure: OPEN_FAILURE });
    const ui = libraryLocators(page);

    await ui.cardOfBook(2).click();

    await expect.poll(() => noticeCodes(page)).toStrictEqual(['NOT_FOUND']);
    await expect(ui.screen).toBeVisible();
    await expect(readerLocators(page).screen).toHaveCount(0);
    expect(await engineOpenCalls(page)).toBe(1);
    expect(await markOpenedAsked(page), '開けなかった本は、記録しない').toStrictEqual([]);
    expect(await cardOrder(page)).toStrictEqual(idsOf(0, 1, 2));
    expect(await lastOpenedAtOf(page, 2)).toBeNull();
  });

  test('記録（markOpened）が失敗しても、読書の画面は、そのまま。通知が 1 件で、戻っても並びは変わらない @AC-01', async ({
    page,
  }) => {
    await bootLibraryApp(page, { books: SHELF, now: FIRST_AT });
    const ui = libraryLocators(page);
    const reader = readerLocators(page);
    await failMarkOpened(page, MARK_OPENED_FAILURE);

    await ui.cardOfBook(2).click();

    await expect.poll(() => noticeCodes(page)).toStrictEqual(['IO']);
    await expect(reader.screen).toBeVisible();
    await expect(reader.title).toHaveText('山椒大夫');
    expect(await markOpenedAsked(page)).toStrictEqual([{ bookId: libraryBookId(2), at: FIRST_AT }]);

    await reader.back.click();
    await expect(ui.screen).toBeVisible();
    expect(await cardOrder(page), '記録されていないので、並びは、そのまま').toStrictEqual(
      idsOf(0, 1, 2),
    );
    expect(await lastOpenedAtOf(page, 2)).toBeNull();
  });
});
