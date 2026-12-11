import { expect, type Page, test, type TestInfo } from '@playwright/test';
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

// 目次パネル（S-02a。M3-11a。UI設計書§3.2、詳細設計§11.5、テスト計画書§5.14）。読書の画面を組み立てた状態で、
// 目次パネルの開閉、階層、現在の章の強調、空の状態、位置、色を確かめる。項目を選ぶと移動すること（M3-11b）、
// フォーカスの移動・閉じ込め・Esc（M3-10c）は、ここでは確かめない。
//
// 期待する目次は、合成EPUBの期待値の JSON（loadExpectedBook）から読む（試験の対象のコードに頼らない）。
//
// あえてやらなかったこと：
// - 時間（ms）で待つこと。開閉は、要素が出る・消えるのを待つ（`expect` の再試行）。位置の通知は、フレームの数で静かに
//   なるのを待つ（`settlePosition`）。
// - 項目の押し方（クリック）を確かめること。項目は、選べる見た目になっていない（M3-11b で、選ぶ動作と一緒に足す）。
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
});
