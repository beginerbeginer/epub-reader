import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { CFI_MAX_LENGTH } from '../../src/shared/constants.ts';
import { parseBookId, parseCfi } from '../../src/shared/types/ids.ts';

// 識別子の検証の性質（詳細設計§4.1）。例の試験が見落とす入力を、乱数で探す。
// 判定の「正解」は、実装とは別の書き方（文字を1つずつ見る）で書く。実装と同じ正規表現で書くと、正規表現の誤りまで、正解になってしまう。

const HEX_DIGITS = '0123456789abcdef';
const BOOK_ID_LENGTH = 64;

const isBookIdByOracle = (value: string): boolean =>
  value.length === BOOK_ID_LENGTH &&
  Array.from(value).every((character) => HEX_DIGITS.includes(character));

const validBookId = fc.stringMatching(/^[0-9a-f]{64}$/);
const anyCharacter = fc.string({ unit: 'binary', minLength: 1, maxLength: 1 });

describe('parseBookId の性質', () => {
  it('小文字の16進64文字は、必ず、そのまま通る', () => {
    fc.assert(
      fc.property(validBookId, (value) => {
        expect(parseBookId(value)).toStrictEqual({ ok: true, value });
      }),
    );
  });

  it('どんな文字列でも、通る・通らないは、文字を1つずつ見た正解と一致する', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 100 }), (value) => {
        expect(parseBookId(value).ok).toBe(isBookIdByOracle(value));
      }),
    );
  });

  it('有効な値の1文字だけを変えたときも、通る・通らないは、正解と一致する', () => {
    fc.assert(
      fc.property(
        validBookId,
        fc.nat(BOOK_ID_LENGTH - 1),
        anyCharacter,
        (value, index, replacement) => {
          const changed = `${value.slice(0, index)}${replacement}${value.slice(index + 1)}`;
          expect(parseBookId(changed).ok).toBe(isBookIdByOracle(changed));
        },
      ),
    );
  });
});

const FRAME_LENGTH = 'epubcfi(/)'.length;
// 制御文字（Cc）を含まない文字だけで作る
const plainBody = fc.string({ unit: 'binary', maxLength: 200 }).map((text) =>
  Array.from(text)
    .filter((character) => !/\p{Cc}/u.test(character))
    .join(''),
);
const validCfi = plainBody.map((body) => `epubcfi(/${body})`);
const controlCharacter = fc.constantFrom(
  '\u0000',
  '\u0009',
  '\u000a',
  '\u000d',
  '\u001b',
  '\u007f',
  '\u0085',
  '\u009f',
);

describe('parseCfi の性質', () => {
  it('epubcfi(/ と ) で挟んだ、制御文字のない文字列は、必ず、そのまま通る', () => {
    fc.assert(
      fc.property(validCfi, (value) => {
        expect(parseCfi(value)).toStrictEqual({ ok: true, value });
      }),
    );
  });

  it('通る値の、どの位置に制御文字を入れても、通らなくなる', () => {
    fc.assert(
      fc.property(validCfi, fc.nat(), controlCharacter, (value, position, control) => {
        const index = position % (value.length + 1);
        const changed = `${value.slice(0, index)}${control}${value.slice(index)}`;
        expect(parseCfi(changed).ok).toBe(false);
      }),
    );
  });

  it('長さが CFI_MAX_LENGTH を超えると、中身がどうであれ、通らない', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 50 }), (excess) => {
        const value = `epubcfi(/${'1'.repeat(CFI_MAX_LENGTH - FRAME_LENGTH + excess)})`;
        expect(parseCfi(value).ok).toBe(false);
      }),
    );
  });

  it('どんな文字列でも、例外を出さず、通ったときは、入力と同じ文字列を返す', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 300 }), (value) => {
        const result = parseCfi(value);
        if (result.ok) expect(result.value).toBe(value);
      }),
    );
  });
});
