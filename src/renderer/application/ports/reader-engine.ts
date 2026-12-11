// 描画エンジンのポート（詳細設計§5.4）。foliate-js は、このポートの向こう（adapters/foliate）に隠す。
// 位置の保存の規則（`Relocation.cause`）と、通知の種類の対応は、§5.4 の「通知の種類と、保存の対象」。
import type { Result } from '../../../shared/result.ts';
import type { PageProgressionDirection } from '../../../shared/types/book.ts';
import type { AppError } from '../../../shared/types/errors.ts';
import type { AnnotationId, Cfi } from '../../../shared/types/ids.ts';
import type { FontFamily, Theme } from '../../../shared/types/settings.ts';
import type { HighlightColor } from '../../../shared/types/user-data.ts';

export type WritingAxis = 'horizontal' | 'vertical';
export type EngineFlow = 'paginated' | 'scrolled';

export interface TocItem {
  label: string;
  href: string;
  children: TocItem[];
}

export interface Relocation {
  /** 保存する位置。アダプタが、§5.4「保存する位置」の規則で決める（見えている範囲の始点とは限らない）。 */
  cfi: Cfi;
  /** 位置が変わった理由。保存の対象かどうかを決める（§5.4「通知の種類と、保存の対象」、§11.2）。 */
  cause: RelocationCause;
  /** 0〜1（本全体）。 */
  progress: number;
  chapterTitle: string | null;
  sectionIndex: number;
}

export type RelocationCause =
  /** 利用者の操作（頁めくり、スクロール、next・prev）。見えている範囲の始点を保存する。 */
  | 'user'
  /** 移動（goToCfi・goToHref・目次・しおり・検索結果・本の先頭）。移動先の始点を保存する。 */
  | 'jump'
  /** 位置の復元の途中と直後。保存しない（元の位置を保つ）。 */
  | 'restore'
  /** 組み直し（文字の大きさ・画面の大きさ・表示方式の変更、章の読み込み）。保存しない。 */
  | 'layout';

export interface SectionInfo {
  sectionIndex: number;
  /** 表示中の本文文書の実効 writing-mode から判定する。 */
  axis: WritingAxis;
  pageProgression: PageProgressionDirection;
}

export interface EngineSelection {
  cfi: Cfi;
  text: string;
  /** ポップアップの位置決め用（画面座標）。 */
  rect: DOMRectReadOnly;
}

export interface RenderSettings {
  theme: Theme;
  fontFamily: FontFamily;
  fontScale: number;
  lineHeight: number;
  margin: number;
  /** 縦書きの文書ではアダプタが 'scrolled' に固定する。 */
  flow: EngineFlow;
}

/** 検索用の本文テキスト。照合はアプリ側（§10）が行う。 */
export interface SectionText {
  sectionIndex: number;
  chapterTitle: string | null;
  /** rt・rp を除いた本文の連結。 */
  text: string;
}

/** SectionText.text 上の位置。 */
export interface TextRange {
  sectionIndex: number;
  start: number;
  end: number;
}

export type EngineEvent =
  | { type: 'relocate'; relocation: Relocation }
  | { type: 'section-change'; section: SectionInfo }
  | { type: 'selection'; selection: EngineSelection | null }
  | { type: 'annotation-click'; id: AnnotationId; rect: DOMRectReadOnly }
  | { type: 'internal-link'; href: string; isFootnote: boolean }
  | { type: 'external-link'; url: string }
  | { type: 'error'; error: AppError };

/** 前回の位置を渡すときの指定（`open` の2つ目の引数）。省略すると、本文の先頭から開く。 */
export interface OpenOptions {
  /** 保存した位置。検査と復元は、アダプタが受け持つ（詳細設計§5.4「位置の復元」）。 */
  lastLocation?: Cfi;
}

/**
 * `'start'`：位置を渡さず、本文の先頭で開いた。`'restored'`：渡した位置で開いた。
 * `'failed'`：位置が使えず、本文の先頭で開いた。
 */
export type PositionRestore = 'start' | 'restored' | 'failed';

export interface EngineOpened {
  toc: TocItem[];
  /** ReaderService（詳細設計§11.2）が、そのまま OpenedBook に渡す。 */
  positionRestore: PositionRestore;
}

/** 頁めくり・章の移動の操作の名前（`ReaderEngine` の同名の4つ）。`ReaderService.move` が使う（詳細設計§11.2）。 */
export type EngineMove = 'next' | 'prev' | 'nextSection' | 'prevSection';

export interface ReaderEngine {
  /** 本文を表示する要素を返す。UI層がこれを配置する。 */
  element(): HTMLElement;
  open(bookUrl: string, options?: OpenOptions): Promise<Result<EngineOpened, AppError>>;
  close(): Promise<void>;

  /** 解決できなければ NOT_FOUND（詳細設計§5.4「移動」）。 */
  goToCfi(cfi: Cfi): Promise<Result<void, AppError>>;
  goToHref(href: string): Promise<Result<void, AppError>>;
  goToStart(): Promise<void>;
  next(): Promise<void>;
  prev(): Promise<void>;
  nextSection(): Promise<void>;
  prevSection(): Promise<void>;

  applySettings(settings: RenderSettings): Promise<void>;

  /** 注釈を描画する。解決できなかった注釈のIDを返す（位置不明）。 */
  drawAnnotations(
    items: { id: AnnotationId; cfi: Cfi; color: HighlightColor }[],
  ): Promise<AnnotationId[]>;
  removeAnnotation(id: AnnotationId): Promise<void>;

  /** 検索用：本文テキストを章ごとに順に返す。signal で中止できる。 */
  sectionTexts(signal: AbortSignal): AsyncIterable<SectionText>;
  /** 検索用：テキスト上の範囲を CFI に変える。 */
  textRangeToCfi(range: TextRange): Promise<Result<Cfi, AppError>>;
  highlightSearchResult(cfi: Cfi): Promise<void>;
  clearSearchHighlight(): Promise<void>;

  /** 範囲CFIの並び順（文書順）を比較する。負・0・正を返す。 */
  compareCfi(a: Cfi, b: Cfi): number;

  subscribe(listener: (event: EngineEvent) => void): () => void;
}
