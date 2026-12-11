import { err, ok } from '../../shared/result.ts';
import type { Result } from '../../shared/result.ts';
import type { AppError } from '../../shared/types/errors.ts';
import type { OpenedDataFolder } from './data-folder.ts';
import type { DataFolderHolder } from './data-folder-holder.ts';
import { workPath } from './data-layout.ts';
import { createLibraryStore } from './library-store.ts';
import type { LibraryStore } from './library-store.ts';

// データフォルダを開いたあとの、書き手の束（詳細設計§6.5「取り込みと蔵書の経路の処理」。M2-08e1）。
// IPC の処理（蔵書の読み出し、取り込み。M2-09・M2-10 の削除・設定・読書データも）は、データフォルダが使えるかを、毎回ここで尋ね、
// 使えれば、有効世代のフォルダ・作業領域・蔵書の索引を受け取る。Electron に依存しない（試験は、Electron なしで動かす）。
//
// あえてやらなかったこと：
// - 蔵書の索引（`LibraryStore`）を、データフォルダの部品（`DataFolderHolder`。M2-04）の中で作ること。開けたかどうかだけを
//   知りたい呼び出し（プロトコルの `book`・`cover`）まで、索引の部品に依存する。索引は、書き手を使う処理が、束を通して取る。
// - 呼ぶたびに、索引を作り直すこと。持ち主が 2 つになると、取り込みの書き込みが、直列にならない（索引ごとにキューがあるので、
//   同じ本を同時に取り込むと、両方が登録される。§8.3）。同じ `opened` の間は、同じ索引を返す。
// - 束を、開く処理の完了のときに、1 度だけ作って、変数に置くこと。世代が替わる（復元。M5）と、前の世代の索引が残る。
//   `opened` が替わったことを、呼ぶたびに見て、替わっていれば作り直す。
// - 開く前（`pending`）に、仮の束（空の索引など）を返すこと。画面が、読めていないのに、空の蔵書を見ることになる。
//   本番では、画面は、データフォルダを開いたあとに作る（§7.1 の 4）ので、起きない。失敗にしておけば、順序を誤ったときに気づく。
// - 開けなかったときの失敗を、別の失敗に包み直すこと。画面が見る失敗の種類（`SCHEMA_UNKNOWN` など）が、開けなかった理由のまま届く。

/** 開く前の失敗の `detail`。 */
const NOT_OPEN_DETAIL = 'DATA_FOLDER_NOT_OPEN';

/** 書き手が使う、データフォルダの束。 */
export interface DataSession {
  /** 有効世代のフォルダ（`sets/<世代ID>`。§8.1）。 */
  readonly generationRoot: string;
  /** 取り込み・復元の作業領域（`ReaderData/work`）。まだ作られていなくてよい。 */
  readonly workDir: string;
  /** 蔵書の索引（§8.3.1）。 */
  readonly store: LibraryStore;
}

/** 呼ぶたびに、データフォルダの今の状態を見て、使える束か、使えない理由を返す。 */
export type DataSessionSource = () => Result<DataSession, AppError>;

interface CachedSession {
  readonly opened: OpenedDataFolder;
  readonly session: DataSession;
}

function sessionOf(opened: OpenedDataFolder): DataSession {
  return {
    generationRoot: opened.generationRoot,
    workDir: workPath(opened.root),
    store: createLibraryStore({
      generationRoot: opened.generationRoot,
      books: opened.library.books,
    }),
  };
}

export function createDataSessionSource(
  holder: Pick<DataFolderHolder, 'state'>,
): DataSessionSource {
  let cached: CachedSession | null = null;

  return () => {
    const state = holder.state();
    switch (state.kind) {
      case 'open': {
        let current = cached;
        if (current?.opened !== state.opened) {
          current = { opened: state.opened, session: sessionOf(state.opened) };
          cached = current;
        }
        return ok(current.session);
      }
      case 'unavailable':
        // 写しにして返す：受け取った側が書き換えても、部品の状態は変わらない
        return err({ ...state.error });
      case 'pending':
        return err({ code: 'IO', detail: NOT_OPEN_DETAIL });
    }
  };
}
