// データフォルダを開く（詳細設計§8.1・§8.5。M2-03a・M2-03b）：`active.json` がなければ、新しい世代を作って初期化し、
// あれば、有効世代の `meta.json`・`library.json` を検査する。読めない・形が違うときは、何も変えずに、失敗を返す。
// 検証が通ったときだけ、回収（§8.5 の 3・4。`recovery.ts`）を呼ぶ。
//
// あえてやらなかったこと：
// - 世代のフォルダを、一時の名前で作って、最後に名前を替えること。`active.json` が確定点で、それまでの世代は、参照されない
//   （途中で終わった世代は、次の起動の回収が消す）。名前を替える操作は、確定点を2つにする。
// - `active.json` が壊れているときに、新しい世代を作って、先へ進むこと。壊れた索引のまま新しい世代へ移ると、利用者の本が、
//   どこにあるか分からなくなる。復元を案内するために、そのまま止める（基本設計§6.4）。
// - 読み取りの失敗を、`fs`（AtomicFs）の差し替えで起こせるようにすること。差し替えるのは、書き込みの失敗の試験のため。
//   読み取りは、実際のファイルの状態（壊れた JSON、ファイルの代わりのフォルダ）で、同じことが確かめられる。
import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_SETTINGS, GENERATION_ID_PATTERN, SCHEMA_VERSION } from '../../shared/constants.ts';
import { err, ok } from '../../shared/result.ts';
import type { Result } from '../../shared/result.ts';
import type { AppError } from '../../shared/types/errors.ts';
import type { GenerationId, IsoDateTime } from '../../shared/types/ids.ts';
import { appErrorOf, errnoCodeOf, nodeAtomicFs, writeFileAtomic } from './atomic-write.ts';
import type { AtomicFs } from './atomic-write.ts';
import { parseActiveFile, parseLibraryFile, parseMetaFile } from './data-files.ts';
import type { ActiveFile, LibraryFile, MetaFile } from './data-files.ts';
import {
  activeFilePath,
  BOOKS_DIR_NAME,
  generationPath,
  LIBRARY_FILE_NAME,
  META_FILE_NAME,
  setsPath,
  SETTINGS_FILE_NAME,
  USERDATA_DIR_NAME,
} from './data-layout.ts';
import { recoverDataFolder } from './recovery.ts';
import type { RecoveryReport } from './recovery.ts';

/** 世代 ID の乱数の、バイト数（16進で2倍の桁数。GENERATION_ID_PATTERN の末尾の桁数と合わせる）。 */
const GENERATION_ID_RANDOM_BYTES = 4;

/** JSON のインデント。利用者が Finder で開いても読める形にする。 */
const JSON_INDENT = 2;

/** 開いたデータフォルダ。`generationRoot` が、詳細設計§7.3 の `dataRoot`。 */
export interface OpenedDataFolder {
  root: string;
  generationId: GenerationId;
  generationRoot: string;
  library: LibraryFile;
  /** 起動時の回収の結果（件数だけ。詳細設計§8.5）。 */
  recovery: RecoveryReport;
}

/** 検証が通った状態（回収の前）。 */
type VerifiedDataFolder = Omit<OpenedDataFolder, 'recovery'>;

export interface OpenDataFolderOptions {
  /** `<userData>/ReaderData`。 */
  root: string;
  /** `meta.json` の `appVersion` に入れる。 */
  appVersion: string;
  /** 既定は `new Date()`。 */
  now?: () => Date;
  /** 既定は、`now` の日時と乱数から作る。 */
  newGenerationId?: () => GenerationId;
  /** 書き込みのファイル操作。試験が、失敗を起こすために差し替える（詳細設計§8.2）。 */
  fs?: AtomicFs;
  /** 回収が、消す操作。試験が、失敗を起こすために差し替える（詳細設計§8.5）。 */
  removePath?: (path: string) => Promise<void>;
}

