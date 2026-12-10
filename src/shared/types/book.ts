// 書籍の型（詳細設計§4.2）。
import type { BookId, IsoDateTime } from './ids.ts';

export type PageProgressionDirection = 'ltr' | 'rtl' | 'default';

export interface Book {
  id: BookId;
  title: string;
  /** 0件可。表示時に「著者不明」。 */
  authors: string[];
  /** BCP 47。取得できなければ null。 */
  language: string | null;
  pageProgressionDirection: PageProgressionDirection;
  /** 世代フォルダからの相対パス。 */
  coverPath: string | null;
  /** 表示用。パスは保存しない。 */
  originalFileName: string;
  /** バイト。 */
  fileSize: number;
  importedAt: IsoDateTime;
  /** 未読は null。 */
  lastOpenedAt: IsoDateTime | null;
}
