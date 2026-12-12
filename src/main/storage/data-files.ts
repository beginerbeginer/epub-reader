// 保存ファイルの型と検査（詳細設計§4.5・§8.1。M2-03a）。ディスクから読んだ JSON は、信頼できない入力として扱い、
// 型・範囲・形を調べて、既知の項目だけを持つ新しいオブジェクトにする。
//
// あえてやらなかったこと：
// - 知らない項目を、そのまま持ち回ること。検査していない値が、画面や、次の書き込みに流れる。保存形式の変更は、版（schemaVersion）を
//   上げて行う決まりなので、同じ版の中の知らない項目は、手で書き足されたものか、壊れたものとして、捨てる。
// - 足りない項目や、形の違う項目を、既定値で補って読むこと。壊れた索引を黙って直すと、本が消えたことに、利用者が気づけない。
//   読めなければ、何も変えずに、失敗を返す（呼ぶ側が、復元を案内する。詳細設計§8.5）。
// - スキーマの記述ライブラリ（zod など）を足すこと。検査する形が、数種類で小さく、`parseBookId` などの手書きの検査と、同じ形に
//   そろえるほうが、読みやすい。依存を増やさない。
import { COVER_EXTENSIONS, MIN_SCHEMA_VERSION, SCHEMA_VERSION } from '../../shared/constants.ts';
import { err, ok } from '../../shared/result.ts';
import type { Result } from '../../shared/result.ts';
import type { Book, PageProgressionDirection } from '../../shared/types/book.ts';
import type { AppError, ValidationError } from '../../shared/types/errors.ts';
import { parseBookId, parseGenerationId, parseIsoDateTime } from '../../shared/types/ids.ts';
import type { BookId, GenerationId, IsoDateTime } from '../../shared/types/ids.ts';
import {
  parseBookmark,
  parseHighlight,
  parseReadingPosition,
} from '../../shared/types/user-data.ts';
import { parseSettings } from '../../shared/types/settings.ts';
import type { Settings } from '../../shared/types/settings.ts';
import type { BookUserData, ReadingPosition } from '../../shared/types/user-data.ts';
import { fieldOf, inField, invalid, isRecord } from '../../shared/validation.ts';
import type { JsonRecord } from '../../shared/validation.ts';

/** `ReaderData/active.json`。有効世代を指す（詳細設計§4.5）。 */
export interface ActiveFile {
  schemaVersion: number;
  generationId: GenerationId;
  switchedAt: IsoDateTime;
}

/** `sets/<世代>/meta.json`（詳細設計§4.5）。 */
export interface MetaFile {
  schemaVersion: number;
  createdAt: IsoDateTime;
  appVersion: string;
}

/** `sets/<世代>/library.json`。蔵書の索引（詳細設計§4.5）。 */
export interface LibraryFile {
  schemaVersion: number;
  books: Book[];
}

/**
 * 入れ物の検査と、版の検査。版が大きければ、中身を見ずに SCHEMA_UNKNOWN（形も知らない版なので、ほかの項目は見ない）。
 * 1 以上の整数でない版は、壊れている（VALIDATION）。
 */
function readHeader(
  value: unknown,
  place: string,
): Result<{ record: JsonRecord; schemaVersion: number }, AppError> {
  if (!isRecord(value)) return err(invalid(`${place} は、オブジェクトでなければならない`));
  const { schemaVersion } = value;
  if (
    typeof schemaVersion !== 'number' ||
    !Number.isInteger(schemaVersion) ||
    schemaVersion < MIN_SCHEMA_VERSION
  ) {
    return err(
      invalid(
        `${place} の schemaVersion は、${String(MIN_SCHEMA_VERSION)} 以上の整数でなければならない`,
      ),
    );
  }
  if (schemaVersion > SCHEMA_VERSION) return err({ code: 'SCHEMA_UNKNOWN' });
  return ok({ record: value, schemaVersion });
}

/** 保存ファイルの版だけを調べる。新しい版は SCHEMA_UNKNOWN、壊れた版は VALIDATION。 */
export function checkSchemaVersion(value: unknown): Result<number, AppError> {
  const header = readHeader(value, '保存ファイル');
  return header.ok ? ok(header.value.schemaVersion) : header;
}

