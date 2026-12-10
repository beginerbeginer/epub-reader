// foliate-js（型を持たない JavaScript）のうち、確認用のページ（e2e-host.ts）が import する部品の、型だけの宣言。
// import の指定は、相対のパスなので、パターン（`*/…`）で当てる。ここに書くのは、確認用のページが使う分だけ。
//
// あえてやらなかったこと：
// - foliate-js の全体の型を書くこと。アダプタ（M3-06）が、必要な分を、自分の責任で持つ。ここに足すと、
//   確認用のページを消すときに、消し残しが出る。
// - `// @ts-expect-error` で import の型の検査を黙らせること。`any` が、呼び出しの先まで広がる。
// - `Overlayer` を、`class` として宣言すること。実物は、インスタンスも持つ class だが、ここで使うのは、描画の関数（静的な部分）
//   だけ。静的な部分だけの class は、lint が断るので、その部分の形を、値の型として書く。

declare module '*/vendor/foliate-js/overlayer.js' {
  /** 注釈の層。`highlight` と `outline` は、本文の四角の並びから、SVG の図形を作る描画の関数（`draw-annotation` で使う）。 */
  export const Overlayer: {
    highlight(rects: ArrayLike<DOMRect>, options?: { readonly color?: string }): SVGElement;
    outline(
      rects: ArrayLike<DOMRect>,
      options?: { readonly color?: string; readonly width?: number; readonly radius?: number },
    ): SVGElement;
  };
}
