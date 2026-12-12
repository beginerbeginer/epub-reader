import { describe, expect, it } from 'vitest';
import {
  checkSchemaVersion,
  parseActiveFile,
  parseBook,
  parseLibraryFile,
  parseMetaFile,
  parseUserDataFile,
} from '../../src/main/storage/data-files.ts';
import { COVER_EXTENSIONS, SCHEMA_VERSION } from '../../src/shared/constants.ts';
import type { BookId } from '../../src/shared/types/ids.ts';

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

// userdata/<bookId>.json（詳細設計§4.3・§8.4。M2-10b）。位置・しおり・ハイライトの検査は、IPC の入力（§6.4）と同じ関数
// （`parseReadingPosition`・`parseBookmark`・`parseHighlight`）を使う。ここでは、ファイルの入れ物（版・本の ID・並び・重複）を確かめる。
// 項目ごとの細かい規則は、tests/unit/user-data-parse.test.ts が確かめる。

const MARKER = 'SECRET-MARKER-7f3a';
const BOOKMARK_ID = '3b241101-e2bb-4255-8caf-4136c566a962';
const OTHER_BOOKMARK_ID = '4c352212-f3cc-4366-9dbf-5247d677b073';
const CFI = 'epubcfi(/6/4!/4/2/1:0)';

const validPosition = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  cfi: CFI,
  progress: 0.5,
  chapterTitle: '第一章',
  updatedAt: AT,
  ...overrides,
});

const validBookmark = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: BOOKMARK_ID,
  cfi: CFI,
  label: '',
  chapterTitle: null,
  createdAt: AT,
  ...overrides,
});

const validHighlight = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: OTHER_BOOKMARK_ID,
  cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:12)',
  text: '吾輩は猫である。',
  color: 'yellow',
  note: '',
  chapterTitle: '一',
  createdAt: AT,
  updatedAt: AT,
  ...overrides,
});

const validUserData = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  schemaVersion: SCHEMA_VERSION,
  bookId: ID_A,
  position: validPosition(),
  bookmarks: [validBookmark()],
  highlights: [validHighlight()],
  ...overrides,
});

