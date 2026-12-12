import type { Result } from '../../shared/result.ts';
import type { AppError } from '../../shared/types/errors.ts';
import type { BookId } from '../../shared/types/ids.ts';
import type { LibraryService } from '../application/services/library-service.ts';
import type {
  OpenedBook,
  ReaderService,
  ReaderSink,
} from '../application/services/reader-service.ts';
import type { Stores } from '../state/stores.ts';
import type { Screen } from '../state/ui-store.ts';

// 画面をまたぐ操作（詳細設計§11.5。M3-07b-2）：本を開く、蔵書へ戻る。
// 開く順序（画面を出し、描画が終わってから、窓口の `open` を呼ぶ）を、ここに集める。エンジンは、`open` の前に、
// 入れ物から色の変数を読む（§11.2「UI が守る順序」）ので、入れ物が画面に置かれてからでないと、開けない。
// 開けたら、蔵書の窓口で、最終閲覧日時を記録する（M3-03d）。
//
// あえてやらなかったこと：
// - `ReaderScreen` が、自分で `open` を呼ぶこと。画面ごとに順序を守る仕組みを持つと、守り忘れる。
// - `flushSync` を、ここで直接 import すること。単体試験は Node 環境（DOM なし）で、「描画が終わってから開く」順序を
//   確かめられなくなる。`flush` を引数で受け取り、`mountApp` が `flushSync` を渡す。
// - 開けなかったときに、読書の画面を、空のまま残すこと。蔵書の画面へ戻し、失敗は通知にする。
// - 閉じるのに失敗したとき、蔵書へ戻らないこと。窓口は、片付けを済ませてから失敗を返す（§11.2）ので、戻っても
//   読書の状態は残らない。留めると、読書の画面から出られなくなる。
// - 最終閲覧日時の記録を、`open` の前にすること。開けなかった本が、蔵書の先頭に出る。
// - 最終閲覧日時の記録を、読書の窓口（`ReaderService.open`）の中でやること。読書の窓口が、蔵書の索引の保存を知ることに
//   なる。2 つの窓口を呼ぶ順序は、画面をまたぐ操作（ここ）が持つ。
// - 記録の結果を、ここで読むこと。失敗は、蔵書の窓口が、通知にする（`LibrarySink.markOpenedFailed`）。ここで通知にすると、
//   同じ失敗が 2 回出る。記録に失敗しても、本は開いている。読書は続ける。

export interface ReaderActionsDeps {
  stores: Pick<Stores, 'ui'>;
  readerService: Pick<ReaderService, 'open' | 'close'>;
  /** 蔵書の窓口。本を開けたときの、最終閲覧日時の記録（M3-03d）。 */
  library: Pick<LibraryService, 'markOpened'>;
  sink: Pick<ReaderSink, 'failed'>;
  /** 渡した更新を、描画が終わるまで終えてから戻る。実物は React の `flushSync`。 */
  flush: (update: () => void) => void;
}

export interface ReaderActions {
  /**
   * 本を開く。開けなければ、蔵書の画面へ戻し、失敗を通知にして、失敗を返す。開けたら、最終閲覧日時を記録してから戻る
   * （記録の失敗は、返さない。窓口が通知にする）。
   */
  openBook: (bookId: BookId) => Promise<Result<OpenedBook, AppError>>;
  /** 本を閉じて、蔵書の画面へ戻る。閉じるのに失敗しても、戻る（失敗は通知にする）。 */
  backToLibrary: () => Promise<void>;
}

export function createReaderActions({
  stores,
  readerService,
  library,
  sink,
  flush,
}: ReaderActionsDeps): ReaderActions {
  const showScreen = (screen: Screen): void => {
    stores.ui.getState().showScreen(screen);
  };

  return {
    openBook: async (bookId) => {
      flush(() => {
        showScreen('reader');
      });
      const opened = await readerService.open(bookId);
      if (!opened.ok) {
        showScreen('library');
        sink.failed(opened.error);
        return opened;
      }
      await library.markOpened(bookId);
      return opened;
    },
    backToLibrary: async () => {
      const closed = await readerService.close();
      if (!closed.ok) sink.failed(closed.error);
      showScreen('library');
    },
  };
}
