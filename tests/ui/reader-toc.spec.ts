import { expect, type Locator, type Page, test, type TestInfo } from '@playwright/test';
import {
  bodyFrame,
  expectInViewport,
  expectNotInViewport,
} from '../engine/support/engine-harness.ts';
import { registerPageErrorGuard } from '../engine/support/sp02-common.ts';
import { contrastRatio, toCssRgb } from '../unit/support/contrast.ts';
import { THEME_COLORS, THEMES } from '../unit/support/theme-values.ts';
import {
  bootReaderApp,
  type ExpectedBook,
  type ExpectedTocItem,
  goToTocItem,
  loadExpectedBook,
  moveReader,
  openBook,
  readerLocators,
  settlePosition,
} from './support/reader-app.ts';

// 目次パネル（S-02a。M3-11a・M3-11b。UI設計書§3.2、詳細設計§11.5、テスト計画書§5.14）。読書の画面を組み立てた状態で、
// 目次パネルの開閉、階層、現在の章の強調、空の状態、位置、色（M3-11a）と、項目を選ぶと移動すること（M3-11b）を
// 確かめる。フォーカスの移動・閉じ込め・Esc（M3-10c）は、ここでは確かめない。
//
// 期待する目次は、合成EPUBの期待値の JSON（loadExpectedBook）から読む（試験の対象のコードに頼らない）。
//
// あえてやらなかったこと：
// - 時間（ms）で待つこと。開閉は、要素が出る・消えるのを待つ（`expect` の再試行）。位置の通知は、フレームの数で静かに
//   なるのを待つ（`settlePosition`）。
// - 試験の題名を、ループで作ること。題名が文字列の定数でないと、タグ（@AC-xx）を読めない（pnpm check:trace）。

/** パネルの幅（px）。UI設計書§3.2。 */
const PANEL_WIDTH_PX = 320;
/** 現在の章の項目の左の線の太さ。UI設計書§3.2。 */
const CURRENT_BAR_WIDTH = '3px';
/** 太字と見なす `font-weight` の下限（`bold` は 700）。 */
const BOLD_WEIGHT = 700;
/** 文字と背景の比の下限（WCAG 2.2 の 1.4.3）。 */
const TEXT_CONTRAST = 4.5;
/** 文字でない部品（線）と背景の比の下限（WCAG 2.2 の 1.4.11）。 */
const GRAPHIC_CONTRAST = 3;
/** 矩形の比較の許容（px）。サブピクセルの丸め。 */
const BOX_TOLERANCE_PX = 0.5;
/** パネルの高さにおさまらない、長い目次の項目数。 */
const LONG_TOC_ITEMS = 80;
/** 項目の余白（上下・左）。`reader.css` の `.toc-item`。 */
const ITEM_PADDING_Y = '4px';
const ITEM_PADDING_LEFT = '8px';
/** 項目の右端から、押す位置までの内側の距離（px）。文字のない場所を押す。 */
const CLICK_MARGIN_PX = 4;
/** 背景が透明のときの、計算済みの `background-color`。 */
const TRANSPARENT = 'rgba(0, 0, 0, 0)';
/** フォーカス枠の太さ。UI設計書§6.4。 */
const FOCUS_RING_WIDTH = '2px';
/** 本を開いた直後に、画面に出ている段落（第1章の最初の段落）。 */
const FIRST_PARAGRAPH = 'p-1-1';

interface FlatItem {
  label: string;
  depth: number;
}

/** 期待値の目次を、読む順（深さ優先）の、名前と階層（最上位が 1）に開く。 */
function flatten(items: readonly ExpectedTocItem[], depth = 1): FlatItem[] {
  return items.flatMap((item) => [
    { label: item.title, depth },
    ...flatten(item.children, depth + 1),
  ]);
}

/** 本を蔵書に置いてアプリを描き、本を開き、位置の通知が静かになるまで待つ。 */
async function openReader(
  page: Page,
  testInfo: TestInfo,
  theme: 'light' | 'dark' | 'sepia' = 'light',
): Promise<ExpectedBook> {
  const expected = await loadExpectedBook(page, testInfo, 'F-03');
  await bootReaderApp(page, testInfo, { theme, book: 'F-03' });
  expect(await openBook(page)).toStrictEqual({ ok: true });
  await expect(readerLocators(page).title).toHaveText(expected.title);
  await settlePosition(page);
  return expected;
}

