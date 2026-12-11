import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type {
  EngineFlow,
  RenderSettings,
} from '../../src/renderer/application/ports/reader-engine.ts';
import {
  applySettings,
  bootEngine,
  engineBookUrl,
  eventCount,
  expectInViewport,
  openBook,
  paragraphBoxes,
  quiet,
  relocationsSince,
  turn,
  waitFrames,
  type EngineBookId,
  type ScreenBox,
} from './support/engine-harness.ts';
import { registerPageErrorGuard } from './support/sp02-common.ts';

// アダプタ（FoliateEngine）の、本の端での `next()`・`prev()`（#107。詳細設計§5.4「本の端での頁めくり」）。
// 実物の foliate-js を、Chromium で、アダプタを通して動かす。
//
// 見ること：本の最後の章の終わりで `next()`、最初の章の先頭で `prev()` を、重ねて呼んでも、例外にならず、位置の通知も出ず、
// 本文は1pxも動かない。そのあとも、頁めくりと章の移動が動く（foliate-js は、スクロール表示で、端の頁めくりが例外を出し、
// 移動の排他が戻らなくなる。その状態に入らないこと）。端でない場所では、これまでどおり動く（章をまたぐ頁めくりを含む）。
// スクロール表示の横書き（F-03）・縦書き（F-04。スクロール表示に固定）・頁をめくる表示の横書き（F-03）で確かめる。
//
// あえてやらなかったこと：
// - foliate-js の例外の文言を確かめること。文言は版で変わる。見るのは、例外にならないことと、そのあとも動くことだけ。
// - 位置の通知の中身を断定すること。端では「何も届かない」ことだけを見る。
// - 読み込み順に `linear="no"` の章（本の流れに入らない章）がある本。合成本に無いので、アダプタの判定（`turn-guard.ts`）の
//   単体試験が、作り物の章の並びで確かめる。
// - タッチ操作の `snap`。macOS のデスクトップでは使わない（テスト計画書§5.4）。
// - 時間（ms）で待つこと。待つのは、状態（通知が静かになる）と、描画のフレームの数。
// - 試験の題名を、ループで作ること。題名が文字列の定数でないと、タグ（@AC-xx）を読めない（pnpm check:trace）。

/** 「動いた」と見なす、本文の動きの下限（px）。画面（800×600）に比べて小さな値にして、組みの細かな違いに依らないようにする。 */
const MIN_MOVE_PX = 100;
/** 「動かない」と見なす、ずれの許容（px）。 */
const STILL_TOLERANCE_PX = 1;
/** 端で、同じ操作を重ねて呼ぶ回数。1回で終わらず、重ねても壊れないことを見る。 */
const REPEATS_AT_EDGE = 3;
/** 端まで「進む」で届くために、押す回数の上限（果てしなく続けないための歯止め）。 */
const MAX_TURNS = 60;
/** 操作のあと、組みが落ち着くのを待つ、描画のフレームの数。 */
const SETTLE_FRAMES = 3;
/**
 * スクロール表示で、これより近ければ、端にいる（px）。foliate-js の paginator が、本文の終わりと見なす距離と同じ
 * （固定したコミットの `viewSize - end > 2`）。ここでは、端に着いたことを知るためにだけ使う（アダプタの値は、定数
 * `SCROLL_END_TOLERANCE_PX`。同じ値であることは、単体試験が見る）。
 */
const SCROLL_END_TOLERANCE_PX = 2;
/** 端の少し手前まで戻す量（px）。残りが、許す距離より小さく、0 より大きい位置にする。 */
const BACK_INTO_TOLERANCE_PX = 1;
/** 章の移動の直後の印を消すために、小さくスクロールする量（px）。 */
const NUDGE_PX = 1;
/**
 * 端の少し手前まで戻して作る、章の終わりまでの残り（px）。許す距離の内側で、1px を超える。残りが 1px 以下の位置では、
 * 許す距離を 1px にする誤りと見分けがつかない（どちらも「端」と判定する）ので、1px を超える位置も確かめる。
 */
