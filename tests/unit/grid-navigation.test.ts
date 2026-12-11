import { describe, expect, it } from 'vitest';
import { isArrowKey, moveSelection } from '../../src/renderer/domain/grid-navigation.ts';

// 蔵書のカードの並びでの、矢印キーによる選択の移動（詳細設計§11.8）。
// 7 枚を 3 列に並べた形を、基本にする（最後の行が短い）：
//   行 0：[0] [1] [2]
//   行 1：[3] [4] [5]
//   行 2：[6]
const COLUMNS = 3;
const COUNT = 7;
const LAST = COUNT - 1;

describe('isArrowKey', () => {
  it('4 つの矢印キーだけが、真', () => {
    expect(isArrowKey('ArrowLeft')).toBe(true);
    expect(isArrowKey('ArrowRight')).toBe(true);
    expect(isArrowKey('ArrowUp')).toBe(true);
    expect(isArrowKey('ArrowDown')).toBe(true);
  });

  it('ほかのキー・空・大文字小文字の違いは、偽', () => {
    expect(isArrowKey('Enter')).toBe(false);
    expect(isArrowKey('Home')).toBe(false);
    expect(isArrowKey('a')).toBe(false);
    expect(isArrowKey('')).toBe(false);
    expect(isArrowKey('arrowleft')).toBe(false);
    expect(isArrowKey('Left')).toBe(false);
  });

  it('「Arrow」で始まるだけの文字は、偽（前方一致で決めない）', () => {
    expect(isArrowKey('Arrow')).toBe(false);
    expect(isArrowKey('ArrowUpLeft')).toBe(false);
    expect(isArrowKey('ArrowLeftt')).toBe(false);
  });
});

describe('moveSelection：右・左', () => {
  it('右は、1 つ後ろ。行の終わりからは、次の行の先頭へ進む', () => {
    expect(moveSelection(0, 'ArrowRight', COLUMNS, COUNT)).toBe(1);
    expect(moveSelection(1, 'ArrowRight', COLUMNS, COUNT)).toBe(2);
    expect(moveSelection(2, 'ArrowRight', COLUMNS, COUNT)).toBe(3);
  });

  it('右は、最後のカードでは、動かない', () => {
    expect(moveSelection(LAST, 'ArrowRight', COLUMNS, COUNT)).toBe(LAST);
  });

  it('左は、1 つ前。行の先頭からは、前の行の終わりへ戻る', () => {
    expect(moveSelection(2, 'ArrowLeft', COLUMNS, COUNT)).toBe(1);
    expect(moveSelection(3, 'ArrowLeft', COLUMNS, COUNT)).toBe(2);
    expect(moveSelection(LAST, 'ArrowLeft', COLUMNS, COUNT)).toBe(LAST - 1);
  });

  it('左は、先頭のカードでは、動かない', () => {
    expect(moveSelection(0, 'ArrowLeft', COLUMNS, COUNT)).toBe(0);
  });
});

