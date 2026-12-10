import type { Page } from '@playwright/test';

// 本物のマウスの操作（クリックとドラッグ）を、CDP の `Input.dispatchMouseEvent` で、ウインドウへ送る補助。
// 本文の iframe の `sandbox` から `allow-scripts` を外すと（SP-05 ⑧。詳細設計§7.2）、Playwright の、ボタンを押したままの
// `page.mouse.move()`（ドラッグ）が、いつまでも終わらない。Playwright は、ドラッグを横取りするために、全フレームへ
// スクリプトを入れて評価しようとし、`allow-scripts` の無いフレームでは「Blocked script execution … sandboxed」になって、
// 完了しないため。CDP で、押す・動かす・放すを直接送れば、ブラウザの入力の経路は同じまま、Playwright の仕掛けを通らない。
// 座標は、ウインドウの表示領域（メインフレーム）の左上を原点にした CSS ピクセル。`locator.boundingBox()` が返す値と同じで、
// 本文の iframe の中の要素の位置も、そのまま使える。
//
// あえてやらなかったこと：
// - 普通の `page.mouse` を使うこと（上のとおり、ボタンを押したままの移動が終わらない）。`down`・`up`・`dblclick` は動くが、
//   ドラッグと、クリックを、同じ道具で送るほうが、試験の読みやすさが保たれる。
// - CDP のセッションを開いたままにすること。操作のたびに作り、終わったら必ず外す。開いたままだと、アプリを閉じるときに、
//   セッションが残る。
// - 修飾キー、ダブルクリック、ホイール。いまの試験は使わない。必要になったら足す。

/** ウインドウの表示領域の中の点（CSS ピクセル）。 */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** ドラッグで、押してから放すまでに、何回に分けて動かすか。1回で飛ばすと、選択の範囲が、端のずれだけで決まってしまう。 */
const DRAG_STEPS = 8;

type MouseEventType = 'mouseMoved' | 'mousePressed' | 'mouseReleased';

/** マウスの1つの出来事を送る関数。`pressed` は、そのあいだ、左のボタンが押されているか。 */
type SendMouse = (type: MouseEventType, point: Point, pressed: boolean) => Promise<void>;

async function withMouse(window: Page, body: (send: SendMouse) => Promise<void>): Promise<void> {
  const session = await window.context().newCDPSession(window);
  try {
    await body(async (type, point, pressed) => {
      await session.send('Input.dispatchMouseEvent', {
        type,
        x: point.x,
        y: point.y,
        // 放すときは、ボタンの名前だけ left のまま、押している状態（buttons）は 0 になる
        button: pressed || type === 'mouseReleased' ? 'left' : 'none',
        buttons: pressed ? 1 : 0,
        clickCount: type === 'mouseMoved' ? 0 : 1,
      });
    });
  } finally {
    await session.detach();
  }
}

/** `point` に、左のボタンで、1回クリックする。 */
export async function clickAt(window: Page, point: Point): Promise<void> {
  await withMouse(window, async (send) => {
    await send('mouseMoved', point, false);
    await send('mousePressed', point, true);
    await send('mouseReleased', point, false);
  });
}

/** `from` で左のボタンを押し、押したまま `to` まで動かして、放す（ドラッグ）。文字の上なら、`from` から `to` までが選択される。 */
export async function dragFromTo(window: Page, from: Point, to: Point): Promise<void> {
  await withMouse(window, async (send) => {
    await send('mouseMoved', from, false);
    await send('mousePressed', from, true);
    for (let step = 1; step <= DRAG_STEPS; step += 1) {
      const ratio = step / DRAG_STEPS;
      await send(
        'mouseMoved',
        { x: from.x + (to.x - from.x) * ratio, y: from.y + (to.y - from.y) * ratio },
        true,
      );
    }
    await send('mouseReleased', to, false);
  });
}
