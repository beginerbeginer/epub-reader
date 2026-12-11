import { ok } from '../../../shared/result.ts';
import type { Result } from '../../../shared/result.ts';
import type { AppError } from '../../../shared/types/errors.ts';
import type { AnnotationId, Cfi } from '../../../shared/types/ids.ts';
import type {
  EngineEvent,
  EngineOpened,
  OpenOptions,
  PositionRestore,
  ReaderEngine,
  RenderSettings,
  SectionText,
  TocItem,
} from '../../application/ports/reader-engine.ts';

// 偽エンジン（詳細設計§11.2。M3-07a）。アプリケーション層の単体試験が、エンジンの代わりに使う作り物。
// 呼ばれた操作を記録し、通知は、試験が好きな時機に出す。foliate-js も DOM も使わない。
//
// あえてやらなかったこと：
// - 使わない操作（注釈・検索・CFI の比較）を、何もしないで成功させること。作り忘れに気づけない。アダプタと同じく、
//   呼ばれたら例外にして、必要になったタスクで足す。
// - `element()` が、DOM で要素を作ること。単体試験は Node 環境で、DOM を置かない。要素が要る試験は、実際のアダプタを
//   使う UI 試験の仕事。

/** 呼ばれた操作。呼ばれた順に、`FakeEngine.calls` に残る。 */
export type FakeEngineCall =
  | { name: 'open'; bookUrl: string; options: OpenOptions | undefined }
  | { name: 'goToCfi'; cfi: Cfi }
  | { name: 'goToHref'; href: string }
  | { name: 'applySettings'; settings: RenderSettings }
  | { name: 'close' | 'goToStart' | 'next' | 'prev' | 'nextSection' | 'prevSection' };

export interface FakeEngineOptions {
  /** `element()` が返す要素。渡されなければ、`element()` は例外。 */
  element?: HTMLElement;
  /** `open` が成功で返す目次。既定は空。 */
  toc?: TocItem[];
  /** `open` が成功で返す、位置の復元の結果。既定は `'start'`。 */
  positionRestore?: PositionRestore;
  /** `open` の結果を、試験が決める（失敗を返す、終わる時機を決めるなど）。渡すと、`toc`・`positionRestore` は使わない。 */
  onOpen?: (bookUrl: string, options?: OpenOptions) => Promise<Result<EngineOpened, AppError>>;
  /** `close` の中身を、試験が決める（例外を出す、終わる時機を決めるなど）。 */
  onClose?: () => Promise<void>;
  /** `applySettings` の中身を、試験が決める（例外を出す、終わる時機を決めるなど）。呼ばれたことは、これに関わらず記録する。 */
  onApplySettings?: (settings: RenderSettings) => Promise<void>;
}

type Listener = (event: EngineEvent) => void;

/** 購読の1件。同じ関数を2回購読しても、片方の解除が、もう片方を巻き込まないように、1件ずつ別のものにする。 */
interface Subscription {
  readonly listener: Listener;
}

function unsupported(name: string): Error {
  return new Error(
    `FakeEngine.${name} は、まだ使うタスクがない（必要になったときに、偽エンジンに足す）`,
  );
}

export class FakeEngine implements ReaderEngine {
  /** 呼ばれた操作。呼ばれた順。 */
  readonly calls: FakeEngineCall[] = [];
  readonly #options: FakeEngineOptions;
  readonly #subscriptions = new Set<Subscription>();

  constructor(options: FakeEngineOptions = {}) {
    this.#options = options;
  }

  /** いま聞いている購読者の数。 */
  get subscriberCount(): number {
    return this.#subscriptions.size;
  }

  /**
   * 購読者へ、通知を、登録した順に、その場で届ける。配っている最中に、購読が解除されても、その回は、
   * 配り始めたときに登録していた全員に届く。
   */
  emit(event: EngineEvent): void {
    for (const subscription of [...this.#subscriptions]) subscription.listener(event);
  }

  element(): HTMLElement {
    const { element } = this.#options;
    if (element === undefined) {
      throw new Error(
        'FakeEngine.element：要素が渡されていない（単体試験は DOM を持たない。FakeEngineOptions.element）',
      );
    }
    return element;
  }

  open(bookUrl: string, options?: OpenOptions): Promise<Result<EngineOpened, AppError>> {
    this.calls.push({ name: 'open', bookUrl, options });
    const { onOpen, toc, positionRestore } = this.#options;
    if (onOpen !== undefined) return onOpen(bookUrl, options);
    return Promise.resolve(ok({ toc: toc ?? [], positionRestore: positionRestore ?? 'start' }));
  }

  close(): Promise<void> {
    this.calls.push({ name: 'close' });
    return this.#options.onClose?.() ?? Promise.resolve();
  }

  goToCfi(cfi: Cfi): Promise<Result<void, AppError>> {
    this.calls.push({ name: 'goToCfi', cfi });
    return Promise.resolve(ok(undefined));
  }

  goToHref(href: string): Promise<Result<void, AppError>> {
    this.calls.push({ name: 'goToHref', href });
    return Promise.resolve(ok(undefined));
  }

  goToStart(): Promise<void> {
    this.calls.push({ name: 'goToStart' });
    return Promise.resolve();
  }

  next(): Promise<void> {
    this.calls.push({ name: 'next' });
    return Promise.resolve();
  }

  prev(): Promise<void> {
    this.calls.push({ name: 'prev' });
    return Promise.resolve();
  }

  nextSection(): Promise<void> {
    this.calls.push({ name: 'nextSection' });
    return Promise.resolve();
  }

  prevSection(): Promise<void> {
    this.calls.push({ name: 'prevSection' });
    return Promise.resolve();
  }

  applySettings(settings: RenderSettings): Promise<void> {
    this.calls.push({ name: 'applySettings', settings });
    return this.#options.onApplySettings?.(settings) ?? Promise.resolve();
  }

  subscribe(listener: Listener): () => void {
    const subscription: Subscription = { listener };
    this.#subscriptions.add(subscription);
    return () => {
      this.#subscriptions.delete(subscription);
    };
  }

  drawAnnotations(): Promise<AnnotationId[]> {
    return Promise.reject(unsupported('drawAnnotations'));
  }

  removeAnnotation(): Promise<void> {
    return Promise.reject(unsupported('removeAnnotation'));
  }

  sectionTexts(): AsyncIterable<SectionText> {
    throw unsupported('sectionTexts');
  }

  textRangeToCfi(): Promise<Result<Cfi, AppError>> {
    return Promise.reject(unsupported('textRangeToCfi'));
  }

  highlightSearchResult(): Promise<void> {
    return Promise.reject(unsupported('highlightSearchResult'));
  }

  clearSearchHighlight(): Promise<void> {
    return Promise.reject(unsupported('clearSearchHighlight'));
  }

  compareCfi(): number {
    throw unsupported('compareCfi');
  }
}
