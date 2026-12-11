import { rm } from 'node:fs/promises';
import { basename } from 'node:path';
import type { Result } from '../../shared/result.ts';
import type { IsoDateTime } from '../../shared/types/ids.ts';
import type { ImportOutcome, ImportRejectReason } from '../../shared/types/import.ts';
import { noCrashPoint } from '../storage/crash-point.ts';
import type { CrashPoint } from '../storage/crash-point.ts';
import type { LibraryStore } from '../storage/library-store.ts';
import { tidyBibliography } from './book-info.ts';
import { copyToWorkArea } from './copy-hash.ts';
import type { CopiedEpub, CopyFailure } from './copy-hash.ts';
import { extractCover } from './cover.ts';
import type { CoverImage } from './cover.ts';
import { inspectEpub } from './inspect.ts';
import type { InspectedEpub } from './inspect.ts';
import type { ManifestItem } from './opf.ts';
import { registerBook } from './register.ts';
import type {
  BookToRegister,
  RegisterContext,
  RegisterFailure,
  RegisterOutcome,
} from './register.ts';

// 取り込みの流れ（詳細設計§9.4.3。M2-08d）。選ばれた本を、1 冊ずつ、コピー → 判定 → 表紙・書誌 → 登録の順につなぐ。
// 各段階は、それぞれの試験で確かめてある（コピー 9.4.1、判定 §9.7、表紙・書誌 §9.8、登録 9.4.2）。ここが決めるのは、
// つなぎだけ：段階の結果と、取り込みの結果（`ImportOutcome`）の対応、作業コピーの後始末、例外の扱い。
// 選ぶ操作（ダイアログ・ドロップ）、token、IPC は、ここでは扱わない（M2-08e）。
//
// あえてやらなかったこと：
// - 複数冊の並列処理。作業領域と、索引のキューを、単純に保つ。200 MB 級の本のコピーと展開を並べても、ディスクの
//   帯域は増えない。
// - 判定の前に、索引で重複を確かめて、飛ばすこと。基本設計§7.1 の順序は、判定が先。飛ばすと、判定の規則を変えた版で、
//   前に受理した本が、判定を通らないのに、重複として出る。重複の確認は、登録の中（索引のキューの中）で行う。
// - 段階が例外を投げたあとも、ほかの本を続けること。データフォルダの異常は、続く。続けても、同じ異常が、本の数だけ起きる。
// - 例外に、それまでの結果を持たせること。画面は、蔵書を読み直す（`library:load`）ので、確定した本は、そこに出る。
//   結果が、戻り値と例外の 2 つの経路になるほうが、重い。
// - 段階の例外を、1 冊の拒否（`rejected`）にすること。取り込めない本ではなく、取り込む側の異常。利用者に、本のせいだと見せない。
// - `originalFileName` の正規化。表示のための、元の名前。macOS が返した名前のまま保つ。
// - 作業コピーを消す失敗の通知。残ったものは、起動時の回収（§8.5）が消す。結果にも、例外にも、載せない。

/** 取り込みの各段階（詳細設計§9.4.3）。試験が、段階ごとに、結果と例外を作るために、差し替えられる。 */
export interface ImportSteps {
  readonly copy: (sourcePath: string, workDir: string) => Promise<Result<CopiedEpub, CopyFailure>>;
  readonly inspect: (workPath: string) => Promise<Result<InspectedEpub, ImportRejectReason>>;
  readonly extractCover: (
    workPath: string,
    packagePath: string,
    item: ManifestItem | null,
  ) => Promise<CoverImage | null>;
  readonly register: (
    input: BookToRegister,
    context: RegisterContext,
  ) => Promise<Result<RegisterOutcome, RegisterFailure>>;
  /** 作業コピーを消す。なくても、失敗しない。 */
  readonly removeWorkFile: (path: string) => Promise<void>;
}

/** 本物の各段階。引数を、ここで固定して、オプションの引数（試験用の差し替え口）を、つなぎから見えなくする。 */
export const nodeImportSteps: ImportSteps = {
  copy: (sourcePath, workDir) => copyToWorkArea(sourcePath, workDir),
  inspect: (workPath) => inspectEpub(workPath),
  extractCover: (workPath, packagePath, item) => extractCover(workPath, packagePath, item),
  register: (input, context) => registerBook(input, context),
  removeWorkFile: (path) => rm(path, { force: true }),
};

