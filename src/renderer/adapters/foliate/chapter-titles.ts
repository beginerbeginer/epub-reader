import { TOCProgress } from '../../../../vendor/foliate-js/progress.js';
import type { FoliateBook } from './foliate-types.ts';

// 章名（`Relocation.chapterTitle`）を決める部品（M3-06f。詳細設計§5.4「章名」）。
// 章名は、位置の始点にある、目次の項目の名前。項目の場所（目次の `href` の `#id` が指す要素の頭）が、位置の始点より前か、
// 同じ場所のものの、読む順で、いちばん後ろ。位置の始点は、最初の文字の場所にそろえてから比べる。
//
// 目次の項目を引く部分は、foliate-js の `TOCProgress` に任せる。章に項目が無いときの引き継ぎ（手前の章の最後の項目）と、同じ
// 章の中の並びの規則は、`foliate-view` が内部に持つものと、同じにしたいので、自分では書かない。入力も、`foliate-view` と
// 同じ（`book.toc`・`book.sections` の `id`・`book.splitTOCHref`・`book.getTOCFragment`）。違うのは、判定に渡す範囲だけ
// （`foliate-view` は、見えている範囲の全体。ここは、始点を最初の文字の場所にそろえた、折りたたんだ範囲）。
//
// あえてやらなかったこと：
// - `view.lastLocation.tocItem` を使うこと。foliate-js は、見えている範囲の終わりまでに現れた項目を返すので、章の先頭の頁に
//   節の見出しが入ると、章名が節の名前になる（#152）。
// - 目次の走査を、自分で書くこと。引き継ぎの規則が、foliate-js と二重になる。
// - 範囲の始点を、そろえずに、そのまま比べること。見出しを包む要素（`<section>` など）の頭が、頁の先頭に来ると、範囲の始点
//   （`section`, 0）より、見出しの頭（`h2`, 0）が後ろの別の点になり、頁の先頭の見出しが、先頭より後ろに数えられる。
//   見出しの前の改行・インデントも同じ。始点を最初の文字の場所にそろえると、どちらも、見出しの文字の頭になり、見出しの頭は、
//   それより前か、同じ場所になる。
// - 見出しの要素の側（`getFragment`）も、最初の文字の場所にそろえること。始点をそろえてあれば、「要素の頭が、始点より後ろ
//   か」は、要素の最初の文字に置き換えても、変わらない（始点より後ろの文字が、要素の頭と、要素の最初の文字の間に入ること
//   は、ない）。そろえても、試験の結果が変わらないこと（変異試験で、生き残る）も、確かめた。
// - `foliate-js` の `progress.js` を、パッチで変えること（`vendor/` は、パッチ経由でしか変えない。入力の差し替えで足りる）。

/** 章名を決める道具。本ごとに作る。 */
export interface ChapterTitles {
  /**
   * 章 `index`（spine の番号）の中の、`position` の始点にある、目次の項目の名前。目次に、位置までの項目が無い（手前の
   * 章にも無い）ときは `null`。`position` が無い（表示している文書が無い通知）ときも `null`。
   * `position` は、動かさない（写しを使う）。
   */
  titleAt(index: number, position: Range | undefined): string | null;
}

/** 目次を引く道具（`sections`・`splitTOCHref`・`getTOCFragment`）が、そろっている本。 */
type TocBook = FoliateBook &
  Required<Pick<FoliateBook, 'sections' | 'splitTOCHref' | 'getTOCFragment'>>;

function hasTocTools(book: FoliateBook | undefined): book is TocBook {
  return (
    book?.sections !== undefined &&
    book.splitTOCHref !== undefined &&
    book.getTOCFragment !== undefined
  );
}

/**
 * 文字として数える文字列か。空白だけの文字列（改行・インデント）と、`script`・`style` の中の文字列は、数えない。
 * paginator が、見えている範囲を決めるときに飛ばすものと、同じ。
 */
function isCountedText(node: Node): boolean {
  if ((node.nodeValue ?? '').trim() === '') return false;
  const parent = node.parentElement?.localName;
  return parent !== 'script' && parent !== 'style';
}

function textFilter(node: Node): number {
  return isCountedText(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
}

/**
 * 点（`container` の `offset` 番目の子の手前）から数えて、最初の文字列。点が文字列の中なら、その文字列。文字列が
 * 文書の終わりまで無ければ `null`。
 */
function firstTextFrom(container: Node, offset: number): Node | null {
  if (container.nodeType === Node.TEXT_NODE) return container;
  const doc = container.ownerDocument;
  if (doc === null) return null;
  const point = doc.createRange();
  point.setStart(container, offset);
  const walker = doc.createTreeWalker(doc, NodeFilter.SHOW_TEXT, textFilter);
  // 点の近くから数える（文書の頭から数えると、長い章で、頁をめくるたびに遅くなる）。点より前の文字列は、飛ばす
  walker.currentNode = container;
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (point.comparePoint(node, 0) >= 0) return node;
  }
  return null;
}

/** 範囲の始点を、最初の文字の場所にそろえた、折りたたんだ範囲。文字が見つからなければ、始点そのもの。 */
function startOfFirstText(range: Range): Range {
  const start = range.cloneRange();
  const text = firstTextFrom(range.startContainer, range.startOffset);
  // 始点が文字列の中なら、そこが最初の文字の場所（見出しの文字の途中から始まる頁を、見出しの頭へ動かさない）
  if (text !== null && text !== range.startContainer) start.setStart(text, 0);
  start.collapse(true);
  return start;
}

/**
 * 本の目次から、章名を決める道具を作る。目次を引く道具が足りない本（`sections`・`splitTOCHref`・`getTOCFragment` の
 * どれかが無い）と、本が無いときは `null`（章名は、いつも `null` になる）。
 * `book.toc` の項目に、`TOCProgress` が `id` を振る。`foliate-view` が、同じ目次に、同じ順で振ったものと同じ値なので、
 * 上書きしても、変わらない。
 */
export async function createChapterTitles(
  book: FoliateBook | undefined,
): Promise<ChapterTitles | null> {
  if (!hasTocTools(book)) return null;
  const progress = new TOCProgress();
  await progress.init({
    toc: book.toc ?? [],
    ids: book.sections.map((section) => section.id),
    splitHref: (href) => book.splitTOCHref(href),
    getFragment: (doc, id) => book.getTOCFragment(doc, id),
  });
  return {
    titleAt(index, position) {
      if (position === undefined) return null;
      return progress.getProgress(index, startOfFirstText(position))?.label ?? null;
    },
  };
}
