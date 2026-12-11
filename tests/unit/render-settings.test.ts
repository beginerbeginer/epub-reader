import { describe, expect, it } from 'vitest';
import { toRenderSettings } from '../../src/renderer/application/render-settings.ts';
import { DEFAULT_SETTINGS } from '../../src/shared/constants.ts';
import type { Settings, Theme, ThemePreference } from '../../src/shared/types/settings.ts';

// 設定から、エンジンへ渡す設定を作る（詳細設計§11.2「設定のつなぎ」。M3-07b-1）。

/** 項目ごとに、既定値と違う値にする（取り違えを見つけるため）。 */
const CUSTOM: Settings = {
  ...DEFAULT_SETTINGS,
  theme: 'sepia',
  fontFamily: 'mincho',
  fontScale: 1.4,
  lineHeight: 2,
  margin: 4,
  horizontalFlow: 'scrolled',
};

describe('toRenderSettings：項目の写し', () => {
  it('文字・行間・余白は、そのまま。表示方式は、horizontalFlow の値。余計な項目（schemaVersion など）は渡さない', () => {
    expect(toRenderSettings(CUSTOM, false)).toStrictEqual({
      theme: 'sepia',
      fontFamily: 'mincho',
      fontScale: 1.4,
      lineHeight: 2,
      margin: 4,
      flow: 'scrolled',
    });
  });

  it('既定の設定では、既定の見た目になる（システム・本の指定・倍率1・行間1.7・余白2・ページ送り）', () => {
    expect(toRenderSettings(DEFAULT_SETTINGS, false)).toStrictEqual({
      theme: 'light',
      fontFamily: 'book',
      fontScale: 1,
      lineHeight: 1.7,
      margin: 2,
      flow: 'paginated',
    });
  });

  it('設定の値を書き換えない。返す値は、別のオブジェクト', () => {
    const settings = { ...CUSTOM };

    const result = toRenderSettings(settings, true);

    expect(settings).toStrictEqual(CUSTOM);
    expect(result).not.toBe(settings);
  });
});

describe('toRenderSettings：テーマ', () => {
  const explicit: Theme[] = ['light', 'dark', 'sepia'];

  it.each(explicit.flatMap((theme) => [[theme, true] as const, [theme, false] as const]))(
    '設定が %s なら、OS の外観がダークか（%s）に関わらず、そのテーマ',
    (theme, systemIsDark) => {
      expect(toRenderSettings({ ...CUSTOM, theme }, systemIsDark).theme).toBe(theme);
    },
  );

  it.each<[boolean, Theme]>([
    [true, 'dark'],
    [false, 'light'],
  ])('設定が system なら、OS の外観がダークか（%s）で、%s になる', (systemIsDark, expected) => {
    const theme: ThemePreference = 'system';

    expect(toRenderSettings({ ...CUSTOM, theme }, systemIsDark).theme).toBe(expected);
  });
});
