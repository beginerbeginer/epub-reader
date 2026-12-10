import type { Theme, ThemePreference } from '../../shared/types/settings.ts';

/**
 * 設定（ライト・ダーク・セピア・システム）と、OS の外観から、いま使うテーマを決める（UI設計書§4.4）。
 * 設定が「システム」のときは、OS の外観がダークならダーク、そうでなければライト。セピアは、利用者が選んだときだけ
 * 使うので、OS の外観からは決まらない。それ以外の設定は、OS の外観に関わらず、その値。
 *
 * あえてやらなかったこと：OS の外観を、ダークかどうかの2値より細かく扱うこと（高コントラストなど）。設計にない。
 * 要るようになったら、設計書を先に直す。
 */
export function resolveTheme(preference: ThemePreference, systemIsDark: boolean): Theme {
  if (preference === 'system') {
    return systemIsDark ? 'dark' : 'light';
  }
  return preference;
}
