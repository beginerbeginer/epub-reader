import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type {
  EngineFlow,
  RenderSettings,
} from '../../src/renderer/application/ports/reader-engine.ts';
import {
  applySettings,
  bootEngine,
  closeBook,
  engineBookUrl,
  eventCount,
  expectInViewport,
  flowsAtLoad,
  flowWritesDuring,
  openBook,
  paragraphBoxes,
  quiet,
  recordedSections,
  recordFlowAtLoad,
  relocationsSince,
  SCREEN,
  turn,
  waitFrames,
  type EngineBookId,
  type ScreenBox,
  type SyntheticView,
} from './support/engine-harness.ts';
import { registerPageErrorGuard } from './support/sp02-common.ts';

// アダプタ（FoliateEngine。M3-06c-2）の、表示方式（flow）と、縦書きのスクロール固定（詳細設計§5.4「applySettings」、
// テスト計画書§5.6）。実物の foliate-js を、Chromium で、アダプタを通して動かし、「進む」操作で、本文が、どちらへ動くかで
// 確かめる（頁をめくる表示の横書きは、横へ。スクロール表示の横書きは、縦へ。スクロール表示の縦書きは、横へ）。
//
// あえてやらなかったこと：
// - 描画部（foliate-js の paginator）の `flow` 属性の値を、直接読んで確かめること。属性が正しくても、本文が期待どおりに
//   動かなければ、読む人には意味がない。見るのは、段落が動く向きと、最後の段落まで届くこと。作り物の `load` の試験だけが、
//   外れた文書を触らないことを、属性の値で見る（動きでは、見えないため）。
// - 画像比較。エンジンだけの足場の画面は、読書の画面の見た目の基準にならない。設定を当てた本文の画像比較は、読書の画面が
//   できてから（M3-08）撮る。位置の検査は、ここで行う（CLAUDE.md の必ず守ること2）。
// - 時間（ms）で待つこと。待つのは、状態（通知が静かになる）と、描画のフレームの数。
// - 試験の題名を、ループで作ること。題名が文字列の定数でないと、タグ（@AC-xx）を読めない（pnpm check:trace）。

/** 1回の「進む」で、本文が動く距離の下限（px）。画面（800×600）に比べて小さな値にして、組みの細かな違いに依らないようにする。 */
const MIN_MOVE_PX = 100;
/** 動かないはずの向きの、ずれの許容（px）。 */
const STILL_TOLERANCE_PX = 2;
/** 縦書きの本文の最後の段落まで、「進む」で届くために、押す回数の上限（果てしなく続けないための歯止め）。 */
const MAX_TURNS_TO_END = 40;
/** 「進む」や設定のあと、組みが落ち着くのを待つ、描画のフレームの数。 */
const SETTLE_FRAMES = 3;

/** F-03 の第2章の `p-2-16` の始まり（SP-02 の試験と同じ）。 */
const VALID_POSITION = 'epubcfi(/6/4!/4/40[p-2-16])';

const BASE_SETTINGS: RenderSettings = {
  theme: 'light',
  fontFamily: 'book',
  fontScale: 1,
  lineHeight: 1.7,
  margin: 2,
  flow: 'paginated',
};

function withFlow(flow: EngineFlow, fontScale = 1): RenderSettings {
  return { ...BASE_SETTINGS, flow, fontScale };
}

/**
 * F-05 の第1章は、3段落で、ふつうの文字の大きさでは、1画面に収まる（「進む」が、次の章へ進んでしまう）。画面を超える
 * 長さにするため、文字を最大（UI設計書§5）の倍率にする。
 */
const LARGE_FONT_SCALE = 2;

/** 本を開き、組み直しの通知が済むまで待つ。開けなかったら、試験を失敗にする。 */
async function openAndSettle(
  page: Page,
  testInfo: TestInfo,
  id: EngineBookId,
  lastLocation?: string,
): Promise<void> {
  const result = await openBook(page, engineBookUrl(testInfo, id), lastLocation);
  if (!result.ok) throw new Error(`開けなかった：${JSON.stringify(result.error)}`);
  await quiet(page);
}

