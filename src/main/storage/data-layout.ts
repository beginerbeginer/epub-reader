// データフォルダの中の名前と、パスの組み立て（詳細設計§8.1。基本設計§6.3）。名前をここに集めて、
// 保存・取り込み・回収が、同じ名前を使う。パスの組み立てに入れる ID は、呼ぶ側が、検証（parseBookId・parseGenerationId）してから渡す。
import { join } from 'node:path';
import type { GenerationId } from '../../shared/types/ids.ts';

export const ACTIVE_FILE_NAME = 'active.json';
export const SETS_DIR_NAME = 'sets';
/** 取り込み・復元の作業領域。起動時に、中身を消す（詳細設計§8.5 の 3）。 */
export const WORK_DIR_NAME = 'work';
export const META_FILE_NAME = 'meta.json';
export const LIBRARY_FILE_NAME = 'library.json';
export const SETTINGS_FILE_NAME = 'settings.json';
export const BOOKS_DIR_NAME = 'books';
export const USERDATA_DIR_NAME = 'userdata';

/** `ReaderData/active.json` */
export const activeFilePath = (root: string): string => join(root, ACTIVE_FILE_NAME);

/** `ReaderData/sets` */
export const setsPath = (root: string): string => join(root, SETS_DIR_NAME);

/** `ReaderData/work` */
export const workPath = (root: string): string => join(root, WORK_DIR_NAME);

/** `ReaderData/sets/<世代ID>`。詳細設計§7.3 の `dataRoot`。 */
export const generationPath = (root: string, id: GenerationId): string => join(setsPath(root), id);
