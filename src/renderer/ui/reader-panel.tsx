import type { ReactElement } from 'react';
import { useStore } from 'zustand';
import type { Stores } from '../state/stores.ts';
import { TOC_HEADING_ID, TocPanel } from './toc-panel.tsx';

// パネルの枠（S-02a〜e。M3-11a。UI設計書§3.2、詳細設計§11.5）：`readerStore.panel` が、中身を作ってある種類
// （いまは `toc`）のときだけ、右端に重ねて出す。しおり・注釈・検索・表示は、作るタスクが、ここに足す。
//
// あえてやらなかったこと：
// - 中身のない種類（`bookmarks` など）のときに、空の枠を出すこと。ストアの `panel` は、それらの種類にもなれる
//   （`togglePanel`）が、見た目は変えない。開く手段だけがあって、中身が空の枠は、壊れて見える。
// - 枠の位置を、ここで計算すること。上部バー・下部の進捗の高さは、CSS の変数（`reader.css`）の1か所にあり、枠の位置も
//   同じ変数から決まる。
// - 開いたときに、フォーカスを枠へ移すこと。フォーカスの規則は M3-10c が、パネルの開閉と戻りをまとめて決める。

export interface ReaderPanelHostProps {
  stores: Pick<Stores, 'reader'>;
}

export function ReaderPanelHost({ stores }: ReaderPanelHostProps): ReactElement | null {
  const panel = useStore(stores.reader, (state) => state.panel);
  const toc = useStore(stores.reader, (state) => state.toc);
  const currentLabel = useStore(stores.reader, (state) => state.position?.chapterTitle ?? null);

  if (panel !== 'toc') return null;
  return (
    <aside
      className="reader-panel"
      data-testid="reader-panel"
      data-panel={panel}
      aria-labelledby={TOC_HEADING_ID}
    >
      <TocPanel toc={toc} currentLabel={currentLabel} />
    </aside>
  );
}
