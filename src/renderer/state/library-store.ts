// libraryStore（詳細設計§11.3）：蔵書の一覧と、取り込みの状態。
// 形だけ。操作は、使うタスク（M3-03・M3-04）で足す。
import { createStore } from 'zustand/vanilla';
import type { StoreApi } from 'zustand/vanilla';
import type { Book } from '../../shared/types/book.ts';
import type { ImportOutcome } from '../../shared/types/import.ts';

export interface LibraryState {
  books: Book[];
  /** 絞り込みの文字列。 */
  filter: string;
  importing: boolean;
  /** 直近の取り込みの結果（D-01 に出す）。 */
  lastImport: ImportOutcome[] | null;
}

export function createLibraryStore(): StoreApi<LibraryState> {
  return createStore<LibraryState>()(() => ({
    books: [],
    filter: '',
    importing: false,
    lastImport: null,
  }));
}
