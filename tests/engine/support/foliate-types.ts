// SP-00（tests/engine/sp00-foliate-api.spec.ts）が、ブラウザの中で使う foliate-js の型と、試験の補助の型。
// foliate-js は型の定義を持たない JavaScript なので、試験が実際に呼ぶものだけを、固定したコミットの
// ソースを読んで書いた。実行時には何も残らない（import type で読む）。
//
// あえてやらなかったこと：
// - foliate-js の全体を型にしない。使わないものまで書くと、ソースとの食い違いを見張る範囲が広がる。
//   使うものの食い違いは、試験が実際に呼んで見つける。
// - 型を `any` で済ませない。ESLint の no-unsafe-* が通らないうえ、ブラウザの中の呼び出しの
//   引数の間違いを、実行するまで気づけない。
// - 型の定義を、アプリの本体（src/renderer/adapters/foliate/）と共有しない。あちらは、SP-00 の結果を
//   読んで、ReaderEngine に必要な分だけを、あとで自分の型として書く。

/** 目次の項目。href は、本の中のパス（ZIPの項目名）で表す。 */
export interface TocItem {
  label: string;
  href: string;
  subitems: TocItem[] | null;
  id: number;
}

/** goTo・resolveCFI・resolveHref が返す移動先。anchor は、章の文書から範囲・要素を返す関数、または章の中の割合。 */
export interface Resolved {
  index: number;
  anchor?: ((doc: Document) => Range | Element) | number;
}

export interface Section {
  id: string;
  cfi: string;
  size: number;
  linear: string | null;
  /** 章の文書を読み込み、iframe に渡す URL を返す。 */
  load: () => Promise<string>;
  createDocument(): Promise<Document>;
  resolveHref(href: string): string;
}

export interface Book {
  sections: Section[];
  toc: TocItem[];
  metadata: { title: string; language: string; identifier: string };
  dir: string | null;
  /** 読み込み時の変換の差し込み口。`load`・`data` の2種類のイベントが届く。 */
  transformTarget: EventTarget;
  resolveHref(href: string): Resolved | null;
  resolveCFI(cfi: string): Resolved;
  isExternal(href: string): boolean;
  destroy(): void;
}

export type DrawOptions = Record<string, unknown>;

export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export type DrawFunction = (rects: RectLike[], options?: DrawOptions) => SVGElement;

export interface Overlayer {
  readonly element: SVGSVGElement;
  add(
    key: string,
    range: Range | ((root: Node) => Range),
    draw: DrawFunction,
    options?: DrawOptions,
  ): void;
  remove(key: string): void;
  redraw(): void;
  hitTest(point: { x: number; y: number }): [string, Range] | [];
}

export interface OverlayerClass {
  new (): Overlayer;
  underline: DrawFunction;
  strikethrough: DrawFunction;
  squiggly: DrawFunction;
  highlight: DrawFunction;
  outline: DrawFunction;
  /** 矩形の先頭の1つの位置に、画像（options.src）を複製する。<g> でなく <image> を返す。 */
  copyImage: DrawFunction;
}

/** 表示中の章。overlayer は、create-overlay のあとに付く。 */
export interface Content {
  index: number;
  doc: Document;
  overlayer?: Overlayer;
}

export interface Paginator extends HTMLElement {
  readonly scrolled: boolean;
  readonly size: number;
  readonly viewSize: number;
  readonly start: number;
  readonly end: number;
  readonly page: number;
  readonly pages: number;
  readonly atStart: boolean;
  readonly atEnd: boolean;
  getContents(): Content[];
  /** 本文を描き直す。flow の属性が変わると、属性を変えた呼び出しの中で呼ばれる。 */
  render(): void;
  setStyles(styles: string | [string, string]): void;
  next(): Promise<void>;
  prev(): Promise<void>;
  nextSection(): Promise<void>;
  prevSection(): Promise<void>;
  firstSection(): Promise<void>;
  lastSection(): Promise<void>;
}

export interface RelocateDetail {
  fraction: number;
  section: { current: number; total: number };
  location: { current: number; next: number; total: number };
  time: { section: number; total: number };
  tocItem: TocItem | null | undefined;
  pageItem: unknown;
  cfi: string;
  range: Range;
}

export type NavigationTarget = string | number | { fraction: number };

export interface InitOptions {
  lastLocation?: string;
  showTextStart?: boolean;
}

export interface SearchOptions {
  query: string;
  /** 指定すると、その章だけを検索する。 */
  index?: number;
}