/** 画面に出ている目次の項目を、読む順の、名前と階層にする。 */
function shownItems(page: Page): Promise<FlatItem[]> {
  return readerLocators(page).tocItems.evaluateAll((elements) =>
    elements.map((element) => ({
      label: element.textContent,
      depth: Number(element.getAttribute('data-depth')),
    })),
  );
}

/** 現在の章（`aria-current="true"`）の項目の名前。 */
function currentLabels(page: Page): Promise<string[]> {
  return readerLocators(page)
    .panel.locator('[aria-current="true"]')
    .evaluateAll((elements) => elements.map((element) => element.textContent));
}

async function boxOf(
  locator: ReturnType<typeof readerLocators>['panel'],
): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('要素が、画面に出ていない');
  return box;
}

test.describe('S-02a 目次パネル：開閉と中身（F-03）', () => {
  registerPageErrorGuard();

  test('本を開いた直後は閉じている。［目次］で開閉し（押された状態を示す）、Cmd＋1 でも開閉する @AC-11', async ({
    page,
  }, testInfo) => {
    await openReader(page, testInfo);
    const ui = readerLocators(page);

    await expect(ui.panel, '開く前は、パネルが無い').toHaveCount(0);
    await expect(ui.openToc, '開く前は、押されていない').toHaveAttribute('aria-pressed', 'false');

    await ui.openToc.click();
    await expect(ui.panel, '［目次］で、パネルが出る').toHaveCount(1);
    await expect(ui.panel).toHaveAttribute('data-panel', 'toc');
    await expect(ui.openToc, '開いている間は、押されている').toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await ui.openToc.click();
    await expect(ui.panel, '同じボタンで、閉じる').toHaveCount(0);
    await expect(ui.openToc).toHaveAttribute('aria-pressed', 'false');

    await page.keyboard.press('Meta+1');
    await expect(ui.panel, 'Cmd＋1 で、開く').toHaveCount(1);
    await expect(ui.openToc).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Meta+1');
    await expect(ui.panel, 'Cmd＋1 で、閉じる').toHaveCount(0);
  });

  test('目次の項目が、期待値の名前・順序・階層（章が 1、節が 2）で、入れ子の一覧に並ぶ @AC-11', async ({
    page,
  }, testInfo) => {
    const expected = await openReader(page, testInfo);
    const ui = readerLocators(page);
    await ui.openToc.click();

    const flat = flatten(expected.toc);
    await expect(ui.tocItems, '項目の数').toHaveCount(flat.length);
    expect(await shownItems(page), '名前・順序・階層が、期待値と同じ').toStrictEqual(flat);
    expect(
      flat.map((item) => item.depth),
      '期待値に、2つの階層がある（試験の前提）',
    ).toContain(2);

    const withChildren = expected.toc.filter((item) => item.children.length > 0).length;
    await expect(ui.panel.locator('ul ul'), '節を持つ項目の数だけ、入れ子の一覧がある').toHaveCount(
      withChildren,
    );
    await expect(ui.panel.getByRole('heading', { name: '目次' }), '見出し「目次」').toHaveCount(1);
    await expect(
      page.getByRole('complementary', { name: '目次' }),
      'パネルの枠に、「目次」という名前がある',
    ).toHaveCount(1);
    await expect(
      page.getByRole('navigation', { name: '目次' }),
      '項目の一覧に、「目次」という名前がある',
    ).toHaveCount(1);
    await expect(ui.tocEmpty, '目次があるときは、空の案内を出さない').toHaveCount(0);
  });

  test('現在の章だけが強調される（本を開いた直後は第1章、章を移すと第2章、節へ移るとその節） @AC-11', async ({
    page,
  }, testInfo) => {
    const expected = await openReader(page, testInfo);
    const ui = readerLocators(page);
    await ui.openToc.click();
    const chapter2 = expected.toc[1];
    const section2 = chapter2?.children[1];
    if (chapter2 === undefined || section2 === undefined) throw new Error('目次の前提が違う');

    expect(await currentLabels(page), '開いた直後：第1章').toStrictEqual([expected.toc[0]?.title]);

    await moveReader(page, 'nextSection');
    await settlePosition(page);
    await expect(ui.chapter).toHaveText(chapter2.title);
    expect(await currentLabels(page), '次の章へ移すと：第2章').toStrictEqual([chapter2.title]);

    const moved = await goToTocItem(page, section2.title);
    expect(moved, '節へ移れた（試験の前提）').toStrictEqual({ found: true, ok: true });
    await settlePosition(page);
    await expect(ui.chapter).toHaveText(section2.title);
    expect(await currentLabels(page), '節へ移すと：その節だけ').toStrictEqual([section2.title]);

    const current = ui.panel.locator('[aria-current="true"]');
    await expect(current, '強調：太字').toHaveCSS('font-weight', /^(7|8|9)\d\d$/);
    await expect(current, '強調：左の線の太さ').toHaveCSS('border-left-width', CURRENT_BAR_WIDTH);
    expect(
      Number(await current.evaluate((element) => getComputedStyle(element).fontWeight)),
      '強調：太字の下限',
    ).toBeGreaterThanOrEqual(BOLD_WEIGHT);
  });

  test('現在の章と同じ名前の項目が複数あるときは、読む順（親が先）で最初の1つだけを強調する @AC-11', async ({
    page,
  }, testInfo) => {
    await openReader(page, testInfo);
    const ui = readerLocators(page);
    await page.evaluate(() => {
      window.readerApp.mounted.stores.reader.setState((state) => ({
        toc: [
          { label: '序', href: 'a.xhtml', children: [] },
          {
            label: 'まとめ',
            href: 'b.xhtml',
            children: [{ label: 'まとめ', href: 'c.xhtml', children: [] }],
          },
          { label: 'まとめ', href: 'd.xhtml', children: [] },
        ],
        position: state.position === null ? null : { ...state.position, chapterTitle: 'まとめ' },
      }));
    });
    await ui.openToc.click();

    await expect(ui.tocItems, '項目の数').toHaveCount(4);
    expect(
      await ui.tocItems.evaluateAll((elements) =>
        elements.map((element) => element.getAttribute('aria-current')),
      ),
      '強調は、読む順で最初の「まとめ」（最上位の2番目。親が先）だけ。その中の節にも、あとの最上位にも付かない',
    ).toStrictEqual([null, 'true', null, null]);
  });

  test('目次が空のときは「目次がありません」が出て、項目は無い @AC-11', async ({
    page,
  }, testInfo) => {
    await openReader(page, testInfo);
    const ui = readerLocators(page);
    await page.evaluate(() => {
      window.readerApp.mounted.stores.reader.setState({ toc: [] });
    });
    await ui.openToc.click();

    await expect(ui.tocEmpty).toHaveCount(1);
    await expect(ui.tocEmpty).toHaveText('目次がありません');
    await expect(ui.tocItems, '項目は無い').toHaveCount(0);
  });

  test('中身のないパネル（しおり）は、状態が変わっても、枠を出さない。Cmd＋2 は、まだつないでいない @AC-11', async ({
    page,
  }, testInfo) => {
    await openReader(page, testInfo);
    const ui = readerLocators(page);

    await page.keyboard.press('Meta+2');
    expect(
      await page.evaluate(() => window.readerApp.mounted.stores.reader.getState().panel),
      'Cmd＋2 は、まだつないでいない（状態を変えない）',
    ).toBeNull();

    await page.evaluate(() => {
      window.readerApp.mounted.stores.reader.getState().togglePanel('bookmarks');
    });
    await expect
      .poll(() => page.evaluate(() => window.readerApp.mounted.stores.reader.getState().panel))
      .toBe('bookmarks');
    await expect(ui.panel, '中身のない種類は、空の枠を出さない').toHaveCount(0);
    await expect(ui.openToc, '目次のボタンは、押されていない').toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  test('パネルを開いたままでも、キー（→）で頁がめくれる（本文は読める） @AC-04 @AC-11', async ({
    page,
  }, testInfo) => {
    await openReader(page, testInfo);
    const ui = readerLocators(page);
    await ui.openToc.click();
    await expect(ui.panel).toHaveCount(1);
    const before = await ui.progress.textContent();

    await page.keyboard.press('ArrowRight');
    await expect
      .poll(() => ui.progress.textContent(), { message: '頁がめくれて、進捗が変わる' })
      .not.toBe(before);
    await expect(ui.panel, 'パネルは、開いたまま').toHaveCount(1);
  });
});

test.describe('S-02a 目次パネル：位置と色（F-03）', () => {
  registerPageErrorGuard();

  test('右端に幅 320px で重なり、上部バーの下・下部の進捗の上に収まる。本文の領域は縮まない @AC-11', async ({
    page,
  }, testInfo) => {
    await openReader(page, testInfo);
    const ui = readerLocators(page);
    const screen = page.viewportSize();
    if (screen === null) throw new Error('画面の大きさが、決まっていない');
    const viewBefore = await boxOf(ui.view);

    await ui.openToc.click();
    await expect(ui.panel).toHaveCount(1);
    const panel = await boxOf(ui.panel);
    const topBar = await boxOf(ui.topBar);
    const progressBar = await boxOf(ui.progressBar);
    const viewAfter = await boxOf(ui.view);

    expect(panel.width, 'パネルの幅').toBeCloseTo(PANEL_WIDTH_PX, 0);
    expect(panel.x + panel.width, '右端に接する').toBeCloseTo(screen.width, 0);
    expect(panel.y, '上端は、上部バーの下端').toBeCloseTo(topBar.y + topBar.height, 0);
    expect(panel.y + panel.height, '下端は、下部の進捗の上端').toBeCloseTo(progressBar.y, 0);
    for (const edge of ['x', 'y', 'width', 'height'] as const) {
      expect(
        Math.abs(viewAfter[edge] - viewBefore[edge]),
        `本文の領域は動かない・縮まない：${edge}`,
      ).toBeLessThanOrEqual(BOX_TOLERANCE_PX);
    }
    expect(
      await ui.panel.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return top !== null && element.contains(top);
      }),
      'パネルは、本文の上に重なる（パネルの中央で、いちばん上にある要素は、パネルの中のもの）',
    ).toBe(true);
  });

  test('長い目次は、パネルの中でスクロールする。パネルの大きさは、変わらない @AC-11', async ({
    page,
  }, testInfo) => {
    await openReader(page, testInfo);
    const ui = readerLocators(page);
    await page.evaluate((count) => {
      window.readerApp.mounted.stores.reader.setState({
        toc: Array.from({ length: count }, (_, index) => ({
          label: `長い目次の項目 ${String(index + 1)}`,
          href: `long-${String(index + 1)}.xhtml`,
          children: [],
        })),
      });
    }, LONG_TOC_ITEMS);
    await ui.openToc.click();
    await expect(ui.tocItems).toHaveCount(LONG_TOC_ITEMS);

    const progressBar = await boxOf(ui.progressBar);
    const topBar = await boxOf(ui.topBar);
    const panel = await boxOf(ui.panel);
    expect(panel.y, '長くても、上端は、上部バーの下端').toBeCloseTo(topBar.y + topBar.height, 0);
    expect(panel.y + panel.height, '長くても、下端は、下部の進捗の上端').toBeCloseTo(
      progressBar.y,
      0,
    );
    const scrolled = await ui.panel.evaluate((element) => {
      const overflowing = element.scrollHeight > element.clientHeight;
      element.scrollTop = element.scrollHeight;
      return { overflowing, scrollTop: element.scrollTop };
    });
    expect(scrolled.overflowing, '中身が、パネルの高さより長い（試験の前提）').toBe(true);
    expect(scrolled.scrollTop, 'パネルの中が、スクロールする').toBeGreaterThan(0);
  });

  test('3つのテーマで、パネルの背景・文字・現在の章の線が、テーマの値になり、読める比になる @AC-33', async ({
    page,
  }, testInfo) => {
    for (const theme of THEMES) {
      const expected = await openReader(page, testInfo, theme);
      const ui = readerLocators(page);
      await ui.openToc.click();
      const colors = THEME_COLORS[theme];
      const first = expected.toc[0];
      if (first === undefined) throw new Error('目次の前提が違う');

      await expect(ui.panel, `${theme}：背景`).toHaveCSS(
        'background-color',
        toCssRgb(colors.surface),
      );
      await expect(ui.panel, `${theme}：文字`).toHaveCSS('color', toCssRgb(colors.text));
      await expect(ui.panel, `${theme}：境界`).toHaveCSS(
        'border-left-color',
        toCssRgb(colors.border),
      );
      const firstItem = ui.tocItems.first();
      await expect(firstItem, `${theme}：項目の文字（ボタンの既定の色にならない）`).toHaveCSS(
        'color',
        toCssRgb(colors.text),
      );
      await expect(firstItem, `${theme}：項目の背景（ボタンの既定の灰色にならない）`).toHaveCSS(
        'background-color',
        TRANSPARENT,
      );
      const current = ui.panel.locator('[aria-current="true"]');
      await expect(current, `${theme}：現在の章の線`).toHaveCSS(
        'border-left-color',
        toCssRgb(colors.accent),
      );
      expect(
        contrastRatio(colors.text, colors.surface),
        `${theme}：文字と背景の比`,
      ).toBeGreaterThanOrEqual(TEXT_CONTRAST);
      expect(
        contrastRatio(colors.accent, colors.surface),
        `${theme}：線と背景の比`,
      ).toBeGreaterThanOrEqual(GRAPHIC_CONTRAST);
    }
  });

  test('項目は、ボタンでも、ふつうの文字の見た目のまま（枠・中央そろえにならない）。一覧の幅いっぱいが、押せる範囲 @AC-11', async ({
    page,
  }, testInfo) => {
    const expected = await openReader(page, testInfo);
    const ui = readerLocators(page);
    await ui.openToc.click();
    const item = ui.tocItems.first();
    const row = ui.panel.locator('li').first();

    // 計算済みスタイル：上・右・下の枠が無い、左の線は 3px、左そろえ、文字は、パネルから引き継ぐ、押せる印
    for (const side of ['top', 'right', 'bottom']) {
      await expect(item, `${side} の枠が無い`).toHaveCSS(`border-${side}-width`, '0px');
    }
    await expect(item, '左の線').toHaveCSS('border-left-width', CURRENT_BAR_WIDTH);
    await expect(item, '左そろえ').toHaveCSS('text-align', 'left');
    await expect(item, '余白（上下）').toHaveCSS('padding-top', ITEM_PADDING_Y);
    await expect(item, '余白（左）').toHaveCSS('padding-left', ITEM_PADDING_LEFT);
    await expect(item, '押せる印').toHaveCSS('cursor', 'pointer');
    // 現在の章（太字）ではない項目で、太さまで比べる
    const [fontOfItem, fontOfPanel] = await Promise.all([
      ui.tocItems.last().evaluate((element) => {
        const style = getComputedStyle(element);
        return { size: style.fontSize, family: style.fontFamily, weight: style.fontWeight };
      }),
      ui.panel.evaluate((element) => {
        const style = getComputedStyle(element);
        return { size: style.fontSize, family: style.fontFamily, weight: style.fontWeight };
      }),
    ]);
    expect(fontOfItem, '文字の大きさ・字体・太さは、パネルから引き継ぐ').toStrictEqual(fontOfPanel);

    // 押せる範囲：項目は、一覧の1行の幅いっぱいに広がる。文字のない右端を押しても、選べる
    const [itemBox, rowBox] = [await boxOf(item), await boxOf(row)];
    expect(itemBox.width, '項目の幅は、一覧の1行の幅と同じ').toBeCloseTo(rowBox.width, 0);
    const target = expected.toc[1];
    if (target === undefined) throw new Error('目次の前提が違う（第2章がある）');
    const second = ui.tocItems.nth(1);
    const secondBox = await boxOf(second);
    await second.click({
      position: { x: secondBox.width - CLICK_MARGIN_PX, y: secondBox.height / 2 },
    });
    await expectArrived(page, target.paragraphId, '文字のない右端を押しても、移動する');
  });
});

