import { SCROLL_END_TOLERANCE_PX } from '../../../shared/constants.ts';
import type { FoliateSection } from './foliate-types.ts';

// スクロール表示で、本の端（最後の章の終わり・最初の章の先頭）の頁めくりを、foliate-js へ渡すと、例外が出て、そのあとの
// 移動がすべて止まる（#107）。渡さない呼び出しを、呼ぶ前に見分ける（詳細設計§5.4「本の端での頁めくり」）。
//
// foliate-js の paginator は、「進む」「戻る」（`next`・`prev`）で、いまの章の中を動けるあいだは、章の中を動く。章の端に着いて
// いたら、隣の章（本の流れに入る章。`linear` が `no` でない最も近い章）へ移る。隣の章がなくても、スクロール表示では、移る
// 呼び出しをしてしまい、章の番号が `undefined` で、例外になる。そのとき、頁めくりの排他を戻す前に抜けるので、以後の頁めくりも、
// 章の移動も、何も起きなくなる。頁をめくる表示は、端で、何もせずに戻るので、起きない。
// 例外になるのは、次の3つが重なったとき。この関数は、同じ式で、重なるかを見る（固定したコミットの `#turnPage`・
// `#scrollNext`・`#scrollPrev`・`#adjacentIndex`）。
// - スクロール表示で、本文が表示されている
// - 進む：章の終わりまでの残りが `SCROLL_END_TOLERANCE_PX` 以下。戻る：表示範囲の始まりが 0
// - その向きに、本の流れに入る章がない
//
// あえてやらなかったこと：
// - 描画部の `atStart`・`atEnd` を使うこと。スクロール表示では、章の端でなくても（最後の1画面の手前で）真になり、最後の1画面を
//   読めなくなる。
// - 例外を捕まえて済ませること。捕まえても、頁めくりの排他は、foliate-js の内側（私的な項目）にあり、戻せない。
// - foliate-js を直すこと。まず、アダプタで防ぐ（#107、CLAUDE.md の決まり）。防げなくなったら、`patches/foliate-js/` に、
//   `#turnPage` が隣の章を確かめる修正を置く。
// - 端に着いたことを、利用者へ知らせること。何も起きないだけでよい（ReaderEngine の約束）。

/** 頁めくりの向き。 */
export type TurnDirection = 'next' | 'prev';

/** 判定が読む、描画部（`view.renderer`）の項目。作り物で、試験できるよう、必要な分だけにする。 */
export interface TurnGuardRenderer {
  readonly scrolled: boolean;
  readonly start: number;
  readonly end: number;
  readonly viewSize: number;
  readonly sections: readonly FoliateSection[];
  getContents(): readonly { readonly index: number }[];
}

/**
 * `index` の章から `step`（1 は後ろ、-1 は手前）の向きに、本の流れに入る章（`linear` が `no` でない章）があるか。
 * foliate-js の `#adjacentIndex` と同じ。
 */
function hasLinearSectionBeyond(
  sections: readonly FoliateSection[],
  index: number,
  step: 1 | -1,
): boolean {
  for (
    let candidate = index + step;
    candidate >= 0 && candidate < sections.length;
    candidate += step
  ) {
    if (sections[candidate]?.linear !== 'no') return true;
  }
  return false;
}

/**
 * いま `direction` の頁めくりを foliate-js へ渡すと、例外になって、そのあとの移動が止まるか。真なら、渡さない。
 * 判定は、頁めくりを呼ぶ直前に、同じ呼び出しの中で行う（表示の位置が、間で変わらない）。
 */
export function turnWouldJam(renderer: TurnGuardRenderer, direction: TurnDirection): boolean {
  if (!renderer.scrolled) return false;
  // 本文がまだ無い（読み込む前・閉じたあと）ときは、長さを読むと例外になる。そのときの扱いは、foliate-js に任せる
  const [current] = renderer.getContents();
  if (current === undefined) return false;
  if (direction === 'next') {
    if (renderer.viewSize - renderer.end > SCROLL_END_TOLERANCE_PX) return false;
    return !hasLinearSectionBeyond(renderer.sections, current.index, 1);
  }
  if (renderer.start > 0) return false;
  return !hasLinearSectionBeyond(renderer.sections, current.index, -1);
}
