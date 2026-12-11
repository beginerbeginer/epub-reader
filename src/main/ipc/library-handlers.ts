import type { DataSessionSource } from '../storage/data-session.ts';
import type { IpcHandlers } from './register.ts';

// 蔵書を返す経路 `library:load` の処理（詳細設計§6.5「取り込みと蔵書の経路の処理」。M2-08e1）。Electron に依存しない。
//
// あえてやらなかったこと：
// - 並べ替え（最終閲覧日時の降順など。FR-LIB-03）。並べるのは、画面の側（M3-03）。索引の並びのまま返す。
// - 返す前に、ディスクから索引を読み直すこと。書き手は main だけ（基本設計§6.4）で、メモリの索引が正（§8.3.1）。
// - 索引の配列を、そのまま返すこと。索引の配列は凍結してある（読む側の書き換えを、例外で気づけるように）が、この経路の
//   出力の型は、書き換えられる配列。写しにして返せば、型のとおりに、画面（に届く値）は、書き換えても、索引に響かない。

export interface LibraryHandlerDeps {
  /** データフォルダの束。使えないときは、その失敗を、そのまま画面に返す。 */
  readonly session: DataSessionSource;
}

export function createLibraryHandlers(deps: LibraryHandlerDeps): Pick<IpcHandlers, 'library:load'> {
  return {
    'library:load': () => {
      const session = deps.session();
      if (!session.ok) return Promise.resolve(session);
      return Promise.resolve({ ok: true, value: [...session.value.store.list()] });
    },
  };
}
