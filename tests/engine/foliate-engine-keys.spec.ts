import {
  expect,
  test,
  type Frame,
  type JSHandle,
  type Page,
  type TestInfo,
} from '@playwright/test';
import {
  bodyFrame,
  bootEngine,
  closeBook,
  engineBookUrl,
  openBook,
  quiet,
  turn,
  type EngineBookId,
  type SyntheticView,
} from './support/engine-harness.ts';
import { registerPageErrorGuard } from './support/sp02-common.ts';

// アダプタ（FoliateEngine）の、本の中（iframe）で押されたキーの転送（M3-10e。詳細設計§5.4「本の中で押されたキー」）。
// 実物の foliate-js を、Chromium で、アダプタを通して動かす。
//
// 見ること：本の文書にフォーカスがあるとき（本文をクリックしたあと）に押したキーが、入れ物（`engine.element()`）から、
// ホストの文書の `keydown` として届く（`key`・`code`・修飾キー・繰り返し・変換中の印が、元のまま。1回の押下に1回）。
// ホストがそのキーを止めたとき（`preventDefault`）は、元のキーも止まる。本の文書の中の入力欄で押したキーは、届かない。
// 章を移して文書が作り直されても、本を閉じて開き直しても、同じ。
//
// フォーカスは、本文の段落を、実際にクリックして移す。そして、本の文書がフォーカスを持つことを、先に確かめる。フォーカスが
// ホストにあると、転送がなくても、キーがホストへ届き、試験が、何も確かめないまま通ってしまう。
//
// あえてやらなかったこと：
// - キーの意味を確かめること（頁がめくれるか）。意味は、規則（M3-10a）と、読書の画面の配線（M3-10b）の仕事で、そちらの試験が
//   確かめる。ここで見るのは、ホストの文書へ、同じキーが届くことだけ（読書の画面を通した確かめは、UI 試験）。
// - 実際の変換（IME）で、変換中のキーを作ること。ブラウザの自動操作では、変換の状態（`isComposing`）を持つキーを作れないので、
//   本の文書の中で、そのキーのイベントを送る。
// - `keyup`・`keypress` の転送を確かめること。転送しない（受け側は `keydown` だけを使う）。
// - 時間（ms）で待つこと。キーの処理は、押した呼び出しが戻る前に終わる（イベントの中で、同期に転送する）ので、待たずに読む。
//   待つのは、本を開いたあと・章を移したあとの、通知が静かになるまで。
// - 試験の題名を、ループで作ること。題名が文字列の定数でないと、タグ（@AC-xx）を読めない（pnpm check:trace）。

/** ホストの文書で受けた `keydown` の記録。 */
interface HostKey {
  key: string;
  code: string;
  location: number;
  repeat: boolean;
  isComposing: boolean;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  /** 入れ物（`engine.element()`）から届いたか。 */
  fromEngineElement: boolean;
}

/** ページの中の、記録の入れ物。`prevent` が真のあいだ、受けたキーに `preventDefault()` を呼ぶ。 */
interface HostListener {
  keys: HostKey[];
  prevent: boolean;
}

interface HostWatch {
  read: () => Promise<HostKey[]>;
  clear: () => Promise<void>;
  setPrevent: (prevent: boolean) => Promise<void>;
}

interface ContentView extends HTMLElement {
  renderer: HTMLElement & { getContents(): readonly { doc: Document; index: number }[] };
}

/** 修飾キーそのものの `keydown`（`Shift`・`Meta` を押したとき）。キーの本体と分けて数えるために除く。 */
const MODIFIER_KEYS: ReadonlySet<string> = new Set(['Shift', 'Meta', 'Control', 'Alt']);

/** `KeyboardEvent.location` の値：右側の修飾キー、テンキー（DOM の決まり）。 */
const LOCATION_RIGHT = 2;
const LOCATION_NUMPAD = 3;

/** 試験が足す、本の文書の中の入力欄の見本の、種類と `id`。 */
const DECOY_IDS = ['decoy-input', 'decoy-textarea', 'decoy-editable', 'decoy-select'] as const;

function hostKey(overrides: Partial<HostKey>): HostKey {
  return {
    key: '',
    code: '',
    location: 0,
    repeat: false,
    isComposing: false,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    fromEngineElement: true,
    ...overrides,
  };
}

