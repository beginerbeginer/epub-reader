import type { Frame, Page } from '@playwright/test';
import { bookFrameWith, goToInHost, openBookInHost } from './support/book-host.ts';
import { generatedBook, readExpected } from './support/book-store.ts';
import { clickAt, dragFromTo } from './support/cdp-mouse.ts';
import { collectConsole } from './support/console-log.ts';
import {
  dropAllowScriptsFromIframes,
  readSandbox,
  SANDBOX_WITH_SCRIPTS,
  SANDBOX_WITHOUT_SCRIPTS,
} from './support/iframe-sandbox.ts';
import { expect, test, type ReaderApp } from './support/reader-app.ts';

// SP-05（M1-05e）⑧：本文の iframe の `sandbox` から `allow-scripts` を外しても、表示・選択・注釈・検索が動くか
// （docs/06 §3 SP-05 の「併せて記録すること」⑧、詳細設計§7.2、基本設計§8.1 層5）。
// 同じ6つの試験を、2つの腕で行う。腕の違いは、本文の iframe の `sandbox` だけ。
//   - 付けたまま：foliate-js が付ける `allow-same-origin allow-scripts`（現状）。
//   - 外した：`allow-same-origin` だけ。foliate-js は、`sandbox` の値を、paginator.js と fixed-layout.js に決め打ちしているので、
//     確認用のページが開く前に、`Element.prototype.setAttribute` を差し替える初期化スクリプト（support/iframe-sandbox.ts）で、
//     iframe の `sandbox` の値から `allow-scripts` を除く。ベンダー（vendor/foliate-js）は、書き換えない（CLAUDE.md 5）。
// 6つは、①`sandbox` の値と、本文に足した <script> が動かないこと、②表示と移動、③選択・CFI・検索、④本物のマウスのドラッグ、
// ⑤注釈の描画と、本物のクリックで出る `show-annotation`、⑥本文の window のタイマー（`setTimeout`・`requestAnimationFrame`）。
// どの腕も、最初に、`sandbox` の値が、腕のとおりであることを確かめる（細工が効いていないまま「外しても動く」と結論しないため）。
//
// ①で見つかったこと：本文に足した <script> は、どちらの腕でも動かない。止める仕組みが違う。付けたままの腕では、アプリの CSP
// （`script-src 'self'`）が止め、外した腕では、`sandbox` が止める。コンソールに出る報告の文面が違うので、その文面で、止めた側を確かめる。
// 外した腕は、`script-src 'self'` が万一ゆるんでも、本文のスクリプトを止める、もう1つの層になる（基本設計§8.1 層5）。
// ⑥で見つかったこと：外すと、本文の window のタイマー（`setTimeout`・`requestAnimationFrame`）の呼び出しが、動かなくなる。
// ホストの世界から、本文の window のタイマーを使っても同じ（タイマーは、本文の文書のものとして扱われ、止まる）。マイクロタスク
// （Promise）は動く。止めたとき、止められたものの数だけ、①と同じ文面の報告が出る。本文の中で、タイマーに頼る処理
// （本文のフレームの中で動かす検査ツールなど）は、外したあと、終わらなくなる。アダプタ（M3-06）は、本文の window のタイマーを使わない。
//
// あえてやらなかったこと：
// - 外した腕の細工を、製品のコード（foliate-js の取り込み側）へ入れること。外す作業は、パッチ（patches/foliate-js/）として、
//   アダプタ（M3-06）の仕事。ここで確かめるのは、外しても、必要な機能が動く、ということだけ。
// - `allow-same-origin` も外すこと。外すと、本文の文書が、親から読めなくなる（opaque origin）。選択・CFI・注釈・検索は、
//   親が本文の DOM を直接読んで動くので、`allow-same-origin` は外せない（基本設計§8.1）。
// - ボタンを押したままのマウスの移動を、Playwright の `page.mouse` で送ること。`allow-scripts` の無い iframe があると、
//   Playwright は、ドラッグを横取りするために、全フレームへスクリプトを入れようとして、いつまでも終わらない。
//   CDP で直接送る補助（support/cdp-mouse.ts）を使う。
// - 見た目の画像比較。確かめるのは、動くかどうかで、描画の見た目は、アダプタ（M3-06）と画面（M3）の仕事。

