import { createHash } from 'node:crypto';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { nodePlaceFs } from '../../../src/main/import/register.ts';
import type { PlaceFs } from '../../../src/main/import/register.ts';
import { openDataFolder } from '../../../src/main/storage/data-folder.ts';
import type { OpenedDataFolder } from '../../../src/main/storage/data-folder.ts';
import { workPath } from '../../../src/main/storage/data-layout.ts';
import type { DataSession } from '../../../src/main/storage/data-session.ts';
import type { LibraryStore } from '../../../src/main/storage/library-store.ts';
import { createSettingsStore } from '../../../src/main/storage/settings-store.ts';
import { createUserDataStore } from '../../../src/main/storage/userdata-store.ts';
import { createWriteQueue } from '../../../src/main/storage/write-queue.ts';
import type { Book } from '../../../src/shared/types/book.ts';
import type { BookId, GenerationId, IsoDateTime } from '../../../src/shared/types/ids.ts';

// 蔵書の索引と登録の試験（M2-08c。tests/main/storage-library-store.test.ts・import-register.test.ts）の、共通の補助。
// 実際の一時フォルダに、データフォルダを作る。失敗は、PlaceFs（詳細設計§9.4.2）の偽物で、段階ごとに起こす。

export const AT = '2026-12-11T09:30:00.000Z';
export const APP_VERSION = '0.0.0-test';
const FIRST_GENERATION = '20261211T093000Z-00000001' as GenerationId;

export interface Fixture {
  /** 一時フォルダ（後始末で消す）。 */
  base: string;
  /** `<base>/ReaderData`。 */
  root: string;
  /** 開いたデータフォルダ（有効世代）。 */
  opened: OpenedDataFolder;
  /** 有効世代のフォルダ。 */
  generationRoot: string;
  /** 作業領域（`openDataFolder` は作らない。`writeWorkFile` が作る）。 */
  workDir: string;
  cleanup(): void;
}

/** データフォルダを開く（なければ作る）。開けなければ、試験の準備の失敗として、投げる。 */
export async function openFolder(root: string): Promise<OpenedDataFolder> {
  const result = await openDataFolder({
    root,
    appVersion: APP_VERSION,
    now: () => new Date(AT),
    newGenerationId: () => FIRST_GENERATION,
  });
  if (!result.ok) throw new Error(`データフォルダを開けない：${result.error.code}`);
  return result.value;
}

/** 一時フォルダに、新しいデータフォルダを作って開く。 */
export async function createFixture(): Promise<Fixture> {
  const base = mkdtempSync(join(tmpdir(), 'library-'));
  const root = join(base, 'ReaderData');
  const opened = await openFolder(root);
  return {
    base,
    root,
    opened,
    generationRoot: opened.generationRoot,
    workDir: workPath(root),
    cleanup: () => {
      rmSync(base, { recursive: true, force: true });
    },
  };
}

export const sha256Hex = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');

/** 束（`DataSession`）：索引 `store` と、有効世代の読書データの書き手と、それらが共有する 1 つの書き込みのキュー。 */
export function sessionFor(fixture: Fixture, store: LibraryStore): DataSession {
  const queue = createWriteQueue();
  return {
    generationRoot: fixture.generationRoot,
    workDir: fixture.workDir,
    store,
    userData: createUserDataStore({ generationRoot: fixture.generationRoot, queue }),
    settings: createSettingsStore({ generationRoot: fixture.generationRoot, queue }),
    queue,
  };
}

/** 模様のある中身（本の「バイト列」の代わり。登録は、中身を見ない）。 */
export function bytesOf(seed: number, length = 100): Uint8Array {
  return Uint8Array.from({ length }, (_, index) => (index * 7 + seed) % 251);
}

/** `bytes` を本の中身とする、登録する本の項目（`coverPath` 以外）。 */
export function infoOf(
  bytes: Uint8Array,
  overrides: Partial<Omit<Book, 'coverPath'>> = {},
): Omit<Book, 'coverPath'> {
  return {
    id: sha256Hex(bytes) as BookId,
    title: '吾輩は猫である',
    authors: ['夏目漱石'],
    language: 'ja',
    pageProgressionDirection: 'rtl',
    originalFileName: 'wagahai.epub',
    fileSize: bytes.length,
    importedAt: AT as IsoDateTime,
    lastOpenedAt: null,
    ...overrides,
  };
}

/** 索引に入れる本（表紙なし）。`id` は、1 文字を 64 回。項目の順は、`Book` の定義と同じ（`library.json` の文字列を比べられる）。 */
export function bookOf(char: string, overrides: Partial<Book> = {}): Book {
  const info = infoOf(bytesOf(1));
  return {
    id: char.repeat(64) as BookId,
    title: info.title,
    authors: info.authors,
    language: info.language,
    pageProgressionDirection: info.pageProgressionDirection,
    coverPath: null,
    originalFileName: info.originalFileName,
    fileSize: info.fileSize,
    importedAt: info.importedAt,
    lastOpenedAt: info.lastOpenedAt,
    ...overrides,
  };
}