/** 画面に出ている通知（`uiStore.notices`）の `code` の一覧。 */
function noticeCodes(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    window.readerApp.mounted.stores.ui.getState().notices.map((notice) => notice.code),
  );
}

/** 段落が画面にあるかを確かめる1回の待ち時間（ms）。短くして、確かめ直しの回数で待つ。 */
const PROBE_TIMEOUT_MS = 250;

/**
 * 本文の段落が、画面に出ているか。章をまたぐ移動では、本文の文書（iframe）が差し替わるので、確かめるたびに、文書を探し直す
 * （移動の前の文書で探し続けると、移動が終わっても、見つからない）。探せない間は、出ていないものとして扱う。
 */
async function isShown(page: Page, id: string): Promise<boolean> {
  try {
    const frame = await bodyFrame(page);
    await expect(frame.locator(`#${id}`)).toBeInViewport({ timeout: PROBE_TIMEOUT_MS });
    return true;
  } catch {
    return false;
  }
}

/**
 * 項目を選んだ移動が終わるのを待つ：移動先の段落が、画面に出るまで。位置の通知の章名（現在の章の強調）では待たない。
 * 移動の直後の組み直しの通知が、頁の先頭を、見出しの直前の段落として報告することがあり、強調が、選んだ項目に移るとは限らない。
 */
