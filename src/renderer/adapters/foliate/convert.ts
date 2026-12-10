import type { PageProgressionDirection } from '../../../shared/types/book.ts';
import type {
  RelocationCause,
  TocItem,
  WritingAxis,
} from '../../application/ports/reader-engine.ts';
import type { FoliateTocItem } from './foliate-types.ts';

// アダプタ（FoliateEngine）の、純粋な部分：foliate-js の値を、ReaderEngine の型に直す（詳細設計§5.4）。
// DOM も foliate-js も使わない。foliate-js を動かす確認は、エンジン契約試験（tests/engine/）が受け持つ。

/**
 * 目次を、`TocItem` に直す。節の無い項目（`subitems` が `null` か無い）は、`children` を空の配列にする。
 * 目次が無い本（`null`・`undefined`）は、空の配列。EPUB は、目次が無くても開ける。
 *
 * あえてやらなかったこと：foliate-js が付ける、ほかのプロパティ（`id` など）を持ち込むこと。ポートの型に無いものが、
 * 画面や保存の側へ、気づかれずに流れ込む。
 */
export function convertToc(items: readonly FoliateTocItem[] | null | undefined): TocItem[] {
  return (items ?? []).map((item) => ({
    label: item.label,
    href: item.href,
    children: convertToc(item.subitems),
  }));
}

/**
 * いま動いている操作。位置の通知の `cause` を決める手がかり（`causeOfReason`）。
 *
 * - `opening`：本を開いている最中（位置の復元も含む）。
 * - `turning`：頁めくり・章の移動（`next`・`prev`・`nextSection`・`prevSection`）の最中。
 * - `idle`：どちらでもない。移動（`goToCfi`・`goToHref`・`goToStart`）の最中も、ここに入る。移動の通知（`jump`）は、
 *   移動が終わったあとに別に出す（詳細設計§5.4「移動の通知」）ので、移動の最中の通知は、保存しない側に倒す。
 */
export type RelocateContext = 'opening' | 'turning' | 'idle';

/**
 * paginator の `relocate` の `reason` と、いま動いている操作から、`RelocationCause` を決める
 * （詳細設計§5.4「通知の種類と、保存の対象」の表）。
 *
 * - 理由が無い（スクロール表示の `next`・`prev`）・`page`・`scroll`・`snap`：どの操作の最中でも、利用者の操作（`user`）。
 * - `navigation`：本を開いている最中は、位置の復元の一部（`restore`）。頁めくり・章の移動の最中は、章をまたぐ頁めくりが
 *   `navigation` で届くので、利用者の操作（`user`）。それ以外（移動の最中を含む）は、組み直し（`layout`）。
 * - `anchor`：本を開いている最中は `restore`、それ以外は `layout`（組み直しのあとの位置合わせ）。
 * - `selection`：`layout`。
 * - 表にない理由（foliate-js の更新で増えたもの）：`layout`。保存しない側に倒す。保存してしまうと、組み直しの通知が、
 *   元の位置を上書きする（SP-02）。保存しなかったときの損は、次の通知までの遅れだけで、読む位置は失われない。
 *
 * あえてやらなかったこと：復元かどうかを、時間で区切ること（`view.init` が終わったら復元済みと見なすこと）。そのあとに届く
 * `anchor` が、元の位置を上書きする。`reason` と、呼び出し側が持つ「いま動いている操作」だけで決める。
 * 移動の最中の `navigation` を `jump` にすること。最中の通知の位置は、移動先が決まる前のもの（章の先頭の仮の位置など）で、
 * 移動先の始点ではない。
 */
export function causeOfReason(
  reason: string | null | undefined,
  context: RelocateContext,
): RelocationCause {
  switch (reason) {
    case undefined:
    case null:
    case 'page':
    case 'scroll':
    case 'snap':
      return 'user';
    case 'navigation':
      if (context === 'opening') return 'restore';
      return context === 'turning' ? 'user' : 'layout';
    case 'anchor':
      return context === 'opening' ? 'restore' : 'layout';
    case 'selection':
    default:
      return 'layout';
  }
}

/**
 * 位置の通知の割合（`view.lastLocation.fraction`）が、本物の値か。
 * 本を最初に表示するとき、仮の通知が、本物より先に届くことがある。仮のものは、割合が有限の数でない（SP-00）。
 * 仮の通知は、進捗にも、位置の保存にも使わない。
 */
export function isRealFraction(fraction: unknown): fraction is number {
  return typeof fraction === 'number' && Number.isFinite(fraction);
}

/**
 * 本文の文書の、計算済みの `writing-mode` から、組み方向を決める。`vertical-` で始まれば縦書き、そうでなければ横書き。
 * foliate-js の paginator が、本文（`body`）の計算済みの値を読む（`vertical-rl`・`vertical-lr`）のと、同じ見方。
 */
export function axisOfWritingMode(writingMode: string): WritingAxis {
  return writingMode.startsWith('vertical-') ? 'vertical' : 'horizontal';
}

/**
 * ページ進行方向。foliate-js の `book.dir`（spine の `page-progression-direction`）が、`ltr`・`rtl` のときは、そのまま。
 * 指定が無い（`null`）、または、ほかの値のときは、`default`。
 */
export function pageProgressionOf(dir: string | null | undefined): PageProgressionDirection {
  return dir === 'ltr' || dir === 'rtl' ? dir : 'default';
}