export interface SearchHit {
  cfi: string;
  excerpt: { pre: string; match: string; post: string };
}

export type SearchYield =
  { progress: number } | { label: string; subitems: SearchHit[] } | SearchHit | 'done';

export interface FoliateView extends HTMLElement {
  book: Book;
  renderer: Paginator;
  lastLocation: RelocateDetail | null | undefined;
  isFixedLayout: boolean;
  open(book: string): Promise<void>;
  close(): void;
  init(options: InitOptions): Promise<void>;
  goTo(target: NavigationTarget | null | undefined): Promise<Resolved | undefined>;
  goToFraction(fraction: number): Promise<unknown>;
  goToTextStart(): Promise<Resolved | undefined>;
  next(distance?: number): Promise<void>;
  prev(distance?: number): Promise<void>;
  getCFI(index: number, range?: Range): string;
  resolveCFI(cfi: string): Resolved;
  resolveNavigation(target: NavigationTarget | null | undefined): Resolved | null | undefined;
  addAnnotation(
    annotation: { value: string; color?: string },
    remove?: boolean,
  ): Promise<{ index: number; label: string } | undefined>;
  deleteAnnotation(annotation: {
    value: string;
  }): Promise<{ index: number; label: string } | undefined>;
  showAnnotation(annotation: { value: string }): Promise<void>;
  search(options: SearchOptions): AsyncGenerator<SearchYield>;
  clearSearch(): void;
  getTOCItemOf(target: NavigationTarget): Promise<TocItem | undefined>;
}

/** epubcfi.js の export。モジュールの関数（this を使わない）なので、メソッドでなく関数の値として書く。 */
export interface CfiModule {
  isCFI: RegExp;
  parse: (cfi: string) => unknown;
  collapse: (cfi: string, toEnd?: boolean) => string;
  compare: (a: string, b: string) => number;
  fromRange: (range: Range) => string;
  toRange: (doc: Document, parts: unknown) => Range;
  fromElements: (elements: Element[]) => string[];
  toElement: (doc: Document, parts: unknown) => Element;
  joinIndir: (...cfis: string[]) => string;
  fake: { fromIndex: (index: number) => string; toIndex: (parts: unknown) => number };
  fromCalibrePos: (position: string) => string;
  fromCalibreHighlight: (highlight: {
    spine_index: number;
    start_cfi: string;
    end_cfi: string;
  }) => string;
}

/** view が出したイベントの記録。detail は、JSON にできる形に直してある。 */
export interface RecordedEvent {
  name: string;
  detail: unknown;
  cancelable: boolean;
}

/** ブラウザの中に置く、試験の道具（window.sp）。 */
export interface SpHarness {
  readonly view: FoliateView;
  readonly CFI: CfiModule;
  readonly Overlayer: OverlayerClass;
  /** view.js の export の名前（並べ替え済み）。 */
  readonly viewExports: string[];
  readonly events: RecordedEvent[];
  /** window.open の呼び出し（引数）。実際には開かない。 */
  readonly opened: unknown[][];
  /** view.goTo の呼び出し（引数）。 */
  readonly goToCalls: unknown[];
  /** ここに入れた名前のイベントは、preventDefault する。 */
  readonly prevent: Set<string>;
  /** true なら、draw-annotation で、注釈の color の highlight を描く。 */
  autoDraw: boolean;
  summarize(value: unknown): unknown;
  /** 段落の本文（textContent）の start〜end（UTF-16 の符号単位）の範囲。 */
  textRange(doc: Document, paragraphId: string, start: number, end: number): Range;
}

declare global {
  interface Window {
    sp: SpHarness;
  }
}

/** F-03.expected.json の目次の項目。節は children に入る（章の下の入れ子）。 */
export interface F03TocItem {
  title: string;
  href: string;
  paragraphId: string;
  children: F03TocItem[];
}

/** F-03.expected.json のうち、この試験が読む部分（docs/05 §3.4）。 */
export interface F03Expected {
  title: string;
  chapters: {
    number: number;
    title: string;
    headingId: string;
    paragraphs: { id: string; text: string }[];
  }[];
  toc: F03TocItem[];
  repeatedWord: {
    word: string;
    occurrences: {
      ordinal: number;
      paragraphId: string;
      start: number;
      end: number;
      text: string;
    }[];
  };
  footnote: { paragraphId: string; referenceId: string; noteId: string };
  externalLink: { paragraphId: string; href: string };
  figure: { id: string; width: number; height: number; afterParagraphId: string };
}
