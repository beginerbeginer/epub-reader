import { describe, expect, it } from 'vitest';
import {
  turnWouldJam,
  type TurnGuardRenderer,
} from '../../src/renderer/adapters/foliate/turn-guard.ts';
import type { FoliateSection } from '../../src/renderer/adapters/foliate/foliate-types.ts';
import { SCROLL_END_TOLERANCE_PX } from '../../src/shared/constants.ts';

// アダプタ（#107）の判定：スクロール表示で、本の端の頁めくりを、foliate-js へ渡すと、例外が出て、移動の排他が戻らなくなる。
// 渡さない呼び出しを見分ける関数（turn-guard.ts）を、作り物の描画部で確かめる。DOM も foliate-js も使わない。
// foliate-js を動かす確認は、エンジン契約試験（tests/engine/foliate-engine-book-ends.spec.ts）が受け持つ。
// ここだけが受け持つのは、合成本に無い形（本の流れに入らない章 `linear="no"` が、本の端にある）と、境目の値。

const LINEAR: FoliateSection = { linear: 'yes' };
const NO_FLAG: FoliateSection = {};
const NON_LINEAR: FoliateSection = { linear: 'no' };

/** 章の長さと画面の大きさ（px）。数値そのものに意味はなく、「章の途中」と「章の端」を作り分けるための値。 */
const VIEW_SIZE = 2400;
const SIZE = 600;

interface Fake {
  scrolled?: boolean;
  /** 表示している範囲の始まり。 */
  start?: number;
  /** 章の終わりまでの残り（`viewSize - end`）。 */
  remaining?: number;
  /** 表示中の章の番号。`null` は、本文がまだ無い（読み込む前・閉じたあと）。 */
  index?: number | null;
  sections?: readonly FoliateSection[];
}

/**
 * 作り物の描画部。実物の paginator と同じく、本文が無いとき（`#view` が無いとき）に `viewSize` を読むと、例外になる。
 * 本文が無いときに、判定が、これらを読まないことを見るため。
 */
function renderer(fake: Fake = {}): TurnGuardRenderer {
  const { scrolled = true, start = 0, remaining = 0, index = 0, sections = [LINEAR] } = fake;
  return {
    scrolled,
    start,
    get end(): number {
      if (index === null) throw new TypeError('本文が無いときに、end を読んだ');
      return VIEW_SIZE - remaining;
    },
    get viewSize(): number {
      if (index === null) throw new TypeError('本文が無いときに、viewSize を読んだ');
      return VIEW_SIZE;
    },
    sections,
    getContents: () => (index === null ? [] : [{ index }]),
  };
}

describe('SCROLL_END_TOLERANCE_PX：許す距離', () => {
  it('foliate-js（固定したコミットの paginator）が、章の終わりと見なす距離と同じ 2px', () => {
    // 値が変わると、判定が、foliate-js の式（`viewSize - end > 2`）とずれる。大きいと、最後の数 px が読めなくなり、
    // 小さいと、実際の画面で残りが小数になったときに、foliate-js が例外を出す。foliate-js を更新するときは、式を読み直して、
    // この値を合わせる
    const paginatorTolerancePx = 2;

    expect(SCROLL_END_TOLERANCE_PX).toBe(paginatorTolerancePx);
  });
});

describe('turnWouldJam：頁をめくる表示・本文が無いとき', () => {
  it('頁をめくる表示は、本の端でも、false（foliate-js が、何もしない）', () => {
    const atEnd = renderer({ scrolled: false, remaining: 0, index: 0, sections: [LINEAR] });
    const atStart = renderer({ scrolled: false, start: 0, index: 0, sections: [LINEAR] });

    expect(turnWouldJam(atEnd, 'next')).toBe(false);
    expect(turnWouldJam(atStart, 'prev')).toBe(false);
  });

  it('本文がまだ無い（読み込む前・閉じたあと）：false。長さを読もうとして、例外にならない', () => {
    const empty = renderer({ index: null });

    expect(turnWouldJam(empty, 'next')).toBe(false);
    expect(turnWouldJam(empty, 'prev')).toBe(false);
  });
});