const REMAINING_ABOVE_ONE_PX = 1.5;
/** 端の少し手前まで戻す量（px）。残りが、許す距離をわずかに超える位置にする。 */
const BACK_BEYOND_TOLERANCE_PX = 3;
/** 許す距離をわずかに超える位置から「進む」と、動く量の下限（px）。端までの、残りの数 px が動く。 */
const MIN_LAST_STEP_PX = 1;

const BASE_SETTINGS: RenderSettings = {
  theme: 'light',
  fontFamily: 'book',
  fontScale: 1,
  lineHeight: 1.7,
  margin: 2,
  flow: 'paginated',
};

function withFlow(flow: EngineFlow): RenderSettings {
  return { ...BASE_SETTINGS, flow };
}

/** F-03・F-04 の最初の章の、最初と最後の段落。 */
const FIRST_PARAGRAPH = 'p-1-1';
const LAST_PARAGRAPH_OF_FIRST_CHAPTER = 'p-1-24';
/** 2つ目の章の最初の段落。 */
const FIRST_PARAGRAPH_OF_SECOND_CHAPTER = 'p-2-1';
/** 最後（3つ目）の章の、最初と最後の段落。本の最後の段落でもある。 */
const FIRST_PARAGRAPH_OF_LAST_CHAPTER = 'p-3-1';
const LAST_PARAGRAPH = 'p-3-24';

/** 描画部（foliate-js の paginator）が公開している目盛り。端にいるかを知るために読む。 */
interface RendererGauge {
  scrolled: boolean;
  start: number;
  end: number;
  viewSize: number;
  atStart: boolean;
  atEnd: boolean;
}

interface GaugeView extends HTMLElement {
  renderer: HTMLElement & RendererGauge;
}

interface ScrollView extends HTMLElement {
  renderer: HTMLElement & { scrollBy(dx: number, dy: number): void };
}

function gauge(page: Page): Promise<RendererGauge> {
  return page.evaluate(() => {
    const view = window.engineHarness.engine.element().querySelector<GaugeView>('foliate-view');
    if (view === null) throw new Error('foliate-view がない');
    const { scrolled, start, end, viewSize, atStart, atEnd } = view.renderer;
    return { scrolled, start, end, viewSize, atStart, atEnd };
  });
}

/** 本文が、最後の章の終わりに着いている。頁をめくる表示は、描画部の `atEnd`。スクロール表示は、残りの長さで見る。 */
function isAtEnd(state: RendererGauge): boolean {
  return state.scrolled ? state.viewSize - state.end <= SCROLL_END_TOLERANCE_PX : state.atEnd;
}

/** 本文が、章の先頭に着いている。頁をめくる表示は、描画部の `atStart`。スクロール表示は、`start` が 0。 */
function isAtStart(state: RendererGauge): boolean {
  return state.scrolled ? state.start <= 0 : state.atStart;
}

/** 本を開き、組み直しの通知が済むまで待つ。開けなかったら、試験を失敗にする。 */
async function openAndSettle(page: Page, testInfo: TestInfo, id: EngineBookId): Promise<void> {
  const result = await openBook(page, engineBookUrl(testInfo, id));
  if (!result.ok) throw new Error(`開けなかった：${JSON.stringify(result.error)}`);
  await quiet(page);
}

/** 設定を渡してから、本を開く（flow は、開く前に渡しておく）。 */
async function openWithFlow(
  page: Page,
  testInfo: TestInfo,
  id: EngineBookId,
  flow: EngineFlow,
): Promise<void> {
  await bootEngine(page);
  await applySettings(page, withFlow(flow));
  await openAndSettle(page, testInfo, id);
}

/** 最後の章の先頭へ移る（章の移動を2回）。 */
async function goToLastChapter(page: Page): Promise<void> {
  await turn(page, 'nextSection');
  await quiet(page);
  await turn(page, 'nextSection');
  await quiet(page);
  await expectInViewport(page, FIRST_PARAGRAPH_OF_LAST_CHAPTER, '最後の章の先頭の段落が出る');
}

