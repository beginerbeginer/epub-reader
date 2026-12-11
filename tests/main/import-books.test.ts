import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { importBooks, nodeImportSteps } from '../../src/main/import/import-books.ts';
import type { ImportContext, ImportSteps } from '../../src/main/import/import-books.ts';
import type { InspectedEpub } from '../../src/main/import/inspect.ts';
import type { BookToRegister } from '../../src/main/import/register.ts';
import type { CrashPointName } from '../../src/main/storage/crash-point.ts';
import { createLibraryStore } from '../../src/main/storage/library-store.ts';
import type { LibraryStore } from '../../src/main/storage/library-store.ts';
import { SCHEMA_VERSION } from '../../src/shared/constants.ts';
import { err } from '../../src/shared/result.ts';
import type { ImportOutcome, ImportRejectReason } from '../../src/shared/types/import.ts';
import { PACKAGE_PATH } from '../fixtures/build/epub.ts';
import { buildF03 } from '../fixtures/build/f03.ts';
import { buildF11 } from '../fixtures/build/f11.ts';
import { readZip } from '../fixtures/build/readers.ts';
import { baseEntries, replaceInEntry, zipBytes } from './support/epub-entries.ts';
import {
  contentsOf,
  createFixture,
  errno,
  libraryIds,
  listTree,
  openFolder,
  sha256Hex,
  writeWorkFile,
} from './support/library-fixture.ts';
import type { Fixture } from './support/library-fixture.ts';

// 取り込みの流れ（詳細設計§9.4.3。M2-08d）。実際の一時フォルダに、データフォルダと、元のファイルを作り、ディスクの状態と
// 結果で確かめる。拒否する本は F-11（docs/05 §3.10）、受理する本は F-03 と、F-11 の土台を 1 か所だけ変えた本。
// 段階ごとの結果と例外は、`steps` の差し替えで起こす。差し替えは、本物の段階を呼んでから、結果か例外を変える形にして、
// 本物の部品どうしの接続を保つ。
//
// あえてやらなかったこと：
// - コピー・判定・表紙・書誌・登録の、部品ごとの細かい境目。それぞれの試験（import-copy-hash・import-inspect・import-cover・
//   import-book-info・import-register）が確かめる。ここは、つなぎ（順序・結果の対応・後始末・例外）だけ。
// - 並列に呼んだときの順序。呼び出しの中は、直列で、呼び出しどうしの順序は、索引のキュー（§8.3）が、登録だけを直列にする。
//   同じ ID の同時の登録は、import-register の試験が確かめる。

const NOW_ISO = '2026-12-12T03:04:05.678Z';
const NOW = (): Date => new Date(NOW_ISO);

/** F-11 の土台の OPF の、書誌の行（f11.ts の TITLE・CREATOR・LANGUAGE）。 */
const BASE_TITLE = '拒否用の本の土台 F-11';
const BASE_AUTHOR = '試験用の著者';
const TITLE_LINE = `<dc:title>${BASE_TITLE}</dc:title>`;
const LANGUAGE_LINE = '<dc:language>ja</dc:language>';
const CREATOR_LINE = `<dc:creator>${BASE_AUTHOR}</dc:creator>`;
const SPINE_OPEN = '<spine>';

/** 濁点を、前の文字から分けた形（NFD）の `が`。文字そのものを、ソースに書かない。 */
const NFD_GA = `か${String.fromCodePoint(0x3099)}`;
const NFC_GA = String.fromCodePoint(0x304c);

const F03 = buildF03();
const F11 = buildF11();

/** 段階が投げる例外（同じものが、そのまま、呼び出し全体の失敗になることを確かめる）。 */
const FAILURE = new Error('段階の例外');

let fixture: Fixture;
let store: LibraryStore;

beforeEach(async () => {
  fixture = await createFixture();
  store = createLibraryStore({
    generationRoot: fixture.generationRoot,
    books: fixture.opened.library.books,
  });
});

afterEach(() => {
  fixture.cleanup();
});

// ---------------------------------------------------------------------------------------------
// 補助
// ---------------------------------------------------------------------------------------------

const gen = (...parts: string[]): string => join(fixture.generationRoot, ...parts);

