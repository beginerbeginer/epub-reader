import * as CFI from '../../../../vendor/foliate-js/epubcfi.js';
// view.js を読み込むと、<foliate-view> が登録される。本を開くときの失敗の種類（例外のクラス）も、ここから使う。
import {
  NotFoundError,
  ResponseError,
  UnsupportedTypeError,
} from '../../../../vendor/foliate-js/view.js';
import { err, ok } from '../../../shared/result.ts';
import type { Result } from '../../../shared/result.ts';
import type { AppError } from '../../../shared/types/errors.ts';
import { parseCfi } from '../../../shared/types/ids.ts';
import type { AnnotationId, Cfi } from '../../../shared/types/ids.ts';
import type {
  EngineEvent,
  EngineOpened,
  OpenOptions,
  ReaderEngine,
  SectionText,
} from '../../application/ports/reader-engine.ts';
import {
  axisOfWritingMode,
  causeOfReason,
  convertToc,
  isRealFraction,
  pageProgressionOf,
} from './convert.ts';
import type {
  FoliateLoadDetail,
  FoliateViewElement,
  RendererRelocateDetail,
} from './foliate-types.ts';

// ReaderEngine の、foliate-js による実装（詳細設計§5.4、docs/spikes/SP-00.md「ReaderEngine と foliate-js の対応」）。
// foliate-js を import してよいのは、このフォルダだけ（CLAUDE.md 5）。
//
// このファイルが受け持つのは、入れ物・開く・閉じる・購読・位置の通知・章の通知（M3-06a）。移動と復元（06b）、表示設定（06c）、
// 本文の安全（06d）は、続く子のイシューで足す。それまでは、呼ぶと例外を投げる。注釈と検索（R2・R3）も同じ。
// 黙って何もしない実装にすると、作り忘れに気づけない。

type Listener = (event: EngineEvent) => void;

/** 購読の1件。同じ関数を2回購読しても、片方の解除が、もう片方を巻き込まないように、1件ずつ別のものにする。 */
interface Subscription {
  readonly listener: Listener;
}

/** 本を開けなかった理由を、ログ用の `AppError`（`ENGINE`）にする。クラス名は、圧縮されても変わらない形で書く。 */
function openError(error: unknown): AppError {
  let kind = 'Error';
  if (error instanceof ResponseError) kind = 'ResponseError';
  else if (error instanceof NotFoundError) kind = 'NotFoundError';
  else if (error instanceof UnsupportedTypeError) kind = 'UnsupportedTypeError';
  const message = error instanceof Error ? error.message : String(error);
  return { code: 'ENGINE', detail: `${kind}: ${message}` };
}

function unimplemented(name: string, task: string): Error {
  return new Error(`FoliateEngine.${name} は、まだ作っていない（${task}）`);
}

export class FoliateEngine implements ReaderEngine {
  /** 本を開くたびに、この中へ、新しい `<foliate-view>` を作る。UI層は、これを1回だけ置く。 */
  readonly #host: HTMLElement;
  readonly #subscriptions = new Set<Subscription>();
  /** いま表示している（または、開いている最中の）`<foliate-view>`。閉じると `null`。 */
  #view: FoliateViewElement | null = null;
  /** `open` が終わっていない `<foliate-view>`。この間に届く `navigation`・`anchor` は、位置の復元の一部（`restore`）。 */
  #openingView: FoliateViewElement | null = null;
  /** `open` と `close` を、呼んだ順に1つずつ動かすための列。末尾は、いま動いているか、最後に動いた呼び出しが終わる約束。 */
  #queue: Promise<void> = Promise.resolve();

  constructor() {
    this.#host = document.createElement('div');
    // 置かれた場所いっぱいに広げる。大きさを決めるのは、置く側（UI層）
    this.#host.style.width = '100%';
    this.#host.style.height = '100%';
  }

  element(): HTMLElement {
    return this.#host;
  }

  open(bookUrl: string, options?: OpenOptions): Promise<Result<EngineOpened, AppError>> {
    return this.#serialize(() => this.#open(bookUrl, options?.lastLocation !== undefined));
  }