/**
 * 章の移動の直後に付く、foliate-js の「位置を決めた直後」の印（paginator の `#justAnchored`）を消す。印が付いているあいだは、
 * 次のスクロールで、位置の通知が1回、出ない（スクロールの間引き 250 ms のあとに、印だけが消える）。実際の読書は、スクロールを
 * 重ねたあとなので、印は消えていて、動かして 250 ms 経つと、位置の通知が遅れて届く。章の移動のあとに、スクロールのイベントが
 * 起きるかは、環境（OS・負荷）で変わり、印が残ったまま進む環境と、消える環境がある。同じ状態にするために、小さくスクロールして、
 * 静かになるまで待つ。
 */
async function clearAnchorMark(page: Page): Promise<void> {
  await page.evaluate((shift) => {
    const view = window.engineHarness.engine.element().querySelector<ScrollView>('foliate-view');
    if (view === null) throw new Error('foliate-view がない');
    view.renderer.scrollBy(shift, 0);
  }, NUDGE_PX);
  await quiet(page);
}

/**
 * 「進む」を重ねて、本の最後（最後の章の終わり）へ届く。端に着いたかは、押す前に目盛りで見て、着いていたら押さない
 * （端での「進む」そのものは、試験の本体で呼ぶ）。
 */
async function turnToBookEnd(page: Page): Promise<void> {
  for (let turns = 0; turns < MAX_TURNS; turns += 1) {
    if (isAtEnd(await gauge(page))) return;
    await turn(page, 'next');
    await waitFrames(page, SETTLE_FRAMES);
  }
  throw new Error(`${String(MAX_TURNS)}回押しても、本の最後へ届かなかった`);
}

interface Moved {
  /** 段落の最初の1行が、右へ動いた距離（左へ動くと、負）。 */
  dx: number;
  /** 段落の最初の1行が、下へ動いた距離（上へ動くと、負）。 */
  dy: number;
}

/** 操作を1回して、段落 `id` の最初の1行が、どれだけ動いたかを返す。 */
async function movedBy(
  page: Page,
  id: string,
  operation: 'next' | 'prev' | 'nextSection' | 'prevSection',
): Promise<Moved> {
  const before = (await paragraphBoxes(page, id)).first;
  await turn(page, operation);
  await quiet(page);
  const after = (await paragraphBoxes(page, id)).first;
  return { dx: after.left - before.left, dy: after.top - before.top };
}

function expectSameBox(actual: ScreenBox, expected: ScreenBox, message: string): void {
  for (const edge of ['left', 'top', 'right', 'bottom'] as const) {
    expect(Math.abs(actual[edge] - expected[edge]), `${message}：${edge}`).toBeLessThanOrEqual(
      STILL_TOLERANCE_PX,
    );
  }
}

/**
 * 端で、`operation` を重ねて呼んでも、例外にならず（`turn` が、失敗で返ると、試験が失敗する）、位置の通知が届かず、
 * 段落 `id` が1pxも動かない。
 *
 * 基準（段落の位置と、届いた通知の数）を取る前に、静かになるまで待つ。端へ着いた直前の移動の通知は、遅れて届くことがある
 * （foliate-js は、スクロール表示で、動かして 250 ms 経ってから、位置の通知をもう1回出す）。待たずに基準を取ると、その通知が、
 * 「端で押した結果」に混ざる（macOS の CI で、1件、落ちた。#176）。
 * あえてやらなかったこと：決まった長さ（ms）を待つこと。待つのは、通知が静かになる状態。
 */