/** 元のファイルを、`picked/` の下に作って、パスを返す（選んだファイルの代わり）。 */
function writeSource(relativePath: string, bytes: Uint8Array): string {
  const path = join(fixture.base, 'picked', relativePath);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
  return path;
}

/** 作業領域の中のファイルの名前（作業領域がなければ、空）。 */
const workFiles = (): string[] =>
  existsSync(fixture.workDir) ? readdirSync(fixture.workDir).sort() : [];

const contextOf = (extra: Partial<ImportContext> = {}): ImportContext => ({
  workDir: fixture.workDir,
  generationRoot: fixture.generationRoot,
  store,
  now: NOW,
  ...extra,
});

interface BookOptions {
  title?: string;
  language?: string;
  rtl?: boolean;
}

/** F-11 の土台の本（受理する）。`options` で書名・言語・方向を変えると、別の中身（別の ID）の本になる。 */
function bookBytes(options: BookOptions = {}): Uint8Array {
  let entries = baseEntries();
  if (options.title !== undefined) {
    entries = replaceInEntry(
      entries,
      PACKAGE_PATH,
      TITLE_LINE,
      `<dc:title>${options.title}</dc:title>`,
    );
  }
  if (options.language !== undefined) {
    entries = replaceInEntry(
      entries,
      PACKAGE_PATH,
      LANGUAGE_LINE,
      `<dc:language>${options.language}</dc:language>`,
    );
  }
  if (options.rtl === true) {
    entries = replaceInEntry(
      entries,
      PACKAGE_PATH,
      SPINE_OPEN,
      '<spine page-progression-direction="rtl">',
    );
  }
  return zipBytes(entries);
}

/** 書名・言語・著者がない本（受理する）。 */
function bareBytes(): Uint8Array {
  let entries = baseEntries();
  for (const line of [TITLE_LINE, LANGUAGE_LINE, CREATOR_LINE]) {
    entries = replaceInEntry(entries, PACKAGE_PATH, line, '');
  }
  return zipBytes(entries);
}

function f11Book(id: string): { id: string; epub: Uint8Array } {
  const book = F11.find((candidate) => candidate.id === id);
  if (book === undefined) throw new Error(`F-11 に ${id} がない`);
  return book;
}

/** 結果の要点：ファイル名と、状態（拒否なら、理由も）。 */
function summaryOf(outcome: ImportOutcome): string[] {
  switch (outcome.status) {
    case 'imported':
      return [outcome.fileName, 'imported'];
    case 'duplicate':
      return [outcome.fileName, 'duplicate'];
    case 'rejected':
      return [outcome.fileName, 'rejected', outcome.reason];
  }
}

/** 登録した本の、初期の userdata（詳細設計§9.4.2）。 */
const initialUserData = (bookId: string): string =>
  `${JSON.stringify({ schemaVersion: SCHEMA_VERSION, bookId, position: null, bookmarks: [], highlights: [] }, null, 2)}\n`;

/** 何も登録していない世代の、フォルダとファイルの一覧。 */
const FRESH_TREE = ['books/', 'library.json', 'meta.json', 'settings.json', 'userdata/'];

/** 1 冊（`id`）を、表紙なしで登録した世代の、一覧。 */
const treeWith = (id: string): string[] =>
  [...FRESH_TREE, `books/${id}/`, `books/${id}/book.epub`, `userdata/${id}.json`].sort();

interface Trace {
  /** 段階の呼び出しの記録（`copy <ファイル名>`・`inspect`・`extractCover`・`register`・`removeWorkFile`）。 */
  readonly log: string[];
  /** `copy` が受け取った引数。 */
  readonly copyCalls: { sourcePath: string; workDir: string }[];
  /** `copy` が返した作業コピーのパス。 */
  readonly copied: string[];
  /** `removeWorkFile` に渡されたパス。 */
  readonly removed: string[];
  /** `inspect` が返した値。 */
  readonly inspected: InspectedEpub[];
  /** `extractCover` が受け取った引数。 */
  readonly coverCalls: { workPath: string; packagePath: string; hasItem: boolean }[];
  /** `register` が受け取った入力。 */
  readonly registered: BookToRegister[];
}

/**
 * 本物の段階を呼んで、記録を残す `steps`。`overrides` の段階は、本物の代わりに呼ぶ（呼んだことは、記録に残る）。
 * 記録は、呼び出しの始まりに残すので、並列に動くと、呼び出しの順が入れ替わって、見つかる。
 */
