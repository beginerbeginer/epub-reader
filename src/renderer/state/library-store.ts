// libraryStore（詳細設計§11.3）：蔵書の一覧と、読み込み・取り込みの状態。
// 読み込みの操作は M3-03b で足した。取り込みの操作は、使うタスク（M3-04）で足す。
import { createStore } from 'zustand/vanilla';
import type { StoreApi } from 'zustand/vanilla';
import type { Book } from '../../shared/types/book.ts';
import type { AppError } from '../../shared/types/errors.ts';
import type { BookId } from '../../shared/types/ids.ts';
import type { ImportOutcome } from '../../shared/types/import.ts';

/** 蔵書の読み込みの状態。まだ読み込んでいない → 読み込み中 → 読み込めた、か、読み込めなかった。 */
export type LibraryStatus = 'idle' | 'loading' | 'ready' | 'failed';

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
  importing: boolean;
  /** 直近の取り込みの結果（D-01 に出す）。 */
  lastImport: ImportOutcome[] | null;

  /** 読み込み中にする（失敗は消す）。 */
  startLoading: () => void;
  /** 本と進捗を置き換え、読み込めた状態にする。 */
  finishLoading: (books: Book[], progress: ReadonlyMap<BookId, number>) => void;
  /** 読み込めなかった状態にする。前の本と進捗は、そのまま。 */
  failLoading: (error: AppError) => void;
}

export function createLibraryStore(): StoreApi<LibraryState> {
  return createStore<LibraryState>()((set) => ({
    books: [],
    progress: new Map(),
    status: 'idle',
    error: null,
    filter: '',
    importing: false,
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
  }));
}
