// libraryStore（詳細設計§11.3）：蔵書の一覧と、読み込み・取り込みの状態。
// 読み込みの操作は M3-03b、取り込みの操作は M3-04a、最終閲覧日時の操作は M3-03d で足した。
//
// あえてやらなかったこと（M3-03d）：
// - 本を開いたとき、ストアの本を、並べ替えて持つこと。並べるのは画面（`sortBooks`。§11.7）で、ストアは、読み込んだ順のまま
//   持つ。ストアが並べると、並べ方が 2 か所になる。
// - 蔵書にない本の最終閲覧日時を、足す（蔵書に本を加える）こと。この操作は、いまある本の日時を替えるだけ。本を加えるのは、
//   読み込み（`finishLoading`）。
import { createStore } from 'zustand/vanilla';
import type { StoreApi } from 'zustand/vanilla';
import type { Book } from '../../shared/types/book.ts';
import type { AppError } from '../../shared/types/errors.ts';
import type { BookId, IsoDateTime } from '../../shared/types/ids.ts';
import type { ImportOutcome } from '../../shared/types/import.ts';

/** 蔵書の読み込みの状態。まだ読み込んでいない → 読み込み中 → 読み込めた、か、読み込めなかった。 */
export type LibraryStatus = 'idle' | 'loading' | 'ready' | 'failed';

/** 取り込みの進み具合。いま何冊目か（1 から数える）と、全部で何冊か。「3冊中2冊目」の、2 と 3（UI設計書§3.1）。 */
export interface ImportProgress {
  current: number;
  total: number;
}

export interface LibraryState {
  /** 読み込んだ順。並べるのは画面（§11.7）。 */
  books: Book[];
  /** 本ごとの進捗（0〜1）。読書位置のある本だけ。 */
  progress: ReadonlyMap<BookId, number>;
  status: LibraryStatus;
  /** `status` が `failed` のときの失敗。ほかは null。 */
  error: AppError | null;
  /** 絞り込みの文字列。 */
  filter: string;
  /** 取り込み中か。 */
  importing: boolean;
  /** 取り込み中の進み具合。取り込み中でなければ null。 */
  importProgress: ImportProgress | null;
  /** 直近の取り込みの結果（D-01 に出す）。 */
  lastImport: ImportOutcome[] | null;

  /** 読み込み中にする（失敗は消す）。 */
  startLoading: () => void;
  /** 本と進捗を置き換え、読み込めた状態にする。 */
  finishLoading: (books: Book[], progress: ReadonlyMap<BookId, number>) => void;
  /** 読み込めなかった状態にする。前の本と進捗は、そのまま。 */
  failLoading: (error: AppError) => void;
  /** 取り込みを始めた。全部で `total` 冊。取り込み中にして、1 冊目にし、前の結果を消す。 */
  startImport: (total: number) => void;
  /** `current` 冊目（1 から数える）を始めた。取り込み中でなければ、何もしない。 */
  advanceImport: (current: number) => void;
  /** 取り込みが終わった。進み具合を消して、結果を入れる（0 件なら null）。 */
  finishImport: (outcomes: ImportOutcome[]) => void;
  /** 取り込みの結果（D-01）を閉じる。`lastImport` を消す。ほかの状態は変えない。結果がなければ、何もしない。 */
  dismissImportResult: () => void;
  /**
   * 蔵書の中の、その本の最終閲覧日時を、`at` にする（本を開いたことを記録できたとき）。ほかの本・ほかの状態は変えない。
   * その本がない、または、すでに `at` のときは、何もしない（購読している側に、知らせない）。
   */
  markBookOpened: (bookId: BookId, at: IsoDateTime) => void;
}

export function createLibraryStore(): StoreApi<LibraryState> {
  return createStore<LibraryState>()((set) => ({
    books: [],
    progress: new Map(),
    status: 'idle',
    error: null,
    filter: '',
    importing: false,
    importProgress: null,
    lastImport: null,
    startLoading: () => {
      set({ status: 'loading', error: null });
    },
    finishLoading: (books, progress) => {
      set({ books, progress, status: 'ready', error: null });
    },
    failLoading: (error) => {
      set({ status: 'failed', error });
    },
    startImport: (total) => {
      set({ importing: true, importProgress: { current: 1, total }, lastImport: null });
    },
    advanceImport: (current) => {
      set((state) =>
        state.importProgress === null
          ? state
          : { importProgress: { current, total: state.importProgress.total } },
      );
    },
    finishImport: (outcomes) => {
      set({
        importing: false,
        importProgress: null,
        lastImport: outcomes.length === 0 ? null : outcomes,
      });
    },
    dismissImportResult: () => {
      // 結果がなければ、同じ状態を返す（購読している側に、知らせない）
      set((state) => (state.lastImport === null ? state : { lastImport: null }));
    },
    markBookOpened: (bookId, at) => {
      set((state) => {
        const target = state.books.find((book) => book.id === bookId);
        if (target === undefined || target.lastOpenedAt === at) return state;
        return {
          books: state.books.map((book) =>
            book === target ? { ...book, lastOpenedAt: at } : book,
          ),
        };
      });
    },
  }));
}
