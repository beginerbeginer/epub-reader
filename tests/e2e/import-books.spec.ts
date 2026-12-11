import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dataRootPath, workPath } from '../../src/main/storage/data-layout.ts';
import { TOKEN_PATTERN } from '../../src/shared/constants.ts';
import type { Book } from '../../src/shared/types/book.ts';
import type { ImportOutcome, ImportSource } from '../../src/shared/types/import.ts';
import { seedBrokenDataFolder, snapshotTree } from '../main/support/data-folder-tree.ts';
import { activeGenerationRoot, generatedBook, readExpected } from './support/book-store.ts';
import { fetchFromPage } from './support/page-fetch.ts';
import { expect, test, type ReaderApp } from './support/reader-app.ts';

// 取り込みと蔵書の経路（`import:pick`・`import:fromPaths`・`import:run`・`library:load`。詳細設計§6.5「取り込みと蔵書の経路の処理」。
// M2-08e1）を、実Electronで確かめる。本物のウインドウの、本物の `window.readerApi` から呼び、ダイアログで選ぶ（結果は、
// 起動の補助が置き換える）→ token を受け取る → 取り込む → 蔵書に載る → `app://book` が返す、までが、つながって動くことを見る。
// 経路ごとの規則（token の用途・期限、束、取り込みの結果）は、コンポーネントテスト（tests/main/ipc-import-handlers.test.ts ほか）が、
// Electron なしで確かめている。ここでは、偽物では確かめられない、次を見る：①本物のダイアログの呼び出し（親ウインドウ・選べる条件）、
// ②画面に届く値にパスが入らないこと、③`app://book` が、取り込んだ本を返すこと、④再起動しても、蔵書に残ること、
// ⑤データフォルダを開けなかったときに、何も書かず、ダイアログも開かないこと。
//
// 試験の名前の `@env` は、特定の AC でなく、取り込みの経路の配線そのものを確かめる、足場の試験（docs/05 §5.30）。
// AC-01（書誌が並ぶ）・AC-22（再起動しても本が開き、本文の目印が表示される）の全体は、蔵書・取り込みの画面と、本の表示ができる
// M3 の試験が確かめる。
//
// あえてやらなかったこと：
// - 取り込み中に強制終了して、再起動すること。強制終了の地点の配線は、M2-08e2。
// - 本物の OS のファイル選択ダイアログ、本物のドラッグ操作。前者は、実Electronの試験が置き換える（詳細設計§15）。後者は、
//   `<input type="file">` に選ばせた `File` で代える（M2-05c1 の試験と同じ。`File` が指すのは、ディスク上のファイルで、
//   `webUtils.getPathForFile` が、ドロップされた `File` と同じく、パスを返す）。
// - 巨大な本、多数の本、拒否される本の種類。取り込みの流れの試験（tests/main/import-books.test.ts）が確かめる。

/** 画面の世界の、`window.readerApi` のうち、この試験が呼ぶ部分と、`<input>` を作る `document`。このフォルダの型検査は DOM を持たない。 */
interface PageReaderApi {
  readonly library: { readonly load: () => Promise<unknown> };
  readonly import: {
    readonly pick: () => Promise<unknown>;
    readonly run: (sources: unknown) => Promise<unknown>;
    readonly fromDroppedFiles: (files: unknown[]) => Promise<unknown>;
  };
}

interface PageGlobals {
  readonly readerApi: PageReaderApi;
  readonly document: {
    createElement(tag: string): { type: string; multiple: boolean; id: string };
    readonly body: { append(node: unknown): void };
    querySelector(selector: string): { readonly files: ArrayLike<unknown> } | null;
  };
}

/** F-03 の期待値のうち、この試験が使う部分（テスト計画書§3.3）。 */
interface F03Expected {
  readonly title: string;
  readonly language: string;
  readonly creators: readonly string[];
}

