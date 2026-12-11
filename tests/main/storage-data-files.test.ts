import { describe, expect, it } from 'vitest';
import {
  checkSchemaVersion,
  parseActiveFile,
  parseBook,
  parseLibraryFile,
  parseMetaFile,
} from '../../src/main/storage/data-files.ts';
import { COVER_EXTENSIONS, SCHEMA_VERSION } from '../../src/shared/constants.ts';

// 保存ファイルの検査（詳細設計§4.5・§8.1）。信頼できない入力（ディスクから読んだ JSON）を、型の付いた値に変える入口。
// 知らない項目は捨てる。不正は、入力の値を含まない VALIDATION にする。新しい版は、中身を見ずに SCHEMA_UNKNOWN にする。

const ID_A = 'a'.repeat(64);
const ID_B = 'b'.repeat(64);
const GENERATION = '20261211T093000Z-3fa9c2d1';
const AT = '2026-12-11T09:30:00Z';
const NEWER_VERSION = SCHEMA_VERSION + 1;

const validBook = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: ID_A,
  title: '吾輩は猫である',
  authors: ['夏目漱石'],
  language: 'ja',
  pageProgressionDirection: 'rtl',
  coverPath: `books/${ID_A}/cover.jpg`,
  originalFileName: 'neko.epub',
  fileSize: 12345,
  importedAt: AT,
  lastOpenedAt: null,
  ...overrides,
});

const validActive = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  schemaVersion: SCHEMA_VERSION,
  generationId: GENERATION,
  switchedAt: AT,
  ...overrides,
});

const validMeta = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  schemaVersion: SCHEMA_VERSION,
  createdAt: AT,
  appVersion: '0.1.0',
  ...overrides,
});

const validLibrary = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  schemaVersion: SCHEMA_VERSION,
  books: [validBook()],
  ...overrides,
});

/** 結果が失敗なら、そのエラーを返す。成功なら、試験を落とす */
const errorOf = (result: {
  ok: boolean;
  error?: { code: string; detail?: string };
}): { code: string; detail?: string } => {
  expect(result.ok).toBe(false);
  if (result.error === undefined) throw new Error('エラーがない');
  return result.error;
};

describe('checkSchemaVersion', () => {
  it('現在の版は通り、版の数を返す', () => {
    expect(checkSchemaVersion({ schemaVersion: SCHEMA_VERSION })).toStrictEqual({
      ok: true,
      value: SCHEMA_VERSION,
    });
  });

  it('現在より大きい版は、ほかの項目の形に関わらず、SCHEMA_UNKNOWN（中身を見ない）', () => {
    expect(checkSchemaVersion({ schemaVersion: NEWER_VERSION })).toStrictEqual({
      ok: false,
      error: { code: 'SCHEMA_UNKNOWN' },
    });
    expect(
      checkSchemaVersion({ schemaVersion: NEWER_VERSION, books: 'まったく違う形', x: [1] }),
    ).toStrictEqual({ ok: false, error: { code: 'SCHEMA_UNKNOWN' } });
    expect(checkSchemaVersion({ schemaVersion: Number.MAX_SAFE_INTEGER })).toStrictEqual({
      ok: false,
      error: { code: 'SCHEMA_UNKNOWN' },
    });
  });

  it('版が、1 以上の整数でないもの、版のないもの、オブジェクトでないものは、VALIDATION', () => {
    const invalid: Record<string, unknown> = {
      '0': { schemaVersion: 0 },
      負: { schemaVersion: -1 },
      小数: { schemaVersion: 1.5 },
      文字列: { schemaVersion: '1' },
      null: { schemaVersion: null },
      NaN: { schemaVersion: Number.NaN },
      Infinity: { schemaVersion: Number.POSITIVE_INFINITY },
      版がない: {},
      'null（全体）': null,
      '配列（全体）': [{ schemaVersion: SCHEMA_VERSION }],
      '文字列（全体）': '{"schemaVersion":1}',
      '数値（全体）': 1,
      'undefined（全体）': undefined,
    };
    for (const [label, value] of Object.entries(invalid)) {
      const error = errorOf(checkSchemaVersion(value));
      expect(error.code, label).toBe('VALIDATION');
    }
  });
});