export function parseActiveFile(value: unknown): Result<ActiveFile, AppError> {
  const header = readHeader(value, 'active.json');
  if (!header.ok) return header;
  const { record, schemaVersion } = header.value;
  const generationId = parseGenerationId(record.generationId);
  if (!generationId.ok) return err(inField('active.json の generationId', generationId.error));
  const switchedAt = parseIsoDateTime(record.switchedAt);
  if (!switchedAt.ok) return err(inField('active.json の switchedAt', switchedAt.error));
  return ok({ schemaVersion, generationId: generationId.value, switchedAt: switchedAt.value });
}

export function parseMetaFile(value: unknown): Result<MetaFile, AppError> {
  const header = readHeader(value, 'meta.json');
  if (!header.ok) return header;
  const { record, schemaVersion } = header.value;
  const createdAt = parseIsoDateTime(record.createdAt);
  if (!createdAt.ok) return err(inField('meta.json の createdAt', createdAt.error));
  const appVersion = record.appVersion;
  if (typeof appVersion !== 'string') {
    return err(invalid('meta.json の appVersion は、文字列でなければならない'));
  }
  return ok({ schemaVersion, createdAt: createdAt.value, appVersion });
}

const isDirection = (value: unknown): value is PageProgressionDirection =>
  value === 'ltr' || value === 'rtl' || value === 'default';

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

/**
 * Book を検査する（詳細設計§4.2・§8.1）。`coverPath` は、`null` か `books/<その本の id>/cover.<拡張子>` だけ
 * （世代フォルダからの相対パス。別の本・親へたどる形・絶対パスを断るので、表紙を読む側が、パスを再検査しなくてよい）。
 */
export function parseBook(value: unknown): Result<Book, ValidationError> {
  if (!isRecord(value)) return err(invalid('Book は、オブジェクトでなければならない'));
  const id = parseBookId(value.id);
  if (!id.ok) return err(inField('Book.id', id.error));
  const {
    title,
    authors,
    language,
    pageProgressionDirection,
    coverPath,
    originalFileName,
    fileSize,
  } = value;
  if (typeof title !== 'string') return err(invalid('Book.title は、文字列でなければならない'));
  if (!isStringArray(authors)) {
    return err(invalid('Book.authors は、文字列の配列でなければならない'));
  }
  if (language !== null && typeof language !== 'string') {
    return err(invalid('Book.language は、文字列か null でなければならない'));
  }
  if (!isDirection(pageProgressionDirection)) {
    return err(
      invalid('Book.pageProgressionDirection は、ltr・rtl・default のどれかでなければならない'),
    );
  }
  if (
    coverPath !== null &&
    !COVER_EXTENSIONS.some((extension) => coverPath === `books/${id.value}/cover.${extension}`)
  ) {
    return err(
      invalid('Book.coverPath は、null か books/<id>/cover.<拡張子> の形でなければならない'),
    );
  }
  if (typeof originalFileName !== 'string') {
    return err(invalid('Book.originalFileName は、文字列でなければならない'));
  }
  if (typeof fileSize !== 'number' || !Number.isSafeInteger(fileSize) || fileSize < 0) {
    return err(invalid('Book.fileSize は、0 以上の安全な整数でなければならない'));
  }
  const importedAt = parseIsoDateTime(value.importedAt);
  if (!importedAt.ok) return err(inField('Book.importedAt', importedAt.error));
  const lastOpened = value.lastOpenedAt;
  let lastOpenedAt: IsoDateTime | null = null;
  if (lastOpened !== null) {
    const parsed = parseIsoDateTime(lastOpened);
    if (!parsed.ok) return err(inField('Book.lastOpenedAt', parsed.error));
    lastOpenedAt = parsed.value;
  }
  return ok({
    id: id.value,
    title,
    authors,
    language,
    pageProgressionDirection,
    coverPath: coverPath as string | null,
    originalFileName,
    fileSize,
    importedAt: importedAt.value,
    lastOpenedAt,
  });
}

