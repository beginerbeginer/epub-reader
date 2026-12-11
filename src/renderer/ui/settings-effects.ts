import type { AppError } from '../../shared/types/errors.ts';
import type { ReaderService } from '../application/services/reader-service.ts';
import type { Stores } from '../state/stores.ts';
import { applyThemePreference } from './theme.ts';
import type { SystemAppearance } from './theme.ts';

// 設定の反映（詳細設計§11.2「設定のつなぎ」。M3-07b-1）：OS の外観を settingsStore に入れ、設定か外観が変わるたびに、
// `<html data-theme>` をつけ直し、エンジンへ設定を渡す。
//
// あえてやらなかったこと：
// - 変更を、まとめて（遅らせて）エンジンへ渡すこと。連続する変更（スライダーなど）の扱いは、設定の画面を作る M3-14 で、
//   必要なら足す。ここで遅らせると、試験が時間に頼る。
// - 設定のテーマが固定（ライト・ダーク・セピア）のとき、OS の外観が変わっても、エンジンへ渡す値が変わらないなら、
//   渡さないこと。渡す値を、ここでも組み立てて比べる仕事が増える。OS の外観が変わるのは、日に数回（日没の自動切り替え
//   など）で、同じ内容を当て直しても、位置は動かない（アダプタが戻す。§5.4）。
// - `applySettings` の失敗を握りつぶすこと、または例外にして投げること。画面の通知（`onFailure`）に渡す。
// - 起動時に、エンジンへ設定を渡すこと。本を開くときに、窓口（ReaderService）が渡す。

export interface SettingsEffectsDeps {
  stores: Pick<Stores, 'settings'>;
  readerService: Pick<ReaderService, 'applySettings'>;
  /** `<html>`。`data-theme` を入れる先。 */
  root: Pick<HTMLElement, 'dataset'>;
  /** `matchMedia(DARK_APPEARANCE_QUERY)`。 */
  appearance: SystemAppearance;
  /** `applySettings` の失敗の知らせ先。 */
  onFailure: (error: AppError) => void;
}

/** 始める。返す関数を呼ぶと、すべての購読をやめる（`<html data-theme>` は、そのまま残す）。 */
export function startSettingsEffects({
  stores,
  readerService,
  root,
  appearance,
  onFailure,
}: SettingsEffectsDeps): () => void {
  const store = stores.settings;
  const readAppearance = (): void => {
    store.getState().setAppearance(appearance.matches ? 'dark' : 'light');
  };

  // はじめの外観と、はじめのテーマ。購読の前に入れるので、エンジンへの受け渡しは起きない
  readAppearance();
  let stopTheme = applyThemePreference(root, store.getState().settings.theme, appearance);
  // OS の外観は、設定が「システム」でなくても聞く（エンジンへ渡す `RenderSettings` を、`appearance` から作るため）
  appearance.addEventListener('change', readAppearance);

  const unsubscribe = store.subscribe((state, previous) => {
    if (state.settings.theme !== previous.settings.theme) {
      stopTheme();
      stopTheme = applyThemePreference(root, state.settings.theme, appearance);
    }
    // zustand は、同じ値を入れ直しても通知する。値が変わっていなければ、エンジンへ渡さない
    if (state.settings === previous.settings && state.appearance === previous.appearance) return;
    void readerService.applySettings().then((result) => {
      if (!result.ok) onFailure(result.error);
    });
  });

  return () => {
    unsubscribe();
    appearance.removeEventListener('change', readAppearance);
    stopTheme();
  };
}
