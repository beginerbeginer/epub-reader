import { expect, type JSHandle, type Page, test, type TestInfo } from '@playwright/test';
import type { EngineMove } from '../../src/renderer/application/ports/reader-engine.ts';
import type { Settings } from '../../src/shared/types/settings.ts';
import { bodyFrame, paragraphBoxes } from '../engine/support/engine-harness.ts';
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
} from './support/body-position.ts';
import {
  bootReaderApp,
  type ExpectedBook,
  loadExpectedBook,
  openBook,
  readerLocators,
  readerSection,
  settlePosition,
  type UiBookId,
} from './support/reader-app.ts';

// 読書の画面（S-02）のキー操作（M3-10b。詳細設計§11.5・§11.6、UI設計書§6.3、テスト計画書§5.13）。
// 本を開いた画面で、実際にキーを押して、本文が動くことを確かめる。キーの割り当ての規則だけの確かめは、単体試験
// （tests/unit/reader-keys.test.ts）。キーを窓口へつなぐ部品の確かめは、tests/unit/ui-reader-keys.test.ts。
//
// 「動いたこと」は、本文の見え方（段落の位置）で確かめる。「動かなかったこと」は、本文が動かないことに加えて、
// エンジンの操作が呼ばれなかったことで確かめる。後者のために、窓口が作ったエンジンの `next`・`prev`・`nextSection`・
// `prevSection` に、呼ばれたこと・終わったことを数える見張りをつける（`watchEngineMoves`）。見張りは、元の操作を、
// そのまま呼ぶ。
//
// 本の中（iframe）にフォーカスがあるとき（本文をクリックしたあと）のキーは、アダプタが、入れ物へ転送する（M3-10e。詳細設計§5.4
// 「本の中で押されたキー」）。転送そのものの確かめは、エンジン契約試験（tests/engine/foliate-engine-keys.spec.ts）。ここでは、
// 転送されたキーで、読書の画面の本文が動くことだけを、本文をクリックしてから確かめる。
//
// あえてやらなかったこと：
// - 本文を少しずつ動かすキー（横書きのスクロール表示の ↓・↑）。M3-10f（エンジンに操作を足す）。
// - パネル・しおり・文字の大きさ・Esc・蔵書へ戻る（Cmd＋W）のつなぎ。それぞれのタスクが、パネルなどと一緒に足す。
//   つないでいないキーが、ブラウザの既定の動作を止めないことだけを、ここで確かめる。
// - 変換の途中のキーを、実際の変換で作ること。ブラウザの自動操作では、変換の状態（`isComposing`）を持つキーを
//   作れないので、そのキーのイベントを、本の画面へ送る。
// - 時間（ms）で待つこと。キーのあとは、エンジンの操作が終わるまで（見張りの数）と、位置の通知が静かになるまで
//   （フレームの数）を待つ。「動かない」ことを見るのは、エンジンの操作が、キーのイベントの中で、その場で呼ばれる
//   （待たなくてよい）ので、キーを押した直後に、数を読む。
// - 試験の題名を、ループで作ること。題名が文字列の定数でないと、タグ（@AC-xx）を読めない（pnpm check:trace）。

/** 見張りが数える、エンジンの操作の記録。 */
interface MoveLog {
  /** 呼ばれた操作の名前。呼ばれた順。 */
  started: EngineMove[];
  /** 終わった操作の数。 */
  finished: number;
}

/** 見張りの記録を読む手段。 */
interface MoveWatch {
  started: () => Promise<EngineMove[]>;
  finished: () => Promise<number>;
}

/** `window` が受けた `keydown` の記録。 */
interface KeydownRecord {
  key: string;
  /** ホストの文書が、キーを処理し終えたあと（`window` に届いたとき）に、ブラウザの既定の動作が止められていたか。 */
  defaultPrevented: boolean;
}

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

/**
 * 窓口が作ったエンジンの、頁めくり・章の移動の4つの操作に、見張りをつける。見張りは、呼ばれた操作の名前と、終わった
 * 数を数え、元の操作を、そのまま呼ぶ。
 */
async function watchEngineMoves(page: Page): Promise<MoveWatch> {
  const log: JSHandle<MoveLog> = await page.evaluateHandle(() => {
    const engine = window.readerApp.engine();
    if (engine === null) throw new Error('エンジンが、まだ作られていない');
    const record: MoveLog = { started: [], finished: 0 };
    const names: EngineMove[] = ['next', 'prev', 'nextSection', 'prevSection'];
    for (const name of names) {
      const original = engine[name].bind(engine);
      engine[name] = async () => {
        record.started.push(name);
        try {
          await original();
        } finally {
          record.finished += 1;
        }
      };
    }
    return record;
  });
  return {
    started: () => log.evaluate((record) => [...record.started]),
    finished: () => log.evaluate((record) => record.finished),
  };
}

