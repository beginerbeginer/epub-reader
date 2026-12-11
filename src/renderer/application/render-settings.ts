import type { Settings } from '../../shared/types/settings.ts';
import { resolveTheme } from '../domain/theme.ts';
import type { RenderSettings } from './ports/reader-engine.ts';

// 設定から、エンジンへ渡す設定を作る（詳細設計§11.2「設定のつなぎ」。M3-07b-1）。
//
// あえてやらなかったこと：
// - 「OS の外観」を、ストアの型（`Appearance`）で受けること。`application` は `state` を import できない（D-02）。
//   ダークかどうかの真偽値で受ける。
// - `...settings` で広げて、そのまま渡すこと。`schemaVersion` など、エンジンが使わない項目まで渡り、エンジンの契約が、
//   設定の保存形式に引きずられる。

export function toRenderSettings(settings: Settings, systemIsDark: boolean): RenderSettings {
  return {
    theme: resolveTheme(settings.theme, systemIsDark),
    fontFamily: settings.fontFamily,
    fontScale: settings.fontScale,
    lineHeight: settings.lineHeight,
    margin: settings.margin,
    flow: settings.horizontalFlow,
  };
}
