import { useEffect, useLayoutEffect, useRef } from 'react';
import type { ReactElement } from 'react';
import { useStore } from 'zustand';
import type { ReaderService } from '../application/services/reader-service.ts';
import type { Stores } from '../state/stores.ts';
import type { ReaderActions } from './reader-actions.ts';
import { ReaderPanelHost } from './reader-panel.tsx';
import { installReaderKeys } from './reader-keys.ts';

// S-02 リーダーの骨組み（UI設計書§3.2、詳細設計§11.5。M3-07b-2）：上部バー（蔵書へ戻る・書名）、本文の領域、
// 下部の進捗（章名・進捗）。パネルを開くボタンは、各パネルを作るタスクが、パネルと一緒に足す（いまは［目次］だけ。M3-11a）。
//
// あえてやらなかったこと：
// - 自分で `open` を呼ぶこと。開く順序は、画面をまたぐ操作（`reader-actions.ts`）に集めてある。
// - 上部バーに章名も出すこと。章名が2か所に出ると、識別子（`chapter-title`）が重なり、試験が決まらない。
// - 進捗の丸めを、別の関数に切り出すこと。ここでしか使わない1行で、切り出すと、読む場所が増えるだけ。
// - 入れ物（`readerService.element()`）を、描画のたびに置き直すこと。置き直すと、本文の iframe が作り直される。
//   画面が出ている間は、置いたまま動かさない（依存は、窓口だけ）。
// - キーを、この画面の要素（`onKeyDown`）で受けること。何も選んでいないとき、フォーカスは `body` にあり、そこで押された
//   キーは、この画面の要素に届かない。`document` で受ける（`reader-keys.ts`）。この画面が出ている間だけ。
// - 矢印（←）や区切り（─）を、文字（要素）として置くこと。axe は、文字でない記号のコントラストを判定できず
//   （incomplete）、「判定不能も0件」の約束（UI設計書§9.3）を守れない。CSS の疑似要素に置く（`reader.css`）。

/** 進捗（0〜1）を、百分率にする倍率。 */
const PERCENT = 100;

export interface ReaderScreenProps {
  stores: Pick<Stores, 'reader' | 'settings'>;
  readerService: Pick<ReaderService, 'element' | 'move' | 'goToHref'>;
  actions: Pick<ReaderActions, 'backToLibrary'>;
}

export function ReaderScreen({ stores, readerService, actions }: ReaderScreenProps): ReactElement {
  const book = useStore(stores.reader, (state) => state.book);
  const position = useStore(stores.reader, (state) => state.position);
  const panel = useStore(stores.reader, (state) => state.panel);
  const togglePanel = useStore(stores.reader, (state) => state.togglePanel);
  const viewRef = useRef<HTMLElement>(null);

  // 描画のあと、画面に出る前に、置く。`openBook` が、描画が終わってから `open` を呼ぶので、そのときには、置いてある
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (view === null) return undefined;
    const host = readerService.element();
    view.append(host);
    return () => {
      host.remove();
    };
  }, [readerService]);

  // キー操作（M3-10b）。この画面が出ている間だけ受ける（蔵書の画面では、受けない）
  useEffect(() => installReaderKeys(document, { stores, readerService }), [stores, readerService]);

  const percent = Math.round((position?.progress ?? 0) * PERCENT);

  return (
    <div className="reader-screen" data-testid="reader-screen">
      <header className="reader-top-bar" data-testid="reader-top-bar">
        <button
          type="button"
          className="reader-back"
          data-testid="back-to-library"
          onClick={() => {
            void actions.backToLibrary();
          }}
        >
          蔵書
        </button>
        <h1 className="reader-title" data-testid="book-title">
          {book?.title ?? ''}
        </h1>
        <button
          type="button"
          className="reader-panel-button"
          data-testid="open-toc"
          aria-pressed={panel === 'toc'}
          onClick={() => {
            togglePanel('toc');
          }}
        >
          目次
        </button>
      </header>
      <main className="reader-view" data-testid="reader-view" ref={viewRef} />
      <ReaderPanelHost stores={stores} readerService={readerService} />
      <footer className="reader-progress-bar" data-testid="reader-progress-bar">
        <span className="reader-chapter" data-testid="chapter-title">
          {position?.chapterTitle ?? ''}
        </span>
        <span data-testid="progress">{`${String(percent)}%`}</span>
      </footer>
    </div>
  );
}
