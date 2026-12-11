import { expect, type Page, test, type TestInfo } from '@playwright/test';
import type { HorizontalFlow, Settings } from '../../src/shared/types/settings.ts';
import { bodyComputed, paragraphBoxes, waitFrames } from '../engine/support/engine-harness.ts';
import { registerPageErrorGuard } from '../engine/support/sp02-common.ts';
import {
  expectMovedAcross,
  expectMovedLeft,
  expectMovedRight,
  expectMovedUp,
  firstVisibleParagraph,
  type Moved,
  paragraphOrder,
  type VisibleParagraph,
  visibleParagraphIds,
} from './support/body-position.ts';
import {
  bootReaderApp,
  type ExpectedBook,
  type ExpectedChapter,
  horizontalFlowOf,
  loadExpectedBook,
  moveReader,
  openBook,
  type ReaderMove,
  readerLocators,
  readerSection,
  setHorizontalFlow,
  settlePosition,
  type UiBookId,
} from './support/reader-app.ts';

// 読書の画面（S-02）の、組み方向と表示方式（M3-08a。詳細設計§5.4・§11、UI設計書§3.2、テスト計画書§5.9）。
// アプリの殻（`mountApp`）を、実物のアダプタ（FoliateEngine）と、合成EPUB（F-03 横書き、F-04 縦書き、F-05 縦横混在、
// F-06 右開きの横書き）で動かし、設定のストアからエンジンへ、エンジンの通知から読書のストアへ、つながって動くことを
// 確かめる。アダプタだけの確かめ（足場の画面で、実物の foliate-js を動かす）は、エンジン契約試験
// （tests/engine/foliate-engine-flow.spec.ts など）が済ませている。足場は tests/ui/support/reader-app.ts と body-position.ts。
//
// あえてやらなかったこと：
// - キーで進むこと。キー操作は `reader-keys.spec.ts`（M3-10b）。ここでは、窓口が作ったエンジンの `next`・`prev`・
//   `nextSection`・`prevSection` を、直接呼ぶ。キーの向きの元になる、文書ごとの組み方向とページ進行方向は、読書のストアの `section` で確かめる。
// - 再起動後に同じ表示方式で開くこと（AC-05 の後半）。設定の保存は M3-14（E2E）。
// - 表示方式の切替要素が、横書きのときだけ出ること（AC-10 の対）。表示の画面（S-02e）は M3-14。縦書きで0件であることだけを、
//   ここで確かめる。
// - `applySettings` を試験が呼んで、反映を早めること。設定のつなぎ（ストアの購読）を通らずに反映できてしまい、つなぎの
//   不具合を見逃す。反映は、結果（本文の並び）が変わるのを待つ。
// - 画像比較。M3-08b（#158）。
// - 時間（ms）で待つこと。待つのは、位置の通知が静かになるまで（フレームの数）と、結果が変わるまで（`expect.poll`）。
//   「動かない」ことを見るときだけ、描画のフレームを一定数だけ待つ（動くはずの操作のあとに、動かないことを確かめるため）。
// - 試験の題名を、ループで作ること。題名が文字列の定数でないと、タグ（@AC-xx）を読めない（pnpm check:trace）。

/** ホイールの1回（px）。1段落（約140px）より大きく、1画面（732px）より小さい。1回で、先頭の段落が必ず後ろへ進み、飛ばしすぎない。 */
const WHEEL_STEP_PX = 300;
/** ホイールを回す回数。 */
const WHEEL_STEPS = 4;
/** 動かないことを見るために、ホイールのあとに待つ、描画のフレームの数。 */
const IDLE_FRAMES = 30;
/** 章末まで、または文書の端まで「進む」を続けるときの、回数の上限（果てしなく続けないための歯止め）。 */
const MAX_TURNS = 40;
/** 設定の文字の倍率の最大（UI設計書§5）。F-05 の扉（3段落）を、1画面を超える長さにする。 */
const LARGE_FONT_SCALE = 2;

/** 縦横を切り替える操作要素の、アクセシブルな名前に含まれる言葉。 */
const AXIS_TOGGLE_NAME = /縦|横|組み方向|writing/i;
/** 表示方式（ページ送り・スクロール）を切り替える操作要素の、アクセシブルな名前に含まれる言葉。 */
const FLOW_TOGGLE_NAME = /ページ送り|スクロール|表示方式/;
/** 操作できる要素の、ARIA の役割。 */
const OPERABLE_ROLES = [
  'button',
  'checkbox',
  'combobox',
  'link',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'option',
  'radio',
  'slider',
  'spinbutton',
  'switch',
  'tab',
  'textbox',
] as const;
/** 検査が空振りしないことを確かめる、見本のボタンの `data-testid`。 */
const DECOY_TEST_ID = 'decoy-axis-toggle';

