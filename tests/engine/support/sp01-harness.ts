import type { FoliateView } from './foliate-types.ts';

// SP-01（tests/engine/sp01-vertical-writing.spec.ts）が、ブラウザの中で使う道具と、その型。
//
// 道具の中には、アダプタ（M3-06）が、あとで本番のコードとして書くことの下書きが入っている：
// 本文の組み方向の判定、表示方式の切り替え、本の CSS の書き換え。SP-01 の目的は、これらが動くかを
// 確かめて、動かし方を記録すること。下書きは、`Sp01Options` で、動かし方を変えられる（動かさない
// 側も、現状の記録として、試験が確かめる）。
//
// あえてやらなかったこと：
// - SP-00 の道具（foliate-types.ts の `SpHarness`、sp00-foliate-api.spec.ts の `installHarness`）を
//   共有しない。SP-00 の道具は、foliate-js の API の呼び出しを記録するのが仕事で、SP-01 の道具は、
//   組版の測定が仕事。目的が違うものを1つにすると、片方の変更が、もう片方の結果を変えてしまう。
//   同じものが要るスパイクが3つ目（SP-02）になったが、共通の部分は取り出さなかった。理由は、
//   sp02-harness.ts の冒頭に書いた。SP-03・SP-04 が、同じ判定を要するときに、決める。
// - アダプタの下書きを、src/renderer/adapters/foliate/ に置かない。アダプタは、設計書（詳細設計§5.4）の
//   ReaderEngine として、M3-06 が、試験を先に書いて作る。ここは、確かめるための足場で、アダプタが
//   foliate-js をどう呼べば動くかの記録として、試験といっしょに残す。
// - 測る値を、定数にして断定しない。ピクセル数はフォントで変わる（macOS と Linux で違う）。測るのは、
//   左右・上下の関係と、誤差（1px）だけ。

/**
 * SP-00 の型（`FoliateView`）に無い、`goLeft()`・`goRight()` を足したもの。SP-01 は、この2つが、
 * 文書の組み方向を見ずに、`book.dir` だけで進む向きを決めることを、現状として記録する。
 */
export interface Sp01View extends FoliateView {
  goLeft(): Promise<void>;
  goRight(): Promise<void>;
}

/** 組み方向の2値（詳細設計§5.4 の `WritingAxis`）。 */
export type Axis = 'horizontal' | 'vertical';

/** 表示方式（詳細設計§5.4 の `EngineFlow`）。 */
export type Flow = 'paginated' | 'scrolled';

/** 本文の文書が表示された（`load`）ときの記録。 */
export interface LoadedSection {
  index: number;
  /** 本文ルート（`body`）の計算済み `writing-mode`。 */
  writingMode: string;
  axis: Axis;
}

export interface Sp01Options {
  /** 本の CSS の `text-combine: horizontal` を、`text-combine-upright: all` に書き換えるか。 */
  rewriteTextCombine: boolean;
  /**
   * 表示方式を、本文の組み方向に合わせて変える時機。
   * - `frame`：`load` の次のフレーム（`requestAnimationFrame`）。アダプタの下書き。
   * - `immediate`：`load` のハンドラの中で、同期的に。
   * - `never`：変えない（foliate-js の既定の、ページ送りのまま）。
   */
  flowTiming: 'frame' | 'immediate' | 'never';
  /** 横書きの文書で使う表示方式（利用者が保存した値）。縦書きの文書は、常に `scrolled`。 */
  horizontalFlow: Flow;
}

/** 本文の文書の座標（`getBoundingClientRect()`）での、矩形。 */
export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface Layout {
  /** 本文ルート（`body`）の計算済み `writing-mode`。 */
  writingMode: string;
  /** 本文ルート（`body`）の計算済み `direction`。 */
  direction: string;
  /** 選んだ要素の矩形（文書の順）。 */
  boxes: Box[];
}

export interface RubyMeasure {
  /** 親文字（`rp`・`rt` より前の部分）のテキストの `Range` の矩形。 */
  base: Box;
  rt: Box;
  baseText: string;
  readingText: string;
  rtDisplay: string;
}

export interface DigitsMeasure {
  text: string;
  /** 1桁目・2桁目の `Range` の矩形。 */
  first: Box;
  second: Box;
  /** 要素の計算済み `text-combine-upright`。 */
  combine: string;
}

export interface Sp01Harness {
  readonly view: Sp01View;
  /** `load` の記録（表示された順）。 */
  readonly loaded: LoadedSection[];
  /** 本の CSS を書き換えた箇所の数。 */
  readonly rewrites: number;
  /** 本の CSS の `text-combine: horizontal` を、`text-combine-upright: all` に書き換える（書き換えた数が、`rewrites` に足される）。 */
  rewriteCss(css: string): string;
  open(url: string, options: Sp01Options): Promise<void>;
  /** 表示中の文書。 */
  current(): { index: number; doc: Document };
  /** `index` の章が表示され、表示方式がその組み方向に合い、組みが整っている。 */
  isReady(index: number): boolean;
  layout(selector: string): Layout;
  rubyMeasure(ruby: Element): RubyMeasure;
  digitsMeasure(element: Element): DigitsMeasure;
  /**
   * 画面（view）と重なる段落（`p[id]`）のID。文書の順。スクロール表示だけで使う。ページ送りでは、
   * 頁をまたぐ段落の矩形が、頁をまたいで広がり、画面内かを、矩形だけでは見られない。
   */
  visibleParagraphIds(): string[];
  /** 本文の iframe の位置を足した、画面の座標での、要素の矩形。 */
  hostBoxOf(element: Element): Box;
  /** 画面（view）の矩形。 */
  viewport(): Box;
  /** 次のフレームを `count` 回待つ。 */
  waitForFrames(count: number): Promise<void>;
}

