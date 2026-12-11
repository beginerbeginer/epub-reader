import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAppRequestHandler } from '../../src/main/protocol/handler.ts';
import { createDataFolderHolder } from '../../src/main/storage/data-folder-holder.ts';
import type { DataFolderHolder } from '../../src/main/storage/data-folder-holder.ts';
import { COVER_EXTENSIONS } from '../../src/shared/constants.ts';
import {
  SEEDED_BOOK_ID,
  SEEDED_GENERATION,
  seedBrokenDataFolder,
} from './support/data-folder-tree.ts';

// 有効世代のレイアウトでの `book`・`cover`（詳細設計§7.1「データフォルダを開く」、§7.3。M2-04 の完了条件）。
// 部品（`createDataFolderHolder`）が、本物の `openDataFolder` で作った世代に、本と表紙を置き、プロトコルの処理に、
// `dataRoot: holder.generationRoot` を渡して、要求する。パスの判定・リンクの解決・ヘッダの細部は、
// tests/main/app-protocol.test.ts が、任意のフォルダで確かめている。ここでは、それらが、起動で開いた世代に、つながっていることを見る。
//
// あえてやらなかったこと：本物の Electron で、`protocol.handle` に渡して動かすこと。つながり（起動の順序、画面からの要求）は、
// tests/e2e/data-folder-startup.spec.ts が確かめる。

const BOOK_ID = 'a'.repeat(64);
const APP_VERSION = '0.1.0';
/** 0x00〜0xff を、すべて含むバイト列。文字として読み直すか、書き直すと、変わってしまう（EPUB は、ZIP のバイト列）。 */
const BOOK_BYTES = Buffer.from(Array.from({ length: 1024 }, (_, index) => index % 256));

/** 表紙の拡張子と、`Content-Type`（詳細設計§7.3 の表）。 */
const COVER_TYPES = [
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['png', 'image/png'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
] as const;

let base: string;
let root: string;
let appRoot: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'data-folder-protocol-'));
  root = join(base, 'ReaderData');
  appRoot = join(base, 'app');
  mkdirSync(appRoot);
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const newHolder = (): DataFolderHolder => createDataFolderHolder({ root, appVersion: APP_VERSION });

/** 開いた（有効世代がある）部品と、その世代のフォルダ。 */
async function openedHolder(): Promise<{ holder: DataFolderHolder; generationRoot: string }> {
  const holder = newHolder();
  const state = await holder.open();
  if (state.kind !== 'open') throw new Error(`開けなかった：${JSON.stringify(state)}`);
  return { holder, generationRoot: state.opened.generationRoot };
}

const request = (holder: DataFolderHolder, url: string): Promise<Response> =>
  createAppRequestHandler({ dataRoot: holder.generationRoot, appRoot })({ url, method: 'GET' });

/** `directory`（`books/<bookId>` に当たる）に、本のファイルと、表紙のファイルを置く。 */
function placeFiles(directory: string, files: Readonly<Record<string, Uint8Array | string>>): void {
  mkdirSync(directory, { recursive: true });
  for (const [name, content] of Object.entries(files))
    writeFileSync(join(directory, name), content);
}

describe('有効世代のレイアウトでの book', () => {
  it('app://book/<bookId> は、有効世代の books/<bookId>/book.epub を、バイト列のまま返す', async () => {
    const { holder, generationRoot } = await openedHolder();
    placeFiles(join(generationRoot, 'books', BOOK_ID), { 'book.epub': BOOK_BYTES });

    const response = await request(holder, `app://book/${BOOK_ID}`);

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/epub+zip');
    expect(response.headers.get('Content-Length')).toBe(String(BOOK_BYTES.byteLength));
    expect(Buffer.from(await response.arrayBuffer()).equals(BOOK_BYTES)).toBe(true);
  });

  it('有効世代にない本は、404', async () => {
    const { holder } = await openedHolder();

    const response = await request(holder, `app://book/${BOOK_ID}`);

    expect(response.status).toBe(404);
  });
});

