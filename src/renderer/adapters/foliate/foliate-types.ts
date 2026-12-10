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
  tocItem?: { label?: string | null } | null;
  section?: { current: number; total: number };
}

/** `view.renderer`（paginator）の `relocate` の `detail`。`foliate-view` のものと違い、`reason` を持つ。 */
export interface RendererRelocateDetail {
  reason?: string | null;
  /** 章の番号（spine）。 */
  index: number;
}

/** `view.renderer`（paginator）。 */
export interface FoliateRenderer extends HTMLElement {
  /** 表示中の章。何も表示していない（閉じたあと、読み込む前）ときは、空。 */
  getContents(): readonly { index: number }[];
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
}
