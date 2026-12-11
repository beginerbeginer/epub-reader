import { describe, expect, it } from 'vitest';
import { CFI_MAX_LENGTH } from '../../src/shared/constants.ts';
import type { ValidationError } from '../../src/shared/types/errors.ts';
import {
  HIGHLIGHT_COLORS,
  parseBookmark,
  parseHighlight,
  parseReadingPosition,
} from '../../src/shared/types/user-data.ts';

// 読書データの、形の検証（詳細設計§4.3。M2-05a）。IPC の入力（§6.4）と、userdata ファイルの検査（M2-10）が使う。
// 通ったときは、型の項目だけを写した、新しいオブジェクトを返す。不正は、どの項目かが分かる、入力の値を含まない ValidationError。

const CFI = 'epubcfi(/6/4!/4/2/1:0)';
const RANGE_CFI = 'epubcfi(/6/4!/4/2,/1:0,/1:12)';
const AT = '2026-12-11T09:30:00.000Z';
const LATER = '2026-12-11T10:00:00+09:00';
const ID_A = '3b241101-e2bb-4255-8caf-4136c566a962';
const ID_B = '9b2c6d7e-0f43-4a8f-bd1a-5c0f6a2e7d11';
const MARKER = 'SECRET-MARKER-7f3a';
const BEYOND_CFI = CFI_MAX_LENGTH + 1;

const POSITION = { cfi: CFI, progress: 0.5, chapterTitle: '第一章', updatedAt: AT };
const BOOKMARK = { id: ID_A, cfi: CFI, label: '', chapterTitle: null, createdAt: AT };
const HIGHLIGHT = {
  id: ID_B,
  cfi: RANGE_CFI,
  text: '吾輩は猫である。',
  color: 'yellow',
  note: '',
  chapterTitle: '一',
  createdAt: AT,
  updatedAt: LATER,
};

type Parse = (value: unknown) => { ok: boolean; error?: ValidationError; value?: unknown };

const errorOf = (parse: Parse, value: unknown): ValidationError => {
  const result = parse(value);
  expect(result.ok).toBe(false);
  if (result.error === undefined) throw new Error('エラーがない');
  return result.error;
};

/** 入力の 1 項目を、置き換える（`undefined` は、項目を取り除く） */
const withField = (base: object, name: string, value: unknown): Record<string, unknown> => {
  const copy: Record<string, unknown> = { ...base };
  if (value === undefined) Reflect.deleteProperty(copy, name);
  else copy[name] = value;
  return copy;
};

const NOT_OBJECTS: Record<string, unknown> = {
  null: null,
  undefined,
  配列: [],
  文字列: 'text',
  数値: 42,
  真偽値: true,
};

interface KindedFields {
  /** CFI を持つ項目 */
  readonly cfi: readonly string[];
  /** 日時を持つ項目 */
  readonly dates: readonly string[];
}
type ParserCase = readonly [name: string, parse: Parse, valid: object, fields: KindedFields];

// 3 つの検証関数を、同じ型（Parse）にそろえた表。共通の規則を、同じ試験で調べる
const PARSER_CASES: readonly ParserCase[] = [
  ['parseReadingPosition', parseReadingPosition, POSITION, { cfi: ['cfi'], dates: ['updatedAt'] }],
  ['parseBookmark', parseBookmark, BOOKMARK, { cfi: ['cfi'], dates: ['createdAt'] }],
  [
    'parseHighlight',
    parseHighlight,
    HIGHLIGHT,
    { cfi: ['cfi'], dates: ['createdAt', 'updatedAt'] },
  ],
];

describe.each(PARSER_CASES)('%s（共通の規則）', (_name, parse, valid, fields) => {
  it('正しい形を通し、返すのは、同じ中身の新しいオブジェクト', () => {
    const result = parse(valid);
    expect(result).toStrictEqual({ ok: true, value: valid });
    expect(result.value).not.toBe(valid);
  });

  it('オブジェクトでない入力（null・配列・文字列・数値・真偽値・undefined）は、不正', () => {
    for (const [name, value] of Object.entries(NOT_OBJECTS)) {
      expect(errorOf(parse, value).code, name).toBe('VALIDATION');
    }
  });

  it('項目を持つ配列は、オブジェクトとして扱わず、不正', () => {
    expect(errorOf(parse, Object.assign([], valid)).code).toBe('VALIDATION');
  });

  it('cfi の項目は、規則違反（長すぎる、形が違う、空）を、項目の名前つきで断る', () => {
    const tooLong = `epubcfi(/${'1'.repeat(BEYOND_CFI)})`;
    for (const field of fields.cfi) {
      for (const cfi of [tooLong, 'epubcfi', '/6/4', '']) {
        const error = errorOf(parse, withField(valid, field, cfi));
        expect(error.detail.startsWith(`${field}:`), `${field}: ${error.detail}`).toBe(true);
      }
    }
  });

  it('日時の項目は、タイムゾーンつきの日時だけが通り（ずれつきも）、形の違う文字列・存在しない日付は、不正', () => {
    for (const field of fields.dates) {
      for (const at of [AT, LATER]) {
        expect(parse(withField(valid, field, at)).ok, `${field}: ${at}`).toBe(true);
      }
      for (const at of ['2026-12-11', 'yesterday', '2026-13-01T00:00:00Z', '']) {
        const error = errorOf(parse, withField(valid, field, at));
        expect(error.detail.startsWith(`${field}:`), `${field}: ${error.detail}`).toBe(true);
      }
    }
  });

  it('項目が欠けると、その項目の名前つきで、不正', () => {
    for (const field of Object.keys(valid)) {
      const error = errorOf(parse, withField(valid, field, undefined));
      expect(error.code, field).toBe('VALIDATION');
      expect(error.detail.startsWith(`${field}:`), `${field}: ${error.detail}`).toBe(true);
    }
  });

  it('知らない項目と、__proto__ は、返す値に写らない', () => {
    const polluted: unknown = JSON.parse(
      `{"__proto__": {"polluted": true}, "extra": 1, ${JSON.stringify(valid).slice(1)}`,
    );
    const result = parse(polluted);
    expect(result).toStrictEqual({ ok: true, value: valid });
    const value = result.value as object;
    expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
    expect(Object.hasOwn(value, '__proto__')).toBe(false);
    expect(Reflect.get(value, 'polluted')).toBeUndefined();
    expect(Reflect.get(value, 'extra')).toBeUndefined();
  });

  it('継承した項目（プロトタイプの鎖の上）は、ないものとして扱う', () => {
    const inheriting = Object.create(valid) as unknown;
    expect(errorOf(parse, inheriting).code).toBe('VALIDATION');
  });

  it('不正の detail は、種類だけで、入力の値を含まない（項目の名前で始まる）', () => {
    for (const field of Object.keys(valid)) {
      // 目印を、そのまま入れる形と、配列に入れる形。自由な文字列の項目（label・text・note・chapterTitle）は、目印の文字列も、
      // 有効な値なので通る（長さの上限は、設計書にない）。配列は、どの項目でも不正なので、項目ごとに、必ず 1 回は断られる
      let refused = 0;
      for (const candidate of [MARKER, [MARKER]]) {
        const result = parse(withField(valid, field, candidate));
        if (result.ok || result.error === undefined) continue;
        refused += 1;
        expect(result.error.detail, field).not.toContain(MARKER);
        expect(result.error.detail.startsWith(`${field}:`), result.error.detail).toBe(true);
      }
      expect(refused, field).toBeGreaterThanOrEqual(1);
    }
  });
});

