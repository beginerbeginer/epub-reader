import { useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, ReactElement } from 'react';
import { useStore } from 'zustand';
import type { BookId } from '../../shared/types/ids.ts';
import { isArrowKey, moveSelection } from '../domain/grid-navigation.ts';
import { sortBooks } from '../domain/ordering.ts';
import type { LibraryService } from '../application/services/library-service.ts';
import type { Stores } from '../state/stores.ts';
import { BookCard } from './book-card.tsx';
import { LIBRARY_MESSAGES, SCHEMA_UNKNOWN_MESSAGE } from './messages.ts';

// S-01 蔵書の画面（UI設計書§3.1、詳細設計§11.8。M3-03c）：ツールバー、読み込み中・読み込み失敗・0 冊の表示、
// カードの並び（矢印キーで選ぶ）。蔵書の状態（`libraryStore`）を読んで描き、［再試行］だけを、窓口へ返す。
//
// あえてやらなかったこと：
// - ツールバーの中身。［取り込む］は M3-04b、［データ管理］は M3-16、絞り込み欄は M4-08 が置く。いまは、枠だけ。
// - カードを押して本を開くこと（M3-03d）、削除（M3-05）。Enter は、ボタンの動き（クリック）になるだけ。
// - 選択を `libraryStore` に置くこと。選択は、この画面が出ている間だけの、見た目の状態（`useState`）。
// - 矢印キーを、`document` で受けること。ツールバーの入力欄など、一覧の外の矢印キーを、横取りしてしまう。
//   一覧の入れ物の `keydown` で受ければ、フォーカスが一覧の中にあるときだけ働く。
// - カードの位置から、1 行のカードの数を数えること。行の折り返しが、CSS の設定と食い違う。計算済みの
//   `grid-template-columns` の、トラックの数を読む。
// - 一覧の仮想化（見えるカードだけを描く）。蔵書は数千冊までを見込む（個人用）。表紙は、画像の遅延読み込みにする。
// - `Home`・`End`・`PageUp`・`PageDown`。UI設計書§6.2 にない。

export interface LibraryScreenProps {
  stores: Pick<Stores, 'library'>;
  libraryService: Pick<LibraryService, 'load'>;
  /** 表紙の画像の URL（`StoragePort.coverUrl`）。`coverPath` が `null` の本には、呼ばない。 */
  coverUrl: (bookId: BookId) => string | null;
}

/** カードの並び（CSS のグリッド）の、1 行のカードの数。計算済みのスタイルの、列のトラックの数。 */
function countColumns(grid: HTMLElement): number {
  return getComputedStyle(grid).gridTemplateColumns.split(' ').length;
}

export function LibraryScreen({
  stores,
  libraryService,
  coverUrl,
}: LibraryScreenProps): ReactElement {
  const books = useStore(stores.library, (state) => state.books);
  const progress = useStore(stores.library, (state) => state.progress);
  const status = useStore(stores.library, (state) => state.status);
  const error = useStore(stores.library, (state) => state.error);
  const [selectedId, setSelectedId] = useState<BookId | null>(null);
  const cardElements = useRef(new Map<BookId, HTMLButtonElement>());

  const sorted = useMemo(() => sortBooks(books), [books]);
  // 選んでいる本がなければ（最初、または、一覧から消えたとき）、先頭
  const foundIndex = sorted.findIndex((book) => book.id === selectedId);
  const selectedIndex = foundIndex >= 0 ? foundIndex : 0;

  const hasBooks = sorted.length > 0;
  const showLoading = !hasBooks && (status === 'idle' || status === 'loading');
  const showEmpty = !hasBooks && status === 'ready';

  const handleKeyDown = (event: KeyboardEvent<HTMLUListElement>): void => {
    if (
      !isArrowKey(event.key) ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey
    ) {
      return;
    }
    // 矢印キーでは、一覧をスクロールしない（選択が動けば、フォーカスが、見える位置まで、スクロールする）
    event.preventDefault();
    const next =
      sorted[
        moveSelection(selectedIndex, event.key, countColumns(event.currentTarget), sorted.length)
      ];
    if (next === undefined) {
      return;
    }
    setSelectedId(next.id);
    cardElements.current.get(next.id)?.focus();
  };

  return (
    <div className="library-screen" data-testid="library-screen">
      <header className="library-toolbar" data-testid="library-toolbar" />
      <main className="library-main">
        {error === null ? null : (
          <div
            className="library-error"
            data-testid="library-error"
            data-error-code={error.code}
            role="alert"
          >
            <p className="library-error-headline">{LIBRARY_MESSAGES.loadFailed}</p>
            <button
              type="button"
              className="library-retry"
              data-testid="library-retry"
              onClick={() => {
                void libraryService.load();
              }}
            >
              {LIBRARY_MESSAGES.retry}
            </button>
            {error.code === 'SCHEMA_UNKNOWN' ? (
              <p className="library-error-guidance" data-testid="library-error-guidance">
                {SCHEMA_UNKNOWN_MESSAGE}
              </p>
            ) : null}
          </div>
        )}
        {showLoading ? (
          <p className="library-loading" data-testid="library-loading" role="status">
            {LIBRARY_MESSAGES.loading}
          </p>
        ) : null}
        {showEmpty ? (
          <p className="library-empty" data-testid="library-empty">
            {LIBRARY_MESSAGES.empty}
          </p>
        ) : null}
        {hasBooks ? (
          <ul className="library-grid" data-testid="library-grid" onKeyDown={handleKeyDown}>
            {sorted.map((book, index) => (
              <li key={book.id} className="library-grid-item">
                <BookCard
                  book={book}
                  progress={progress.get(book.id)}
                  coverUrl={book.coverPath === null ? null : coverUrl(book.id)}
                  tabStop={index === selectedIndex}
                  onSelect={() => {
                    setSelectedId(book.id);
                  }}
                  buttonRef={(element) => {
                    if (element === null) {
                      cardElements.current.delete(book.id);
                    } else {
                      cardElements.current.set(book.id, element);
                    }
                  }}
                />
              </li>
            ))}
          </ul>
        ) : null}
      </main>
    </div>
  );
}