interface Reading {
  expected: ExpectedBook;
  /** 本全体の段落IDを、読む順に並べたもの。 */
  order: string[];
}

/** 本を蔵書に置いてアプリを描き、本を開き、位置の通知が静かになるまで待つ。 */
async function openReader(
  page: Page,
  testInfo: TestInfo,
  book: UiBookId,
  settings: Partial<Settings> = {},
): Promise<Reading> {
  const expected = await loadExpectedBook(page, testInfo, book);
  await bootReaderApp(page, testInfo, { theme: 'light', book, settings });
  expect(await openBook(page)).toStrictEqual({ ok: true });
  await expect(readerLocators(page).title).toHaveText(expected.title);
  await settlePosition(page);
  return { expected, order: paragraphOrder(expected) };
}

/** 進む・戻る・章の移動をして、位置の通知が静かになるまで待つ。 */
async function turn(page: Page, move: ReaderMove): Promise<void> {
  await moveReader(page, move);
  await settlePosition(page);
}

interface Step extends Moved {
  /** 「進む」の前の、画面内の先頭の段落。 */
  before: VisibleParagraph;
  /** 「進む」のあとの、画面内の先頭の段落。 */
  after: VisibleParagraph;
}

/**
 * 「進む」を1回して、画面内の先頭にあった段落の、最初の1行が動いた距離を返す。同じ文書の中で動くことが前提。
 * 文書をまたぐと、その段落が本文から消えるので、そこで失敗する。
 */
async function nextOnce(page: Page, order: readonly string[]): Promise<Step> {
  const before = await firstVisibleParagraph(page, order);
  const from = (await paragraphBoxes(page, before.id)).first;
  await turn(page, 'next');
  const to = (await paragraphBoxes(page, before.id)).first;
  return {
    dx: to.left - from.left,
    dy: to.top - from.top,
    before,
    after: await firstVisibleParagraph(page, order),
  };
}

function chapterAt(expected: ExpectedBook, index: number): ExpectedChapter {
  const chapter = expected.chapters[index];
  if (chapter === undefined) throw new Error(`${String(index + 1)}番目の章が、期待値にない`);
  return chapter;
}

function lastParagraphOf(expected: ExpectedBook, chapterIndex: number): string {
  const paragraph = chapterAt(expected, chapterIndex).paragraphs.at(-1);
  if (paragraph === undefined) throw new Error(`${String(chapterIndex + 1)}番目の章に、段落がない`);
  return paragraph.id;
}

function firstParagraphOf(expected: ExpectedBook, chapterIndex: number): string {
  const paragraph = chapterAt(expected, chapterIndex).paragraphs[0];
  if (paragraph === undefined) throw new Error(`${String(chapterIndex + 1)}番目の章に、段落がない`);
  return paragraph.id;
}

/** マウスを、本文の領域の真ん中に置く（ホイールは、マウスの下の本文に当たる）。 */
async function moveMouseToView(page: Page): Promise<void> {
  const view = await readerLocators(page).view.boundingBox();
  if (view === null) throw new Error('本文の領域が、画面に出ていない');
  await page.mouse.move(view.x + view.width / 2, view.y + view.height / 2);
}

type Side = 'right' | 'below' | 'inside' | 'unavailable';

/**
 * 段落の最初の1行が、本文の領域の、右の外にあるか、下の外にあるか。頁をめくる表示は、段が右へ並び、スクロール表示は、
 * 下へ並ぶ。組み直しの最中は、本文の文書が一瞬無いので、そのときは 'unavailable'（結果を待つ `expect.poll` が、
 * 例外で止まらないように）。
 */
async function sideOfView(page: Page, id: string): Promise<Side> {
  const view = await readerLocators(page).view.boundingBox();
  if (view === null) throw new Error('本文の領域が、画面に出ていない');
  try {
    const { first } = await paragraphBoxes(page, id);
    if (first.top >= view.y + view.height) return 'below';
    if (first.left >= view.x + view.width) return 'right';
    return 'inside';
  } catch {
    return 'unavailable';
  }
}

