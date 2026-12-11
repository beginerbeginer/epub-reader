import { ok } from '../../../shared/result.ts';
import type { Result } from '../../../shared/result.ts';
import type { Book } from '../../../shared/types/book.ts';
import type { AppError } from '../../../shared/types/errors.ts';
import type { BookId } from '../../../shared/types/ids.ts';
import type { StoragePort } from '../ports/storage-port.ts';

// 蔵書の窓口（詳細設計§11.2「LibraryService の作り」。M3-03b）。いまは `load` だけ。取り込み（M3-04a）と削除（M3-05）は、
// 使うタスクで足す。
//
// あえてやらなかったこと：
// - 進捗を、蔵書を表示したあとで読むこと。表示が 2 回になり、進捗の欄が、一瞬、すべて「未読」に見える。蔵書は、個人用で、
//   数百冊までを見込む（1 冊の読書データの読み込みは軽い）。遅いと分かってから、足す。
// - 進捗を、蔵書の索引（`library.json`）に持たせること。位置を保存するたびに、索引も書くことになり、2 つのファイルの
//   書き込みが、そろわなくなる（NFR-09）。
// - 同時に呼ばれた `load()` を、1 つにまとめること。取り込みのあとの読み込み（M3-04）が、始まったばかりの読み込みの結果
//   （取り込む前の蔵書）を、受け取ってしまう。
// - 失敗の自動の再試行。［再試行］は、利用者が押す（UI設計書§3.1）。
// - 1 冊の読書データの失敗を、画面に出すこと。蔵書の一覧を読めたことが先で、その本の失敗は、開いたときに分かる。
// - 保存先（`StoragePort`）が投げる例外を、捕まえること。ポートは、失敗を例外でなく `Result` で返す約束で、例外は、
//   アダプタの不具合。捕まえると、本物の不具合が「読み込み失敗」の表示に隠れる。

/** LibraryService が、蔵書の画面の状態を書き込む先。`state/library-sink.ts` が、libraryStore につなぐ。 */
export interface LibrarySink {
  /** 読み込みを始めた。 */
  loading: () => void;
  /** 読み込めた。`progress` は、読書位置のある本だけ（0〜1）。 */
  loaded: (books: Book[], progress: ReadonlyMap<BookId, number>) => void;
  /** 蔵書を読み込めなかった。 */
  loadFailed: (error: AppError) => void;
}

export interface LibraryServiceDeps {
  storage: Pick<StoragePort, 'loadLibrary' | 'loadUserData'>;
  sink: LibrarySink;
}

export interface LibraryService {
  /** 蔵書と、各本の進捗を読み込んで、`sink` に渡す。成功は、本（`loadLibrary` が返した順）を返す。 */
  load: () => Promise<Result<Book[], AppError>>;
}

export function createLibraryService({ storage, sink }: LibraryServiceDeps): LibraryService {
  /** 最後に始めた `load()` の番号。古い `load()` が、新しい結果を上書きしないための印。 */
  let latest = 0;

  /** 本ごとの読書位置の進捗。読書位置のない本と、読書データを読めなかった本は、入れない。 */
  async function readProgress(books: readonly Book[]): Promise<ReadonlyMap<BookId, number>> {
    const entries = await Promise.all(
      books.map(async (book) => ({ id: book.id, userData: await storage.loadUserData(book.id) })),
    );
    const progress = new Map<BookId, number>();
    for (const { id, userData } of entries) {
      if (!userData.ok) continue;
      const { position } = userData.value;
      if (position !== null) progress.set(id, position.progress);
    }
    return progress;
  }

  async function load(): Promise<Result<Book[], AppError>> {
    latest += 1;
    const mine = latest;
    sink.loading();
    const library = await storage.loadLibrary();
    if (!library.ok) {
      if (mine === latest) sink.loadFailed(library.error);
      return library;
    }
    const progress = await readProgress(library.value);
    if (mine === latest) sink.loaded(library.value, progress);
    return ok(library.value);
  }

  return { load };
}
