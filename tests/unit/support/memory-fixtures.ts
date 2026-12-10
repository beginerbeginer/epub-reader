import { expect } from 'vitest';
import type { Result } from '../../../src/shared/result.ts';
import type { AppError } from '../../../src/shared/types/errors.ts';
import type { Book } from '../../../src/shared/types/book.ts';
import { parseBookId, parseCfi } from '../../../src/shared/types/ids.ts';
import type {
  AnnotationId,
  BookId,
  BookmarkId,
  Cfi,
  IsoDateTime,
} from '../../../src/shared/types/ids.ts';
import type { Bookmark, Highlight, ReadingPosition } from '../../../src/shared/types/user-data.ts';

// メモリ用のポートの試験で、共有する部品。識別子は、検証関数（parseBookId・parseCfi）を通して作る。

/** 成功を取り出す。失敗なら、試験を落とす。 */
export const unwrap = <T, E>(result: Result<T, E>): T => {
  if (!result.ok) throw new Error(`成功のはずが、失敗した：${JSON.stringify(result.error)}`);
  return result.value;
};

/** 失敗を取り出す。成功なら、試験を落とす。 */
export const unwrapError = <T>(result: Result<T, AppError>): AppError => {
  if (result.ok) throw new Error('失敗のはずが、成功した');
  return result.error;
};

/** 失敗の種類が、期待どおりであることを確かめる。 */
export const expectCode = <T>(
  result: Result<T, AppError>,
  code: AppError['code'],
  label?: string,
): void => {
  expect(unwrapError(result).code, label).toBe(code);
};

/** 16進の1文字を64回くり返した BookId。文字が違えば、別の本。 */
export const bookIdOf = (digit: string): BookId => unwrap(parseBookId(digit.repeat(64)));

export const cfiOf = (path: string): Cfi => unwrap(parseCfi(`epubcfi(${path})`));

export const isoOf = (value: string): IsoDateTime => value as IsoDateTime;

export const IMPORTED_AT = isoOf('2026-12-01T00:00:00+09:00');

export const makeBook = (id: BookId, title = '吾輩は猫である'): Book => ({
  id,
  title,
  authors: ['夏目漱石'],
  language: 'ja',
  pageProgressionDirection: 'rtl',
  coverPath: null,
  originalFileName: `${title}.epub`,
  fileSize: 1234,
  importedAt: IMPORTED_AT,
  lastOpenedAt: null,
});

export const makePosition = (path: string, progress = 0.25): ReadingPosition => ({
  cfi: cfiOf(path),
  progress,
  chapterTitle: '第一章',
  updatedAt: isoOf('2026-12-02T10:00:00+09:00'),
});

export const makeBookmark = (id: string, label = '栞'): Bookmark => ({
  id: id as BookmarkId,
  cfi: cfiOf('/6/8!/4/2/1:0'),
  label,
  chapterTitle: '第一章',
  createdAt: isoOf('2026-12-02T11:00:00+09:00'),
});

export const makeHighlight = (id: string, note = ''): Highlight => ({
  id: id as AnnotationId,
  cfi: cfiOf('/6/8!/4/2,/1:0,/1:5'),
  text: '吾輩は猫である',
  color: 'yellow',
  note,
  chapterTitle: '第一章',
  createdAt: isoOf('2026-12-02T12:00:00+09:00'),
  updatedAt: isoOf('2026-12-02T12:00:00+09:00'),
});
