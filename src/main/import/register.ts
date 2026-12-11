// 蔵書への登録（詳細設計§9.4.2。M2-08c）：検査と書誌の取り出しが済んだ作業コピーを、蔵書に加える。
// 確定点は、索引（`library.json`）に、この本を 1 件加えた置き換えが成功した時点（基本設計§6.4）。それまでの配置は、
// 索引から参照されないゴミで、途中で止まっても、起動時の回収（§8.5）が消す。
//
// あえてやらなかったこと：
// - 作業コピーの SHA-256 が、`book.id` と一致するかの再計算。もう一度、全体を読むことになる。`id` は、呼ぶ側が、
//   `copyToWorkArea` の結果を、そのまま渡す。
// - `workPath` が、作業領域の中にあるかの検査。渡すのは、main の中の、自分が作ったパスだけ（renderer から、パスは来ない）。
// - 配置先を、一時の名前で作って、最後に名前を替えること。確定点は、索引の置き換え 1 つ。名前を替える操作は、確定点を 2 つにする。
// - 電源断への耐久性のための、`books/<id>/` と `books/` のフォルダの `fsync`。保証する障害は、アプリの異常終了（NFR-09）。
// - 作業コピーを、`copyFile` で複製すること。容量が、一時的に倍になり、時間もかかる。同じボリュームの中の `rename` なら、ない。
// - 削除の回収が保留中の、同じ ID の再登録。登録の前に、保留中の回収を終えるのは、M2-09。ここでは、前の残りを消すだけ。
// - `duplicate` のときの、既存の本の更新。既存の本と注釈は、変えない（FR-LIB-07）。
import { mkdir, rm } from 'node:fs/promises';
import { SCHEMA_VERSION } from '../../shared/constants.ts';
import { err, ok } from '../../shared/result.ts';
import type { Result } from '../../shared/result.ts';
import type { Book, CoverExtension } from '../../shared/types/book.ts';
import type { AppError } from '../../shared/types/errors.ts';
import type { BookId } from '../../shared/types/ids.ts';
import type { BookUserData } from '../../shared/types/user-data.ts';
import { appErrorOf, nodeAtomicFs, writeFileAtomic } from '../storage/atomic-write.ts';
import type { AtomicFs } from '../storage/atomic-write.ts';
import { noCrashPoint } from '../storage/crash-point.ts';
import type { CrashPoint } from '../storage/crash-point.ts';
import { parseBook } from '../storage/data-files.ts';
import {
  bookDirPath,
  bookFilePath,
  coverFilePath,
  coverRelativePath,
  userdataDirPath,
  userdataFilePath,
} from '../storage/data-layout.ts';
import { writeJsonFile } from '../storage/json-file.ts';
import type { LibraryStore } from '../storage/library-store.ts';

/** 配置のためのファイル操作（詳細設計§9.4.2）。§8.2 の 4 つの操作に、2 つを足す。 */
export interface PlaceFs extends AtomicFs {
  /** 親も作る。すでにあれば、そのまま。 */
  makeDirectory(path: string): Promise<void>;
  /** 中身ごと消す。なければ、何もしない。 */
  removeTree(path: string): Promise<void>;
}

export const nodePlaceFs: PlaceFs = {
  ...nodeAtomicFs,
  makeDirectory: async (path) => {
    await mkdir(path, { recursive: true });
  },
  removeTree: (path) => rm(path, { recursive: true, force: true }),
};

export interface BookToRegister {
  /** `id` は、作業コピーの SHA-256（§9.4.1）。`coverPath` は、`cover` から決める。 */
  book: Omit<Book, 'coverPath'>;
  /** 作業コピー。成功すると、`books/<id>/book.epub` へ移る。 */
  workPath: string;
  /** 表紙。なければ `null`（正常）。 */
  cover: { extension: CoverExtension; bytes: Uint8Array } | null;
}

export type RegisterOutcome = { kind: 'imported'; book: Book } | { kind: 'duplicate' };
export type RegisterFailure = 'DISK_FULL' | 'PERMISSION_DENIED';

export interface RegisterContext {
  /** 有効世代のフォルダ。 */
  generationRoot: string;
  store: LibraryStore;
  /** 既定は `noCrashPoint`（詳細設計§7.1「強制終了の地点」）。 */
  crashPoint?: CrashPoint;
  /** 既定は `nodePlaceFs`。試験が、段階ごとに、失敗を起こす。 */
  fs?: PlaceFs;
}

