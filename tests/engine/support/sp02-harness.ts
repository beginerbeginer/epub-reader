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
  /** `true` なら、`foliate-view` が出す通知を、`events()` に記録する（M1-02b。復元の途中の通知を見る）。 */
  record?: boolean;
  /**
   * 位置の渡し方（M1-02b。無効な位置の試験）。
   * - `raw`（既定）：`view.init` に、そのまま渡す。素の foliate-js の振る舞いを見る。
   * - `guarded`：解決できて、章が見つかり、`view.init` が例外を出さないときだけ、その位置で開く。
   *   どれかに当たったら、本文の開始位置（`goToTextStart`）で開き、`restoreOutcome()` に失敗と残す。
   *   アダプタ（M3-06）が、あとで本番のコードとして書くことの下書き。
   */
  restore?: 'raw' | 'guarded';
  /** `false` なら、開いたあとに、組みが落ち着くのを待たない（何も表示されない位置を、試すため）。既定は `true`。 */
  settle?: boolean;
  /** 指定した章（spine の番号）の読み込みを、失敗させる（壊れた章の再現）。 */
  breakSections?: number[];
}

/** 位置を渡した復元の結果（`restore: 'guarded'` のときだけ）。 */
export interface RestoreOutcome {
  /** `start`：位置が無く、本文の開始位置で開いた。`restored`：位置で開いた。`failed`：位置が使えず、本文の開始位置で開いた。 */
  status: 'start' | 'restored' | 'failed';
  /** 失敗の理由。失敗でなければ null。 */
  error: string | null;
}

/**
 * 記録した通知（`record: true` で開いたとき）。届いた順に並ぶ。
 * - `relocate`：foliate-js の paginator が出す `relocate`。アダプタが、保存の対象を決めるために聞く通知
 *   （`foliate-view` が出す `relocate` には `reason` がないので、paginator の方を聞く。詳細設計§5.4）。
 *   `reason` は、`navigation`・`anchor`・`scroll`・`page`・`snap`・`selection`。スクロール表示の
 *   `next`・`prev` だけは、理由が無い（`null`）。`index` は、章の番号（spine）。`fraction` は、章の中の
 *   割合（章の読み込み前は、数でない値になる）。`start` は、同じ通知で `foliate-view` が更新した、見えている
 *   範囲の始点のCFI（折りたたんだ位置）。まだ無ければ `null`。
 * - `load`：章の文書が読み込まれた。
 * - `mark`：試験が入れた印（`init-start`・`init-resolved`・`settled`、試験が付ける名前）。
 */
export type RecordedEvent =
  | {
      source: 'relocate';
      reason: string | null;
      index: number;
      fraction: number | null;
      start: string | null;
    }
  | { source: 'load'; index: number }
  | { source: 'mark'; name: string };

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

