import { err, ok } from '../../../shared/result.ts';
import type { Result } from '../../../shared/result.ts';
import type { Book } from '../../../shared/types/book.ts';
import type { AppError } from '../../../shared/types/errors.ts';
import type { BookId, IsoDateTime } from '../../../shared/types/ids.ts';
import type { ImportOutcome, ImportSource } from '../../../shared/types/import.ts';
import type { FilePort } from '../ports/file-port.ts';
import type { StoragePort } from '../ports/storage-port.ts';

// 蔵書の窓口（詳細設計§11.2「LibraryService の作り」）。いまは、読み込み（`load`。M3-03b）と、取り込み（`import`・`pick`・
// `dropped`。M3-04a）と、本を開いたことの記録（`markOpened`。M3-03d）。削除（M3-05）は、使うタスクで足す。
//
// あえてやらなかったこと：
// - 進捗を、蔵書を表示したあとで読むこと。表示が 2 回になり、進捗の欄が、一瞬、すべて「未読」に見える。蔵書は、個人用で、
//   数百冊までを見込む（1 冊の読書データの読み込みは軽い）。遅いと分かってから、足す。
// - 進捗を、蔵書の索引（`library.json`）に持たせること。位置を保存するたびに、索引も書くことになり、2 つのファイルの
//   書き込みが、そろわなくなる（NFR-09）。
// - 同時に呼ばれた `load()` を、1 つにまとめること。取り込みのあとの読み込み（M3-04）が、始まったばかりの読み込みの結果
//   （取り込む前の蔵書）を、受け取ってしまう。
// - 失敗の自動の再試行。［再試行］は、利用者が押す（UI設計書§3.1）。
// - 1 冊の読書データの失敗を、画面に出すこと。蔵書の一覧を読めたことが先で、その本の失敗は、開いたときに分かる。
// - 保存先（`StoragePort`）が投げる例外を、捕まえること。ポートは、失敗を例外でなく `Result` で返す約束で、例外は、
//   アダプタの不具合。捕まえると、本物の不具合が「読み込み失敗」の表示に隠れる。取り込みでも同じ（取り込み中の表示だけは、
//   例外でも、終わらせる）。
//
// 取り込みで、あえてやらなかったこと（M3-04a。詳細設計§11.2）：
// - 取り込み中の、もう 1 つの取り込みを、順番待ちにすること。進行表示と結果（D-01）が、どの取り込みのものか、分からなくなる。
//   `BUSY` で断る。
// - 1 冊ごとに、取り込んだ本を、ストアに足すこと。そのとき始まった `load()` の古い結果が、足した本を消しうる。取り込みの
//   あとに `load()` を 1 回呼べば、「最後に始めた読み込みだけが書く」規則で守られる。
// - 識別子を、まとめて 1 回の `importBooks` に渡すこと。main が進み具合を知らせる経路は、要件にない（§6.5）ので、進行表示
//   （「3冊中2冊目」）ができない。
// - 1 冊が失敗したあとも、続けること。失敗の原因（識別子の期限切れ、データフォルダの不具合）は、あとの本にも効く。
// - 呼び出しの失敗を、`rejected` の結果にすること。`rejected` は、その本が取り込めない理由で、呼び出しの失敗は、本の理由ではない。
// - 長い取り込みで、識別子の有効期間（60 秒）が切れるのを、ここで防ぐこと。有効期間は main の側のセキュリティの設定で、窓口が延ばす
//   手段を持たない。後ろの本の識別子が切れると、そこで止まって通知が出る（既知の限界。#243 で決める）。
//
// 本を開いたことの記録で、あえてやらなかったこと（M3-03d。詳細設計§11.2）：
// - 記録のあとに、蔵書を読み直すこと（`load()`）。替わるのは、開いた 1 冊の最終閲覧日時だけ。全部の本の読書データを読み直す
//   費用に見合わない。成功したら、ストアのその 1 冊を、`sink.opened` で替える。
// - 取り込み中の印（`busy`）を見ること・変えること。取り込み中でも、本は開ける。記録は、取り込みの結果を乱さない。
// - 記録を、窓口の中で 1 つずつ順番待ちにすること。main の `library:markOpened` が、索引の書き換えを 1 回ずつ行う
//   （`transact`）。窓口が持つと、順番待ちが 2 か所になる。
// - 読み込み（`load()`）の途中の記録を、読み込みの結果が古い値に戻さないようにすること。起きるのは、取り込みのあとの読み込み
//   の間に、カードを押したときだけで、索引（`library.json`）は正しい。ストアが、次の読み込みまで古いだけ。
// - 保存先（`StoragePort`）が投げる例外を、捕まえること。読み込み・取り込みと同じ（ポートは失敗を `Result` で返す約束）。

