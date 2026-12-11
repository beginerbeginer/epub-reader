import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { moveSelection } from '../../src/renderer/domain/grid-navigation.ts';
import type { ArrowKey } from '../../src/renderer/domain/grid-navigation.ts';

// 矢印キーによる選択の移動の性質（詳細設計§11.8）。例の試験が見落とす、列の数・カードの数・番号の組み合わせを、乱数で探す。
// 正解の式は、実装とは別の書き方にする：実装は「番号の足し引き」、試験は「行と列」で考える。

const keyArb = fc.constantFrom<ArrowKey>('ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown');
const countArb = fc.integer({ min: 1, max: 60 });
const columnsArb = fc.integer({ min: 1, max: 20 });
// 範囲の外の番号（古い番号・見つからない -1）も、含める
const indexArb = fc.integer({ min: -5, max: 70 });

const clamp = (index: number, count: number): number => Math.min(Math.max(index, 0), count - 1);

describe('moveSelection の性質', () => {
  it('結果は、いつも 0〜カードの数 - 1 の整数', () => {
    fc.assert(
      fc.property(indexArb, keyArb, columnsArb, countArb, (index, key, columns, count) => {
        const next = moveSelection(index, key, columns, count);
        expect(Number.isInteger(next)).toBe(true);
        expect(next).toBeGreaterThanOrEqual(0);
        expect(next).toBeLessThanOrEqual(count - 1);
      }),
    );
  });

  it('右・左は、1 つずつ（端では動かない）', () => {
    fc.assert(
      fc.property(indexArb, columnsArb, countArb, (index, columns, count) => {
        const here = clamp(index, count);
        expect(moveSelection(index, 'ArrowRight', columns, count)).toBe(
          Math.min(here + 1, count - 1),
        );
        expect(moveSelection(index, 'ArrowLeft', columns, count)).toBe(Math.max(here - 1, 0));
      }),
    );
  });

  it('下は、後ろへだけ、上は、前へだけ動く。1 回の動きは、列の数以内', () => {
    fc.assert(
      fc.property(indexArb, columnsArb, countArb, (index, columns, count) => {
        const here = clamp(index, count);
        const down = moveSelection(index, 'ArrowDown', columns, count);
        const up = moveSelection(index, 'ArrowUp', columns, count);
        expect(down).toBeGreaterThanOrEqual(here);
        expect(down - here).toBeLessThanOrEqual(columns);
        expect(up).toBeLessThanOrEqual(here);
        expect(here - up).toBeLessThanOrEqual(columns);
      }),
    );
  });

  it('下は、行で考えた正解と一致する（同じ列があれば 1 行下、なければ最後のカード。すでに最後の行なら、動かない）', () => {
    fc.assert(
      fc.property(indexArb, columnsArb, countArb, (index, columns, count) => {
        const here = clamp(index, count);
        const lastRow = Math.floor((count - 1) / columns);
        const row = Math.floor(here / columns);
        const column = here % columns;
        let expected: number;
        if (row === lastRow) {
          expected = here;
        } else if ((row + 1) * columns + column <= count - 1) {
          expected = (row + 1) * columns + column;
        } else {
          expected = count - 1;
        }
        expect(moveSelection(index, 'ArrowDown', columns, count)).toBe(expected);
      }),
    );
  });

  it('上は、行で考えた正解と一致する（先頭の行なら動かない。そうでなければ、1 行上の同じ列）', () => {
    fc.assert(
      fc.property(indexArb, columnsArb, countArb, (index, columns, count) => {
        const here = clamp(index, count);
        const row = Math.floor(here / columns);
        const column = here % columns;
        const expected = row === 0 ? here : (row - 1) * columns + column;
        expect(moveSelection(index, 'ArrowUp', columns, count)).toBe(expected);
      }),
    );
  });

  it('1 行下へ動けたときは、上で、元に戻る', () => {
    fc.assert(
      fc.property(indexArb, columnsArb, countArb, (index, columns, count) => {
        const here = clamp(index, count);
        fc.pre(here + columns <= count - 1);
        const down = moveSelection(index, 'ArrowDown', columns, count);
        expect(down).toBe(here + columns);
        expect(moveSelection(down, 'ArrowUp', columns, count)).toBe(here);
      }),
    );
  });

  it('1 行に収まるとき（列の数が、カードの数以上）、下・上は、動かない', () => {
    fc.assert(
      fc.property(indexArb, countArb, fc.integer({ min: 0, max: 10 }), (index, count, extra) => {
        const columns = count + extra;
        const here = clamp(index, count);
        expect(moveSelection(index, 'ArrowDown', columns, count)).toBe(here);
        expect(moveSelection(index, 'ArrowUp', columns, count)).toBe(here);
      }),
    );
  });
});
