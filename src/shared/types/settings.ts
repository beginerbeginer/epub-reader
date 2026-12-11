import { FONT_SCALE_RANGE, LINE_HEIGHT_RANGE, MARGIN_RANGE, SCHEMA_VERSION } from '../constants.ts';
import { err, ok } from '../result.ts';
import { invalid, parseFields } from '../validation.ts';
import type { FieldResult } from '../validation.ts';
// 設定の型（詳細設計§4.4）。範囲は定数（`FONT_SCALE_RANGE` など。§13）。
export const THEMES = ['light', 'dark', 'sepia'] as const;
export type Theme = (typeof THEMES)[number];
export type ThemePreference = Theme | 'system';
/** book は、本の指定に従う。 */
export const FONT_FAMILIES = ['mincho', 'gothic', 'book'] as const;
export type FontFamily = (typeof FONT_FAMILIES)[number];
export const HORIZONTAL_FLOWS = ['paginated', 'scrolled'] as const;
export type HorizontalFlow = (typeof HORIZONTAL_FLOWS)[number];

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

// 形の検証（詳細設計§4.4。M2-05a）。IPC の入力（settings:save。§6.4）が使う。通ったときは、型の項目だけを写した、新しい
// オブジェクトを返す（知らない項目と `__proto__` は、写さない）。範囲の外・刻みでない値は、丸めずに断る：画面は、決まった
// 刻みで作った値だけを送る。失敗の `detail` は、どの項目が、どう不正かの種類だけ（入力の値は入れない）。
//
// あえてやらなかったこと：範囲の外の値を、範囲の端に丸めて通すこと（画面の不具合を、黙って直して、気づけなくなる）。
// ファイルを読むときの、古い版・壊れた項目の扱い（M2-10。ここは、画面から届く、いまの版の設定だけを見る）。

// 刻みの判定で許す、浮動小数点の誤差（刻みを 1 とした長さ）。足し算で作った値は、誤差を持つ：1.2 から 0.1 ずつ足すと、
// 最大の 2.4 は 2.4000000000000004 になる。範囲の端も、同じ誤差を許す（許さないと、最大の行間が保存できない）。
const STEP_TOLERANCE = 1e-9;

interface Range {
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

function parseOneOf<T extends string>(value: unknown, allowed: readonly T[]): FieldResult<T> {
  const found = allowed.find((candidate) => candidate === value);
  if (found === undefined) return err(invalid(`${allowed.join('・')} のどれかでなければならない`));
  return ok(found);
}

/**
 * 最小値から、刻みの整数倍で、最大値までの値だけを通す。「最小から何刻み目か」で、範囲と刻みを同時に見る：
 * 範囲を、数の大小で比べると、最大の端の誤差（2.4000000000000004 > 2.4）で、正しい値を断ってしまう。
 */
function parseOnStep(value: unknown, range: Range): FieldResult<number> {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return err(invalid('有限の数でなければならない'));
  }
  const position = (value - range.min) / range.step;
  const index = Math.round(position);
  const lastIndex = Math.round((range.max - range.min) / range.step);
  if (index < 0 || index > lastIndex) {
    return err(invalid(`${String(range.min)} 以上 ${String(range.max)} 以下でなければならない`));
  }
  if (Math.abs(position - index) >= STEP_TOLERANCE) {
    return err(invalid(`${String(range.step)} 刻みの値でなければならない`));
  }
  return ok(value);
}

/** 余白は、段階値（整数）。 */
function parseMargin(value: unknown): FieldResult<number> {
  // `Number.isInteger` は、数でない値にも、false を返す（型の判定を足さなくてよい）
  if (!Number.isInteger(value)) return err(invalid('整数でなければならない'));
  return parseOnStep(value, MARGIN_RANGE);
}

function parseSchemaVersion(value: unknown): FieldResult<number> {
  if (value !== SCHEMA_VERSION) return err(invalid(`${String(SCHEMA_VERSION)} でなければならない`));
  return ok(SCHEMA_VERSION);
}

/** 設定の形を検証する。 */
export function parseSettings(value: unknown): FieldResult<Settings> {
  return parseFields<Settings>(value, 'Settings', {
    schemaVersion: parseSchemaVersion,
    theme: (theme) => parseOneOf<ThemePreference>(theme, ['system', ...THEMES]),
    fontFamily: (fontFamily) => parseOneOf<FontFamily>(fontFamily, FONT_FAMILIES),
    fontScale: (fontScale) => parseOnStep(fontScale, FONT_SCALE_RANGE),
    lineHeight: (lineHeight) => parseOnStep(lineHeight, LINE_HEIGHT_RANGE),
    margin: parseMargin,
    horizontalFlow: (flow) => parseOneOf<HorizontalFlow>(flow, HORIZONTAL_FLOWS),
  });
}
