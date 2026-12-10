import { describe, expect, it } from 'vitest';
import { resolveTheme } from '../../src/renderer/domain/theme.ts';
import type { Theme } from '../../src/shared/types/settings.ts';

// resolveTheme：設定（ライト・ダーク・セピア・システム）と、OS の外観から、使うテーマを決める（UI設計書§4.4）。

describe('resolveTheme', () => {
  it('設定が「システム」で、OS の外観がダークなら、ダーク', () => {
    expect(resolveTheme('system', true)).toBe('dark');
  });

  it('設定が「システム」で、OS の外観がダークでなければ、ライト（セピアにはならない）', () => {
    expect(resolveTheme('system', false)).toBe('light');
  });

  it.each<Theme>(['light', 'dark', 'sepia'])(
    '設定が %s のとき、OS の外観が何であっても、その値',
    (theme) => {
      expect(resolveTheme(theme, true)).toBe(theme);
      expect(resolveTheme(theme, false)).toBe(theme);
    },
  );
});
