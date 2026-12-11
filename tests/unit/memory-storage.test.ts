import { describe, expect, it } from 'vitest';
import { createMemoryPorts } from '../../src/renderer/adapters/memory/memory-ports.ts';
import type { StoragePort } from '../../src/renderer/application/ports/storage-port.ts';
import { DEFAULT_SETTINGS, SCHEMA_VERSION } from '../../src/shared/constants.ts';
import type { ImportOutcome } from '../../src/shared/types/import.ts';
import type { BookUserData } from '../../src/shared/types/user-data.ts';
import {
  IMPORTED_AT,
  bookIdOf,
  expectCode,
  isoOf,
  makeBook,
  makeBookmark,
  makeHighlight,
  makePosition,
  unwrap,
} from './support/memory-fixtures.ts';

// メモリ用の StoragePort が、契約（詳細設計§5.2）を守ること。
// 契約は、main につなぐ実装も守る。ここでは、画面の試験と開発サーバーが使うメモリ用で確かめる。

const BOOK_A = bookIdOf('a');
const BOOK_B = bookIdOf('b');
const MISSING = bookIdOf('f');

const storageOf = (
  seed: Parameters<typeof createMemoryPorts>[0] = {
    books: [{ book: makeBook(BOOK_A) }, { book: makeBook(BOOK_B, '坊っちゃん') }],
  },
): StoragePort => createMemoryPorts(seed).storage;

describe('メモリ用の StoragePort：蔵書と設定', () => {
  it('loadLibrary は、シードの本を、入れた順に返す。何もなければ空', async () => {
    const library = unwrap(await storageOf().loadLibrary());
    expect(library.map((book) => book.id)).toStrictEqual([BOOK_A, BOOK_B]);
    expect(unwrap(await storageOf({}).loadLibrary())).toStrictEqual([]);
    expect(unwrap(await createMemoryPorts().storage.loadLibrary())).toStrictEqual([]);
  });

  it('loadSettings は、シードがなければ既定値。saveSettings のあとは、保存した値', async () => {
    const storage = storageOf();
    expect(unwrap(await storage.loadSettings())).toStrictEqual(DEFAULT_SETTINGS);

    const changed = { ...DEFAULT_SETTINGS, theme: 'dark' as const, fontScale: 1.25 };
    unwrap(await storage.saveSettings(changed));
    expect(unwrap(await storage.loadSettings())).toStrictEqual(changed);
  });

  it('loadSettings は、シードの設定を返す', async () => {
    const seeded = { ...DEFAULT_SETTINGS, theme: 'sepia' as const };
    const storage = storageOf({ settings: seeded });
    expect(unwrap(await storage.loadSettings())).toStrictEqual(seeded);
  });

  it('既定の設定は、保存形式の版と、詳細設計§4.4 の既定値を持つ', () => {
    expect(DEFAULT_SETTINGS).toStrictEqual({
      schemaVersion: SCHEMA_VERSION,
      theme: 'system',
      fontFamily: 'book',
      fontScale: 1,
      lineHeight: 1.7,
      margin: 2,
      horizontalFlow: 'paginated',
    });
  });
});

