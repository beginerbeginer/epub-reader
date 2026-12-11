import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { importBooks } from '../../src/main/import/import-books.ts';
import type { ImportContext } from '../../src/main/import/import-books.ts';
import { createImportHandlers } from '../../src/main/ipc/import-handlers.ts';
import type { PickedFiles } from '../../src/main/ipc/import-handlers.ts';
import { createLibraryHandlers } from '../../src/main/ipc/library-handlers.ts';
import { createTokenRegistry } from '../../src/main/ipc/token-registry.ts';
import type { TokenPurpose, TokenRegistry } from '../../src/main/ipc/token-registry.ts';
import type { DataSession, DataSessionSource } from '../../src/main/storage/data-session.ts';
import { createLibraryStore } from '../../src/main/storage/library-store.ts';
import { TOKEN_PATTERN, TOKEN_TTL_MS } from '../../src/shared/constants.ts';
import { err, ok } from '../../src/shared/result.ts';
import type { AppError } from '../../src/shared/types/errors.ts';
import type { BookId } from '../../src/shared/types/ids.ts';
import type { ImportOutcome, ImportSource } from '../../src/shared/types/import.ts';
import { buildF03 } from '../fixtures/build/f03.ts';
import { createFixture, sha256Hex } from './support/library-fixture.ts';
import type { Fixture } from './support/library-fixture.ts';

// 取り込みの 3 経路（`import:pick`・`import:fromPaths`・`import:run`。詳細設計§6.5「取り込みと蔵書の経路の処理」。M2-08e1）。
// token の登録簿は本物（時計と乱数だけ固定）、束（`DataSession`）の索引は、一時フォルダの有効世代に置いた本物。
// ダイアログは、結果を返す偽物。`importBooks` は、呼ばれた引数を記録して結果を返す偽物にする。ただし、最後の「つないだ流れ」の
// 試験だけは、本物の `importBooks`（と、本物の EPUB）を通す。
//
// あえてやらなかったこと：
// - 入力の形の検証（`paths` が絶対パスか、`sources` の token の形か）。受け口（`registerIpc`）が、処理の手前で行う。
//   tests/unit/ipc-input*.test.ts と tests/main/ipc-register.test.ts が確かめる。ここの処理は、検証ずみの入力だけを受ける。
// - ダイアログに渡す条件（選べるのは EPUB だけ、複数選択）。`main/index.ts` が、本物のダイアログを呼ぶ側で決める。
//   tests/e2e/import-books.spec.ts が、実Electronで、記録された条件を見る。
// - 取り込みの中身の細かい規則（判定、書誌、表紙、登録、後始末）。tests/main/import-*.test.ts が確かめる。ここは、経路のつなぎ。

const SOURCE_PATHS = ['/Users/宮垣/本 1.epub', '/Users/宮垣/book 2.epub', '/Users/宮垣/3.EPUB'];
const FAILURE: AppError = { code: 'IO', detail: 'DATA_FOLDER_NOT_OPEN' };
const NEVER_ISSUED = 'f'.repeat(32);
const OTHER_PURPOSES: readonly TokenPurpose[] = ['restore', 'backup-save', 'markdown-save'];
/** 偽の `importBooks` が返す、重複の結果が持つ本の ID。 */
const DUPLICATE_ID = 'd'.repeat(64) as BookId;
/** 偽の `importBooks` が投げる例外（同じものが、そのまま、処理の失敗になることを確かめる）。 */
const UNEXPECTED = new Error('取り込みの例外');

const F03 = buildF03();

let fixture: Fixture;
let session: DataSession;

beforeEach(async () => {
  fixture = await createFixture();
  session = {
    generationRoot: fixture.generationRoot,
    workDir: fixture.workDir,
    store: createLibraryStore({
      generationRoot: fixture.generationRoot,
      books: fixture.opened.library.books,
    }),
  };
});

afterEach(() => {
  fixture.cleanup();
});

// ---------------------------------------------------------------------------------------------
// 補助
// ---------------------------------------------------------------------------------------------