/** 試験データ F-03 の期待値のうち、この試験が使う部分（テスト計画書§3.4）。 */
interface F03Expected {
  readonly chapters: readonly {
    readonly href: string;
    readonly paragraphs: readonly { readonly id: string; readonly text: string }[];
  }[];
  readonly figure: {
    readonly id: string;
    readonly width: number;
    readonly height: number;
    readonly afterParagraphId: string;
  };
  readonly repeatedWord: { readonly word: string; readonly occurrences: readonly unknown[] };
}

/** 本文の文書（foliate-js が返す）のうち、使う部分。このフォルダの型検査は DOM を持たないので、型だけを宣言する。 */
interface RangeLike {
  setStart(node: object, offset: number): void;
  setEnd(node: object, offset: number): void;
  toString(): string;
}
interface SelectionLike {
  removeAllRanges(): void;
  addRange(range: RangeLike): void;
  toString(): string;
}
interface ContentDoc {
  getElementById(id: string): { readonly firstChild: object | null } | null;
  createRange(): RangeLike;
  readonly defaultView: { getSelection(): SelectionLike | null } | null;
}
interface Content {
  readonly index: number;
  readonly doc: ContentDoc;
  readonly overlayer?: {
    readonly element: { querySelectorAll(selector: string): ArrayLike<unknown> };
  };
}
interface AnnotationDetail {
  readonly draw?: (func: unknown, options: object) => void;
  readonly value?: string;
}
interface HostView {
  goTo(target: string): Promise<unknown>;
  next(): Promise<void>;
  getCFI(index: number, range: RangeLike): string;
  resolveCFI(cfi: string): { readonly index: number; anchor(doc: ContentDoc): RangeLike };
  search(options: { readonly query: string }): AsyncIterable<unknown>;
  addAnnotation(annotation: { readonly value: string }): Promise<unknown>;
  addEventListener(
    type: string,
    listener: (event: { readonly detail: AnnotationDetail }) => void,
  ): void;
  readonly renderer: { readonly page: number; getContents(): readonly Content[] };
}
/** 確認用のページの `globalThis`（`e2eHost` は、`Overlayer` も出す。詳細設計§7.1）。 */
interface HostGlobals {
  readonly e2eHost?: {
    readonly view: HostView;
    readonly Overlayer?: { readonly highlight: unknown };
  };
  sp05Shown?: string[];
}

/** 本文のフレームの中の `globalThis`。 */
interface FrameImage {
  readonly complete: boolean;
  readonly naturalWidth: number;
  readonly naturalHeight: number;
}
interface TimerFlags {
  timeout: boolean;
  animationFrame: boolean;
}
interface FrameGlobals {
  getSelection(): { toString(): string } | null;
  setTimeout(callback: () => void, delay: number): unknown;
  requestAnimationFrame(callback: () => void): unknown;
  sp05ScriptRan?: boolean;
  sp05Timers?: TimerFlags;
  readonly document: {
    createElement(tag: string): { textContent: string };
    readonly head: { append(element: object): void };
    querySelector(selector: string): FrameImage | null;
  };
}