describe('メモリ用の StoragePort：読書データ', () => {
  it('loadUserData は、シードがなければ、空の読書データ（位置なし・しおりなし・注釈なし）', async () => {
    const userData = unwrap(await storageOf().loadUserData(BOOK_A));
    expect(userData).toStrictEqual({
      schemaVersion: SCHEMA_VERSION,
      bookId: BOOK_A,
      position: null,
      bookmarks: [],
      highlights: [],
    });
  });

  it('loadUserData は、シードの読書データを返す', async () => {
    const seeded = {
      schemaVersion: SCHEMA_VERSION,
      bookId: BOOK_A,
      position: makePosition('/6/8!/4/2/1:0'),
      bookmarks: [makeBookmark('bookmark-1')],
      highlights: [makeHighlight('highlight-1', 'メモ')],
    };
    const storage = storageOf({ books: [{ book: makeBook(BOOK_A), userData: seeded }] });
    expect(unwrap(await storage.loadUserData(BOOK_A))).toStrictEqual(seeded);
  });

  it('savePosition は、読書位置だけを変える（しおり・注釈・ほかの本は、変えない）', async () => {
    const storage = storageOf();
    unwrap(await storage.upsertBookmark(BOOK_A, makeBookmark('bookmark-1')));
    unwrap(await storage.upsertHighlight(BOOK_A, makeHighlight('highlight-1')));
    unwrap(await storage.savePosition(BOOK_B, makePosition('/6/2!/4/2/1:0')));
    const before = unwrap(await storage.loadUserData(BOOK_A));

    const position = makePosition('/6/10!/4/2/1:3', 0.5);
    unwrap(await storage.savePosition(BOOK_A, position));

    const after = unwrap(await storage.loadUserData(BOOK_A));
    expect(after).toStrictEqual({ ...before, position });
    expect(unwrap(await storage.loadUserData(BOOK_B)).position).toStrictEqual(
      makePosition('/6/2!/4/2/1:0'),
    );
  });

  it('upsertBookmark・upsertHighlight は、同じ ID の再送を1件にまとめる（置き換え）。別の ID は、別の1件', async () => {
    const storage = storageOf();
    unwrap(await storage.upsertBookmark(BOOK_A, makeBookmark('bookmark-1', '最初')));
    unwrap(await storage.upsertBookmark(BOOK_A, makeBookmark('bookmark-1', '最初')));
    unwrap(await storage.upsertBookmark(BOOK_A, makeBookmark('bookmark-1', '名前を変えた')));
    unwrap(await storage.upsertBookmark(BOOK_A, makeBookmark('bookmark-2', '別の栞')));
    unwrap(await storage.upsertHighlight(BOOK_A, makeHighlight('highlight-1', '最初')));
    unwrap(await storage.upsertHighlight(BOOK_A, makeHighlight('highlight-1', '最初')));
    unwrap(await storage.upsertHighlight(BOOK_A, makeHighlight('highlight-1', '書き直した')));
    unwrap(await storage.upsertHighlight(BOOK_A, makeHighlight('highlight-2', '別の注釈')));

    const userData = unwrap(await storage.loadUserData(BOOK_A));
    expect(userData.bookmarks.map((b) => [b.id, b.label])).toStrictEqual([
      ['bookmark-1', '名前を変えた'],
      ['bookmark-2', '別の栞'],
    ]);
    expect(userData.highlights.map((h) => [h.id, h.note])).toStrictEqual([
      ['highlight-1', '書き直した'],
      ['highlight-2', '別の注釈'],
    ]);
  });

  it('deleteBookmark・deleteHighlight は、指定した ID だけを消す。ID がなくても成功する（再送しても、結果が変わらない）', async () => {
    const storage = storageOf();
    unwrap(await storage.upsertBookmark(BOOK_A, makeBookmark('bookmark-1')));
    unwrap(await storage.upsertBookmark(BOOK_A, makeBookmark('bookmark-2')));
    unwrap(await storage.upsertHighlight(BOOK_A, makeHighlight('highlight-1')));
    unwrap(await storage.upsertHighlight(BOOK_A, makeHighlight('highlight-2')));

    unwrap(await storage.deleteBookmark(BOOK_A, 'bookmark-1' as never));
    unwrap(await storage.deleteBookmark(BOOK_A, 'bookmark-1' as never));
    unwrap(await storage.deleteHighlight(BOOK_A, 'highlight-1' as never));
    unwrap(await storage.deleteHighlight(BOOK_A, 'highlight-not-exist' as never));

    const userData = unwrap(await storage.loadUserData(BOOK_A));
    expect(userData.bookmarks.map((b) => b.id)).toStrictEqual(['bookmark-2']);
    expect(userData.highlights.map((h) => h.id)).toStrictEqual(['highlight-2']);
  });

  it('markOpened は、その本の lastOpenedAt だけを変える', async () => {
    const storage = storageOf();
    const openedAt = isoOf('2026-12-03T09:00:00+09:00');
    unwrap(await storage.markOpened(BOOK_A, openedAt));

    const library = unwrap(await storage.loadLibrary());
    expect(library).toStrictEqual([
      { ...makeBook(BOOK_A), lastOpenedAt: openedAt },
      makeBook(BOOK_B, '坊っちゃん'),
    ]);
    expect(library[0]?.importedAt).toBe(IMPORTED_AT);
  });

  it('deleteBook は、本と読書データを消す。ほかの本は、変えない', async () => {
    const storage = storageOf();
    unwrap(await storage.upsertHighlight(BOOK_A, makeHighlight('highlight-1')));
    unwrap(await storage.upsertHighlight(BOOK_B, makeHighlight('highlight-2')));

    unwrap(await storage.deleteBook(BOOK_A));

    expect(unwrap(await storage.loadLibrary()).map((book) => book.id)).toStrictEqual([BOOK_B]);
    expectCode(await storage.loadUserData(BOOK_A), 'NOT_FOUND');
    expect(unwrap(await storage.loadUserData(BOOK_B)).highlights.map((h) => h.id)).toStrictEqual([
      'highlight-2',
    ]);
  });

  it('蔵書にない本への操作は、どれも NOT_FOUND', async () => {
    const storage = storageOf();
    expectCode(await storage.loadUserData(MISSING), 'NOT_FOUND', 'loadUserData');
    expectCode(
      await storage.savePosition(MISSING, makePosition('/6/2!/4/2/1:0')),
      'NOT_FOUND',
      'savePosition',
    );
    expectCode(
      await storage.upsertBookmark(MISSING, makeBookmark('b')),
      'NOT_FOUND',
      'upsertBookmark',
    );
    expectCode(await storage.deleteBookmark(MISSING, 'b' as never), 'NOT_FOUND', 'deleteBookmark');
    expectCode(
      await storage.upsertHighlight(MISSING, makeHighlight('h')),
      'NOT_FOUND',
      'upsertHighlight',
    );
    expectCode(
      await storage.deleteHighlight(MISSING, 'h' as never),
      'NOT_FOUND',
      'deleteHighlight',
    );
    expectCode(
      await storage.markOpened(MISSING, isoOf('2026-12-03T09:00:00+09:00')),
      'NOT_FOUND',
      'markOpened',
    );
    expectCode(await storage.deleteBook(MISSING), 'NOT_FOUND', 'deleteBook');
    // 失敗した操作は、蔵書を変えない
    expect(unwrap(await storage.loadLibrary())).toHaveLength(2);
  });

  it('返す値は複製で、変えても、保存している内容は変わらない。渡した値を、あとから変えても、同じ', async () => {
    const storage = storageOf();
    const position = makePosition('/6/8!/4/2/1:0');
    unwrap(await storage.savePosition(BOOK_A, position));
    position.progress = 0.99;

    const first = unwrap(await storage.loadUserData(BOOK_A));
    expect(first.position?.progress).toBe(0.25);
    first.bookmarks.push(makeBookmark('bookmark-1'));
    if (first.position) first.position.progress = 0.5;
    const library = unwrap(await storage.loadLibrary());
    library.length = 0;

    const second = unwrap(await storage.loadUserData(BOOK_A));
    expect(second.bookmarks).toStrictEqual([]);
    expect(second.position?.progress).toBe(0.25);
    expect(unwrap(await storage.loadLibrary())).toHaveLength(2);
  });

  it('複製は、蔵書・設定・しおり・注釈でも同じ（返された値や渡した値を書き換えても、保存している内容は変わらない）', async () => {
    const storage = storageOf();

    for (const book of unwrap(await storage.loadLibrary())) book.title = '書き換えた題名';
    expect(unwrap(await storage.loadLibrary()).map((book) => book.title)).toStrictEqual([
      '吾輩は猫である',
      '坊っちゃん',
    ]);

    unwrap(await storage.loadSettings()).fontScale = 2;
    expect(unwrap(await storage.loadSettings()).fontScale).toBe(DEFAULT_SETTINGS.fontScale);

    const next = { ...DEFAULT_SETTINGS, fontScale: 1.5 };
    unwrap(await storage.saveSettings(next));
    next.fontScale = 2;
    expect(unwrap(await storage.loadSettings()).fontScale).toBe(1.5);

    const bookmark = makeBookmark('bookmark-1');
    const highlight = makeHighlight('highlight-1', '最初のメモ');
    unwrap(await storage.upsertBookmark(BOOK_A, bookmark));
    unwrap(await storage.upsertHighlight(BOOK_A, highlight));
    bookmark.label = '書き換えた栞';
    highlight.note = '書き換えたメモ';
    const userData = unwrap(await storage.loadUserData(BOOK_A));
    expect(userData.bookmarks.map((b) => b.label)).toStrictEqual(['栞']);
    expect(userData.highlights.map((h) => h.note)).toStrictEqual(['最初のメモ']);
  });
});

