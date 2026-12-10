// 読書データ（本ごと）の型（詳細設計§4.3）。位置不明かどうかは保存しない。本を開いたときに、エンジンで解決できたかで、その都度決める（§11.2）。
import type { AnnotationId, BookId, BookmarkId, Cfi, IsoDateTime } from './ids.ts';

export interface ReadingPosition {
  cfi: Cfi;
  /** 0〜1。 */
  progress: number;
  chapterTitle: string | null;
  updatedAt: IsoDateTime;
}

export interface Bookmark {
  id: BookmarkId;
  cfi: Cfi;
  /** 空文字可。 */
  label: string;
  chapterTitle: string | null;
  createdAt: IsoDateTime;
}

export type HighlightColor = 'yellow' | 'green' | 'blue' | 'pink' | 'purple';

export interface Highlight {
  id: AnnotationId;
  /** 範囲CFI。 */
  cfi: Cfi;
  /** 選択した原文（正規化しない）。 */
  text: string;
  color: HighlightColor;
  /** 空文字可。 */
  note: string;
  chapterTitle: string | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

export interface BookUserData {
  schemaVersion: number;
  bookId: BookId;
  /** 初回は null。 */
  position: ReadingPosition | null;
  bookmarks: Bookmark[];
  highlights: Highlight[];
}