/** 試験が使う段落（F-03 の第1章）。①②は第1段落、③⑤は第2段落（動かない文字が、段落の先頭から続く）。 */
const FIRST_PARAGRAPH_ID = 'p-1-1';
const SECOND_PARAGRAPH_ID = 'p-1-2';
/** プログラムで選ぶ、段落の先頭からの文字数。1行（約19文字）に収まるので、注釈の描画が、四角1つになる。 */
const SELECTION_LENGTH = 12;
/** ドラッグ：段落の左上から、右へ、この距離だけ動かす。最初の行の、10文字あまりが選ばれる。 */
const DRAG_DISTANCE_PX = 160;
const DRAG_MIN_CHARS = 4;
/** 段落の左上から、押す点までの、ずれ（最初の行の中。文字の上）。 */
const GRAB_OFFSET_X_PX = 2;
const GRAB_OFFSET_Y_PX = 8;
/** クリックで、注釈の上を押す点（段落の左上から）。 */
const CLICK_OFFSET_X_PX = 20;
const CLICK_OFFSET_Y_PX = 8;
/** 本文に足した <script> が動いたかを、フレームの中に残す目印の名前。 */
const SCRIPT_RAN_FLAG = 'sp05ScriptRan';
/** 本文の window に頼むタイマーの待ち時間（ミリ秒）。動くなら、すぐに動く長さ。 */
const TIMER_DELAY_MS = 50;

interface Arm {
  readonly name: string;
  /** 本文の iframe の `sandbox` の、期待する値。 */
  readonly sandbox: string;
  /** 確認用のページが開く前に、`allow-scripts` を除く細工を入れるか。 */
  readonly dropAllowScripts: boolean;
  /** 本文の window のタイマーが、動くか（`allow-scripts` が無いと、動かない）。 */
  readonly timersRun: boolean;
  /** 本文に足した <script> が止められたとき、止めた側が、コンソールに出す報告。 */
  readonly blockedReport: RegExp;
  /** もう一方の仕組みの報告。この腕では、出ない。 */
  readonly otherMechanismReport: RegExp;
}

const CSP_INLINE_SCRIPT_REPORT = /Executing inline script violates.*script-src 'self'/;
const SANDBOX_BLOCKED_REPORT =
  /Blocked script execution .* sandboxed and the 'allow-scripts' permission is not set/;

/** 付けたまま：foliate-js の既定（現状）。 */
const WITH_SCRIPTS: Arm = {
  name: 'allow-scripts を付けたまま（現状）',
  sandbox: SANDBOX_WITH_SCRIPTS,
  dropAllowScripts: false,
  timersRun: true,
  blockedReport: CSP_INLINE_SCRIPT_REPORT,
  otherMechanismReport: SANDBOX_BLOCKED_REPORT,
};
/** 外した：試験の初期化スクリプトで、`allow-scripts` を除く。 */
const WITHOUT_SCRIPTS: Arm = {
  name: 'allow-scripts を外した',
  sandbox: SANDBOX_WITHOUT_SCRIPTS,
  dropAllowScripts: true,
  timersRun: false,
  blockedReport: SANDBOX_BLOCKED_REPORT,
  otherMechanismReport: CSP_INLINE_SCRIPT_REPORT,
};

/** 本文のフレームで、いま選ばれている文字列。 */
async function readSelection(frame: Frame): Promise<string> {
  return frame.evaluate(
    () => (globalThis as unknown as FrameGlobals).getSelection()?.toString() ?? '',
  );
}

/** F-03 を、腕の指定で開き、第1章の本文のフレームを返す。最初に、`sandbox` の値が、腕のとおりかを確かめる。 */
async function openArm(reader: ReaderApp, arm: Arm): Promise<Frame> {
  if (arm.dropAllowScripts) {
    await reader.window.addInitScript(dropAllowScriptsFromIframes);
  }
  await openBookInHost(reader, generatedBook('F-03'));
  const frame = await bookFrameWith(reader.window, FIRST_PARAGRAPH_ID);
  expect(await readSandbox(frame), `${arm.name}：本文の iframe の sandbox`).toBe(arm.sandbox);
  return frame;
}

/** 本文のフレームへ、<script> を足す。動けば、フレームの中に目印（`sp05ScriptRan`）が付く。 */
async function addInlineScript(frame: Frame): Promise<void> {
  await frame.evaluate((flag) => {
    const page = globalThis as unknown as FrameGlobals;
    const script = page.document.createElement('script');
    script.textContent = `globalThis.${flag} = true;`;
    page.document.head.append(script);
  }, SCRIPT_RAN_FLAG);
}