describe('parseActiveFile', () => {
  it('正しい形を通し、知らない項目は捨てる', () => {
    expect(parseActiveFile(validActive())).toStrictEqual({
      ok: true,
      value: { schemaVersion: SCHEMA_VERSION, generationId: GENERATION, switchedAt: AT },
    });
    expect(parseActiveFile(validActive({ extra: 'x', nested: { a: 1 } }))).toStrictEqual({
      ok: true,
      value: { schemaVersion: SCHEMA_VERSION, generationId: GENERATION, switchedAt: AT },
    });
  });

  it('項目の欠け・型の違い・規則違反（世代 ID・日時）は、VALIDATION', () => {
    const invalid: Record<string, unknown> = {
      世代IDがない: { schemaVersion: SCHEMA_VERSION, switchedAt: AT },
      日時がない: { schemaVersion: SCHEMA_VERSION, generationId: GENERATION },
      世代IDが数値: validActive({ generationId: 20261211 }),
      親へたどる世代ID: validActive({ generationId: '../20261211T093000Z-3fa9c2d1' }),
      斜線を含む世代ID: validActive({ generationId: `sets/${GENERATION}` }),
      世代IDが規則に合わない: validActive({ generationId: 'e2e' }),
      日時がタイムゾーンなし: validActive({ switchedAt: '2026-12-11T09:30:00' }),
      日時が数値: validActive({ switchedAt: 1796981400000 }),
    };
    for (const [label, value] of Object.entries(invalid)) {
      const error = errorOf(parseActiveFile(value));
      expect(error.code, label).toBe('VALIDATION');
    }
  });

  it('新しい版は、ほかの項目が壊れていても、SCHEMA_UNKNOWN', () => {
    expect(parseActiveFile({ schemaVersion: NEWER_VERSION, generationId: 1 })).toStrictEqual({
      ok: false,
      error: { code: 'SCHEMA_UNKNOWN' },
    });
  });

  it('不正のときは、detail に入力の値を含めない', () => {
    const error = errorOf(parseActiveFile(validActive({ generationId: 'SECRET-世代' })));
    expect(error.detail).toBeDefined();
    expect(error.detail).not.toContain('SECRET');
    expect(Object.keys(error).sort()).toStrictEqual(['code', 'detail']);
  });
});

describe('parseMetaFile', () => {
  it('正しい形を通し、知らない項目は捨てる', () => {
    const expected = { schemaVersion: SCHEMA_VERSION, createdAt: AT, appVersion: '0.1.0' };
    expect(parseMetaFile(validMeta())).toStrictEqual({ ok: true, value: expected });
    expect(parseMetaFile(validMeta({ extra: true }))).toStrictEqual({ ok: true, value: expected });
    // アプリの版は、空でも、読める（形だけ見る）
    expect(parseMetaFile(validMeta({ appVersion: '' })).ok).toBe(true);
  });

  it('項目の欠け・型の違い・日時の不正は、VALIDATION', () => {
    const invalid: Record<string, unknown> = {
      作成日時がない: { schemaVersion: SCHEMA_VERSION, appVersion: '0.1.0' },
      アプリの版がない: { schemaVersion: SCHEMA_VERSION, createdAt: AT },
      アプリの版が数値: validMeta({ appVersion: 1 }),
      作成日時が不正: validMeta({ createdAt: '昨日' }),
      作成日時がnull: validMeta({ createdAt: null }),
    };
    for (const [label, value] of Object.entries(invalid)) {
      const error = errorOf(parseMetaFile(value));
      expect(error.code, label).toBe('VALIDATION');
    }
  });

  it('新しい版は、SCHEMA_UNKNOWN', () => {
    expect(parseMetaFile({ schemaVersion: NEWER_VERSION })).toStrictEqual({
      ok: false,
      error: { code: 'SCHEMA_UNKNOWN' },
    });
  });
});

