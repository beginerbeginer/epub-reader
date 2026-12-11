import type { LibrarySink } from '../application/services/library-service.ts';
import type { Stores } from './stores.ts';

// LibraryService が書く先（LibrarySink）を、libraryStore につなぐ部品（詳細設計§11.2、§11.3。M3-03b）。
//
// あえてやらなかったこと：
// - 読み込みの失敗を、通知帯（uiStore の通知）に出すこと。失敗は、蔵書の画面の中の表示と［再試行］で伝える（UI設計書§3.1）。
//   通知帯にも出すと、同じ失敗が 2 か所に出る。書くのは libraryStore だけ。

export function createLibrarySink(stores: Pick<Stores, 'library'>): LibrarySink {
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
  };
}
