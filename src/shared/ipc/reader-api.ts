// preload が `window.readerApi` として公開する窓口の型（詳細設計§6.3。M2-05c1）。preload が作り、画面側のアダプタ（M3-01c）が使う。
// 経路名は、画面に渡さない（窓口の関数が、経路を 1 つ呼ぶ。対応は§6.3 の表）。
//
// 関数は、`load(): …` でなく `readonly load: () => …` の形で書く。メソッドの形だと、分割代入や、関数として渡したときに、
// `this` を失う書き方を型が許し、`@typescript-eslint/unbound-method` が、使う側の全部の箇所で、誤検出する。
//
// あえてやらなかったこと：`fromDroppedFiles` の引数を、DOM の `File` でなく、`Blob` や独自の型にすること。
// 設計書（§6.3）が `File[]` で、`webUtils.getPathForFile` が受けるのも `File`。`File` の型は、DOM の型定義と、
// Node.js の型定義の、どちらにもあるので、shared（DOM にも Node.js にも依存しない）に置いても、型検査が通る。
import type { Result } from '../result.ts';
import type { Book } from '../types/book.ts';
import type { AppError } from '../types/errors.ts';
import type { AnnotationId, BookId, BookmarkId, IsoDateTime } from '../types/ids.ts';
import type { ImportOutcome, ImportSource, OpenSource, SaveTarget } from '../types/import.ts';
import type { Settings } from '../types/settings.ts';
import type { Bookmark, BookUserData, Highlight, ReadingPosition } from '../types/user-data.ts';

/** window.readerApi として公開する。経路名を renderer に直接渡さない。どの関数も、拒否される Promise を返さない（失敗は `Result`）。 */
export interface ReaderApi {
  readonly library: {
    readonly load: () => Promise<Result<Book[], AppError>>;
    readonly markOpened: (bookId: BookId, at: IsoDateTime) => Promise<Result<void, AppError>>;
    readonly delete: (bookId: BookId) => Promise<Result<void, AppError>>;
  };
  readonly settings: {
    readonly load: () => Promise<Result<Settings, AppError>>;
    readonly save: (settings: Settings) => Promise<Result<void, AppError>>;
  };
  readonly userdata: {
    readonly load: (bookId: BookId) => Promise<Result<BookUserData, AppError>>;
    readonly savePosition: (
      bookId: BookId,
      position: ReadingPosition,
    ) => Promise<Result<void, AppError>>;
    readonly upsertBookmark: (
      bookId: BookId,
      bookmark: Bookmark,
    ) => Promise<Result<void, AppError>>;
    readonly deleteBookmark: (bookId: BookId, id: BookmarkId) => Promise<Result<void, AppError>>;
    readonly upsertHighlight: (
      bookId: BookId,
      highlight: Highlight,
    ) => Promise<Result<void, AppError>>;
    readonly deleteHighlight: (bookId: BookId, id: AnnotationId) => Promise<Result<void, AppError>>;
  };
  readonly import: {
    readonly pick: () => Promise<Result<ImportSource[], AppError>>;
    /** ドロップされたファイルを、main が扱える識別子（token）に変える。パスは、preload の中だけで扱い、画面には返らない。 */
    readonly fromDroppedFiles: (
      files: readonly File[],
    ) => Promise<Result<ImportSource[], AppError>>;
    readonly run: (sources: ImportSource[]) => Promise<Result<ImportOutcome[], AppError>>;
  };
  readonly backup: {
    readonly pickZip: () => Promise<Result<OpenSource, AppError>>;
    readonly pickSave: (suggestedName: string) => Promise<Result<SaveTarget, AppError>>;
    readonly export: (target: SaveTarget) => Promise<Result<void, AppError>>;
    readonly restore: (source: OpenSource) => Promise<Result<void, AppError>>;
  };
  readonly file: {
    readonly pickSave: (
      kind: 'markdown',
      suggestedName: string,
    ) => Promise<Result<SaveTarget, AppError>>;
    readonly writeText: (target: SaveTarget, text: string) => Promise<Result<void, AppError>>;
  };
  readonly shell: {
    readonly openExternal: (url: string) => Promise<Result<void, AppError>>;
    readonly showDataFolder: () => Promise<Result<void, AppError>>;
  };
  readonly app: {
    readonly dataFolderPath: () => Promise<Result<string, AppError>>;
  };
  readonly lifecycle: {
    /**
     * main からの終了時の保存依頼（詳細設計§7.4）を受ける。`handler` が、すべて成功したとき（何も登録されていないときも）、
     * preload が main に応える。戻り値は、登録を解除する関数。
     */
    readonly onFlushRequest: (handler: () => Promise<void>) => () => void;
  };
}