/** 世代 ID を作る：`<UTC の日時 yyyyMMddTHHmmssZ>-<乱数の16進>`（詳細設計§4.1）。 */
export function defaultGenerationId(now: Date, random: Uint8Array): GenerationId {
  // `2026-12-11T09:30:05.123Z` → `20261211T093005Z`
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');
  const hex = Array.from(random, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${stamp}-${hex}` as GenerationId;
}

/** 起動のたびに、「何が悪いか」の種類を、`detail` に入れて返す（値やパスは入れない）。 */
type Problem =
  'ACTIVE_MISSING' | 'ACTIVE_INVALID' | 'GENERATION_MISSING' | 'META_INVALID' | 'LIBRARY_INVALID';

const problem = (detail: Problem): AppError => ({ code: 'IO', detail });

/** 検査の失敗（形が違う・ない）を、`IO` の種類にする。`SCHEMA_UNKNOWN` と、読み書きの失敗は、そのまま返す。 */
const asProblem = (error: AppError, detail: Problem): AppError =>
  error.code === 'VALIDATION' || error.code === 'NOT_FOUND' ? problem(detail) : error;

/**
 * JSON のファイルを読む。ないときは `NOT_FOUND`、JSON として読めないときは `VALIDATION`、
 * それ以外の失敗（フォルダだった、権限がないなど）は、§8.2 と同じ対応の AppError。
 */
async function readJsonFile(path: string): Promise<Result<unknown, AppError>> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    return err(errnoCodeOf(error) === 'ENOENT' ? { code: 'NOT_FOUND' } : appErrorOf(error));
  }
  try {
    return ok(JSON.parse(text) as unknown);
  } catch {
    return err({ code: 'VALIDATION', detail: 'JSON が読めない' });
  }
}

const writeJsonFile = (
  path: string,
  value: unknown,
  fs: AtomicFs,
): Promise<Result<void, AppError>> =>
  writeFileAtomic(path, `${JSON.stringify(value, null, JSON_INDENT)}\n`, fs);

/** 空の世代か：`books/`・`userdata/` に何もなく、`library.json` がない（か、読めて、0 件）。読めない・新しい版は、空と見なさない。 */
async function isEmptyGeneration(generationRoot: string): Promise<Result<boolean, AppError>> {
  for (const name of [BOOKS_DIR_NAME, USERDATA_DIR_NAME]) {
    try {
      if ((await readdir(join(generationRoot, name))).length > 0) return ok(false);
    } catch (error) {
      if (errnoCodeOf(error) !== 'ENOENT') return err(appErrorOf(error));
    }
  }
  const library = await readJsonFile(join(generationRoot, LIBRARY_FILE_NAME));
  if (!library.ok) return ok(library.error.code === 'NOT_FOUND');
  const parsed = parseLibraryFile(library.value);
  return ok(parsed.ok && parsed.value.books.length === 0);
}

/** `active.json` がないとき、初期化してよいか：本か userdata を持つ世代が、1つもないこと。世代の名前の、フォルダだけを数える。 */
async function hasGenerationWithData(root: string): Promise<Result<boolean, AppError>> {
  let entries;
  try {
    entries = await readdir(setsPath(root), { withFileTypes: true });
  } catch (error) {
    return err(appErrorOf(error));
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !GENERATION_ID_PATTERN.test(entry.name)) continue;
    const empty = await isEmptyGeneration(join(setsPath(root), entry.name));
    if (!empty.ok) return empty;
    if (!empty.value) return ok(true);
  }
  return ok(false);
}

/** 新しい世代を作って、`active.json` を置く（確定点）。失敗したら、作りかけの世代のフォルダを消す。 */
async function initialize(
  root: string,
  appVersion: string,
  now: () => Date,
  newGenerationId: () => GenerationId,
  fs: AtomicFs,
): Promise<Result<VerifiedDataFolder, AppError>> {
  try {
    await mkdir(setsPath(root), { recursive: true });
  } catch (error) {
    return err(appErrorOf(error));
  }
  const blocked = await hasGenerationWithData(root);
  if (!blocked.ok) return blocked;
  if (blocked.value) return err(problem('ACTIVE_MISSING'));

  const generationId = newGenerationId();
  const generationRoot = generationPath(root, generationId);
  try {
    // 再帰しない：同じ名前がすでにあれば、失敗にする（自分のものではないフォルダを、消さない）
    await mkdir(generationRoot);
  } catch (error) {
    return err(appErrorOf(error));
  }

  const createdAt = now().toISOString() as IsoDateTime;
  const meta: MetaFile = { schemaVersion: SCHEMA_VERSION, createdAt, appVersion };
  const library: LibraryFile = { schemaVersion: SCHEMA_VERSION, books: [] };
  const active: ActiveFile = { schemaVersion: SCHEMA_VERSION, generationId, switchedAt: createdAt };

  const written = await writeGeneration(root, generationRoot, { meta, library, active }, fs);
  if (!written.ok) {
    // 後始末の失敗は、元の失敗を隠さないように、捨てる（残った世代は、次の起動の回収が消す）
    await rm(generationRoot, { recursive: true, force: true }).catch(() => undefined);
    return written;
  }
  return ok({ root, generationId, generationRoot, library });
}

async function writeGeneration(
  root: string,
  generationRoot: string,
  files: { meta: MetaFile; library: LibraryFile; active: ActiveFile },
  fs: AtomicFs,
): Promise<Result<void, AppError>> {
  try {
    await mkdir(join(generationRoot, BOOKS_DIR_NAME));
    await mkdir(join(generationRoot, USERDATA_DIR_NAME));
  } catch (error) {
    return err(appErrorOf(error));
  }
  const steps: [string, unknown][] = [
    [join(generationRoot, META_FILE_NAME), files.meta],
    [join(generationRoot, LIBRARY_FILE_NAME), files.library],
    [join(generationRoot, SETTINGS_FILE_NAME), DEFAULT_SETTINGS],
    // 最後。これが確定点（途中で終わっても、`active.json` がないので、この世代は、参照されない）
    [activeFilePath(root), files.active],
  ];
  for (const [path, value] of steps) {
    const result = await writeJsonFile(path, value, fs);
    if (!result.ok) return result;
  }
  return ok(undefined);
}

/** 有効世代の `meta.json`・`library.json` を、読んで、検査する。 */
async function openGeneration(
  root: string,
  generationId: GenerationId,
): Promise<Result<VerifiedDataFolder, AppError>> {
  const generationRoot = generationPath(root, generationId);
  try {
    if (!(await stat(generationRoot)).isDirectory()) return err(problem('GENERATION_MISSING'));
  } catch (error) {
    return err(errnoCodeOf(error) === 'ENOENT' ? problem('GENERATION_MISSING') : appErrorOf(error));
  }

  const metaFile = await readJsonFile(join(generationRoot, META_FILE_NAME));
  if (!metaFile.ok) return err(asProblem(metaFile.error, 'META_INVALID'));
  const meta = parseMetaFile(metaFile.value);
  if (!meta.ok) return err(asProblem(meta.error, 'META_INVALID'));

  const libraryFile = await readJsonFile(join(generationRoot, LIBRARY_FILE_NAME));
  if (!libraryFile.ok) return err(asProblem(libraryFile.error, 'LIBRARY_INVALID'));
  const library = parseLibraryFile(libraryFile.value);
  if (!library.ok) return err(asProblem(library.error, 'LIBRARY_INVALID'));

  return ok({ root, generationId, generationRoot, library: library.value });
}

/** 初期化するか、有効世代を検査して開く（回収の前）。 */
async function openOrInitialize(
  options: OpenDataFolderOptions,
): Promise<Result<VerifiedDataFolder, AppError>> {
  const { root, appVersion } = options;
  const fs = options.fs ?? nodeAtomicFs;
  const now = options.now ?? ((): Date => new Date());
  const newGenerationId =
    options.newGenerationId ??
    ((): GenerationId => defaultGenerationId(now(), randomBytes(GENERATION_ID_RANDOM_BYTES)));

  // フォルダを作るのは、初期化のときだけ。読めない状態のときに、空の `sets/` を足して、状態を変えない
  const activeFile = await readJsonFile(activeFilePath(root));
  if (!activeFile.ok) {
    if (activeFile.error.code === 'NOT_FOUND') {
      return initialize(root, appVersion, now, newGenerationId, fs);
    }
    return err(asProblem(activeFile.error, 'ACTIVE_INVALID'));
  }
  const active = parseActiveFile(activeFile.value);
  if (!active.ok) return err(asProblem(active.error, 'ACTIVE_INVALID'));
  return openGeneration(root, active.value.generationId);
}

/**
 * データフォルダを開く。起動時に、新規操作を受け付ける前に呼ぶ（基本設計§6.4）。
 * 失敗のとき、何も作らず・書かず・消さない（途中まで作った新しい世代を除く）。検証が通ったときだけ、回収する。
 * 回収の失敗では、開くのを止めない（`recovery.failed` に数える）。
 */
export async function openDataFolder(
  options: OpenDataFolderOptions,
): Promise<Result<OpenedDataFolder, AppError>> {
  const verified = await openOrInitialize(options);
  if (!verified.ok) return verified;
  const recovery = await recoverDataFolder(
    verified.value,
    options.removePath === undefined ? {} : { removePath: options.removePath },
  );
  return ok({ ...verified.value, recovery });
}
