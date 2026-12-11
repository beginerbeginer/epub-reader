import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  FONT_SCALE_RANGE,
  LINE_HEIGHT_RANGE,
  MARGIN_RANGE,
  SCHEMA_VERSION,
} from '../../src/shared/constants.ts';
import type { ValidationError } from '../../src/shared/types/errors.ts';
import {
  FONT_FAMILIES,
  HORIZONTAL_FLOWS,
  parseSettings,
  THEMES,
} from '../../src/shared/types/settings.ts';

// 設定の、形の検証（詳細設計§4.4。M2-05a）。IPC の入力（settings:save。§6.4）が使う。
// 通ったときは、型の項目だけを写した、新しいオブジェクトを返す。範囲の外・刻みでない値は、丸めずに断る。

const MARKER = 'SECRET-MARKER-3c9d';
const STEP_NOISE = 1e-12; // 浮動小数点の誤差（許す）
const STEP_OFFSET = 1e-3; // 刻みからのずれ（断る）

const settingsWith = (changes: Record<string, unknown>): Record<string, unknown> => {
  const copy: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const [name, value] of Object.entries(changes)) {
    if (value === undefined) Reflect.deleteProperty(copy, name);
    else copy[name] = value;
  }
  return copy;
};

const errorOf = (value: unknown): ValidationError => {
  const result = parseSettings(value);
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error('通ってはいけない');
  return result.error;
};

/** 範囲の、刻みごとの値（最小から、最大まで） */
const stepsOf = (range: { min: number; max: number; step: number }): number[] => {
  const count = Math.round((range.max - range.min) / range.step);
  return Array.from({ length: count + 1 }, (_unused, index) => range.min + index * range.step);
};