describe('parseReadingPosition', () => {
  it('chapterTitle が null、progress が両端（0 と 1）、日時のずれが +09:00 でも、通す', () => {
    for (const progress of [0, 1]) {
      const input = { ...POSITION, chapterTitle: null, progress, updatedAt: LATER };
      expect(parseReadingPosition(input)).toStrictEqual({ ok: true, value: input });
    }
  });

  it('progress が、範囲の外（負、1 を超える）・数でない（NaN・無限大・文字列・null）は、不正', () => {
    const invalidProgress = [-0.0001, 1.0001, 2, -1, Number.NaN, Infinity, -Infinity, '0.5', null];
    for (const progress of invalidProgress) {
      const error = errorOf(parseReadingPosition, withField(POSITION, 'progress', progress));
      expect(error.detail.startsWith('progress:'), String(progress)).toBe(true);
    }
  });

  it('chapterTitle が、文字列でも null でもないとき（数・オブジェクト・配列）は、不正', () => {
    for (const title of [1, {}, [], true]) {
      const error = errorOf(parseReadingPosition, withField(POSITION, 'chapterTitle', title));
      expect(error.detail.startsWith('chapterTitle:')).toBe(true);
    }
  });
});

describe('parseBookmark', () => {
  it('label が空でない文字列、chapterTitle が文字列でも、通す', () => {
    const input = { ...BOOKMARK, label: '続きはここから', chapterTitle: '第二章' };
    expect(parseBookmark(input)).toStrictEqual({ ok: true, value: input });
  });

  it('id が UUID v4 でない、label が文字列でないとき（数・null）は、不正', () => {
    for (const id of ['bookmark-1', ID_A.toUpperCase(), '', 42]) {
      const error = errorOf(parseBookmark, withField(BOOKMARK, 'id', id));
      expect(error.detail.startsWith('id:')).toBe(true);
    }
    for (const label of [1, null, {}]) {
      const error = errorOf(parseBookmark, withField(BOOKMARK, 'label', label));
      expect(error.detail.startsWith('label:')).toBe(true);
    }
  });
});

describe('parseHighlight', () => {
  it('色は 5 つすべてが通り、note と text が、空でも・長くても、通す', () => {
    expect(HIGHLIGHT_COLORS).toStrictEqual(['yellow', 'green', 'blue', 'pink', 'purple']);
    for (const color of HIGHLIGHT_COLORS) {
      const input = { ...HIGHLIGHT, color, note: 'メモ'.repeat(1000), text: '' };
      expect(parseHighlight(input)).toStrictEqual({ ok: true, value: input });
    }
  });

  it('色の規則違反（大文字、知らない色、数、null）は、不正', () => {
    for (const color of ['Yellow', 'red', '', 1, null]) {
      const error = errorOf(parseHighlight, withField(HIGHLIGHT, 'color', color));
      expect(error.detail.startsWith('color:')).toBe(true);
    }
  });

  it('text・note が文字列でない、id が UUID v4 でない、updatedAt が不正は、項目の名前つきで、不正', () => {
    for (const field of ['text', 'note']) {
      for (const value of [1, null, [], {}]) {
        const error = errorOf(parseHighlight, withField(HIGHLIGHT, field, value));
        expect(error.detail.startsWith(`${field}:`), field).toBe(true);
      }
    }
    expect(errorOf(parseHighlight, withField(HIGHLIGHT, 'id', 'h1')).detail).toMatch(/^id:/);
    expect(errorOf(parseHighlight, withField(HIGHLIGHT, 'updatedAt', 'x')).detail).toMatch(
      /^updatedAt:/,
    );
  });
});
