import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseActiveFile } from '../../../src/main/storage/data-files.ts';
import {
  activeFilePath,
  BOOKS_DIR_NAME,
  dataRootPath,
  generationPath,
} from '../../../src/main/storage/data-layout.ts';

// 実Electronの試験が、本をデータフォルダに置く補助（詳細設計§7.1「本の置き場」、テスト計画書§2.1）。
// 置き場は、本番と同じ、有効世代（`ReaderData/active.json` が指す世代）のフォルダ。本のファイル名は
// `books/<bookId>/book.epub`（詳細設計§7.3）。bookId は、本のバイト列の SHA-256（小文字の16進。基本設計§7.1）。
// 世代は、アプリが、起動のとき、ウインドウを作る前に作る（M2-04）。だから、置けるのは、起動のあと。
//
// あえてやらなかったこと：
// - 取り込み（M2-08）を通して置くこと。取り込みを画面から呼ぶ IPC（M2-08e）が、まだ無い。できたら、本を表示する試験は、
//   取り込みで置く。
// - 置いた本の索引（library.json）を書くこと。いまの用途（本の中身を、app://book で取る）に要らない。索引の書き手は、
//   動いているアプリだけで、試験が横から書くと、アプリが持つ索引と食い違う。索引にない本は、次の起動の回収（詳細設計§8.5）が
//   消すので、再起動をまたぐ試験は、この補助で置かない。
// - 起動の前に置くこと。世代がないので、置き場が決まらない（`activeGenerationRoot` が、理由つきで、例外にする）。

/** 試験データの本（`pnpm fixtures` か Playwright の globalSetup が生成する）の置き場。リポジトリの根から相対で解く。 */
const GENERATED_FIXTURES = resolve('tests/fixtures/generated');

/** 生成した試験データの本（`F-03` など）の、EPUBのパス。 */
export function generatedBook(id: string): string {
  return join(GENERATED_FIXTURES, `${id}.epub`);
}

/** 生成した試験データの、期待値のJSON（`F-03.expected.json` など）を読む。 */
export async function readExpected<T>(id: string): Promise<T> {
  return JSON.parse(await readFile(join(GENERATED_FIXTURES, `${id}.expected.json`), 'utf8')) as T;
}

export interface PlacedBook {
  /** 置いた本の ID（本のバイト列の SHA-256）。`app://book/<bookId>` で取れる。 */
  readonly bookId: string;
  /** 本のバイト数。 */
  readonly size: number;
}

/**
 * 有効世代のフォルダ（`ReaderData/active.json` の `generationId` が指す世代）。
 * アプリが、世代を作る前（起動の前）に呼ぶと、理由つきで、例外にする。
 */
export async function activeGenerationRoot(userDataDir: string): Promise<string> {
  const root = dataRootPath(userDataDir);
  let text: string;
  try {
    text = await readFile(activeFilePath(root), 'utf8');
  } catch (error) {
    throw new Error(
      '有効世代がありません（ReaderData/active.json が読めません）。アプリを起動してから置いてください。起動が、ウインドウを作る前に、世代を作ります',
      { cause: error },
    );
  }
  const active = parseActiveFile(JSON.parse(text) as unknown);
  if (!active.ok) {
    throw new Error(`ReaderData/active.json が読めません：${JSON.stringify(active.error)}`);
  }
  return generationPath(root, active.value.generationId);
}

/**
 * EPUBのバイト列を、有効世代の本の置き場（`userDataDir` の下）に置く。同じ本を2回置いても、同じ場所を同じ内容で
 * 書き直すだけで、失敗しない。試験が、その場で作った本（宛先を差し替えた F-10 など）に使う。
 */
export async function placeBookBytes(userDataDir: string, bytes: Uint8Array): Promise<PlacedBook> {
  const bookId = createHash('sha256').update(bytes).digest('hex');
  const directory = join(await activeGenerationRoot(userDataDir), BOOKS_DIR_NAME, bookId);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'book.epub'), bytes);
  return { bookId, size: bytes.byteLength };
}

/** EPUBのファイルを、有効世代の本の置き場に置く（`placeBookBytes` と同じ）。 */
export async function placeBook(userDataDir: string, epubPath: string): Promise<PlacedBook> {
  return placeBookBytes(userDataDir, await readFile(epubPath));
}
