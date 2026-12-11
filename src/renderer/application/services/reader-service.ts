import { err, ok } from '../../../shared/result.ts';
import type { Result } from '../../../shared/result.ts';
import type { Book } from '../../../shared/types/book.ts';
import type { AppError } from '../../../shared/types/errors.ts';
import type { AnnotationId, BookId } from '../../../shared/types/ids.ts';
import type { BookUserData } from '../../../shared/types/user-data.ts';
import type { Ports } from '../ports/ports.ts';
import type {
  EngineEvent,
  EngineMove,
  EngineOpened,
  PositionRestore,
  ReaderEngine,
  Relocation,
  RenderSettings,
  SectionInfo,
  TocItem,
} from '../ports/reader-engine.ts';
import { createPositionSaver } from './position-saver.ts';
import type { PositionSaver } from './position-saver.ts';

// 読書の窓口（詳細設計§11.2。M3-07a）。本を開く・閉じる手順と、エンジンの通知を画面の状態へ運ぶ仕事を持つ。
// エンジンのインスタンスは、ここが持つ（ストアには入れない。§11.3）。
//
// あえてやらなかったこと：
// - ストア（`state/`）を直接受け取ること。`application` は `state` を import できない（D-02）。書き込み先の形
//   （`ReaderSink`）を、ここで決め、`state/reader-sink.ts` が、ストアにつなぐ。
// - 通知を、サービスの `subscribe` で UI に渡して、UI がストアにつなぐこと。UI が、ストアとサービスの両方を見る仕事が増える。
// - `open` が失敗したとき、前の本を開き直すこと。エンジン（アダプタ）が、`open` の初めに、前の本を閉じるので、戻せない。
//   代わりに、エンジンを呼ぶ前にできる失敗（蔵書にない、読書データが読めない）は、前の本を閉じる前に調べる。
// - まだ使うタスクがない通知（選択・注釈・リンク）を、先に受けること。M4・M3-13 で足す。最終閲覧日時の更新（M3-03）も同じ。
// - 位置を保存する仕事（待ち時間・書き込みの順序・失敗の扱い）を、ここに書くこと。`PositionSaver` に任せ、ここは、
//   いつ作り、いつ流し込み、いつ `flush` するか（本を開く・閉じる手順）だけを持つ。
// - 位置の保存の失敗を、`open`・`close` の結果に混ぜること。保存の失敗は、本を開く・閉じる手順の失敗ではない。
//   書き込み先（`sink.saveFailed`）で知らせ、手順は先へ進める。
// - 同じ本を開いたまま `open` し直すとき、前の本を閉じて保存したあとで、読書データを読み直すこと。読むのは、前の本を
//   閉じる前（読めなかったときに、いまの本を開いたままにするため）。画面の遷移（蔵書 → 読書）は、先に `close` するので、
//   保存したばかりの位置より古い位置で開くことは、ない。
// - `applySettings` を、`open`・`close` と同じ列に並べること。エンジン（アダプタ）が、自分の列に並べているので、
//   `open` の最中に呼んでも、`open` が終わってから当たる。ここで並べると、長い `open`（本の読み込み）の間、
//   設定の反映が止まり、呼んだ側の結果も遅れる。
// - `applySettings` の失敗を、書き込み先（`sink.failed`）へ流すこと。結果は、呼んだ側が受け取る。サービスが流すと、
//   呼んだ側の処理と二重になる。
// - `move` を、`open`・`close` と同じ列に並べること。キーの押しっぱなしの繰り返し（秒30回ほど）が、そのまま、頁めくりの
//   列になり、キーを離したあとも、頁がめくれ続ける。動いている間に来た移動は、捨てる。
// - `move` が、成功・失敗を返すこと。呼ぶのはキーを受ける側で、結果を使う場所がない。失敗は `sink.failed` で知らせる。
// - `move` の中で、本の端での「進む」の例外（#107）を守ること。それは、アダプタの仕事（差し替えたとき、二重になる）。
// - `goToHref`（M3-11b）を、`move` と同じ「動いている間に来たものは捨てる」にすること。目次の項目は、押しっぱなしで
//   溜まる操作ではなく、利用者が選んだ場所へ動かさないと、選んだことが無かったことになる。動く順序は、アダプタの列が守る
//   （同時に呼ばれた2つは、呼んだ順に動く）。
// - `goToHref` を、`open`・`close` の列に並べること（`move` と同じ理由）。開いている最中の呼び出しは、捨てる。
// - `goToHref` が、成功・失敗を返すこと。呼ぶのは目次の項目を選ぶ側で、結果を使う場所がない。失敗は `sink.failed` で知らせる。
//   移動先が本にないこと（`NOT_FOUND`）も、エンジンの失敗と同じ通知にする（壊れた目次を選んだことを、利用者に伝える）。

export interface OpenedBook {
  book: Book;
  toc: TocItem[];
  userData: BookUserData;
  /** 位置不明の注釈。注釈を描く M4 まで、空。 */
  unresolvedHighlightIds: AnnotationId[];
  /** `ReaderEngine.open` の戻り値（§5.4）を、そのまま渡す。 */
  positionRestore: PositionRestore;
}

