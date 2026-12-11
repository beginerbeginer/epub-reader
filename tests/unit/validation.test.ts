import { describe, expect, it } from 'vitest';
import { err, ok } from '../../src/shared/result.ts';
import type { ValidationError } from '../../src/shared/types/errors.ts';
import { fieldOf, inField, invalid, isRecord, parseFields } from '../../src/shared/validation.ts';
import type { FieldParsers, FieldResult } from '../../src/shared/validation.ts';

// 検証の共通の部品（詳細設計§4.1・§6.4。M2-05a）。信頼できない入力を、項目ごとに検証して、型の項目だけを写した
// 新しいオブジェクトにする `parseFields` と、その土台。

interface Sample {
  first: number;
  second: string;
}

const MARKER = 'SECRET-MARKER-62b8';

const parseNumber = (value: unknown): FieldResult<number> =>
  typeof value === 'number' ? ok(value) : err(invalid('数でなければならない'));
const parseString = (value: unknown): FieldResult<string> =>
  typeof value === 'string' ? ok(value) : err(invalid('文字列でなければならない'));

const SAMPLE_PARSERS: FieldParsers<Sample> = { first: parseNumber, second: parseString };

const errorOf = (result: FieldResult<Sample>): ValidationError => {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error('通ってはいけない');
  return result.error;
};

describe('isRecord', () => {
  it('ふつうのオブジェクト（空、項目つき、プロトタイプのないもの）だけが真で、null・配列・数・文字列・真偽値・undefined は偽', () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord(Object.create(null))).toBe(true);
    for (const value of [null, [], [1], 42, 'text', true, undefined]) {
      expect(isRecord(value), String(value)).toBe(false);
    }
  });
});

describe('invalid・inField', () => {
  it('invalid は、VALIDATION と、渡した detail を持つ。inField は、場所を前に付け、種類は変えない', () => {
    expect(invalid('種類')).toStrictEqual({ code: 'VALIDATION', detail: '種類' });
    expect(inField('first', invalid('種類'))).toStrictEqual({
      code: 'VALIDATION',
      detail: 'first: 種類',
    });
    expect(inField('a', inField('b', invalid('c'))).detail).toBe('a: b: c');
  });
});

describe('fieldOf', () => {
  it('オブジェクト自身の項目は読み、継承した項目（プロトタイプの鎖の上）は、ないものとして扱う', () => {
    expect(fieldOf({ name: 1 }, 'name')).toBe(1);
    expect(fieldOf({ name: undefined }, 'name')).toBeUndefined();
    expect(fieldOf({}, 'name')).toBeUndefined();
    expect(fieldOf(Object.create({ name: 1 }) as Record<string, unknown>, 'name')).toBeUndefined();
    // Object.prototype の項目（toString など）も、ないものとして扱う
    expect(fieldOf({}, 'toString')).toBeUndefined();
  });

  it('JSON から来た __proto__ という名前の自分の項目は、値として読める（プロトタイプの書き換えにはならない）', () => {
    const parsed = JSON.parse('{"__proto__": 5}') as Record<string, unknown>;
    expect(fieldOf(parsed, '__proto__')).toBe(5);
  });
});

describe('parseFields', () => {
  it('正しい入力は、型の項目だけを持つ、新しいオブジェクトにして返す（項目の並びは、検証の並び）', () => {
    const input = { second: 'b', first: 1 };
    const result = parseFields<Sample>(input, 'Sample', SAMPLE_PARSERS);
    expect(result).toStrictEqual({ ok: true, value: { first: 1, second: 'b' } });
    if (result.ok) {
      expect(result.value).not.toBe(input);
      expect(Object.keys(result.value)).toStrictEqual(['first', 'second']);
    }
  });

  it('知らない項目と、自分の __proto__ の項目は写さず、プロトタイプは Object.prototype のまま', () => {
    const polluted: unknown = JSON.parse(
      '{"__proto__": {"polluted": true}, "extra": 1, "first": 1, "second": "b"}',
    );
    const result = parseFields<Sample>(polluted, 'Sample', SAMPLE_PARSERS);
    expect(result).toStrictEqual({ ok: true, value: { first: 1, second: 'b' } });
    if (result.ok) {
      expect(Object.getPrototypeOf(result.value)).toBe(Object.prototype);
      expect(Object.hasOwn(result.value, '__proto__')).toBe(false);
      expect(Reflect.get(result.value, 'extra')).toBeUndefined();
    }
  });

  it('オブジェクトでない入力（null・配列・文字列・数・真偽値・undefined・項目を持つ配列）は、型の名前つきで断る', () => {
    for (const value of [
      null,
      [],
      'text',
      42,
      true,
      undefined,
      Object.assign([], { first: 1, second: 'b' }),
    ]) {
      const error = errorOf(parseFields<Sample>(value, 'Sample', SAMPLE_PARSERS));
      expect(error.detail.startsWith('Sample '), String(value)).toBe(true);
    }
  });

  it('不正な項目は、その名前つきで断り、項目の検証の失敗の中身を、そのあとに続ける', () => {
    const error = errorOf(
      parseFields<Sample>({ first: 'x', second: 'b' }, 'Sample', SAMPLE_PARSERS),
    );
    expect(error).toStrictEqual({ code: 'VALIDATION', detail: 'first: 数でなければならない' });
    const missing = errorOf(parseFields<Sample>({ first: 1 }, 'Sample', SAMPLE_PARSERS));
    expect(missing.detail).toBe('second: 文字列でなければならない');
  });

  it('複数の項目が不正なときは、検証の並びの先頭を報告する（入力の項目の並びには、よらない）', () => {
    const bad = { second: 1, first: 'x' };
    expect(
      errorOf(parseFields<Sample>(bad, 'Sample', SAMPLE_PARSERS)).detail.startsWith('first:'),
    ).toBe(true);
    const reversed: FieldParsers<Sample> = { second: parseString, first: parseNumber };
    expect(errorOf(parseFields<Sample>(bad, 'Sample', reversed)).detail.startsWith('second:')).toBe(
      true,
    );
  });

  it('継承した項目は、ないものとして扱って断る', () => {
    const inheriting = Object.create({ first: 1, second: 'b' }) as unknown;
    expect(
      errorOf(parseFields<Sample>(inheriting, 'Sample', SAMPLE_PARSERS)).detail.startsWith(
        'first:',
      ),
    ).toBe(true);
  });

  it('断るときの detail に、入力の値を入れない', () => {
    const error = errorOf(
      parseFields<Sample>({ first: MARKER, second: MARKER }, 'Sample', SAMPLE_PARSERS),
    );
    expect(error.detail).not.toContain(MARKER);
    expect(errorOf(parseFields<Sample>(MARKER, 'Sample', SAMPLE_PARSERS)).detail).not.toContain(
      MARKER,
    );
  });
});
