// searchStore（詳細設計§11.3）：検索語と、検索の進み具合。
// 形だけ。操作と、結果・選択中の結果は、使うタスク（M5）で足す。結果の型 `SearchHit`（§10.1）は、そのとき作る。
import { createStore } from 'zustand/vanilla';
import type { StoreApi } from 'zustand/vanilla';

export interface SearchState {
  query: string;
  /** 検索ごとの世代番号。届いた結果の世代が、いまと違えば捨てる（§10.3）。 */
  generation: number;
  progress: { done: number; total: number } | null;
}

export function createSearchStore(): StoreApi<SearchState> {
  return createStore<SearchState>()(() => ({
    query: '',
    generation: 0,
    progress: null,
  }));
}
