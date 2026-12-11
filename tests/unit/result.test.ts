import { describe, expect, it } from 'vitest';
import { err, ok } from '../../src/shared/result.ts';
import type { Result } from '../../src/shared/result.ts';

// Result は、例外の代わりに、成功と失敗を値で返す（詳細設計§5.1）。
// ここでは、作る関数 ok・err の形と、判定（`ok` の項目）で型が絞れることを確かめる。
describe('Result', () => {
  it('ok は、成功の印と値を持つ', () => {
    expect(ok(42)).toStrictEqual({ ok: true, value: 42 });
  });

  it('err は、失敗の印とエラーを持つ', () => {
    expect(err('IO')).toStrictEqual({ ok: false, error: 'IO' });
  });

  it('値のない成功（ok(undefined)）も、value の項目を持つ', () => {
    // toStrictEqual は、undefined の項目があるかないかも区別する。IPC の往復で、項目の有無が変わらないようにするため
    expect(ok(undefined)).toStrictEqual({ ok: true, value: undefined });
  });

  it('判定の中で、値かエラーのどちらかに型が絞れる', () => {
    const describeResult = (result: Result<number, string>): string =>
      result.ok ? `値は${String(result.value)}` : `エラーは${result.error}`;

    expect(describeResult(ok(1))).toBe('値は1');
    expect(describeResult(err('x'))).toBe('エラーはx');
  });
});
