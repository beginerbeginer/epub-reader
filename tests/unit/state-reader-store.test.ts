import { describe, expect, it, vi } from 'vitest';
import { createReaderStore } from '../../src/renderer/state/reader-store.ts';
import type { AnnotationId } from '../../src/shared/types/ids.ts';
import { bookIdOf, makeBook } from './support/memory-fixtures.ts';
import { makeRelocation, makeSection, makeSelection, makeToc } from './support/state-fixtures.ts';

// readerStore（詳細設計§11.3）：開いている本と、読書中の表示の状態。保存・エンジンの呼び出しは、持たない。

const BOOK = makeBook(bookIdOf('a'));

describe('readerStore：初期状態', () => {
  it('本を開いていない。目次も位置も選択もパネルも、空', () => {
    const state = createReaderStore().getState();

    expect(state.book).toBeNull();
    expect(state.toc).toStrictEqual([]);
    expect(state.position).toBeNull();
    expect(state.section).toBeNull();
    expect(state.selection).toBeNull();
    expect(state.panel).toBeNull();
    expect(state.unresolvedHighlightIds).toStrictEqual([]);
  });

  it('ストアは、作るたびに別のもの（片方の操作が、もう片方に影響しない）', () => {
    const first = createReaderStore();
    const second = createReaderStore();

    first.getState().openPanel('toc');

    expect(second.getState().panel).toBeNull();
    expect(second.getState().toc).not.toBe(first.getState().toc);
    expect(second.getState().unresolvedHighlightIds).not.toBe(
      first.getState().unresolvedHighlightIds,
    );
  });
});

describe('readerStore：本を開く・閉じる', () => {
  it('open は、本と目次を入れる（目次は、渡された配列のまま持つ）', () => {
    const store = createReaderStore();
    const toc = makeToc();

    store.getState().open(BOOK, toc);

    expect(store.getState().book).toBe(BOOK);
    expect(store.getState().toc).toBe(toc);
  });

  it('open は、前の本の位置・組み方向・選択・パネル・位置不明の注釈を、初期値に戻す', () => {
    const store = createReaderStore();
    const state = store.getState();
    state.open(BOOK, makeToc());
    state.setPosition(makeRelocation(0.5));
    state.setSection(makeSection('vertical'));
    state.setSelection(makeSelection());
    state.openPanel('search');
    state.setUnresolvedHighlightIds(['highlight-1' as AnnotationId]);

    const next = makeBook(bookIdOf('b'), '坊っちゃん');
    state.open(next, []);

    const after = store.getState();
    expect(after.book).toBe(next);
    expect(after.toc).toStrictEqual([]);
    expect(after.position).toBeNull();
    expect(after.section).toBeNull();
    expect(after.selection).toBeNull();
    expect(after.panel).toBeNull();
    expect(after.unresolvedHighlightIds).toStrictEqual([]);
  });

  it('close は、すべてを初期値に戻す', () => {
    const store = createReaderStore();
    const state = store.getState();
    state.open(BOOK, makeToc());
    state.setPosition(makeRelocation(0.5));
    state.setSection(makeSection('horizontal'));
    state.setSelection(makeSelection());
    state.openPanel('toc');
    state.setUnresolvedHighlightIds(['highlight-1' as AnnotationId]);

    state.close();

    expect(store.getState()).toMatchObject({
      book: null,
      toc: [],
      position: null,
      section: null,
      selection: null,
      panel: null,
      unresolvedHighlightIds: [],
    });
  });

  it('close は、本を開いていなくても、例外にならない', () => {
    const store = createReaderStore();

    store.getState().close();

    expect(store.getState().book).toBeNull();
  });
});

describe('readerStore：エンジンの通知の反映', () => {
  it('setPosition・setSection・setSelection は、値を置き換える。setSelection(null) は、選択を消す', () => {
    const store = createReaderStore();
    const state = store.getState();
    const position = makeRelocation(0.4, 'jump');
    const section = makeSection('vertical');
    const selection = makeSelection();

    state.setPosition(position);
    state.setSection(section);
    state.setSelection(selection);

    expect(store.getState().position).toBe(position);
    expect(store.getState().section).toBe(section);
    expect(store.getState().selection).toBe(selection);

    state.setPosition(makeRelocation(0.6));
    expect(store.getState().position?.progress).toBe(0.6);
    state.setSelection(null);
    expect(store.getState().selection).toBeNull();
  });

  it('setUnresolvedHighlightIds は、位置不明の注釈の ID を置き換える', () => {
    const store = createReaderStore();
    const ids = ['highlight-1', 'highlight-2'] as AnnotationId[];

    store.getState().setUnresolvedHighlightIds(ids);
    expect(store.getState().unresolvedHighlightIds).toStrictEqual(ids);

    store.getState().setUnresolvedHighlightIds([]);
    expect(store.getState().unresolvedHighlightIds).toStrictEqual([]);
  });
});

describe('readerStore：パネル（同時に開くのは1つ）', () => {
  it('openPanel は、パネルを開く。別のパネルが開いていれば、置き換える', () => {
    const store = createReaderStore();

    store.getState().openPanel('toc');
    expect(store.getState().panel).toBe('toc');

    store.getState().openPanel('search');
    expect(store.getState().panel).toBe('search');

    store.getState().openPanel('search');
    expect(store.getState().panel).toBe('search');
  });

  it('closePanel は、パネルを閉じる。開いていなくても、例外にならない', () => {
    const store = createReaderStore();
    store.getState().openPanel('annotations');

    store.getState().closePanel();
    expect(store.getState().panel).toBeNull();

    store.getState().closePanel();
    expect(store.getState().panel).toBeNull();
  });

  it('togglePanel は、開いているパネルと同じなら閉じ、違うか、何も開いていなければ開く', () => {
    const store = createReaderStore();
    const { togglePanel } = store.getState();

    togglePanel('bookmarks');
    expect(store.getState().panel).toBe('bookmarks');

    togglePanel('settings');
    expect(store.getState().panel).toBe('settings');

    togglePanel('settings');
    expect(store.getState().panel).toBeNull();
  });
});

describe('readerStore：購読', () => {
  it('操作ごとに、購読している側へ1回ずつ知らせる。値が変わらない closePanel でも、知らせは出さない', () => {
    const store = createReaderStore();
    const listener = vi.fn();
    store.subscribe(listener);

    store.getState().setPosition(makeRelocation(0.1));
    store.getState().openPanel('toc');
    expect(listener).toHaveBeenCalledTimes(2);

    store.getState().closePanel();
    expect(listener).toHaveBeenCalledTimes(3);

    store.getState().closePanel();
    expect(listener).toHaveBeenCalledTimes(3);
  });
});