describe('parseBook', () => {
  it('正しい形（表紙あり・なし、著者0件、未読・既読）を通す', () => {
    const book = validBook();
    expect(parseBook(book)).toStrictEqual({ ok: true, value: book });
    const bare = validBook({
      authors: [],
      language: null,
      coverPath: null,
      pageProgressionDirection: 'default',
      lastOpenedAt: '2026-12-12T00:00:00+09:00',
      title: '',
      fileSize: 0,
    });
    expect(parseBook(bare)).toStrictEqual({ ok: true, value: bare });
  });

  it('知らない項目は捨てる（新しいオブジェクトを返す）', () => {
    const result = parseBook(validBook({ extra: 'x' }));
    expect(result).toStrictEqual({ ok: true, value: validBook() });
  });

  it('表紙の拡張子は、COVER_EXTENSIONS のすべてを通す', () => {
    for (const extension of COVER_EXTENSIONS) {
      const book = validBook({ coverPath: `books/${ID_A}/cover.${extension}` });
      expect(parseBook(book).ok, extension).toBe(true);
    }
  });

  it('項目の型の違いは、VALIDATION', () => {
    const invalid: Record<string, unknown> = {
      idが規則に合わない: validBook({ id: 'A'.repeat(64) }),
      idがない: Object.fromEntries(Object.entries(validBook()).filter(([key]) => key !== 'id')),
      書名が数値: validBook({ title: 1 }),
      書名がnull: validBook({ title: null }),
      著者が文字列: validBook({ authors: '夏目漱石' }),
      著者に数値: validBook({ authors: ['夏目漱石', 1] }),
      言語が数値: validBook({ language: 1 }),
      言語がundefined: validBook({ language: undefined }),
      '進行方向が規則にない（大文字）': validBook({ pageProgressionDirection: 'RTL' }),
      進行方向が空: validBook({ pageProgressionDirection: '' }),
      元のファイル名が数値: validBook({ originalFileName: 1 }),
      サイズが負: validBook({ fileSize: -1 }),
      サイズが小数: validBook({ fileSize: 1.5 }),
      サイズがNaN: validBook({ fileSize: Number.NaN }),
      サイズがInfinity: validBook({ fileSize: Number.POSITIVE_INFINITY }),
      サイズが安全な整数を超える: validBook({ fileSize: Number.MAX_SAFE_INTEGER + 1 }),
      サイズが文字列: validBook({ fileSize: '100' }),
      取り込み日時が不正: validBook({ importedAt: '2026-12-11' }),
      取り込み日時がnull: validBook({ importedAt: null }),
      '最後に開いた日時が不正（nullでない）': validBook({ lastOpenedAt: '昨日' }),
      最後に開いた日時がundefined: validBook({ lastOpenedAt: undefined }),
      'オブジェクトでない（null）': null,
      'オブジェクトでない（配列）': [validBook()],
      'オブジェクトでない（文字列）': 'book',
    };
    for (const [label, value] of Object.entries(invalid)) {
      const error = errorOf(parseBook(value));
      expect(error.code, label).toBe('VALIDATION');
    }
  });

  it('表紙の保存先は、books/<その本の id>/cover.<拡張子> だけ（別の本・親へたどる形・絶対パス・規則にない拡張子は、不正）', () => {
    const invalid: Record<string, unknown> = {
      別の本の表紙: validBook({ coverPath: `books/${ID_B}/cover.jpg` }),
      親へたどる: validBook({ coverPath: `books/${ID_A}/../${ID_B}/cover.jpg` }),
      先頭が斜線: validBook({ coverPath: `/books/${ID_A}/cover.jpg` }),
      絶対パス: validBook({ coverPath: '/etc/passwd' }),
      規則にない拡張子: validBook({ coverPath: `books/${ID_A}/cover.svg` }),
      拡張子がない: validBook({ coverPath: `books/${ID_A}/cover` }),
      ファイル名が違う: validBook({ coverPath: `books/${ID_A}/image.jpg` }),
      本の本体: validBook({ coverPath: `books/${ID_A}/book.epub` }),
      階層が深い: validBook({ coverPath: `books/${ID_A}/x/cover.jpg` }),
      バックスラッシュ: validBook({ coverPath: `books\\${ID_A}\\cover.jpg` }),
      末尾に文字: validBook({ coverPath: `books/${ID_A}/cover.jpgx` }),
      空: validBook({ coverPath: '' }),
      数値: validBook({ coverPath: 1 }),
    };
    for (const [label, value] of Object.entries(invalid)) {
      const error = errorOf(parseBook(value));
      expect(error.code, label).toBe('VALIDATION');
    }
  });

  it('不正のときは、detail に、入力の値（書名など）を含めない', () => {
    const error = errorOf(parseBook(validBook({ title: 1, originalFileName: 'SECRET.epub' })));
    expect(error.detail).toBeDefined();
    expect(error.detail).not.toContain('SECRET');
    const coverError = errorOf(parseBook(validBook({ coverPath: '/SECRET/cover.jpg' })));
    expect(coverError.detail).not.toContain('SECRET');
    expect(Object.keys(coverError).sort()).toStrictEqual(['code', 'detail']);
  });
});

