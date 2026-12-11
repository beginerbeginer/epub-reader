import * as CFI from '../../../../vendor/foliate-js/epubcfi.js';
// view.js を読み込むと、<foliate-view> が登録される。本を開くときの失敗の種類（例外のクラス）も、ここから使う。
import {
  NotFoundError,
  ResponseError,
  UnsupportedTypeError,
} from '../../../../vendor/foliate-js/view.js';
import { DEFAULT_SETTINGS } from '../../../shared/constants.ts';
import { err, ok } from '../../../shared/result.ts';
import type { Result } from '../../../shared/result.ts';
import type { AppError } from '../../../shared/types/errors.ts';
import { parseCfi } from '../../../shared/types/ids.ts';
import type { AnnotationId, Cfi } from '../../../shared/types/ids.ts';
import type {
  EngineEvent,
  EngineFlow,
  EngineOpened,
  OpenOptions,
  PositionRestore,
  ReaderEngine,
  RelocationCause,
  RenderSettings,
  SectionText,
  WritingAxis,
} from '../../application/ports/reader-engine.ts';
import { buildBookStyles } from './book-styles.ts';
import { createChapterTitles } from './chapter-titles.ts';
import type { ChapterTitles } from './chapter-titles.ts';
import {
  axisOfWritingMode,
  causeOfReason,
  convertToc,
  isRealFraction,
  pageProgressionOf,
} from './convert.ts';
import type { RelocateContext } from './convert.ts';
import type {
  FoliateContent,
  FoliateLoadDetail,
  FoliateLocation,
  FoliateRenderer,
  FoliateResolved,
  FoliateViewElement,
  RendererRelocateDetail,
} from './foliate-types.ts';
import { forwardKeydown } from './key-forward.ts';
import { readThemeTokens } from './theme-tokens.ts';
import { turnWouldJam } from './turn-guard.ts';
import type { TurnDirection } from './turn-guard.ts';

// ReaderEngine の、foliate-js による実装（詳細設計§5.4、docs/spikes/SP-00.md「ReaderEngine と foliate-js の対応」）。
// foliate-js を import してよいのは、このフォルダだけ（CLAUDE.md 5）。
//
// このファイルが受け持つのは、入れ物・開く・閉じる・購読・位置の通知・章の通知（M3-06a）と、移動・位置の復元・操作の順序
// （M3-06b）、本文の色・文字の大きさ・行間・余白（M3-06c-1）、表示方式（flow）と縦書きのスクロール固定（M3-06c-2）、
// 章名の決めかた（M3-06f。決める部品は chapter-titles.ts）、本の端での頁めくりの防御（#107。見分ける部品は turn-guard.ts）、
// 本の中で押されたキーの転送（M3-10e。部品は key-forward.ts）。
// 本文の安全（06d）は、続く子のイシューで足す。それまでは、呼ぶと例外を投げる。注釈と検索（R2・R3）も同じ。黙って何もしない
// 実装にすると、作り忘れに気づけない。

type Listener = (event: EngineEvent) => void;

/** 購読の1件。同じ関数を2回購読しても、片方の解除が、もう片方を巻き込まないように、1件ずつ別のものにする。 */
interface Subscription {
  readonly listener: Listener;
}

/** 位置の通知に使える位置。仮の通知（割合が有限でない）は、これにならない。 */
type RealLocation = FoliateLocation & { fraction: number };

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

function notFound(detail: string): AppError {
  return { code: 'NOT_FOUND', detail };
}

/** いま表示している章。何も表示していない（閉じたあと、読み込みに失敗したあと）ときは、空。 */
function displayedContents(view: FoliateViewElement): readonly FoliateContent[] {
  return view.renderer?.getContents() ?? [];
}

/**
 * 頁めくりを foliate-js へ渡すと、スクロール表示の本の端で、例外になり、そのあとの移動が止まるか（#107。見分けは turn-guard.ts）。
 * 描画部がまだ無いときは、偽（そのときの扱いは foliate-js に任せる）。
 */