const NEVER_ISSUED = 'f'.repeat(32);
const SOURCE_NAME = '吾輩は猫である.epub';
const DROPPED_NAME = 'dropped-book.epub';

/** 一時フォルダを消すときの設定（reader-app.ts の REMOVE_OPTIONS と同じ）。 */
const REMOVE_OPTIONS = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 } as const;

const sha256Of = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

const loadLibrary = (reader: ReaderApp): Promise<unknown> =>
  reader.window.evaluate(() => (globalThis as unknown as PageGlobals).readerApi.library.load());

const pick = (reader: ReaderApp): Promise<unknown> =>
  reader.window.evaluate(() => (globalThis as unknown as PageGlobals).readerApi.import.pick());

const run = (reader: ReaderApp, sources: unknown): Promise<unknown> =>
  reader.window.evaluate(
    (value) => (globalThis as unknown as PageGlobals).readerApi.import.run(value),
    sources,
  );

/** 成功（`{ ok: true, value }`）の値を取り出す。失敗なら、試験の失敗にする。値の形は、呼ぶ側の `as` が宣言する（あとの `expect` が見る）。 */
function successValue(result: unknown): unknown {
  const found = result as { ok?: boolean; value?: unknown };
  if (found.ok !== true || found.value === undefined) {
    throw new Error(`成功のはず：${JSON.stringify(result)}`);
  }
  return found.value;
}

const sourcesOf = (result: unknown): ImportSource[] => successValue(result) as ImportSource[];
const outcomesOf = (result: unknown): ImportOutcome[] => successValue(result) as ImportOutcome[];
const booksOf = (result: unknown): Book[] => successValue(result) as Book[];

/** フォルダの中の名前。フォルダがなければ、空。 */
async function namesIn(directory: string): Promise<string[]> {
  try {
    return (await readdir(directory)).sort();
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return [];
    throw error;
  }
}

interface Source {
  /** 元のファイルを置いた一時フォルダ。 */
  readonly directory: string;
  /** 元のファイルのパス。 */
  readonly path: string;
  readonly bytes: Buffer;
  /** 本の ID（本のバイト列の SHA-256）。 */
  readonly bookId: string;
}

/** F-03 を、一時フォルダに、元のファイルとして置く（取り込んだあとで、消せるように）。 */
async function placeSource(): Promise<Source> {
  const directory = await mkdtemp(join(tmpdir(), 'reader-e2e-source-'));
  const bytes = await readFile(generatedBook('F-03'));
  const path = join(directory, SOURCE_NAME);
  await writeFile(path, bytes);
  return { directory, path, bytes, bookId: sha256Of(bytes) };
}

/** 一時フォルダを使う試験の、後始末つきの実行。 */
async function withSource<T>(body: (source: Source) => Promise<T>): Promise<T> {
  const source = await placeSource();
  try {
    return await body(source);
  } finally {
    await rm(source.directory, REMOVE_OPTIONS);
  }
}

/** ダイアログで、`path` を選んで、取り込みまで進める。取り込みの結果を返す。 */
async function importByDialog(reader: ReaderApp, path: string): Promise<ImportOutcome[]> {
  await reader.dialogs.queueOpen({ selected: [path] });
  return outcomesOf(await run(reader, sourcesOf(await pick(reader))));
}