function tracing(overrides: Partial<ImportSteps> = {}): { steps: ImportSteps; trace: Trace } {
  const trace: Trace = {
    log: [],
    copyCalls: [],
    copied: [],
    removed: [],
    inspected: [],
    coverCalls: [],
    registered: [],
  };
  const steps: ImportSteps = {
    copy: async (sourcePath, workDir) => {
      trace.log.push(`copy ${basename(sourcePath)}`);
      trace.copyCalls.push({ sourcePath, workDir });
      const result = await (overrides.copy ?? nodeImportSteps.copy)(sourcePath, workDir);
      if (result.ok) trace.copied.push(result.value.workPath);
      return result;
    },
    inspect: async (workPath) => {
      trace.log.push('inspect');
      const result = await (overrides.inspect ?? nodeImportSteps.inspect)(workPath);
      if (result.ok) trace.inspected.push(result.value);
      return result;
    },
    extractCover: (workPath, packagePath, item) => {
      trace.log.push('extractCover');
      trace.coverCalls.push({ workPath, packagePath, hasItem: item !== null });
      return (overrides.extractCover ?? nodeImportSteps.extractCover)(workPath, packagePath, item);
    },
    register: (input, context) => {
      trace.log.push('register');
      trace.registered.push(input);
      return (overrides.register ?? nodeImportSteps.register)(input, context);
    },
    removeWorkFile: (path) => {
      trace.log.push('removeWorkFile');
      trace.removed.push(path);
      return (overrides.removeWorkFile ?? nodeImportSteps.removeWorkFile)(path);
    },
  };
  return { steps, trace };
}

/** 1 回目の呼び出しだけ、`first` の結果に替える（2 回目からは、`real`）。 */
function onFirstCall<Args extends unknown[], Value>(
  real: (...args: Args) => Promise<Value>,
  first: () => Promise<Value>,
): (...args: Args) => Promise<Value> {
  let calls = 0;
  return (...args) => {
    calls += 1;
    return calls === 1 ? first() : real(...args);
  };
}

// ---------------------------------------------------------------------------------------------
// 実ファイル
// ---------------------------------------------------------------------------------------------

