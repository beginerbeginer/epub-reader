import { expect, type Page } from '@playwright/test';
import { bodyFrame } from '../../engine/support/engine-harness.ts';
import type { ExpectedBook } from './reader-app.ts';

// 読書の画面の本文で、どの段落がどこにあるかを調べる足場（UI 試験。テスト計画書§5.9）。
//
// あえてやらなかったこと：
// - 段落IDの文字列を比べて、「後ろ」を決めること。IDは `p-<章>-<段落>` で、文字列として比べると、`p-10-1` が
//   `p-2-1` より前になる。期待値のJSONの、章と段落の並び（本全体の通し順）で比べる。
// - foliate-js の内側（描画部の属性、閉じた shadow root の中のスクロール量）を読むこと。それらが正しくても、段落が
//   期待どおりに見えて、動かなければ、読む人には意味がない。見るのは、段落が見えているかと、どちらへ動いたか。
// - 段落ごとに Playwright の `toBeInViewport` を呼ぶこと。見えている段落を全部、一度に知りたいので、本文の中で、
//   `IntersectionObserver` にまとめて聞く（`toBeInViewport` が使うのと同じ仕組み。祖先の切り取りも含めて判定する）。

/** 動かないはずの向きの、ずれの許容（px）。 */
const STILL_TOLERANCE_PX = 2;
/** 「動いた」と見なす距離の下限（px）。画面（1280×732）に比べて小さな値にして、組みの細かな違いに依らないようにする。 */
const MIN_MOVE_PX = 100;

/** 本全体の段落IDを、読む順に並べたもの（期待値のJSONの、章と段落の並び）。 */
export function paragraphOrder(expected: ExpectedBook): string[] {
  return expected.chapters.flatMap((chapter) =>
    chapter.paragraphs.map((paragraph) => paragraph.id),
  );
}

/**
 * いま表示している本文の文書の中で、画面に見えている段落のID（文書の中の並び順）。端で一部だけ見えている段落も、
 * 見えているに数える。
 */
export async function visibleParagraphIds(page: Page): Promise<string[]> {
  const frame = await bodyFrame(page);
  return frame.evaluate(
    () =>
      new Promise<string[]>((resolve) => {
        const elements = Array.from(document.querySelectorAll<HTMLElement>('p[id^="p-"]'));
        if (elements.length === 0) {
          resolve([]);
          return;
        }
        const visible = new Set<string>();
        let reported = 0;
        const observer = new IntersectionObserver((entries) => {
          for (const entry of entries) {
            reported += 1;
            if (entry.isIntersecting) visible.add(entry.target.id);
          }
          // 最初の通知は、観察を始めた要素のすべてについて、まとめて届く。全部そろってから答える
          if (reported < elements.length) return;
          observer.disconnect();
          resolve(elements.map((element) => element.id).filter((id) => visible.has(id)));
        });
        for (const element of elements) observer.observe(element);
      }),
  );
}

/** 画面内の先頭の段落。`index` は、本全体の通し順での位置（0から）。 */
export interface VisibleParagraph {
  id: string;
  index: number;
}

/** 画面内の先頭の段落。何も見えていない、または、期待値の並びに無い段落なら、失敗にする。 */
export async function firstVisibleParagraph(
  page: Page,
  order: readonly string[],
): Promise<VisibleParagraph> {
  const [id] = await visibleParagraphIds(page);
  if (id === undefined) throw new Error('画面に見えている段落が、1つも無い');
  const index = order.indexOf(id);
  if (index < 0) throw new Error(`段落 ${id} が、期待値の並びに無い`);
  return { id, index };
}

/** 段落の最初の1行が、動いた距離。右・下へ動くと正。 */
export interface Moved {
  dx: number;
  dy: number;
}

/** 左へ動いた（頁をめくる表示の横書き）：左へ十分に動き、縦には動かない。 */
export function expectMovedLeft(moved: Moved, message: string): void {
  expect(moved.dx, `${message}：左へ動く`).toBeLessThan(-MIN_MOVE_PX);
  expect(Math.abs(moved.dy), `${message}：縦には動かない`).toBeLessThanOrEqual(STILL_TOLERANCE_PX);
}

/** 上へ動いた（スクロール表示の横書き）：上へ十分に動き、横には動かない。 */
export function expectMovedUp(moved: Moved, message: string): void {
  expect(moved.dy, `${message}：上へ動く`).toBeLessThan(-MIN_MOVE_PX);
  expect(Math.abs(moved.dx), `${message}：横には動かない`).toBeLessThanOrEqual(STILL_TOLERANCE_PX);
}

/** 右へ動いた（縦書き。最初の段落が右へ出て、後の段落が左から入る）：右へ十分に動き、縦には動かない。 */
export function expectMovedRight(moved: Moved, message: string): void {
  expect(moved.dx, `${message}：右へ動く`).toBeGreaterThan(MIN_MOVE_PX);
  expect(Math.abs(moved.dy), `${message}：縦には動かない`).toBeLessThanOrEqual(STILL_TOLERANCE_PX);
}

/** 横へ動いた（向きは問わない）：横へ十分に動き、縦には動かない。 */
export function expectMovedAcross(moved: Moved, message: string): void {
  expect(Math.abs(moved.dx), `${message}：横へ動く`).toBeGreaterThan(MIN_MOVE_PX);
  expect(Math.abs(moved.dy), `${message}：縦には動かない`).toBeLessThanOrEqual(STILL_TOLERANCE_PX);
}
