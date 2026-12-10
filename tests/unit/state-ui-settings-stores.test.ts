import { describe, expect, it, vi } from 'vitest';
import { createSettingsStore } from '../../src/renderer/state/settings-store.ts';
import { createUiStore } from '../../src/renderer/state/ui-store.ts';
import { DEFAULT_SETTINGS } from '../../src/shared/constants.ts';
import { makeNotice } from './support/state-fixtures.ts';

// settingsStore・uiStore（詳細設計§11.3）。

describe('settingsStore', () => {
  it('初期値は、既定の設定（DEFAULT_SETTINGS の複製）と、ライトの外観', () => {
    const state = createSettingsStore().getState();

    expect(state.settings).toStrictEqual(DEFAULT_SETTINGS);
    expect(state.settings).not.toBe(DEFAULT_SETTINGS);
    expect(state.appearance).toBe('light');
  });

  it('作るときに、設定と外観を渡せる', () => {
    const settings = { ...DEFAULT_SETTINGS, theme: 'dark' as const, fontScale: 1.5 };

    const state = createSettingsStore({ settings, appearance: 'dark' }).getState();

    expect(state.settings).toBe(settings);
    expect(state.appearance).toBe('dark');
  });

  it('setSettings・setAppearance は、値を置き換える', () => {
    const store = createSettingsStore();
    const next = { ...DEFAULT_SETTINGS, theme: 'sepia' as const };

    store.getState().setSettings(next);
    store.getState().setAppearance('dark');

    expect(store.getState().settings).toBe(next);
    expect(store.getState().appearance).toBe('dark');
  });

  it('ストアの設定を書き換えても、既定の設定と、ほかのストアは、変わらない', () => {
    const first = createSettingsStore();
    const second = createSettingsStore();

    first.getState().setSettings({ ...DEFAULT_SETTINGS, fontScale: 2 });
    Object.assign(second.getState().settings, { fontScale: 1.25 });

    expect(DEFAULT_SETTINGS.fontScale).toBe(1);
    expect(createSettingsStore().getState().settings.fontScale).toBe(1);
    expect(first.getState().settings.fontScale).toBe(2);
  });
});

describe('uiStore：画面', () => {
  it('初期値は、蔵書の画面で、通知はなし', () => {
    const state = createUiStore().getState();

    expect(state.screen).toBe('library');
    expect(state.notices).toStrictEqual([]);
  });

  it('作るときに、最初の画面を渡せる。showScreen で切り替える', () => {
    const store = createUiStore({ screen: 'reader' });
    expect(store.getState().screen).toBe('reader');

    store.getState().showScreen('data');
    expect(store.getState().screen).toBe('data');

    store.getState().showScreen('library');
    expect(store.getState().screen).toBe('library');
  });
});

describe('uiStore：通知帯', () => {
  it('pushNotice は、末尾に足す（入れた順）', () => {
    const store = createUiStore();

    store.getState().pushNotice(makeNotice('a'));
    store.getState().pushNotice(makeNotice('b', { code: 'POSITION_RESTORE_FAILED' }));

    expect(store.getState().notices.map((notice) => [notice.id, notice.code])).toStrictEqual([
      ['a', 'IO'],
      ['b', 'POSITION_RESTORE_FAILED'],
    ]);
  });

  it('pushNotice は、同じ id があれば、同じ位置で置き換える（重ならない。順も変わらない）', () => {
    const store = createUiStore();
    store.getState().pushNotice(makeNotice('save-failed', { detail: '1回目' }));
    store.getState().pushNotice(makeNotice('other'));

    store.getState().pushNotice(makeNotice('save-failed', { detail: '2回目', retryable: true }));

    const notices = store.getState().notices;
    expect(notices.map((notice) => notice.id)).toStrictEqual(['save-failed', 'other']);
    expect(notices[0]).toStrictEqual(
      makeNotice('save-failed', { detail: '2回目', retryable: true }),
    );
  });

  it('dismissNotice は、その id の通知を消す。ほかは残る', () => {
    const store = createUiStore();
    store.getState().pushNotice(makeNotice('a'));
    store.getState().pushNotice(makeNotice('b'));
    store.getState().pushNotice(makeNotice('c'));

    store.getState().dismissNotice('b');

    expect(store.getState().notices.map((notice) => notice.id)).toStrictEqual(['a', 'c']);
  });

  it('dismissNotice は、id がなければ、何もしない（状態も、購読への知らせも、変わらない）', () => {
    const store = createUiStore();
    store.getState().pushNotice(makeNotice('a'));
    const before = store.getState();
    const listener = vi.fn();
    store.subscribe(listener);

    store.getState().dismissNotice('not-exist');

    expect(store.getState()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
  });

  it('通知は、渡した値のまま持つ。理由は、任意', () => {
    const store = createUiStore();
    const notice = makeNotice('a');

    store.getState().pushNotice(notice);

    expect(store.getState().notices[0]).toBe(notice);
    expect('detail' in notice).toBe(false);
  });
});
