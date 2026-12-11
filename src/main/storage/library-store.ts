// 蔵書の索引（詳細設計§8.3.1。M2-08c）：`library.json` を、メモリに持ち、`library` のキュー（§8.3）で直列に更新する。
// 取り込み（`import/register.ts`）も、削除（M2-09）も、この入口で、索引を変える。
//
// あえてやらなかったこと：
// - `list()` を、キューに通すこと。`replace` が成功するまで、メモリは変わらないので、いつ読んでも、確定した索引になる。
//   取り込みの途中でも、一覧を待たせない。
// - ディスクから、毎回、読み直すこと。書き手は main だけ（基本設計§6.4）。メモリが正。
// - `add`・`remove` のような、1 件ずつの操作を持つこと。取り込みは、「同じ ID があるかを確かめる → 配置する → 加える」の
//   間に、別の処理が入る。呼ぶ側が、`transact` の中で、索引を読んで、新しい索引を作る。
// - 壊れた索引を書かないことを、呼ぶ側の注意に任せること。書いたあと、次の起動で、蔵書の全体が読めなくなる。書く入口で、
//   読むときと同じ検査（`parseLibraryFile`）をする。
// - `list()` を、読むたびに、複製して返すこと。索引が持つ本は、複製して凍結してあるので、複製の費用がなく、読む側が書き換えようと
//   すると、黙って索引が壊れずに、例外で気づける。検査（`parseLibraryFile`）の結果は、入れ子の配列（`authors`）を、入力と共有する
//   ので、検査を通っただけでは、呼ぶ側の配列と切り離せない。
import { SCHEMA_VERSION } from '../../shared/constants.ts';
import { err, ok } from '../../shared/result.ts';
import type { Result } from '../../shared/result.ts';
import type { Book } from '../../shared/types/book.ts';
import type { AppError } from '../../shared/types/errors.ts';
import type { AtomicFs } from './atomic-write.ts';
import { parseLibraryFile } from './data-files.ts';
import { libraryFilePath } from './data-layout.ts';
import { writeJsonFile } from './json-file.ts';
import { createWriteQueue } from './write-queue.ts';
import type { WriteQueue } from './write-queue.ts';

/**
 * 索引が持つ本の写し：`authors` の配列も複製して、本と配列を凍結する。呼ぶ側が持つ本と、同じ配列を指さない（あとから書き換えて、
 * `library.json` に書かずに、確定した索引が変わることがない）。読む側が、索引の本を書き換えようとすると、例外になる。
 */
function snapshotOf(book: Book): Book {
  const authors = [...book.authors];
  Object.freeze(authors);
  return Object.freeze({ ...book, authors });
}

const snapshotsOf = (books: readonly Book[]): readonly Book[] =>
  Object.freeze(books.map(snapshotOf));

/** 蔵書の索引を直列にするキューのキー（詳細設計§8.3）。 */
export const LIBRARY_QUEUE_KEY = 'library';

export interface LibraryTransaction {
  /** 呼んだ時点で確定している索引。`replace` が成功すると、新しい索引になる。 */
  readonly books: readonly Book[];
  /** 索引を `next` に置き換える。`library.json` を原子的に置き換え（§8.2）、成功したときだけ、メモリを替える。 */
  replace(next: readonly Book[]): Promise<Result<void, AppError>>;
}

export interface LibraryStore {
  /** 確定した索引（`replace` に成功したもの）。読むだけで、待たない。 */
  list(): readonly Book[];
  /** `library` のキューで、1 つずつ実行する。キューの中で、索引を読み、必要なら 1 回、置き換える。 */
  transact<T>(task: (transaction: LibraryTransaction) => Promise<T>): Promise<T>;
}

export interface LibraryStoreOptions {
  /** 有効世代のフォルダ（`library.json` を置く）。 */
  generationRoot: string;
  /** 検査ずみの索引（`openDataFolder` の結果。詳細設計§8.1）。 */
  books: readonly Book[];
  /** 既定は新しいキュー。アプリは、1 つを共有する（終了時の待ち。§7.4）。 */
  queue?: WriteQueue;
  /** 試験が、失敗を起こすために差し替える（§8.2）。 */
  fs?: AtomicFs;
}

export function createLibraryStore(options: LibraryStoreOptions): LibraryStore {
  const queue = options.queue ?? createWriteQueue();
  const path = libraryFilePath(options.generationRoot);
  // 確定した索引。置き換えるたびに、新しい配列に替える（書き換えない）
  let books: readonly Book[] = snapshotsOf(options.books);

  const replace = async (next: readonly Book[]): Promise<Result<void, AppError>> => {
    // 検査を通った写しを、書いて、持つ。呼ぶ側が、あとで `next` を書き換えても、索引には響かない
    const checked = parseLibraryFile({ schemaVersion: SCHEMA_VERSION, books: next });
    if (!checked.ok) return err(checked.error);
    const written = await writeJsonFile(path, checked.value, options.fs);
    if (!written.ok) return written;
    books = snapshotsOf(checked.value.books);
    return ok(undefined);
  };

  return {
    list: () => books,
    transact: (task) =>
      queue.run(LIBRARY_QUEUE_KEY, () =>
        task({
          get books() {
            return books;
          },
          replace,
        }),
      ),
  };
}