/** ReaderService が、読書中の画面の状態を書き込む先。`state/reader-sink.ts` が、ストアにつなぐ。 */
export interface ReaderSink {
  /** 本が開いた。前の本の状態は、初期値に戻す。 */
  opened(book: Book, toc: TocItem[]): void;
  /** 本を閉じた。 */
  closed(): void;
  /** 位置の通知。`cause` に関わらず、届いたまま。 */
  relocated(position: Relocation): void;
  /** 表示中の文書の組み方向・ページ進行方向。 */
  sectionChanged(section: SectionInfo): void;
  /** エンジンの失敗の通知。 */
  failed(error: AppError): void;
  /** 保存した位置が使えず、本文の先頭で開いた（`positionRestore` が `failed`）。 */
  restoreFailed(): void;
  /** 位置の保存に失敗した。もう一度書くのは、次の位置の変更か、`flush`。 */
  saveFailed(error: AppError): void;
  /** 位置の保存に成功した。保存の失敗の知らせが残っていれば、消す。 */
  saved(): void;
}

export interface ReaderService {
  /** 本文を表示する要素（エンジンの入れ物）。UI が1回だけ置く。いつも同じ要素を返す。 */
  element(): HTMLElement;
  open(bookId: BookId): Promise<Result<OpenedBook, AppError>>;
  close(): Promise<Result<void, AppError>>;
  /** いまの設定を、エンジンへ渡す（設定や OS の外観が変わったとき）。エンジンがまだなければ、何もせず成功する。 */
  applySettings(): Promise<Result<void, AppError>>;
  /**
   * 終了時の保存依頼に応える。保留中の位置を保存して、結果を返す（失敗なら、その `AppError`）。
   * 本が開いていなければ、何もせず成功する。
   */
  flush(): Promise<Result<void, AppError>>;
  /**
   * 開いている本を、1つ動かす（キー操作から）。本が開いていない（開いている最中・閉じ始めたあとを含む）とき、
   * 前の移動が終わっていないときは、何もせずに戻る。エンジンの失敗は、書き込み先（`sink.failed`）で知らせる。
   * 例外は、呼んだ側へ返さない。
   */
  move(move: EngineMove): Promise<void>;
  /**
   * 目次の項目を選んだとき、その場所（`TocItem.href`）へ動かす（M3-11b）。本が開いていない（開いている最中・
   * 閉じ始めたあとを含む）ときは、何もせずに戻る。前の移動が終わっていなくても、捨てずに、呼んだ順に動かす。
   * 移動先が本にないとき（`NOT_FOUND`）やエンジンの失敗は、書き込み先（`sink.failed`）で知らせる。例外は、呼んだ側へ返さない。
   */
  goToHref(href: string): Promise<void>;
}

export interface ReaderServiceDeps {
  ports: Ports;
  sink: ReaderSink;
  /** エンジンへ渡す、いまの設定。本を開く前と、`applySettings()` のたびに呼ぶ。 */
  renderSettings: () => RenderSettings;
}

/** エンジンが出した例外を、`ENGINE` の失敗にする。`detail` は、ログ用（画面には出さない）。 */
function engineFailure(error: unknown): AppError {
  const kind = error instanceof Error ? error.name : 'Error';
  const message = error instanceof Error ? error.message : String(error);
  return { code: 'ENGINE', detail: `${kind}: ${message}` };
}