/** 位置（CFI）の点の状態。 */
export type PointState = Pick<MarkerState, 'displayed' | 'startOnScreen'>;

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
  /**
   * `open` と同じに開くが、`view.init` の例外を、投げずに返す（無効な位置の試験）。何も表示されない位置の
   * ために、`settle: false` を渡せる。
   */
  tryOpen(url: string, options: Sp02OpenOptions): Promise<{ error: string | null }>;
  /** 表示されている章の番号（spine）。 */
  shown(): number[];
  /** 描画のフレームを、`frames` 回、待つ。届くものがない（何も起きないこと）を見るために、区切る。 */
  waitFrames(frames: number): Promise<void>;
  /** `view.close()` を呼ぶ。例外が出たら、そのメッセージ。出なければ null。 */
  closeView(): string | null;
  /** 直前の `open`・`tryOpen` が `restore: 'guarded'` だったときの、復元の結果。そうでなければ null。 */
  restoreOutcome(): RestoreOutcome | null;
  /** 組みが落ち着くまで待つ（位置・大きさ・読み込みが、続くフレームで変わらない）。 */
  settle(): Promise<void>;
  /** 開いたあとで、条件を変える（画面の幅・高さ、文字の大きさ）。変えたあと、組みが落ち着くまで待つ。 */
  applyLayout(layout: Sp02Layout): Promise<void>;
  appliedLayout(): AppliedLayout;
  /** 目印の段落へ移動し、組みが落ち着くまで待つ。 */
  goToMarker(marker: Sp02Marker): Promise<void>;
  /** 目印へ移動した直後の、保存する位置の2つの候補。表示している文書から作る。 */
  savedPositions(marker: Sp02Marker): SavedPositions;
  /** 2つの位置（CFI）の前後。a が先なら負、同じなら 0、後なら正。 */
  comparePositions(a: string, b: string): number;
  markerState(marker: Sp02Marker): MarkerState;
  /**
   * 位置（CFI）の点が、表示中の章にあるか、その点（以降の最初の空白でない文字）の矩形の中心が、画面の中に
   * あるか。章が表示されていなければ、`displayed` も `startOnScreen` も偽。保存した位置を、条件を変えて
   * 復元したあとで、その点が見えているかを見るために使う。
   */
  pointState(cfi: string): PointState;
  /** 表示している文書の、すべての `p` の判定（文書の順）。 */
  paragraphStates(): ParagraphState[];
  /** 頁をめくる（`view.next()`）。めくったあと、組みが落ち着くまで待つ。 */
  next(): Promise<void>;
  /** 頁を戻す（`view.prev()`）。戻したあと、組みが落ち着くまで待つ。 */
  prev(): Promise<void>;
  /**
   * いま見えている範囲の始点（`view.lastLocation` の範囲CFIを、始まりの位置に折りたたんだもの）。利用者の操作の
   * あとに保存される位置（詳細設計§5.4 の `user`）。
   */
  visibleStart(): string;
  /** 記録した通知（`record: true` で開いたときだけ。`open` のたびに、空から記録し直す）。 */
  events(): RecordedEvent[];
  /**
   * 記録した通知と印の、最後のものから `ms` が経つまで待つ（時間は、ページの `performance.now()` で測る）。
   * foliate-js は、スクロールの通知を、動きが止まってから 250ms 置いてまとめて出し、プログラムの移動の
   * 直後の最初の通知を捨てる。その時間を過ぎてから操作する、または、通知が来ないことを見るときに使う。
   */
  quiet(ms: number): Promise<void>;
  /** 記録に印を入れる（利用者の操作の前後を、記録の中で見分けるため）。 */
  mark(name: string): void;
  /**
   * foliate-js のスクロールの間引き（動きが止まってから 250ms 置いて動く `debounce`。`setTimeout` の遅延が、ちょうど
   * 250）を、`releaseScrollThrottle` まで止める。止めているあいだは、間引きが動かないので、そのあいだに始めたスクロール
   * は、実際の時間に関わらず、間引きの時間の内になる（遅い環境で、窓を外れない）。
   * 止めるのは、遅延がちょうど 250 の `setTimeout` だけ。ほかのタイマー・フレームは、そのまま動く。
   * foliate-js を上げて、間引きの遅延が変わったら、`THROTTLE_MS` も合わせる（合わないと、止められず、これを使う試験が落ちる）。
   */
  holdScrollThrottle(): void;
  /**
   * 止めていた間引きを、いま動かす（250ms 待たない）。止めているあいだに `clearTimeout` されたものは、動かさない
   * （`debounce` が、前のタイマーを消して、最後の1つだけを残すのと同じ）。動かしたあと、記録に印
   * （`throttle-released`）を入れるので、`quiet` の静かな時間は、ここから測る（動かした結果の通知が、遅れて届いても、
   * 見逃さない）。
   * 放す前に、利用者の操作のスクロールが、すべて届いていること（`scrollCount` と `scrollsIdle`）。放したあとに届いた
   * スクロールは、間引きの時間の内でなく、普通に扱われる。
   */
  releaseScrollThrottle(): void;
  /** `record: true` で開いてから、描画部（paginator）が中継した `scroll` の数。 */
  scrollCount(): number;
  /**
   * `scroll` が届かないまま、`frames` 回のフレームが続くまで待つ。フレーム単位なので、遅い環境でも、スクロールの
   * 動きが続いているあいだは、終わらない（時間では測らない）。
   */
  scrollsIdle(frames: number): Promise<void>;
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

  /** 組みが落ち着いたと見なすために、続けて待つフレームの数。 */
  const STABLE_FRAMES = 2;
  /** 待つフレームの上限（60fps で約5秒）。 */
  const MAX_FRAMES = 300;
  /** 目印の最初の行が、画面の端でちょうど切れる場合の誤差（px）。中心で見るので、通常は効かない。 */
  const EDGE_TOLERANCE = 1;

  interface Box {
    left: number;
    right: number;
    top: number;
    bottom: number;
  }

  let recorded: RecordedEvent[] = [];
  /**
   * スクロールの間引き（paginator の `debounce`）の、`setTimeout` の遅延（ms）。
   * あえてやらなかったこと：Playwright の時計（`page.clock`）で時間を操作すること（`requestAnimationFrame` まで止まり、
   * 組みが落ち着くのを待つ仕組みが動かなくなる）。待ち時間を足して、間引きの窓に入れること（遅い環境では、いつか外れる）。
   */
  const THROTTLE_MS = 250;
  /**
   * 止めている間引きのタイマー（番号 → 動かす処理）。番号は、本物のタイマーの番号（正の数）と重ならないよう、負の数にする。
   * 放す前に `clearTimeout` された番号は、ここから消える。放したあとに、その番号で `clearTimeout` が呼ばれても、
   * 何も起きない（動かし終わったタイマーを消すのと同じ）。
   */
  const heldTimers = new Map<number, () => void>();
  let holdingThrottle = false;
  let lastHeldId = 0;
  const originalSetTimeout = window.setTimeout.bind(window);
  const originalClearTimeout = window.clearTimeout.bind(window);
  window.setTimeout = ((
    handler: (...handlerArgs: unknown[]) => void,
    delay?: number,
    ...args: unknown[]
  ) => {
    if (holdingThrottle && delay === THROTTLE_MS) {
      lastHeldId -= 1;
      heldTimers.set(lastHeldId, () => {
        handler(...args);
      });
      return lastHeldId;
    }
    return originalSetTimeout(handler, delay, ...args);
  }) as typeof window.setTimeout;
  window.clearTimeout = ((id?: number) => {
    if (id !== undefined && heldTimers.delete(id)) return;
    originalClearTimeout(id);
  }) as typeof window.clearTimeout;
  /** 描画部が中継した `scroll` の数（`attachRecorder` が数える）。 */
  let scrollEvents = 0;
  /** 記録に最後に加えた時刻（`performance.now()`）。`quiet` が、静かな時間を測る。 */
  let lastRecordedAt = performance.now();
  const pushRecord = (event: RecordedEvent): void => {
    recorded.push(event);
    lastRecordedAt = performance.now();
  };

  let opened: Sp02View | null = null;
  const viewOf = (): Sp02View => {
    if (!opened) throw new Error('本が開かれていない');
    return opened;
  };

  /**
   * 通知の記録を付ける。位置の通知は、paginator の `relocate`（`reason` を持つ）で受ける。保存の対象になる
   * 位置は、同じ通知で `foliate-view` が更新した `lastLocation` から取る。
   */
  const attachRecorder = (view: Sp02View): void => {
    view.renderer.addEventListener('relocate', (event) => {
      const detail = (event as CustomEvent<{ reason?: string; index: number; fraction?: number }>)
        .detail;
      // `foliate-view` の `relocate`（`lastLocation` を更新する）は、`view.open` が先に登録しているので、
      // この記録より先に動く
      const location = view.lastLocation;
      pushRecord({
        source: 'relocate',
        reason: detail.reason ?? null,
        index: detail.index,
        fraction: detail.fraction ?? null,
        start: location ? CFI.collapse(location.cfi) : null,
      });
    });
    view.addEventListener('load', (event) => {
      const detail = (event as CustomEvent<{ index: number }>).detail;
      pushRecord({ source: 'load', index: detail.index });
    });
    // paginator は、コンテナのスクロールを、そのまま `scroll` として中継する（間引きは、その次の聞き手）。
    // 数だけ残し、通知の記録には混ぜない（`quiet` の静かな時間を、変えないため）
    view.renderer.addEventListener('scroll', () => {
      scrollEvents += 1;
    });
  };

  const nextFrame = (): Promise<void> =>
    new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        resolve();
      });
    });

  /** 文字の大きさは、`html` の `font-size` を、既定（16px）に対する割合で、本の指定より強く当てる。 */
  const fontCss = (percent: number): string =>
    `html { font-size: ${String(percent)}% !important; }`;

  const sizeStyle = (layout: Sp02Layout): string =>
    `width:${String(layout.width)}px;height:${String(layout.height)}px`;

  const windowOf = (doc: Document): Window => {
    if (!doc.defaultView) throw new Error('文書が、window から外れている');
    return doc.defaultView;
  };

  const toBox = (rect: DOMRect): Box => ({
    left: rect.left,
    right: rect.right,
    top: rect.top,
    bottom: rect.bottom,
  });

  /** 本文の iframe の位置を足した、画面の座標での矩形。 */
  const hostBox = (doc: Document, rect: DOMRect): Box => {
    const frame = windowOf(doc).frameElement;
    if (!frame) throw new Error('本文の iframe がない');
    const origin = frame.getBoundingClientRect();
    return {
      left: origin.left + rect.left,
      right: origin.left + rect.right,
      top: origin.top + rect.top,
      bottom: origin.top + rect.bottom,
    };
  };

  /** 矩形の中心が、画面の矩形の中にある。 */
  const centerInside = (box: Box, port: Box): boolean => {
    const x = (box.left + box.right) / 2;
    const y = (box.top + box.bottom) / 2;
    return (
      x >= port.left - EDGE_TOLERANCE &&
      x <= port.right + EDGE_TOLERANCE &&
      y >= port.top - EDGE_TOLERANCE &&
      y <= port.bottom + EDGE_TOLERANCE
    );
  };

  const overlapsPort = (box: Box, port: Box): boolean =>
    box.right > port.left + EDGE_TOLERANCE &&
    box.left < port.right - EDGE_TOLERANCE &&
    box.bottom > port.top + EDGE_TOLERANCE &&
    box.top < port.bottom - EDGE_TOLERANCE;

  const elementOf = (doc: Document, marker: Sp02Marker): Element => {
    const element =
      'id' in marker ? doc.getElementById(marker.id) : doc.querySelectorAll('p')[marker.ordinal];
    if (!element) throw new Error(`目印の段落がない：${JSON.stringify(marker)}`);
    return element;
  };

  /** 段落の最初の文字（空白でない最初の文字）の範囲。 */
  const firstCharRange = (element: Element): Range | null => {
    const doc = element.ownerDocument;
    const walker = doc.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node as Text;
      const at = text.data.search(/\S/);
      if (at < 0) continue;
      const range = doc.createRange();
      range.setStart(text, at);
      range.setEnd(text, at + 1);
      return range;
    }
    return null;
  };

  /** 位置の点（範囲の始まり。要素なら、その要素の始まり）以降の、最初の空白でない文字の範囲。 */
  const firstCharFrom = (doc: Document, found: Range | Element): Range | null => {
    // 本文は iframe の中の世界の `Range` なので、`instanceof` が合わない。形で見分ける
    const container = 'startContainer' in found ? found.startContainer : found;
    const offset = 'startContainer' in found ? found.startOffset : 0;
    const from = doc.createRange();
    from.setStart(container, offset);
    from.setEnd(doc.body, doc.body.childNodes.length);
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!from.intersectsNode(node)) continue;
      const text = node as Text;
      const begin = text === container ? offset : 0;
      const at = text.data.slice(begin).search(/\S/);
      if (at < 0) continue;
      const range = doc.createRange();
      range.setStart(text, begin + at);
      range.setEnd(text, begin + at + 1);
      return range;
    }
    return null;
  };

  const stateOf = (view: Sp02View, doc: Document, element: Element): MarkerState => {
    const port = toBox(view.getBoundingClientRect());
    const first = firstCharRange(element);
    const firstRect = first
      ? [...first.getClientRects()].find((rect) => rect.width > 0 || rect.height > 0)
      : undefined;
    const lines = doc.createRange();
    lines.selectNodeContents(element);
    return {
      displayed: true,
      startOnScreen: firstRect !== undefined && centerInside(hostBox(doc, firstRect), port),
      overlapsScreen: [...lines.getClientRects()].some((rect) =>
        overlapsPort(hostBox(doc, rect), port),
      ),
    };
  };

  /** 表示中の、`index` 番目の章。表示されていなければ null。 */
  const contentAt = (view: Sp02View, index: number): { index: number; doc: Document } | null =>
    view.renderer.getContents().find((content) => content.index === index) ?? null;

  /** 組みの状態の記録。落ち着いていない（読み込み中・仮の位置）ときは、空の文字列。 */
  const snapshot = (view: Sp02View): string => {
    const location = view.lastLocation;
    if (!location || !Number.isFinite(location.fraction)) return '';
    const [content] = view.renderer.getContents();
    if (!content) return '';
    if (content.doc.fonts.status === 'loading') return '';
    if ([...content.doc.images].some((image) => !image.complete)) return '';
    const { start, size, viewSize } = view.renderer;
    return [location.cfi, content.index, start, size, viewSize].join('|');
  };

  /** 直前の `open` の、位置を渡した復元の結果（`restore: 'guarded'` のとき）。 */
  let outcome: RestoreOutcome | null = null;

  /**
   * 守った開き方。位置が解決できない、章が見つからない、`view.init` が例外で終わる、のどれかなら、本文の
   * 開始位置で開き直し、失敗として返す。何も表示されない状態にも、例外のあとの中途半端な状態にも、しない。
   * 章が見つからない位置は、`view.init` を呼ぶ前に止める（呼ぶと、表示されないまま、見ていない位置が履歴に
   * 入る）。EPUB の章は、見つからないと、`index` が -1 になる（章の数を超える番号にはならない）。
   */
  const guardedInit = async (
    view: Sp02View,
    lastLocation: string | undefined,
  ): Promise<RestoreOutcome> => {
    if (lastLocation === undefined) {
      await view.init({ showTextStart: true });
      return { status: 'start', error: null };
    }
    const fallBack = async (error: string): Promise<RestoreOutcome> => {
      await view.goToTextStart();
      return { status: 'failed', error };
    };
    const resolved = view.resolveNavigation(lastLocation);
    if (!resolved) return fallBack('位置が解決できない');
    if (resolved.index < 0) return fallBack('章が見つからない');
    try {
      await view.init({ lastLocation });
    } catch (cause) {
      return fallBack(String(cause));
    }
    return { status: 'restored', error: null };
  };

  /** `open`・`tryOpen` の本体。`tolerant` が真なら、`view.init` の例外を、投げずに返す。 */
  const openView = async (
    url: string,
    options: Sp02OpenOptions,
    tolerant: boolean,
  ): Promise<{ error: string | null }> => {
    const { layout, flow, lastLocation, record, restore = 'raw', settle = true } = options;
    if (opened) {
      // 何も表示されていない view（範囲外の位置を、素のまま渡して開いたもの）は、閉じるときにも例外が出る。
      // 前の試験の壊れを、次に持ち込まないよう、閉じる例外は捨てて、外す
      try {
        opened.close();
      } catch {
        // 閉じられなくても、外せば、画面から消える
      }
      opened.remove();
      opened = null;
    }
    outcome = null;
    scrollEvents = 0;
    const view = document.createElement('foliate-view') as Sp02View;
    // 画面の中に固定する。流れの中に置くと、アプリの表示の下に隠れて、頁が画面の外に出ることがある
    view.style.cssText = `position:fixed;top:0;left:0;${sizeStyle(layout)};background:#fff;z-index:2147483647`;
    document.body.append(view);
    opened = view;
    await view.open(url);
    recorded = [];
    for (const index of options.breakSections ?? []) {
      const section = view.book.sections[index];
      if (!section) throw new Error(`章 ${String(index)} がない`);
      section.load = () =>
        Promise.reject(new Error(`章 ${String(index)} の読み込みに失敗（試験で壊した）`));
    }
    if (record) attachRecorder(view);
    // 表示方式と文字の大きさは、章を読み込む前に当てる（読み込みの途中で変えると、組みが崩れる。SP-01）
    view.renderer.setAttribute('flow', flow);
    view.renderer.setStyles(fontCss(layout.fontPercent));
    harness.mark('init-start');
    let error: string | null = null;
    try {
      if (restore === 'guarded') outcome = await guardedInit(view, lastLocation);
      else await view.init(lastLocation === undefined ? { showTextStart: true } : { lastLocation });
    } catch (cause) {
      if (!tolerant) throw cause;
      error = String(cause);
    }
    harness.mark('init-resolved');
    if (settle) await harness.settle();
    harness.mark('settled');
    return { error };
  };

  const harness: Sp02Harness = {
    CFI,
    get view() {
      return viewOf();
    },
    async open(url, options) {
      await openView(url, options, false);
    },
    tryOpen(url, options) {
      return openView(url, options, true);
    },
    shown() {
      return viewOf()
        .renderer.getContents()
        .map((content) => content.index);
    },
    async waitFrames(frames) {
      for (let frame = 0; frame < frames; frame += 1) await nextFrame();
    },
    closeView() {
      try {
        viewOf().close();
        return null;
      } catch (cause) {
        return String(cause);
      }
    },
    restoreOutcome() {
      return outcome;
    },
    async settle() {
      const view = viewOf();
      let last = '';
      let same = 0;
      for (let frame = 0; frame < MAX_FRAMES; frame += 1) {
        await nextFrame();
        const now = snapshot(view);
        if (now !== '' && now === last) {
          same += 1;
          if (same >= STABLE_FRAMES) return;
        } else {
          same = 0;
        }
        last = now;
      }
      throw new Error('組みが落ち着かない');
    },
    async applyLayout(layout) {
      const view = viewOf();
      view.style.width = `${String(layout.width)}px`;
      view.style.height = `${String(layout.height)}px`;
      view.renderer.setStyles(fontCss(layout.fontPercent));
      await harness.settle();
    },
    appliedLayout() {
      const view = viewOf();
      const [content] = view.renderer.getContents();
      if (!content) throw new Error('本文が表示されていない');
      const rect = view.getBoundingClientRect();
      return {
        viewWidth: rect.width,
        viewHeight: rect.height,
        bodyFontPx: Number.parseFloat(
          windowOf(content.doc).getComputedStyle(content.doc.body).fontSize,
        ),
        flow: view.renderer.scrolled ? 'scrolled' : 'paginated',
      };
    },
    async goToMarker(marker) {
      const view = viewOf();
      if ('id' in marker) {
        const section = view.book.sections[marker.section];
        if (!section) throw new Error(`章 ${String(marker.section)} がない`);
        // 目次や本文内のリンクと同じ、`href#id` で移動する
        const resolved = await view.goTo(`${section.id}#${marker.id}`);
        if (!resolved) throw new Error(`${section.id}#${marker.id} へ移動できなかった`);
      } else {
        await view.renderer.goTo({
          index: marker.section,
          anchor: (doc) => elementOf(doc, marker),
        });
      }
      await harness.settle();
    },
    savedPositions(marker) {
      const view = viewOf();
      const content = contentAt(view, marker.section);
      if (!content) throw new Error(`章 ${String(marker.section)} が表示されていない`);
      const range = content.doc.createRange();
      range.setStart(elementOf(content.doc, marker), 0);
      range.collapse(true);
      return {
        target: view.getCFI(content.index, range),
        visibleStart: harness.visibleStart(),
      };
    },
    comparePositions(a, b) {
      return CFI.compare(a, b);
    },
    markerState(marker) {
      const view = viewOf();
      const content = contentAt(view, marker.section);
      if (!content) return { displayed: false, startOnScreen: false, overlapsScreen: false };
      return stateOf(view, content.doc, elementOf(content.doc, marker));
    },
    pointState(cfi) {
      const view = viewOf();
      const resolved = view.resolveCFI(cfi);
      const content = contentAt(view, resolved.index);
      if (!content) return { displayed: false, startOnScreen: false };
      if (typeof resolved.anchor !== 'function') throw new Error('位置が、章の中で解けない');
      const first = firstCharFrom(content.doc, resolved.anchor(content.doc));
      const rect = first
        ? [...first.getClientRects()].find(
            (candidate) => candidate.width > 0 || candidate.height > 0,
          )
        : undefined;
      return {
        displayed: true,
        startOnScreen:
          rect !== undefined &&
          centerInside(hostBox(content.doc, rect), toBox(view.getBoundingClientRect())),
      };
    },
    paragraphStates() {
      const view = viewOf();
      const [content] = view.renderer.getContents();
      if (!content) throw new Error('本文が表示されていない');
      return [...content.doc.querySelectorAll('p')].map((element, ordinal) => ({
        ordinal,
        id: element.id,
        ...stateOf(view, content.doc, element),
      }));
    },
    async next() {
      await viewOf().next();
      await harness.settle();
    },
    async prev() {
      await viewOf().prev();
      await harness.settle();
    },
    async quiet(ms) {
      for (let frame = 0; frame < MAX_FRAMES; frame += 1) {
        if (performance.now() - lastRecordedAt >= ms) return;
        await nextFrame();
      }
      throw new Error('通知が止まらない');
    },
    visibleStart() {
      const location = viewOf().lastLocation;
      if (!location) throw new Error('relocate が届いていない');
      return CFI.collapse(location.cfi);
    },
    events() {
      return [...recorded];
    },
    mark(name) {
      pushRecord({ source: 'mark', name });
    },
    holdScrollThrottle() {
      holdingThrottle = true;
    },
    releaseScrollThrottle() {
      holdingThrottle = false;
      const pending = [...heldTimers.values()];
      heldTimers.clear();
      for (const run of pending) run();
      harness.mark('throttle-released');
    },
    scrollCount() {
      return scrollEvents;
    },
    async scrollsIdle(frames) {
      let last = scrollEvents;
      let quietFrames = 0;
      for (let frame = 0; frame < MAX_FRAMES && quietFrames < frames; frame += 1) {
        await nextFrame();
        if (scrollEvents === last) {
          quietFrames += 1;
        } else {
          last = scrollEvents;
          quietFrames = 0;
        }
      }
    },
  };
  window.sp02 = harness;
}
