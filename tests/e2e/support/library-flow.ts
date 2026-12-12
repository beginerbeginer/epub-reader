import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generatedBook } from './book-store.ts';
import { expect, type ReaderApp } from './reader-app.ts';

// 蔵書の画面を、実Electronで動かす補助（M3-04c・M3-12b）。生成した本を、取り込み元のファイルとして一時フォルダに置き、
// ［取り込む］を押して、ダイアログで選び、取り込みの結果（D-01）を閉じるところまでを、1 つずつの関数にする。
//
// あえてやらなかったこと：
// - `launchReaderApp`（reader-app.ts）の中へ入れること。取り込み元の置き場（一時フォルダ）を、いつ消すかは、試験によって違う
//   （取り込んだあとで消す試験もある）。置き場の持ち方は、試験が決める。
// - 画面の部品（カード・結果）の操作を、クラス（Page Object）にまとめること。操作は、この 3 つの関数で足り、試験の本文が、
//   人の操作の順のまま読めるほうが、壊れたときに、どこが壊れたかが分かる。
// - 取り込みの後始末（結果を閉じること）を、`importByDialog` の中でやること。結果の中身（行・理由）を確かめる試験が、
//   閉じる前に、行を見られなくなる。

/** 一時フォルダを消すときの設定（reader-app.ts の REMOVE_OPTIONS と同じ）。 */
export const REMOVE_OPTIONS = {
  recursive: true,
  force: true,
  maxRetries: 5,
  retryDelay: 200,
} as const;

/** 取り込み元として置く本：生成した本の ID（`F-03` など）と、置くときのファイル名。 */
export interface SourceBook {
  readonly fixtureId: string;
  readonly fileName: string;
}

export interface Source {
  /** 元のファイルを置いた一時フォルダ。 */
  readonly directory: string;
  /** 元のファイル（1 冊ずつ）のパス。`books` と同じ順。 */
  readonly paths: readonly string[];
}

/** 生成した本（`F-03` など）を、1 つの一時フォルダに、元のファイルとして置く（取り込んだあとで、消せるように）。 */
export async function placeSources(books: readonly SourceBook[]): Promise<Source> {
  const directory = await mkdtemp(join(tmpdir(), 'reader-e2e-source-'));
  const paths: string[] = [];
  for (const book of books) {
    const path = join(directory, book.fileName);
    await copyFile(generatedBook(book.fixtureId), path);
    paths.push(path);
  }
  return { directory, paths };
}

/** 元のファイルを置いて、`body` を行い、一時フォルダを消す。 */
export async function withSources<T>(
  books: readonly SourceBook[],
  body: (source: Source) => Promise<T>,
): Promise<T> {
  const source = await placeSources(books);
  try {
    return await body(source);
  } finally {
    await rm(source.directory, REMOVE_OPTIONS);
  }
}

/** 蔵書の画面で、ダイアログから取り込む。D-01（取り込みの結果）が出るところまで進める。 */
export async function importByDialog(reader: ReaderApp, ...paths: string[]): Promise<void> {
  await reader.dialogs.queueOpen({ selected: paths });
  await reader.window.getByTestId('import-button').click();
  await expect(reader.window.getByTestId('import-result')).toBeVisible();
}

/** D-01 を閉じる。閉じたあと、蔵書の画面が操作できる。 */
export async function closeResult(reader: ReaderApp): Promise<void> {
  await reader.window.getByTestId('import-result-close').click();
  await expect(reader.window.getByTestId('import-result')).toHaveCount(0);
}