/** 記録から、修飾キーそのものを除く（`Shift＋Space` を押すと、`Shift` の `keydown` も届く）。 */
function typed(keys: readonly HostKey[]): HostKey[] {
  return keys.filter((entry) => !MODIFIER_KEYS.has(entry.key));
}

/** ホストの文書（`document`）で受けた `keydown` を、記録し始める。 */
async function watchHostKeys(page: Page): Promise<HostWatch> {
  const listener: JSHandle<HostListener> = await page.evaluateHandle(() => {
    const state: HostListener = { keys: [], prevent: false };
    document.addEventListener('keydown', (event) => {
      state.keys.push({
        key: event.key,
        code: event.code,
        location: event.location,
        repeat: event.repeat,
        isComposing: event.isComposing,
        shiftKey: event.shiftKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        metaKey: event.metaKey,
        fromEngineElement: event.target === window.engineHarness.engine.element(),
      });
      if (state.prevent) event.preventDefault();
    });
    return state;
  });
  return {
    read: () => listener.evaluate((state) => [...state.keys]),
    clear: () =>
      listener.evaluate((state) => {
        state.keys.length = 0;
      }),
    setPrevent: (prevent) =>
      listener.evaluate((state, value) => {
        state.prevent = value;
      }, prevent),
  };
}

/**
 * 本の文書の `window`（キーの処理の、いちばん最後）で、`keydown` の `defaultPrevented` を、記録し始める。アダプタの
 * 聞き手は、文書（`document`）に付くので、これより先に動く。
 */
async function watchBookPrevented(frame: Frame): Promise<() => Promise<boolean[]>> {
  const seen: JSHandle<boolean[]> = await frame.evaluateHandle(() => {
    const prevented: boolean[] = [];
    window.addEventListener('keydown', (event) => {
      prevented.push(event.defaultPrevented);
    });
    return prevented;
  });
  return () => seen.evaluate((prevented) => [...prevented]);
}

/** 本を開き、通知が静かになるまで待つ。開けなかったら、試験を失敗にする。 */
async function openAndSettle(page: Page, testInfo: TestInfo, id: EngineBookId): Promise<void> {
  const result = await openBook(page, engineBookUrl(testInfo, id));
  if (!result.ok) throw new Error(`開けなかった：${JSON.stringify(result.error)}`);
  await quiet(page);
}

/**
 * 本の文書へ、フォーカスを移す。本文の最初の段落を、実際にクリックする（利用者が、本文を押したのと同じ）。
 * 本の文書がフォーカスを持つことを、先に確かめる。
 */
async function focusBook(page: Page): Promise<Frame> {
  const frame = await bodyFrame(page);
  await frame.locator('p').first().click();
  expect(await frame.evaluate(() => document.hasFocus()), '本の文書が、フォーカスを持つ').toBe(
    true,
  );
  return frame;
}

// どの試験も、画面（ページ）を作り直してから始める（`bootEngine`。本物の再読み込み）。「本を閉じて開き直す」試験は、
// このあと、同じ画面で、閉じて開く。
test.beforeEach(async ({ page }) => {
  await bootEngine(page);
});

