// foliate-js（型を持たない JavaScript）のうち、アダプタ（FoliateEngine）が使う部分の、型だけの宣言。
// 固定したコミット（vendor/foliate-js）のソースを読んで書いた。実行時には何も残らない（import type で読む）。
//
// あえてやらなかったこと：
// - foliate-js の全体を型にすること。使わないものまで書くと、ソースとの食い違いを見張る範囲が広がる。
//   使うものの食い違いは、エンジン契約試験（tests/engine/）が、実物を動かして見つける。
// - 型を `any` で済ませること。呼び出しの引数の間違いを、実行するまで気づけない。
// - tests/engine/support/foliate-types.ts と共有すること。あちらは、技術スパイクの試験が、foliate-js を直接動かす
//   ための型で、アプリの本体から import できない。向きを揃えると、試験の都合が、本体に入り込む。

/** 目次の項目（`view.book.toc`）。節の無い項目は、`subitems` が `null`。 */
export interface FoliateTocItem {
  label: string;
  /** 本の中のパス（`EPUB/text/ch2.xhtml#sec-2-1`）。 */
  href: string;
  subitems?: readonly FoliateTocItem[] | null;
}

export interface FoliateBook {
  toc?: readonly FoliateTocItem[] | null;
  /** spine の章。`id` は、目次の `href` の、ファイルの部分と突き合わせる（章名の決定。`chapter-titles.ts`）。 */
  sections?: readonly { id: string }[];
  /** 目次の `href` を、ファイルの部分と、節の `id` の部分に分ける（`文書.xhtml#id` → `['文書.xhtml', 'id']`）。 */
  splitTOCHref?(href: string | undefined): readonly string[];
  /** 目次の項目が指す要素。文書の中に、無ければ `null`。 */
  getTOCFragment?(doc: Document, id: string | undefined): Element | null;
  /** spine の `page-progression-direction`。指定が無ければ `null`。 */
  dir?: string | null;
  /** 読み込み済みの資源（blob の URL）を解放する。`view.close()` は呼ばない。 */
  destroy?(): void;
}

/** `view.lastLocation`（`foliate-view` の `relocate` の `detail`）。本全体の位置。 */
export interface FoliateLocation {
  /** 本全体の割合。仮の通知では、有限の数でない。 */
  fraction?: number;
  /** いま見えている範囲の範囲CFI。 */
  cfi: string;
  section?: { current: number; total: number };
}

/** `view.renderer`（paginator）の `relocate` の `detail`。`foliate-view` のものと違い、`reason` を持つ。 */
export interface RendererRelocateDetail {
  reason?: string | null;
  /** 章の番号（spine）。 */
  index: number;
  /** いま見えている範囲（表示している文書の中）。表示している文書が無い作り物の通知には、無い。 */
  range?: Range;
}

/** 表示中の章。 */
export interface FoliateContent {
  /** 章の番号（spine）。 */
  index: number;
  /** 表示している本文の文書（iframe の中）。 */
  doc: Document;
}

/** 本の章（spine の1項目。`renderer.sections` の要素）。 */
export interface FoliateSection {
  /** `no` は、本の流れに入らない章（OPF の `linear="no"`）。頁めくりの行き先にならない。それ以外（指定なし・`yes`）は、入る。 */
  linear?: string;
}

/** `view.renderer`（paginator）。 */
export interface FoliateRenderer extends HTMLElement {
  /** 表示方式がスクロールか（`flow` 属性が `scrolled`）。縦書きの本は、アダプタが、常にスクロールにする。 */
  readonly scrolled: boolean;
  /**
   * 表示している範囲の始まりと終わり（px）。スクロール表示では、章の中の位置（横書きは縦、縦書きは横）。`end` は、`start` に、
   * 画面の大きさを足した値。本文がまだ無いときも、読める。
   */
  readonly start: number;
  readonly end: number;
  /** 章全体の長さ（px）。本文がまだ無い（読み込む前・閉じたあと）ときは、読むと例外になる。 */
  readonly viewSize: number;
  /** 本の章（spine）の並び。`open` で、本から渡される。 */
  readonly sections: readonly FoliateSection[];
  /** 表示中の章。何も表示していない（閉じたあと、読み込む前）ときは、空。 */
  getContents(): readonly FoliateContent[];
  /** 次の章の先頭へ。最後の章のときは、何も起きない。 */
  nextSection(): Promise<void>;
  /** 前の章の先頭へ。最初の章のときは、何も起きない。 */
  prevSection(): Promise<void>;
  /**
   * 本文へ、CSS を足す。文字列は、書籍の CSS のあとに足す。指定は、章を移っても残る。本文がまだ無いとき（本を開く前）は、
   * 覚えるだけで、最初の章が表示されるときに当たる（SP-00 ⑤）。
   */
  setStyles(styles: string): void;
}

/**
 * 解いた移動先。`view.resolveNavigation`・`view.goTo`・`view.goToTextStart` が返す。
 */
export interface FoliateResolved {
  /** 章の番号（spine）。EPUB は、spine にない章や資源を `-1` にする（章の数を超える番号にはならない）。 */
  index: number;
  /**
   * 表示した文書を渡すと、章の中の移動先を返す。範囲（CFI）・要素（`href` の `#id`）・数（`#` がない移動。章の先頭）・
   * `null`（`#id` の要素が、文書にない）のどれか。章の番号だけの移動には、無い。
   */
  anchor?: (doc: Document) => unknown;
}

/** `view` の `load` の `detail`。本文の文書が表示されるたびに届く。 */
export interface FoliateLoadDetail {
  doc: Document;
  index: number;
}

/** `<foliate-view>`。 */
export interface FoliateViewElement extends HTMLElement {
  book?: FoliateBook;
  renderer?: FoliateRenderer;
  lastLocation?: FoliateLocation | null;
  open(url: string): Promise<void>;
  init(options: { lastLocation?: string; showTextStart?: boolean }): Promise<void>;
  close(): void;
  /**
   * 移動先（CFI・`href`）を解く。解けなければ、`undefined`（解く途中の例外は握る）か `null`（`href` が、本の資源にない）。
   * 道筋が壊れた CFI は、章まで解ければ、解ける（壊れているかは、表示した文書に当てるまで分からない）。
   */
  resolveNavigation(target: string): FoliateResolved | null | undefined;
  /** 移動する。失敗は握って、`undefined` を返す（章の読み込みの失敗も含む）。 */
  goTo(target: string): Promise<FoliateResolved | undefined>;
  /** 本文の先頭（目次の標識〔`bodymatter`〕、無ければ最初の章）へ移る。失敗は、`goTo` と同じ。 */
  goToTextStart(): Promise<FoliateResolved | undefined>;
  /** 頁（スクロール表示では、一画面）を進める。章の終わりでは、次の章へ移る。 */
  next(): Promise<void>;
  prev(): Promise<void>;
  /** 章 `index` の中の範囲の CFI（章の位置を含む完全な CFI）。 */
  getCFI(index: number, range?: Range | null): string;
}