interface Moved {
  /** 段落の最初の1行が、右へ動いた距離（左へ動くと、負）。 */
  dx: number;
  /** 段落の最初の1行が、下へ動いた距離（上へ動くと、負）。 */
  dy: number;
}

/** 「進む」を1回して、段落 `id` の最初の1行が、どれだけ動いたかを返す。 */
async function movedByNext(page: Page, id: string): Promise<Moved> {
  const before = (await paragraphBoxes(page, id)).first;
  await turn(page, 'next');
  await quiet(page);
  const after = (await paragraphBoxes(page, id)).first;
  return { dx: after.left - before.left, dy: after.top - before.top };
}

/** 横へ動いた（左へ。頁をめくる表示の横書き）：左へ十分に動き、縦には動かない。 */
function expectMovedLeft(moved: Moved, message: string): void {
  expect(moved.dx, `${message}：左へ動く`).toBeLessThan(-MIN_MOVE_PX);
  expect(Math.abs(moved.dy), `${message}：縦には動かない`).toBeLessThanOrEqual(STILL_TOLERANCE_PX);
}

/** 縦へ動いた（上へ。スクロール表示の横書き）：上へ十分に動き、横には動かない。 */
function expectMovedUp(moved: Moved, message: string): void {
  expect(moved.dy, `${message}：上へ動く`).toBeLessThan(-MIN_MOVE_PX);
  expect(Math.abs(moved.dx), `${message}：横には動かない`).toBeLessThanOrEqual(STILL_TOLERANCE_PX);
}

/** 縦書きのスクロール表示：右へ動く（最初の段落が右へ出て、後の段落が左から入る）。縦には動かない。 */
function expectMovedRight(moved: Moved, message: string): void {
  expect(moved.dx, `${message}：右へ動く`).toBeGreaterThan(MIN_MOVE_PX);
  expect(Math.abs(moved.dy), `${message}：縦には動かない`).toBeLessThanOrEqual(STILL_TOLERANCE_PX);
}

function intersectsScreen(box: ScreenBox): boolean {
  return box.right > 0 && box.left < SCREEN.width && box.bottom > 0 && box.top < SCREEN.height;
}

/** 本の入れ物の中の `<foliate-view>` の、最小の型（作り物の `load` を出すため）。 */
type FlowView = SyntheticView;

/** 描画部（foliate-js の paginator）の `flow` 属性。作り物の `load` の試験だけが、値を直接見る。 */
function flowAttribute(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const view = window.engineHarness.engine.element().querySelector<FlowView>('foliate-view');
    if (view === null) throw new Error('foliate-view がない');
    return view.renderer.getAttribute('flow');
  });
}