/** 本文のフレームに、<script> が動いた目印があるか。 */
function readScriptRan(frame: Frame): Promise<boolean> {
  return frame.evaluate(
    (flag) => (globalThis as unknown as Record<string, unknown>)[flag] === true,
    SCRIPT_RAN_FLAG,
  );
}

/** 本文のフレームの、画像（`selector`）の、読み込みの終わりと、実際の大きさ。 */
function readImageSize(
  frame: Frame,
  selector: string,
): Promise<{ complete: boolean; naturalWidth: number; naturalHeight: number } | null> {
  return frame.evaluate((target) => {
    const image = (globalThis as unknown as FrameGlobals).document.querySelector(target);
    if (image === null) return null;
    return {
      complete: image.complete,
      naturalWidth: image.naturalWidth,
      naturalHeight: image.naturalHeight,
    };
  }, selector);
}

/** 本文のフレームの中で、タイマーと、アニメーションフレームの呼び出しを頼む。動けば、目印（`sp05Timers`）が真になる。 */
function scheduleTimers(frame: Frame): Promise<void> {
  return frame.evaluate((delay) => {
    const page = globalThis as unknown as FrameGlobals;
    const flags: TimerFlags = { timeout: false, animationFrame: false };
    page.sp05Timers = flags;
    page.setTimeout(() => {
      flags.timeout = true;
    }, delay);
    page.requestAnimationFrame(() => {
      flags.animationFrame = true;
    });
  }, TIMER_DELAY_MS);
}

/** 頼んだタイマーが、動いたかどうかの目印。 */
function readTimerFlags(frame: Frame): Promise<TimerFlags | null> {
  return frame.evaluate(() => {
    const flags = (globalThis as unknown as FrameGlobals).sp05Timers;
    return flags === undefined ? null : { ...flags };
  });
}

/** foliate-js の、いまのページの番号（`renderer.page`）。 */
function readPage(window: Page): Promise<number> {
  return window.evaluate(() => {
    const host = (globalThis as unknown as HostGlobals).e2eHost;
    if (host === undefined) throw new Error('確認用のページが、開かれていない');
    return host.view.renderer.page;
  });
}

/** 段落（`id`）の先頭の `length` 文字を、プログラムで選び、そのCFIと、CFIから戻した範囲の文字列を返す。 */
function selectInParagraph(
  window: Page,
  id: string,
  length: number,
): Promise<{ selected: string; cfi: string; resolved: string }> {
  return window.evaluate(
    (target) => {
      const host = (globalThis as unknown as HostGlobals).e2eHost;
      if (host === undefined) throw new Error('確認用のページが、開かれていない');
      const content = host.view.renderer.getContents()[0];
      if (content === undefined) throw new Error('本文が、まだ無い');
      const text = content.doc.getElementById(target.id)?.firstChild;
      if (text === null || text === undefined) throw new Error(`#${target.id} の文字が、無い`);
      const range = content.doc.createRange();
      range.setStart(text, 0);
      range.setEnd(text, target.length);
      const selection = content.doc.defaultView?.getSelection();
      if (selection === null || selection === undefined) throw new Error('選択を、取れない');
      selection.removeAllRanges();
      selection.addRange(range);
      const cfi = host.view.getCFI(content.index, range);
      const resolved = host.view.resolveCFI(cfi).anchor(content.doc);
      return { selected: selection.toString(), cfi, resolved: resolved.toString() };
    },
    { id, length },
  );
}

