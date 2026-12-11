// データフォルダの中の名前と、パスの組み立て（詳細設計§8.1。基本設計§6.3）。名前をここに集めて、
// 保存・取り込み・回収が、同じ名前を使う。パスの組み立てに入れる ID は、呼ぶ側が、検証（parseBookId・parseGenerationId）してから渡す。
import { join } from 'node:path';
import type { CoverExtension } from '../../shared/types/book.ts';
import type { BookId, GenerationId } from '../../shared/types/ids.ts';

/** データフォルダ。`<userData>/ReaderData`（詳細設計§8.1。基本設計§6.3）。 */
export const DATA_DIR_NAME = 'ReaderData';
export const ACTIVE_FILE_NAME = 'active.json';
export const SETS_DIR_NAME = 'sets';
/** 取り込み・復元の作業領域。起動時に、中身を消す（詳細設計§8.5 の 3）。 */
export const WORK_DIR_NAME = 'work';
export const META_FILE_NAME = 'meta.json';
export const LIBRARY_FILE_NAME = 'library.json';
export const SETTINGS_FILE_NAME = 'settings.json';
export const BOOKS_DIR_NAME = 'books';
export const USERDATA_DIR_NAME = 'userdata';
/** 本のフォルダ（`books/<bookId>/`）の中の、本体の名前。 */
export const BOOK_FILE_NAME = 'book.epub';
/** 本のフォルダの中の、表紙の名前の、拡張子の前（`cover.<拡張子>`）。 */
export const COVER_FILE_STEM = 'cover';

/** `<userData>/ReaderData` */
export const dataRootPath = (userData: string): string => join(userData, DATA_DIR_NAME);

/** `ReaderData/active.json` */
export const activeFilePath = (root: string): string => join(root, ACTIVE_FILE_NAME);

/** `ReaderData/sets` */
export const setsPath = (root: string): string => join(root, SETS_DIR_NAME);

/** `ReaderData/work` */
export const workPath = (root: string): string => join(root, WORK_DIR_NAME);

/** `ReaderData/sets/<世代ID>`。詳細設計§7.3 の `dataRoot`。 */
export const generationPath = (root: string, id: GenerationId): string => join(setsPath(root), id);

/** `<世代>/library.json` */
export const libraryFilePath = (generationRoot: string): string =>
  join(generationRoot, LIBRARY_FILE_NAME);

/** `<世代>/books/<bookId>` */
export const bookDirPath = (generationRoot: string, id: BookId): string =>
  join(generationRoot, BOOKS_DIR_NAME, id);

/** `<世代>/books/<bookId>/book.epub` */
export const bookFilePath = (generationRoot: string, id: BookId): string =>
  join(bookDirPath(generationRoot, id), BOOK_FILE_NAME);

/** `<世代>/books/<bookId>/cover.<拡張子>` */
export const coverFilePath = (
  generationRoot: string,
  id: BookId,
  extension: CoverExtension,
): string => join(bookDirPath(generationRoot, id), `${COVER_FILE_STEM}.${extension}`);

/** `Book.coverPath`：世代のフォルダからの相対パス（区切りは `/`。詳細設計§4.2）。 */
export const coverRelativePath = (id: BookId, extension: CoverExtension): string =>
  `${BOOKS_DIR_NAME}/${id}/${COVER_FILE_STEM}.${extension}`;

/** `<世代>/userdata` */
export const userdataDirPath = (generationRoot: string): string =>
  join(generationRoot, USERDATA_DIR_NAME);

/** `<世代>/userdata/<bookId>.json` */
export const userdataFilePath = (generationRoot: string, id: BookId): string =>
  join(userdataDirPath(generationRoot), `${id}.json`);