interface ImportCall {
  readonly paths: readonly string[];
  readonly context: ImportContext;
}

interface Harness {
  readonly handlers: ReturnType<typeof createImportHandlers>;
  readonly registry: TokenRegistry;
  readonly clock: { now: number };
  /** ダイアログを開いた回数。 */
  readonly picks: { count: number };
  /** 偽の `importBooks` が受けた呼び出し（本物のときは、空のまま）。 */
  readonly imports: ImportCall[];
}

interface BuildOptions {
  /** 束を返す関数。既定は、いまの試験の束。 */
  readonly session?: DataSessionSource;
  /** ダイアログの結果。既定は、取り消し。 */
  readonly picked?: PickedFiles;
  /** 偽の `importBooks`。既定は、どの本も重複にして返す。`'real'` は、本物を使う。 */
  readonly importBooks?: typeof importBooks | 'real';
}

function newRegistry(clock: { now: number }): TokenRegistry {
  let counter = 0;
  return createTokenRegistry({
    now: () => clock.now,
    randomBytes: (size) => {
      counter += 1;
      return Uint8Array.from({ length: size }, (_, index) => (counter * 31 + index * 7) % 256);
    },
  });
}

const duplicatesOf = (paths: readonly string[]): ImportOutcome[] =>
  paths.map((path) => ({ status: 'duplicate', bookId: DUPLICATE_ID, fileName: basename(path) }));

function build(options: BuildOptions = {}): Harness {
  const clock = { now: 1_000 };
  const registry = newRegistry(clock);
  const picks = { count: 0 };
  const imports: ImportCall[] = [];
  const recordingImport: typeof importBooks = (paths, context) => {
    imports.push({ paths, context });
    return Promise.resolve(duplicatesOf(paths));
  };
  const handlers = createImportHandlers({
    tokens: registry,
    session: options.session ?? (() => ok(session)),
    pickEpubFiles: () => {
      picks.count += 1;
      return Promise.resolve(options.picked ?? { canceled: true, filePaths: [] });
    },
    ...(options.importBooks === 'real'
      ? {}
      : { importBooks: options.importBooks ?? recordingImport }),
  });
  return { handlers, registry, clock, picks, imports };
}

const tokenSource = (token: string): ImportSource => ({ kind: 'token', token });

/** 登録簿に、用途 `import` の token を発行して、`run` に渡せる形にする。 */
const issued = (harness: Harness, path: string): ImportSource =>
  tokenSource(harness.registry.issue('import', path));

/** `import:pick` を呼んで、成功の値を返す。 */
async function pickSources(harness: Harness): Promise<ImportSource[]> {
  const result = await harness.handlers['import:pick'](undefined);
  if (!result.ok) throw new Error(`選べるはず：${result.error.code}`);
  return result.value;
}

/** `import:run` を呼んで、成功の値を返す。 */
async function runOutcomes(harness: Harness, sources: ImportSource[]): Promise<ImportOutcome[]> {
  const result = await harness.handlers['import:run']({ sources });
  if (!result.ok) throw new Error(`取り込めるはず：${result.error.code}`);
  return result.value;
}

/** 元のファイルを、`picked/` の下に作って、パスを返す。 */
function writeSource(relativePath: string, bytes: Uint8Array): string {
  const path = join(fixture.base, 'picked', relativePath);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
  return path;
}

const workFiles = (): string[] =>
  existsSync(fixture.workDir) ? readdirSync(fixture.workDir).sort() : [];

const libraryIds = async (): Promise<string[]> => {
  const result = await createLibraryHandlers({ session: () => ok(session) })['library:load'](
    undefined,
  );
  if (!result.ok) throw new Error('蔵書を読めるはず');
  return result.value.map((book) => book.id);
};

// ---------------------------------------------------------------------------------------------
// import:pick
// ---------------------------------------------------------------------------------------------