/** 初期の `userdata/<id>.json`（詳細設計§4.3）。M2-10 が、同じ形を作る必要が出たら、ここから切り出す。 */
const initialUserData = (bookId: BookId): BookUserData => ({
  schemaVersion: SCHEMA_VERSION,
  bookId,
  position: null,
  bookmarks: [],
  highlights: [],
});

/**
 * 失敗を、理由にする。容量と権限だけが、理由になる。それ以外（`EIO`・`EROFS`・索引の検査の失敗など）は、選んだファイルの
 * せいではなく、データフォルダの異常なので、`cause` を投げる（呼ぶ側が、呼び出し全体の失敗にする）。
 */
function failureOf(error: AppError, cause: unknown): RegisterFailure {
  if (error.code === 'DISK_FULL') return 'DISK_FULL';
  if (error.code === 'PERMISSION_DENIED') return 'PERMISSION_DENIED';
  throw cause;
}

/** `Result` で失敗を返す操作（`writeFileAtomic`・`replace`）の失敗を、理由にする。 */
const failureOfResult = (error: AppError): RegisterFailure =>
  failureOf(error, new Error(`蔵書への登録に失敗した（${error.code}）`));

export async function registerBook(
  input: BookToRegister,
  context: RegisterContext,
): Promise<Result<RegisterOutcome, RegisterFailure>> {
  const { generationRoot, store } = context;
  const fs = context.fs ?? nodePlaceFs;
  const crashPoint = context.crashPoint ?? noCrashPoint;

  crashPoint('import:after-copy');

  const { cover } = input;
  const checked = parseBook({
    ...input.book,
    coverPath: cover === null ? null : coverRelativePath(input.book.id, cover.extension),
  });
  // 呼ぶ側のまちがい（`coverPath` は、`cover` から決めるので、食い違いは起きない）。何も配置せずに、投げる
  if (!checked.ok) throw new Error(`登録する本の形が違う：${checked.error.detail}`);
  const book = checked.value;

  return store.transact(async (transaction): Promise<Result<RegisterOutcome, RegisterFailure>> => {
    if (transaction.books.some((existing) => existing.id === book.id)) {
      return ok({ kind: 'duplicate' });
    }

    const bookDir = bookDirPath(generationRoot, book.id);
    const userdataPath = userdataFilePath(generationRoot, book.id);
    let committed = false;
    try {
      // 索引にない ID の `books/<id>/` は、確定しなかった配置か、削除のあとの残りで、どちらもゴミ。前の表紙などが、再登録した本に
      // 混ざらないように、配置の前に消す。`userdata/<id>.json` は、消さずに、下の初期の中身で置き換える（前の注釈を、引き継がない）
      await fs.removeTree(bookDir);

      await fs.makeDirectory(bookDir);
      if (cover !== null) {
        const written = await writeFileAtomic(
          coverFilePath(generationRoot, book.id, cover.extension),
          cover.bytes,
          fs,
        );
        if (!written.ok) return err(failureOfResult(written.error));
      }
      await fs.makeDirectory(userdataDirPath(generationRoot));
      const userdata = await writeJsonFile(userdataPath, initialUserData(book.id), fs);
      if (!userdata.ok) return err(failureOfResult(userdata.error));
      // 同じボリュームの中の `rename`：原子的で、容量も増えない
      await fs.rename(input.workPath, bookFilePath(generationRoot, book.id));
      crashPoint('import:after-place');

      const replaced = await transaction.replace([...transaction.books, book]);
      if (!replaced.ok) return err(failureOfResult(replaced.error));
      // ここが確定点。以後の例外では、配置したものを消さない（登録した本の、本体と注釈を消してしまう）
      committed = true;
      crashPoint('import:after-index');
      return ok({ kind: 'imported', book });
    } catch (error) {
      return err(failureOf(appErrorOf(error), error));
    } finally {
      if (!committed) {
        // 消せなくても、元の失敗を返す。残ったものは、起動時の回収（§8.5）が消す
        await fs.removeTree(bookDir).catch(() => undefined);
        await fs.remove(userdataPath).catch(() => undefined);
      }
    }
  });
}
