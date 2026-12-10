// settingsStore（詳細設計§11.3）：設定と、OS の外観（ライト・ダーク）。
// 設定の保存は、設定画面と SettingsService の仕事。ここは、画面に見せる値だけを持つ。
import { createStore } from 'zustand/vanilla';
import type { StoreApi } from 'zustand/vanilla';
import { DEFAULT_SETTINGS } from '../../shared/constants.ts';
import type { Settings } from '../../shared/types/settings.ts';

/** OS の外観（`prefers-color-scheme`）。テーマが `system` のとき、これで色を決める。 */
export type Appearance = 'light' | 'dark';

export interface SettingsState {
  settings: Settings;
  appearance: Appearance;

  setSettings: (settings: Settings) => void;
  setAppearance: (appearance: Appearance) => void;
}

export interface SettingsStoreInitial {
  settings?: Settings;
  appearance?: Appearance;
}

export function createSettingsStore(initial: SettingsStoreInitial = {}): StoreApi<SettingsState> {
  return createStore<SettingsState>()((set) => ({
    // 既定の設定は、複製して持つ。共有している値を、ここから書き換えられないようにする
    settings: initial.settings ?? { ...DEFAULT_SETTINGS },
    appearance: initial.appearance ?? 'light',
    setSettings: (settings) => {
      set({ settings });
    },
    setAppearance: (appearance) => {
      set({ appearance });
    },
  }));
}