test.describe('FoliateEngine：本の中で押されたキーの転送（横書き・頁をめくる表示。F-03）', () => {
  registerPageErrorGuard();

  test('本の中にフォーカスがあるとき、押したキーが、入れ物から、ホストの文書へ、1回だけ届く（key・code・修飾キーは元のまま） @AC-04', async ({
    page,
  }, testInfo) => {
    await openAndSettle(page, testInfo, 'F-03');
    const host = await watchHostKeys(page);
    await focusBook(page);

    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Shift+Space');
    await page.keyboard.press('Meta+]');
    await page.keyboard.press('Control+ArrowRight');
    await page.keyboard.press('Alt+ArrowRight');

    expect(typed(await host.read())).toStrictEqual([
      hostKey({ key: 'ArrowRight', code: 'ArrowRight' }),
      hostKey({ key: ' ', code: 'Space', shiftKey: true }),
      hostKey({ key: ']', code: 'BracketRight', metaKey: true }),
      hostKey({ key: 'ArrowRight', code: 'ArrowRight', ctrlKey: true }),
      hostKey({ key: 'ArrowRight', code: 'ArrowRight', altKey: true }),
    ]);
  });

  test('押しっぱなしの繰り返し（repeat）も、そのまま届く @AC-04', async ({ page }, testInfo) => {
    await openAndSettle(page, testInfo, 'F-03');
    const host = await watchHostKeys(page);
    await focusBook(page);

    await page.keyboard.down('ArrowRight');
    await page.keyboard.down('ArrowRight');
    await page.keyboard.up('ArrowRight');

    expect(await host.read()).toStrictEqual([
      hostKey({ key: 'ArrowRight', code: 'ArrowRight', repeat: false }),
      hostKey({ key: 'ArrowRight', code: 'ArrowRight', repeat: true }),
    ]);
  });

  test('左右の修飾キー・テンキーの区別（location）も、そのまま届く @AC-04', async ({
    page,
  }, testInfo) => {
    await openAndSettle(page, testInfo, 'F-03');
    const host = await watchHostKeys(page);
    await focusBook(page);

    await page.keyboard.press('ShiftRight');
    await page.keyboard.press('Numpad1');

    expect(await host.read()).toStrictEqual([
      hostKey({ key: 'Shift', code: 'ShiftRight', location: LOCATION_RIGHT, shiftKey: true }),
      hostKey({ key: 'End', code: 'Numpad1', location: LOCATION_NUMPAD }),
    ]);
  });

  test('ホストが止めたキーは、元のキーも止まる（本の文書が、自分でスクロールしない）。止めなかったキーは、止まらない @AC-04', async ({
    page,
  }, testInfo) => {
    await openAndSettle(page, testInfo, 'F-03');
    const host = await watchHostKeys(page);
    const frame = await focusBook(page);
    const prevented = await watchBookPrevented(frame);

    await host.setPrevent(true);
    await page.keyboard.press('Space');
    expect(await prevented(), 'ホストが止めたキーは、元のキーも止まる').toStrictEqual([true]);

    await host.setPrevent(false);
    await page.keyboard.press('Space');
    expect(await prevented(), 'ホストが止めなかったキーは、止まらない').toStrictEqual([
      true,
      false,
    ]);
  });

  test('変換の途中（isComposing）のキーも、そのまま届く（捨てるかは、受ける側が決める） @AC-04', async ({
    page,
  }, testInfo) => {
    await openAndSettle(page, testInfo, 'F-03');
    const host = await watchHostKeys(page);
    const frame = await focusBook(page);

    await frame.evaluate(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Process',
          code: 'KeyA',
          isComposing: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    expect(await host.read()).toStrictEqual([
      hostKey({ key: 'Process', code: 'KeyA', isComposing: true }),
    ]);
  });

  test('章を移して、文書が作り直されても、1回の押下に1回だけ届く @AC-05', async ({
    page,
  }, testInfo) => {
    await openAndSettle(page, testInfo, 'F-03');
    const host = await watchHostKeys(page);

    for (const move of ['nextSection', 'prevSection'] as const) {
      await turn(page, move);
      await quiet(page);
      await focusBook(page);
      await host.clear();

      await page.keyboard.press('ArrowRight');

      expect(typed(await host.read()), `${move} のあとの、1回の押下`).toStrictEqual([
        hostKey({ key: 'ArrowRight', code: 'ArrowRight' }),
      ]);
    }
  });

  test('同じ文書の load が重ねて届いても、転送は1回だけ（キーが二重に届かない） @AC-04', async ({
    page,
  }, testInfo) => {
    await openAndSettle(page, testInfo, 'F-03');
    const host = await watchHostKeys(page);
    await page.evaluate(() => {
      const view = window.engineHarness.engine.element().querySelector<ContentView>('foliate-view');
      const content = view?.renderer.getContents()[0];
      if (view === null || content === undefined) throw new Error('本の文書が、表示されていない');
      view.dispatchEvent(
        new CustomEvent('load', { detail: { doc: content.doc, index: content.index } }),
      );
    });
    await quiet(page);
    await focusBook(page);

    await page.keyboard.press('ArrowRight');

    expect(typed(await host.read())).toStrictEqual([
      hostKey({ key: 'ArrowRight', code: 'ArrowRight' }),
    ]);
  });

  test('本を閉じて開き直しても、キーは1回だけ届く @AC-04', async ({ page }, testInfo) => {
    await openAndSettle(page, testInfo, 'F-03');
    await closeBook(page);
    await openAndSettle(page, testInfo, 'F-03');
    const host = await watchHostKeys(page);
    await focusBook(page);

    await page.keyboard.press('ArrowRight');

    expect(typed(await host.read())).toStrictEqual([
      hostKey({ key: 'ArrowRight', code: 'ArrowRight' }),
    ]);
  });

  test('本の文書の中の入力欄（input・textarea・select・contenteditable）で押したキーは、届かない。本文へ戻して押したキーは、届く @AC-04', async ({
    page,
  }, testInfo) => {
    await openAndSettle(page, testInfo, 'F-03');
    const host = await watchHostKeys(page);
    const frame = await focusBook(page);
    await frame.evaluate((ids) => {
      const input = document.createElement('input');
      input.type = 'text';
      const textarea = document.createElement('textarea');
      const editable = document.createElement('div');
      editable.contentEditable = 'true';
      editable.textContent = 'x';
      const select = document.createElement('select');
      select.append(new Option('a'), new Option('b'));
      const decoys = [input, textarea, editable, select];
      decoys.forEach((decoy, index) => {
        decoy.id = ids[index] ?? '';
      });
      document.body.prepend(...decoys);
    }, DECOY_IDS);

    for (const id of DECOY_IDS) {
      await frame.evaluate((target) => {
        document.getElementById(target)?.focus({ preventScroll: true });
      }, id);
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Space');
    }

    expect(await host.read(), '入力欄で押したキーは、届かない').toStrictEqual([]);

    await focusBook(page);
    await page.keyboard.press('ArrowRight');

    expect(typed(await host.read()), '本文へ戻して押したキーは、届く').toStrictEqual([
      hostKey({ key: 'ArrowRight', code: 'ArrowRight' }),
    ]);
  });

  test('閉じた本（いまの本でない view）の load には、転送を付けない @AC-04', async ({
    page,
  }, testInfo) => {
    await openAndSettle(page, testInfo, 'F-03');
    const host = await watchHostKeys(page);
    const closedView = await page.evaluateHandle(() => {
      const view = window.engineHarness.engine.element().querySelector('foliate-view');
      if (view === null) throw new Error('foliate-view がない');
      return view;
    });
    await closeBook(page);

    await closedView.evaluate((view) => {
      const doc = document.implementation.createHTMLDocument('closed');
      view.dispatchEvent(new CustomEvent('load', { detail: { doc, index: 0 } }));
      doc.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', bubbles: true, cancelable: true }),
      );
    });

    expect(await host.read(), '閉じた本の文書のキーは、転送しない').toStrictEqual([]);
  });

  test('ホストの文書そのものを渡す作り物の load のあとでも、ホストで押したキーは1回だけ届く（転送が、止まらなくならない） @AC-04', async ({
    page,
  }, testInfo) => {
    await openAndSettle(page, testInfo, 'F-03');
    await page.evaluate(() => {
      const view = window.engineHarness.engine
        .element()
        .querySelector<SyntheticView>('foliate-view');
      if (view === null) throw new Error('foliate-view がない');
      window.engineHarness.synthetic.loadOn(view);
    });
    const host = await watchHostKeys(page);

    await page.evaluate(() => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', bubbles: true, cancelable: true }),
      );
    });

    expect(await host.read()).toStrictEqual([
      hostKey({ key: 'a', code: 'KeyA', fromEngineElement: false }),
    ]);
  });
});

test.describe('FoliateEngine：本の中で押されたキーの転送（縦書き。F-04）', () => {
  registerPageErrorGuard();

  test('縦書きの本でも、本の中で押したキーが届く @AC-10', async ({ page }, testInfo) => {
    await openAndSettle(page, testInfo, 'F-04');
    const host = await watchHostKeys(page);
    await focusBook(page);

    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Space');

    expect(typed(await host.read())).toStrictEqual([
      hostKey({ key: 'ArrowLeft', code: 'ArrowLeft' }),
      hostKey({ key: ' ', code: 'Space' }),
    ]);
  });
});
