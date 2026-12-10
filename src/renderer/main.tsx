import { createRoot } from 'react-dom/client';
import { DEFAULT_SETTINGS } from '../shared/constants.ts';
import './styles/index.css';
import { applyThemePreference, DARK_APPEARANCE_QUERY } from './ui/theme.ts';

const container = document.getElementById('root');
if (container === null) {
  throw new Error('#root が見つからない');
}

// テーマを、描画の前に決める。設定のストアにつなぐのは M3-07（そのとき、設定の変更のたびに、前の返り値を呼んでから、
// つけ直す）。いまは、既定の設定（システム）で、アプリが生きている間、OS の外観を聞き続けるので、返り値は持たない。
applyThemePreference(
  document.documentElement,
  DEFAULT_SETTINGS.theme,
  window.matchMedia(DARK_APPEARANCE_QUERY),
);

createRoot(container).render(<h1 data-testid="hello">Hello</h1>);