/** 数えた、操作できる要素（名前が `name` に当たるもの）の数。読書の画面の入れ物の中だけを数える。 */
async function operableCount(page: Page, name: RegExp): Promise<number> {
  const { root } = readerLocators(page);
  const counts = await Promise.all(
    OPERABLE_ROLES.map((role) => root.getByRole(role, { name }).count()),
  );
  return counts.reduce((sum, count) => sum + count, 0);
}

/** 数え方が空振りしないことの確かめ：名前に「縦書き」を含む見本のボタンを足すと、1件と数え、取り除くと、0件に戻る。 */
async function expectCounterSeesDecoy(page: Page): Promise<void> {
  const { root } = readerLocators(page);
  await root.evaluate((container, testId) => {
    const decoy = document.createElement('button');
    decoy.dataset.testid = testId;
    decoy.textContent = '縦書きに切り替える';
    container.append(decoy);
  }, DECOY_TEST_ID);
  expect(
    await operableCount(page, AXIS_TOGGLE_NAME),
    '見本の「縦書き」ボタンを、1件と数える（数え方が空振りしていない）',
  ).toBe(1);
  await root.getByTestId(DECOY_TEST_ID).evaluate((decoy) => {
    decoy.remove();
  });
  expect(await operableCount(page, AXIS_TOGGLE_NAME), '見本を取り除くと、0件に戻る').toBe(0);
}

/** 表示中の文書の、読書のストアの組み方向と、本文の計算済み `writing-mode`。 */
interface DocumentState {
  sectionIndex: number;
  axis: string;
  pageProgression: string;
  writingMode: string;
}

async function documentState(page: Page): Promise<DocumentState> {
  const section = await readerSection(page);
  if (section === null) throw new Error('読書のストアに、組み方向が無い');
  const computed = await bodyComputed(page, 'body', ['writing-mode']);
  return {
    sectionIndex: section.sectionIndex,
    axis: section.axis,
    pageProgression: section.pageProgression,
    writingMode: computed['writing-mode'],
  };
}

