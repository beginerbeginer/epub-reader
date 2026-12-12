import { err, ok } from '../../shared/result.ts';
import type { Result } from '../../shared/result.ts';
import { SCHEMA_VERSION } from '../../shared/constants.ts';
import type { AppError } from '../../shared/types/errors.ts';
import type { AnnotationId, BookId, BookmarkId } from '../../shared/types/ids.ts';
import type {
  BookUserData,
  Bookmark,
  Highlight,
  ReadingPosition,
} from '../../shared/types/user-data.ts';
import { nodeAtomicFs } from './atomic-write.ts';
import type { AtomicFs } from './atomic-write.ts';
import { noCrashPoint } from './crash-point.ts';
import type { CrashPoint } from './crash-point.ts';
import { parseUserDataFile } from './data-files.ts';
import { userdataFilePath } from './data-layout.ts';
import { readJsonFile, writeJsonFile } from './json-file.ts';
import { createWriteQueue } from './write-queue.ts';
import type { WriteQueue } from './write-queue.ts';

// 本ごとの読書データ（`userdata/<bookId>.json`）の書き手（詳細設計§8.4。M2-10b）。位置・しおり・ハイライトを、1 件ずつ、
// 「読む → 該当の部分だけを変える → 原子的に置き換える」で更新する。本ごとのキュー `userdata:<bookId>`（§8.3）で直列にするので、
// 位置の保存と、しおりの追加が重なっても、後から書いたほうが、先の変更を消さない。
//
// あえてやらなかったこと：
// - 読んだ値を、メモリに持つこと。位置の保存は、数秒に 1 回で足りる（M3-12a の間引き）。小さな JSON の読み書きで済むので、
//   メモリとファイルの食い違いを抱えるほうが、高くつく。遅いと分かってから、足す。
// - 壊れたファイルを、空として読み直して、新しい中身で上書きすること。利用者のしおり・ハイライトを、黙って消す（§8.1 の方針）。
//   読めないファイル（壊れた・新しい版・別の本）は、書き換えずに、その失敗を返す。
// - `savePosition` で、古い位置（`updatedAt` が、いまの位置より前）を断ること。画面の側が、順に送る（M3-12a）。
//   時計が戻ると、保存できなくなる。
// - 同じ内容の `upsert` を、書かずに済ませること。内容が同じかを調べる手間に見合わない。冪等は、結果が同じであることで満たす。
// - 蔵書にある本かの確認。書き手は、蔵書（索引）を知らない。経路の処理（`ipc/userdata-handlers.ts`）が、索引で確かめて渡す。
// - `userdata/` のフォルダを作ること。世代を作るときに作ってある（§8.1）。なければ、データフォルダの異常で、`IO`（`ENOENT`）。
// - 本ごとのファイルを、位置・しおり・ハイライトの 3 つに分けること。取り込みが作る 1 つのファイルの形（§4.5）を、変えない。

/** 本ごとの書き込みの列のキー（詳細設計§8.3）。同じ本の読み書きは、このキーで、呼んだ順に 1 つずつ動く。 */
export const userdataQueueKey = (bookId: BookId): string => `userdata:${bookId}`;

export interface UserDataStore {
  /** 読書データを読む。ファイルがなければ、空の読書データ（ファイルは作らない）。壊れていれば、失敗。 */
  load(bookId: BookId): Promise<Result<BookUserData, AppError>>;
  /** 読書位置だけを更新する。しおり・ハイライトは、そのまま。 */
  savePosition(bookId: BookId, position: ReadingPosition): Promise<Result<void, AppError>>;
  /** 同じ `id` があれば、その場所で置き換え、なければ末尾に足す（冪等）。 */
  upsertBookmark(bookId: BookId, bookmark: Bookmark): Promise<Result<void, AppError>>;
  /** その `id` を除く。なくても成功する（何も書かない）。 */
  deleteBookmark(bookId: BookId, id: BookmarkId): Promise<Result<void, AppError>>;
  upsertHighlight(bookId: BookId, highlight: Highlight): Promise<Result<void, AppError>>;
  deleteHighlight(bookId: BookId, id: AnnotationId): Promise<Result<void, AppError>>;
}

