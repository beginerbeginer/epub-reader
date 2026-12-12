import { err, ok } from '../../shared/result.ts';
import type { Result } from '../../shared/result.ts';
import type { AppError } from '../../shared/types/errors.ts';
import type { DataSessionSource } from '../storage/data-session.ts';
import { notInLibrary } from './not-in-library.ts';
import type { IpcHandlers } from './register.ts';

// 蔵書を返す経路 `library:load` と、本を開いたことを索引に記す経路 `library:markOpened` の処理（詳細設計§6.5「取り込みと蔵書の
// 経路の処理」。M2-08e1・M2-10c）。Electron に依存しない。
//
// あえてやらなかったこと：
// - 並べ替え（最終閲覧日時の降順など。FR-LIB-03）。並べるのは、画面の側（M3-03）。索引の並びのまま返す。
// - 返す前に、ディスクから索引を読み直すこと。書き手は main だけ（基本設計§6.4）で、メモリの索引が正（§8.3.1）。
// - 索引の配列を、そのまま返すこと。索引の配列は凍結してある（読む側の書き換えを、例外で気づけるように）が、この経路の
//   出力の型は、書き換えられる配列。写しにして返せば、型のとおりに、画面（に届く値）は、書き換えても、索引に響かない。
// - `library:markOpened` で、本の有無を、`transact` の外（`store.list()`）で確かめること。確かめてから書くまでの間に、取り込み・
//   削除が索引を替えると、古い索引から作った置き換えが、足された本を消す（更新の取りこぼし）。確かめるのも、新しい索引を作るのも、
//   `transact`（索引の更新の列）の中でやる。
// - `library:markOpened` で、同じ `at` のとき書き込みを省くこと、いまの `lastOpenedAt` より古い `at` を断ること。呼ぶのは、本を
//   開くたびの 1 回で、省く分岐の費用に見合わない。OS の時計が戻ったとき、断ると、最後に開いた本が先頭に来なくなる。
// - `library:markOpened` で、読書データ（`userdata/<bookId>.json`）に書くこと。最終閲覧日時は、索引（`Book`）の項目。

export interface LibraryHandlerDeps {
  /** データフォルダの束。使えないときは、その失敗を、そのまま画面に返す。 */
  readonly session: DataSessionSource;
}

export function createLibraryHandlers(
  deps: LibraryHandlerDeps,
): Pick<IpcHandlers, 'library:load' | 'library:markOpened'> {
  return {
    'library:load': () => {
      const session = deps.session();
      if (!session.ok) return Promise.resolve(session);
      return Promise.resolve({ ok: true, value: [...session.value.store.list()] });
    },

    'library:markOpened': ({ bookId, at }) => {
      const session = deps.session();
      if (!session.ok) return Promise.resolve(session);
      return session.value.store.transact(
        async (transaction): Promise<Result<undefined, AppError>> => {
          if (!transaction.books.some((book) => book.id === bookId)) return err(notInLibrary());
          const replaced = await transaction.replace(
            transaction.books.map((book) =>
              book.id === bookId ? { ...book, lastOpenedAt: at } : book,
            ),
          );
          return replaced.ok ? ok(undefined) : replaced;
        },
      );
    },
  };
}