describe('メモリ用の StoragePort：取り込み・本の URL・そのほか', () => {
  const imported = (id: ReturnType<typeof bookIdOf>, title: string): ImportOutcome => ({
    status: 'imported',
    book: makeBook(id, title),
    fileName: `${title}.epub`,
  });

  it('importBooks は、表のとおりの結果を返す。imported は、蔵書に加わり、空の読書データができる', async () => {
    const newcomer = bookIdOf('c');
    const storage = storageOf({
      books: [{ book: makeBook(BOOK_A) }],
      imports: {
        'token-new': imported(newcomer, '三四郎'),
        'token-dup': { status: 'duplicate', bookId: BOOK_A, fileName: '吾輩は猫である.epub' },
        'token-bad': { status: 'rejected', reason: 'DRM', fileName: '保護された本.epub' },
      },
    });

    const outcomes = unwrap(
      await storage.importBooks([
        { kind: 'token', token: 'token-new' },
        { kind: 'token', token: 'token-dup' },
        { kind: 'token', token: 'token-bad' },
      ]),
    );

    expect(outcomes.map((outcome) => outcome.status)).toStrictEqual([
      'imported',
      'duplicate',
      'rejected',
    ]);
    expect(unwrap(await storage.loadLibrary()).map((book) => book.id)).toStrictEqual([
      BOOK_A,
      newcomer,
    ]);
    expect(unwrap(await storage.loadUserData(newcomer))).toStrictEqual({
      schemaVersion: SCHEMA_VERSION,
      bookId: newcomer,
      position: null,
      bookmarks: [],
      highlights: [],
    });
  });

  it('importBooks は、表にない token と、使い済みの token を、VALIDATION にする（蔵書は変えない）', async () => {
    const newcomer = bookIdOf('c');
    const storage = storageOf({ imports: { 'token-new': imported(newcomer, '三四郎') } });

    expectCode(
      await storage.importBooks([{ kind: 'token', token: 'token-unknown' }]),
      'VALIDATION',
      '表にない',
    );
    unwrap(await storage.importBooks([{ kind: 'token', token: 'token-new' }]));
    expectCode(
      await storage.importBooks([{ kind: 'token', token: 'token-new' }]),
      'VALIDATION',
      '使い済み',
    );
    expect(unwrap(await storage.loadLibrary())).toHaveLength(1);
  });

  it('importBooks は、1回の呼び出しに同じ token が2つあると、VALIDATION にする（蔵書は変えず、token も使わない）', async () => {
    const storage = storageOf({ imports: { 'token-new': imported(bookIdOf('c'), '三四郎') } });

    expectCode(
      await storage.importBooks([
        { kind: 'token', token: 'token-new' },
        { kind: 'token', token: 'token-new' },
      ]),
      'VALIDATION',
    );
    expect(unwrap(await storage.loadLibrary())).toHaveLength(0);
    expect(unwrap(await storage.importBooks([{ kind: 'token', token: 'token-new' }]))).toHaveLength(
      1,
    );
  });

  it('importBooks は、無効な token が1つでも混ざると、全体を VALIDATION にする（有効な token も、蔵書も、変えない）', async () => {
    const storage = storageOf({ imports: { 'token-new': imported(bookIdOf('c'), '三四郎') } });

    expectCode(
      await storage.importBooks([
        { kind: 'token', token: 'token-new' },
        { kind: 'token', token: 'token-unknown' },
      ]),
      'VALIDATION',
    );
    expect(unwrap(await storage.loadLibrary())).toHaveLength(0);
    expect(unwrap(await storage.importBooks([{ kind: 'token', token: 'token-new' }]))).toHaveLength(
      1,
    );
  });

  it('importBooks は、imported の本がすでに蔵書にあるときは、蔵書も読書データも変えない', async () => {
    const storage = storageOf({
      books: [{ book: makeBook(BOOK_A) }],
      imports: { 'token-again': imported(BOOK_A, '同じ ID の別の題名') },
    });
    unwrap(await storage.savePosition(BOOK_A, makePosition('/6/8!/4/2/1:0')));

    const [outcome] = unwrap(await storage.importBooks([{ kind: 'token', token: 'token-again' }]));

    expect(outcome?.status).toBe('imported');
    expect(unwrap(await storage.loadLibrary()).map((book) => book.title)).toStrictEqual([
      '吾輩は猫である',
    ]);
    expect(unwrap(await storage.loadUserData(BOOK_A)).position?.progress).toBe(0.25);
  });

  it('importBooks は、表の値を複製して使う（結果を書き換えても、そのあとの操作をしても、表は変わらない）', async () => {
    const newcomer = bookIdOf('c');
    const table = { 'token-new': imported(newcomer, '三四郎') };
    const storage = storageOf({ imports: table });

    const [outcome] = unwrap(await storage.importBooks([{ kind: 'token', token: 'token-new' }]));
    if (outcome?.status !== 'imported') throw new Error('imported のはず');
    outcome.book.title = '書き換えた題名';
    unwrap(await storage.markOpened(newcomer, isoOf('2026-12-03T09:00:00+09:00')));

    expect(table['token-new']).toStrictEqual(imported(newcomer, '三四郎'));
  });

  it('importBooks は、ポートを作ったあとに、シードの結果を書き換えても、変わらない（token を使う前に書き換える）', async () => {
    const newcomer = bookIdOf('c');
    const seeded = imported(newcomer, '三四郎');
    const storage = storageOf({ imports: { 'token-new': seeded } });
    if (seeded.status !== 'imported') throw new Error('imported のはず');

    seeded.book.title = '書き換えた題名';
    const [outcome] = unwrap(await storage.importBooks([{ kind: 'token', token: 'token-new' }]));

    if (outcome?.status !== 'imported') throw new Error('imported のはず');
    expect(outcome.book.title).toBe('三四郎');
    expect(unwrap(await storage.loadLibrary()).map((book) => book.title)).toStrictEqual(['三四郎']);
  });

  it('bookUrl は、blob: の URL。同じ本には同じ URL で、取得すると、シードの中身が返る', async () => {
    const epub = new Uint8Array([80, 75, 3, 4, 1, 2, 3]);
    const storage = storageOf({
      books: [{ book: makeBook(BOOK_A), epub }, { book: makeBook(BOOK_B) }],
    });

    const url = storage.bookUrl(BOOK_A);
    expect(url.startsWith('blob:')).toBe(true);
    expect(storage.bookUrl(BOOK_A)).toBe(url);
    expect(storage.bookUrl(BOOK_B)).not.toBe(url);
    expect(new Uint8Array(await (await fetch(url)).arrayBuffer())).toStrictEqual(epub);
    expect((await fetch(url)).headers.get('content-type')).toBe('application/epub+zip');
    expect((await (await fetch(storage.bookUrl(BOOK_B))).arrayBuffer()).byteLength).toBe(0);
  });

  it('coverUrl は、cover のある本に、blob: の URL。同じ本には同じ URL で、取得すると、シードの中身と媒体の種類が返る（M3-03c）', async () => {
    const png = new Uint8Array([137, 80, 78, 71, 1, 2]);
    const svg = new Uint8Array([60, 115, 118, 103, 62]);
    const storage = storageOf({
      books: [
        { book: makeBook(BOOK_A), cover: { bytes: png, mediaType: 'image/png' } },
        { book: makeBook(BOOK_B), cover: { bytes: svg, mediaType: 'image/svg+xml' } },
      ],
    });

    const urlA = storage.coverUrl(BOOK_A);
    const urlB = storage.coverUrl(BOOK_B);
    if (urlA === null || urlB === null) throw new Error('cover のある本の URL は、null でない');
    expect(urlA.startsWith('blob:')).toBe(true);
    expect(storage.coverUrl(BOOK_A)).toBe(urlA);
    expect(urlB).not.toBe(urlA);
    expect(new Uint8Array(await (await fetch(urlA)).arrayBuffer())).toStrictEqual(png);
    expect((await fetch(urlA)).headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await (await fetch(urlB)).arrayBuffer())).toStrictEqual(svg);
    expect((await fetch(urlB)).headers.get('content-type')).toBe('image/svg+xml');
  });

  it('coverUrl は、cover のない本と、蔵書にない本に null。本の URL とは別のもの', () => {
    const storage = storageOf({
      books: [
        { book: makeBook(BOOK_A), epub: new Uint8Array([80, 75, 3, 4]) },
        { book: makeBook(BOOK_B), cover: { bytes: new Uint8Array([1]), mediaType: 'image/png' } },
      ],
    });

    expect(storage.coverUrl(BOOK_A)).toBeNull();
    expect(storage.coverUrl(MISSING)).toBeNull();
    expect(storage.coverUrl(BOOK_B)).not.toBe(storage.bookUrl(BOOK_B));
  });

  it('deleteBook は、表紙の URL も、本の URL も、使えなくする（取得すると失敗する。M3-03c）', async () => {
    const storage = storageOf({
      books: [
        {
          book: makeBook(BOOK_A),
          epub: new Uint8Array([80, 75, 3, 4]),
          cover: { bytes: new Uint8Array([1, 2]), mediaType: 'image/png' },
        },
      ],
    });
    const bookUrl = storage.bookUrl(BOOK_A);
    const coverUrl = storage.coverUrl(BOOK_A);
    if (coverUrl === null) throw new Error('cover のある本の URL は、null でない');
    expect((await fetch(coverUrl)).ok).toBe(true);

    unwrap(await storage.deleteBook(BOOK_A));

    await expect(fetch(coverUrl)).rejects.toThrow();
    await expect(fetch(bookUrl)).rejects.toThrow();
    expect(storage.coverUrl(BOOK_A)).toBeNull();
  });

  it('deleteBook は、本の URL も使えなくする（取得すると失敗する）', async () => {
    const storage = storageOf({
      books: [{ book: makeBook(BOOK_A), epub: new Uint8Array([80, 75, 3, 4]) }],
    });
    const url = storage.bookUrl(BOOK_A);
    expect((await fetch(url)).ok).toBe(true);

    unwrap(await storage.deleteBook(BOOK_A));

    await expect(fetch(url)).rejects.toThrow();
  });

  it('シードは、読み込んだあとの書き換えも、操作の影響も、お互いに受けない（同じシードを、複数の試験で使い回せる）', async () => {
    const epub = new Uint8Array([80, 75, 3, 4]);
    const userData: BookUserData = {
      schemaVersion: SCHEMA_VERSION,
      bookId: BOOK_A,
      position: null,
      bookmarks: [],
      highlights: [],
    };
    const cover = { bytes: new Uint8Array([1, 2, 3]), mediaType: 'image/png' };
    const entry = { book: makeBook(BOOK_A), epub, userData, cover };
    const seed = { books: [entry] };
    const first = createMemoryPorts(seed).storage;

    // 操作は、シードを変えない
    unwrap(await first.markOpened(BOOK_A, isoOf('2026-12-03T09:00:00+09:00')));
    unwrap(await first.upsertBookmark(BOOK_A, makeBookmark('bookmark-1')));
    expect(entry.book.lastOpenedAt).toBeNull();
    expect(entry.userData.bookmarks).toStrictEqual([]);
    const second = createMemoryPorts(seed).storage;
    expect(unwrap(await second.loadLibrary()).map((book) => book.lastOpenedAt)).toStrictEqual([
      null,
    ]);
    expect(unwrap(await second.loadUserData(BOOK_A)).bookmarks).toStrictEqual([]);

    // シードの書き換えは、すでに作ったものを変えない
    entry.book.title = '書き換えた題名';
    epub[0] = 0;
    cover.bytes[0] = 0;
    expect(unwrap(await first.loadLibrary()).map((book) => book.title)).toStrictEqual([
      '吾輩は猫である',
    ]);
    expect(new Uint8Array(await (await fetch(first.bookUrl(BOOK_A))).arrayBuffer())).toStrictEqual(
      new Uint8Array([80, 75, 3, 4]),
    );
    const coverUrl = first.coverUrl(BOOK_A);
    if (coverUrl === null) throw new Error('cover のある本の URL は、null でない');
    expect(new Uint8Array(await (await fetch(coverUrl)).arrayBuffer())).toStrictEqual(
      new Uint8Array([1, 2, 3]),
    );
  });

  it('cover のない本の coverUrl は null。バックアップは対応しない（IO）。dataFolderPath は文字列', async () => {
    const storage = storageOf();
    expect(storage.coverUrl(BOOK_A)).toBeNull();
    expectCode(await storage.exportBackup({ kind: 'token', token: 't' }), 'IO', 'exportBackup');
    expectCode(await storage.restoreBackup({ kind: 'token', token: 't' }), 'IO', 'restoreBackup');
    expect(unwrap(await storage.dataFolderPath()).length).toBeGreaterThan(0);
  });
});