export function parseLibraryFile(value: unknown): Result<LibraryFile, AppError> {
  const header = readHeader(value, 'library.json');
  if (!header.ok) return header;
  const { record, schemaVersion } = header.value;
  const entries: unknown = record.books;
  if (!Array.isArray(entries)) {
    return err(invalid('library.json の books は、配列でなければならない'));
  }
  const books: Book[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of (entries as unknown[]).entries()) {
    const book = parseBook(entry);
    if (!book.ok) return err(inField(`library.json の books[${String(index)}]`, book.error));
    if (seen.has(book.value.id)) {
      return err(invalid(`library.json の books[${String(index)}] の id が、重複している`));
    }
    seen.add(book.value.id);
    books.push(book.value);
  }
  return ok({ schemaVersion, books });
}

/**
 * しおり・ハイライトの並びを検査する。要素は `parseItem` で検査し（失敗は、何番目かを `detail` に入れる）、同じ `id` が 2 件
 * あれば断る（上書きの規則〔`upsert`〕で、同じ `id` は 1 件のままなので、2 件あるのは、壊れたファイル）。
 */
function parseCollection<T extends { id: string }>(
  value: unknown,
  place: string,
  parseItem: (item: unknown) => Result<T, ValidationError>,
): Result<T[], ValidationError> {
  if (!Array.isArray(value)) return err(invalid(`${place} は、配列でなければならない`));
  const items: T[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of (value as unknown[]).entries()) {
    const label = `${place}[${String(index)}]`;
    const item = parseItem(entry);
    if (!item.ok) return err(inField(label, item.error));
    if (seen.has(item.value.id)) return err(invalid(`${label} の id が、重複している`));
    seen.add(item.value.id);
    items.push(item.value);
  }
  return ok(items);
}

/**
 * `userdata/<bookId>.json` を検査する（詳細設計§4.3・§8.4。M2-10b）。`bookId` は、ファイルの名前の本：中の `bookId` が違えば、
 * 別の本のファイルを、名前だけ変えて置いたものとして、断る。位置・しおり・ハイライトの検査は、IPC の入力（§6.4）と同じ関数。
 * 版の判定が先（新しい版は、ほかの項目を見ずに `SCHEMA_UNKNOWN`）。知らない項目は、捨てる。
 */
export function parseUserDataFile(value: unknown, bookId: BookId): Result<BookUserData, AppError> {
  const header = readHeader(value, 'userdata');
  if (!header.ok) return header;
  const { record, schemaVersion } = header.value;

  const fileBookId = parseBookId(fieldOf(record, 'bookId'));
  if (!fileBookId.ok) return err(inField('userdata の bookId', fileBookId.error));
  if (fileBookId.value !== bookId) return err(invalid('userdata の bookId が、ファイルの本と違う'));

  // 位置は、初回だけ `null`。欠落（`undefined`）は、`null` と見なさず、形の違いとして断る
  const rawPosition = fieldOf(record, 'position');
  let position: ReadingPosition | null = null;
  if (rawPosition !== null) {
    const parsed = parseReadingPosition(rawPosition);
    if (!parsed.ok) return err(inField('userdata の position', parsed.error));
    position = parsed.value;
  }

  const bookmarks = parseCollection(
    fieldOf(record, 'bookmarks'),
    'userdata の bookmarks',
    parseBookmark,
  );
  if (!bookmarks.ok) return err(bookmarks.error);
  const highlights = parseCollection(
    fieldOf(record, 'highlights'),
    'userdata の highlights',
    parseHighlight,
  );
  if (!highlights.ok) return err(highlights.error);

  return ok({
    schemaVersion,
    bookId: fileBookId.value,
    position,
    bookmarks: bookmarks.value,
    highlights: highlights.value,
  });
}

/**
 * `settings.json` を検査する（詳細設計§4.4・§8.4.1。M2-10a）。版の判定が先（新しい版は、ほかの項目を見ずに `SCHEMA_UNKNOWN`）。
 * 同じ版のときは、IPC の入力（§6.4）と同じ `parseSettings` で見る。壊れた項目は、既定値で補わずに、その項目を示して断る。
 * 知らない項目は、捨てる。
 */
export function parseSettingsFile(value: unknown): Result<Settings, AppError> {
  const header = readHeader(value, 'settings.json');
  if (!header.ok) return header;
  const settings = parseSettings(header.value.record);
  if (!settings.ok) return err(inField('settings.json', settings.error));
  return ok(settings.value);
}
