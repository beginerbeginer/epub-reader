import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  readerKeyAction,
  type KeyInput,
  type KeyLayout,
  type KeyTarget,
} from '../../src/renderer/domain/reader-keys.ts';

// 読書のキー割り当ての性質（詳細設計§11.6）。例の試験が見落とす組み合わせを、乱数で探す。
// 割り当ての表そのものは、例の試験（reader-keys.test.ts）が、設計書の表の行を、そのまま並べて確かめる。

const numRuns = 1000;

const layoutArb: fc.Arbitrary<KeyLayout> = fc.record({
  axis: fc.constantFrom('horizontal', 'vertical'),
  pageProgression: fc.constantFrom('ltr', 'rtl', 'default'),
  flow: fc.constantFrom('paginated', 'scrolled'),
});
const targetArb: fc.Arbitrary<KeyTarget> = fc.constantFrom('text', 'widget', 'control', 'other');

/** 割り当てのあるキーと、割り当てのないキー（任意の短い文字列）を、混ぜて作る */
const keyArb = fc.oneof(
  fc.constantFrom(
    'ArrowLeft',
    'ArrowRight',
    'ArrowUp',
    'ArrowDown',
    ' ',
    'PageUp',
    'PageDown',
    'Escape',
    ']',
    '[',
    '1',
    '2',
    '3',
    '4',
    'f',
    'F',
    'd',
    ',',
    '=',
    '+',
    '-',
    '0',
    'w',
    'Enter',
    'Home',
    'End',
    'Tab',
  ),
  fc.string({ maxLength: 3 }),
);

const inputArb: fc.Arbitrary<KeyInput> = fc.record({
  key: keyArb,
  shiftKey: fc.boolean(),
  metaKey: fc.boolean(),
  ctrlKey: fc.boolean(),
  altKey: fc.boolean(),
});

const plainOf = (key: string, shiftKey = false): KeyInput => ({
  key,
  shiftKey,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
});

describe('readerKeyAction の性質', () => {
  it('←と→は、どんな本の向き・表示方式でも、片方が「進む」で、もう片方が「戻る」（本文を動かせる要素のとき）', () => {
    fc.assert(
      fc.property(layoutArb, fc.constantFrom<KeyTarget>('other', 'control'), (layout, target) => {
        const left = readerKeyAction(plainOf('ArrowLeft'), layout, target);
        const right = readerKeyAction(plainOf('ArrowRight'), layout, target);
        expect([left, right]).toSatisfy(
          (pair: unknown) =>
            JSON.stringify(pair) === JSON.stringify([{ type: 'next' }, { type: 'prev' }]) ||
            JSON.stringify(pair) === JSON.stringify([{ type: 'prev' }, { type: 'next' }]),
        );
      }),
      { numRuns },
    );
  });

  it('縦書きの結果は、ページ進行方向と、表示方式に関係しない（組み方向だけで、向きが決まる）', () => {
    fc.assert(
      fc.property(
        inputArb,
        targetArb,
        fc.constantFrom('ltr', 'rtl', 'default'),
        fc.constantFrom('ltr', 'rtl', 'default'),
        fc.constantFrom('paginated', 'scrolled'),
        fc.constantFrom('paginated', 'scrolled'),
        (input, target, progressionA, progressionB, flowA, flowB) => {
          const a = readerKeyAction(
            input,
            { axis: 'vertical', pageProgression: progressionA, flow: flowA },
            target,
          );
          const b = readerKeyAction(
            input,
            { axis: 'vertical', pageProgression: progressionB, flow: flowB },
            target,
          );
          expect(a).toEqual(b);
        },
      ),
      { numRuns },
    );
  });

  it('Alt か Ctrl が押されていれば、どのキーも割り当てなし', () => {
    fc.assert(
      fc.property(
        inputArb.filter((input) => input.altKey || input.ctrlKey),
        fc.option(layoutArb, { nil: null }),
        targetArb,
        (input, layout, target) => {
          expect(readerKeyAction(input, layout, target)).toBeNull();
        },
      ),
      { numRuns },
    );
  });

  it('本が表示されていない（layout が null）とき、Cmd も Esc もないキーは、割り当てなし', () => {
    fc.assert(
      fc.property(
        inputArb.filter((input) => !input.metaKey && input.key !== 'Escape'),
        targetArb,
        (input, target) => {
          expect(readerKeyAction(input, null, target)).toBeNull();
        },
      ),
      { numRuns },
    );
  });

  it('文字入力・部品の操作を優先する要素（text・widget）では、Cmd も Esc もないキーは、割り当てなし', () => {
    fc.assert(
      fc.property(
        inputArb.filter((input) => !input.metaKey && input.key !== 'Escape'),
        layoutArb,
        fc.constantFrom<KeyTarget>('text', 'widget'),
        (input, layout, target) => {
          expect(readerKeyAction(input, layout, target)).toBeNull();
        },
      ),
      { numRuns },
    );
  });

  it('Cmd のキーの結果は、本の状態と、キーを受けた要素に関係しない', () => {
    fc.assert(
      fc.property(
        inputArb.filter((input) => input.metaKey && !input.altKey && !input.ctrlKey),
        fc.option(layoutArb, { nil: null }),
        targetArb,
        fc.option(layoutArb, { nil: null }),
        targetArb,
        (input, layoutA, targetA, layoutB, targetB) => {
          expect(readerKeyAction(input, layoutA, targetA)).toEqual(
            readerKeyAction(input, layoutB, targetB),
          );
        },
      ),
      { numRuns },
    );
  });

  it('Space は、本文にフォーカスがあれば、どんな向きでも「進む」。Shift を足すと「戻る」', () => {
    fc.assert(
      fc.property(layoutArb, (layout) => {
        expect(readerKeyAction(plainOf(' '), layout, 'other')).toEqual({ type: 'next' });
        expect(readerKeyAction(plainOf(' ', true), layout, 'other')).toEqual({ type: 'prev' });
      }),
      { numRuns },
    );
  });

  it('同じ入力には、何度呼んでも、同じ結果（呼ぶたびに変わる状態を持たない）', () => {
    fc.assert(
      fc.property(
        inputArb,
        fc.option(layoutArb, { nil: null }),
        targetArb,
        (input, layout, target) => {
          const first = readerKeyAction(input, layout, target);
          expect(readerKeyAction(input, layout, target)).toEqual(first);
          expect(
            readerKeyAction({ ...input }, layout === null ? null : { ...layout }, target),
          ).toEqual(first);
        },
      ),
      { numRuns },
    );
  });
});