/** 検索で見つかった数（章ごとの結果の `subitems` の合計）。 */
function searchCount(window: Page, query: string): Promise<number> {
  return window.evaluate(async (word) => {
    const host = (globalThis as unknown as HostGlobals).e2eHost;
    if (host === undefined) throw new Error('確認用のページが、開かれていない');
    let count = 0;
    for await (const result of host.view.search({ query: word })) {
      // 終わりの印は、文字列の 'done'。途中の結果は、進み具合（progress）か、見つかった章の結果（subitems）
      if (typeof result === 'string') break;
      const { subitems } = result as { readonly subitems?: readonly unknown[] };
      if (subitems !== undefined) count += subitems.length;
    }
    return count;
  }, query);
}

/** 注釈の描画（`draw-annotation`）と、注釈のクリック（`show-annotation`）の、受け手を足す。 */
function listenToAnnotations(window: Page): Promise<void> {
  return window.evaluate(() => {
    const page = globalThis as unknown as HostGlobals;
    const host = page.e2eHost;
    if (host === undefined) throw new Error('確認用のページが、開かれていない');
    const { Overlayer } = host;
    if (Overlayer === undefined) {
      throw new Error('確認用のページが、Overlayer を出していない（詳細設計§7.1）');
    }
    const shown: string[] = [];
    page.sp05Shown = shown;
    host.view.addEventListener('draw-annotation', (event) => {
      // 色は、ページの中で決め打ち（この関数は、そのままの形でページへ送られ、外の名前は見えない）
      event.detail.draw?.(Overlayer.highlight, { color: 'yellow' });
    });
    host.view.addEventListener('show-annotation', (event) => {
      if (event.detail.value !== undefined) shown.push(event.detail.value);
    });
  });
}

/** 注釈を足す。 */
function addAnnotation(window: Page, cfi: string): Promise<unknown> {
  return window.evaluate((value) => {
    const host = (globalThis as unknown as HostGlobals).e2eHost;
    if (host === undefined) throw new Error('確認用のページが、開かれていない');
    return host.view.addAnnotation({ value });
  }, cfi);
}

/** 本文の注釈の、描画の四角（`<rect>`）の数。注釈の層は、親の側（foliate-js の閉じた Shadow DOM）にある。 */
function countHighlightRects(window: Page): Promise<number> {
  return window.evaluate(() => {
    const host = (globalThis as unknown as HostGlobals).e2eHost;
    if (host === undefined) throw new Error('確認用のページが、開かれていない');
    const content = host.view.renderer.getContents()[0];
    return content?.overlayer?.element.querySelectorAll('rect').length ?? 0;
  });
}

/** 注釈のクリックで、`show-annotation` が運んだ値（古い順）。 */
function readShownAnnotations(window: Page): Promise<string[]> {
  return window.evaluate(() => [...((globalThis as unknown as HostGlobals).sp05Shown ?? [])]);
}

/** 要素の、ウインドウの表示領域での位置と大きさ。見えていなければ、例外。 */
async function boxOf(frame: Frame, id: string): Promise<{ x: number; y: number }> {
  const box = await frame.locator(`#${id}`).boundingBox();
  if (box === null) throw new Error(`#${id} が、画面に見えていない`);
  return { x: box.x, y: box.y };
}

async function readF03(): Promise<F03Expected> {
  return readExpected<F03Expected>('F-03');
}

function paragraphText(expected: F03Expected, id: string): string {
  const paragraph = expected.chapters
    .flatMap((chapter) => chapter.paragraphs)
    .find((candidate) => candidate.id === id);
  if (paragraph === undefined) throw new Error(`F-03 の期待値に、#${id} が無い`);
  return paragraph.text;
}

