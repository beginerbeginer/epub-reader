import type { LibrarySink } from '../application/services/library-service.ts';
import type { Stores } from './stores.ts';

// LibraryService が書く先（LibrarySink）を、ストアにつなぐ部品（詳細設計§11.2、§11.3。読み込みは M3-03b、取り込みは M3-04a、
// 本を開いたことの記録は M3-03d）。
//
// あえてやらなかったこと：
// - 読み込みの失敗を、通知帯（uiStore の通知）に出すこと。失敗は、蔵書の画面の中の表示と［再試行］で伝える（UI設計書§3.1）。
//   通知帯にも出すと、同じ失敗が 2 か所に出る。`loadFailed` が書くのは libraryStore だけ。
// - 取り込みの失敗を、libraryStore に置くこと。取り込みの失敗には、蔵書の画面の中に出す場所がない（一覧は、読み込めている）。
//   通知帯（uiStore）に出す。
// - 記録の失敗（`markOpenedFailed`）で、読書を止める・開き直すこと。記録は、蔵書の並びのための補助の情報で、本は、すでに開いて
//   いる。通知にして、読書は続ける。

/** 取り込みの失敗の通知の id。続けて失敗しても、通知は 1 件に置き換わる（uiStore の `pushNotice`）。 */
const IMPORT_FAILED_NOTICE_ID = 'import-failed';
/** 本を開いたことを記録できなかった、失敗の通知の id。続けて失敗しても、通知は 1 件に置き換わる。 */
const MARK_OPENED_FAILED_NOTICE_ID = 'mark-opened-failed';

export function createLibrarySink(stores: Pick<Stores, 'library' | 'ui'>): LibrarySink {
  return {
    loading: () => {
      stores.library.getState().startLoading();
    },
    loaded: (books, progress) => {
      stores.library.getState().finishLoading(books, progress);
    },
    loadFailed: (error) => {
      stores.library.getState().failLoading(error);
    },
    importStarted: (total) => {
      stores.library.getState().startImport(total);
    },
    importProgress: (current) => {
      stores.library.getState().advanceImport(current);
    },
    importFinished: (outcomes) => {
      stores.library.getState().finishImport(outcomes);
    },
    importFailed: (error) => {
      stores.ui.getState().pushNotice({
        id: IMPORT_FAILED_NOTICE_ID,
        code: error.code,
        ...(error.detail === undefined ? {} : { detail: error.detail }),
        retryable: false,
        dismissible: true,
      });
    },
    opened: (bookId, at) => {
      stores.library.getState().markBookOpened(bookId, at);
    },
    markOpenedFailed: (error) => {
      stores.ui.getState().pushNotice({
        id: MARK_OPENED_FAILED_NOTICE_ID,
        code: error.code,
        ...(error.detail === undefined ? {} : { detail: error.detail }),
        retryable: false,
        dismissible: true,
      });
    },
  };
}