async function expectInertAtEdge(
  page: Page,
  operation: 'next' | 'prev',
  id: string,
  message: string,
): Promise<void> {
  await quiet(page);
  const before = (await paragraphBoxes(page, id)).all;
  const events = await eventCount(page);

  for (let count = 0; count < REPEATS_AT_EDGE; count += 1) {
    await turn(page, operation);
  }
  await quiet(page);

  expect(await relocationsSince(page, events), `${message}：位置の通知は届かない`).toStrictEqual(
    [],
  );
  expectSameBox((await paragraphBoxes(page, id)).all, before, `${message}：本文は動かない`);
}

/** 下へ（`dy` が正）十分に動いた。スクロール表示の横書きで、前へ戻ったとき。 */
function expectMovedDown(moved: Moved, message: string): void {
  expect(moved.dy, `${message}：下へ動く`).toBeGreaterThan(MIN_MOVE_PX);
}

/** 上へ十分に動いた。スクロール表示の横書きで、先へ進んだとき。 */
function expectMovedUp(moved: Moved, message: string): void {
  expect(moved.dy, `${message}：上へ動く`).toBeLessThan(-MIN_MOVE_PX);
}

/** 左へ十分に動いた。頁をめくる表示の横書きで、先へ進んだとき。縦書きで、前へ戻ったとき。 */
function expectMovedLeft(moved: Moved, message: string): void {
  expect(moved.dx, `${message}：左へ動く`).toBeLessThan(-MIN_MOVE_PX);
}

/** 右へ十分に動いた。頁をめくる表示の横書きで、前へ戻ったとき。縦書きで、先へ進んだとき。 */
function expectMovedRight(moved: Moved, message: string): void {
  expect(moved.dx, `${message}：右へ動く`).toBeGreaterThan(MIN_MOVE_PX);
}

/** 本の最後の章の終わりでの、そのあとの移動：章の移動が動く（移動の排他が戻っている）。 */
async function expectSectionMovesAfterEnd(page: Page): Promise<void> {
  await turn(page, 'prevSection');
  await quiet(page);
  await expectInViewport(
    page,
    FIRST_PARAGRAPH_OF_SECOND_CHAPTER,
    '前の章へ移れて、その章の先頭の段落が出る',
  );
}

/** 最初の章の先頭での、そのあとの移動：章の移動が動く。 */
async function expectSectionMovesAfterStart(page: Page): Promise<void> {
  await turn(page, 'nextSection');
  await quiet(page);
  await expectInViewport(
    page,
    FIRST_PARAGRAPH_OF_SECOND_CHAPTER,
    '次の章へ移れて、その章の先頭の段落が出る',
  );
}

/**
 * 本の最後に着いたところから、`px` だけ手前へ戻す（描画部の `scrollBy`）。章の終わりまでの残りが、小数や、許す距離
 * （`SCROLL_END_TOLERANCE_PX`）の近くになる位置を作る。実際の画面（拡大率が 1 でない）では、残りが小数になる。
 * 描画部の `scrollBy` は、スクロール表示の横書きでも、第1引数（`dx`）を、動かす量として読む（固定したコミット）。
 * あえてやらなかったこと：縦書きで同じ位置を作ること。縦書きは、`scrollBy` の範囲の式が、手前へ戻す向きを許さず、動かせない。
 * 判定は、組み方向で分かれない（`start`・`end`・`viewSize` だけで決める）ので、横書きの試験が、境目の代表になる。
 */
function scrollBackFromEnd(page: Page, px: number): Promise<void> {
  return page.evaluate((shift) => {
    const view = window.engineHarness.engine.element().querySelector<ScrollView>('foliate-view');
    if (view === null) throw new Error('foliate-view がない');
    view.renderer.scrollBy(-shift, 0);
  }, px);
}

/** 章の終わりまでの残り（px）。負は、終わりを、わずかに越えている。 */
async function remainingToEnd(page: Page): Promise<number> {
  const state = await gauge(page);
  return state.viewSize - state.end;
}

/**
 * 章の終わりまでの残りが `remaining`（px）になる位置まで、手前へ戻す。端に着いたところから呼ぶ。
 * 端に着いたときの残りは、組みによって少し違う（負のこともある）ので、戻す量は、いまの残りを読んで決める。
 */
