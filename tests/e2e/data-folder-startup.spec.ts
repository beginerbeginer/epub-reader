import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dataRootPath } from '../../src/main/storage/data-layout.ts';
import { GENERATION_ID_PATTERN } from '../../src/shared/constants.ts';
import {
  SEEDED_BOOK_ID,
  seedBrokenDataFolder,
  snapshotTree,
} from '../main/support/data-folder-tree.ts';
import { activeGenerationRoot, generatedBook, placeBook } from './support/book-store.ts';
import { expect, test, type ReaderApp } from './support/reader-app.ts';

// 起動の順序（詳細設計§7.1 の 4）で、データフォルダを開くこと（M2-04）を、実Electronで確かめる。
// 本物のウインドウが出たあとの、データフォルダの中身と、`app://book`・`app://cover` の応答を見る。
// 開く部品（`createDataFolderHolder`）と、有効世代のレイアウトでの `book`・`cover` は、コンポーネントテスト
// （tests/main/data-folder-holder.test.ts、tests/main/data-folder-protocol.test.ts）が、Electron なしで確かめている。
// ここでは、それらが、本物の起動に、つながっていることを見る。
//
// 試験の名前の `@env` は、特定の AC でなく、起動の配線そのものを確かめる、足場の試験（docs/05 §5.29）。
//
// あえてやらなかったこと：
// - 開けなかったときに、標準エラーへ書かれる 1 行を拾うこと。起動の直後の出力は、補助が受け取る前に出るので、取りこぼす。
//   1 行の中身は、`describeUnavailable` のコンポーネントテストが確かめる。
// - 「開く処理は、ウインドウを作る前」という順序だけを取り出した確認。順序を入れ替えても、画面が出たあとの確認は通る
//   （開く処理は、すぐに終わる）ので、実Electronの試験では、見分けられない。起動の順序は、`main/index.ts` の並びと、
//   設計書§7.1 で守る。
// - 二重起動のときの動き。同じデータフォルダを、2 つのプロセスが開かないようにする仕事は、単一インスタンス（M2-06）。

/** 画面の世界の `fetch` と `crypto`。このフォルダの型検査は DOM を持たない。 */
interface PageGlobals {
  fetch(url: string): Promise<{
    readonly status: number;
    readonly headers: { get(name: string): string | null };
    arrayBuffer(): Promise<ArrayBuffer>;
  }>;
  readonly crypto: {
    readonly subtle: { digest(algorithm: string, data: ArrayBuffer): Promise<ArrayBuffer> };
  };
}

interface Fetched {
  readonly status: number;
  readonly contentType: string | null;
  readonly length: number;
  readonly sha256: string;
}

/** 画面から `url` を fetch して、応答の状態・種類・大きさと、本文の SHA-256 を返す。 */
function fetchFromPage(reader: ReaderApp, url: string): Promise<Fetched> {
  return reader.window.evaluate(async (target) => {
    const page = globalThis as unknown as PageGlobals;
    const response = await page.fetch(target);
    const bytes = await response.arrayBuffer();
    const digest = new Uint8Array(await page.crypto.subtle.digest('SHA-256', bytes));
    return {
      status: response.status,
      contentType: response.headers.get('content-type'),
      length: bytes.byteLength,
      sha256: Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join(''),
    };
  }, url);
}

const sha256Of = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** 表紙に見立てた、小さなバイト列（PNG の署名と、0x00・0xff を含む）。中身は読まれない（拡張子で種類が決まる）。 */
const COVER_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);

/** 一時フォルダを消すときの設定（reader-app.ts の REMOVE_OPTIONS と同じ）。 */
const REMOVE_OPTIONS = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 } as const;

const readJson = async (path: string): Promise<unknown> =>
  JSON.parse(await readFile(path, 'utf8')) as unknown;

test.describe('起動時のデータフォルダ（実Electron） @env', () => {
  test('データフォルダのないところで起動すると、有効世代ができる（active.json、meta.json、library.json、settings.json）', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    const root = dataRootPath(reader.userDataDir);

    const active = (await readJson(join(root, 'active.json'))) as { generationId: string };
    expect(active.generationId).toMatch(GENERATION_ID_PATTERN);
    expect(await readdir(join(root, 'sets'))).toEqual([active.generationId]);
    const generation = join(root, 'sets', active.generationId);
    expect(await readdir(generation)).toEqual(
      expect.arrayContaining(['meta.json', 'library.json', 'settings.json', 'books', 'userdata']),
    );
    expect(await readJson(join(generation, 'library.json'))).toMatchObject({ books: [] });
    const appVersion = await reader.app.evaluate(({ app }) => app.getVersion());
    expect(await readJson(join(generation, 'meta.json'))).toMatchObject({ appVersion });
    expect(await activeGenerationRoot(reader.userDataDir)).toBe(generation);
  });

  test('閉じて、同じフォルダで起動し直すと、同じ世代を開く（active.json は変わらず、世代は増えない）', async ({
    launchReaderApp,
  }) => {
    const first = await launchReaderApp();
    const root = dataRootPath(first.userDataDir);
    const activeBefore = await readFile(join(root, 'active.json'), 'utf8');
    const setsBefore = await readdir(join(root, 'sets'));
    await first.close();

    const second = await launchReaderApp({ userDataDir: first.userDataDir });

    await expect(second.window.getByTestId('library-screen')).toBeVisible();
    expect(await readFile(join(root, 'active.json'), 'utf8')).toBe(activeBefore);
    expect(await readdir(join(root, 'sets'))).toEqual(setsBefore);
    expect(setsBefore).toHaveLength(1);
  });

  test('active.json が壊れていても、起動する。何も書かず、何も消さず、book・cover は 503 で断る', async ({
    launchReaderApp,
  }) => {
    const userDataDir = await mkdtemp(join(tmpdir(), 'reader-e2e-broken-'));
    try {
      const root = dataRootPath(userDataDir);
      seedBrokenDataFolder(root);
      const before = snapshotTree(root);

      const reader = await launchReaderApp({ userDataDir });
      await expect(reader.window.getByTestId('library-screen')).toBeVisible();

      for (const url of [`app://book/${SEEDED_BOOK_ID}`, `app://cover/${SEEDED_BOOK_ID}`]) {
        const response = await fetchFromPage(reader, url);
        expect(response.status, url).toBe(503);
        expect(response.contentType, url).toBe('text/plain; charset=utf-8');
      }

      // 書き込みの途中で比べない：アプリを閉じてから、ReaderData の全体（バイト列まで）が、起動の前と同じことを見る
      await reader.close();
      expect(snapshotTree(root)).toEqual(before);
    } finally {
      await rm(userDataDir, REMOVE_OPTIONS);
    }
  });

  test('開けているとき、app://book と app://cover は、有効世代に置いたものを、バイト列のまま返す', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    const placed = await placeBook(reader.userDataDir, generatedBook('F-03'));
    const bookDirectory = join(
      await activeGenerationRoot(reader.userDataDir),
      'books',
      placed.bookId,
    );
    await writeFile(join(bookDirectory, 'cover.png'), COVER_BYTES);

    expect(await fetchFromPage(reader, `app://book/${placed.bookId}`)).toEqual({
      status: 200,
      contentType: 'application/epub+zip',
      length: placed.size,
      sha256: placed.bookId,
    });
    expect(await fetchFromPage(reader, `app://cover/${placed.bookId}`)).toEqual({
      status: 200,
      contentType: 'image/png',
      length: COVER_BYTES.byteLength,
      sha256: sha256Of(COVER_BYTES),
    });
  });
});