test.describe('FoliateEngine：表示方式（flow）— 横書き（F-03）', () => {
  registerPageErrorGuard();

  test('flow が scrolled：「進む」と、本文が縦に動く（横には動かない） @AC-05', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await applySettings(page, withFlow('scrolled'));
    await openAndSettle(page, testInfo, 'F-03');

    expectMovedUp(await movedByNext(page, 'p-1-1'), 'スクロール表示の横書き');
  });

  test('flow が paginated：「進む」と、本文が横に動く（縦には動かない） @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await applySettings(page, withFlow('paginated'));
    await openAndSettle(page, testInfo, 'F-03');

    expectMovedLeft(await movedByNext(page, 'p-1-1'), '頁をめくる表示の横書き');
  });

  test('設定を渡していないとき：頁をめくる表示（「進む」と、本文が横に動く） @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, testInfo, 'F-03');

    expectMovedLeft(await movedByNext(page, 'p-1-1'), '設定なしの横書き');
  });

  test('開いたあとに paginated から scrolled へ変える：切り替わり、いま見ている段落が画面に残る。通知は layout だけ @AC-05 @AC-13', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await applySettings(page, withFlow('paginated'));
    await openAndSettle(page, testInfo, 'F-03', VALID_POSITION);
    await expectInViewport(page, 'p-2-16', '復元した段落が画面にある');
    const before = await eventCount(page);

    await applySettings(page, withFlow('scrolled'));
    await quiet(page);

    await expectInViewport(page, 'p-2-16', '表示方式を変えても、同じ段落が画面にある');
    const causes = (await relocationsSince(page, before)).map((relocation) => relocation.cause);
    expect(
      causes.filter((cause) => cause !== 'layout'),
      '組み直しの通知は、layout だけ（user・jump が混ざらない）',
    ).toEqual([]);
    expectMovedUp(await movedByNext(page, 'p-2-16'), '変えたあとは、スクロール表示');
  });

  test('開いたあとに scrolled から paginated へ戻す：切り替わり、いま見ている段落が画面に残る。通知は layout だけ @AC-05 @AC-13', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await applySettings(page, withFlow('scrolled'));
    await openAndSettle(page, testInfo, 'F-03', VALID_POSITION);
    await expectInViewport(page, 'p-2-16', '復元した段落が画面にある');
    const before = await eventCount(page);

    await applySettings(page, withFlow('paginated'));
    await quiet(page);

    await expectInViewport(page, 'p-2-16', '表示方式を変えても、同じ段落が画面にある');
    const causes = (await relocationsSince(page, before)).map((relocation) => relocation.cause);
    expect(
      causes.filter((cause) => cause !== 'layout'),
      '組み直しの通知は、layout だけ（user・jump が混ざらない）',
    ).toEqual([]);
    expectMovedLeft(await movedByNext(page, 'p-2-16'), '戻したあとは、頁をめくる表示');
  });

  test('flow が scrolled のまま、保存した位置を復元して開く：復元先の段落が画面にある @AC-13', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await applySettings(page, withFlow('scrolled'));

    await openAndSettle(page, testInfo, 'F-03', VALID_POSITION);

    await expectInViewport(page, 'p-2-16', '復元先の段落が画面にある');
  });
});

test.describe('FoliateEngine：表示方式（flow）— 縦書き（F-04）', () => {
  registerPageErrorGuard();

  test('flow が paginated でも、スクロール表示に固定される：「進む」と、本文が横（右）に動く @AC-10', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await applySettings(page, withFlow('paginated'));
    await openAndSettle(page, testInfo, 'F-04');

    expectMovedRight(await movedByNext(page, 'p-1-1'), '縦書き（設定は paginated）');
  });

  test('flow が scrolled のときも、同じ：「進む」と、本文が横（右）に動く @AC-10', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await applySettings(page, withFlow('scrolled'));
    await openAndSettle(page, testInfo, 'F-04');

    expectMovedRight(await movedByNext(page, 'p-1-1'), '縦書き（設定は scrolled）');
  });

  test('設定を渡していないときも、縦書きは、スクロール表示 @AC-10', async ({ page }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, testInfo, 'F-04');

    expectMovedRight(await movedByNext(page, 'p-1-1'), '縦書き（設定なし）');
  });

  test('第1章の最後の段落まで、「進む」で届く（頁をめくる表示の設定でも） @AC-10 @AC-17', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await applySettings(page, withFlow('paginated'));
    await openAndSettle(page, testInfo, 'F-04');

    let reached = false;
    for (let turns = 0; turns < MAX_TURNS_TO_END && !reached; turns += 1) {
      reached = intersectsScreen((await paragraphBoxes(page, 'p-1-24')).all);
      if (!reached) {
        await turn(page, 'next');
        await waitFrames(page, SETTLE_FRAMES);
      }
    }

    expect(reached, '第1章の最後の段落（p-1-24）が、画面に入る').toBe(true);
  });

  test('開いたあとに、flow に paginated を渡しても、スクロール表示のまま @AC-10', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await applySettings(page, withFlow('scrolled'));
    await openAndSettle(page, testInfo, 'F-04');

    await applySettings(page, withFlow('paginated'));
    await quiet(page);

    expectMovedRight(await movedByNext(page, 'p-1-1'), '縦書き（開いたあとに paginated を渡した）');
  });

  test('縦書きの本を閉じて、横書きの本を開く：表示方式を引き継がない（paginated なら、横に動く） @AC-04 @AC-10', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await applySettings(page, withFlow('paginated'));
    await openAndSettle(page, testInfo, 'F-04');
    await closeBook(page);

    await openAndSettle(page, testInfo, 'F-03');

    expectMovedLeft(await movedByNext(page, 'p-1-1'), '縦書きの本のあとの、横書きの本');
  });
});

