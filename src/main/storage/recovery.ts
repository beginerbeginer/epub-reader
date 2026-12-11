// 起動時の回収（詳細設計§8.5 の 3・4。M2-03b）：索引（`library.json`）に載らない本と userdata、残った一時ファイル、
// 取り込み・復元の作業フォルダの中身、有効でない世代を消す。検証が通ったあとだけ、`openDataFolder` が呼ぶ。
// 検証できない状態（`active.json` が読めないなど）では、呼ばれない。何も消さない（基本設計§6.4）。
//
// あえてやらなかったこと：
// - 消す前に、別の場所（ごみ箱・隔離フォルダ）へ退避すること。基本設計§6.4 は、回収と定めている。退避の置き場の
//   容量と、その片づけが、新しい仕事になる。
// - シンボリックリンクをたどること。リンクが、データフォルダの外を指していても、外を消さないように、フォルダの型は、
//   リンクをたどらずに調べる（`Dirent`・`lstat`）。`work/` の中身だけは、アプリが置いたものなので、リンクも消す（リンク先は消えない）。
// - 知らない名前のものを消すこと。`.DS_Store`・`e2e`・規則に合わない名前は、アプリが作ったものではない。
// - 消した名前・パスを、戻り値に入れること。パスには利用者名が入る。件数だけ。
// - 並べて（並列に）消すこと。起動時に1回で、件数が少ない。直列のほうが、失敗の数え方と試験が、単純になる。
// - 削除・取り込みの「同じ ID の再登録の前に、回収を完了する」（基本設計§6.4）。それは、削除・取り込み（M2-08・M2-09）の仕事。
import type { Dirent } from 'node:fs';
import { lstat, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { GENERATION_ID_PATTERN } from '../../shared/constants.ts';
import { parseBookId } from '../../shared/types/ids.ts';
import type { GenerationId } from '../../shared/types/ids.ts';
import { errnoCodeOf, isAtomicTempName } from './atomic-write.ts';
import type { LibraryFile } from './data-files.ts';
import {
  BOOKS_DIR_NAME,
  generationPath,
  setsPath,
  USERDATA_DIR_NAME,
  workPath,
} from './data-layout.ts';

/** `userdata/<bookId>.json` の、拡張子。 */
const USERDATA_SUFFIX = '.json';

/** 回収の結果。件数だけを持つ（名前・パスは入れない）。 */
export interface RecoveryReport {
  /** 消せたものの数（フォルダも、ファイルも、1つと数える）。 */
  removed: number;
  /** 消せなかったもの・一覧を読めなかったフォルダの数（次の起動で、もう一度）。 */
  failed: number;
}

/** 回収に必要なもの。`openDataFolder` が開いた結果から、そのまま渡せる。 */
export interface RecoveryTarget {
  root: string;
  /** 有効世代。 */
  generationId: GenerationId;
  /** 検査済みの `library.json`。ここに載る本が、残す本。 */
  library: LibraryFile;
}

export interface RecoveryOptions {
  /** 消す操作。試験が、失敗を起こすために差し替える。既定は、中身ごと消す。 */
  removePath?: (path: string) => Promise<void>;
  /**
   * フォルダの一覧を読む操作。リンクでないと調べたあとに呼ぶ。試験が、読めない失敗を起こすために差し替える。
   * 権限（chmod）で起こさないのは、root で動く環境では、権限の検査が効かず、結果が環境で変わるため。
   */
  listDirectory?: (path: string) => Promise<Dirent[]>;
}

const removeRecursively = (path: string): Promise<void> =>
  rm(path, { recursive: true, force: true });

const listWithTypes = (path: string): Promise<Dirent[]> => readdir(path, { withFileTypes: true });

/** リンクをたどらずに、本物のフォルダか。ない・ファイル・リンクは、偽。 */
async function isRealDirectory(path: string): Promise<boolean> {
  return (await lstat(path).catch(() => undefined))?.isDirectory() === true;
}

/**
 * 回収する。拒否しない（失敗は、数えて、返す）。何度呼んでも、同じ結果になる。
 * `sets/` か有効世代のフォルダが、ない・フォルダでない（リンクを含む）ときは、何も消さない。
 */
export async function recoverDataFolder(
  target: RecoveryTarget,
  options: RecoveryOptions = {},
): Promise<RecoveryReport> {
  const remove = options.removePath ?? removeRecursively;
  const list = options.listDirectory ?? listWithTypes;
  const report: RecoveryReport = { removed: 0, failed: 0 };

  const removeEntry = async (path: string): Promise<void> => {
    try {
      await remove(path);
      report.removed += 1;
    } catch {
      report.failed += 1;
    }
  };

  /**
   * フォルダの一覧。リンク（と、フォルダでないもの）は、先を読まずに、数えて、空：一覧を読む操作は、リンクをたどり、
   * 読んだ名前の型の検査では、親がリンクだと分からない。先が、データフォルダの外でも、そこを消さないため。
   * ないときは、回収するものがないので、空（数えない）。読めないときは、数えて、空。
   * `mayBeLink`：データフォルダそのもの（アプリが渡す）だけは、リンクでもよい（保存先を、別のディスクへ移した使いかた）。
   */
  const entriesOf = async (dir: string, mayBeLink = false): Promise<Dirent[]> => {
    try {
      if (!mayBeLink && !(await lstat(dir)).isDirectory()) {
        report.failed += 1;
        return [];
      }
      return await list(dir);
    } catch (error) {
      if (errnoCodeOf(error) !== 'ENOENT') report.failed += 1;
      return [];
    }
  };

  const removeTempFiles = async (dir: string, mayBeLink = false): Promise<void> => {
    for (const entry of await entriesOf(dir, mayBeLink)) {
      if (entry.isFile() && isAtomicTempName(entry.name)) await removeEntry(join(dir, entry.name));
    }
  };

  const sets = setsPath(target.root);
  const generationRoot = generationPath(target.root, target.generationId);
  // sets/ か有効世代のフォルダが、ない・リンクのときは、何も消さない（リンクの先を、消さない）
  if (!(await isRealDirectory(sets)) || !(await isRealDirectory(generationRoot))) return report;

  const referenced = new Set<string>(target.library.books.map((book) => book.id));

  // 残った一時ファイル：データフォルダの直下（active.json の分）、有効世代の直下（meta・library・settings の分）
  await removeTempFiles(target.root, true);
  await removeTempFiles(generationRoot);

  // 作業フォルダ（取り込み・復元）の中身。work がフォルダでなければ（ファイル・リンク）、触らない
  const work = workPath(target.root);
  if (await isRealDirectory(work)) {
    for (const entry of await entriesOf(work)) await removeEntry(join(work, entry.name));
  }

  // 索引に載らない本のフォルダ。載っている本のフォルダは、一時ファイルだけを消す
  const booksDir = join(generationRoot, BOOKS_DIR_NAME);
  for (const entry of await entriesOf(booksDir)) {
    if (!entry.isDirectory() || !parseBookId(entry.name).ok) continue;
    const path = join(booksDir, entry.name);
    if (referenced.has(entry.name)) await removeTempFiles(path);
    else await removeEntry(path);
  }

  // 索引に載らない userdata と、userdata の一時ファイル
  const userdataDir = join(generationRoot, USERDATA_DIR_NAME);
  for (const entry of await entriesOf(userdataDir)) {
    if (!entry.isFile()) continue;
    const stem = entry.name.endsWith(USERDATA_SUFFIX)
      ? entry.name.slice(0, -USERDATA_SUFFIX.length)
      : undefined;
    const unreferenced = stem !== undefined && parseBookId(stem).ok && !referenced.has(stem);
    if (unreferenced || isAtomicTempName(entry.name)) {
      await removeEntry(join(userdataDir, entry.name));
    }
  }

  // 有効でない世代（世代の名前のフォルダだけ）
  for (const entry of await entriesOf(sets)) {
    if (!entry.isDirectory() || !GENERATION_ID_PATTERN.test(entry.name)) continue;
    if (entry.name !== target.generationId) await removeEntry(join(sets, entry.name));
  }

  return report;
}