describe('parseSettings', () => {
  it('既定の設定を、そのまま通し、返すのは、新しいオブジェクト', () => {
    const result = parseSettings(DEFAULT_SETTINGS);
    expect(result).toStrictEqual({ ok: true, value: DEFAULT_SETTINGS });
    if (result.ok) expect(result.value).not.toBe(DEFAULT_SETTINGS);
  });

  it('theme・fontFamily・horizontalFlow は、定められた値のどれでも通る', () => {
    for (const theme of ['system', ...THEMES]) {
      expect(parseSettings(settingsWith({ theme })).ok, theme).toBe(true);
    }
    for (const fontFamily of FONT_FAMILIES) {
      expect(parseSettings(settingsWith({ fontFamily })).ok, fontFamily).toBe(true);
    }
    for (const horizontalFlow of HORIZONTAL_FLOWS) {
      expect(parseSettings(settingsWith({ horizontalFlow })).ok, horizontalFlow).toBe(true);
    }
  });

  it('theme・fontFamily・horizontalFlow の規則違反（大文字、知らない値、数、null）は、項目の名前つきで、不正', () => {
    const invalid: Record<string, unknown[]> = {
      theme: ['Dark', 'auto', '', 1, null],
      fontFamily: ['serif', 'Mincho', '', 1, null],
      horizontalFlow: ['vertical', 'Paginated', '', 1, null],
    };
    for (const [field, values] of Object.entries(invalid)) {
      for (const value of values) {
        const error = errorOf(settingsWith({ [field]: value }));
        expect(error.detail.startsWith(`${field}:`), `${field}: ${error.detail}`).toBe(true);
      }
    }
  });

  it('fontScale は、範囲の両端と、すべての刻みが通り、浮動小数点の誤差は許す', () => {
    for (const fontScale of stepsOf(FONT_SCALE_RANGE)) {
      expect(parseSettings(settingsWith({ fontScale })).ok, String(fontScale)).toBe(true);
      // 誤差は、上へも、下へも、ずれうる
      expect(parseSettings(settingsWith({ fontScale: fontScale + STEP_NOISE })).ok).toBe(true);
      expect(parseSettings(settingsWith({ fontScale: fontScale - STEP_NOISE })).ok).toBe(true);
    }
    expect(stepsOf(FONT_SCALE_RANGE)[0]).toBe(FONT_SCALE_RANGE.min);
    expect(stepsOf(FONT_SCALE_RANGE).at(-1)).toBe(FONT_SCALE_RANGE.max);
  });

  it('lineHeight は、範囲の両端と、すべての刻みが通る（0.1 刻みの誤差を含む）', () => {
    for (const lineHeight of stepsOf(LINE_HEIGHT_RANGE)) {
      expect(parseSettings(settingsWith({ lineHeight })).ok, String(lineHeight)).toBe(true);
    }
    expect(parseSettings(settingsWith({ lineHeight: 1.7000000000000002 })).ok).toBe(true);
  });

  it('刻みから外れた値は、上へも下へも、不正（両端の、すぐ外側も）', () => {
    const ranges = [
      ['fontScale', FONT_SCALE_RANGE],
      ['lineHeight', LINE_HEIGHT_RANGE],
    ] as const;
    for (const [name, range] of ranges) {
      for (const step of stepsOf(range)) {
        for (const offset of [STEP_OFFSET, -STEP_OFFSET]) {
          const error = errorOf(settingsWith({ [name]: step + offset }));
          expect(error.detail.startsWith(`${name}:`), `${name}: ${String(step + offset)}`).toBe(
            true,
          );
        }
      }
    }
  });

  it('fontScale・lineHeight が、範囲の外、刻みでない、数でない（NaN・無限大・文字列・null）は、不正', () => {
    const invalid: Record<string, number | string | null>[] = [
      { fontScale: FONT_SCALE_RANGE.min - FONT_SCALE_RANGE.step },
      { fontScale: FONT_SCALE_RANGE.max + FONT_SCALE_RANGE.step },
      { fontScale: 1 + STEP_OFFSET },
      { fontScale: Number.NaN },
      { fontScale: Infinity },
      { fontScale: -Infinity },
      { fontScale: '1' },
      { fontScale: null },
      { lineHeight: LINE_HEIGHT_RANGE.min - LINE_HEIGHT_RANGE.step },
      { lineHeight: LINE_HEIGHT_RANGE.max + LINE_HEIGHT_RANGE.step },
      { lineHeight: 1.7 + STEP_OFFSET },
      { lineHeight: Number.NaN },
      { lineHeight: Infinity },
      { lineHeight: '1.7' },
      { lineHeight: null },
    ];
    for (const changes of invalid) {
      const [field] = Object.keys(changes);
      const error = errorOf(settingsWith(changes));
      expect(error.detail.startsWith(`${field ?? ''}:`), JSON.stringify(changes)).toBe(true);
    }
  });

  it('margin は、整数で範囲内（両端を含む）だけが通る', () => {
    for (const margin of stepsOf(MARGIN_RANGE)) {
      expect(parseSettings(settingsWith({ margin })).ok, String(margin)).toBe(true);
    }
    for (const margin of [-1, MARGIN_RANGE.max + 1, 2.5, 2 + STEP_NOISE, Number.NaN, '2', null]) {
      const error = errorOf(settingsWith({ margin }));
      expect(error.detail.startsWith('margin:'), String(margin)).toBe(true);
    }
  });

  it('schemaVersion は、いまの版だけが通る（小さい版、大きい版、小数、文字列は不正）', () => {
    expect(parseSettings(settingsWith({ schemaVersion: SCHEMA_VERSION })).ok).toBe(true);
    for (const schemaVersion of [
      0,
      SCHEMA_VERSION + 1,
      SCHEMA_VERSION + 0.5,
      String(SCHEMA_VERSION),
      null,
    ]) {
      const error = errorOf(settingsWith({ schemaVersion }));
      expect(error.detail.startsWith('schemaVersion:'), String(schemaVersion)).toBe(true);
    }
  });

  it('項目が欠けると、その項目の名前つきで、不正', () => {
    for (const field of Object.keys(DEFAULT_SETTINGS)) {
      const error = errorOf(settingsWith({ [field]: undefined }));
      expect(error.detail.startsWith(`${field}:`), field).toBe(true);
    }
  });

  it('オブジェクトでない入力は、不正', () => {
    for (const value of [null, undefined, [], 'settings', 1, true]) {
      expect(errorOf(value).code).toBe('VALIDATION');
    }
  });

  it('知らない項目と、__proto__ は、返す値に写らず、継承した項目は、ないものとして扱う', () => {
    const polluted: unknown = JSON.parse(
      `{"__proto__": {"polluted": true}, "extra": 1, ${JSON.stringify(DEFAULT_SETTINGS).slice(1)}`,
    );
    const result = parseSettings(polluted);
    expect(result).toStrictEqual({ ok: true, value: DEFAULT_SETTINGS });
    if (result.ok) {
      expect(Object.getPrototypeOf(result.value)).toBe(Object.prototype);
      expect(Reflect.get(result.value, 'polluted')).toBeUndefined();
      expect(Reflect.get(result.value, 'extra')).toBeUndefined();
    }
    expect(errorOf(Object.create(DEFAULT_SETTINGS) as unknown).code).toBe('VALIDATION');
  });

  it('不正の detail は、種類だけで、入力の値を含まない', () => {
    for (const field of [
      'theme',
      'fontFamily',
      'fontScale',
      'lineHeight',
      'margin',
      'horizontalFlow',
    ]) {
      expect(errorOf(settingsWith({ [field]: MARKER })).detail, field).not.toContain(MARKER);
    }
    const outOfRange = 123456789.125;
    expect(errorOf(settingsWith({ fontScale: outOfRange })).detail).not.toContain('123456789');
  });
});