/** 作業領域に、作業コピーを置いて、そのパスを返す。 */
export function writeWorkFile(
  fixture: Fixture,
  bytes: Uint8Array,
  name = '0123456789abcdef.epub',
): string {
  mkdirSync(fixture.workDir, { recursive: true });
  const path = join(fixture.workDir, name);
  writeFileSync(path, bytes);
  return path;
}

/** フォルダの中の、すべてのファイルとフォルダ（フォルダは、末尾に `/`）。並べて、`/` 区切りの相対パスで返す。 */
export function listTree(dir: string): string[] {
  const found: string[] = [];
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      const relativePath = relative(dir, full).split(sep).join('/');
      if (entry.isDirectory()) {
        found.push(`${relativePath}/`);
        walk(full);
      } else {
        found.push(relativePath);
      }
    }
  };
  walk(dir);
  return found.sort();
}

/** フォルダの中の、すべてのファイルの中身（相対パス → 中身の 16 進）。中身の変化を、まとめて比べる。 */
export function contentsOf(dir: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const path of listTree(dir)) {
    if (!path.endsWith('/')) result[path] = readFileSync(join(dir, path)).toString('hex');
  }
  return result;
}

/** データフォルダの写しを取る（強制終了の時点の、ディスクの状態を残す）。 */
export function snapshotOf(fixture: Fixture, name: string): string {
  const destination = join(fixture.base, name, 'ReaderData');
  cpSync(fixture.root, destination, { recursive: true });
  return destination;
}

/** `library.json` に載る本の `id`。 */
export function libraryIds(generationRoot: string): string[] {
  const text = readFileSync(join(generationRoot, 'library.json'), 'utf8');
  const file = JSON.parse(text) as { books: { id: string }[] };
  return file.books.map((book) => book.id);
}

/** `code` を持つ、Node の例外と同じ形の例外。 */
export function errno(code: string): Error {
  return Object.assign(new Error(`${code}: operation failed, '/some/path'`), { code });
}

export type FsOperation =
  'makeDirectory' | 'createExclusive' | 'rename' | 'remove' | 'syncDirectory' | 'removeTree';

/** ファイル操作の失敗の注入：`operation` の、`match` に合う呼び出しの `nth` 回目（既定は 1 回目）だけ、`error` で拒否する。 */
export interface FailRule {
  operation: FsOperation;
  /** 呼び出しのパス（`rename` は、移した先）に合うか。省くと、すべて。 */
  match?: (path: string) => boolean;
  nth?: number;
  error: Error;
}

/** 注入つきのファイル操作。どの呼び出しがあったかも、`calls` に残す（`<操作>:<パス>`）。 */
export function failingFs(
  rules: readonly FailRule[],
  base: PlaceFs = nodePlaceFs,
): PlaceFs & { calls: string[] } {
  const calls: string[] = [];
  const seen = rules.map(() => 0);
  const check = (operation: FsOperation, path: string): Error | undefined => {
    calls.push(`${operation}:${path}`);
    for (const [index, rule] of rules.entries()) {
      if (rule.operation !== operation) continue;
      if (rule.match !== undefined && !rule.match(path)) continue;
      seen[index] = (seen[index] ?? 0) + 1;
      if (seen[index] === (rule.nth ?? 1)) return rule.error;
    }
    return undefined;
  };
  const guarded =
    <A extends unknown[], T>(
      operation: FsOperation,
      pathOf: (...args: A) => string,
      run: (...args: A) => Promise<T>,
    ) =>
    async (...args: A): Promise<T> => {
      const error = check(operation, pathOf(...args));
      if (error !== undefined) throw error;
      return run(...args);
    };
  return {
    calls,
    makeDirectory: guarded(
      'makeDirectory',
      (path: string) => path,
      (path) => base.makeDirectory(path),
    ),
    createExclusive: guarded(
      'createExclusive',
      (path: string) => path,
      (path) => base.createExclusive(path),
    ),
    rename: guarded(
      'rename',
      (_from: string, to: string) => to,
      (from, to) => base.rename(from, to),
    ),
    remove: guarded(
      'remove',
      (path: string) => path,
      (path) => base.remove(path),
    ),
    syncDirectory: guarded(
      'syncDirectory',
      (path: string) => path,
      (path) => base.syncDirectory(path),
    ),
    removeTree: guarded(
      'removeTree',
      (path: string) => path,
      (path) => base.removeTree(path),
    ),
  };
}
