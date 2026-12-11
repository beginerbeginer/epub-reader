import type { ReactElement } from 'react';
import { useStore } from 'zustand';
import type { ReaderService } from '../application/services/reader-service.ts';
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
// - 項目を選んだあとに、パネルを閉じること。続けて、別の項目を選べる（UI設計書§3.2）。
// - 項目を選んだ結果（成功・失敗）を、ここで待つこと。失敗は、窓口が、通知（`sink.failed`）で知らせる。

export interface ReaderPanelHostProps {
  stores: Pick<Stores, 'reader'>;
  /** 項目を選んだときの移動先（M3-11b）。 */
  readerService: Pick<ReaderService, 'goToHref'>;
}

export function ReaderPanelHost({
  stores,
  readerService,
}: ReaderPanelHostProps): ReactElement | null {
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
      <TocPanel
        toc={toc}
        currentLabel={currentLabel}
        onSelect={(href) => {
          void readerService.goToHref(href);
        }}
      />
    </aside>
  );
}