test.describe('S-02 読書の画面：横書き（F-03）', () => {
  registerPageErrorGuard();

  test('組み方向：本文の計算済み writing-mode は horizontal-tb。読書のストアの組み方向は horizontal（ページ進行方向は、本の指定なし） @AC-08', async ({
    page,
  }, testInfo) => {
    await openReader(page, testInfo, 'F-03');

    expect(await bodyComputed(page, 'body', ['writing-mode'])).toStrictEqual({
      'writing-mode': 'horizontal-tb',
    });
    expect(await readerSection(page)).toStrictEqual({
      sectionIndex: 0,
      axis: 'horizontal',
      pageProgression: 'default',
    });
  });

  test('初回の表示方式はページ送り：「進む」で、本文が左へ動き（縦には動かない）、画面内の先頭の段落が、後ろの段落に変わる @AC-04', async ({
    page,
  }, testInfo) => {
    const { order } = await openReader(page, testInfo, 'F-03');

    expect(await horizontalFlowOf(page), '設定の、横書きの表示方式の既定').toBe('paginated');
    const step = await nextOnce(page, order);

    expect(step.before.id, '最初の画面の先頭は、本の最初の段落').toBe(order[0]);
    expectMovedLeft(step, 'ページ送りの「進む」');
    expect(step.after.index, '画面内の先頭の段落が、後ろの段落に変わる').toBeGreaterThan(
      step.before.index,
    );
  });

  test('章末まで「進む」を続けると、次の章の先頭の段落が画面に入る。同じ回数「戻る」と、通った画面を逆にたどって、最初の画面へ戻る @AC-04', async ({
    page,
  }, testInfo) => {
    const { expected, order } = await openReader(page, testInfo, 'F-03');
    const nextChapterFirst = firstParagraphOf(expected, 1);

    const screens = [await visibleParagraphIds(page)];
    const forward = [await firstVisibleParagraph(page, order)];
    let reached = false;
    for (let turns = 0; turns < MAX_TURNS && !reached; turns += 1) {
      await turn(page, 'next');
      screens.push(await visibleParagraphIds(page));
      forward.push(await firstVisibleParagraph(page, order));
      reached = (screens.at(-1) ?? []).includes(nextChapterFirst);
    }

    expect(reached, `次の章の先頭の段落（${nextChapterFirst}）が、画面に入る`).toBe(true);
    expect(forward.length - 1, '章末までは、頁を何枚もめくる').toBeGreaterThan(1);
    const indexes = forward.map((paragraph) => paragraph.index);
    expect(indexes, '画面内の先頭の段落は、戻らない').toStrictEqual(
      [...indexes].sort((a, b) => a - b),
    );
    expect(indexes.at(-1), '章をまたいで、後ろの段落に進んだ').toBeGreaterThan(indexes[0] ?? 0);
    screens.forEach((screen, position) => {
      const previous = screens[position - 1];
      if (previous !== undefined) {
        expect(screen, `${String(position)}回目の「進む」で、画面が変わる`).not.toStrictEqual(
          previous,
        );
      }
    });

    const backward: string[] = [];
    for (let turns = 0; turns < forward.length - 1; turns += 1) {
      await turn(page, 'prev');
      backward.push((await firstVisibleParagraph(page, order)).id);
    }
    expect(backward, '同じ回数「戻る」と、通った画面を逆にたどる').toStrictEqual(
      forward
        .slice(0, -1)
        .reverse()
        .map((paragraph) => paragraph.id),
    );
    expect(backward.at(-1), '最初の画面へ戻る').toBe(order[0]);
  });

  test('表示方式を scrolled に変えると、本文がスクロールできる：ホイールで、画面内の先頭の段落が、順に後ろの段落へ変わる。ページ送りのときは、同じホイールで動かない @AC-05', async ({
    page,
  }, testInfo) => {
    const { expected, order } = await openReader(page, testInfo, 'F-03');
    const lastOfChapter = lastParagraphOf(expected, 0);
    await moveMouseToView(page);

    // ページ送り：段が右へ並ぶ。本文の領域は、ホイールでスクロールしない
    expect(
      await sideOfView(page, lastOfChapter),
      'ページ送り：章の最後の段落は、右の段にある',
    ).toBe('right');
    const start = await firstVisibleParagraph(page, order);
    await page.mouse.wheel(0, WHEEL_STEP_PX);
    await waitFrames(page, IDLE_FRAMES);
    expect(
      await firstVisibleParagraph(page, order),
      'ページ送りでは、ホイールで動かない',
    ).toStrictEqual(start);

    // スクロール：段が下へ並び直し、ホイールで動く
    await setHorizontalFlow(page, 'scrolled');
    await expect
      .poll(() => sideOfView(page, lastOfChapter), {
        message: 'スクロール：章の最後の段落が、下に並ぶ（設定が、エンジンへ届く）',
      })
      .toBe('below');
    await settlePosition(page);
    let current = await firstVisibleParagraph(page, order);
    for (let wheels = 1; wheels <= WHEEL_STEPS; wheels += 1) {
      const previous = current;
      await page.mouse.wheel(0, WHEEL_STEP_PX);
      await expect
        .poll(async () => (await firstVisibleParagraph(page, order)).index, {
          message: `ホイール${String(wheels)}回目で、画面内の先頭の段落が、後ろへ進む`,
        })
        .toBeGreaterThan(previous.index);
      current = await firstVisibleParagraph(page, order);
    }
    expect(current.index, 'スクロール量に応じて、先頭の段落が、順に後ろへ進んだ').toBeGreaterThan(
      start.index,
    );
  });

  test('縦横を切り替える操作要素は、画面に0件 @AC-08', async ({ page }, testInfo) => {
    await openReader(page, testInfo, 'F-03');

    await expectCounterSeesDecoy(page);
    expect(await operableCount(page, AXIS_TOGGLE_NAME), '縦横を切り替える操作要素').toBe(0);
  });
});