async function scrollBackToRemaining(page: Page, remaining: number): Promise<void> {
  await scrollBackFromEnd(page, remaining - (await remainingToEnd(page)));
}

/**
 * 章をまたぐ頁めくり：章の終わりまで「進む」と、次の章の先頭へ移る。端の防御が、本の端でない章末まで止めないこと。
 * 通知の `sectionIndex` が 1 になるまで押す。
 */
async function turnUntilSecondChapter(page: Page): Promise<void> {
  const before = await eventCount(page);
  let sectionIndex = 0;
  for (let turns = 0; turns < MAX_TURNS && sectionIndex === 0; turns += 1) {
    await turn(page, 'next');
    await waitFrames(page, SETTLE_FRAMES);
    const latest = (await relocationsSince(page, before)).at(-1);
    sectionIndex = latest?.sectionIndex ?? 0;
  }
  await quiet(page);
  expect(sectionIndex, `${String(MAX_TURNS)}回以内に、2つ目の章へ移る`).toBe(1);
}

test.describe('FoliateEngine：本の端での頁めくり — 横書き・スクロール表示（F-03）', () => {
  registerPageErrorGuard();

  test('最後の章の終わりで next を重ねても、例外にならず、本文は動かない。そのあとも、戻れる（頁も章も） @AC-04 @AC-05', async ({
    page,
  }, testInfo) => {
    await openWithFlow(page, testInfo, 'F-03', 'scrolled');
    await goToLastChapter(page);
    await turnToBookEnd(page);
    await expectInViewport(page, LAST_PARAGRAPH, '本の最後の段落が、画面に出ている');

    await expectInertAtEdge(page, 'next', LAST_PARAGRAPH, '本の最後での next');

    expectMovedDown(await movedBy(page, LAST_PARAGRAPH, 'prev'), '端の next のあとの prev');
    await expectSectionMovesAfterEnd(page);
  });

  test('最後の章の終わりで next を重ねても、遅れて届く位置の通知が混ざらず、本文は動かない（章の移動の直後の印が消えた、読書の途中の状態） @AC-04 @AC-05', async ({
    page,
  }, testInfo) => {
    await openWithFlow(page, testInfo, 'F-03', 'scrolled');
    await goToLastChapter(page);
    await clearAnchorMark(page);
    await turnToBookEnd(page);
    await expectInViewport(page, LAST_PARAGRAPH, '本の最後の段落が、画面に出ている');

    await expectInertAtEdge(page, 'next', LAST_PARAGRAPH, '印が消えた状態の、本の最後での next');
  });

  test('最後の章の終わりの手前 1px（残りが 0 を超え、許す距離以内。実際の画面では小数になる）でも、next は何もしない @AC-04 @AC-05', async ({
    page,
  }, testInfo) => {
    await openWithFlow(page, testInfo, 'F-03', 'scrolled');
    await goToLastChapter(page);
    await turnToBookEnd(page);
    await scrollBackFromEnd(page, BACK_INTO_TOLERANCE_PX);
    await quiet(page);
    const remaining = await remainingToEnd(page);
    expect(remaining, '残りは、0 を超える').toBeGreaterThan(0);
    expect(remaining, '残りは、許す距離以内').toBeLessThanOrEqual(SCROLL_END_TOLERANCE_PX);

    await expectInertAtEdge(page, 'next', LAST_PARAGRAPH, '本の最後の手前 1px での next');

    expectMovedDown(await movedBy(page, LAST_PARAGRAPH, 'prev'), '端の手前の next のあとの prev');
  });

  test('最後の章の終わりまで残り約1.5px（1px を超え、許す距離以内）でも、next は何もしない @AC-04 @AC-05', async ({
    page,
  }, testInfo) => {
    await openWithFlow(page, testInfo, 'F-03', 'scrolled');
    await goToLastChapter(page);
    await turnToBookEnd(page);
    await scrollBackToRemaining(page, REMAINING_ABOVE_ONE_PX);
    await quiet(page);
    const remaining = await remainingToEnd(page);
    expect(remaining, '残りは、1px を超える').toBeGreaterThan(1);
    expect(remaining, '残りは、許す距離以内').toBeLessThanOrEqual(SCROLL_END_TOLERANCE_PX);

    await expectInertAtEdge(page, 'next', LAST_PARAGRAPH, '本の最後の手前 1.5px での next');

    expectMovedDown(await movedBy(page, LAST_PARAGRAPH, 'prev'), '端の手前の next のあとの prev');
  });

  test('最後の章の終わりまで残り約3px（許す距離を超える）なら、next は動いて、終わりへ届く。そのあとの next は何もしない @AC-04 @AC-05', async ({
    page,
  }, testInfo) => {
    await openWithFlow(page, testInfo, 'F-03', 'scrolled');
    await goToLastChapter(page);
    await turnToBookEnd(page);
    await scrollBackFromEnd(page, BACK_BEYOND_TOLERANCE_PX);
    await quiet(page);
    expect(await remainingToEnd(page), '残りは、許す距離を超える').toBeGreaterThan(
      SCROLL_END_TOLERANCE_PX,
    );

    const moved = await movedBy(page, LAST_PARAGRAPH, 'next');

    expect(Math.abs(moved.dy), '最後の数 px が、動く').toBeGreaterThan(MIN_LAST_STEP_PX);
    expect(await remainingToEnd(page), '終わりへ届く').toBeLessThanOrEqual(SCROLL_END_TOLERANCE_PX);
    await expectInertAtEdge(page, 'next', LAST_PARAGRAPH, '終わりへ届いたあとの next');
  });

  test('最初の章の先頭で prev を重ねても、例外にならず、本文は動かない。そのあとも、進める（頁も章も） @AC-04 @AC-05', async ({
    page,
  }, testInfo) => {
    await openWithFlow(page, testInfo, 'F-03', 'scrolled');
    expect(isAtStart(await gauge(page)), '開いた直後は、本の先頭にいる').toBe(true);

    await expectInertAtEdge(page, 'prev', FIRST_PARAGRAPH, '本の先頭での prev');

    expectMovedUp(await movedBy(page, FIRST_PARAGRAPH, 'next'), '端の prev のあとの next');
    await expectSectionMovesAfterStart(page);
  });

  test('本の端でない章末の next は、次の章の先頭へ移る（端の防御が、章をまたぐ頁めくりを止めない） @AC-04 @AC-05', async ({
    page,
  }, testInfo) => {
    await openWithFlow(page, testInfo, 'F-03', 'scrolled');

    await turnUntilSecondChapter(page);

    await expectInViewport(page, FIRST_PARAGRAPH_OF_SECOND_CHAPTER, '2つ目の章の先頭が出る');
  });

  test('本の端でない章の先頭の prev は、前の章の終わりへ戻る（端の防御が、章をまたぐ頁めくりを止めない） @AC-04 @AC-05', async ({
    page,
  }, testInfo) => {
    await openWithFlow(page, testInfo, 'F-03', 'scrolled');
    await turn(page, 'nextSection');
    await quiet(page);
    await expectInViewport(page, FIRST_PARAGRAPH_OF_SECOND_CHAPTER, '2つ目の章の先頭が出る');

    await turn(page, 'prev');
    await quiet(page);

    await expectInViewport(page, LAST_PARAGRAPH_OF_FIRST_CHAPTER, '前の章の最後の段落が出る');
  });
});