export interface UserDataStoreOptions {
  /** 有効世代のフォルダ（`userdata/<bookId>.json` を置く）。 */
  generationRoot: string;
  /** 既定は新しいキュー。アプリは、蔵書の索引と、1 つを共有する（終了時の待ち。§7.4）。 */
  queue?: WriteQueue;
  /** 試験が、失敗を起こすために差し替える（§8.2）。 */
  fs?: AtomicFs;
  /** 既定は `noCrashPoint`（§7.1「強制終了の地点」）。 */
  crashPoint?: CrashPoint;
}

/** ファイルがない本の、読書データ（取り込みが作る初期の中身と同じ）。 */
const emptyUserData = (bookId: BookId): BookUserData => ({
  schemaVersion: SCHEMA_VERSION,
  bookId,
  position: null,
  bookmarks: [],
  highlights: [],
});

/** `id` を持つ項目を、同じ `id` があればその場所で置き換え、なければ末尾に足した、新しい並び。 */
function upserted<T extends { id: string }>(items: readonly T[], item: T): T[] {
  const index = items.findIndex((existing) => existing.id === item.id);
  if (index < 0) return [...items, item];
  return items.map((existing, position) => (position === index ? item : existing));
}

export function createUserDataStore(options: UserDataStoreOptions): UserDataStore {
  const queue = options.queue ?? createWriteQueue();
  const crashPoint = options.crashPoint ?? noCrashPoint;
  const baseFs = options.fs ?? nodeAtomicFs;
  // 置き換え（rename）の直前に、強制終了の地点を呼ぶ：そのとき、一時ファイルは、書いて・fsync して・閉じ終えている（§8.2）
  const fs: AtomicFs = {
    createExclusive: (path) => baseFs.createExclusive(path),
    rename: async (from, to) => {
      crashPoint('userdata:before-rename');
      await baseFs.rename(from, to);
    },
    remove: (path) => baseFs.remove(path),
    syncDirectory: (path) => baseFs.syncDirectory(path),
  };

  /** 現在の読書データを読む。ファイルがなければ、空。読めなければ（壊れた・新しい版・別の本）、その失敗。 */
  async function read(bookId: BookId): Promise<Result<BookUserData, AppError>> {
    const file = await readJsonFile(userdataFilePath(options.generationRoot, bookId));
    if (!file.ok) {
      return file.error.code === 'NOT_FOUND' ? ok(emptyUserData(bookId)) : err(file.error);
    }
    return parseUserDataFile(file.value, bookId);
  }

  /**
   * 読む → `change` で変える → 検査して（読むときと同じ検査）→ 置き換える、を、その本のキューの中で行う。
   * `change` が `null` を返したら、変えるものがないので、何も書かない。
   */
  function update(
    bookId: BookId,
    change: (current: BookUserData) => BookUserData | null,
  ): Promise<Result<void, AppError>> {
    return queue.run(userdataQueueKey(bookId), async () => {
      const current = await read(bookId);
      if (!current.ok) return err(current.error);
      const next = change(current.value);
      if (next === null) return ok(undefined);
      const checked = parseUserDataFile(next, bookId);
      if (!checked.ok) return err(checked.error);
      return writeJsonFile(userdataFilePath(options.generationRoot, bookId), checked.value, fs);
    });
  }

  return {
    load: (bookId) => queue.run(userdataQueueKey(bookId), () => read(bookId)),

    savePosition: (bookId, position) => update(bookId, (current) => ({ ...current, position })),

    upsertBookmark: (bookId, bookmark) =>
      update(bookId, (current) => ({
        ...current,
        bookmarks: upserted(current.bookmarks, bookmark),
      })),

    deleteBookmark: (bookId, id) =>
      update(bookId, (current) => {
        const bookmarks = current.bookmarks.filter((existing) => existing.id !== id);
        return bookmarks.length === current.bookmarks.length ? null : { ...current, bookmarks };
      }),

    upsertHighlight: (bookId, highlight) =>
      update(bookId, (current) => ({
        ...current,
        highlights: upserted(current.highlights, highlight),
      })),

    deleteHighlight: (bookId, id) =>
      update(bookId, (current) => {
        const highlights = current.highlights.filter((existing) => existing.id !== id);
        return highlights.length === current.highlights.length ? null : { ...current, highlights };
      }),
  };
}