describe('turnWouldJam：next（章の終わり）', () => {
  it('章の途中（残りが許す距離より長い）：false', () => {
    const middle = renderer({
      remaining: SCROLL_END_TOLERANCE_PX + 1,
      index: 0,
      sections: [LINEAR],
    });

    expect(turnWouldJam(middle, 'next')).toBe(false);
  });

  it('残りがちょうど許す距離：終わりに着いている（最後の章なら、true）', () => {
    const edge = renderer({ remaining: SCROLL_END_TOLERANCE_PX, index: 0, sections: [LINEAR] });

    expect(turnWouldJam(edge, 'next')).toBe(true);
  });

  it('残りが、許す距離をわずかに超える：まだ終わりではない（false）', () => {
    const almost = renderer({
      remaining: SCROLL_END_TOLERANCE_PX + 0.01,
      index: 0,
      sections: [LINEAR],
    });

    expect(turnWouldJam(almost, 'next')).toBe(false);
  });

  it('残りが 0：終わりに着いている（最後の章なら、true）', () => {
    const end = renderer({ remaining: 0, index: 2, sections: [LINEAR, LINEAR, LINEAR] });

    expect(turnWouldJam(end, 'next')).toBe(true);
  });

  it('章の終わりでも、次に本の流れに入る章があれば、false（次の章へ移る）', () => {
    const first = renderer({ remaining: 0, index: 0, sections: [LINEAR, LINEAR, LINEAR] });
    const middle = renderer({ remaining: 0, index: 1, sections: [LINEAR, LINEAR, LINEAR] });

    expect(turnWouldJam(first, 'next')).toBe(false);
    expect(turnWouldJam(middle, 'next')).toBe(false);
  });

  it('次の章が、本の流れに入らない章（linear が no）だけなら、true（行き先がない）', () => {
    const beforeNonLinear = renderer({ remaining: 0, index: 0, sections: [LINEAR, NON_LINEAR] });
    const beforeTwo = renderer({
      remaining: 0,
      index: 1,
      sections: [LINEAR, LINEAR, NON_LINEAR, NON_LINEAR],
    });

    expect(turnWouldJam(beforeNonLinear, 'next')).toBe(true);
    expect(turnWouldJam(beforeTwo, 'next')).toBe(true);
  });

  it('本の流れに入らない章の、そのあとに、入る章があれば、false（飛び越えて移る）', () => {
    const skipping = renderer({
      remaining: 0,
      index: 0,
      sections: [LINEAR, NON_LINEAR, NON_LINEAR, LINEAR],
    });

    expect(turnWouldJam(skipping, 'next')).toBe(false);
  });

  it('linear の指定がない章・yes の章は、本の流れに入る（false）', () => {
    const noFlag = renderer({ remaining: 0, index: 0, sections: [LINEAR, NO_FLAG] });
    const yes = renderer({ remaining: 0, index: 0, sections: [NO_FLAG, LINEAR] });

    expect(turnWouldJam(noFlag, 'next')).toBe(false);
    expect(turnWouldJam(yes, 'next')).toBe(false);
  });

  it('いまの章が、本の流れに入らない章で、行き先が後ろにない：true', () => {
    const current = renderer({ remaining: 0, index: 1, sections: [LINEAR, NON_LINEAR] });

    expect(turnWouldJam(current, 'next')).toBe(true);
  });

  it('手前の章は、行き先に数えない（後ろに行き先がなければ、手前に本の流れに入る章があっても、true）', () => {
    const last = renderer({
      remaining: 0,
      index: 3,
      sections: [LINEAR, LINEAR, LINEAR, LINEAR],
    });

    expect(turnWouldJam(last, 'next')).toBe(true);
  });

  it('章の始まり（start が 0）でも、終わりに着いていれば、true（短い章。1画面に収まる）', () => {
    const short = renderer({ start: 0, remaining: 0, index: 0, sections: [LINEAR] });

    expect(turnWouldJam(short, 'next')).toBe(true);
  });
});

