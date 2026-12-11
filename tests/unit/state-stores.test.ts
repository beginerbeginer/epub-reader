import { describe, expect, it } from 'vitest';
import { createAnnotationStore } from '../../src/renderer/state/annotation-store.ts';
import { createLibraryStore } from '../../src/renderer/state/library-store.ts';
import { createSearchStore } from '../../src/renderer/state/search-store.ts';
import { createStores } from '../../src/renderer/state/stores.ts';
import { DEFAULT_SETTINGS } from '../../src/shared/constants.ts';

// 形だけのストア（蔵書・注釈・検索）と、6つをまとめて作る createStores（詳細設計§11.3）。

describe('形だけのストア：初期状態', () => {
  it('libraryStore は、本も進捗も絞り込みも取り込み結果も、空で、読み込んでおらず（idle）、失敗もなく、取り込み中ではない', () => {
    const { books, progress, status, error, filter, importing, lastImport } =
      createLibraryStore().getState();

    expect({ books, progress, status, error, filter, importing, lastImport }).toStrictEqual({
      books: [],
      progress: new Map(),
      status: 'idle',
      error: null,
      filter: '',
      importing: false,
      lastImport: null,
    });
  });

  it('annotationStore は、しおりも注釈も、空', () => {
    expect(createAnnotationStore().getState()).toStrictEqual({ bookmarks: [], highlights: [] });
  });

  it('searchStore は、検索語が空で、世代番号は 0、進捗はなし', () => {
    expect(createSearchStore().getState()).toStrictEqual({
      query: '',
      generation: 0,
      progress: null,
    });
  });
});

describe('createStores', () => {
  it('6つのストアを、初期状態で作る', () => {
    const stores = createStores();

    expect(Object.keys(stores).sort()).toStrictEqual([
      'annotation',
      'library',
      'reader',
      'search',
      'settings',
      'ui',
    ]);
    expect(stores.reader.getState().book).toBeNull();
    expect(stores.settings.getState().settings).toStrictEqual(DEFAULT_SETTINGS);
    expect(stores.settings.getState().appearance).toBe('light');
    expect(stores.ui.getState().screen).toBe('library');
  });

  it('起動時に読んだ設定・OS の外観・最初の画面を、渡せる', () => {
    const settings = { ...DEFAULT_SETTINGS, theme: 'dark' as const };

    const stores = createStores({ settings, appearance: 'dark', screen: 'reader' });

    expect(stores.settings.getState().settings).toBe(settings);
    expect(stores.settings.getState().appearance).toBe('dark');
    expect(stores.ui.getState().screen).toBe('reader');
  });

  it('呼ぶたびに、別の組を作る（片方の操作が、もう片方に影響しない）', () => {
    const first = createStores();
    const second = createStores();

    first.reader.getState().openPanel('toc');
    first.ui.getState().showScreen('data');

    expect(second.reader.getState().panel).toBeNull();
    expect(second.ui.getState().screen).toBe('library');
  });
});