describe('moveSelection：下・上', () => {
  it('下は、1 行下の、同じ列', () => {
    expect(moveSelection(0, 'ArrowDown', COLUMNS, COUNT)).toBe(3);
    expect(moveSelection(1, 'ArrowDown', COLUMNS, COUNT)).toBe(4);
    expect(moveSelection(2, 'ArrowDown', COLUMNS, COUNT)).toBe(5);
    expect(moveSelection(3, 'ArrowDown', COLUMNS, COUNT)).toBe(6);
  });

  it('下は、最後の行が短くて、同じ列のカードがないとき、最後のカードで止まる', () => {
    expect(moveSelection(4, 'ArrowDown', COLUMNS, COUNT)).toBe(LAST);
    expect(moveSelection(5, 'ArrowDown', COLUMNS, COUNT)).toBe(LAST);
  });

  it('下は、すでに最後の行にいるときは、動かない', () => {
    expect(moveSelection(LAST, 'ArrowDown', COLUMNS, COUNT)).toBe(LAST);
    // 最後の行が、そろっているとき（6 枚を 3 列：行 1 が最後）
    expect(moveSelection(3, 'ArrowDown', COLUMNS, 6)).toBe(3);
    expect(moveSelection(5, 'ArrowDown', COLUMNS, 6)).toBe(5);
  });

  it('上は、1 行上の、同じ列', () => {
    expect(moveSelection(3, 'ArrowUp', COLUMNS, COUNT)).toBe(0);
    expect(moveSelection(4, 'ArrowUp', COLUMNS, COUNT)).toBe(1);
    expect(moveSelection(LAST, 'ArrowUp', COLUMNS, COUNT)).toBe(3);
  });

  it('上は、先頭の行では、動かない', () => {
    expect(moveSelection(0, 'ArrowUp', COLUMNS, COUNT)).toBe(0);
    expect(moveSelection(1, 'ArrowUp', COLUMNS, COUNT)).toBe(1);
    expect(moveSelection(2, 'ArrowUp', COLUMNS, COUNT)).toBe(2);
  });

  it('1 行に収まるとき（列の数が、カードの数以上）、下・上は動かない', () => {
    expect(moveSelection(1, 'ArrowDown', 5, 3)).toBe(1);
    expect(moveSelection(1, 'ArrowUp', 5, 3)).toBe(1);
    expect(moveSelection(2, 'ArrowDown', 3, 3)).toBe(2);
  });

  it('1 列のとき、下・上は、右・左と同じ動き', () => {
    expect(moveSelection(0, 'ArrowDown', 1, 3)).toBe(1);
    expect(moveSelection(1, 'ArrowDown', 1, 3)).toBe(2);
    expect(moveSelection(2, 'ArrowDown', 1, 3)).toBe(2);
    expect(moveSelection(2, 'ArrowUp', 1, 3)).toBe(1);
    expect(moveSelection(0, 'ArrowUp', 1, 3)).toBe(0);
  });
});

describe('moveSelection：カードの数と、番号の範囲', () => {
  it('カードが 0 枚なら、どのキーでも 0', () => {
    expect(moveSelection(0, 'ArrowRight', COLUMNS, 0)).toBe(0);
    expect(moveSelection(0, 'ArrowLeft', COLUMNS, 0)).toBe(0);
    expect(moveSelection(0, 'ArrowDown', COLUMNS, 0)).toBe(0);
    expect(moveSelection(0, 'ArrowUp', COLUMNS, 0)).toBe(0);
    expect(moveSelection(5, 'ArrowRight', COLUMNS, 0)).toBe(0);
    expect(moveSelection(0, 'ArrowRight', COLUMNS, -2)).toBe(0);
  });

  it('カードが 1 枚なら、どのキーでも動かない', () => {
    expect(moveSelection(0, 'ArrowRight', COLUMNS, 1)).toBe(0);
    expect(moveSelection(0, 'ArrowLeft', COLUMNS, 1)).toBe(0);
    expect(moveSelection(0, 'ArrowDown', COLUMNS, 1)).toBe(0);
    expect(moveSelection(0, 'ArrowUp', COLUMNS, 1)).toBe(0);
  });

  it('選んでいた番号が、範囲の外（本が消えたあとの古い番号、見つからない -1）なら、収めてから動く', () => {
    expect(moveSelection(99, 'ArrowLeft', COLUMNS, COUNT)).toBe(LAST - 1);
    expect(moveSelection(99, 'ArrowRight', COLUMNS, COUNT)).toBe(LAST);
    expect(moveSelection(99, 'ArrowUp', COLUMNS, COUNT)).toBe(3);
    expect(moveSelection(99, 'ArrowDown', COLUMNS, COUNT)).toBe(LAST);
    expect(moveSelection(-1, 'ArrowRight', COLUMNS, COUNT)).toBe(1);
    expect(moveSelection(-1, 'ArrowLeft', COLUMNS, COUNT)).toBe(0);
    expect(moveSelection(-1, 'ArrowDown', COLUMNS, COUNT)).toBe(3);
  });

  it('1 行のカードの数が、0・負・NaN・無限大なら、1 として動く（計算済みのスタイルの読み違いで、動きが壊れない）', () => {
    expect(moveSelection(1, 'ArrowDown', 0, 4)).toBe(2);
    expect(moveSelection(2, 'ArrowUp', -3, 4)).toBe(1);
    expect(moveSelection(1, 'ArrowDown', Number.NaN, 4)).toBe(2);
    expect(moveSelection(1, 'ArrowDown', Number.POSITIVE_INFINITY, 4)).toBe(2);
  });

  it('1 行のカードの数が、小数なら、切り捨てる', () => {
    expect(moveSelection(0, 'ArrowDown', 2.9, 6)).toBe(2);
    expect(moveSelection(5, 'ArrowUp', 2.9, 6)).toBe(3);
  });
});
