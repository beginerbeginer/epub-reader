// メモリ用の StoragePort（詳細設計§5.2 の契約、§11.1）。データはメモリの中だけで、ファイルには書かない（基本設計§8.1）。
//
// 返す値と受け取る値は、複製する。IPC を通る実装は、値が複製されて届く。ここで同じ参照を渡すと、
// 呼び出し側が受け取った値を書き換えたとき、メモリ用だけ保存の内容まで変わり、試験が本物の動きと食い違う。
import { DEFAULT_SETTINGS, SCHEMA_VERSION } from '../../../shared/constants.ts';
import { err, ok } from '../../../shared/result.ts';
import type { Result } from '../../../shared/result.ts';
import type { Book } from '../../../shared/types/book.ts';
import type { AppError } from '../../../shared/types/errors.ts';
import type { BookId } from '../../../shared/types/ids.ts';
import type { ImportOutcome } from '../../../shared/types/import.ts';
import type { Settings } from '../../../shared/types/settings.ts';
import type { BookUserData } from '../../../shared/types/user-data.ts';
import type { StoragePort } from '../../application/ports/storage-port.ts';
import type { MemorySeed } from './memory-seed.ts';

const EPUB_MEDIA_TYPE = 'application/epub+zip';

/** 画面に出す。メモリ上で、保存されないことを示す。 */
export const MEMORY_DATA_FOLDER_PATH = 'メモリ上（保存されません）';

const emptyUserData = (bookId: BookId): BookUserData => ({
  schemaVersion: SCHEMA_VERSION,
  bookId,
  position: null,
  bookmarks: [],
  highlights: [],
});

const notFound = (): Result<never, AppError> => err({ code: 'NOT_FOUND', detail: '蔵書にない本' });
const invalidToken = (): Result<never, AppError> =>
  err({ code: 'VALIDATION', detail: 'token が有効でない' });
const unsupported = (detail: string): Result<never, AppError> => err({ code: 'IO', detail });

