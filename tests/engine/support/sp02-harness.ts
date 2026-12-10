import type { CfiModule, FoliateView, Paginator, Resolved } from './foliate-types.ts';

// SP-02（tests/engine/sp02-position-restore.spec.ts）が、ブラウザの中で使う道具と、その型。
//
// 道具の中には、アダプタ（M3-06）が、あとで本番のコードとして書くことの下書きが入っている：
// 目印への移動、保存する位置の決め方（移動先の始点／見えている範囲の始点）、条件（画面の大きさ・
// 文字の大きさ）の当て方、位置を渡した復元。SP-02 の目的は、これらが動くかを確かめて、動かし方を
// 記録すること。
//
// あえてやらなかったこと：
// - SP-01 の道具（sp01-harness.ts）と共有しない。あちらの冒頭に「3つ目のスパイクのときに、共通の部分を
//   取り出す」と書いたが、取り出さなかった。道具の関数は、`page.evaluate` が、ソースごとブラウザへ
//   送るので、別のファイルの関数を呼べない。共有するには、Vite 開発サーバーが変換するモジュールを、
//   ブラウザが読み込む形にするしかなく、道具の読み込みが、開発サーバーに頼ることになる。重なるのは、
//   矩形の変換と、画面の矩形を取る数十行だけで、判定も違う（SP-01 は、段落の矩形が画面と重なるか。
//   SP-02 は、最初の行が画面の中にあるか）。SP-03・SP-04 が、同じ判定を要するときに、決める。
// - `foliate-view` を、1つ作って使い回さない。復元ごとに、新しいものを作る（再起動のつもり）。使い回すと、
//   前の本の位置の記憶（foliate-js の `#anchor` など）が残り、復元の試験にならない。画面ごと作り直す
//   確認は、別に、いくつかの組み合わせで行う（試験の「本物の再読み込み」）。
// - 組みが落ち着くのを、時間（`setTimeout`）で待たない。続くフレームの前後で、位置・大きさ・読み込みが
//   変わらなくなるまで待つ。上限のフレーム数を超えたら、例外にする（待ち続けて、試験が止まらないように）。
// - 画面の大きさ・頁数・座標の値を、定数として断定しない。測るのは、目印の最初の行が、画面の中に
//   あるかどうかだけ。ピクセルの値は、フォントで変わる（macOS と Linux で違う）。
// - 文字の大きさを、本の CSS に頼らずに当てる。草枕の CSS は、`html` に `font-size: 14pt` を指定して
//   いる。`html` の `font-size` を、`!important` で、既定（16px）に対する割合として指定すると、本が
//   何を指定していても、同じ倍率で変わる。アプリが、設定の倍率をどう当てるかは、M3-06 が決める。

/** 表示方式（詳細設計§5.4 の `EngineFlow`）。 */
export type Flow = 'paginated' | 'scrolled';

/** 試験が当てる条件。画面（`foliate-view`）の大きさと、文字の大きさ（既定の16pxに対する％）。 */
export interface Sp02Layout {
  width: number;
  height: number;
  fontPercent: number;
}

/**
 * 目印の段落。F-03・F-04 は、段落のID。草枕（F-01）は、段落にIDが無いので、章の中の `p` の順番（0始まり）。
 * `section` は、spine の番号（0始まり）。
 */
export type Sp02Marker = { section: number; id: string } | { section: number; ordinal: number };

export interface Sp02OpenOptions {
  layout: Sp02Layout;
  flow: Flow;
  /** 復元する位置（CFI）。無ければ、本文の開始位置から表示する。 */
  lastLocation?: string;
}

/** 実際に当たった条件。条件が当たっていない試験は、何も確かめないので、試験が先に確かめる。 */
export interface AppliedLayout {
  viewWidth: number;
  viewHeight: number;
  /** 表示中の文書の本文ルート（`body`）の計算済み `font-size`（px）。 */
  bodyFontPx: number;
  flow: Flow;
}

