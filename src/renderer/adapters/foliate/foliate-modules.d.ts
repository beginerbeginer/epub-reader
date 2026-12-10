// foliate-js（型を持たない JavaScript）のうち、アダプタ（foliate-engine.ts）が import する部品の、型だけの宣言。
// import の指定は、相対のパスなので、パターン（`*/…`）で当てる。ここに書くのは、アダプタが使う分だけ。
//
// あえてやらなかったこと：
// - foliate-js.d.ts（確認用のページ〔e2e-host.ts〕の分）と、1つにまとめること。あちらは、確認用のページを取り除く
//   とき（M3-06e）に、消す。アダプタの分が混ざっていると、消し残しや、消しすぎが出る。
// - foliate-js の全体の型を書くこと。使うものだけを、ここに足す。
// - `view.js` の全体の宣言。使うのは、本を開くときの失敗の種類（例外のクラス）だけ。<foliate-view> の型は、
//   foliate-types.ts の `FoliateViewElement`。
// - `HTMLElementTagNameMap` に `foliate-view` を足して、`createElement('foliate-view')` に型を付けること。全体に効くので、
//   確認用のページ（e2e-host.ts）が、自分で決めている要素の型と、ぶつかる。アダプタの側で、型を付ける。

declare module '*/vendor/foliate-js/epubcfi.js' {
  /** 範囲CFIを、始点（`toEnd` が真なら終点）の位置CFIに折りたたむ。 */
  export function collapse(cfi: string, toEnd?: boolean): string;
  /** 範囲CFIの並び順（文書順）。負・0・正を返す。 */
  export function compare(a: string, b: string): number;
}

declare module '*/vendor/foliate-js/view.js' {
  /** 本の取得に失敗した（404 など）。 */
  export class ResponseError extends Error {}
  /** 本が空（0バイト）だった。 */
  export class NotFoundError extends Error {}
  /** EPUB など、対応する形式ではなかった。 */
  export class UnsupportedTypeError extends Error {}
}