describe('parseUserDataFile', () => {
  it('位置・しおり・ハイライトの全項目を持つ値は、同じ中身で通る', () => {
    expect(parseUserDataFile(validUserData(), ID_A as BookId)).toStrictEqual({
      ok: true,
      value: validUserData(),
    });
  });

  it('空の読書データ（位置が null・しおりとハイライトが空）も通る', () => {
    const empty = validUserData({ position: null, bookmarks: [], highlights: [] });
    expect(parseUserDataFile(empty, ID_A as BookId)).toStrictEqual({ ok: true, value: empty });
  });

  it('知らない項目は、最上位・位置・しおり・ハイライトのどれでも捨てる。__proto__ は写らない', () => {
    const noisy = validUserData({
      extra: 1,
      position: validPosition({ extra: 2 }),
      bookmarks: [validBookmark({ extra: 3 })],
      highlights: [validHighlight({ extra: 4 })],
    });
    const parsed = parseUserDataFile(
      JSON.parse(`{"__proto__": {"polluted": true}, ${JSON.stringify(noisy).slice(1)}`),
      ID_A as BookId,
    );
    expect(parsed).toStrictEqual({ ok: true, value: validUserData() });
    expect(Object.getPrototypeOf(parsed.ok ? parsed.value : {})).toBe(Object.prototype);
  });

  it('版：整数でない・1 未満・文字列・欠落は VALIDATION', () => {
    for (const schemaVersion of [0, -1, 1.5, '1', null, undefined]) {
      const error = errorOf(parseUserDataFile(validUserData({ schemaVersion }), ID_A as BookId));
      expect(error.code, String(schemaVersion)).toBe('VALIDATION');
    }
  });

  it('新しい版は、ほかの項目が壊れていても、SCHEMA_UNKNOWN（版の判定が先）', () => {
    expect(
      parseUserDataFile(
        { schemaVersion: NEWER_VERSION, bookId: 1, position: 'x', bookmarks: 3 },
        ID_A as BookId,
      ),
    ).toStrictEqual({ ok: false, error: { code: 'SCHEMA_UNKNOWN' } });
  });

  it('bookId：欠落・形が違う・引数の本と違うは VALIDATION。detail に、入力の値を含めない', () => {
    const cases: Record<string, unknown> = {
      欠落: undefined,
      数: 1,
      短い: 'abc',
      大文字: 'A'.repeat(64),
      別の本: ID_B,
      値を含む: `${MARKER}${'0'.repeat(48)}`,
    };
    for (const [label, bookId] of Object.entries(cases)) {
      const error = errorOf(parseUserDataFile(validUserData({ bookId }), ID_A as BookId));
      expect(error.code, label).toBe('VALIDATION');
      expect(error.detail, label).toContain('bookId');
      expect(error.detail, label).not.toContain(MARKER);
      expect(error.detail, label).not.toContain(ID_B);
    }
  });

  it('bookId：形が違うものと、引数の本と違うものは、detail で区別できる（形の検査を飛ばしても、失敗にはなるが、理由が紛れる）', () => {
    const malformed = errorOf(parseUserDataFile(validUserData({ bookId: 'abc' }), ID_A as BookId));
    const otherBook = errorOf(parseUserDataFile(validUserData({ bookId: ID_B }), ID_A as BookId));

    expect(malformed.detail).not.toContain('違う');
    expect(otherBook.detail).toContain('違う');
    expect(malformed.detail).not.toBe(otherBook.detail);
  });

  it('position：欠落（undefined）・形が違うは VALIDATION。detail に position', () => {
    const cases: Record<string, unknown> = {
      欠落: undefined,
      文字列: 'x',
      配列: [],
      進み具合が範囲外: validPosition({ progress: 2 }),
      cfiが不正: validPosition({ cfi: MARKER }),
    };
    for (const [label, position] of Object.entries(cases)) {
      const error = errorOf(parseUserDataFile(validUserData({ position }), ID_A as BookId));
      expect(error.code, label).toBe('VALIDATION');
      expect(error.detail, label).toContain('position');
      expect(error.detail, label).not.toContain(MARKER);
    }
  });

  it('bookmarks・highlights：配列でない・要素が不正は VALIDATION。detail に、何番目か', () => {
    const notArrays: Record<string, unknown> = {
      bookmarksが欠落: validUserData({ bookmarks: undefined }),
      bookmarksがオブジェクト: validUserData({ bookmarks: {} }),
      highlightsがnull: validUserData({ highlights: null }),
      highlightsが文字列: validUserData({ highlights: 'x' }),
    };
    for (const [label, value] of Object.entries(notArrays)) {
      const error = errorOf(parseUserDataFile(value, ID_A as BookId));
      expect(error.code, label).toBe('VALIDATION');
    }
    const secondBookmarkBroken = validUserData({
      bookmarks: [validBookmark(), validBookmark({ id: OTHER_BOOKMARK_ID, label: 1 })],
    });
    const bookmarkError = errorOf(parseUserDataFile(secondBookmarkBroken, ID_A as BookId));
    expect(bookmarkError.code).toBe('VALIDATION');
    expect(bookmarkError.detail).toContain('bookmarks[1]');
    const firstHighlightBroken = validUserData({ highlights: [validHighlight({ color: MARKER })] });
    const highlightError = errorOf(parseUserDataFile(firstHighlightBroken, ID_A as BookId));
    expect(highlightError.code).toBe('VALIDATION');
    expect(highlightError.detail).toContain('highlights[0]');
    expect(highlightError.detail).not.toContain(MARKER);
  });

  it('同じ id が 2 件あれば VALIDATION。しおりとハイライトで、同じ文字列の id があっても通る', () => {
    const twoBookmarks = validUserData({
      bookmarks: [validBookmark(), validBookmark({ label: '別の名前' })],
    });
    const bookmarkError = errorOf(parseUserDataFile(twoBookmarks, ID_A as BookId));
    expect(bookmarkError.code).toBe('VALIDATION');
    expect(bookmarkError.detail).toContain('bookmarks[1]');
    const twoHighlights = validUserData({
      highlights: [validHighlight(), validHighlight({ note: '別のメモ' })],
    });
    const highlightError = errorOf(parseUserDataFile(twoHighlights, ID_A as BookId));
    expect(highlightError.code).toBe('VALIDATION');
    expect(highlightError.detail).toContain('highlights[1]');
    const sameIdAcrossKinds = validUserData({
      bookmarks: [validBookmark({ id: BOOKMARK_ID })],
      highlights: [validHighlight({ id: BOOKMARK_ID })],
    });
    expect(parseUserDataFile(sameIdAcrossKinds, ID_A as BookId).ok).toBe(true);
  });

  it('オブジェクトでない値（null・配列・文字列・数）は VALIDATION', () => {
    for (const value of [null, [], 'x', 1, undefined]) {
      const error = errorOf(parseUserDataFile(value, ID_A as BookId));
      expect(error.code, String(value)).toBe('VALIDATION');
    }
  });

  it('返す値は新しいオブジェクト：入力を、あとで書き換えても響かない', () => {
    const input = validUserData();
    const parsed = parseUserDataFile(input, ID_A as BookId);
    if (!parsed.ok) throw new Error('成功のはず');
    (input.bookmarks as unknown[]).push(validBookmark({ id: OTHER_BOOKMARK_ID }));
    (input.position as Record<string, unknown>).progress = 0.9;
    expect(parsed.value.bookmarks).toHaveLength(1);
    expect(parsed.value.position?.progress).toBe(0.5);
  });
});
