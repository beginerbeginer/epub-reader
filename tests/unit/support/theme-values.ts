import type { Theme } from '../../../src/shared/types/settings.ts';

// UI設計書§4.1（色の変数）・§4.2（ハイライトの色）の表を、そのまま写したもの。色の値の「正」は、設計書。
// tokens.css が、これと食い違えば、試験が失敗する。値は、大文字の `#RRGGBB`。
// 単体試験（tokens.css を読む）と、UI試験（実際の画面の計算済みスタイルを読む）の、両方が使う。

export const THEMES: readonly Theme[] = ['light', 'dark', 'sepia'];

export const COLOR_NAMES = [
  'bg',
  'surface',
  'text',
  'text-sub',
  'accent',
  'danger',
  'border',
] as const;
export type ColorName = (typeof COLOR_NAMES)[number];

export const HIGHLIGHT_NAMES = ['yellow', 'green', 'blue', 'pink', 'purple'] as const;
export type HighlightName = (typeof HIGHLIGHT_NAMES)[number];

export const THEME_COLORS: Readonly<Record<Theme, Readonly<Record<ColorName, string>>>> = {
  light: {
    bg: '#FFFFFF',
    surface: '#F6F8FA',
    text: '#1F2328',
    'text-sub': '#57606A',
    accent: '#0B5CAD',
    danger: '#B3261E',
    border: '#7D8590',
  },
  dark: {
    bg: '#1E1F22',
    surface: '#2A2C30',
    text: '#E6E6E6',
    'text-sub': '#A9ADB4',
    accent: '#7AB7FF',
    danger: '#FF8A80',
    border: '#7A808A',
  },
  sepia: {
    bg: '#F4ECD8',
    surface: '#EADFC6',
    text: '#3B2F20',
    'text-sub': '#6B5A44',
    accent: '#8A4B12',
    danger: '#A0281C',
    border: '#857559',
  },
};

export const THEME_HIGHLIGHTS: Readonly<Record<Theme, Readonly<Record<HighlightName, string>>>> = {
  light: {
    yellow: '#FFF3B0',
    green: '#D3F2D6',
    blue: '#D6E8FF',
    pink: '#FFDCE8',
    purple: '#E9DDFF',
  },
  dark: {
    yellow: '#5A4A00',
    green: '#1F4A2A',
    blue: '#1C3A66',
    pink: '#5C2338',
    purple: '#3F2D66',
  },
  sepia: {
    yellow: '#F2DC8C',
    green: '#CFE3B8',
    blue: '#C9DBEA',
    pink: '#F0CFCF',
    purple: '#DCCFEA',
  },
};

/** テーマごとの `color-scheme`（UI設計書§4.1）。ライト・セピアは `light`、ダークは `dark`。 */
export const COLOR_SCHEME: Readonly<Record<Theme, 'light' | 'dark'>> = {
  light: 'light',
  dark: 'dark',
  sepia: 'light',
};

export function colorVariable(name: ColorName): string {
  return `--color-${name}`;
}

export function highlightVariable(name: HighlightName): string {
  return `--color-highlight-${name}`;
}
