import type { ReactElement } from 'react';
import type { TocItem } from '../application/ports/reader-engine.ts';

// 目次パネル（S-02a。M3-11a。UI設計書§3.2、詳細設計§11.5）：階層つきの一覧と、現在の章の強調。目次が空なら、案内を出す。
//
// あえてやらなかったこと：
// - 項目の `href` で、現在の章を決めること。位置の通知は、章名（`chapterTitle`）しか持たない。`href` を持たせると、通知の型が
//   変わり、アダプタと全試験に波及する。同名の項目が並ぶ本が実際に出たら足す。いまは、同じ名前の最初の項目を、現在の章にする。
// - 項目を、選べる見た目（ボタン）にすること。選ぶと移動する動作は M3-11b。押しても何も起きないものを、先に置かない。
// - 階層の深さに上限を設けること。目次は、本が決める。深さの分だけ、字下げするだけで足りる。
// - 項目に `key` として `href` を使うこと。同じ `href` を指す項目が並ぶ本がある。読む順の道筋（`0`・`1-2`）なら、重ならない。

/** 見出しの `id`。パネルの枠（`aside`）が、名前の手がかりにする。 */
export const TOC_HEADING_ID = 'reader-panel-title';

const HEADING = '目次';
const EMPTY = '目次がありません';

export interface TocPanelProps {
  toc: readonly TocItem[];
  /** 現在の位置の章名（`Relocation.chapterTitle`）。目次にない節や、位置の通知がまだないときは `null`。 */
  currentLabel: string | null;
}

/**
 * 読む順（深さ優先。親が先）で、名前が `label` と同じ、最初の項目の道筋。各階層の添字を `-` でつなぐ（`1-2`）。
 * なければ `null`。
 */
function currentPathOf(items: readonly TocItem[], label: string, prefix = ''): string | null {
  for (const [index, item] of items.entries()) {
    const path = `${prefix}${String(index)}`;
    if (item.label === label) return path;
    const inner = currentPathOf(item.children, label, `${path}-`);
    if (inner !== null) return inner;
  }
  return null;
}

interface TocListProps {
  items: readonly TocItem[];
  /** 最上位が 1。 */
  depth: number;
  /** この一覧の項目の道筋の前置き（最上位は空）。 */
  prefix: string;
  /** 現在の章の項目の道筋。 */
  current: string | null;
}

function TocList({ items, depth, prefix, current }: TocListProps): ReactElement {
  return (
    <ul className="toc-list">
      {items.map((item, index) => {
        const path = `${prefix}${String(index)}`;
        return (
          <li key={path}>
            <span
              className="toc-item"
              data-testid="toc-item"
              data-depth={depth}
              aria-current={path === current ? 'true' : undefined}
            >
              {item.label}
            </span>
            {item.children.length > 0 ? (
              <TocList
                items={item.children}
                depth={depth + 1}
                prefix={`${path}-`}
                current={current}
              />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export function TocPanel({ toc, currentLabel }: TocPanelProps): ReactElement {
  const current = currentLabel === null ? null : currentPathOf(toc, currentLabel);
  return (
    <>
      <h2 className="toc-heading" id={TOC_HEADING_ID}>
        {HEADING}
      </h2>
      {toc.length === 0 ? (
        <p className="toc-empty" data-testid="toc-empty">
          {EMPTY}
        </p>
      ) : (
        <nav aria-labelledby={TOC_HEADING_ID}>
          <TocList items={toc} depth={1} prefix="" current={current} />
        </nav>
      )}
    </>
  );
}
