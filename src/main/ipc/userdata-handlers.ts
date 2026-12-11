import { err, ok } from '../../shared/result.ts';
import type { Result } from '../../shared/result.ts';
import type { AppError } from '../../shared/types/errors.ts';
import type { BookId } from '../../shared/types/ids.ts';
import type { DataSessionSource } from '../storage/data-session.ts';
import type { UserDataStore } from '../storage/userdata-store.ts';
import type { IpcHandlers } from './register.ts';

// 読書データの 6 経路（`userdata:*`）の処理（詳細設計§6.5「読書データの経路の処理」。M2-10b）。Electron に依存しない。
// どの経路も、データフォルダの束（`DataSession`）を尋ね、蔵書の索引にある本かを確かめてから、書き手（`UserDataStore`。§8.4）に渡す。
//
// あえてやらなかったこと：
// - 蔵書にある本かの確認を、書き手の中でやること。書き手は、蔵書（索引）を知らない。索引は `LibraryStore` の持ち物。
// - 「確かめる」から「書き込みが終わる」までの間に、本が削除される（M2-09）のを防ぐこと。残った `userdata/<bookId>.json` は、
//   索引にない本のファイルとして、次の起動で回収される（§8.5 の 3）。削除の側（M2-09）が、書き込みの列を待つかは、そこで決める。
// - 書き手が返す値の複製。書き手は、呼ぶたびに、読んで作った新しい値を返す。
// - 書き込みの成功を、画面に先に返して、あとで書くこと。成功は、置き換えが済んだことを表す（NFR-09。画面が「保存した」と
//   表示してよいのは、強制終了のあとも残る、確定のあと）。

/** 蔵書の索引にない本への呼び出しの失敗（§5.2 の契約）。受け取った側が書き換えても、次の結果に響かないよう、呼ぶたびに作る。 */
const notInLibrary = (): AppError => ({ code: 'NOT_FOUND', detail: 'BOOK_NOT_IN_LIBRARY' });

export type UserDataChannel =
  | 'userdata:load'
  | 'userdata:savePosition'
  | 'userdata:upsertBookmark'
  | 'userdata:deleteBookmark'
  | 'userdata:upsertHighlight'
  | 'userdata:deleteHighlight';

export interface UserDataHandlerDeps {
  /** データフォルダの束。使えないときは、その失敗を、そのまま画面に返す。 */
  readonly session: DataSessionSource;
}

/** 値のない成功の型を、経路の出力（`undefined`）にそろえる。失敗は、そのまま。 */
const done = (result: Result<void, AppError>): Result<undefined, AppError> =>
  result.ok ? ok(undefined) : result;

export function createUserDataHandlers(
  deps: UserDataHandlerDeps,
): Pick<IpcHandlers, UserDataChannel> {
  /** 束を尋ね、蔵書にある本なら、`run` に、書き手を渡す。 */
  async function withBook<T>(
    bookId: BookId,
    run: (userData: UserDataStore) => Promise<Result<T, AppError>>,
  ): Promise<Result<T, AppError>> {
    const session = deps.session();
    if (!session.ok) return session;
    if (!session.value.store.list().some((book) => book.id === bookId)) return err(notInLibrary());
    return run(session.value.userData);
  }

  return {
    'userdata:load': ({ bookId }) => withBook(bookId, (userData) => userData.load(bookId)),

    'userdata:savePosition': ({ bookId, position }) =>
      withBook(bookId, async (userData) => done(await userData.savePosition(bookId, position))),

    'userdata:upsertBookmark': ({ bookId, bookmark }) =>
      withBook(bookId, async (userData) => done(await userData.upsertBookmark(bookId, bookmark))),

    'userdata:deleteBookmark': ({ bookId, id }) =>
      withBook(bookId, async (userData) => done(await userData.deleteBookmark(bookId, id))),

    'userdata:upsertHighlight': ({ bookId, highlight }) =>
      withBook(bookId, async (userData) => done(await userData.upsertHighlight(bookId, highlight))),

    'userdata:deleteHighlight': ({ bookId, id }) =>
      withBook(bookId, async (userData) => done(await userData.deleteHighlight(bookId, id))),
  };
}
