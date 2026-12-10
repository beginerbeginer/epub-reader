import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { testDataRoot } from '../../../src/main/test-hooks/data-root.ts';

// 実Electronの試験が、本をデータフォルダに置く補助（詳細設計§7.1「本の置き場（仮）」、テスト計画書§2.1）。
// 置き場は、試験用ビルドの `dataRoot`（src/main/test-hooks/data-root.ts）と同じ関数で決める。本のファイル名は
// `books/<bookId>/book.epub`（詳細設計§7.3）。bookId は、本のバイト列の SHA-256（小文字の16進。基本設計§7.1）。
//
// あえてやらなかったこと：
// - 取り込み（M2-08）を通して置くこと。取り込みは、まだ無い。M2-03・M2-04 が有効世代を作ったら、この補助が、
//   有効世代のレイアウト（active.json が指す世代）に置くように直す。
// - 置いた本の索引（library.json）を書くこと。いまの用途（本の中身を、app://book で取る）に要らない。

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
 * EPUBのバイト列を、試験用ビルドの本の置き場（`userDataDir` の下）に置く。同じ本を2回置いても、同じ場所を同じ内容で
 * 書き直すだけで、失敗しない。試験が、その場で作った本（宛先を差し替えた F-10 など）に使う。
 */
export async function placeBookBytes(userDataDir: string, bytes: Uint8Array): Promise<PlacedBook> {
  const bookId = createHash('sha256').update(bytes).digest('hex');
  const directory = join(testDataRoot(userDataDir), 'books', bookId);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'book.epub'), bytes);
  return { bookId, size: bytes.byteLength };
}

/** EPUBのファイルを、試験用ビルドの本の置き場に置く（`placeBookBytes` と同じ）。 */
export async function placeBook(userDataDir: string, epubPath: string): Promise<PlacedBook> {
  return placeBookBytes(userDataDir, await readFile(epubPath));
}