export function createReaderService({
  ports,
  sink,
  renderSettings,
}: ReaderServiceDeps): ReaderService {
  /** はじめて要るときに作る。 */
  let engine: ReaderEngine | null = null;
  /** いま開いている本の通知を、聞くのをやめる関数。本が開いていなければ `null`。 */
  let stopListening: (() => void) | null = null;
  /** いま開いている本の、位置の保存。本が開いていなければ `null`。 */
  let saver: PositionSaver | null = null;
  /** `open`・`close` を、呼んだ順に1つずつ動かすための列。末尾は、最後に動いた呼び出しが終わる約束。 */
  let queue: Promise<void> = Promise.resolve();
  /** 移動（`move`）が1つ動いている間は、`true`。 */
  let moving = false;

  const engineOf = (): ReaderEngine => {
    engine ??= ports.createEngine();
    return engine;
  };

  /** 失敗しても、あとの呼び出しは動く。失敗は、結果を受け取った呼び出し側に、そのまま渡る。 */
  function serialize<T>(job: () => Promise<T>): Promise<T> {
    const result = queue.then(job);
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  function forward(event: EngineEvent): void {
    switch (event.type) {
      case 'relocate':
        sink.relocated(event.relocation);
        saver?.onRelocate(event.relocation);
        break;
      case 'section-change':
        sink.sectionChanged(event.section);
        break;
      case 'error':
        sink.failed(event.error);
        break;
      default:
        // まだ使うタスクがない通知（選択・注釈・リンク）
        break;
    }
  }

  /**
   * 聞くのをやめ、保留中の位置を保存し、書き込み先に知らせ、エンジンを閉じる。
   * エンジンの例外は、失敗にして返す（片付けは済んでいる）。位置の保存の失敗は、書き込み先で知らせ、先へ進む。
   */
  async function closeNow(): Promise<Result<void, AppError>> {
    if (stopListening !== null) {
      stopListening();
      stopListening = null;
      const closing = saver;
      saver = null;
      await closing?.flush();
      sink.closed();
    }
    if (engine === null) return ok(undefined);
    try {
      await engine.close();
      return ok(undefined);
    } catch (error) {
      return err(engineFailure(error));
    }
  }

  async function openNow(bookId: BookId): Promise<Result<OpenedBook, AppError>> {
    // エンジンを呼ぶ前にできる失敗は、前の本を閉じる前に調べる（失敗しても、開いている本をそのままにする）
    const library = await ports.storage.loadLibrary();
    if (!library.ok) return library;
    const book = library.value.find((candidate) => candidate.id === bookId);
    if (book === undefined) return err({ code: 'NOT_FOUND', detail: '蔵書にない本' });
    const userData = await ports.storage.loadUserData(bookId);
    if (!userData.ok) return userData;

    const target = engineOf();
    if (stopListening !== null) {
      // 前の本の片付けの失敗は、知らせるだけにして、次の本を開く（エンジンは、`open` の初めに、残りを片付ける）
      const closed = await closeNow();
      if (!closed.ok) sink.failed(closed.error);
    }

    // 開いている最中に届く通知（章の組み方向、最初の位置）は、開けたあとに、書き込み先へ渡す
    const pending: EngineEvent[] = [];
    let live = false;
    const stop = target.subscribe((event) => {
      if (live) forward(event);
      else pending.push(event);
    });

    // 保存した位置があれば、前回の位置として渡す。検査と復元は、アダプタの仕事（§5.4「位置の復元」）
    const lastLocation = userData.value.position?.cfi;
    let opened: Result<EngineOpened, AppError>;
    try {
      // 設定は、開く前に渡す（最初の表示から、設定どおりに出る。アダプタは、開く本のために、設定を覚えている）
      await target.applySettings(renderSettings());
      opened = await target.open(
        ports.storage.bookUrl(bookId),
        lastLocation === undefined ? undefined : { lastLocation },
      );
    } catch (error) {
      stop();
      return err(engineFailure(error));
    }
    if (!opened.ok) {
      stop();
      return opened;
    }

    stopListening = stop;
    // 開いている最中の通知は、復元の通知（位置の保存の対象でない）。復元中の印をつけたまま、渡し終える
    const current = createPositionSaver({
      bookId,
      storage: ports.storage,
      clock: () => ports.clock(),
      onSaved: () => {
        sink.saved();
      },
      onFailure: (error) => {
        sink.saveFailed(error);
      },
    });
    current.setRestoring(true);
    saver = current;
    sink.opened(book, opened.value.toc);
    for (const event of pending) forward(event);
    current.setRestoring(false);
    live = true;
    if (opened.value.positionRestore === 'failed') sink.restoreFailed();
    return ok({
      book,
      toc: opened.value.toc,
      userData: userData.value,
      unresolvedHighlightIds: [],
      positionRestore: opened.value.positionRestore,
    });
  }

  async function applyNow(): Promise<Result<void, AppError>> {
    // エンジンがまだなければ、渡す先がない。作らずに、開くときの設定に任せる
    if (engine === null) return ok(undefined);
    try {
      await engine.applySettings(renderSettings());
      return ok(undefined);
    } catch (error) {
      return err(engineFailure(error));
    }
  }

  function flushNow(): Promise<Result<void, AppError>> {
    return saver === null ? Promise.resolve(ok(undefined)) : saver.flush();
  }

  async function moveNow(move: EngineMove): Promise<void> {
    // 本が開いている間（保存の仕組みがある間）だけ。開いている最中と、閉じ始めたあとは、動かさない
    if (saver === null || engine === null || moving) return;
    moving = true;
    try {
      await engine[move]();
    } catch (error) {
      sink.failed(engineFailure(error));
    } finally {
      moving = false;
    }
  }

  async function goToHrefNow(href: string): Promise<void> {
    // `move` と同じく、本が開いている間（保存の仕組みがある間）だけ。ただし、動いている印（`moving`）は、見ない
    if (saver === null || engine === null) return;
    try {
      const result = await engine.goToHref(href);
      if (!result.ok) sink.failed(result.error);
    } catch (error) {
      sink.failed(engineFailure(error));
    }
  }

  return {
    element: () => engineOf().element(),
    open: (bookId) => serialize(() => openNow(bookId)),
    close: () => serialize(closeNow),
    applySettings: applyNow,
    flush: () => serialize(flushNow),
    move: moveNow,
    goToHref: goToHrefNow,
  };
}