test.describe('S-02 読書の画面：縦書き（F-04）', () => {
  registerPageErrorGuard();

  test('組み方向：本文の計算済み writing-mode は vertical-rl。読書のストアの組み方向は vertical、ページ進行方向は rtl @AC-08', async ({
    page,
  }, testInfo) => {
    await openReader(page, testInfo, 'F-04');

    expect(await bodyComputed(page, 'body', ['writing-mode'])).toStrictEqual({
      'writing-mode': 'vertical-rl',
    });
    expect(await readerSection(page)).toStrictEqual({
      sectionIndex: 0,
      axis: 'vertical',
      pageProgression: 'rtl',
    });
  });

  test('設定の表示方式が paginated（既定）でも scrolled でも、縦書きは、スクロール表示：「進む」で、本文が右へ動き（縦には動かない）、画面内の先頭の段落が、後ろの段落に変わる @AC-10', async ({
    page,
  }, testInfo) => {
    const flows: HorizontalFlow[] = ['paginated', 'scrolled'];
    for (const flow of flows) {
      const { order } = await openReader(page, testInfo, 'F-04', { horizontalFlow: flow });

      expect(await horizontalFlowOf(page), '設定の、横書きの表示方式').toBe(flow);
      const step = await nextOnce(page, order);

      expectMovedRight(step, `設定が ${flow} のときの「進む」`);
      expect(
        step.after.index,
        `設定が ${flow} のとき：画面内の先頭の段落が、後ろの段落に変わる`,
      ).toBeGreaterThan(step.before.index);
    }
  });

  test('横方向のスクロール（ホイール）で、本文が右へ動き、画面内の先頭の段落が、後ろの段落に変わる。逆向きに回すと、元の段落に戻る @AC-10', async ({
    page,
  }, testInfo) => {
    const { order } = await openReader(page, testInfo, 'F-04');
    await moveMouseToView(page);
    const start = await firstVisibleParagraph(page, order);
    const from = (await paragraphBoxes(page, start.id)).first;

    // 縦書きは、右から左へ進む。左へスクロール（deltaX が負）すると、本文は、右へ動く
    await page.mouse.wheel(-WHEEL_STEP_PX, 0);
    await expect
      .poll(async () => (await firstVisibleParagraph(page, order)).index, {
        message: 'ホイールで、画面内の先頭の段落が、後ろへ進む',
      })
      .toBeGreaterThan(start.index);
    const to = (await paragraphBoxes(page, start.id)).first;
    expectMovedRight({ dx: to.left - from.left, dy: to.top - from.top }, 'ホイールのスクロール');

    await page.mouse.wheel(WHEEL_STEP_PX, 0);
    await expect
      .poll(async () => (await firstVisibleParagraph(page, order)).index, {
        message: '逆向きに回すと、画面内の先頭の段落が、元に戻る',
      })
      .toBe(start.index);
  });

  test('縦横を切り替える操作要素と、表示方式（ページ送り・スクロール）を切り替える操作要素は、画面に0件 @AC-08 @AC-10', async ({
    page,
  }, testInfo) => {
    await openReader(page, testInfo, 'F-04');

    await expectCounterSeesDecoy(page);
    expect(await operableCount(page, AXIS_TOGGLE_NAME), '縦横を切り替える操作要素').toBe(0);
    expect(await operableCount(page, FLOW_TOGGLE_NAME), '表示方式を切り替える操作要素').toBe(0);
  });
});