test.describe('FoliateEngine：本の端での頁めくり — 縦書き（F-04。スクロール表示に固定）', () => {
  registerPageErrorGuard();

  test('最後の章の終わりで next を重ねても、例外にならず、本文は動かない。そのあとも、戻れる（頁も章も） @AC-04 @AC-10', async ({
    page,
  }, testInfo) => {
    await openWithFlow(page, testInfo, 'F-04', 'scrolled');
    await goToLastChapter(page);
    await turnToBookEnd(page);
    await expectInViewport(page, LAST_PARAGRAPH, '本の最後の段落が、画面に出ている');

    await expectInertAtEdge(page, 'next', LAST_PARAGRAPH, '縦書きの、本の最後での next');

    expectMovedLeft(await movedBy(page, LAST_PARAGRAPH, 'prev'), '端の next のあとの prev');
    await expectSectionMovesAfterEnd(page);
  });

  test('最初の章の先頭で prev を重ねても、例外にならず、本文は動かない。そのあとも、進める（頁も章も） @AC-04 @AC-10', async ({
    page,
  }, testInfo) => {
    await openWithFlow(page, testInfo, 'F-04', 'scrolled');
    expect(isAtStart(await gauge(page)), '開いた直後は、本の先頭にいる').toBe(true);

    await expectInertAtEdge(page, 'prev', FIRST_PARAGRAPH, '縦書きの、本の先頭での prev');

    expectMovedRight(await movedBy(page, FIRST_PARAGRAPH, 'next'), '端の prev のあとの next');
    await expectSectionMovesAfterStart(page);
  });

  test('本の端でない章末の next は、次の章の先頭へ移る（縦書きでも、端の防御が止めない） @AC-04 @AC-10', async ({
    page,
  }, testInfo) => {
    await openWithFlow(page, testInfo, 'F-04', 'scrolled');

    await turnUntilSecondChapter(page);

    await expectInViewport(page, FIRST_PARAGRAPH_OF_SECOND_CHAPTER, '2つ目の章の先頭が出る');
  });

  test('本の端でない章の先頭の prev は、前の章の終わりへ戻る（縦書きでも、端の防御が止めない） @AC-04 @AC-10', async ({
    page,
  }, testInfo) => {
    await openWithFlow(page, testInfo, 'F-04', 'scrolled');
    await turn(page, 'nextSection');
    await quiet(page);
    await expectInViewport(page, FIRST_PARAGRAPH_OF_SECOND_CHAPTER, '2つ目の章の先頭が出る');

    await turn(page, 'prev');
    await quiet(page);

    await expectInViewport(page, LAST_PARAGRAPH_OF_FIRST_CHAPTER, '前の章の最後の段落が出る');
  });
});

