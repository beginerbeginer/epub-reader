import { describe, expect, it } from 'vitest';
import {
  applyThemePreference,
  DARK_APPEARANCE_QUERY,
  type SystemAppearance,
} from '../../src/renderer/ui/theme.ts';
import type { Theme } from '../../src/shared/types/settings.ts';

// applyThemePreference：決めたテーマを `<html data-theme>` に入れ、設定が「システム」のときだけ、OS の外観の変化に
// 追従する（詳細設計§11.4）。DOM は使わず（単体試験は Node 環境）、使う部分だけの型に、作り物を渡す。

/** OS の外観の作り物。`change` を、試験が出す。通知の種類ごとに、聞き手を持つ（種類の書き間違いを見つけるため）。 */
class FakeAppearance implements SystemAppearance {
  matches: boolean;
  readonly #listeners = new Map<string, Set<() => void>>();

  constructor(matches: boolean) {
    this.matches = matches;
  }

  /** `change` を聞いている数。 */
  get listenerCount(): number {
    return this.#listeners.get('change')?.size ?? 0;
  }

  addEventListener(type: 'change', listener: () => void): void {
    const listeners = this.#listeners.get(type) ?? new Set<() => void>();
    listeners.add(listener);
    this.#listeners.set(type, listeners);
  }

  removeEventListener(type: 'change', listener: () => void): void {
    this.#listeners.get(type)?.delete(listener);
  }

  /** OS の外観が変わったことにする（`change` を聞いている人にだけ、届く）。 */
  change(matches: boolean): void {
    this.matches = matches;
    for (const listener of [...(this.#listeners.get('change') ?? [])]) {
      listener();
    }
  }
}

function makeRoot(): { dataset: DOMStringMap } {
  return { dataset: {} };
}

describe('applyThemePreference：最初のテーマ', () => {
  it('設定が「システム」で、OS の外観がダークなら、dark を入れる', () => {
    const root = makeRoot();

    applyThemePreference(root, 'system', new FakeAppearance(true));

    expect(root.dataset.theme).toBe('dark');
  });

  it('設定が「システム」で、OS の外観がダークでなければ、light を入れる', () => {
    const root = makeRoot();

    applyThemePreference(root, 'system', new FakeAppearance(false));

    expect(root.dataset.theme).toBe('light');
  });

  it.each<Theme>(['light', 'dark', 'sepia'])(
    '設定が %s のとき、OS の外観が何であっても、その値を入れる',
    (theme) => {
      for (const dark of [true, false]) {
        const root = makeRoot();

        applyThemePreference(root, theme, new FakeAppearance(dark));

        expect(root.dataset.theme).toBe(theme);
      }
    },
  );
});

describe('applyThemePreference：OS の外観が変わったとき', () => {
  it('設定が「システム」なら、変わるたびに、決め直す（何度でも）', () => {
    const root = makeRoot();
    const appearance = new FakeAppearance(false);
    applyThemePreference(root, 'system', appearance);

    appearance.change(true);
    expect(root.dataset.theme).toBe('dark');
    appearance.change(false);
    expect(root.dataset.theme).toBe('light');
    appearance.change(true);
    expect(root.dataset.theme).toBe('dark');
  });

  it.each<Theme>(['light', 'dark', 'sepia'])(
    '設定が %s なら、OS の外観が変わっても、変えない。変化を、聞きもしない',
    (theme) => {
      const root = makeRoot();
      const appearance = new FakeAppearance(false);
      applyThemePreference(root, theme, appearance);

      appearance.change(true);

      expect(root.dataset.theme).toBe(theme);
      expect(appearance.listenerCount).toBe(0);
    },
  );
});

describe('applyThemePreference：返す関数', () => {
  it('呼ぶと、聞くのをやめる。そのあと外観が変わっても、変えない', () => {
    const root = makeRoot();
    const appearance = new FakeAppearance(false);
    const stop = applyThemePreference(root, 'system', appearance);
    expect(appearance.listenerCount).toBe(1);

    stop();
    appearance.change(true);

    expect(appearance.listenerCount).toBe(0);
    expect(root.dataset.theme).toBe('light');
  });

  it('2回呼んでも、壊れない', () => {
    const appearance = new FakeAppearance(false);
    const stop = applyThemePreference(makeRoot(), 'system', appearance);

    stop();
    stop();

    expect(appearance.listenerCount).toBe(0);
  });

  it('聞かない設定でも、呼べる（何も起きない）', () => {
    const root = makeRoot();
    const stop = applyThemePreference(root, 'sepia', new FakeAppearance(true));

    stop();

    expect(root.dataset.theme).toBe('sepia');
  });

  it('設定を変えて、前の関数を呼んでから、つけ直すと、新しい設定で動く（設定画面の使い方）', () => {
    const root = makeRoot();
    const appearance = new FakeAppearance(false);
    const stopSystem = applyThemePreference(root, 'system', appearance);

    stopSystem();
    applyThemePreference(root, 'sepia', appearance);
    appearance.change(true);

    expect(root.dataset.theme).toBe('sepia');
    expect(appearance.listenerCount).toBe(0);
  });
});

describe('DARK_APPEARANCE_QUERY', () => {
  it('OS の外観がダークかを問う、メディアクエリ', () => {
    expect(DARK_APPEARANCE_QUERY).toBe('(prefers-color-scheme: dark)');
  });
});