test.describe('FoliateEngine：表示方式（flow）— 縦横が混ざった本（F-05）', () => {
  registerPageErrorGuard();

  test('flow が paginated：章を移るたびに、横書きの章は頁をめくり、縦書きの章はスクロールになる @AC-08 @AC-10', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await applySettings(page, withFlow('paginated', LARGE_FONT_SCALE));
    await openAndSettle(page, testInfo, 'F-05');
    expect((await recordedSections(page)).at(-1)?.axis, '第1章は、横書き').toBe('horizontal');
    expectMovedLeft(await movedByNext(page, 'p-1-1'), '第1章（横書き）');

    await turn(page, 'nextSection');
    await quiet(page);
    expect((await recordedSections(page)).at(-1)?.axis, '第2章は、縦書き').toBe('vertical');
    expectMovedRight(await movedByNext(page, 'p-2-1'), '第2章（縦書き）');

    await turn(page, 'nextSection');
    await quiet(page);
    expect((await recordedSections(page)).at(-1)?.axis, '第3章は、横書き').toBe('horizontal');
    expectMovedLeft(await movedByNext(page, 'p-3-1'), '第3章（横書き）。縦書きの章のあとで、戻る');
  });

  test('flow が scrolled：横書きの章は縦へ、縦書きの章は横へ動く @AC-08 @AC-10', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await applySettings(page, withFlow('scrolled', LARGE_FONT_SCALE));
    await openAndSettle(page, testInfo, 'F-05');
    expectMovedUp(await movedByNext(page, 'p-1-1'), '第1章（横書き）');

    await turn(page, 'nextSection');
    await quiet(page);
    expectMovedRight(await movedByNext(page, 'p-2-1'), '第2章（縦書き）');

    await turn(page, 'nextSection');
    await quiet(page);
    expectMovedUp(await movedByNext(page, 'p-3-1'), '第3章（横書き）');
  });

  test('章を続けて移しても、最後に表示した章に合う（縦書きの章を通り過ぎて、横書きの章へ） @AC-08', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await applySettings(page, withFlow('paginated'));
    await openAndSettle(page, testInfo, 'F-05');

    await page.evaluate(async () => {
      const { engine } = window.engineHarness;
      await engine.nextSection();
      await engine.nextSection();
    });
    await quiet(page);

    expect((await recordedSections(page)).at(-1)?.axis, '最後に表示した章は、横書き').toBe(
      'horizontal',
    );
    expectMovedLeft(await movedByNext(page, 'p-3-1'), '第3章（横書き）');
  });
});