test.describe('FoliateEngine：本の端での頁めくり — 横書き・頁をめくる表示（F-03。もとから例外にならない）', () => {
  registerPageErrorGuard();

  test('最後の章の終わりで next を重ねても、例外にならず、本文は動かない。そのあとも、戻れる（頁も章も） @AC-04', async ({
    page,
  }, testInfo) => {
    await openWithFlow(page, testInfo, 'F-03', 'paginated');
    await goToLastChapter(page);
    await turnToBookEnd(page);
    await expectInViewport(page, LAST_PARAGRAPH, '本の最後の段落が、画面に出ている');

    await expectInertAtEdge(page, 'next', LAST_PARAGRAPH, '頁をめくる表示の、本の最後での next');

    expectMovedRight(await movedBy(page, LAST_PARAGRAPH, 'prev'), '端の next のあとの prev');
    await expectSectionMovesAfterEnd(page);
  });

  test('最初の章の先頭で prev を重ねても、例外にならず、本文は動かない。そのあとも、進める（頁も章も） @AC-04', async ({
    page,
  }, testInfo) => {
    await openWithFlow(page, testInfo, 'F-03', 'paginated');
    expect(isAtStart(await gauge(page)), '開いた直後は、本の先頭にいる').toBe(true);

    await expectInertAtEdge(page, 'prev', FIRST_PARAGRAPH, '頁をめくる表示の、本の先頭での prev');

    expectMovedLeft(await movedBy(page, FIRST_PARAGRAPH, 'next'), '端の prev のあとの next');
    await expectSectionMovesAfterStart(page);
  });
});
