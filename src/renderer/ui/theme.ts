import type { ThemePreference } from '../../shared/types/settings.ts';
import { resolveTheme } from '../domain/theme.ts';

/** OS の外観がダークかを問う、メディアクエリ。 */
export const DARK_APPEARANCE_QUERY = '(prefers-color-scheme: dark)';

/**
 * OS の外観（`MediaQueryList`）のうち、使う部分だけ。実物の `MediaQueryList` を、そのまま渡せる。
 *
 * あえてやらなかったこと：`MediaQueryList` そのままの型にすること。単体試験は Node 環境で動き、DOM を置かない
 * （vitest.config.ts）ので、作り物を渡すのに、型の読み替え（`as`）が要る。
 */
export interface SystemAppearance {
  readonly matches: boolean;
  addEventListener(type: 'change', listener: () => void): void;
  removeEventListener(type: 'change', listener: () => void): void;
}

const NO_OP = (): void => undefined;

/**
 * 設定からテーマを決めて、`<html data-theme>` に入れる（詳細設計§11.4）。
 * 設定が「システム」のときだけ、OS の外観の変化を聞き続け、変わるたびに決め直す（UI設計書§4.4）。
 * 返す関数を呼ぶと、聞くのをやめる。設定を変えるときは、前の関数を呼んでから、つけ直す。
 *
 * あえてやらなかったこと：
 * - 設定がライト・ダーク・セピアのときも、変化を聞いて、読み捨てること。聞く必要がないものを、聞き続ける。
 * - 変化の通知（`MediaQueryListEvent`）の `matches` を読むこと。呼ぶたびに `appearance.matches` を読めば、
 *   通知の形に頼らず、いまの外観が決まる。
 */
export function applyThemePreference(
  root: Pick<HTMLElement, 'dataset'>,
  preference: ThemePreference,
  appearance: SystemAppearance,
): () => void {
  const apply = (): void => {
    root.dataset.theme = resolveTheme(preference, appearance.matches);
  };
  apply();
  if (preference !== 'system') {
    return NO_OP;
  }
  appearance.addEventListener('change', apply);
  return () => {
    appearance.removeEventListener('change', apply);
  };
}