test.describe('S-02 読書の画面：縦横混在（F-05）と右開きの横書き（F-06）', () => {
  registerPageErrorGuard();

  test('「進む」で文書が変わるたびに、本文の計算済み writing-mode と、読書のストアの組み方向が、扉（横）→ 本文（縦）→ 後書き（横）と切り替わる。「戻る」で、逆にたどる @AC-28', async ({
    page,
  }, testInfo) => {
    const { expected } = await openReader(page, testInfo, 'F-05');
    const documents = expected.chapters.length;
    const modes = expected.chapters.map((chapter) => chapter.writingMode);
    const axes = modes.map((mode) => (mode === 'vertical-rl' ? 'vertical' : 'horizontal'));

    const forward = [await documentState(page)];
    for (let turns = 0; turns < MAX_TURNS && forward.length < documents; turns += 1) {
      await turn(page, 'next');
      const state = await documentState(page);
      if (state.sectionIndex !== forward.at(-1)?.sectionIndex) forward.push(state);
    }
    expect(
      forward.map((state) => state.sectionIndex),
      '「進む」で、文書が順に変わる',
    ).toStrictEqual([0, 1, 2]);
    expect(
      forward.map((state) => state.writingMode),
      '本文の計算済み writing-mode が、文書ごとに切り替わる',
    ).toStrictEqual(modes);
    expect(
      forward.map((state) => state.axis),
      '読書のストアの組み方向が、文書ごとに切り替わる',
    ).toStrictEqual(axes);
    expect(
      forward.map((state) => state.pageProgression),
      'ページ進行方向は、本の指定のまま（文書が変わっても変わらない）',
    ).toStrictEqual(['default', 'default', 'default']);

    const backward = [await documentState(page)];
    for (let turns = 0; turns < MAX_TURNS && backward.length < documents; turns += 1) {
      await turn(page, 'prev');
      const state = await documentState(page);
      if (state.sectionIndex !== backward.at(-1)?.sectionIndex) backward.push(state);
    }
    expect(
      backward.map((state) => state.sectionIndex),
      '「戻る」で、文書が逆に変わる',
    ).toStrictEqual([2, 1, 0]);
    expect(
      backward.map((state) => state.writingMode),
      '「戻る」でも、計算済み writing-mode が、文書ごとに切り替わる',
    ).toStrictEqual([...modes].reverse());
    expect(
      backward.map((state) => state.axis),
      '「戻る」でも、組み方向が、文書ごとに切り替わる',
    ).toStrictEqual([...axes].reverse());
  });

  test('保存した横書き用の表示方式がページ送りのとき：扉は左へ、本文（縦書き）は右へ、後書きは左へ動く。本文を通っても、保存した表示方式は変わらない @AC-28', async ({
    page,
  }, testInfo) => {
    const { order } = await openReader(page, testInfo, 'F-05', {
      horizontalFlow: 'paginated',
      fontScale: LARGE_FONT_SCALE,
    });

    expect(await readerSection(page), '扉は、横書き').toMatchObject({ axis: 'horizontal' });
    expectMovedLeft(await nextOnce(page, order), '扉（ページ送り）の「進む」');

    await turn(page, 'nextSection');
    expect(await readerSection(page), '本文は、縦書き').toMatchObject({ axis: 'vertical' });
    expectMovedRight(await nextOnce(page, order), '本文（縦書き。スクロール固定）の「進む」');

    await turn(page, 'nextSection');
    expect(await readerSection(page), '後書きは、横書き').toMatchObject({ axis: 'horizontal' });
    expectMovedLeft(await nextOnce(page, order), '後書き（保存したページ送りに戻る）の「進む」');
    expect(
      await horizontalFlowOf(page),
      '本文（縦書き）を通っても、保存した表示方式は変わらない',
    ).toBe('paginated');

    await turn(page, 'prevSection');
    expectMovedRight(await nextOnce(page, order), '本文（縦書き）へ戻っても、スクロール固定');
    await turn(page, 'prevSection');
    expectMovedLeft(await nextOnce(page, order), '扉へ戻っても、保存したページ送り');
  });

  test('保存した横書き用の表示方式がスクロールのとき：扉は上へ、本文（縦書き）は右へ、後書きは上へ動く。本文を通っても、保存した表示方式は変わらない @AC-28', async ({
    page,
  }, testInfo) => {
    const { order } = await openReader(page, testInfo, 'F-05', {
      horizontalFlow: 'scrolled',
      fontScale: LARGE_FONT_SCALE,
    });

    expect(await readerSection(page), '扉は、横書き').toMatchObject({ axis: 'horizontal' });
    expectMovedUp(await nextOnce(page, order), '扉（スクロール）の「進む」');

    await turn(page, 'nextSection');
    expect(await readerSection(page), '本文は、縦書き').toMatchObject({ axis: 'vertical' });
    expectMovedRight(await nextOnce(page, order), '本文（縦書き。スクロール固定）の「進む」');

    await turn(page, 'nextSection');
    expect(await readerSection(page), '後書きは、横書き').toMatchObject({ axis: 'horizontal' });
    expectMovedUp(await nextOnce(page, order), '後書き（保存したスクロールに戻る）の「進む」');
    expect(
      await horizontalFlowOf(page),
      '本文（縦書き）を通っても、保存した表示方式は変わらない',
    ).toBe('scrolled');

    await turn(page, 'prevSection');
    expectMovedRight(await nextOnce(page, order), '本文（縦書き）へ戻っても、スクロール固定');
    await turn(page, 'prevSection');
    expectMovedUp(await nextOnce(page, order), '扉へ戻っても、保存したスクロール');
  });

  test('右開きの横書き（F-06）：縦組みに切り替わらず、「進む」と、画面内の先頭の段落が、論理順に後ろへ進む @AC-28', async ({
    page,
  }, testInfo) => {
    const { order } = await openReader(page, testInfo, 'F-06');

    expect(await bodyComputed(page, 'body', ['writing-mode'])).toStrictEqual({
      'writing-mode': 'horizontal-tb',
    });
    expect(await readerSection(page)).toStrictEqual({
      sectionIndex: 0,
      axis: 'horizontal',
      pageProgression: 'rtl',
    });
    const step = await nextOnce(page, order);

    expectMovedAcross(step, '右開きの横書きの「進む」');
    expect(step.after.index, '論理順に、後ろの段落へ進む').toBeGreaterThan(step.before.index);
  });
});