describe('import:pick', () => {
  it('使えないとき（データフォルダを開けていない）は、束の失敗を返し、ダイアログを開かず、token を発行しない', async () => {
    const harness = build({
      session: () => err(FAILURE),
      picked: { canceled: false, filePaths: [SOURCE_PATHS[0] ?? ''] },
    });

    expect(await harness.handlers['import:pick'](undefined)).toStrictEqual(err(FAILURE));

    expect(harness.picks.count).toBe(0);
    expect(harness.registry.recordCount()).toBe(0);
  });

  it('取り消されたときは、CANCELLED の失敗にする。token を発行しない（選ばれたパスがあっても、取り消しが先）', async () => {
    const harness = build({ picked: { canceled: true, filePaths: [SOURCE_PATHS[0] ?? ''] } });

    expect(await harness.handlers['import:pick'](undefined)).toStrictEqual(
      err({ code: 'CANCELLED' }),
    );

    expect(harness.picks.count).toBe(1);
    expect(harness.registry.recordCount()).toBe(0);
  });

  it('取り消しでなくても、0 件が選ばれたときは、CANCELLED の失敗にする', async () => {
    const harness = build({ picked: { canceled: false, filePaths: [] } });

    expect(await harness.handlers['import:pick'](undefined)).toStrictEqual(
      err({ code: 'CANCELLED' }),
    );
    expect(harness.registry.recordCount()).toBe(0);
  });

  it('選ばれたファイルごとに、選んだ順に、token を発行する。返す値に、パスもファイル名も入らない', async () => {
    const harness = build({ picked: { canceled: false, filePaths: SOURCE_PATHS } });

    const result = await harness.handlers['import:pick'](undefined);

    if (!result.ok) throw new Error('成功のはず');
    expect(result.value).toHaveLength(SOURCE_PATHS.length);
    for (const source of result.value) {
      expect(source.kind).toBe('token');
      expect(source.token).toMatch(TOKEN_PATTERN);
    }
    expect(new Set(result.value.map((source) => source.token)).size).toBe(SOURCE_PATHS.length);
    const text = JSON.stringify(result);
    for (const fragment of ['宮垣', '本 1', 'book 2', '3.EPUB', '/Users']) {
      expect(text).not.toContain(fragment);
    }
    const consumed = result.value.map((source) => harness.registry.consume(source.token, 'import'));
    expect(consumed).toStrictEqual(SOURCE_PATHS.map((path) => ok(path)));
  });

  it('発行した token の用途は import だけ（restore・backup-save・markdown-save では、使えない）', async () => {
    const harness = build({ picked: { canceled: false, filePaths: [SOURCE_PATHS[0] ?? ''] } });
    const [source] = await pickSources(harness);
    if (source === undefined) throw new Error('token があるはず');

    for (const purpose of OTHER_PURPOSES) {
      const used = harness.registry.consume(source.token, purpose);
      expect(used.ok, purpose).toBe(false);
    }
    expect(harness.registry.consume(source.token, 'import')).toStrictEqual(
      ok(SOURCE_PATHS[0] ?? ''),
    );
  });
});

// ---------------------------------------------------------------------------------------------
// import:fromPaths
// ---------------------------------------------------------------------------------------------

describe('import:fromPaths', () => {
  it('使えないときは、束の失敗を返し、token を発行しない', async () => {
    const harness = build({ session: () => err(FAILURE) });

    expect(await harness.handlers['import:fromPaths']({ paths: SOURCE_PATHS })).toStrictEqual(
      err(FAILURE),
    );

    expect(harness.registry.recordCount()).toBe(0);
  });

  it('パスごとに、渡された順に、用途 import の token を発行する。ダイアログは開かない', async () => {
    const harness = build();

    const result = await harness.handlers['import:fromPaths']({ paths: SOURCE_PATHS });

    if (!result.ok) throw new Error('成功のはず');
    expect(result.value).toHaveLength(SOURCE_PATHS.length);
    for (const source of result.value) expect(source.token).toMatch(TOKEN_PATTERN);
    const consumed = result.value.map((source) => harness.registry.consume(source.token, 'import'));
    expect(consumed).toStrictEqual(SOURCE_PATHS.map((path) => ok(path)));
    expect(harness.picks.count).toBe(0);
    expect(JSON.stringify(result)).not.toContain('宮垣');
  });
});