export function createMemoryStorage(seed: MemorySeed): StoragePort {
  const books = new Map<BookId, Book>();
  const userData = new Map<BookId, BookUserData>();
  const epubs = new Map<BookId, Uint8Array<ArrayBuffer>>();
  const blobUrls = new Map<BookId, string>();
  // 表紙（M3-03c）。本の URL と同じ作りで、`cover` のある本にだけ、`blob:` の URL を、本ごとに 1 つ作る
  const covers = new Map<BookId, { bytes: Uint8Array<ArrayBuffer>; mediaType: string }>();
  const coverBlobUrls = new Map<BookId, string>();
  // 取り込みの結果の表は、読み込むときに、中身（本の情報）まで複製する。表の入れ物だけを写すと、ポートを作ってから
  // token を使うまでの間に、シードの結果を書き換えられたとき、作ったあとのポートの結果まで変わる（詳細設計§11.1）。
  // あえてやらなかったこと：複製を、token を使うとき（importBooks）だけにすること。それでは、この間の書き換えを防げない。
  const pendingImports = new Map<string, ImportOutcome>(
    Object.entries(structuredClone(seed.imports ?? {})),
  );
  let settings: Settings = structuredClone(seed.settings ?? DEFAULT_SETTINGS);

  for (const entry of seed.books ?? []) {
    const id = entry.book.id;
    books.set(id, structuredClone(entry.book));
    userData.set(id, structuredClone(entry.userData ?? emptyUserData(id)));
    if (entry.epub !== undefined) epubs.set(id, entry.epub.slice());
    if (entry.cover !== undefined) {
      covers.set(id, { bytes: entry.cover.bytes.slice(), mediaType: entry.cover.mediaType });
    }
  }

  /** 蔵書にある本の、本と読書データに操作をして、成功を返す。蔵書になければ NOT_FOUND。 */
  const withBook = (
    bookId: BookId,
    operate: (book: Book, data: BookUserData) => void,
  ): Result<void, AppError> => {
    const book = books.get(bookId);
    const data = userData.get(bookId);
    if (book === undefined || data === undefined) return notFound();
    operate(book, data);
    return ok(undefined);
  };

  return {
    loadLibrary: () => Promise.resolve(ok(structuredClone([...books.values()]))),

    loadSettings: () => Promise.resolve(ok(structuredClone(settings))),
    saveSettings: (next) => {
      settings = structuredClone(next);
      return Promise.resolve(ok(undefined));
    },

    loadUserData: (bookId) => {
      const data = userData.get(bookId);
      return Promise.resolve(data === undefined ? notFound() : ok(structuredClone(data)));
    },
    savePosition: (bookId, position) =>
      Promise.resolve(
        withBook(bookId, (_book, data) => {
          data.position = structuredClone(position);
        }),
      ),
    upsertBookmark: (bookId, bookmark) =>
      Promise.resolve(
        withBook(bookId, (_book, data) => {
          const index = data.bookmarks.findIndex((existing) => existing.id === bookmark.id);
          if (index < 0) data.bookmarks.push(structuredClone(bookmark));
          else data.bookmarks[index] = structuredClone(bookmark);
        }),
      ),
    deleteBookmark: (bookId, id) =>
      Promise.resolve(
        withBook(bookId, (_book, data) => {
          data.bookmarks = data.bookmarks.filter((existing) => existing.id !== id);
        }),
      ),
    upsertHighlight: (bookId, highlight) =>
      Promise.resolve(
        withBook(bookId, (_book, data) => {
          const index = data.highlights.findIndex((existing) => existing.id === highlight.id);
          if (index < 0) data.highlights.push(structuredClone(highlight));
          else data.highlights[index] = structuredClone(highlight);
        }),
      ),
    deleteHighlight: (bookId, id) =>
      Promise.resolve(
        withBook(bookId, (_book, data) => {
          data.highlights = data.highlights.filter((existing) => existing.id !== id);
        }),
      ),
    markOpened: (bookId, at) =>
      Promise.resolve(
        withBook(bookId, (book) => {
          book.lastOpenedAt = at;
        }),
      ),

    importBooks: (sources) => {
      // 先に全部を確かめる。途中の token が無効でも、前の token を使い切って、蔵書だけ変わる、ということを避ける
      const tokens = sources.map((source) => source.token);
      if (
        new Set(tokens).size !== tokens.length ||
        tokens.some((token) => !pendingImports.has(token))
      ) {
        return Promise.resolve(invalidToken());
      }
      const outcomes: ImportOutcome[] = [];
      for (const token of tokens) {
        const outcome = pendingImports.get(token);
        if (outcome === undefined) continue;
        pendingImports.delete(token);
        if (outcome.status === 'imported' && !books.has(outcome.book.id)) {
          books.set(outcome.book.id, structuredClone(outcome.book));
          userData.set(outcome.book.id, emptyUserData(outcome.book.id));
        }
        outcomes.push(structuredClone(outcome));
      }
      return Promise.resolve(ok(outcomes));
    },
    deleteBook: (bookId) => {
      if (!books.has(bookId)) return Promise.resolve(notFound());
      books.delete(bookId);
      userData.delete(bookId);
      epubs.delete(bookId);
      const url = blobUrls.get(bookId);
      if (url !== undefined) URL.revokeObjectURL(url);
      blobUrls.delete(bookId);
      const coverUrl = coverBlobUrls.get(bookId);
      if (coverUrl !== undefined) URL.revokeObjectURL(coverUrl);
      coverBlobUrls.delete(bookId);
      covers.delete(bookId);
      return Promise.resolve(ok(undefined));
    },

    bookUrl: (bookId) => {
      let url = blobUrls.get(bookId);
      if (url === undefined) {
        url = URL.createObjectURL(
          new Blob([epubs.get(bookId) ?? new Uint8Array(0)], { type: EPUB_MEDIA_TYPE }),
        );
        blobUrls.set(bookId, url);
      }
      return url;
    },
    // `Book.coverPath` は見ない：メモリ用は、パスを持たず、表紙の有無を、シードの `cover` で決める（詳細設計§11.1）
    coverUrl: (bookId) => {
      const cover = covers.get(bookId);
      if (cover === undefined) return null;
      let url = coverBlobUrls.get(bookId);
      if (url === undefined) {
        url = URL.createObjectURL(new Blob([cover.bytes], { type: cover.mediaType }));
        coverBlobUrls.set(bookId, url);
      }
      return url;
    },

    exportBackup: () =>
      Promise.resolve(unsupported('メモリ用のポートは、バックアップを書き出せない')),
    restoreBackup: () =>
      Promise.resolve(unsupported('メモリ用のポートは、バックアップから復元できない')),
    dataFolderPath: () => Promise.resolve(ok(MEMORY_DATA_FOLDER_PATH)),
  };
}