/** ページの `window` で受けた `keydown` を、記録し始める。 */
async function watchKeydowns(page: Page): Promise<() => Promise<KeydownRecord[]>> {
  const records: JSHandle<KeydownRecord[]> = await page.evaluateHandle(() => {
    const seen: KeydownRecord[] = [];
    window.addEventListener('keydown', (event) => {
      seen.push({ key: event.key, defaultPrevented: event.defaultPrevented });
    });
    return seen;
  });
  return () => records.evaluate((seen) => [...seen]);
}

/**
 * キーを押し、エンジンの操作が1つ終わり、位置の通知が静かになるまで待つ。本文を動かすキーに使う
 * （動かないキーに使うと、操作が終わるのを待ちきれずに、失敗する）。
 */
async function press(page: Page, watch: MoveWatch, key: string): Promise<void> {
  const before = await watch.finished();
  await page.keyboard.press(key);
  await expect
    .poll(() => watch.finished(), { message: `${key}：エンジンの操作が1つ終わる` })
    .toBe(before + 1);
  await settlePosition(page);
}

interface Step extends Moved {
  /** キーの前の、画面内の先頭の段落。 */
  before: VisibleParagraph;
  /** キーのあとの、画面内の先頭の段落。 */
  after: VisibleParagraph;
}

/**
 * キーを1回押して、画面内の先頭にあった段落の、最初の1行が動いた距離を返す。同じ文書の中で動くことが前提
 * （文書をまたぐと、その段落が本文から消えるので、そこで失敗する）。
 */
async function pressStep(
  page: Page,
  watch: MoveWatch,
  key: string,
  order: readonly string[],
): Promise<Step> {
  const before = await firstVisibleParagraph(page, order);
  const from = (await paragraphBoxes(page, before.id)).first;
  await press(page, watch, key);
  const to = (await paragraphBoxes(page, before.id)).first;
  return {
    dx: to.left - from.left,
    dy: to.top - from.top,
    before,
    after: await firstVisibleParagraph(page, order),
  };
}

function firstParagraphOf(expected: ExpectedBook, chapterIndex: number): string {
  const paragraph = expected.chapters[chapterIndex]?.paragraphs[0];
  if (paragraph === undefined) throw new Error(`${String(chapterIndex + 1)}番目の章に、段落がない`);
  return paragraph.id;
}

/** 読書の画面の入れ物の中へ、見本の要素（`<input>`）を足し、フォーカスを当てる。 */
async function focusDecoyInput(page: Page): Promise<void> {
  const { root } = readerLocators(page);
  await root.evaluate((container) => {
    const input = document.createElement('input');
    input.type = 'text';
    input.dataset.testid = 'decoy-input';
    container.append(input);
  });
  await root.getByTestId('decoy-input').focus();
}

/**
 * 本の文書（iframe）へ、フォーカスを移す。本文の最初の段落を、実際にクリックする（利用者が、本文を押したのと同じ）。
 * 本の文書がフォーカスを持つことを、先に確かめる（フォーカスがホストにあると、転送がなくても、キーが届いてしまう）。
 */
async function focusBookText(page: Page): Promise<void> {
  const frame = await bodyFrame(page);
  await frame.locator('p').first().click();
  expect(await frame.evaluate(() => document.hasFocus()), '本の文書が、フォーカスを持つ').toBe(
    true,
  );
}

