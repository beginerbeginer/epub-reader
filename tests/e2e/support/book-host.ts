import { expect, type Frame, type Page } from '@playwright/test';
import { placeBook, placeBookBytes, type PlacedBook } from './book-store.ts';
import type { ReaderApp } from './reader-app.ts';

// 実Electronの試験が、確認用のページ（詳細設計§7.1。src/renderer/adapters/foliate/e2e-host.*）で本を開く補助。
// ページは、試験用ビルドだけに入る。本は、データフォルダに置いてから（book-store.ts）、`app://book/<bookId>` で取る。
//
// あえてやらなかったこと：
// - ページの中の、foliate-js の操作（移動など）の補助。試験が、`globalThis.e2eHost.view` を直接呼ぶ。
//   アダプタ（M3-06）ができたら、実際の画面を使う試験に置き換わるので、ここに補助を足さない。

/** 確認用のページのURL（本の指定なし）。 */
export const BOOK_HOST_URL = 'app://ui/adapters/foliate/e2e-host.html';

/**
 * 本文のフレームが出るのを待つ最長の時間（ミリ秒）。章の切り替えで、本文の文書が作り直されるまでの時間。
 * 既定（Playwright の `toPass` は、時間の上限なし）にすると、フレームが出ないとき、試験全体の時間切れまで、理由が見えない。
 */
const FRAME_WAIT_MS = 10_000;

/** 確認用のページの、状態の表示（`data-testid`）。`data-state` が、`loading`・`ready`・`error` のどれか。 */
const STATUS_SELECTOR = '[data-testid="host-status"]';

/** 確認用のページを開くときの指定。 */
export interface BookHostOptions {
  /**
   * 確認用のページが、製品の CSP に重ねて足す、さらに厳しい方針（例：`style-src 'self'`）。ページは、これを、
   * `<meta http-equiv="Content-Security-Policy">` として、本を開く前に足す。方針は、重ねるほど狭まるので、
   * 製品の CSP を、ゆるめることはできない（詳細設計§7.1）。
   */
  readonly csp?: string;
}

/** 本の ID を指定する、確認用のページのURL。 */
export function bookHostUrl(bookId: string, options: BookHostOptions = {}): string {
  const csp = options.csp === undefined ? '' : `&csp=${encodeURIComponent(options.csp)}`;
  return `${BOOK_HOST_URL}?book=${bookId}${csp}`;
}

/**
 * ウインドウが、確認用のページの読み込みを終えるまで待つ。`ready` で戻る。`error` のときは、ページが示した理由を
 * 添えて例外にする（理由が見えないまま、待ち時間切れで落ちるのを避ける）。
 */
export async function waitForBookHost(window: Page): Promise<void> {
  const settled = window.locator(
    `${STATUS_SELECTOR}[data-state="ready"], ${STATUS_SELECTOR}[data-state="error"]`,
  );
  await expect(settled, '確認用のページが、ready か error になる').toHaveCount(1);
  const state = await settled.getAttribute('data-state');
  if (state === 'error') {
    throw new Error(`確認用のページが失敗した：${await settled.innerText()}`);
  }
}

/** 本をデータフォルダに置き、確認用のページで開いて、`ready` まで待つ。 */
export async function openBookInHost(
  reader: ReaderApp,
  epubPath: string,
  options: BookHostOptions = {},
): Promise<PlacedBook> {
  const placed = await placeBook(reader.userDataDir, epubPath);
  await reader.window.goto(bookHostUrl(placed.bookId, options));
  await waitForBookHost(reader.window);
  return placed;
}

/** その場で作った本（バイト列）を、データフォルダに置き、確認用のページで開いて、`ready` まで待つ。 */
export async function openBookBytesInHost(
  reader: ReaderApp,
  bytes: Uint8Array,
  options: BookHostOptions = {},
): Promise<PlacedBook> {
  const placed = await placeBookBytes(reader.userDataDir, bytes);
  await reader.window.goto(bookHostUrl(placed.bookId, options));
  await waitForBookHost(reader.window);
  return placed;
}

/** 確認用のページの中の、foliate-js の view（`globalThis.e2eHost.view`）の、使う部分。 */
interface HostGlobals {
  readonly e2eHost?: { readonly view: { goTo(target: string): Promise<unknown> } };
}

/**
 * 確認用のページの、foliate-js の view で、場所へ移る（`href` は、本の中のパス（zip の根から）と、`#` に続くID）。
 * 見つからない場所へ移ろうとしても、foliate-js は、例外にせず、コンソールにエラーを出して戻る。
 * 移れたことは、移った先の要素が出ることで、呼ぶ側が確かめる。
 */
export async function goToInHost(window: Page, href: string): Promise<void> {
  await window.evaluate(async (target) => {
    const page = globalThis as unknown as HostGlobals;
    if (page.e2eHost === undefined) throw new Error('確認用のページが、開かれていない');
    await page.e2eHost.view.goTo(target);
  }, href);
}

/**
 * 本文（blob: の URL の iframe）のうち、指定した要素（`#<id>`）を持つもの。章が変わると、本文の文書は
 * 作り直されるので、移動のあとは、これで取り直す。見つかるまで待つ。
 */
export async function bookFrameWith(window: Page, id: string): Promise<Frame> {
  let found: Frame | undefined;
  await expect(async () => {
    found = undefined;
    for (const frame of window.frames()) {
      if (!frame.url().startsWith('blob:')) continue;
      // 章の切り替えの途中で、フレームが外れることがある。そのときは、見つかっていないものとして、やり直す
      const count = await frame
        .locator(`#${id}`)
        .count()
        .catch(() => 0);
      if (count > 0) {
        found = frame;
        return;
      }
    }
    throw new Error(`#${id} を持つ本文のフレームが、まだ無い`);
  }, `#${id} を持つ本文のフレームが出る`).toPass({ timeout: FRAME_WAIT_MS });
  if (found === undefined) throw new Error(`#${id} を持つ本文のフレームが無い`);
  return found;
}