async function expectArrived(page: Page, id: string, message: string): Promise<void> {
  await expect.poll(() => isShown(page, id), { message }).toBe(true);
}

test.describe('S-02a 目次パネル：項目を選ぶと移動する（F-03。M3-11b）', () => {
  registerPageErrorGuard();

  test('同じ章の、2つの節を順に選ぶと、その節の最初の段落が画面に出る。階層は保たれ、パネルは開いたまま @AC-11', async ({
    page,
  }, testInfo) => {
    const expected = await openReader(page, testInfo);
    const ui = readerLocators(page);
    const sections = expected.toc[1]?.children ?? [];
    // 第2章の最初の節（2.1）は、章の最初の頁にある（移動しても、頁は、章の先頭のまま）。頁が変わる、2つ目と3つ目の節を使う
    const near = sections[1];
    const far = sections[2];
    const chapterStart = expected.chapters[1]?.paragraphs[0]?.id;
    if (near === undefined || far === undefined || chapterStart === undefined) {
      throw new Error('目次の前提が違う（第2章に、3つの節がある）');
    }
    const flat = flatten(expected.toc);
    const itemOf = (item: ExpectedTocItem): Locator =>
      ui.tocItems.nth(flat.findIndex((entry) => entry.label === item.title));
    await ui.openToc.click();
    await expectNotInViewport(
      page,
      near.paragraphId,
      '選ぶ前は、節の段落は、画面に出ていない（前提）',
    );

    await itemOf(near).click();
    await expectArrived(page, near.paragraphId, '1つ目の節の最初の段落が、画面に出る');
    await expectNotInViewport(page, chapterStart, '章の最初の段落は、出ていない');

    await itemOf(far).click();
    await expectArrived(page, far.paragraphId, '2つ目の節の最初の段落が、画面に出る');
    await expectNotInViewport(page, chapterStart, '章の最初の段落は、出ていない');
    expect(await shownItems(page), '階層は、保たれる').toStrictEqual(flat);
    await expect(ui.panel, 'パネルは、開いたまま').toHaveCount(1);
  });

  test('章の項目（第3章）を選ぶと、章の最初の段落が画面に出る。パネルは開いたまま @AC-11', async ({
    page,
  }, testInfo) => {
    const expected = await openReader(page, testInfo);
    const ui = readerLocators(page);
    const chapter3 = expected.toc[2];
    if (chapter3 === undefined) throw new Error('目次の前提が違う（第3章がある）');
    const flat = flatten(expected.toc);
    const item = ui.tocItems.nth(flat.findIndex((entry) => entry.label === chapter3.title));
    await ui.openToc.click();

    await item.click();

    await expectArrived(page, chapter3.paragraphId, '第3章の最初の段落が、画面に出る');
    await expectNotInViewport(page, FIRST_PARAGRAPH, '移動前の段落は、出ていない');
    await expect(ui.panel, 'パネルは、開いたまま').toHaveCount(1);
  });

  test('本にない場所を指す項目を選ぶと、通知（NOT_FOUND）が出る。本文は動かず、パネルは開いたまま @AC-11', async ({
    page,
  }, testInfo) => {
    await openReader(page, testInfo);
    const ui = readerLocators(page);
    await page.evaluate(() => {
      window.readerApp.mounted.stores.reader.setState({
        toc: [{ label: '本にない項目', href: 'text/nothing.xhtml', children: [] }],
      });
    });
    await ui.openToc.click();
    expect(await noticeCodes(page), '選ぶ前は、通知がない').toStrictEqual([]);

    await ui.tocItems.first().click();

    await expect
      .poll(() => noticeCodes(page), { message: '移動できなかったことを、通知する' })
      .toStrictEqual(['NOT_FOUND']);
    await expectInViewport(page, FIRST_PARAGRAPH, '本文は、動かない');
    await expect(ui.panel, 'パネルは、開いたまま').toHaveCount(1);
  });

  test('項目は、キーボードで選べる（フォーカスして Enter で、移動する）。すべての項目が、ボタン @AC-11', async ({
    page,
  }, testInfo) => {
    const expected = await openReader(page, testInfo);
    const ui = readerLocators(page);
    const section = expected.toc[1]?.children[1];
    if (section === undefined) throw new Error('目次の前提が違う（第2章に、節がある）');
    const flat = flatten(expected.toc);
    await ui.openToc.click();
    await expect(ui.panel.getByRole('button'), 'すべての項目が、ボタン').toHaveCount(flat.length);

    const item = ui.tocItems.nth(flat.findIndex((entry) => entry.label === section.title));
    await item.focus();
    await expect(item, '項目に、フォーカスできる').toBeFocused();
    await expect(item, 'フォーカス枠：実線').toHaveCSS('outline-style', 'solid');
    await expect(item, 'フォーカス枠：太さ').toHaveCSS('outline-width', FOCUS_RING_WIDTH);
    await expect(item, 'フォーカス枠：色').toHaveCSS(
      'outline-color',
      toCssRgb(THEME_COLORS.light.accent),
    );
    await page.keyboard.press('Enter');

    await expectArrived(page, section.paragraphId, 'Enter で、節の最初の段落が、画面に出る');
    await expect(ui.panel, 'パネルは、開いたまま').toHaveCount(1);
  });

  test('マウスで項目を押しても、項目にフォーカスは移らない。続けて Space を押すと、頁がめくれ、選んだ場所へ移り直さない @AC-11', async ({
    page,
  }, testInfo) => {
    const expected = await openReader(page, testInfo);
    const ui = readerLocators(page);
    const section = expected.toc[1]?.children[1];
    if (section === undefined) throw new Error('目次の前提が違う（第2章に、節がある）');
    const flat = flatten(expected.toc);
    // ［目次］を押すと、そのボタンにフォーカスが移り、Space が、そのボタンを押してしまう。キーで開く
    await page.keyboard.press('Meta+1');
    await expect(ui.panel).toHaveCount(1);
    const item = ui.tocItems.nth(flat.findIndex((entry) => entry.label === section.title));

    await item.click();
    await expectArrived(page, section.paragraphId, '節の最初の段落が、画面に出る');
    await settlePosition(page);
    await page.keyboard.press('Space');

    await expect(item, 'マウスで押しても、項目にフォーカスは移らない').not.toBeFocused();
    await expect
      .poll(() => isShown(page, section.paragraphId), {
        message:
          'Space で、頁がめくれて、節の最初の段落は、画面から出る（同じ場所へ、移り直さない）',
      })
      .toBe(false);
    await expect(ui.panel, 'パネルは、開いたまま').toHaveCount(1);
  });
});