/** 保存する位置の2つの候補（詳細設計§5.4「保存する位置」）。どちらも、折りたたんだ位置のCFI。 */
export interface SavedPositions {
  /** 移動先の始点：目印の段落の始まり。アダプタの規則。 */
  target: string;
  /** 見えている範囲の始点：移動後の `relocate` の CFI（見えている範囲）の始まり。 */
  visibleStart: string;
}

export interface MarkerState {
  /** 目印の章が、表示されている。 */
  displayed: boolean;
  /** 目印の段落の最初の行（最初の文字の矩形の中心）が、画面の中にある。強い判定。 */
  startOnScreen: boolean;
  /** 目印の段落の、どこかの行の矩形が、画面と重なる。弱い判定。強い判定と比べるためだけに持つ。 */
  overlapsScreen: boolean;
}

export interface ParagraphState extends MarkerState {
  /** 章の中の `p` の順番（0始まり）。 */
  ordinal: number;
  /** 段落のID。無ければ空の文字列。 */
  id: string;
}

/** foliate-js の paginator の、この試験が呼ぶ移動。 */
export interface Sp02Renderer extends Paginator {
  goTo(target: Resolved): Promise<void>;
}

export interface Sp02View extends FoliateView {
  renderer: Sp02Renderer;
}

export interface Sp02Harness {
  readonly CFI: CfiModule;
  /** いま表示している `foliate-view`。`open` のたびに、新しいものに替わる。 */
  readonly view: Sp02View;
  /**
   * 新しい `foliate-view` を作って、本を開く（再起動のつもり）。前のものは、閉じて外す。条件を当て、
   * `lastLocation` があれば、そこへ復元し、組みが落ち着くまで待つ。
   */
  open(url: string, options: Sp02OpenOptions): Promise<void>;
  /** 組みが落ち着くまで待つ（位置・大きさ・読み込みが、続くフレームで変わらない）。 */
  settle(): Promise<void>;
  /** 開いたあとで、条件を変える（画面の幅・高さ、文字の大きさ）。変えたあと、組みが落ち着くまで待つ。 */
  applyLayout(layout: Sp02Layout): Promise<void>;
  appliedLayout(): AppliedLayout;
  /** 目印の段落へ移動し、組みが落ち着くまで待つ。 */
  goToMarker(marker: Sp02Marker): Promise<void>;
  /** 目印へ移動した直後の、保存する位置の2つの候補。表示している文書から作る。 */
  savedPositions(marker: Sp02Marker): SavedPositions;
  markerState(marker: Sp02Marker): MarkerState;
  /** 表示している文書の、すべての `p` の判定（文書の順）。 */
  paragraphStates(): ParagraphState[];
  /** 頁をめくる（`view.next()`）。めくったあと、組みが落ち着くまで待つ。 */
  next(): Promise<void>;
}

declare global {
  interface Window {
    sp02: Sp02Harness;
  }
}

/**
 * foliate-js の ES モジュールを読み込み、道具（window.sp02）を置く。
 * page.evaluate に渡して、ブラウザの中で動かすので、外側の変数は使えない（引数の root だけ）。
 */
export async function installSp02Harness(root: string): Promise<void> {
  await import(`${root}/view.js`);
  const CFI = (await import(`${root}/epubcfi.js`)) as CfiModule;

  const notImplemented = (name: string): Error => new Error(`未実装：${name}（M1-02a）`);
  const harness: Sp02Harness = {
    CFI,
    get view(): Sp02View {
      throw notImplemented('view');
    },
    open: () => Promise.reject(notImplemented('open')),
    settle: () => Promise.reject(notImplemented('settle')),
    applyLayout: () => Promise.reject(notImplemented('applyLayout')),
    appliedLayout() {
      throw notImplemented('appliedLayout');
    },
    goToMarker: () => Promise.reject(notImplemented('goToMarker')),
    savedPositions() {
      throw notImplemented('savedPositions');
    },
    markerState() {
      throw notImplemented('markerState');
    },
    paragraphStates() {
      throw notImplemented('paragraphStates');
    },
    next: () => Promise.reject(notImplemented('next')),
  };
  window.sp02 = harness;
}