describe('実ファイルの取り込み', () => {
  it('受理する本（F-03。表紙つき）：imported。本体・表紙・userdata・索引が、そろい、作業領域は空', async () => {
    const source = writeSource('f03.epub', F03.epub);
    const id = sha256Hex(F03.epub);
    const coverEntry = readZip(F03.epub).entries.find((entry) =>
      entry.name.endsWith(F03.expected.cover.href),
    );
    const expectedBook = {
      id,
      title: F03.expected.title,
      authors: [...F03.expected.creators],
      language: F03.expected.language,
      pageProgressionDirection: 'default',
      coverPath: `books/${id}/cover.png`,
      originalFileName: 'f03.epub',
      fileSize: F03.epub.length,
      importedAt: NOW_ISO,
      lastOpenedAt: null,
    };

    const outcomes = await importBooks([source], contextOf());

    expect(outcomes).toEqual([{ status: 'imported', book: expectedBook, fileName: 'f03.epub' }]);
    expect(readFileSync(gen('books', id, 'book.epub'))).toEqual(Buffer.from(F03.epub));
    expect(readFileSync(gen('books', id, 'cover.png'))).toEqual(
      Buffer.from(coverEntry?.data ?? []),
    );
    expect(readFileSync(gen('userdata', `${id}.json`), 'utf8')).toBe(initialUserData(id));
    expect(libraryIds(fixture.generationRoot)).toEqual([id]);
    expect(store.list()).toEqual([expectedBook]);
    expect(workFiles()).toEqual([]);
    // 元のファイルは、残り、変わらない
    expect(readFileSync(source)).toEqual(Buffer.from(F03.epub));
    // 再起動と同じ手順（データフォルダを開き直す）で、登録した本が、読める
    const reopened = await openFolder(fixture.root);
    expect(reopened.library.books).toEqual([expectedBook]);
  });

  it('書名・著者・言語・表紙がない本：書名はファイル名から。著者は空、言語は null、表紙なし', async () => {
    const bytes = bareBytes();
    const id = sha256Hex(bytes);
    const source = writeSource('吾輩は猫である.epub', bytes);

    const outcomes = await importBooks([source], contextOf());

    expect(outcomes).toEqual([
      {
        status: 'imported',
        fileName: '吾輩は猫である.epub',
        book: {
          id,
          title: '吾輩は猫である',
          authors: [],
          language: null,
          pageProgressionDirection: 'default',
          coverPath: null,
          originalFileName: '吾輩は猫である.epub',
          fileSize: bytes.length,
          importedAt: NOW_ISO,
          lastOpenedAt: null,
        },
      },
    ]);
    expect(listTree(fixture.generationRoot)).toEqual(treeWith(id));
  });

  it('書誌は、整えて入る（言語は正規の形、方向は本のとおり）', async () => {
    const bytes = bookBytes({ title: '三四郎', language: 'EN-us', rtl: true });
    const outcomes = await importBooks([writeSource('sanshiro.epub', bytes)], contextOf());
    const [outcome] = outcomes;
    if (outcome?.status !== 'imported') throw new Error('取り込めなかった');
    expect(outcome.book).toMatchObject({
      title: '三四郎',
      authors: [BASE_AUTHOR],
      language: 'en-US',
      pageProgressionDirection: 'rtl',
    });
  });

  it('F-11 の 11 冊（10 冊の拒否と、受理する 1 冊）を、1 回の呼び出しで：結果は、入力と同じ件数・同じ順', async () => {
    const sources = F11.map((book) => writeSource(`${book.id}.epub`, book.epub));

    const outcomes = await importBooks(sources, contextOf());

    expect(outcomes.map(summaryOf)).toEqual(
      F11.map((book) =>
        book.expectedReason === null
          ? [`${book.id}.epub`, 'imported']
          : [`${book.id}.epub`, 'rejected', book.expectedReason],
      ),
    );
    const acceptedIds = F11.filter((book) => book.expectedReason === null).map((book) =>
      sha256Hex(book.epub),
    );
    expect(acceptedIds).toHaveLength(1);
    expect(libraryIds(fixture.generationRoot)).toEqual(acceptedIds);
    expect(readdirSync(gen('books')).sort()).toEqual(acceptedIds);
    expect(readdirSync(gen('userdata')).sort()).toEqual(acceptedIds.map((id) => `${id}.json`));
    expect(workFiles()).toEqual([]);
    // 元のファイルは、拒否した本も含めて、変わらない
    for (const book of F11) {
      expect(readFileSync(join(fixture.base, 'picked', `${book.id}.epub`))).toEqual(
        Buffer.from(book.epub),
      );
    }
  });

  it('混ぜた複数選択：順・件数・各結果が合い、拒否や、元がないことが、あとの本を止めない', async () => {
    const sanshiro = bookBytes({ title: '三四郎' });
    const sanshiroId = sha256Hex(sanshiro);
    const missing = join(fixture.base, 'picked', 'missing.epub');
    const sources = [
      writeSource('sanshiro.epub', sanshiro),
      writeSource('epub2.epub', f11Book('F-11-epub2').epub),
      writeSource('document.pdf', f11Book('F-11-not-epub').epub),
      writeSource('f03.epub', F03.epub),
      writeSource('sanshiro-copy.epub', sanshiro),
      missing,
    ];

    const outcomes = await importBooks(sources, contextOf());

    expect(outcomes.map(summaryOf)).toEqual([
      ['sanshiro.epub', 'imported'],
      ['epub2.epub', 'rejected', 'UNSUPPORTED_VERSION'],
      ['document.pdf', 'rejected', 'NOT_EPUB'],
      ['f03.epub', 'imported'],
      ['sanshiro-copy.epub', 'duplicate'],
      ['missing.epub', 'rejected', 'CORRUPT'],
    ]);
    expect(outcomes[4]).toEqual({
      status: 'duplicate',
      bookId: sanshiroId,
      fileName: 'sanshiro-copy.epub',
    });
    expect(libraryIds(fixture.generationRoot)).toEqual([sanshiroId, sha256Hex(F03.epub)]);
    expect(workFiles()).toEqual([]);
    expect(existsSync(missing)).toBe(false);
  });

  describe('重複', () => {
    it('同じファイルを、続けて 2 回：imported・duplicate（bookId は、1 冊目の ID）。1 冊になる', async () => {
      const bytes = bookBytes({ title: '三四郎' });
      const source = writeSource('sanshiro.epub', bytes);
      const id = sha256Hex(bytes);

      const outcomes = await importBooks([source, source], contextOf());

      expect(outcomes.map(summaryOf)).toEqual([
        ['sanshiro.epub', 'imported'],
        ['sanshiro.epub', 'duplicate'],
      ]);
      expect(outcomes[1]).toEqual({ status: 'duplicate', bookId: id, fileName: 'sanshiro.epub' });
      expect(libraryIds(fixture.generationRoot)).toEqual([id]);
      expect(workFiles()).toEqual([]);
    });

    it('別の呼び出しの、別の名前の同じ中身も duplicate。既存の本・注釈・索引は、変わらない', async () => {
      const bytes = bookBytes({ title: '三四郎' });
      const id = sha256Hex(bytes);
      await importBooks([writeSource('sanshiro.epub', bytes)], contextOf());
      // 利用者が、注釈を書いたあとの状態
      writeFileSync(gen('userdata', `${id}.json`), '{"notes":"利用者の注釈"}\n');
      const before = contentsOf(fixture.generationRoot);
      const listBefore = store.list();

      const outcomes = await importBooks([writeSource('renamed.epub', bytes)], contextOf());

      expect(outcomes).toEqual([{ status: 'duplicate', bookId: id, fileName: 'renamed.epub' }]);
      expect(contentsOf(fixture.generationRoot)).toEqual(before);
      expect(store.list()).toEqual(listBefore);
      expect(workFiles()).toEqual([]);
    });
  });

  it('入力が空：[]。データフォルダの木も、library.json のバイト列も、作業領域も、変わらない', async () => {
    const before = contentsOf(fixture.generationRoot);
    const tree = listTree(fixture.generationRoot);

    expect(await importBooks([], contextOf())).toEqual([]);

    expect(contentsOf(fixture.generationRoot)).toEqual(before);
    expect(listTree(fixture.generationRoot)).toEqual(tree);
    expect(existsSync(fixture.workDir)).toBe(false);
  });

  describe('fileName は、ファイル名だけ（フォルダの部分を含まない）', () => {
    it.each([
      [
        '深いフォルダの中の、日本語の名前',
        'a/b/c/夏目漱石 - 三四郎.epub',
        '夏目漱石 - 三四郎.epub',
      ],
      ['空白を含むフォルダと名前', 'dir with space/my book.epub', 'my book.epub'],
      ['大文字の拡張子', 'upper/BOOK.EPUB', 'BOOK.EPUB'],
    ])('%s', async (_label, relativePath, fileName) => {
      const source = writeSource(relativePath, bookBytes({ title: '題名' }));

      const [outcome] = await importBooks([source], contextOf());

      if (outcome?.status !== 'imported') throw new Error('取り込めなかった');
      expect(outcome.fileName).toBe(fileName);
      expect(outcome.book.originalFileName).toBe(fileName);
    });

    it('拒否・重複の結果の fileName も、ファイル名だけ', async () => {
      const bytes = bookBytes({ title: '題名' });
      const outcomes = await importBooks(
        [
          writeSource('x/y/epub2.epub', f11Book('F-11-epub2').epub),
          writeSource('x/y/z/first.epub', bytes),
          writeSource('x/second.epub', bytes),
        ],
        contextOf(),
      );
      expect(outcomes.map(summaryOf)).toEqual([
        ['epub2.epub', 'rejected', 'UNSUPPORTED_VERSION'],
        ['first.epub', 'imported'],
        ['second.epub', 'duplicate'],
      ]);
    });

    it('名前は、正規化しない（濁点が分かれた名前のまま）。書名がないときの書名だけが、NFC になる', async () => {
      const bytes = bareBytes();
      const name = `${NFD_GA}.epub`;

      const [outcome] = await importBooks([writeSource(name, bytes)], contextOf());

      if (outcome?.status !== 'imported') throw new Error('取り込めなかった');
      expect(outcome.fileName).toBe(name);
      expect(outcome.book.originalFileName).toBe(name);
      expect(outcome.book.title).toBe(NFC_GA);
    });
  });

  it('時計：now の値が importedAt になる。now を渡さないとき、importedAt は、実行の前後の時刻の間にある', async () => {
    const withClock = await importBooks(
      [writeSource('a.epub', bookBytes({ title: '甲' }))],
      contextOf(),
    );
    expect(withClock[0]).toMatchObject({ book: { importedAt: NOW_ISO } });

    const before = Date.now();
    const outcomes = await importBooks([writeSource('b.epub', bookBytes({ title: '乙' }))], {
      workDir: fixture.workDir,
      generationRoot: fixture.generationRoot,
      store,
    });
    const after = Date.now();
    const [outcome] = outcomes;
    if (outcome?.status !== 'imported') throw new Error('取り込めなかった');
    const importedAt = Date.parse(outcome.book.importedAt);
    expect(importedAt).toBeGreaterThanOrEqual(before);
    expect(importedAt).toBeLessThanOrEqual(after);
  });

  it('強制終了の地点：imported の 1 冊につき、1 回ずつ。duplicate は import:after-copy だけ。判定の拒否は、呼ばれない', async () => {
    const points: CrashPointName[] = [];
    const crashPoint = (name: CrashPointName): void => {
      points.push(name);
    };
    const bytes = bookBytes({ title: '甲' });

    await importBooks([writeSource('a.epub', bytes)], contextOf({ crashPoint }));
    expect(points).toEqual(['import:after-copy', 'import:after-place', 'import:after-index']);

    points.length = 0;
    await importBooks([writeSource('again.epub', bytes)], contextOf({ crashPoint }));
    expect(points).toEqual(['import:after-copy']);

    points.length = 0;
    await importBooks(
      [writeSource('epub2.epub', f11Book('F-11-epub2').epub)],
      contextOf({ crashPoint }),
    );
    expect(points).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// 段階のつなぎ
// ---------------------------------------------------------------------------------------------

describe('段階のつなぎ', () => {
  it('直列：1 冊の、コピー → 判定 → 表紙 → 登録 → 後始末が、終わってから、次の本のコピーが始まる', async () => {
    const { steps, trace } = tracing();
    const sources = [
      writeSource('a.epub', bookBytes({ title: '甲' })),
      writeSource('b.epub', bookBytes({ title: '乙' })),
    ];

    await importBooks(sources, contextOf({ steps }));

    expect(trace.log).toEqual([
      'copy a.epub',
      'inspect',
      'extractCover',
      'register',
      'removeWorkFile',
      'copy b.epub',
      'inspect',
      'extractCover',
      'register',
      'removeWorkFile',
    ]);
  });

  it('各段階に、前の段階の結果が渡る（判定が返した値が、表紙の取り出しと、登録の入力になる）', async () => {
    const { steps, trace } = tracing();
    const source = writeSource('f03.epub', F03.epub);

    await importBooks([source], contextOf({ steps }));

    const [copiedPath] = trace.copied;
    const [inspected] = trace.inspected;
    const [coverCall] = trace.coverCalls;
    const [registered] = trace.registered;
    if (
      copiedPath === undefined ||
      inspected === undefined ||
      coverCall === undefined ||
      registered === undefined
    ) {
      throw new Error('段階が、1 回ずつ呼ばれていない');
    }
    // 元のファイルは、選ばれたパスのまま、作業領域のフォルダへ、コピーされる
    expect(trace.copyCalls).toEqual([{ sourcePath: source, workDir: fixture.workDir }]);
    expect(dirname(copiedPath)).toBe(fixture.workDir);
    expect(coverCall).toEqual({
      workPath: copiedPath,
      packagePath: inspected.packagePath,
      hasItem: inspected.bibliography.cover !== null,
    });
    expect(inspected.bibliography.cover).not.toBeNull();
    expect(registered.workPath).toBe(copiedPath);
    expect(registered.cover?.extension).toBe('png');
    expect(registered.book.id).toBe(sha256Hex(F03.epub));
    // coverPath は、登録が、表紙から決める（渡さない）
    expect(registered.book).not.toHaveProperty('coverPath');
    expect(Object.keys(registered.book).sort()).toEqual(
      [
        'authors',
        'fileSize',
        'id',
        'importedAt',
        'language',
        'lastOpenedAt',
        'originalFileName',
        'pageProgressionDirection',
        'title',
      ].sort(),
    );
  });

  describe('理由の対応（あとの本は、続けて処理される）', () => {
    const COPY_FAILURES = [
      'NOT_EPUB',
      'CORRUPT',
      'TOO_LARGE',
      'DISK_FULL',
      'PERMISSION_DENIED',
    ] as const;
    const INSPECT_FAILURES: readonly ImportRejectReason[] = [
      'NOT_EPUB',
      'CORRUPT',
      'UNSUPPORTED_VERSION',
      'INVALID_VERSION',
      'FIXED_LAYOUT',
      'DRM',
      'UNKNOWN_PROTECTION',
      'TOO_LARGE',
    ];
    const REGISTER_FAILURES = ['DISK_FULL', 'PERMISSION_DENIED'] as const;

    it.each(COPY_FAILURES)(
      'copy が %s を返すと、その理由の rejected。判定以降は呼ばれない。作業コピーの後始末もない',
      async (reason) => {
        const { steps, trace } = tracing({
          copy: onFirstCall(nodeImportSteps.copy, () => Promise.resolve(err(reason))),
        });
        const first = writeSource('first.epub', bookBytes({ title: '甲' }));
        const second = writeSource('second.epub', bookBytes({ title: '乙' }));

        const outcomes = await importBooks([first, second], contextOf({ steps }));

        expect(outcomes.map(summaryOf)).toEqual([
          ['first.epub', 'rejected', reason],
          ['second.epub', 'imported'],
        ]);
        expect(trace.log).toEqual([
          'copy first.epub',
          'copy second.epub',
          'inspect',
          'extractCover',
          'register',
          'removeWorkFile',
        ]);
      },
    );

    it.each(INSPECT_FAILURES)(
      'inspect が %s を返すと、その理由の rejected。表紙・登録は呼ばれず、作業コピーは消える',
      async (reason) => {
        const { steps, trace } = tracing({
          inspect: onFirstCall(nodeImportSteps.inspect, () => Promise.resolve(err(reason))),
        });
        const first = writeSource('first.epub', bookBytes({ title: '甲' }));
        const second = writeSource('second.epub', bookBytes({ title: '乙' }));

        const outcomes = await importBooks([first, second], contextOf({ steps }));

        expect(outcomes.map(summaryOf)).toEqual([
          ['first.epub', 'rejected', reason],
          ['second.epub', 'imported'],
        ]);
        expect(trace.log).toEqual([
          'copy first.epub',
          'inspect',
          'removeWorkFile',
          'copy second.epub',
          'inspect',
          'extractCover',
          'register',
          'removeWorkFile',
        ]);
        expect(trace.removed).toEqual(trace.copied);
        expect(workFiles()).toEqual([]);
      },
    );

    it.each(REGISTER_FAILURES)(
      'register が %s を返すと、その理由の rejected。作業コピーは消える',
      async (reason) => {
        const { steps, trace } = tracing({
          register: onFirstCall(nodeImportSteps.register, () => Promise.resolve(err(reason))),
        });
        const first = writeSource('first.epub', bookBytes({ title: '甲' }));
        const second = writeSource('second.epub', bookBytes({ title: '乙' }));

        const outcomes = await importBooks([first, second], contextOf({ steps }));

        expect(outcomes.map(summaryOf)).toEqual([
          ['first.epub', 'rejected', reason],
          ['second.epub', 'imported'],
        ]);
        expect(trace.removed).toEqual(trace.copied);
        expect(workFiles()).toEqual([]);
        // 拒否した本は、蔵書に加わらない
        expect(libraryIds(fixture.generationRoot)).toEqual([sha256Hex(bookBytes({ title: '乙' }))]);
      },
    );
  });

  describe('後始末', () => {
    it('どの結果でも、その本の作業コピーが、1 回、消される。作業領域の、ほかのファイルは、残る', async () => {
      const { steps, trace } = tracing();
      // 作業領域に、別のファイルがある（消さない）
      writeWorkFile(fixture, new Uint8Array([1, 2, 3]), 'other.epub');
      const bytes = bookBytes({ title: '甲' });
      const sources = [
        writeSource('imported.epub', bytes),
        writeSource('rejected.epub', f11Book('F-11-epub2').epub),
        writeSource('duplicate.epub', bytes),
      ];

      const outcomes = await importBooks(sources, contextOf({ steps }));

      expect(outcomes.map(summaryOf)).toEqual([
        ['imported.epub', 'imported'],
        ['rejected.epub', 'rejected', 'UNSUPPORTED_VERSION'],
        ['duplicate.epub', 'duplicate'],
      ]);
      expect(trace.copied).toHaveLength(3);
      expect(trace.removed).toEqual(trace.copied);
      expect(workFiles()).toEqual(['other.epub']);
    });

    it('消す操作が失敗しても、その本の結果と、あとの本は、変わらない', async () => {
      const { steps } = tracing({ removeWorkFile: () => Promise.reject(errno('EACCES')) });
      const bytes = bookBytes({ title: '甲' });
      const sources = [
        writeSource('imported.epub', bytes),
        writeSource('rejected.epub', f11Book('F-11-epub2').epub),
        writeSource('duplicate.epub', bytes),
        writeSource('last.epub', bookBytes({ title: '乙' })),
      ];

      const outcomes = await importBooks(sources, contextOf({ steps }));

      expect(outcomes.map(summaryOf)).toEqual([
        ['imported.epub', 'imported'],
        ['rejected.epub', 'rejected', 'UNSUPPORTED_VERSION'],
        ['duplicate.epub', 'duplicate'],
        ['last.epub', 'imported'],
      ]);
      // 消せなかった作業コピー（拒否と重複の 2 つ）は、残る。起動時の回収が消す
      expect(workFiles()).toHaveLength(2);
    });
  });

  describe('例外（呼び出し全体の失敗）', () => {
    const STEP_NAMES = ['copy', 'inspect', 'extractCover', 'register'] as const;

    /** 2 回目の呼び出しだけ、`FAILURE` を投げる `steps` の差し替え。 */
    function failingOnSecond(step: (typeof STEP_NAMES)[number]): Partial<ImportSteps> {
      let calls = 0;
      const hit = (): boolean => {
        calls += 1;
        return calls === 2;
      };
      switch (step) {
        case 'copy':
          return {
            copy: (sourcePath, workDir) =>
              hit() ? Promise.reject(FAILURE) : nodeImportSteps.copy(sourcePath, workDir),
          };
        case 'inspect':
          return {
            inspect: (workPath) =>
              hit() ? Promise.reject(FAILURE) : nodeImportSteps.inspect(workPath),
          };
        case 'extractCover':
          return {
            extractCover: (workPath, packagePath, item) =>
              hit()
                ? Promise.reject(FAILURE)
                : nodeImportSteps.extractCover(workPath, packagePath, item),
          };
        case 'register':
          return {
            register: (input, context) =>
              hit() ? Promise.reject(FAILURE) : nodeImportSteps.register(input, context),
          };
      }
    }

    it.each(STEP_NAMES)(
      '%s が例外を投げると、同じ例外で失敗する。その本の作業コピーは消え、あとの本は処理されず、それまでの本は、蔵書に残る',
      async (step) => {
        const { steps, trace } = tracing(failingOnSecond(step));
        const firstBytes = bookBytes({ title: '甲' });
        const sources = [
          writeSource('first.epub', firstBytes),
          writeSource('second.epub', bookBytes({ title: '乙' })),
          writeSource('third.epub', bookBytes({ title: '丙' })),
        ];

        await expect(importBooks(sources, contextOf({ steps }))).rejects.toBe(FAILURE);

        expect(trace.log).not.toContain('copy third.epub');
        expect(libraryIds(fixture.generationRoot)).toEqual([sha256Hex(firstBytes)]);
        // コピーした作業コピーは、すべて、消される（copy が例外のときは、その本の作業コピーがない）
        expect(trace.removed).toEqual(trace.copied);
        expect(trace.copied).toHaveLength(step === 'copy' ? 1 : 2);
        expect(workFiles()).toEqual([]);
      },
    );

    it('例外のとき、作業コピーを消す操作の失敗は、元の例外を隠さない', async () => {
      const { steps } = tracing({
        register: () => Promise.reject(FAILURE),
        removeWorkFile: () => Promise.reject(errno('EIO')),
      });
      const source = writeSource('a.epub', bookBytes({ title: '甲' }));

      await expect(importBooks([source], contextOf({ steps }))).rejects.toBe(FAILURE);
    });
  });
});