test.describe('SP-05 本文の sandbox（allow-scripts を外せるか） @spike', () => {
  /**
   * 腕ごとの試験を登録する。同じ操作を、2つの腕で行い、結果を比べる。
   * 腕ごとのグループ（describe）は、呼ぶ側が、文字列の定数のタイトルで作る（`pnpm check:trace` が、タイトルのタグを読むため。
   * ループで、変数のタイトルを組み立てると、読めない）。この関数は、タグ（@spike）の付いた describe の中に置く
   * （外に置くと、中の試験が、タグの付いたグループの中に見えず、検査が通らない）。
   */
  function defineArmTests(arm: Arm): void {
    test('sandbox の値が腕のとおりで、本文に足した <script> は動かない（止める側の報告が、腕で違う）', async ({
      launchReaderApp,
    }) => {
      const reader = await launchReaderApp();
      const consoleLog = collectConsole(reader.window);
      const frame = await openArm(reader, arm);

      await addInlineScript(frame);

      // 止めた側は、コンソールに理由を出す。出るまで待ち、出てから、動いていないこと・もう一方の仕組みの報告が出ていないことを見る
      await expect
        .poll(() => consoleLog.count(arm.blockedReport), {
          message: `${arm.name}：止めた側の報告が出る`,
        })
        .toBeGreaterThan(0);
      expect(await readScriptRan(frame), '足した <script> が、動いていない').toBe(false);
      expect(consoleLog.count(arm.otherMechanismReport), 'もう一方の仕組みの報告').toBe(0);
    });

    test('表示と移動：第1章が画面内に出て、次のページへ進め、図の章へ移れる', async ({
      launchReaderApp,
    }) => {
      const expected = await readF03();
      const { figure } = expected;
      const chapter = expected.chapters.find((candidate) =>
        candidate.paragraphs.some((paragraph) => paragraph.id === figure.afterParagraphId),
      );
      if (chapter === undefined) throw new Error('F-03 の期待値に、図を含む章がない');
      const reader = await launchReaderApp();
      const frame = await openArm(reader, arm);

      await expect(frame.locator(`#${FIRST_PARAGRAPH_ID}`)).toBeInViewport();
      await expect(frame.locator(`#${FIRST_PARAGRAPH_ID}`)).toHaveText(
        paragraphText(expected, FIRST_PARAGRAPH_ID),
      );

      const before = await readPage(reader.window);
      await reader.window.evaluate(async () => {
        const host = (globalThis as unknown as HostGlobals).e2eHost;
        if (host === undefined) throw new Error('確認用のページが、開かれていない');
        await host.view.next();
      });
      await expect
        .poll(() => readPage(reader.window), {
          message: '次のページへ進んで、ページの番号が増える',
        })
        .toBeGreaterThan(before);

      // goTo に渡す href は、本の中のパス（zip の根から）。期待値の href は、OPF のある EPUB/ からの相対
      await goToInHost(reader.window, `EPUB/${chapter.href}#${figure.id}`);
      const figureFrame = await bookFrameWith(reader.window, figure.id);
      const selector = `#${figure.id} img`;
      await expect(figureFrame.locator(selector)).toBeInViewport();
      await expect
        .poll(() => readImageSize(figureFrame, selector), {
          message: '図が、読み込まれて、期待する大きさになる',
        })
        .toEqual({ complete: true, naturalWidth: figure.width, naturalHeight: figure.height });
    });

    test('プログラムで選べて、CFI に直して、戻せて、検索の数が、期待値と同じ', async ({
      launchReaderApp,
    }) => {
      const expected = await readF03();
      const reader = await launchReaderApp();
      const frame = await openArm(reader, arm);
      await bookFrameWith(reader.window, SECOND_PARAGRAPH_ID);
      const wanted = paragraphText(expected, SECOND_PARAGRAPH_ID).slice(0, SELECTION_LENGTH);

      const result = await selectInParagraph(reader.window, SECOND_PARAGRAPH_ID, SELECTION_LENGTH);

      // 親が選んだ範囲が、本文のフレームの選択として見える。CFI は、その範囲の位置で、戻すと、同じ文字になる
      expect(result.selected).toBe(wanted);
      expect(await readSelection(frame)).toBe(wanted);
      expect(result.cfi).toMatch(
        new RegExp(`\\[${SECOND_PARAGRAPH_ID}\\],/1:0,/1:${String(SELECTION_LENGTH)}\\)$`),
      );
      expect(result.resolved).toBe(wanted);
      // 検索は、本全体（3章）を引く。見つかった数が、期待値の出現数（5）と同じ
      expect(await searchCount(reader.window, expected.repeatedWord.word)).toBe(
        expected.repeatedWord.occurrences.length,
      );
    });

    test('本物のマウスのドラッグで、段落の先頭の文字が選べる', async ({ launchReaderApp }) => {
      const expected = await readF03();
      const reader = await launchReaderApp();
      const frame = await openArm(reader, arm);
      const origin = await boxOf(frame, FIRST_PARAGRAPH_ID);
      const from = { x: origin.x + GRAB_OFFSET_X_PX, y: origin.y + GRAB_OFFSET_Y_PX };
      const to = { x: from.x + DRAG_DISTANCE_PX, y: from.y };

      await dragFromTo(reader.window, from, to);

      // 選択は、ドラッグの終わりのあと、本文の側で決まる。決まるまで待ち、段落の先頭から続く文字であることを見る
      await expect
        .poll(async () => (await readSelection(frame)).length, {
          message: 'ドラッグで、文字が選ばれる',
        })
        .toBeGreaterThanOrEqual(DRAG_MIN_CHARS);
      expect(
        paragraphText(expected, FIRST_PARAGRAPH_ID).startsWith(await readSelection(frame)),
      ).toBe(true);
    });

    test('注釈：描画され、本物のクリックで、show-annotation が、注釈の値を運ぶ', async ({
      launchReaderApp,
    }) => {
      const reader = await launchReaderApp();
      const frame = await openArm(reader, arm);
      await listenToAnnotations(reader.window);
      const { cfi } = await selectInParagraph(reader.window, SECOND_PARAGRAPH_ID, SELECTION_LENGTH);

      await addAnnotation(reader.window, cfi);

      // 描画：1行に収まる範囲なので、四角は、ちょうど1つ
      await expect
        .poll(() => countHighlightRects(reader.window), { message: '注釈が描かれる' })
        .toBe(1);
      // クリック：注釈の上を、本物のマウスで押すと、show-annotation が、注釈の値（CFI）を運んでくる
      const origin = await boxOf(frame, SECOND_PARAGRAPH_ID);
      await clickAt(reader.window, {
        x: origin.x + CLICK_OFFSET_X_PX,
        y: origin.y + CLICK_OFFSET_Y_PX,
      });
      await expect
        .poll(() => readShownAnnotations(reader.window), {
          message: 'show-annotation が、注釈の値を運ぶ',
        })
        .toEqual([cfi]);
    });

    test('本文の window のタイマー：付けたままは動き、外すと動かず、止めた報告が出る', async ({
      launchReaderApp,
    }) => {
      const reader = await launchReaderApp();
      const consoleLog = collectConsole(reader.window);
      const frame = await openArm(reader, arm);

      await scheduleTimers(frame);

      if (arm.timersRun) {
        await expect
          .poll(() => readTimerFlags(frame), {
            message: 'タイマーとアニメーションフレームが、動く',
          })
          .toEqual({ timeout: true, animationFrame: true });
        expect(consoleLog.count(SANDBOX_BLOCKED_REPORT), '止めた報告').toBe(0);
      } else {
        // 止められたものの数だけ、報告が出る（タイマーと、アニメーションフレームで、2つ）。出てから、動いていないことを見る
        await expect
          .poll(() => consoleLog.count(SANDBOX_BLOCKED_REPORT), {
            message: '止めた報告が、2つ出る',
          })
          .toBeGreaterThanOrEqual(2);
        expect(await readTimerFlags(frame), '動いていない').toEqual({
          timeout: false,
          animationFrame: false,
        });
      }
    });
  }

  test.describe('allow-scripts を付けたまま（現状）', () => {
    defineArmTests(WITH_SCRIPTS);
  });

  test.describe('allow-scripts を外した', () => {
    defineArmTests(WITHOUT_SCRIPTS);
  });
});