// ---------------------------------------------------------------------------------------------
// import:run
// ---------------------------------------------------------------------------------------------

describe('import:run', () => {
  it('使えないときは、束の失敗を返し、token を消費しない（あとで使える）。importBooks は呼ばない', async () => {
    const harness = build({ session: () => err(FAILURE) });
    const source = issued(harness, '/picked/a.epub');

    expect(await harness.handlers['import:run']({ sources: [source] })).toStrictEqual(err(FAILURE));

    expect(harness.imports).toHaveLength(0);
    expect(harness.registry.consume(source.token, 'import')).toStrictEqual(ok('/picked/a.epub'));
  });

  it('token を、渡された順に消費して、パスを同じ順に importBooks へ渡す。作業領域・有効世代・索引は束のもの。結果はそのまま返す', async () => {
    const harness = build();
    const first = issued(harness, '/picked/a.epub');
    const second = issued(harness, '/picked/b.epub');
    const third = issued(harness, '/picked/c.epub');

    const result = await harness.handlers['import:run']({ sources: [third, first, second] });

    const expectedPaths = ['/picked/c.epub', '/picked/a.epub', '/picked/b.epub'];
    expect(harness.imports).toHaveLength(1);
    expect(harness.imports[0]?.paths).toStrictEqual(expectedPaths);
    expect(harness.imports[0]?.context).toStrictEqual({
      workDir: fixture.workDir,
      generationRoot: fixture.generationRoot,
      store: session.store,
    });
    expect(harness.imports[0]?.context.store).toBe(session.store);
    expect(result).toStrictEqual(ok(duplicatesOf(expectedPaths)));
  });

  it('発行の記録にない token が 1 つでもあると、VALIDATION の失敗にして、importBooks を呼ばない（前の token は消費ずみ、後ろの token は使える）', async () => {
    const harness = build();
    const before = issued(harness, '/picked/a.epub');
    const after = issued(harness, '/picked/c.epub');

    const result = await harness.handlers['import:run']({
      sources: [before, tokenSource(NEVER_ISSUED), after],
    });

    if (result.ok) throw new Error('失敗のはず');
    expect(result.error.code).toBe('VALIDATION');
    expect(harness.imports).toHaveLength(0);
    expect(harness.registry.consume(before.token, 'import').ok).toBe(false);
    expect(harness.registry.consume(after.token, 'import')).toStrictEqual(ok('/picked/c.epub'));
  });

  it('期限切れの token は、VALIDATION の失敗にして、importBooks を呼ばない', async () => {
    const harness = build();
    const source = issued(harness, '/picked/a.epub');
    harness.clock.now += TOKEN_TTL_MS + 1;

    const result = await harness.handlers['import:run']({ sources: [source] });

    if (result.ok) throw new Error('失敗のはず');
    expect(result.error.code).toBe('VALIDATION');
    expect(harness.imports).toHaveLength(0);
  });

  it('用途が違う token（restore など）は、VALIDATION の失敗にして、importBooks を呼ばない', async () => {
    const harness = build();

    for (const purpose of OTHER_PURPOSES) {
      const source = tokenSource(harness.registry.issue(purpose, '/picked/a.epub'));
      const result = await harness.handlers['import:run']({ sources: [source] });
      if (result.ok) throw new Error(`${purpose} は失敗のはず`);
      expect(result.error.code, purpose).toBe('VALIDATION');
    }

    expect(harness.imports).toHaveLength(0);
  });

  it('使用済みの token は、もう一度使えない（2 回目は VALIDATION の失敗で、importBooks は 1 回だけ）', async () => {
    const harness = build();
    const source = issued(harness, '/picked/a.epub');

    const first = await harness.handlers['import:run']({ sources: [source] });
    const second = await harness.handlers['import:run']({ sources: [source] });

    expect(first.ok).toBe(true);
    if (second.ok) throw new Error('失敗のはず');
    expect(second.error.code).toBe('VALIDATION');
    expect(harness.imports).toHaveLength(1);
  });

  it('importBooks が例外を投げたら、捕まえず、そのまま投げる（受け口が IO の失敗にする）', async () => {
    const harness = build({ importBooks: () => Promise.reject(UNEXPECTED) });
    const source = issued(harness, '/picked/a.epub');

    await expect(harness.handlers['import:run']({ sources: [source] })).rejects.toBe(UNEXPECTED);
  });
});