  close(): Promise<void> {
    return this.#serialize(() => {
      this.#closeNow();
      return Promise.resolve();
    });
  }

  /**
   * `open` と `close` は、呼んだ順に、1つずつ動かす。待たずに続けて呼ばれても、2つの `<foliate-view>` が入れ物に
   * 重ならず、`open` の途中で呼ばれた `close` が、作りかけの表示を片付けたあとに、`open` が片付いた表示へ読み込みを続ける
   * ことも起きない（`close` は、動いている `open` が終わってから動く）。
   * あえてやらなかったこと：あとの呼び出しが、前の `open` を取り消すこと。foliate-js の読み込みは途中で止められないので、
   * 取り消しても、読み込み中の本の片付けは、その `open` が終わるまで待つしかない。重ねて呼ばないのは、呼ぶ側（読書の窓口）の
   * 仕事だが、アダプタも、重ねて呼ばれたときに壊れない形にしておく。
   */
  #serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(operation);
    // 失敗しても、あとの呼び出しは動く。失敗は、`result` を受け取った呼び出し側に、そのまま渡る
    this.#queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async #open(bookUrl: string, restoring: boolean): Promise<Result<EngineOpened, AppError>> {
    // 同じ要素に別の本を開いても、前の本の表示は残る（SP-00）。前の本が開いたままなら、先に閉じる
    this.#closeNow();
    const view = document.createElement('foliate-view') as FoliateViewElement;
    view.style.display = 'block';
    view.style.width = '100%';
    view.style.height = '100%';
    // 先に置く。paginator は、置かれてから、画面の大きさを測る
    this.#host.append(view);
    this.#view = view;
    this.#openingView = view;
    try {
      await view.open(bookUrl);
      // renderer は、`view.open` が作る。`foliate-view` 自身の聞き手（`lastLocation` を更新する）が、すでに付いているので、
      // これから付ける聞き手は、それより後に動く（詳細設計§5.4）
      this.#listen(view);
      await view.init({ showTextStart: true });
    } catch (error) {
      // 作りかけの表示は片付ける。開けなかった理由は、呼び出し側に返す
      if (this.#view === view) this.#view = null;
      this.#discard(view);
      return err(openError(error));
    } finally {
      if (this.#openingView === view) this.#openingView = null;
    }
    // 仮実装：位置を渡されても復元せず、本文の先頭で開いたままにして、失敗として返す
    return ok({ toc: convertToc(view.book?.toc), positionRestore: restoring ? 'failed' : 'start' });
  }

  #closeNow(): void {
    const view = this.#view;
    if (view === null) return;
    this.#view = null;
    this.#discard(view);
  }

  goToCfi(cfi: Cfi): Promise<Result<void, AppError>> {
    return Promise.reject(unimplemented(`goToCfi(${cfi})`, 'M3-06b'));
  }

  goToHref(href: string): Promise<Result<void, AppError>> {
    return Promise.reject(unimplemented(`goToHref(${href})`, 'M3-06b'));
  }

  goToStart(): Promise<void> {
    return Promise.reject(unimplemented('goToStart', 'M3-06b'));
  }

  next(): Promise<void> {
    return Promise.reject(unimplemented('next', 'M3-06b'));
  }

  prev(): Promise<void> {
    return Promise.reject(unimplemented('prev', 'M3-06b'));
  }

  nextSection(): Promise<void> {
    return Promise.reject(unimplemented('nextSection', 'M3-06b'));
  }

  prevSection(): Promise<void> {
    return Promise.reject(unimplemented('prevSection', 'M3-06b'));
  }

  applySettings(): Promise<void> {
    return Promise.reject(unimplemented('applySettings', 'M3-06c'));
  }

  drawAnnotations(): Promise<AnnotationId[]> {
    return Promise.reject(unimplemented('drawAnnotations', 'M4'));
  }

  removeAnnotation(): Promise<void> {
    return Promise.reject(unimplemented('removeAnnotation', 'M4'));
  }

  sectionTexts(): AsyncIterable<SectionText> {
    throw unimplemented('sectionTexts', 'M5');
  }

  textRangeToCfi(): Promise<Result<Cfi, AppError>> {
    return Promise.reject(unimplemented('textRangeToCfi', 'M5'));
  }

  highlightSearchResult(): Promise<void> {
    return Promise.reject(unimplemented('highlightSearchResult', 'M5'));
  }

  clearSearchHighlight(): Promise<void> {
    return Promise.reject(unimplemented('clearSearchHighlight', 'M5'));
  }

  compareCfi(a: Cfi, b: Cfi): number {
    return CFI.compare(a, b);
  }

  subscribe(listener: Listener): () => void {
    const subscription: Subscription = { listener };
    this.#subscriptions.add(subscription);
    return () => {
      this.#subscriptions.delete(subscription);
    };
  }

  /**
   * 購読者に、通知を渡す。購読者が例外を投げたら、そのまま上へ出す（握りつぶさない）。
   * あえてやらなかったこと：購読者ごとに例外を受け止めて、ほかの購読者へ届け続けること。いまの購読者は、
   * 読書の窓口（ReaderService）の1つで、例外は、その不具合として、見えるようにしたい。
   */
  #emit(event: EngineEvent): void {
    for (const { listener } of [...this.#subscriptions]) listener(event);
  }

  /** 表示した `view` の通知を聞き始める。`view.open` のあと、`view.init` の前に呼ぶ。 */
  #listen(view: FoliateViewElement): void {
    view.renderer?.addEventListener('relocate', (event) => {
      this.#onRelocate(view, (event as CustomEvent<RendererRelocateDetail>).detail);
    });
    view.addEventListener('load', (event) => {
      this.#onLoad(view, (event as CustomEvent<FoliateLoadDetail>).detail);
    });
  }

  /**
   * 位置の通知。paginator の `relocate`（`reason` を持つ）を聞き、位置は、そのとき `view.lastLocation` から読む。
   * 閉じた `view` から届いたものと、仮の通知（割合が有限でない。SP-00）は、捨てる。
   */
  #onRelocate(view: FoliateViewElement, detail: RendererRelocateDetail): void {
    if (view !== this.#view) return;
    const location = view.lastLocation;
    if (!location || !isRealFraction(location.fraction)) return;
    // いま見えている範囲の、始点。利用者の操作のあとに保存する位置の規則（詳細設計§5.4「保存する位置」）
    const cfi = parseCfi(CFI.collapse(location.cfi));
    if (!cfi.ok) {
      this.#emit({ type: 'error', error: { code: 'ENGINE', detail: cfi.error.detail } });
      return;
    }
    this.#emit({
      type: 'relocate',
      relocation: {
        cfi: cfi.value,
        cause: causeOfReason(detail.reason, this.#openingView === view ? 'opening' : 'idle'),
        progress: location.fraction,
        chapterTitle: location.tocItem?.label ?? null,
        sectionIndex: location.section?.current ?? detail.index,
      },
    });
  }

  /** 章の通知。本文の文書が表示されるたびに、その文書の計算済みの `writing-mode` で、組み方向を決める（詳細設計§5.4）。 */
  #onLoad(view: FoliateViewElement, detail: FoliateLoadDetail): void {
    if (view !== this.#view) return;
    const writingMode = detail.doc.defaultView?.getComputedStyle(detail.doc.body).writingMode ?? '';
    this.#emit({
      type: 'section-change',
      section: {
        sectionIndex: detail.index,
        axis: axisOfWritingMode(writingMode),
        pageProgression: pageProgressionOf(view.book?.dir),
      },
    });
  }

  /**
   * `view` を片付ける。何度呼んでも、例外にならない。
   * 何も表示していない `view.close()` は、TypeError になる（SP-00）ので、表示しているとき（`getContents()` が空でないとき）
   * だけ呼ぶ。`close()` のあとは、`getContents()` が空になるので、二度目は呼ばない。`book.destroy()` は、`view.close()` が
   * 呼ばない（読み込み済みの資源の blob の URL を解放する）ので、別に呼ぶ。
   * 片付けの途中で例外が出ても、`<foliate-view>` は必ず入れ物から取り除く。残すと、次に開く本の表示と重なる。
   * あえてやらなかったこと：例外を握りつぶすこと。片付けの失敗は、`close` の呼び出し側に、そのまま渡す。
   */
  #discard(view: FoliateViewElement): void {
    try {
      if ((view.renderer?.getContents().length ?? 0) > 0) view.close();
      view.book?.destroy?.();
    } finally {
      view.remove();
    }
  }
}