function isJam(view: FoliateViewElement, direction: TurnDirection): boolean {
  return view.renderer !== undefined && turnWouldJam(view.renderer, direction);
}

/**
 * 表示した文書の組み方向。文書の窓の、計算済みの `writing-mode`（`<body>` の値。書籍の CSS が効いたあと）で決める。
 * 文書が窓から外れていて、値が読めないときは、横書き。
 */
function axisOfDocument(doc: Document): WritingAxis {
  return axisOfWritingMode(doc.defaultView?.getComputedStyle(doc.body).writingMode ?? '');
}

/**
 * 描画部（paginator）が、いま使っている表示方式。paginator は、`flow` の属性が `scrolled` のときだけスクロール表示で、
 * それ以外（属性が無いときも）は、頁をめくる表示。
 */
function currentFlow(renderer: FoliateRenderer): EngineFlow {
  return renderer.getAttribute('flow') === 'scrolled' ? 'scrolled' : 'paginated';
}

/** 解いた移動先の章が、表示されているなら、その章。 */
function displayedChapter(
  view: FoliateViewElement,
  resolved: FoliateResolved,
): FoliateContent | undefined {
  return displayedContents(view).find((content) => content.index === resolved.index);
}

/** 移動先が、本の中の章を指しているか。EPUB は、spine にない章や資源を `-1` にする（章の数を超える番号にはならない）。 */
function isInBook(resolved: FoliateResolved | null | undefined): resolved is FoliateResolved {
  return resolved !== null && resolved !== undefined && resolved.index >= 0;
}

/** 通知に使える位置を、`view.lastLocation` から読む。仮の通知（割合が有限でない。SP-00）のときは、`null`。 */
function realLocation(view: FoliateViewElement): RealLocation | null {
  const location = view.lastLocation;
  if (!location || !isRealFraction(location.fraction)) return null;
  return { ...location, fraction: location.fraction };
}

// `anchor` が返す値の見分け。本文は iframe の中にあり、そこで作られた値は、こちらの窓口の `Range`・`Element` では
// ないので、`instanceof` では見分けられない。持っているものを見て決める。
function isRange(value: unknown): value is Range {
  return (
    typeof value === 'object' &&
    value !== null &&
    'startContainer' in value &&
    'startOffset' in value
  );
}

function isElement(value: unknown): value is Element {
  return typeof value === 'object' && value !== null && 'nodeType' in value && value.nodeType === 1;
}

/** 文書の中の、移動先の始まり。 */
interface Destination {
  /** 移動先の始まりに、折りたたんだ範囲。 */
  readonly range: Range;
  /**
   * 移動先の節点が、文書にあったか。`href` の `#id` の要素が、文書に無いときだけ `false`（範囲は、本文の始まり）。
   * 章の番号だけの移動や、`#` のない `href`（章の先頭）は、`true`。
   */
  readonly found: boolean;
}

/**
 * 解いた移動先 `anchor` を、表示した文書 `doc` に当てて、移動先の始まりを決める（詳細設計§5.4「移動の通知」）。
 * 範囲なら、その始まり。要素なら、その要素の始まり。ほかは、本文の始まり。
 *
 * あえてやらなかったこと：`anchor(doc)` の例外を受け止めること。同じ呼び出しが、`view.goTo` の中で、すでに成功している
 * （失敗していれば、`view.goTo` が握って、ここへ来ない）。同じ文書への、同じ呼び出しなので、ここで初めて失敗することはない。
 */
function destinationOf(doc: Document, anchor: FoliateResolved['anchor']): Destination {
  const range = doc.createRange();
  range.setStart(doc.body, 0);
  range.collapse(true);
  if (anchor === undefined) return { range, found: true };
  const target = anchor(doc);
  if (isRange(target)) {
    range.setStart(target.startContainer, target.startOffset);
    range.collapse(true);
  } else if (isElement(target)) {
    range.setStart(target, 0);
    range.collapse(true);
  }
  return { range, found: target !== null && target !== undefined };
}

