// 識別子の型と、検証（詳細設計§4.1）。信頼できない入力（IPC の引数、保存ファイルの中身）を、型の付いた値に変える入口。
// main は、パスを組み立てる前に、必ず parseBookId を通す。
import {
  BOOK_ID_PATTERN,
  CFI_MAX_LENGTH,
  GENERATION_ID_PATTERN,
  UUID_V4_PATTERN,
} from '../constants.ts';
import { err, ok } from '../result.ts';
import type { Result } from '../result.ts';
import { invalid } from '../validation.ts';
import type { ValidationError } from './errors.ts';

/** EPUBファイル内容のSHA-256（小文字の16進64文字）。 */
export type BookId = string & { readonly __brand: 'BookId' };

/** 注釈・しおりの識別子（UUID v4）。 */
export type AnnotationId = string & { readonly __brand: 'AnnotationId' };
export type BookmarkId = string & { readonly __brand: 'BookmarkId' };

/** バックアップ世代の識別子（作成日時＋乱数。ファイル名に使える文字だけ）。 */
export type GenerationId = string & { readonly __brand: 'GenerationId' };

/** EPUB CFI（`epubcfi(...)` を含む完全な文字列）。 */
export type Cfi = string & { readonly __brand: 'Cfi' };

/** ISO 8601 の日時（タイムゾーン付き）。 */
export type IsoDateTime = string & { readonly __brand: 'IsoDateTime' };

const CFI_PREFIX = 'epubcfi(/';
const CFI_SUFFIX = ')';

// 制御文字（Unicode の一般カテゴリ Cc。U+0000〜U+001F と U+007F〜U+009F）。
// 範囲を `[\u0000-\u001f]` と直接書くと、no-control-regex に止められる。性質で書けば、C1 も、同じ1つの式で含められる。
// フラグは `u` だけ。`g` や `y` を付けると、`test()` が前回の位置を覚え、同じ入力でも結果が変わる。
const CONTROL_CHARACTER = /\p{Cc}/u;

/**
 * BookId を検証する。引数は信頼できない入力なので `unknown` を受ける。
 * 文字列でない値は、文字列に直さずに不正とする（正規表現の `test()` は、配列や String オブジェクトを文字列に直して通してしまう）。
 */
export function parseBookId(value: unknown): Result<BookId, ValidationError> {
  if (typeof value !== 'string') return err(invalid('BookId は、文字列でなければならない'));
  if (!BOOK_ID_PATTERN.test(value))
    return err(invalid('BookId は、小文字の16進64文字でなければならない'));
  return ok(value as BookId);
}

/**
 * Cfi を、構文の入り口だけ検証する（文字列、長さ、`epubcfi(/` と `)` で挟んだ形、制御文字がない）。
 * 段の数、角括弧の対応、章が存在するかは調べない。位置が解けるかは、エンジンが決める（§5.4）。
 * ここで調べると、エンジンと規則が二重になり、食い違ったときに、エンジンが読めるはずの位置を、先に捨ててしまう。
 */
export function parseCfi(value: unknown): Result<Cfi, ValidationError> {
  if (typeof value !== 'string') return err(invalid('Cfi は、文字列でなければならない'));
  // 長さを先に見る。巨大な文字列を、正規表現で走査しない
  if (value.length > CFI_MAX_LENGTH) return err(invalid('Cfi が、長すぎる'));
  if (!value.startsWith(CFI_PREFIX) || !value.endsWith(CFI_SUFFIX)) {
    return err(invalid('Cfi は、epubcfi(/ で始まり、) で終わる形でなければならない'));
  }
  if (CONTROL_CHARACTER.test(value)) return err(invalid('Cfi は、制御文字を含んではならない'));
  return ok(value as Cfi);
}

/**
 * GenerationId を検証する（`<UTC の日時>-<乱数>`。詳細設計§4.1）。引数は信頼できない入力（`active.json` の中身、
 * フォルダ名）なので `unknown` を受ける。mainは、世代のフォルダのパスを組み立てる前に、必ず通す。
 */
export function parseGenerationId(value: unknown): Result<GenerationId, ValidationError> {
  if (typeof value !== 'string') return err(invalid('GenerationId は、文字列でなければならない'));
  if (!GENERATION_ID_PATTERN.test(value)) {
    return err(invalid('GenerationId は、<UTC の日時>-<16進8桁> の形でなければならない'));
  }
  return ok(value as GenerationId);
}

// yyyy-MM-ddTHH:mm:ss、小数の秒（あれば）、Z か ±hh:mm。タイムゾーンは必須（詳細設計§4.1）
const ISO_DATE_TIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * IsoDateTime を検証する。形（タイムゾーン必須）と、`Date.parse` が数値を返すことを見る。13月・25時は断る。
 * 存在しない日（2月30日）は、`Date.parse` が翌月の日として受けるので、断らない（暦の検査は、しない）。
 */
export function parseIsoDateTime(value: unknown): Result<IsoDateTime, ValidationError> {
  if (typeof value !== 'string') return err(invalid('IsoDateTime は、文字列でなければならない'));
  if (!ISO_DATE_TIME_PATTERN.test(value) || Number.isNaN(Date.parse(value))) {
    return err(invalid('IsoDateTime は、タイムゾーンつきの ISO 8601 の日時でなければならない'));
  }
  return ok(value as IsoDateTime);
}

/**
 * しおり・注釈の識別子の共通の検証（UUID v4。`UUID_V4_PATTERN`）。型の名前を、失敗の `detail` に入れて、どちらの検証かが分かるようにする。
 * 文字列でない値は、文字列に直さずに不正とする（`parseBookId` と同じ理由）。
 */
function parseUuidV4(value: unknown, typeName: string): Result<string, ValidationError> {
  if (typeof value !== 'string') return err(invalid(`${typeName} は、文字列でなければならない`));
  if (!UUID_V4_PATTERN.test(value))
    return err(invalid(`${typeName} は、小文字の UUID v4 でなければならない`));
  return ok(value);
}

/** BookmarkId を検証する（UUID v4。詳細設計§4.1。M2-05a）。IPC の削除の入力と、保存するしおりの `id` に使う。 */
export function parseBookmarkId(value: unknown): Result<BookmarkId, ValidationError> {
  const parsed = parseUuidV4(value, 'BookmarkId');
  return parsed.ok ? ok(parsed.value as BookmarkId) : parsed;
}

/** AnnotationId を検証する（UUID v4。詳細設計§4.1。M2-05a）。IPC の削除の入力と、保存する注釈の `id` に使う。 */
export function parseAnnotationId(value: unknown): Result<AnnotationId, ValidationError> {
  const parsed = parseUuidV4(value, 'AnnotationId');
  return parsed.ok ? ok(parsed.value as AnnotationId) : parsed;
}
