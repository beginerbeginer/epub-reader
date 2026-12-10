// 保存のポート（詳細設計§5.2）。すべて非同期で、失敗は例外でなく `Result` で返す。
// 契約（存在しない本は NOT_FOUND、同じ ID の再送は1件、など）は、§5.2 の「StoragePort の契約」。
import type { Result } from '../../../shared/result.ts';
import type { Book } from '../../../shared/types/book.ts';
import type { AppError } from '../../../shared/types/errors.ts';
import type { AnnotationId, BookId, BookmarkId, IsoDateTime } from '../../../shared/types/ids.ts';
import type {
  ImportOutcome,
  ImportSource,
  OpenSource,
  SaveTarget,
} from '../../../shared/types/import.ts';
import type { Settings } from '../../../shared/types/settings.ts';
import type {
  Bookmark,
  BookUserData,
  Highlight,
  ReadingPosition,
} from '../../../shared/types/user-data.ts';

export interface StoragePort {
  loadLibrary(): Promise<Result<Book[], AppError>>;
  loadSettings(): Promise<Result<Settings, AppError>>;
  saveSettings(settings: Settings): Promise<Result<void, AppError>>;

  loadUserData(bookId: BookId): Promise<Result<BookUserData, AppError>>;
  /** 読書位置だけを更新する。他の項目は置き換えない。 */
  savePosition(bookId: BookId, position: ReadingPosition): Promise<Result<void, AppError>>;
  /** しおり・注釈を1件追加・更新する。同じIDの再送は1件として扱う（冪等）。 */
  upsertBookmark(bookId: BookId, bookmark: Bookmark): Promise<Result<void, AppError>>;
  deleteBookmark(bookId: BookId, id: BookmarkId): Promise<Result<void, AppError>>;
  upsertHighlight(bookId: BookId, highlight: Highlight): Promise<Result<void, AppError>>;
  deleteHighlight(bookId: BookId, id: AnnotationId): Promise<Result<void, AppError>>;
  markOpened(bookId: BookId, at: IsoDateTime): Promise<Result<void, AppError>>;

  importBooks(sources: ImportSource[]): Promise<Result<ImportOutcome[], AppError>>;
  deleteBook(bookId: BookId): Promise<Result<void, AppError>>;

  /** 書籍本体を取得するURL（カスタムプロトコル）。メモリ実装では blob: URL。 */
  bookUrl(bookId: BookId): string;
  coverUrl(bookId: BookId): string | null;

  exportBackup(target: SaveTarget): Promise<Result<void, AppError>>;
  restoreBackup(source: OpenSource): Promise<Result<void, AppError>>;
  dataFolderPath(): Promise<Result<string, AppError>>;
}
