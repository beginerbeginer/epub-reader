import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type { Sp02Marker } from './support/sp02-harness.ts';
import { BASE, boot, bookUrl, openBook, registerPageErrorGuard } from './support/sp02-common.ts';

// パッチ 0001（patches/foliate-js/0001-late-callbacks.patch）を守る試験（#119。計画は docs/05 §5.5）。
//
// foliate-js の paginator は、遅れて動く処理（スクロールの間引き 250 ms のあとの `#afterScroll`、
// `setStyles()` が次のフレームに回す背景の更新、`fonts.ready` の続き）が、本を閉じたあと（`#view` が
// `null`）や、本文がまだ無い文書（章の読み込み中）でも、そのまま `#view.document` を読む。macOS の CI で、
// エンジン契約試験が不安定になった原因（#118）で、本を閉じる操作は、利用者の実際の操作でも、スクロールの
// 直後に起こりうる。
//
// あえてやらなかったこと：
// - 競合を、時間で当てない。CI で起きたのは、読み込みの途中で本文が無い瞬間に、次のフレームの処理が
//   重なったことだが、その瞬間を、時間で狙うと、試験も不安定になる。同じ状態（閉じたあと、`body` が
//   `null` を返す）を、先に作って、遅れて動く処理を、そのあとで動かす。
// - この試験が確かめる例外を、`classifyPageError` で許さない。許すと、原因が残り、本番の画面でも出る。
//   ページの例外の見張りは、ほかのエンジン契約試験と同じもの（`registerPageErrorGuard`）で、許すのは、
//   既知の2つだけ（本を開くときの `load-race` と、`resize-notice`）。`load-race` は、この試験の準備
//   （本を開いて、目印へ動かす）でも、起きることがある。別の原因で、直すかどうかは、詳細設計§16 の未決定事項。
// - 待つときは、時間を決め打ちしない。間引きの終わりは、同じ長さのタイマーを、あとから1つ登録して、
//   それが動くのを待つ（`afterDebounce`）。フレームは、道具の `waitFrames` で数える。
// - 背景の色の更新そのものは、確かめない。`#background` は、閉じた shadow root の中にあり、外から
//   読めない。見た目は、画像比較（VRT）で見る。

// ---------------------------------------------------------------------------------------------
// 条件と、試験データ
// ---------------------------------------------------------------------------------------------

/** 動かす位置の目印（F-03 の第3章の段落）。章の途中なので、上へ動かす余地がある。 */
const MARKER: Sp02Marker = { section: 2, id: 'p-3-13' };

/** 上へ動かす量（px）。 */
const SCROLL_PX = 100;

/**
 * foliate-js が、スクロールの通知を、動きが止まってから置く間（ms。`paginator.js` の `debounce(…, 250)`）。
 * 間引きの終わりを待つ、印のタイマーの長さに使う。
 */
const DEBOUNCE_MS = 250;

/**
 * 静かな時間（ms）。移動の直後の最初のスクロールの通知を、foliate-js は捨てる（`#justAnchored`）。その分が
 * 済んでから動かさないと、動かした分が捨てられ、間引きのあとの処理が動かない（試験が、何も確かめなくなる）。
 * 間引きの時間と、移動の通知の間隔を、超える長さ（sp02-restore-notifications.spec.ts の `QUIET_MS` と同じ）。
 */
const QUIET_MS = 700;

/** 次のフレームに回る処理が、動き終わるまで待つフレームの数。最初のフレームで動き、次のフレームで終わりを確かめる。 */
const SETTLE_FRAMES = 2;

/** `setStyles` に渡す CSS。中身は、結果に響かない。 */
const STYLES = 'html { color: rgb(1, 2, 3); }';

// ---------------------------------------------------------------------------------------------
// 試験の補助
// ---------------------------------------------------------------------------------------------

/** スクロール表示で F-03 を開き、目印へ動かして、移動の通知が収まるまで待つ。 */
async function openScrolled(page: Page, testInfo: TestInfo): Promise<void> {
  await boot(page, testInfo);
  await openBook(page, bookUrl(testInfo, 'F-03'), { layout: BASE, flow: 'scrolled', record: true });
  await page.evaluate((marker) => window.sp02.goToMarker(marker), MARKER);
  await page.evaluate((ms) => window.sp02.quiet(ms), QUIET_MS);
}

/**
 * 上へ動かし、`scroll` の通知が届くまで待つ。paginator は、コンテナのスクロールを `scroll` として中継し、
 * 同じイベントの次の聞き手が、間引きのタイマーを置く。通知が届いた時点で、間引きのタイマーは動いている。
 * 横書きは `dx`、縦書きは `dy` が、動く量になる（foliate-js の `scrollBy`。DOM の `Element.scrollBy` と、
 * 同じ形の引数で、型は、そちらで足りる）。どちらの本でも動くよう、両方に入れる。
 */