describe('turnWouldJam：prev（章の先頭）', () => {
  it('章の途中（start が 0 より大きい）：false', () => {
    const middle = renderer({ start: SIZE, index: 0, sections: [LINEAR] });
    const slight = renderer({ start: 0.5, index: 0, sections: [LINEAR] });

    expect(turnWouldJam(middle, 'prev')).toBe(false);
    expect(turnWouldJam(slight, 'prev')).toBe(false);
  });

  it('章の先頭（start が 0）：最初の章なら、true', () => {
    const first = renderer({ start: 0, index: 0, sections: [LINEAR, LINEAR] });

    expect(turnWouldJam(first, 'prev')).toBe(true);
  });

  it('章の先頭でも、手前に本の流れに入る章があれば、false（前の章へ戻る）', () => {
    const second = renderer({ start: 0, index: 1, sections: [LINEAR, LINEAR, LINEAR] });
    const last = renderer({ start: 0, index: 2, sections: [LINEAR, LINEAR, LINEAR] });

    expect(turnWouldJam(second, 'prev')).toBe(false);
    expect(turnWouldJam(last, 'prev')).toBe(false);
  });

  it('手前の章が、本の流れに入らない章（linear が no）だけなら、true（行き先がない）', () => {
    const afterNonLinear = renderer({ start: 0, index: 1, sections: [NON_LINEAR, LINEAR] });
    const afterTwo = renderer({
      start: 0,
      index: 2,
      sections: [NON_LINEAR, NON_LINEAR, LINEAR],
    });

    expect(turnWouldJam(afterNonLinear, 'prev')).toBe(true);
    expect(turnWouldJam(afterTwo, 'prev')).toBe(true);
  });

  it('本の流れに入らない章の、さらに手前に、入る章があれば、false（飛び越えて戻る）', () => {
    const skipping = renderer({
      start: 0,
      index: 3,
      sections: [LINEAR, NON_LINEAR, NON_LINEAR, LINEAR],
    });

    expect(turnWouldJam(skipping, 'prev')).toBe(false);
  });

  it('linear の指定がない章は、本の流れに入る（false）', () => {
    const noFlag = renderer({ start: 0, index: 1, sections: [NO_FLAG, LINEAR] });

    expect(turnWouldJam(noFlag, 'prev')).toBe(false);
  });

  it('後ろの章は、行き先に数えない（手前に行き先がなければ、後ろに章があっても、true）', () => {
    const first = renderer({ start: 0, index: 0, sections: [LINEAR, LINEAR, LINEAR, LINEAR] });

    expect(turnWouldJam(first, 'prev')).toBe(true);
  });

  it('章の終わりにいても、先頭でなければ、false（残りの長さは見ない）', () => {
    const atEndOnly = renderer({ start: SIZE, remaining: 0, index: 0, sections: [LINEAR] });

    expect(turnWouldJam(atEndOnly, 'prev')).toBe(false);
  });
});

describe('turnWouldJam：向きごとに、見る端が違う', () => {
  it('先頭にいても、next は、終わりまでの残りで決まる（章の途中なら、false）', () => {
    const start = renderer({ start: 0, remaining: VIEW_SIZE - SIZE, index: 0, sections: [LINEAR] });

    expect(turnWouldJam(start, 'next')).toBe(false);
    expect(turnWouldJam(start, 'prev')).toBe(true);
  });

  it('終わりにいても、prev は、start で決まる（章の途中なら、false）', () => {
    const end = renderer({
      start: VIEW_SIZE - SIZE,
      remaining: 0,
      index: 0,
      sections: [LINEAR],
    });

    expect(turnWouldJam(end, 'prev')).toBe(false);
    expect(turnWouldJam(end, 'next')).toBe(true);
  });
});