test.describe('取り込みと蔵書の経路（実Electron） @env', () => {
  test('ダイアログで選んだ EPUB を取り込むと、蔵書に載り、app://book が元と同じバイト列を返す。画面に届く値に、パスは入らない', async ({
    launchReaderApp,
  }) => {
    await withSource(async (source) => {
      const expected = await readExpected<F03Expected>('F-03');
      const reader = await launchReaderApp();
      await reader.dialogs.queueOpen({ selected: [source.path] });

      const picked = await pick(reader);

      const sources = sourcesOf(picked);
      expect(sources).toHaveLength(1);
      expect(sources[0]?.kind).toBe('token');
      expect(sources[0]?.token).toMatch(TOKEN_PATTERN);
      expect(JSON.stringify(picked)).not.toContain(source.directory);
      expect(JSON.stringify(picked)).not.toContain('吾輩');
      const calls = await reader.dialogs.openCalls();
      expect(calls).toHaveLength(1);
      expect(calls[0]?.withWindow).toBe(true);
      expect(calls[0]?.options).toEqual({
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'EPUB', extensions: ['epub'] }],
      });

      const outcomes = outcomesOf(await run(reader, sources));

      expect(outcomes).toHaveLength(1);
      expect(outcomes[0]).toMatchObject({
        status: 'imported',
        fileName: SOURCE_NAME,
        book: {
          id: source.bookId,
          title: expected.title,
          language: expected.language,
          authors: [...expected.creators],
          originalFileName: SOURCE_NAME,
          fileSize: source.bytes.byteLength,
          lastOpenedAt: null,
        },
      });
      const library = booksOf(await loadLibrary(reader));
      expect(library.map((book) => book.id)).toEqual([source.bookId]);
      expect(await fetchFromPage(reader, `app://book/${source.bookId}`)).toMatchObject({
        status: 200,
        contentType: 'application/epub+zip',
        length: source.bytes.byteLength,
        sha256: source.bookId,
      });
      const generation = await activeGenerationRoot(reader.userDataDir);
      expect(await readFile(join(generation, 'books', source.bookId, 'book.epub'))).toEqual(
        source.bytes,
      );
      const written = JSON.parse(await readFile(join(generation, 'library.json'), 'utf8')) as {
        books: { id: string }[];
      };
      expect(written.books.map((book) => book.id)).toEqual([source.bookId]);
      expect(await namesIn(workPath(dataRootPath(reader.userDataDir)))).toEqual([]);
    });
  });

  test('ドロップされたファイル（import.fromDroppedFiles）も、同じ取り込みになる。ダイアログは開かない', async ({
    launchReaderApp,
  }) => {
    await withSource(async (source) => {
      // ドロップする `File` の名前は、ASCII にする。LANG のない Linux（この試験を手元で動かす環境）の Chromium は、日本語の名前の
      // ファイルを、`setInputFiles` で `File` にできない（0 件になる）。macOS は通る。日本語の名前は、ダイアログの試験（main の
      // Node.js が読む）と、コンポーネントテスト（tests/main/ipc-import-handlers.test.ts）が確かめる。
      const droppedPath = join(source.directory, DROPPED_NAME);
      await writeFile(droppedPath, source.bytes);
      const reader = await launchReaderApp();
      // 画面の読み込みが終わってから、入力欄を足す（読み込みの途中だと、文書が替わって、足した入力欄が消える）
      await expect(reader.window.getByTestId('library-screen')).toBeVisible();
      await reader.window.evaluate(() => {
        const page = globalThis as unknown as PageGlobals;
        const input = page.document.createElement('input');
        input.type = 'file';
        input.multiple = true;
        input.id = 'drop-probe';
        page.document.body.append(input);
      });
      await reader.window.locator('#drop-probe').setInputFiles([droppedPath]);

      const dropped = await reader.window.evaluate(async () => {
        const page = globalThis as unknown as PageGlobals;
        const input = page.document.querySelector('#drop-probe');
        if (input === null) throw new Error('入力欄が、ない');
        return await page.readerApi.import.fromDroppedFiles(Array.from(input.files));
      });

      const sources = sourcesOf(dropped);
      expect(sources).toHaveLength(1);
      expect(sources[0]?.token).toMatch(TOKEN_PATTERN);
      expect(JSON.stringify(dropped)).not.toContain(source.directory);
      const outcomes = outcomesOf(await run(reader, sources));
      expect(outcomes).toMatchObject([
        { status: 'imported', fileName: DROPPED_NAME, book: { id: source.bookId } },
      ]);
      const library = booksOf(await loadLibrary(reader));
      expect(library.map((book) => book.id)).toEqual([source.bookId]);
      expect(await reader.dialogs.openCalls()).toHaveLength(0);
    });
  });

  test('取り込んだあとで、元のファイルを消し、同じデータフォルダで起動し直しても、蔵書に残り、app://book が同じバイト列を返す', async ({
    launchReaderApp,
  }) => {
    await withSource(async (source) => {
      const expected = await readExpected<F03Expected>('F-03');
      const first = await launchReaderApp();
      expect(await importByDialog(first, source.path)).toMatchObject([{ status: 'imported' }]);
      await rm(source.path);
      await first.close();

      const second = await launchReaderApp({ userDataDir: first.userDataDir });

      const library = booksOf(await loadLibrary(second));
      expect(library).toMatchObject([{ id: source.bookId, title: expected.title }]);
      expect(await fetchFromPage(second, `app://book/${source.bookId}`)).toMatchObject({
        status: 200,
        length: source.bytes.byteLength,
        sha256: source.bookId,
      });
    });
  });

  test('ダイアログを取り消すと、CANCELLED の失敗になり、蔵書は変わらない', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    await reader.dialogs.queueOpen('cancel');

    const result = await pick(reader);

    expect(result).toStrictEqual({ ok: false, error: { code: 'CANCELLED' } });
    expect(await reader.dialogs.openCalls()).toHaveLength(1);
    expect(booksOf(await loadLibrary(reader))).toEqual([]);
  });

  test('一度使った token と、発行していない token は、取り込めない（VALIDATION の失敗）。蔵書は、最初の 1 冊のまま', async ({
    launchReaderApp,
  }) => {
    await withSource(async (source) => {
      const reader = await launchReaderApp();
      await reader.dialogs.queueOpen({ selected: [source.path] });
      const sources = sourcesOf(await pick(reader));
      expect(await run(reader, sources)).toMatchObject({
        ok: true,
        value: [{ status: 'imported' }],
      });

      const replayed = await run(reader, sources);
      const forged = await run(reader, [{ kind: 'token', token: NEVER_ISSUED }]);

      expect(replayed).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
      expect(forged).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
      const library = booksOf(await loadLibrary(reader));
      expect(library.map((book) => book.id)).toEqual([source.bookId]);
    });
  });

  test('データフォルダを開けなかったとき（壊れた active.json）、蔵書と取り込みの経路は、開けなかった失敗（IO）を返す。ダイアログは開かず、何も書かない', async ({
    launchReaderApp,
  }) => {
    await withSource(async (source) => {
      const userDataDir = await mkdtemp(join(tmpdir(), 'reader-e2e-broken-'));
      try {
        const root = dataRootPath(userDataDir);
        seedBrokenDataFolder(root);
        const before = snapshotTree(root);
        const reader = await launchReaderApp({ userDataDir });
        await expect(reader.window.getByTestId('library-screen')).toBeVisible();
        await reader.dialogs.queueOpen({ selected: [source.path] });

        const loaded = await loadLibrary(reader);
        const picked = await pick(reader);
        const ran = await run(reader, [{ kind: 'token', token: NEVER_ISSUED }]);

        // 開けなかった失敗のまま届く（`detail` は、壊れた active.json の理由。処理が登録されていない経路の失敗とは、別）
        for (const result of [loaded, picked, ran]) {
          expect(result).toStrictEqual({
            ok: false,
            error: { code: 'IO', detail: 'ACTIVE_INVALID' },
          });
        }
        expect(await reader.dialogs.openCalls()).toHaveLength(0);
        // 書き込みの途中で比べない：アプリを閉じてから、ReaderData の全体（バイト列まで）が、起動の前と同じことを見る
        await reader.close();
        expect(snapshotTree(root)).toEqual(before);
      } finally {
        await rm(userDataDir, REMOVE_OPTIONS);
      }
    });
  });
});