export class FoliateEngine implements ReaderEngine {
  /** 本を開くたびに、この中へ、新しい `<foliate-view>` を作る。UI層は、これを1回だけ置く。 */
  readonly #host: HTMLElement;
  readonly #subscriptions = new Set<Subscription>();
  /** いま表示している（または、開いている最中の）`<foliate-view>`。閉じると `null`。 */
  #view: FoliateViewElement | null = null;
  /**
   * 章名を決める道具（詳細設計§5.4「章名」）。本（`<foliate-view>`）ごとに作り、その `view` に結びつけて持つ。閉じた本の道具は、
   * `view` が捨てられれば、ともに捨てられる（閉じたあとに、前の本の目次が残らない）。目次を引く道具が足りない本には、無い。
   */
  readonly #titles = new WeakMap<FoliateViewElement, ChapterTitles>();
  /** キーの転送を付けた、本の文書。同じ文書に、重ねて付けない（`load` が重ねて届いても、キーは1回だけ届く）。 */
  readonly #keyDocs = new WeakSet<Document>();
  /**
   * いま動いている操作。位置の通知の `cause` を決める手がかり（`causeOfReason`）。操作は、1つずつ動く（`#serialize`）ので、
   * 1つだけ持てばよい。本を開く操作と、頁めくり・章の移動の操作だけが、これを変える。移動（`goTo*`）は、変えない（`idle`）。
   */
  #context: RelocateContext = 'idle';
  /** `open`・`close`・移動を、呼んだ順に1つずつ動かすための列。末尾は、いま動いているか、最後に動いた呼び出しが終わる約束。 */
  #queue: Promise<void> = Promise.resolve();
  /**
   * 本文の見た目の設定（`applySettings`）。覚えておき、本を開くたびに当てる。本を閉じても、残す（次に開く本にも、同じ設定を
   * 当てる）。まだ渡されていないときは `null`（書籍の見た目のまま）。
   */
  #settings: RenderSettings | null = null;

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
    return this.#serialize(() => this.#open(bookUrl, options?.lastLocation));
  }

  close(): Promise<void> {
    return this.#serialize(() => {
      this.#closeNow();
      return Promise.resolve();
    });
  }

  /**
   * `open`・`close`・移動（`goToCfi`・`goToHref`・`goToStart`・`next`・`prev`・`nextSection`・`prevSection`）は、呼んだ順に、
   * 1つずつ動かす。待たずに続けて呼ばれても、2つの `<foliate-view>` が入れ物に重ならず、`open` の途中で呼ばれた `close` が、
   * 作りかけの表示を片付けたあとに、`open` が片付いた表示へ読み込みを続けることも起きない。移動も、前の頁めくりの最中に呼ぶと、
   * foliate-js が、黙って捨てる（頁をめくっているあいだは、移動を受け付けない）ので、前の操作が終わってから動かす。
   * あえてやらなかったこと：あとの呼び出しが、前の `open` を取り消すこと。foliate-js の読み込みは途中で止められないので、
   * 取り消しても、読み込み中の本の片付けは、その `open` が終わるまで待つしかない。頁めくりが動いているあいだの呼び出しを
   * 捨てること。利用者の操作は、捨てずに、順に効かせたほうが、押した回数と動いた回数が合う。重ねて呼ばないのは、呼ぶ側
   * （読書の窓口と UI）の仕事だが、アダプタも、重ねて呼ばれたときに壊れない形にしておく。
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

  async #open(
    bookUrl: string,
    lastLocation: Cfi | undefined,
  ): Promise<Result<EngineOpened, AppError>> {
    // 同じ要素に別の本を開いても、前の本の表示は残る（SP-00）。前の本が開いたままなら、先に閉じる
    this.#closeNow();
    const view = document.createElement('foliate-view') as FoliateViewElement;
    view.style.display = 'block';
    view.style.width = '100%';
    view.style.height = '100%';
    // 先に置く。paginator は、置かれてから、画面の大きさを測る
    this.#host.append(view);
    this.#view = view;
    this.#context = 'opening';
    let failure: AppError;
    try {
      await view.open(bookUrl);
      // 章名の道具は、最初の位置の通知（`view.init` が起こす）より前に作る
      const titles = await createChapterTitles(view.book);
      if (titles !== null) this.#titles.set(view, titles);
      // renderer は、`view.open` が作る。`foliate-view` 自身の聞き手（`lastLocation` を更新する）が、すでに付いているので、
      // これから付ける聞き手は、それより後に動く（詳細設計§5.4）
      this.#listen(view);
      // 最初の表示から、設定どおりに出す。章の文書ができる前に渡しておけば、paginator が、最初の章にも当てる。表示方式も同じ
      // （まだ文書が無いので、組み直しは起きない）。最初の章が縦書きなら、その章の `load` の次のフレームで、合わせ直す
      this.#applyStyles(view);
      this.#applyFlow(view);
      const positionRestore = await this.#show(view, lastLocation);
      // 章の読み込みに失敗すると、foliate-js は、例外にせず、何も表示しないまま終わることがある（`view.goTo` は失敗を握る）
      if (displayedContents(view).length > 0) {
        return ok({ toc: convertToc(view.book?.toc), positionRestore });
      }
      failure = { code: 'ENGINE', detail: '本文が表示されなかった' };
    } catch (error) {
      failure = openError(error);
    } finally {
      this.#context = 'idle';
    }
    // 作りかけの表示は片付ける。開けなかった理由は、呼び出し側に返す
    if (this.#view === view) this.#view = null;
    this.#discard(view);
    return err(failure);
  }

  /**
   * 開いた本の、最初の表示を決める。位置を渡されなければ、本文の先頭（`positionRestore`：`start`）。
   * 渡されたら、検査してから復元する（詳細設計§5.4「位置の復元」）。使えない位置は、本文の先頭を表示して、`failed`。
   *
   * 保存した位置を、検査せずに `view.init` へ渡さない（SP-02 ⑤）。章が見つからない位置を渡すと、何も表示されないまま、
   * 見ていない位置が履歴に入る。位置が解けない場合は、`view.init` が、頁をめくる処理（`next`）へ進んでしまう。
   * あえてやらなかったこと：復元の失敗を `ENGINE` のエラーにすること。本は開け、先頭から読める。位置が使えなかったことは、
   * `failed` で呼ぶ側に伝える。例外の中身を、呼ぶ側へ渡すこと。章の読み込みの失敗も、道筋の失敗も、利用者には「位置が
   * 使えなかった」だけで、区別しても、次にする手当てが変わらない。復元の終わりを、時間や `view.init` の完了で区切ること
   * （復元に属する通知は、操作〔`#context`〕で決める）。
   */
  async #show(view: FoliateViewElement, lastLocation: Cfi | undefined): Promise<PositionRestore> {
    if (lastLocation === undefined) {
      await view.init({ showTextStart: true });
      return 'start';
    }
    if (isInBook(view.resolveNavigation(lastLocation))) {
      try {
        await view.init({ lastLocation });
        return 'restored';
      } catch {
        // 章の読み込みか、章の中の道筋が、失敗した。下で、本文の先頭を表示する
      }
    }
    await view.goToTextStart();
    return 'failed';
  }

  #closeNow(): void {
    const view = this.#view;
    if (view === null) return;
    this.#view = null;
    this.#discard(view);
  }

  goToCfi(cfi: Cfi): Promise<Result<void, AppError>> {
    return this.#serialize(() => this.#goTo(cfi));
  }

  goToHref(href: string): Promise<Result<void, AppError>> {
    return this.#serialize(() => this.#goTo(href));
  }

  /**
   * 移動先（CFI・`href`）へ移る。移動できなかったときは、表示を動かさずに（または、章の先頭のままで）`NOT_FOUND`。
   * `jump` の通知は、成功したときだけ出す（詳細設計§5.4「移動」「移動の通知」）。
   *
   * 失敗の見分けは、4つある。①`view.resolveNavigation` が解けない・章が本にない（動かす前に断る）。②`view.goTo` が
   * 何も返さない（移動先の道筋が壊れている。foliate-js は、失敗を握る）。③返っても、移動先の章が表示されていない（章の
   * 読み込みに失敗した）。④表示した文書に、移動先の節点がない（`href` の `#id` が、文書にない。章の先頭が表示されている）。
   * あえてやらなかったこと：失敗したときに、元の位置へ戻すこと。壊れた位置への移動は、保存した位置が壊れているときに
   * 起きる。章の先頭が表示されても、保存済みの位置は、通知が出ない（出ても `layout`）ので、書き換わらない。
   */
  async #goTo(target: string): Promise<Result<void, AppError>> {
    const view = this.#view;
    if (view === null) return err(notFound('本が開かれていない'));
    if (!isInBook(view.resolveNavigation(target))) return err(notFound('移動先が、本にない'));
    const arrived = await view.goTo(target);
    if (arrived === undefined) return err(notFound('移動先へ移れなかった'));
    const chapter = displayedChapter(view, arrived);
    if (chapter === undefined) return err(notFound('移動先の章が、表示されなかった'));
    const destination = destinationOf(chapter.doc, arrived.anchor);
    if (!destination.found) return err(notFound('移動先の節点が、章の中にない'));
    this.#emitJump(view, arrived.index, destination.range);
    return ok(undefined);
  }

  goToStart(): Promise<void> {
    return this.#serialize(async () => {
      const view = this.#view;
      // 本を閉じる途中に、キーの押下が届いても、例外にしない
      if (view === null) return;
      const arrived = await view.goToTextStart();
      const chapter = arrived === undefined ? undefined : displayedChapter(view, arrived);
      if (arrived === undefined || chapter === undefined) {
        // 戻り値に、失敗を表す場所がない。通知で知らせる
        this.#emit({
          type: 'error',
          error: { code: 'ENGINE', detail: '本文の先頭へ移れなかった' },
        });
        return;
      }
      // 移動先の節点が無くても、失敗にはしない。章の先頭を、移動先の始点にする
      this.#emitJump(view, arrived.index, destinationOf(chapter.doc, arrived.anchor).range);
    });
  }

  next(): Promise<void> {
    return this.#turn((view) => (isJam(view, 'next') ? Promise.resolve() : view.next()));
  }

  prev(): Promise<void> {
    return this.#turn((view) => (isJam(view, 'prev') ? Promise.resolve() : view.prev()));
  }

  nextSection(): Promise<void> {
    return this.#turn((view) => view.renderer?.nextSection() ?? Promise.resolve());
  }

  prevSection(): Promise<void> {
    return this.#turn((view) => view.renderer?.prevSection() ?? Promise.resolve());
  }

  /**
   * 頁めくり・章の移動。動いているあいだの通知は、利用者の操作（`user`）として届ける（`causeOfReason`）。
   * 本が開いていないとき（閉じる途中を含む）は、何もしない。
   * 本の端での `next`・`prev`（スクロール表示で、foliate-js が例外を出して、移動が止まる呼び出し）は、foliate-js へ渡さず、
   * 何もしない（#107。`next`・`prev` が、呼ぶ前に、`isJam` で見分ける）。章の移動（`nextSection`・`prevSection`）は、端で、
   * foliate-js が何もしないので、見分けない。
   */
  #turn(step: (view: FoliateViewElement) => Promise<void>): Promise<void> {
    return this.#serialize(async () => {
      const view = this.#view;
      if (view === null) return;
      this.#context = 'turning';
      try {
        await step(view);
      } finally {
        this.#context = 'idle';
      }
    });
  }

  /**
   * 本文の見た目の設定を、覚え、開いている本があれば、すぐ当てる（詳細設計§5.4「applySettings」）。本文の色・文字・行間・
   * 余白（M3-06c-1）は CSS で、表示方式（`flow`。M3-06c-2）は描画部の属性で当てる。`open`・`close`・移動と同じ列に並べるので、
   * `open` の最中に呼ばれても、`open` が終わってから当たる。
   * あえてやらなかったこと：本が開いていないときに、例外にすること。覚えて、次に開く本に当てる。
   */
  applySettings(settings: RenderSettings): Promise<void> {
    return this.#serialize(() => {
      this.#settings = settings;
      const view = this.#view;
      if (view !== null) {
        this.#applyStyles(view);
        this.#applyFlow(view);
      }
      return Promise.resolve();
    });
  }

  /**
   * 覚えている設定から本文の CSS を組み立て、`view` に当てる。色と文字の変数が読めなかったときは、それらを足さず
   * （大きさ・行間・余白は、そのまま当てる）、`ENGINE` の `error` を知らせる。
   * あえてやらなかったこと：読めなかったときに、例外にすること。本は読めるので、読書を止めない。
   */
  #applyStyles(view: FoliateViewElement): void {
    const settings = this.#settings;
    const renderer = view.renderer;
    if (settings === null || renderer === undefined) return;
    const tokens = readThemeTokens(this.#host, settings.theme);
    if (tokens === null) {
      this.#emit({
        type: 'error',
        error: { code: 'ENGINE', detail: 'テーマの変数が読めなかった' },
      });
    }
    renderer.setStyles(buildBookStyles(settings, tokens));
  }

  /**
   * 組み方向 `axis` の文書に当てる表示方式（詳細設計§5.4「表示方式」）。縦書きは、設定に依らず `scrolled`。横書きは、設定の
   * `flow`（まだ渡されていないときは、既定値）。
   * あえてやらなかったこと：縦書きのために、利用者の保存した `flow` を書き換えること。アダプタは、設定を読むだけ。縦書きを、
   * 頁をめくる表示のまま開くこと（頁が縦に並び、進むと本文が上へ動く。SP-01）。
   */
  #flowFor(axis: WritingAxis): EngineFlow {
    if (axis === 'vertical') return 'scrolled';
    return this.#settings?.flow ?? DEFAULT_SETTINGS.horizontalFlow;
  }

  /**
   * いま表示している文書の組み方向に合わせて、表示方式を当てる。何も表示していないとき（本を開く最中。章の読み込みに失敗した
   * あと）は、横書きの値を当てる。呼ぶのは、`load` のハンドラの外だけ（`load` の中で当てると、縦書きの章が壊れる。SP-01）。
   */
  #applyFlow(view: FoliateViewElement): void {
    const [content] = displayedContents(view);
    const axis = content === undefined ? 'horizontal' : axisOfDocument(content.doc);
    this.#setFlow(view, this.#flowFor(axis));
  }

  /** 描画部の `flow` 属性を書く。いま使っている値と同じなら、書かない（同じ値でも、属性を書くと、組み直しが走る）。 */
  #setFlow(view: FoliateViewElement, flow: EngineFlow): void {
    const renderer = view.renderer;
    if (renderer === undefined || currentFlow(renderer) === flow) return;
    renderer.setAttribute('flow', flow);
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
   * 保存する位置は、いま見えている範囲の始点（詳細設計§5.4「保存する位置」）。章名は、その始点にある目次の項目の名前
   * （同「章名」）。
   */
  #onRelocate(view: FoliateViewElement, detail: RendererRelocateDetail): void {
    if (view !== this.#view) return;
    const location = realLocation(view);
    if (location === null) return;
    this.#publish(
      location,
      CFI.collapse(location.cfi),
      causeOfReason(detail.reason, this.#context),
      detail.index,
      this.#chapterTitle(view, detail.index, detail.range),
    );
  }

  /**
   * 移動が終わったあとの通知（`jump`）。移動先の始点（`destination`）を、保存する位置にする。進捗・章の番号は、移動が
   * 終わったあとの `view.lastLocation` から読む。章名は、移動先の始点で決める（詳細設計§5.4「章名」）。仮の通知のときは、
   * 出さない。
   * あえてやらなかったこと：`view.lastLocation.cfi`（見えている範囲）を、そのまま保存すること。移動の最中の `navigation` を
   * `jump` にすること（`causeOfReason`）。`view.lastLocation` の章名を使うこと（見えている範囲の終わりで決まるので、
   * 移動先の章の先頭の頁に、節の見出しが入ると、節の名前になる。#152）。
   */
  #emitJump(view: FoliateViewElement, index: number, destination: Range): void {
    const location = realLocation(view);
    if (location === null) return;
    this.#publish(
      location,
      view.getCFI(index, destination),
      'jump',
      index,
      this.#chapterTitle(view, index, destination),
    );
  }

  /** 章 `index` の中の、`position` の始点にある、目次の項目の名前（詳細設計§5.4「章名」）。決められないときは `null`。 */
  #chapterTitle(
    view: FoliateViewElement,
    index: number,
    position: Range | undefined,
  ): string | null {
    return this.#titles.get(view)?.titleAt(index, position) ?? null;
  }

  /** 位置の通知を出す。`cfi` が検査に通らないときは、通知の代わりに、`ENGINE` の `error` を出す。 */
  #publish(
    location: RealLocation,
    cfiText: string,
    cause: RelocationCause,
    fallbackIndex: number,
    chapterTitle: string | null,
  ): void {
    const cfi = parseCfi(cfiText);
    if (!cfi.ok) {
      this.#emit({ type: 'error', error: { code: 'ENGINE', detail: cfi.error.detail } });
      return;
    }
    this.#emit({
      type: 'relocate',
      relocation: {
        cfi: cfi.value,
        cause,
        progress: location.fraction,
        chapterTitle,
        sectionIndex: location.section?.current ?? fallbackIndex,
      },
    });
  }

  /**
   * 章の通知と、表示方式の合わせ直し。本文の文書が表示されるたびに、その文書の計算済みの `writing-mode` で、組み方向を決め
   * （詳細設計§5.4）、通知して、表示方式を、その組み方向に合わせる。
   *
   * 表示方式は、ここでは書かず、次のフレームで書く。`load` のハンドラの中で書くと、縦書きの章の、スクロールできる幅が小さく
   * なり、本文の大半に届かなくなる（SP-01）。次のフレームの時点で、その文書が、表示から外れていたら（章を続けて移したとき。
   * 本が閉じたあとも、表示している文書は無い）、触らない。あとの文書の `load` が、自分で合わせる。
   * あえてやらなかったこと：次のフレームで、本が閉じたか（`this.#view` が変わったか）を、別に確かめること（閉じた本は、
   * 表示している文書が無いので、上の確認で足りる）。本文の `window` の `requestAnimationFrame`・`setTimeout` で待つこと
   * （M3-06d のパッチで、本文の iframe の `sandbox` から `allow-scripts` を外すと、動かなくなる。アプリの `window` のものを使う）。
   */
  #onLoad(view: FoliateViewElement, detail: FoliateLoadDetail): void {
    if (view !== this.#view) return;
    this.#forwardKeys(detail.doc);
    const axis = axisOfDocument(detail.doc);
    this.#emit({
      type: 'section-change',
      section: {
        sectionIndex: detail.index,
        axis,
        pageProgression: pageProgressionOf(view.book?.dir),
      },
    });
    requestAnimationFrame(() => {
      if (!displayedContents(view).some((content) => content.doc === detail.doc)) return;
      this.#setFlow(view, this.#flowFor(axis));
    });
  }

  /**
   * 本の文書（iframe）の `keydown` を、入れ物へ転送し始める（詳細設計§5.4「本の中で押されたキー」）。本の文書にフォーカスが
   * あるとき、キーは、ホストの文書へは届かない。文書ごとに1回だけ付け、受けるのをやめる処理は持たない（文書といっしょに
   * 無くなる）。ホストの文書そのものを渡す作り物の `load`（試験）には、付けない（転送先が、同じ文書になり、転送が止まらなくなる）。
   * あえてやらなかったこと：閉じるときに、聞き手を外すこと。文書は、`view` が取り除かれるとき、ともに捨てられる。
   */
  #forwardKeys(doc: Document): void {
    if (doc === this.#host.ownerDocument || this.#keyDocs.has(doc)) return;
    this.#keyDocs.add(doc);
    doc.addEventListener('keydown', (event) => {
      forwardKeydown(event, this.#host);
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
      if (displayedContents(view).length > 0) view.close();
      view.book?.destroy?.();
    } finally {
      view.remove();
    }
  }
}
