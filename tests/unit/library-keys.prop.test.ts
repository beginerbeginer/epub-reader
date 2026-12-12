import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isImportKey } from '../../src/renderer/domain/library-keys.ts';

// 取り込みのキー（`Cmd+O`）の性質（詳細設計§11.8）。例の試験が見落とす、キーの文字と修飾キーの組み合わせを、乱数で探す。
// 正解の式は、実装とは別の書き方にする：実装は「小文字にして比べる」、試験は「`o` と `O` の 2 つだけ」と書く。

const expected = (
  key: string,
  modifiers: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean },
): boolean =>
  modifiers.metaKey &&
  !modifiers.shiftKey &&
  !modifiers.ctrlKey &&
  !modifiers.altKey &&
  (key === 'o' || key === 'O');

describe('isImportKey の性質', () => {
  it('どんなキーの文字・修飾キーの組み合わせでも、Cmd だけを押した o・O のときだけ、真', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.string(), fc.constantFrom('o', 'O', 'p', 'Enter', 'ArrowLeft')),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        (key, shiftKey, metaKey, ctrlKey, altKey) => {
          const modifiers = { shiftKey, metaKey, ctrlKey, altKey };
          expect(isImportKey({ key, ...modifiers })).toBe(expected(key, modifiers));
        },
      ),
    );
  });

  it('o・O と、修飾キーの 16 通りの全部で、Cmd だけを押したときだけ、真', () => {
    for (const key of ['o', 'O']) {
      for (const bits of Array.from({ length: 16 }, (_, index) => index)) {
        const modifiers = {
          shiftKey: (bits & 1) !== 0,
          metaKey: (bits & 2) !== 0,
          ctrlKey: (bits & 4) !== 0,
          altKey: (bits & 8) !== 0,
        };
        expect(isImportKey({ key, ...modifiers }), `${key}：${String(bits)}`).toBe(
          expected(key, modifiers),
        );
      }
    }
  });
});