test.describe('S-02 読書のキー操作：横書き・頁をめくる表示（F-03）', () => {
  registerPageErrorGuard();

  test('→・Space・PageDown で次の頁（本文が左へ動く）、←・Shift＋Space・PageUp で前の頁（元の頁に戻る） @AC-04', async ({
    page,
  }, testInfo) => {
    const { order } = await openReader(page, testInfo, 'F-03');
    const watch = await watchEngineMoves(page);
    const pairs: readonly (readonly [string, string])[] = [
      ['ArrowRight', 'ArrowLeft'],
      ['Space', 'Shift+Space'],
      ['PageDown', 'PageUp'],
    ];

    for (const [forward, backward] of pairs) {
      const step = await pressStep(page, watch, forward, order);

      expect(step.before.id, `${forward} の前は、最初の頁`).toBe(order[0]);
      expectMovedLeft(step, forward);
      expect(
        step.after.index,
        `${forward}：画面内の先頭の段落が、後ろの段落に変わる`,
      ).toBeGreaterThan(step.before.index);

      await press(page, watch, backward);

      expect((await firstVisibleParagraph(page, order)).id, `${backward} で、元の頁に戻る`).toBe(
        step.before.id,
      );
    }
    expect(await watch.started(), '押したキーの数だけ、エンジンの操作が呼ばれた').toStrictEqual([
      'next',
      'prev',
      'next',
      'prev',
      'next',
      'prev',
    ]);
  });

  test('Cmd＋] で次の章の先頭、Cmd＋[ で前の章の先頭へ移る @AC-04', async ({ page }, testInfo) => {
    const { expected, order } = await openReader(page, testInfo, 'F-03');
    const watch = await watchEngineMoves(page);

    await press(page, watch, 'Meta+]');

    expect((await readerSection(page))?.sectionIndex, 'Cmd＋] で、次の章').toBe(1);
    expect((await firstVisibleParagraph(page, order)).id, '次の章の先頭の段落').toBe(
      firstParagraphOf(expected, 1),
    );

    await press(page, watch, 'Meta+[');

    expect((await readerSection(page))?.sectionIndex, 'Cmd＋[ で、前の章').toBe(0);
    expect((await firstVisibleParagraph(page, order)).id, '最初の章の先頭の段落').toBe(
      firstParagraphOf(expected, 0),
    );
    expect(await watch.started()).toStrictEqual(['nextSection', 'prevSection']);
  });

  test('受けたキーは、ブラウザの既定の動作を止める。つないでいないキー（Cmd＋2・Esc）は、止めない @AC-04', async ({
    page,
  }, testInfo) => {
    await openReader(page, testInfo, 'F-03');
    const watch = await watchEngineMoves(page);
    const keydowns = await watchKeydowns(page);

    await press(page, watch, 'ArrowRight');
    await press(page, watch, 'Space');
    await page.keyboard.press('Meta+2');
    await page.keyboard.press('Escape');

    expect(await keydowns()).toStrictEqual([
      { key: 'ArrowRight', defaultPrevented: true },
      { key: ' ', defaultPrevented: true },
      { key: 'Meta', defaultPrevented: false },
      { key: '2', defaultPrevented: false },
      { key: 'Escape', defaultPrevented: false },
    ]);
    expect(await watch.started(), 'つないでいないキーでは、エンジンを呼ばない').toStrictEqual([
      'next',
      'next',
    ]);
  });

  test('文字の入力欄にフォーカスがあるとき、→・Space・PageDown・Shift＋Space は、本文を動かさず、ブラウザに残る @AC-04', async ({
    page,
  }, testInfo) => {
    const { order } = await openReader(page, testInfo, 'F-03');
    const watch = await watchEngineMoves(page);
    const keydowns = await watchKeydowns(page);
    const first = await firstVisibleParagraph(page, order);
    await focusDecoyInput(page);

    for (const key of ['ArrowRight', 'Space', 'PageDown', 'Shift+Space']) {
      await page.keyboard.press(key);
    }

    expect(await watch.started(), '入力欄では、エンジンを呼ばない').toStrictEqual([]);
    expect(await keydowns(), '入力欄のキーは、止めない').toStrictEqual([
      { key: 'ArrowRight', defaultPrevented: false },
      { key: ' ', defaultPrevented: false },
      { key: 'PageDown', defaultPrevented: false },
      { key: 'Shift', defaultPrevented: false },
      { key: ' ', defaultPrevented: false },
    ]);
    await expect(
      readerLocators(page).root.getByTestId('decoy-input'),
      'Space は、文字として入る',
    ).toHaveValue('  ');
    expect((await firstVisibleParagraph(page, order)).id, '本文は、動かない').toBe(first.id);
  });

  test('ボタンにフォーカスがあるとき、→ は頁をめくり（フォーカスはボタンに残る）、Space はボタンを押す（頁はめくらず、蔵書の画面へ戻る） @AC-04', async ({
    page,
  }, testInfo) => {
    await openReader(page, testInfo, 'F-03');
    const watch = await watchEngineMoves(page);
    const { back, library } = readerLocators(page);
    await back.focus();

    await press(page, watch, 'ArrowRight');

    await expect(back, '頁をめくっても、フォーカスは、ボタンに残る').toBeFocused();
    await page.keyboard.press('Space');

    await expect(library, 'Space で、ボタンが押され、蔵書の画面になる').toBeVisible();
    expect(await watch.started(), 'Space では、頁をめくらない').toStrictEqual(['next']);
  });

  test('蔵書の画面（本を閉じたあと）では、キーに反応しない：エンジンを呼ばず、ブラウザの既定の動作を止めない @AC-04', async ({
    page,
  }, testInfo) => {
    await openReader(page, testInfo, 'F-03');
    const watch = await watchEngineMoves(page);
    const { back, library } = readerLocators(page);
    await back.click();
    await expect(library).toBeVisible();
    const keydowns = await watchKeydowns(page);

    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Space');
    await page.keyboard.press('Meta+]');

    expect(await watch.started(), '蔵書の画面では、エンジンを呼ばない').toStrictEqual([]);
    expect(
      (await keydowns()).filter((record) => record.defaultPrevented),
      'どのキーも、止めない',
    ).toStrictEqual([]);
  });

  test('Cmd・Alt・Ctrl を押した矢印と、変換の途中のキーは、本文を動かさず、ブラウザに残す @AC-04', async ({
    page,
  }, testInfo) => {
    const { order } = await openReader(page, testInfo, 'F-03');
    const watch = await watchEngineMoves(page);
    const keydowns = await watchKeydowns(page);
    const first = await firstVisibleParagraph(page, order);

    for (const key of ['Meta+ArrowRight', 'Alt+ArrowRight', 'Control+ArrowRight']) {
      await page.keyboard.press(key);
    }
    // ブラウザの自動操作では、変換の状態を持つキーを作れない。そのキーのイベントを、本の画面の外側へ送る
    await page.evaluate(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'ArrowRight',
          isComposing: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    expect(await watch.started(), 'エンジンを呼ばない').toStrictEqual([]);
    expect(
      (await keydowns()).filter((record) => record.key === 'ArrowRight' && record.defaultPrevented),
      '止めない',
    ).toStrictEqual([]);
    expect((await firstVisibleParagraph(page, order)).id, '本文は、動かない').toBe(first.id);
  });
});

test.describe('S-02 読書のキー操作：横書き・スクロール表示（F-03）', () => {
  registerPageErrorGuard();

  test('設定がスクロール表示のとき：Space・PageDown・→ で、本文が上へ動いて進み、Shift＋Space・PageUp・← で戻る @AC-04', async ({
    page,
  }, testInfo) => {
    const { order } = await openReader(page, testInfo, 'F-03', { horizontalFlow: 'scrolled' });
    const watch = await watchEngineMoves(page);
    const pairs: readonly (readonly [string, string])[] = [
      ['Space', 'Shift+Space'],
      ['PageDown', 'PageUp'],
      ['ArrowRight', 'ArrowLeft'],
    ];

    for (const [forward, backward] of pairs) {
      const step = await pressStep(page, watch, forward, order);

      expectMovedUp(step, `スクロール表示の ${forward}`);
      expect(
        step.after.index,
        `${forward}：画面内の先頭の段落が、後ろの段落に変わる`,
      ).toBeGreaterThan(step.before.index);

      await press(page, watch, backward);

      expect((await firstVisibleParagraph(page, order)).id, `${backward} で、元の位置に戻る`).toBe(
        step.before.id,
      );
    }
  });
});

test.describe('S-02 読書のキー操作：縦書き（F-04）', () => {
  registerPageErrorGuard();

  test('← で進み（本文が右へ動く）、→ で戻る。Space・PageDown でも進み、Shift＋Space・PageUp で戻る @AC-10', async ({
    page,
  }, testInfo) => {
    const { order } = await openReader(page, testInfo, 'F-04');
    const watch = await watchEngineMoves(page);

    expect(await readerSection(page), '縦書きの本は、ページ進行方向が rtl').toMatchObject({
      axis: 'vertical',
      pageProgression: 'rtl',
    });
    const pairs: readonly (readonly [string, string])[] = [
      ['ArrowLeft', 'ArrowRight'],
      ['Space', 'Shift+Space'],
      ['PageDown', 'PageUp'],
    ];

    for (const [forward, backward] of pairs) {
      const step = await pressStep(page, watch, forward, order);

      expectMovedRight(step, `縦書きの ${forward}`);
      expect(
        step.after.index,
        `${forward}：画面内の先頭の段落が、後ろの段落に変わる`,
      ).toBeGreaterThan(step.before.index);

      await press(page, watch, backward);

      expect((await firstVisibleParagraph(page, order)).id, `${backward} で、元の位置に戻る`).toBe(
        step.before.id,
      );
    }
    expect(await watch.started()).toStrictEqual(['next', 'prev', 'next', 'prev', 'next', 'prev']);
  });
});

test.describe('S-02 読書のキー操作：右開きの横書き（F-06）', () => {
  registerPageErrorGuard();

  test('← で進み、→ で戻る（画面内の先頭の段落が、論理順に変わる） @AC-28', async ({
    page,
  }, testInfo) => {
    const { order } = await openReader(page, testInfo, 'F-06');
    const watch = await watchEngineMoves(page);

    expect(await readerSection(page)).toMatchObject({ axis: 'horizontal', pageProgression: 'rtl' });
    const step = await pressStep(page, watch, 'ArrowLeft', order);

    expectMovedAcross(step, '右開きの ←');
    expect(step.after.index, '← で、画面内の先頭の段落が、後ろの段落に変わる').toBeGreaterThan(
      step.before.index,
    );

    await press(page, watch, 'ArrowRight');

    expect((await firstVisibleParagraph(page, order)).id, '→ で、元の頁に戻る').toBe(
      step.before.id,
    );
    expect(await watch.started()).toStrictEqual(['next', 'prev']);
  });
});

test.describe('S-02 読書のキー操作：本の中（iframe）にフォーカスがあるとき（M3-10e）', () => {
  registerPageErrorGuard();

  test('本の文字をクリックしたあとも、→・Space で頁がめくれ、←・Shift＋Space で戻り、Cmd＋] で次の章へ移る。キーは1回ずつ届き、ブラウザの既定の動作を止める @AC-04', async ({
    page,
  }, testInfo) => {
    const { order } = await openReader(page, testInfo, 'F-03');
    const watch = await watchEngineMoves(page);
    const keydowns = await watchKeydowns(page);
    await focusBookText(page);

    const step = await pressStep(page, watch, 'ArrowRight', order);

    expect(step.before.id, 'ArrowRight の前は、最初の頁').toBe(order[0]);
    expectMovedLeft(step, 'ArrowRight');
    expect(
      step.after.index,
      'ArrowRight：画面内の先頭の段落が、後ろの段落に変わる',
    ).toBeGreaterThan(step.before.index);
    await press(page, watch, 'ArrowLeft');
    expect((await firstVisibleParagraph(page, order)).id, 'ArrowLeft で、元の頁に戻る').toBe(
      step.before.id,
    );
    await press(page, watch, 'Space');
    await press(page, watch, 'Shift+Space');
    expect((await firstVisibleParagraph(page, order)).id, 'Shift＋Space で、元の頁に戻る').toBe(
      step.before.id,
    );
    await press(page, watch, 'Meta+]');

    expect((await readerSection(page))?.sectionIndex, 'Cmd＋] で、次の章').toBe(1);
    expect(await watch.started()).toStrictEqual(['next', 'prev', 'next', 'prev', 'nextSection']);
    expect(
      (await keydowns()).filter((record) => record.key !== 'Shift' && record.key !== 'Meta'),
      'ホストの window に、キーが1回ずつ届き、受けたキーは止められている',
    ).toStrictEqual([
      { key: 'ArrowRight', defaultPrevented: true },
      { key: 'ArrowLeft', defaultPrevented: true },
      { key: ' ', defaultPrevented: true },
      { key: ' ', defaultPrevented: true },
      { key: ']', defaultPrevented: true },
    ]);
  });

  test('縦書きの本でも、本の文字をクリックしたあと、← で進み（本文が右へ動く）、→ で戻る @AC-10', async ({
    page,
  }, testInfo) => {
    const { order } = await openReader(page, testInfo, 'F-04');
    const watch = await watchEngineMoves(page);
    await focusBookText(page);

    const step = await pressStep(page, watch, 'ArrowLeft', order);

    expectMovedRight(step, '縦書きの ArrowLeft');
    expect(step.after.index, 'ArrowLeft：画面内の先頭の段落が、後ろの段落に変わる').toBeGreaterThan(
      step.before.index,
    );
    await press(page, watch, 'ArrowRight');
    expect((await firstVisibleParagraph(page, order)).id, 'ArrowRight で、元の位置に戻る').toBe(
      step.before.id,
    );
    expect(await watch.started()).toStrictEqual(['next', 'prev']);
  });
});