describe('parseLibraryFile', () => {
  it('空の books と、複数の本を通す。本は、parseBook が返す形（知らない項目は捨てる）', () => {
    expect(parseLibraryFile(validLibrary({ books: [] }))).toStrictEqual({
      ok: true,
      value: { schemaVersion: SCHEMA_VERSION, books: [] },
    });
    const second = validBook({ id: ID_B, coverPath: null, extra: 1 });
    expect(
      parseLibraryFile(validLibrary({ books: [validBook(), second], extra: 'x' })),
    ).toStrictEqual({
      ok: true,
      value: {
        schemaVersion: SCHEMA_VERSION,
        books: [validBook(), validBook({ id: ID_B, coverPath: null })],
      },
    });
  });

  it('books が配列でない、1件の不正、同じ id の重複は、VALIDATION', () => {
    const invalid: Record<string, unknown> = {
      booksがない: { schemaVersion: SCHEMA_VERSION },
      booksがオブジェクト: validLibrary({ books: {} }),
      booksがnull: validLibrary({ books: null }),
      booksが文字列: validLibrary({ books: 'books' }),
      '2件目だけ不正': validLibrary({ books: [validBook(), validBook({ id: ID_B, title: 1 })] }),
      本が配列でなくnull: validLibrary({ books: [null] }),
      同じidが2件: validLibrary({ books: [validBook(), validBook({ title: '別の書名' })] }),
    };
    for (const [label, value] of Object.entries(invalid)) {
      const error = errorOf(parseLibraryFile(value));
      expect(error.code, label).toBe('VALIDATION');
    }
  });

  it('新しい版は、books が壊れていても、SCHEMA_UNKNOWN', () => {
    expect(parseLibraryFile({ schemaVersion: NEWER_VERSION, books: 'x' })).toStrictEqual({
      ok: false,
      error: { code: 'SCHEMA_UNKNOWN' },
    });
  });

  it('不正のときは、detail に、何件目かの値や書名を含めない', () => {
    const error = errorOf(
      parseLibraryFile(
        validLibrary({ books: [validBook({ title: 1, originalFileName: 'SECRET.epub' })] }),
      ),
    );
    expect(error.detail).toBeDefined();
    expect(error.detail).not.toContain('SECRET');
  });
});
