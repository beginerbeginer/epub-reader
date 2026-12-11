// 読書データ（本ごと）の型（詳細設計§4.3）。位置不明かどうかは保存しない。本を開いたときに、エンジンで解決できたかで、その都度決める（§11.2）。
import { err, ok } from '../result.ts';
import { invalid, parseFields } from '../validation.ts';
import type { FieldResult } from '../validation.ts';
import { parseAnnotationId, parseBookmarkId, parseCfi, parseIsoDateTime } from './ids.ts';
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

export const HIGHLIGHT_COLORS = ['yellow', 'green', 'blue', 'pink', 'purple'] as const;
export type HighlightColor = (typeof HIGHLIGHT_COLORS)[number];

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

// 形の検証（詳細設計§4.3。M2-05a）。IPC の入力（§6.4）と、userdata ファイルの検査（M2-10）が、同じものを使う。
// 通ったときは、型の項目だけを写した、新しいオブジェクトを返す（知らない項目と `__proto__` は、写さない）。
// 失敗の `detail` は、どの項目が、どう不正かの種類だけ。入力の値は入れない。
//
// あえてやらなかったこと：`label`・`text`・`note`・`chapterTitle` の長さの上限（設計書に決まりがない。決めるなら、画面の入力欄の
// 上限と同時に決める）。zod などの記述ライブラリ（保存ファイルの検査〔`data-files.ts`〕と、書きかたをそろえる）。

function parseNumberInRange(value: unknown, min: number, max: number): FieldResult<number> {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    return err(invalid(`${String(min)} 以上 ${String(max)} 以下の数でなければならない`));
  }
  return ok(value);
}

function parseText(value: unknown): FieldResult<string> {
  if (typeof value !== 'string') return err(invalid('文字列でなければならない'));
  return ok(value);
}

function parseChapterTitle(value: unknown): FieldResult<string | null> {
  if (value === null) return ok(null);
  if (typeof value !== 'string') return err(invalid('文字列か null でなければならない'));
  return ok(value);
}

function parseHighlightColor(value: unknown): FieldResult<HighlightColor> {
  const color = HIGHLIGHT_COLORS.find((candidate) => candidate === value);
  if (color === undefined) {
    return err(invalid(`色は、${HIGHLIGHT_COLORS.join('・')} のどれかでなければならない`));
  }
  return ok(color);
}

const PROGRESS_MIN = 0;
const PROGRESS_MAX = 1;

/** 読書位置の形を検証する。 */
export function parseReadingPosition(value: unknown): FieldResult<ReadingPosition> {
  return parseFields<ReadingPosition>(value, 'ReadingPosition', {
    cfi: parseCfi,
    progress: (progress) => parseNumberInRange(progress, PROGRESS_MIN, PROGRESS_MAX),
    chapterTitle: parseChapterTitle,
    updatedAt: parseIsoDateTime,
  });
}

/** しおりの形を検証する。 */
export function parseBookmark(value: unknown): FieldResult<Bookmark> {
  return parseFields<Bookmark>(value, 'Bookmark', {
    id: parseBookmarkId,
    cfi: parseCfi,
    label: parseText,
    chapterTitle: parseChapterTitle,
    createdAt: parseIsoDateTime,
  });
}

/** ハイライト（と、そのメモ）の形を検証する。 */
export function parseHighlight(value: unknown): FieldResult<Highlight> {
  return parseFields<Highlight>(value, 'Highlight', {
    id: parseAnnotationId,
    cfi: parseCfi,
    text: parseText,
    color: parseHighlightColor,
    note: parseText,
    chapterTitle: parseChapterTitle,
    createdAt: parseIsoDateTime,
    updatedAt: parseIsoDateTime,
  });
}
