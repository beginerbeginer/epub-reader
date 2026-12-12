import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, ReactElement } from 'react';
import { useStore } from 'zustand';
import type { BookId } from '../../shared/types/ids.ts';
import { isArrowKey, moveSelection } from '../domain/grid-navigation.ts';
import { sortBooks } from '../domain/ordering.ts';
import type { LibraryService } from '../application/services/library-service.ts';
import type { Stores } from '../state/stores.ts';
import { BookCard } from './book-card.tsx';
import { ImportButton } from './import-button.tsx';
import { ImportResultDialog } from './import-result-dialog.tsx';
import { installLibraryKeys } from './library-keys.ts';
import { importProgressMessage, LIBRARY_MESSAGES, SCHEMA_UNKNOWN_MESSAGE } from './messages.ts';

// S-01 蔵書の画面（UI設計書§3.1、詳細設計§11.8。M3-03c・M3-04b1・M3-04b2・M3-03d）：ツールバー（［取り込む］と進行表示）、読み込み中・
// 読み込み失敗・0 冊の表示、カードの並び（矢印キーで選ぶ）、取り込みの結果（D-01）。蔵書の状態（`libraryStore`）を読んで描き、
// ［再試行］と、取り込みの入口（［取り込む］・`Cmd+O`）だけを、窓口へ返す。
//
// あえてやらなかったこと：
// - ツールバーの［データ管理］と絞り込み欄。［データ管理］は M3-16、絞り込み欄は M4-08 が置く。
// - ドロップの枠（M3-04b3）。ここは、取り込みの入口と、取り込み中の表示と、結果（D-01）まで。
// - D-01 を開くかどうかを、`uiStore`（`dialog`）に持つこと。開くかどうかは、`lastImport` が空かどうかで決まる（同じことを、2 か所に
//   持たない）。閉じる操作は、`libraryStore.dismissImportResult()` だけ。
// - `pick()` の結果（`Result`）を、画面が読むこと。成功は `lastImport`（D-01）、失敗は通知（M3-15）に、`LibrarySink` が入れる。
//   画面が読むと、同じ結果を、2 か所で扱う。
// - 取り込みを始める印（ダイアログを開いている間）を、`useState` にすること。ダイアログを開いている間は、macOS のシートで、
//   ウインドウが操作できない。見た目を変える必要がなく、描き直しも要らない（`useRef`）。
// - 削除（M3-05）。
// - 本を開く動き（M3-03d）を、この画面が持つこと。画面は、押されたカードの本の ID を、`onOpenBook` で渡すだけ。開く順序（画面を
//   切り替え、描画が終わってから開き、記録する）は、画面をまたぐ操作（`ReaderActions.openBook`。§11.5）が持つ。
// - 押したカードの本を開くのに、選択（`selectedId`）を読むこと。選択は、フォーカスの見た目の状態で、押したカードとは限らない
//   （フォーカスを動かさずに押されることもある）。カードごとに、その本の ID を閉じ込めて、渡す。
// - `onOpenBook` の結果（`Result`）を、画面が読むこと。開けなかったときの失敗は、`openBook` が、通知にする。
// - 押したあとに、カードの押し直しを、受けないようにすること。最初の押下で、画面が読書の画面に替わり（同期。`flushSync`）、
//   この画面は、外れる。続けて届くクリックの相手は、もうない。
// - 選択を `libraryStore` に置くこと。選択は、この画面が出ている間だけの、見た目の状態（`useState`）。
// - 矢印キーを、`document` で受けること。ツールバーの入力欄など、一覧の外の矢印キーを、横取りしてしまう。
//   一覧の入れ物の `keydown` で受ければ、フォーカスが一覧の中にあるときだけ働く。
// - カードの位置から、1 行のカードの数を数えること。行の折り返しが、CSS の設定と食い違う。計算済みの
//   `grid-template-columns` の、トラックの数を読む。
// - 一覧の仮想化（見えるカードだけを描く）。蔵書は数千冊までを見込む（個人用）。表紙は、画像の遅延読み込みにする。
// - `Home`・`End`・`PageUp`・`PageDown`。UI設計書§6.2 にない。

