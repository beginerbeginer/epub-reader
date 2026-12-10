// 設定の型（詳細設計§4.4）。範囲は定数（`FONT_SCALE_RANGE` など。§13）。
export type Theme = 'light' | 'dark' | 'sepia';
export type ThemePreference = Theme | 'system';
/** book は、本の指定に従う。 */
export type FontFamily = 'mincho' | 'gothic' | 'book';
export type HorizontalFlow = 'paginated' | 'scrolled';

export interface Settings {
  schemaVersion: number;
  /** 既定 'system'。 */
  theme: ThemePreference;
  /** 既定 'book'。 */
  fontFamily: FontFamily;
  /** 既定 1.0。 */
  fontScale: number;
  /** 既定 1.7。 */
  lineHeight: number;
  /** 既定 2（段階値）。 */
  margin: number;
  /** 既定 'paginated'。横書きにだけ効く。 */
  horizontalFlow: HorizontalFlow;
}
