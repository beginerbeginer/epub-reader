// 6つのストアを、まとめて作る（詳細設計§11.3）。
// モジュールの中には、ストアのインスタンスを持たない。`main.tsx` が起動時に1組を作って UI に渡し、
// 試験は、試験ごとに作る（前の試験の状態を引きずらない）。
import type { StoreApi } from 'zustand/vanilla';
import { createAnnotationStore } from './annotation-store.ts';
import type { AnnotationState } from './annotation-store.ts';
import { createLibraryStore } from './library-store.ts';
import type { LibraryState } from './library-store.ts';
import { createReaderStore } from './reader-store.ts';
import type { ReaderState } from './reader-store.ts';
import { createSearchStore } from './search-store.ts';
import type { SearchState } from './search-store.ts';
import { createSettingsStore } from './settings-store.ts';
import type { SettingsState, SettingsStoreInitial } from './settings-store.ts';
import { createUiStore } from './ui-store.ts';
import type { UiState, UiStoreInitial } from './ui-store.ts';

export interface Stores {
  library: StoreApi<LibraryState>;
  reader: StoreApi<ReaderState>;
  annotation: StoreApi<AnnotationState>;
  search: StoreApi<SearchState>;
  settings: StoreApi<SettingsState>;
  ui: StoreApi<UiState>;
}

/** 起動時に読んだ設定、OS の外観、最初の画面。 */
export interface StoresInitial extends SettingsStoreInitial, UiStoreInitial {}

export function createStores(initial: StoresInitial = {}): Stores {
  const { settings, appearance, screen } = initial;
  return {
    library: createLibraryStore(),
    reader: createReaderStore(),
    annotation: createAnnotationStore(),
    search: createSearchStore(),
    settings: createSettingsStore({
      ...(settings !== undefined && { settings }),
      ...(appearance !== undefined && { appearance }),
    }),
    ui: createUiStore(screen !== undefined ? { screen } : {}),
  };
}