/** LibraryService が、蔵書の画面の状態を書き込む先。`state/library-sink.ts` が、libraryStore につなぐ。 */
export interface LibrarySink {
  /** 読み込みを始めた。 */
  loading: () => void;
  /** 読み込めた。`progress` は、読書位置のある本だけ（0〜1）。 */
  loaded: (books: Book[], progress: ReadonlyMap<BookId, number>) => void;
  /** 蔵書を読み込めなかった。 */
  loadFailed: (error: AppError) => void;
  /** 取り込みを始めた。全部で `total` 冊。 */
  importStarted: (total: number) => void;
  /** `current` 冊目（1 から数える）を始めた。2 冊目から呼ぶ。 */
  importProgress: (current: number) => void;
  /** 取り込みが終わった（途中で止まったときも）。試した本の結果（試した順）。 */
  importFinished: (outcomes: ImportOutcome[]) => void;
  /** 取り込みの呼び出し全体が失敗した。取り消し（`CANCELLED`）では呼ばない。 */
  importFailed: (error: AppError) => void;
  /** 本を開いたことを、索引に記録できた。蔵書の中のその本の最終閲覧日時を、`at` にする（M3-03d）。 */
  opened: (bookId: BookId, at: IsoDateTime) => void;
  /** 本を開いたことを、索引に記録できなかった（M3-03d）。 */
  markOpenedFailed: (error: AppError) => void;
}

export interface LibraryServiceDeps {
  storage: Pick<StoragePort, 'loadLibrary' | 'loadUserData' | 'importBooks' | 'markOpened'>;
  file: Pick<FilePort, 'pickEpubs' | 'fromDroppedFiles'>;
  sink: LibrarySink;
  /** いまの日時（最終閲覧日時になる）。`Ports.clock` を、関数で包んで渡す（取り出して渡すと、`this` が外れる）。 */
  clock: () => IsoDateTime;
}

export interface LibraryService {
  /** 蔵書と、各本の進捗を読み込んで、`sink` に渡す。成功は、本（`loadLibrary` が返した順）を返す。 */
  load: () => Promise<Result<Book[], AppError>>;
  /** 取り込み元（識別子）の本を、1 冊ずつ取り込む。成功は、試した本の結果（試した順）を返す。 */
  import: (sources: ImportSource[]) => Promise<Result<ImportOutcome[], AppError>>;
  /** ［取り込む］：ダイアログで EPUB を選び、`import` する。取り消しは、何も変えず、`CANCELLED` を返す。 */
  pick: () => Promise<Result<ImportOutcome[], AppError>>;
  /** ドロップされたファイルを、`import` する。 */
  dropped: (files: File[]) => Promise<Result<ImportOutcome[], AppError>>;
  /**
   * 本を開けたことを、索引に記録する（その本の最終閲覧日時を、いまにする）。成功したら、蔵書の中のその本にも、同じ日時を
   * 入れる。失敗は、`sink` に知らせて、返す。
   */
  markOpened: (bookId: BookId) => Promise<Result<void, AppError>>;
}