test.describe('FoliateEngine：表示方式（flow）と、本文の文書の出入り', () => {
  registerPageErrorGuard();

  test('表示から外れた文書の load は、flow を触らない。表示している文書の load は、合わせる（作り物の通知） @AC-08', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await applySettings(page, withFlow('paginated'));
    await openAndSettle(page, testInfo, 'F-03');

    // アダプタが決める値（paginated）と、わざと違う値にしておく
    await page.evaluate(() => {
      const view = window.engineHarness.engine.element().querySelector<FlowView>('foliate-view');
      if (view === null) throw new Error('foliate-view がない');
      view.renderer.setAttribute('flow', 'scrolled');
    });
    // 表示から外れた文書（このページの文書）の load
    await page.evaluate(() => {
      const view = window.engineHarness.engine.element().querySelector<FlowView>('foliate-view');
      if (view === null) throw new Error('foliate-view がない');
      view.dispatchEvent(new CustomEvent('load', { detail: { doc: document, index: 0 } }));
    });
    await waitFrames(page, SETTLE_FRAMES);
    const afterDetached = await flowAttribute(page);
    // 表示している文書の load
    await page.evaluate(() => {
      const view = window.engineHarness.engine.element().querySelector<FlowView>('foliate-view');
      if (view === null) throw new Error('foliate-view がない');
      const [content] = view.renderer.getContents();
      if (content === undefined) throw new Error('本文が表示されていない');
      view.dispatchEvent(
        new CustomEvent('load', { detail: { doc: content.doc, index: content.index } }),
      );
    });
    await waitFrames(page, SETTLE_FRAMES);
    const afterDisplayed = await flowAttribute(page);

    expect(afterDetached, '外れた文書の load では、触らない').toBe('scrolled');
    expect(afterDisplayed, '表示している文書の load で、設定どおり（paginated）に合わせる').toBe(
      'paginated',
    );
  });

  test('load のあと、次のフレームの前に本を閉じても、例外が出ない @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await applySettings(page, withFlow('paginated'));
    await openAndSettle(page, testInfo, 'F-03');

    await page.evaluate(async () => {
      const { engine } = window.engineHarness;
      const view = engine.element().querySelector<FlowView>('foliate-view');
      if (view === null) throw new Error('foliate-view がない');
      const [content] = view.renderer.getContents();
      if (content === undefined) throw new Error('本文が表示されていない');
      view.dispatchEvent(
        new CustomEvent('load', { detail: { doc: content.doc, index: content.index } }),
      );
      await engine.close();
    });
    await waitFrames(page, SETTLE_FRAMES);

    // ページの例外は、registerPageErrorGuard が、失敗にする
  });
});

test.describe('FoliateEngine：表示方式（flow）— 本を開く瞬間と、書き直し', () => {
  registerPageErrorGuard();

  /** 描画部は、`flow` の属性が `scrolled` のときだけスクロール表示で、それ以外（属性が無いときも）は、頁をめくる表示。 */
  function shownAs(attribute: string | null | undefined): EngineFlow {
    return attribute === 'scrolled' ? 'scrolled' : 'paginated';
  }

  test('flow が scrolled：最初の章が表示される時点で、すでにスクロール表示になっている（頁をめくる表示から、あとで切り替わらない） @AC-05', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await applySettings(page, withFlow('scrolled'));
    await recordFlowAtLoad(page);

    await openAndSettle(page, testInfo, 'F-03');

    const [first] = await flowsAtLoad(page);
    expect(shownAs(first), '最初の load の時点の表示方式').toBe('scrolled');
  });

  test('flow が paginated：最初の章が表示される時点では、スクロール表示になっていない（横書きの最初の章は、設定の値で出る） @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await applySettings(page, withFlow('paginated'));
    await recordFlowAtLoad(page);

    await openAndSettle(page, testInfo, 'F-03');

    const loads = await flowsAtLoad(page);
    expect(loads.length, 'load が、1回以上届いた').toBeGreaterThan(0);
    expect(shownAs(loads[0]), '最初の load の時点の表示方式').toBe('paginated');
  });

  test('横書き：同じ表示方式を渡し直しても、flow の属性を書き直さない。変えたときだけ、1回書く @AC-05', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await applySettings(page, withFlow('paginated'));
    await openAndSettle(page, testInfo, 'F-03');

    const same = await flowWritesDuring(page, () => applySettings(page, withFlow('paginated')));
    const changed = await flowWritesDuring(page, () => applySettings(page, withFlow('scrolled')));
    const sameAgain = await flowWritesDuring(page, () => applySettings(page, withFlow('scrolled')));

    expect({ same, changed, sameAgain }, '属性を書いた回数').toEqual({
      same: 0,
      changed: 1,
      sameAgain: 0,
    });
  });

  test('縦書き：どちらの表示方式を渡し直しても、flow の属性を書き直さない（もう、スクロール表示だから） @AC-10', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await applySettings(page, withFlow('paginated'));
    await openAndSettle(page, testInfo, 'F-04');

    const paginated = await flowWritesDuring(page, () =>
      applySettings(page, withFlow('paginated')),
    );
    const scrolled = await flowWritesDuring(page, () => applySettings(page, withFlow('scrolled')));

    expect({ paginated, scrolled }, '属性を書いた回数').toEqual({ paginated: 0, scrolled: 0 });
  });
});
