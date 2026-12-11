// 蔵書のカードの並びでの、矢印キーによる選択の移動（詳細設計§11.8。UI設計書§3.1「選択」、§6.2）。純粋な規則。
//
// あえてやらなかったこと：
// - 端で、反対側へ回り込むこと。最後のカードで右、先頭のカードで左を押しても、動かない。回り込むと、端に着いたことが、
//   キーを押した人に伝わらない。（行の終わりで右を押すと、次の行の先頭へ進むのは、回り込みではなく、番号が 1 つ進むだけ。）
// - 最後の行が短いとき、下で、同じ列に最も近いカードを探すこと。同じ列にカードがなければ、最後のカードで止める。
//   最後の行は、いつも 1 枚以上あるので、「下を押しても、最後の行へは行ける」ことが、保てる。
// - 1 行のカードの数（列の数）を、ここで決めること。列の数は、画面の幅と CSS が決めるので、呼ぶ側が、計算済みの
//   スタイルから数えて渡す。ここで幅から計算すると、CSS の設定と、2 か所で食い違う。
// - 画面の外のカードを、スクロールで探すこと。選択が動けば、フォーカスが移り、ブラウザが、見える位置まで
//   スクロールする。ここは、番号を返すだけ。

export type ArrowKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

const ARROW_KEYS: ReadonlySet<string> = new Set<ArrowKey>([
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
]);

/** `KeyboardEvent.key` が、4 つの矢印キーのどれかか。大文字・小文字も、そのまま比べる。 */
export function isArrowKey(key: string): key is ArrowKey {
  return ARROW_KEYS.has(key);
}

/**
 * 選択を、矢印キーで動かした先の番号（0 始まり）。
 * `count`：カードの数。`columns`：1 行のカードの数。結果は、いつも 0〜`count - 1`（カードがなければ 0）。
 */
export function moveSelection(
  index: number,
  key: ArrowKey,
  columns: number,
  count: number,
): number {
  if (count <= 0) {
    return 0;
  }
  const last = count - 1;
  // 選んでいた本が消えたあとの古い番号や、見つからなかった番号（-1）は、範囲に収めてから動く
  const here = Math.min(Math.max(index, 0), last);
  // 計算済みのスタイルの読み違いで、0 や NaN が来ても、動きが壊れないように、1 以上の整数に直す
  const width = Number.isFinite(columns) && columns >= 1 ? Math.floor(columns) : 1;

  switch (key) {
    case 'ArrowRight':
      return Math.min(here + 1, last);
    case 'ArrowLeft':
      return Math.max(here - 1, 0);
    case 'ArrowUp':
      return here - width >= 0 ? here - width : here;
    case 'ArrowDown': {
      if (here + width <= last) {
        return here + width;
      }
      // 同じ列の下にカードがない。最後の行より上にいるなら、最後のカードへ。すでに最後の行なら、動かない
      return Math.floor(here / width) === Math.floor(last / width) ? here : last;
    }
  }
}