export interface LibraryScreenProps {
  stores: Pick<Stores, 'library'>;
  libraryService: Pick<LibraryService, 'load' | 'pick'>;
  /** 表紙の画像の URL（`StoragePort.coverUrl`）。`coverPath` が `null` の本には、呼ばない。 */
  coverUrl: (bookId: BookId) => string | null;
  /** カードを押した（クリック・`Enter`・`Space`）。その本を開く（`ReaderActions.openBook`）。結果は読まない（M3-03d）。 */
  onOpenBook: (bookId: BookId) => void;
}

/** カードの並び（CSS のグリッド）の、1 行のカードの数。計算済みのスタイルの、列のトラックの数。 */
function countColumns(grid: HTMLElement): number {
  return getComputedStyle(grid).gridTemplateColumns.split(' ').length;
}

export function LibraryScreen({
  stores,
  libraryService,
  coverUrl,
  onOpenBook,
}: LibraryScreenProps): ReactElement {
  const books = useStore(stores.library, (state) => state.books);
  const progress = useStore(stores.library, (state) => state.progress);
  const status = useStore(stores.library, (state) => state.status);
  const error = useStore(stores.library, (state) => state.error);
  const importing = useStore(stores.library, (state) => state.importing);
  const importProgress = useStore(stores.library, (state) => state.importProgress);
  const lastImport = useStore(stores.library, (state) => state.lastImport);
  const [selectedId, setSelectedId] = useState<BookId | null>(null);
  const cardElements = useRef(new Map<BookId, HTMLButtonElement>());
  // ファイル選択のダイアログを開く呼び出し（`pick()`）が、終わっていないあいだ、真
  const picking = useRef(false);
  // ツールバーの［取り込む］。D-01 を閉じたとき、戻り先がなくなっていれば、ここにフォーカスを戻す
  const importButtonRef = useRef<HTMLButtonElement>(null);

  // 取り込みを始める（［取り込む］と `Cmd+O` から）。押した時点の `importing` と `lastImport`（D-01 を開いている間は、空でない）を、
  // ストアから読み直す：キーの受け口は、描き直しの前の値を握っていることがある。取り込み中も、結果（D-01）を開いている間も、
  // 何もしない（ファイル選択は 1 つしか開かない。2 つめを、`BUSY` の通知にしない）。結果は読まない：取り込みの状態と失敗の通知は、
  // `LibrarySink` が、ストアに入れる
  const startPick = useCallback((): void => {
    const state = stores.library.getState();
    if (state.importing || state.lastImport !== null || picking.current) return;
    picking.current = true;
    // 例外は、捨てない（`finally` は、印を下ろすだけ）。ポートの不具合を、隠さない
    void libraryService.pick().finally(() => {
      picking.current = false;
    });
  }, [stores, libraryService]);

  // `Cmd+O`：この画面が出ている間だけ受ける
  useEffect(() => installLibraryKeys(document, startPick), [startPick]);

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
      <header className="library-toolbar" data-testid="library-toolbar">
        <ImportButton
          testId="import-button"
          busy={importing}
          onPress={startPick}
          buttonRef={importButtonRef}
        />
        {importProgress === null ? null : (
          <span className="library-import-progress" data-testid="import-progress" role="status">
            {importProgressMessage(importProgress)}
          </span>
        )}
      </header>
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
          <div className="library-empty" data-testid="library-empty">
            <p className="library-empty-message" data-testid="library-empty-message">
              {LIBRARY_MESSAGES.empty}
            </p>
            <ImportButton
              testId="library-empty-import-button"
              busy={importing}
              onPress={startPick}
            />
          </div>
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
                  onOpen={() => {
                    onOpenBook(book.id);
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
      {lastImport === null ? null : (
        <ImportResultDialog
          outcomes={lastImport}
          onClose={() => {
            stores.library.getState().dismissImportResult();
          }}
          fallbackFocus={importButtonRef}
        />
      )}
    </div>
  );
}
