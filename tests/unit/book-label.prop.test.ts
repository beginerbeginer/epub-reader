import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { altCoverText } from '../../src/renderer/domain/book-label.ts';
import { ALT_COVER_TITLE_CHARS } from '../../src/shared/constants.ts';

// 代替表紙の文字の性質（詳細設計§11.7）。結合文字・サロゲートを含む乱数の文字列で、切り出しの不変条件を確かめる。
// 見た目の文字数は、試験の側でも `Intl.Segmenter` で数える（書記素クラスターの定義は、規格のもの。ここで別に作らない）。

const segmenter = new Intl.Segmenter('ja', { granularity: 'grapheme' });
const countCharacters = (text: string): number => Array.from(segmenter.segment(text)).length;

const titleArb = fc.oneof(
  fc.string({ unit: 'grapheme', maxLength: 24 }),
  fc.string({ unit: 'binary', maxLength: 24 }),
);

describe('altCoverText の性質', () => {
  it('結果は、書名の先頭の部分である', () => {
    fc.assert(
      fc.property(titleArb, (title) => {
        expect(title.startsWith(altCoverText(title))).toBe(true);
      }),
    );
  });

  it('見た目の文字数が、上限以下の書名は、変わらない。超える書名は、ちょうど上限の文字数になる', () => {
    fc.assert(
      fc.property(titleArb, (title) => {
        const text = altCoverText(title);
        if (countCharacters(title) <= ALT_COVER_TITLE_CHARS) {
          expect(text).toBe(title);
        } else {
          expect(countCharacters(text)).toBe(ALT_COVER_TITLE_CHARS);
        }
      }),
    );
  });

  it('もう一度かけても、同じ', () => {
    fc.assert(
      fc.property(titleArb, (title) => {
        const once = altCoverText(title);
        expect(altCoverText(once)).toBe(once);
      }),
    );
  });
});