export interface ImportContext {
  /** 作業領域のフォルダ（`ReaderData/work`。§8.1）。 */
  readonly workDir: string;
  /** 有効世代のフォルダ。 */
  readonly generationRoot: string;
  readonly store: LibraryStore;
  /** 既定は `noCrashPoint`（§7.1「強制終了の地点」）。登録（9.4.2）に渡す。 */
  readonly crashPoint?: CrashPoint;
  /** `Book.importedAt` の時計。既定は、実際の時計。 */
  readonly now?: () => Date;
  /** 各段階。既定は、本物（`nodeImportSteps`）。渡した段階だけ、置き換わる。 */
  readonly steps?: Partial<ImportSteps>;
}

/** 呼び出しの間、変わらないもの（既定を埋めたあとの形）。 */
interface Run {
  readonly workDir: string;
  readonly generationRoot: string;
  readonly store: LibraryStore;
  readonly crashPoint: CrashPoint;
  readonly now: () => Date;
  readonly steps: ImportSteps;
}

const rejected = (fileName: string, reason: ImportRejectReason): ImportOutcome => ({
  status: 'rejected',
  reason,
  fileName,
});

/** 作業コピーを消す。消せなくても、投げない（呼ぶ側の結果や、元の例外を、隠さない）。 */
async function removeQuietly(run: Run, path: string): Promise<void> {
  try {
    await run.steps.removeWorkFile(path);
  } catch {
    // 起動時の回収（§8.5）が、残ったものを消す。
  }
}

/** 作業コピーができたあとの、判定から登録まで。作業コピーの後始末は、呼ぶ側（`importOne`）が行う。 */
async function importCopied(
  run: Run,
  copied: CopiedEpub,
  fileName: string,
): Promise<ImportOutcome> {
  const inspected = await run.steps.inspect(copied.workPath);
  if (!inspected.ok) {
    return rejected(fileName, inspected.error);
  }
  const { packagePath, bibliography } = inspected.value;
  const cover = await run.steps.extractCover(copied.workPath, packagePath, bibliography.cover);
  const registered = await run.steps.register(
    {
      book: {
        id: copied.bookId,
        ...tidyBibliography(bibliography, fileName),
        originalFileName: fileName,
        fileSize: copied.size,
        importedAt: run.now().toISOString() as IsoDateTime,
        lastOpenedAt: null,
      },
      workPath: copied.workPath,
      cover,
    },
    { generationRoot: run.generationRoot, store: run.store, crashPoint: run.crashPoint },
  );
  if (!registered.ok) {
    return rejected(fileName, registered.error);
  }
  switch (registered.value.kind) {
    case 'imported':
      return { status: 'imported', book: registered.value.book, fileName };
    case 'duplicate':
      return { status: 'duplicate', bookId: copied.bookId, fileName };
  }
}

/** 1 冊の取り込み。作業コピーは、結果が何でも、例外でも、終える前に消す。 */
async function importOne(run: Run, sourcePath: string): Promise<ImportOutcome> {
  const fileName = basename(sourcePath);
  const copied = await run.steps.copy(sourcePath, run.workDir);
  if (!copied.ok) {
    // コピーが失敗したときは、コピーが、途中のコピーを消している（9.4.1）。
    return rejected(fileName, copied.error);
  }
  try {
    return await importCopied(run, copied.value, fileName);
  } finally {
    await removeQuietly(run, copied.value.workPath);
  }
}

/**
 * 選ばれた本を、`sourcePaths` の順に、1 冊ずつ取り込む。結果は、入力と同じ件数・同じ順。
 * 1 冊の拒否・重複は、ほかの本を止めない。段階が例外を投げたときは、その本の作業コピーを消してから、同じ例外を投げる
 * （あとの本は、処理しない。それまでに登録した本は、確定している）。
 */
export async function importBooks(
  sourcePaths: readonly string[],
  context: ImportContext,
): Promise<ImportOutcome[]> {
  const run: Run = {
    workDir: context.workDir,
    generationRoot: context.generationRoot,
    store: context.store,
    crashPoint: context.crashPoint ?? noCrashPoint,
    now: context.now ?? (() => new Date()),
    steps: { ...nodeImportSteps, ...context.steps },
  };
  const outcomes: ImportOutcome[] = [];
  for (const sourcePath of sourcePaths) {
    // 直列にするために、1 冊ずつ待つ（並列にしない理由は、冒頭）。前の本の登録が、次の本の重複の判定に、見えている必要がある。
    outcomes.push(await importOne(run, sourcePath));
  }
  return outcomes;
}
