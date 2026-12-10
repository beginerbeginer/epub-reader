// annotationStore（詳細設計§11.3）：しおりとハイライト。
// 形だけ。操作と、保存待ち・未保存の項目は、使うタスク（M4）で足す。
import { createStore } from 'zustand/vanilla';
import type { StoreApi } from 'zustand/vanilla';
import type { Bookmark, Highlight } from '../../shared/types/user-data.ts';

export interface AnnotationState {
  bookmarks: Bookmark[];
  highlights: Highlight[];
}

export function createAnnotationStore(): StoreApi<AnnotationState> {
  return createStore<AnnotationState>()(() => ({
    bookmarks: [],
    highlights: [],
  }));
}