const scrollUp = (page: Page): Promise<void> =>
  page.evaluate(
    (delta) =>
      new Promise<void>((resolve) => {
        const { renderer } = window.sp02.view;
        renderer.addEventListener(
          'scroll',
          () => {
            resolve();
          },
          { once: true },
        );
        renderer.scrollBy(-delta, -delta);
      }),
    SCROLL_PX,
  );

/**
 * 間引きが動き終わるまで待つ。間引きのタイマーより、あとに、同じ長さのタイマーを1つ置き、それが動くのを
 * 待つ。同じ長さのタイマーは、置いた順に動くので、間引きの処理は、その前に動き終わっている。
 */
const afterDebounce = (page: Page): Promise<void> =>
  page.evaluate(
    (ms) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }),
    DEBOUNCE_MS,
  );

const waitFrames = (page: Page): Promise<void> =>
  page.evaluate((frames) => window.sp02.waitFrames(frames), SETTLE_FRAMES);

/** 本を閉じる。例外が出たら、そのメッセージ。 */
const closeView = (page: Page): Promise<string | null> =>
  page.evaluate(() => window.sp02.closeView());

/**
 * 表示中の文書の `body` が、`null` を返す状態にする（または、戻す）。章の読み込みの途中の、本文がまだ
 * 無い瞬間と、同じ状態。文書そのものは、変えない（監視している要素も、描画も、そのまま）。
 */
const setBodyMissing = (page: Page, missing: boolean): Promise<void> =>
  page.evaluate((hide) => {
    const [content] = window.sp02.view.renderer.getContents();
    if (!content) throw new Error('本文が表示されていない');
    if (hide) Object.defineProperty(content.doc, 'body', { configurable: true, get: () => null });
    else Reflect.deleteProperty(content.doc, 'body');
  }, missing);

// ---------------------------------------------------------------------------------------------

test.describe('パッチ 0001：遅れて動く処理が、閉じたあと・本文が無いときに、例外を出さない（foliate-js の paginator） @env', () => {
  // ページの例外は、各試験のあとに、この見張りが調べる（1件でもあれば、その試験が失敗する）
  registerPageErrorGuard();

  test('スクロールの直後に本を閉じても、間引きのあとの処理（`#afterScroll`）が、例外を出さない', async ({
    page,
  }, testInfo) => {
    await openScrolled(page, testInfo);
    await scrollUp(page);
    expect(await closeView(page), '閉じるときに、例外が出ない').toBeNull();
    await afterDebounce(page);
  });

  test('本文が無い文書でも、間引きのあとの処理（`#afterScroll`）が、例外を出さない', async ({
    page,
  }, testInfo) => {
    await openScrolled(page, testInfo);
    await scrollUp(page);
    await setBodyMissing(page, true);
    await afterDebounce(page);
    await setBodyMissing(page, false);
  });

  test('`setStyles` の直後に本を閉じても、次のフレームの背景の更新と、`fonts.ready` の続きが、例外を出さない', async ({
    page,
  }, testInfo) => {
    await openScrolled(page, testInfo);
    const closeError = await page.evaluate((styles) => {
      window.sp02.view.renderer.setStyles(styles);
      return window.sp02.closeView();
    }, STYLES);
    expect(closeError, '閉じるときに、例外が出ない').toBeNull();
    await waitFrames(page);
  });

  test('本文が無い文書でも、`setStyles` が次のフレームに回す背景の更新が、例外を出さない', async ({
    page,
  }, testInfo) => {
    await openScrolled(page, testInfo);
    await setBodyMissing(page, true);
    await page.evaluate((styles) => {
      window.sp02.view.renderer.setStyles(styles);
    }, STYLES);
    await waitFrames(page);
    await setBodyMissing(page, false);
  });

  test('対照：閉じなければ、間引きのあとに、`reason` が `scroll` の通知が届く（守りが、通常の通知を止めていない）', async ({
    page,
  }, testInfo) => {
    await openScrolled(page, testInfo);
    await page.evaluate(() => {
      window.sp02.mark('before-scroll');
    });
    await scrollUp(page);
    await afterDebounce(page);
    const events = await page.evaluate(() => window.sp02.events());
    const afterMark = events.slice(
      events.findIndex((event) => event.source === 'mark' && event.name === 'before-scroll') + 1,
    );
    expect(
      afterMark.some((event) => event.source === 'relocate' && event.reason === 'scroll'),
      `間引きのあとの通知（reason: scroll）が届いた。届いた通知：${JSON.stringify(afterMark)}`,
    ).toBe(true);
  });
});