declare global {
  interface Window {
    sp01: Sp01Harness;
  }
}

/**
 * foliate-js の ES モジュールを読み込み、本文を表示する要素と、道具（window.sp01）を置く。
 * page.evaluate に渡して、ブラウザの中で動かすので、外側の変数は使えない（引数の root だけ）。
 */
export async function installSp01Harness(root: string): Promise<void> {
  await import(`${root}/view.js`);

  const view = document.createElement('foliate-view') as Sp01View;
  // 画面の中に固定する。流れの中に置くと、アプリの表示の下に隠れて、頁が画面の外に出ることがある
  view.style.cssText =
    'position:fixed;top:0;left:0;width:800px;height:600px;background:#fff;z-index:2147483647';
  document.body.append(view);

  const windowOf = (doc: Document): Window => {
    if (!doc.defaultView) throw new Error('文書が、window から外れている');
    return doc.defaultView;
  };
  const writingModeOf = (doc: Document): string =>
    windowOf(doc).getComputedStyle(doc.body).writingMode;
  const axisOf = (doc: Document): Axis =>
    writingModeOf(doc).startsWith('vertical') ? 'vertical' : 'horizontal';

  const loaded: LoadedSection[] = [];
  const state: { options: Sp01Options } = {
    options: {
      rewriteTextCombine: true,
      flowTiming: 'frame',
      horizontalFlow: 'paginated',
    },
  };

  const current = (): { index: number; doc: Document } => {
    const [content] = view.renderer.getContents();
    if (!content) throw new Error('本文が表示されていない');
    return { index: content.index, doc: content.doc };
  };

  const toBox = (rect: DOMRect): Box => ({
    left: rect.left,
    right: rect.right,
    top: rect.top,
    bottom: rect.bottom,
  });
  const boxOf = (target: Element | Range): Box => toBox(target.getBoundingClientRect());

  const textRangeBox = (node: Text, start: number, end: number): Box => {
    const range = node.ownerDocument.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    return boxOf(range);
  };

  /**
   * 文書の組み方向に合う表示方式。縦書きは、常にスクロール（ページ送りだと、頁が縦に積まれて、本文が
   * 上へ動く。読む向きに合わない）。横書きは、利用者が保存した方式。
   */
  const flowFor = (doc: Document): Flow =>
    axisOf(doc) === 'vertical' ? 'scrolled' : state.options.horizontalFlow;
  const currentFlow = (): Flow => (view.renderer.scrolled ? 'scrolled' : 'paginated');
  const applyFlow = (doc: Document): void => {
    const flow = flowFor(doc);
    if (currentFlow() !== flow) view.renderer.setAttribute('flow', flow);
  };

  // 文書が表示されるたびに、組み方向を見て、表示方式を合わせる。
  // - 組み方向は、本文ルート（`body`）の計算済み writing-mode で見る。`load` の時点で、本の CSS は効いている。
  // - 表示方式は、`load` のハンドラの中では、変えない。foliate-js が、その文書の大きさを整える前に
  //   `render()` が走って、縦書きの文書の全体の幅が、本文の幅より狭くなり、後ろの頁に進めなくなる。
  //   次のフレームで変えれば、整ったあとなので、壊れない（`flowTiming: 'immediate'` が、壊れる側の記録）。
  // - 次のフレームを待つ間に、別の文書に替わることがある（章を続けて移したとき）。外れた文書の
  //   window は null で、組み方向を読むと例外になる。外れていたら触らない。新しい文書の load が、
  //   自分で合わせる。foliate-js の移動の中では、文書が外れる時機が揃わないので、試験は、
  //   表示している文書の外で作った文書に load を送り、次のフレームの前に外して、確かめる。
  // - `setTimeout(0)` でも壊れなかったが、`requestAnimationFrame` にした。次の描画の前に切り替えが済み、
  //   横書きと縦書きの境で、組みの違う1フレームが見えない。
  view.addEventListener('load', (event) => {
    const { doc, index } = (event as CustomEvent<{ doc: Document; index: number }>).detail;
    loaded.push({ index, writingMode: writingModeOf(doc), axis: axisOf(doc) });
    const { flowTiming } = state.options;
    if (flowTiming === 'immediate') applyFlow(doc);
    else if (flowTiming === 'frame')
      requestAnimationFrame(() => {
        if (view.renderer.getContents().some((content) => content.doc === doc)) applyFlow(doc);
      });
  });

  // 草枕などの古い書き方（`-epub-text-combine: horizontal`）を、標準の `text-combine-upright: all` に直す。
  // - foliate-js の paginator は、本の CSS から `-epub-` の接頭辞を外す（`text-combine: horizontal` になる）が、
  //   Chromium は、接頭辞のない `text-combine` を知らないので、数字が組まれない。
  // - paginator の listener のあとに走らせるので、`view.open()` のあとで足す。そのときの CSS は、すでに
  //   `-epub-` が外れているので、`-epub-text-combine` ではなく `text-combine` を探す。
  // - `text-combine-upright: digits 2` には、しない。`horizontal` は「すべて」の意味で、数字以外の
  //   縦中横（英字の略語など）も、本の作者の意図では、組まれる。
  // - vendor/foliate-js の本体は、直さない（CLAUDE.md 5）。
  let rewrites = 0;
  const rewriteCss = (css: string): string =>
    css.replace(/(?<![-\w])text-combine\s*:\s*horizontal/gi, () => {
      rewrites += 1;
      return 'text-combine-upright: all';
    });
  const rewriteTextCombine = (event: Event): void => {
    const { detail } = event as CustomEvent<{ data: string | Promise<string>; type: string }>;
    if (detail.type !== 'text/css') return;
    detail.data = Promise.resolve(detail.data).then(rewriteCss);
  };

  const harness: Sp01Harness = {
    view,
    loaded,
    get rewrites() {
      return rewrites;
    },
    rewriteCss,
    async open(url, options) {
      state.options = options;
      await view.open(url);
      if (options.rewriteTextCombine)
        view.book.transformTarget.addEventListener('data', rewriteTextCombine);
      await view.init({ showTextStart: true });
    },
    current,
    isReady(index) {
      const [content] = view.renderer.getContents();
      if (content?.index !== index) return false;
      const { doc } = content;
      const location = view.lastLocation;
      if (location?.section.current !== index || !Number.isFinite(location.fraction)) return false;
      if (doc.fonts.status === 'loading') return false;
      if (state.options.flowTiming === 'never') return true;
      if (currentFlow() !== flowFor(doc)) return false;
      // 縦書きのスクロール表示は、全体の幅が、本文の幅に足りていること（同期的に変えると、足りなくなる）
      return (
        axisOf(doc) !== 'vertical' || view.renderer.viewSize + 1 >= doc.documentElement.scrollWidth
      );
    },
    layout(selector) {
      const { doc } = current();
      const style = windowOf(doc).getComputedStyle(doc.body);
      return {
        writingMode: style.writingMode,
        direction: style.direction,
        boxes: [...doc.querySelectorAll(selector)].map((element) => boxOf(element)),
      };
    },
    rubyMeasure(ruby) {
      const rt = ruby.querySelector('rt');
      const marker = ruby.querySelector('rp, rt');
      const first = ruby.firstChild;
      if (!rt || !marker || !first) throw new Error('ruby に、親文字か rt がない');
      const range = ruby.ownerDocument.createRange();
      range.setStartBefore(first);
      range.setEndBefore(marker);
      return {
        base: boxOf(range),
        rt: boxOf(rt),
        baseText: range.toString(),
        readingText: rt.textContent,
        rtDisplay: windowOf(ruby.ownerDocument).getComputedStyle(rt).display,
      };
    },
    digitsMeasure(element) {
      const text = element.firstChild;
      if (text?.nodeType !== Node.TEXT_NODE) throw new Error('要素の先頭が、テキストでない');
      const node = text as Text;
      if (node.length !== 2) throw new Error(`2桁でない：${node.data}`);
      const style = windowOf(element.ownerDocument).getComputedStyle(element);
      return {
        text: node.data,
        first: textRangeBox(node, 0, 1),
        second: textRangeBox(node, 1, 2),
        combine: style.textCombineUpright,
      };
    },
    visibleParagraphIds() {
      const port = view.getBoundingClientRect();
      const { doc } = current();
      return [...doc.querySelectorAll('p[id]')]
        .filter((paragraph) => {
          const box = harness.hostBoxOf(paragraph);
          return (
            box.right > port.left + 1 &&
            box.left < port.right - 1 &&
            box.bottom > port.top + 1 &&
            box.top < port.bottom - 1
          );
        })
        .map((paragraph) => paragraph.id);
    },
    hostBoxOf(element) {
      const frame = windowOf(element.ownerDocument).frameElement;
      if (!frame) throw new Error('本文の iframe がない');
      const origin = frame.getBoundingClientRect();
      const box = boxOf(element);
      return {
        left: origin.left + box.left,
        right: origin.left + box.right,
        top: origin.top + box.top,
        bottom: origin.top + box.bottom,
      };
    },
    viewport() {
      return toBox(view.getBoundingClientRect());
    },
    async waitForFrames(count) {
      for (let done = 0; done < count; done += 1)
        await new Promise<void>((resolve) => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
    },
  };

  window.sp01 = harness;
}