describe('有効世代のレイアウトでの cover', () => {
  it('表紙の拡張子の一覧が、この試験の表と同じ（増えたら、ここで気づく）', () => {
    expect(COVER_TYPES.map(([extension]) => extension)).toEqual([...COVER_EXTENSIONS]);
  });

  it.each(COVER_TYPES)(
    'app://cover/<bookId> は、有効世代の books/<bookId>/cover.%s を返す（Content-Type は %s）',
    async (extension, contentType) => {
      const { holder, generationRoot } = await openedHolder();
      placeFiles(join(generationRoot, 'books', BOOK_ID), { [`cover.${extension}`]: BOOK_BYTES });

      const response = await request(holder, `app://cover/${BOOK_ID}`);

      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Type')).toBe(contentType);
      expect(Buffer.from(await response.arrayBuffer()).equals(BOOK_BYTES)).toBe(true);
    },
  );

  it('有効世代にない表紙は、404', async () => {
    const { holder } = await openedHolder();

    const response = await request(holder, `app://cover/${BOOK_ID}`);

    expect(response.status).toBe(404);
  });
});

describe('有効世代の外に置いたものは、返さない', () => {
  const OUTSIDE: readonly (readonly [string, (dataRoot: string) => string])[] = [
    ['世代を挟まない（ReaderData/books/…）', (dataRoot) => join(dataRoot, 'books', BOOK_ID)],
    [
      '世代の名前でない（sets/e2e/books/…。M2-04 までの試験用ビルドの仮の置き場）',
      (dataRoot) => join(dataRoot, 'sets', 'e2e', 'books', BOOK_ID),
    ],
    [
      '別の世代（sets/<有効でない世代>/books/…）',
      (dataRoot) => join(dataRoot, 'sets', SEEDED_GENERATION, 'books', BOOK_ID),
    ],
  ];

  it.each(OUTSIDE)('%s：book も cover も 404', async (_name, directoryOf) => {
    const { holder } = await openedHolder();
    placeFiles(directoryOf(root), { 'book.epub': BOOK_BYTES, 'cover.png': BOOK_BYTES });

    expect((await request(holder, `app://book/${BOOK_ID}`)).status).toBe(404);
    expect((await request(holder, `app://cover/${BOOK_ID}`)).status).toBe(404);
  });
});

describe('データフォルダが使えないとき', () => {
  it('開く前（pending）：book も cover も 503。本文に、パスも内部の名前も入らない', async () => {
    const holder = newHolder();

    for (const url of [`app://book/${BOOK_ID}`, `app://cover/${BOOK_ID}`]) {
      const response = await request(holder, url);

      expect(response.status, url).toBe(503);
      expect(response.headers.get('Content-Type'), url).toBe('text/plain; charset=utf-8');
      expect(await response.text(), url).toBe('Service Unavailable');
    }
  });

  it('開けなかったとき（壊れた active.json）：book も cover も 503。横に本のファイルがあっても、返さない', async () => {
    seedBrokenDataFolder(root);
    const holder = newHolder();
    const state = await holder.open();
    expect(state.kind).toBe('unavailable');

    for (const url of [`app://book/${SEEDED_BOOK_ID}`, `app://cover/${SEEDED_BOOK_ID}`]) {
      const response = await request(holder, url);

      expect(response.status, url).toBe(503);
      expect(response.headers.get('Content-Type'), url).toBe('text/plain; charset=utf-8');
      expect(await response.text(), url).toBe('Service Unavailable');
    }
  });

  it('画面のファイル（ui）は、データフォルダが使えなくても返す（案内の画面を出すため）', async () => {
    writeFileSync(join(appRoot, 'index.html'), '<!doctype html><title>reader</title>');
    const holder = newHolder();

    const response = await request(holder, 'app://ui/index.html');

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('<!doctype html><title>reader</title>');
  });
});