// ---------------------------------------------------------------------------------------------
// つないだ流れ（本物の importBooks・索引・データフォルダ）
// ---------------------------------------------------------------------------------------------

describe('つないだ流れ（選ぶ → 取り込む → 蔵書に載る）', () => {
  const F03_ID = sha256Hex(F03.epub);

  it('F-03 を選んで取り込むと、蔵書に載り、有効世代に本があり、作業領域は空になる', async () => {
    const path = writeSource('wagahai.epub', F03.epub);
    const harness = build({ importBooks: 'real', picked: { canceled: false, filePaths: [path] } });

    const outcomes = await runOutcomes(harness, await pickSources(harness));

    expect(outcomes).toHaveLength(1);
    const outcome = outcomes[0];
    if (outcome?.status !== 'imported') throw new Error('imported のはず');
    expect(outcome.book.id).toBe(F03_ID);
    expect(outcome.book.title).toBe(F03.expected.title);
    expect(outcome.fileName).toBe('wagahai.epub');
    expect(await libraryIds()).toEqual([F03_ID]);
    expect(existsSync(join(fixture.generationRoot, 'books', F03_ID, 'book.epub'))).toBe(true);
    expect(workFiles()).toEqual([]);
  });

  it('同じ本を続けて 2 回取り込むと、2 回目は duplicate で、蔵書は 1 冊のまま', async () => {
    const path = writeSource('wagahai.epub', F03.epub);
    const harness = build({ importBooks: 'real', picked: { canceled: false, filePaths: [path] } });

    const first = await runOutcomes(harness, await pickSources(harness));
    const second = await runOutcomes(harness, await pickSources(harness));

    expect(first.map((outcome) => outcome.status)).toEqual(['imported']);
    expect(second).toStrictEqual([
      { status: 'duplicate', bookId: F03_ID, fileName: 'wagahai.epub' },
    ]);
    expect(await libraryIds()).toEqual([F03_ID]);
  });

  it('同じ本を、同時に 2 つ取り込むと、imported が 1 つと duplicate が 1 つになる（索引の持ち主が 1 つで、登録が直列になる）', async () => {
    const path = writeSource('wagahai.epub', F03.epub);
    const harness = build({ importBooks: 'real', picked: { canceled: false, filePaths: [path] } });
    const firstSources = await pickSources(harness);
    const secondSources = await pickSources(harness);

    const [first, second] = await Promise.all([
      runOutcomes(harness, firstSources),
      runOutcomes(harness, secondSources),
    ]);

    expect([...first, ...second].map((outcome) => outcome.status).sort()).toEqual([
      'duplicate',
      'imported',
    ]);
    expect(await libraryIds()).toEqual([F03_ID]);
    expect(workFiles()).toEqual([]);
  });

  it('EPUB でないファイルは、その本だけが rejected（NOT_EPUB）になり、同じ呼び出しの正常な本は取り込まれる', async () => {
    const text = writeSource('memo.epub', new TextEncoder().encode('これは EPUB ではない'));
    const book = writeSource('wagahai.epub', F03.epub);
    const harness = build({
      importBooks: 'real',
      picked: { canceled: false, filePaths: [text, book] },
    });

    const outcomes = await runOutcomes(harness, await pickSources(harness));

    expect(outcomes.map((outcome) => outcome.status)).toEqual(['rejected', 'imported']);
    expect(outcomes[0]).toStrictEqual({
      status: 'rejected',
      reason: 'NOT_EPUB',
      fileName: 'memo.epub',
    });
    expect(await libraryIds()).toEqual([F03_ID]);
    expect(workFiles()).toEqual([]);
  });
});