export function createLibraryService({
  storage,
  file,
  sink,
  clock,
}: LibraryServiceDeps): LibraryService {
  /** 最後に始めた `load()` の番号。古い `load()` が、新しい結果を上書きしないための印。 */
  let latest = 0;
  /** 取り込み（`import`・`pick`・`dropped`）の途中か。`pick`・`dropped` は、ダイアログを開いている間も含む。 */
  let busy = false;

  /** 本ごとの読書位置の進捗。読書位置のない本と、読書データを読めなかった本は、入れない。 */
  async function readProgress(books: readonly Book[]): Promise<ReadonlyMap<BookId, number>> {
    const entries = await Promise.all(
      books.map(async (book) => ({ id: book.id, userData: await storage.loadUserData(book.id) })),
    );
    const progress = new Map<BookId, number>();
    for (const { id, userData } of entries) {
      if (!userData.ok) continue;
      const { position } = userData.value;
      if (position !== null) progress.set(id, position.progress);
    }
    return progress;
  }

  async function load(): Promise<Result<Book[], AppError>> {
    latest += 1;
    const mine = latest;
    sink.loading();
    const library = await storage.loadLibrary();
    if (!library.ok) {
      if (mine === latest) sink.loadFailed(library.error);
      return library;
    }
    const progress = await readProgress(library.value);
    if (mine === latest) sink.loaded(library.value, progress);
    return ok(library.value);
  }

  /** 取り込み中なら断る（`BUSY`）。そうでなければ、取り込み中にして、`task` を行う（終わったら、取り込み中を終える）。 */
  async function exclusively(
    task: () => Promise<Result<ImportOutcome[], AppError>>,
  ): Promise<Result<ImportOutcome[], AppError>> {
    if (busy) {
      const failure: AppError = { code: 'BUSY', detail: 'IMPORT_IN_PROGRESS' };
      sink.importFailed(failure);
      return err(failure);
    }
    busy = true;
    try {
      return await task();
    } finally {
      busy = false;
    }
  }

  /** 識別子を、1 冊ずつ取り込む。取り込み中の確認は、呼び出し元（`exclusively`）が済ませている。 */
  async function runImport(
    sources: readonly ImportSource[],
  ): Promise<Result<ImportOutcome[], AppError>> {
    if (sources.length === 0) return ok([]);
    sink.importStarted(sources.length);
    const outcomes: ImportOutcome[] = [];
    let failure: AppError | null = null;
    try {
      for (const [index, source] of sources.entries()) {
        if (index > 0) sink.importProgress(index + 1);
        const result = await storage.importBooks([source]);
        if (!result.ok) {
          failure = result.error;
          break;
        }
        outcomes.push(...result.value);
      }
      if (outcomes.some((outcome) => outcome.status === 'imported')) await load();
    } finally {
      sink.importFinished(outcomes);
    }
    if (failure === null) return ok(outcomes);
    sink.importFailed(failure);
    return err(failure);
  }

  /** ファイルの選択（ダイアログ・ドロップ）の失敗。取り消し（ダイアログを閉じた）は、失敗ではないので、通知にしない。 */
  function fileFailed(error: AppError): Result<ImportOutcome[], AppError> {
    if (error.code !== 'CANCELLED') sink.importFailed(error);
    return err(error);
  }

  async function markOpened(bookId: BookId): Promise<Result<void, AppError>> {
    const at = clock();
    const result = await storage.markOpened(bookId, at);
    if (result.ok) sink.opened(bookId, at);
    else sink.markOpenedFailed(result.error);
    return result;
  }

  return {
    load,
    markOpened,
    import: (sources) => exclusively(() => runImport(sources)),
    pick: () =>
      exclusively(async () => {
        const picked = await file.pickEpubs();
        return picked.ok ? runImport(picked.value) : fileFailed(picked.error);
      }),
    dropped: (files) =>
      exclusively(async () => {
        const dropped = await file.fromDroppedFiles(files);
        return dropped.ok ? runImport(dropped.value) : fileFailed(dropped.error);
      }),
  };
}
