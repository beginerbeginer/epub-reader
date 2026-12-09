import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

// プロパティ試験（PT）の雛形。入力を乱数で作り、性質が成り立つことを確かめる。
// 失敗すると、fast-check が再現用の seed と、縮めた反例を出す。
describe('プロパティ試験の実行環境', () => {
  it('配列を2回逆順にすると、元に戻る', () => {
    fc.assert(
      fc.property(fc.array(fc.integer()), (values) => {
        expect([...values].reverse().reverse()).toEqual(values);
      }),
    );
  });
});
