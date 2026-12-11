import { describe, expect, it } from 'vitest';
import { LimitedWriter } from '../../src/main/import/limited-writer.ts';

// 読んだ量で止める書き手（詳細設計§9.5。M2-07b）。
// zip.js は、申告より多くは展開しないが、ライブラリの動きだけに頼らず、読んだ量でも止める。
// その守りが働くことを、ZIP を通さず、書き手だけで確かめる（ZIP を通す試験では、zip.js が先に止めるので、
// この守りは、外から見えない）。

/** 試験で使う上限（バイト）。 */
const LIMIT = 10;
/** 断片の中身を、見分けやすくするための値。 */
const FIRST_VALUE = 1;
const SECOND_VALUE = 2;
const THIRD_VALUE = 3;

function bytes(length: number, value: number): Uint8Array {
  return new Uint8Array(length).fill(value);
}

describe('LimitedWriter：読んだ量で止める書き手', () => {
  it('何も書かなければ、空の配列を返し、超えたことにならない', () => {
    const writer = new LimitedWriter(LIMIT);

    expect(Array.from(writer.getData())).toEqual([]);
    expect(writer.exceeded).toBe(false);
  });

  it('上限ちょうどまでは書けて、書いた中身を返す', () => {
    const writer = new LimitedWriter(LIMIT);

    writer.writeUint8Array(bytes(LIMIT, FIRST_VALUE));

    expect(Array.from(writer.getData())).toEqual(Array.from(bytes(LIMIT, FIRST_VALUE)));
    expect(writer.exceeded).toBe(false);
  });

  it('1 つの断片が、上限を 1 バイトでも超えると、例外を投げ、超えたことが分かる', () => {
    const writer = new LimitedWriter(LIMIT);

    expect(() => {
      writer.writeUint8Array(bytes(LIMIT + 1, FIRST_VALUE));
    }).toThrow(Error);
    expect(writer.exceeded).toBe(true);
  });

  it('断片の合計が、上限を 1 バイトでも超えると、例外を投げる（断片ごとでなく、合計で見る）', () => {
    const writer = new LimitedWriter(LIMIT);
    const firstLength = 4;
    const secondLength = LIMIT - firstLength + 1;

    writer.writeUint8Array(bytes(firstLength, FIRST_VALUE));

    expect(() => {
      writer.writeUint8Array(bytes(secondLength, SECOND_VALUE));
    }).toThrow(Error);
    expect(writer.exceeded).toBe(true);
  });

  it('断片の合計が、ちょうど上限なら、超えたことにならない', () => {
    const writer = new LimitedWriter(LIMIT);
    const firstLength = 4;

    writer.writeUint8Array(bytes(firstLength, FIRST_VALUE));
    writer.writeUint8Array(bytes(LIMIT - firstLength, SECOND_VALUE));

    expect(writer.getData().length).toBe(LIMIT);
    expect(writer.exceeded).toBe(false);
  });

  it('超えた断片は、集めた中身に足さない', () => {
    const writer = new LimitedWriter(LIMIT);
    writer.writeUint8Array(bytes(LIMIT - 1, FIRST_VALUE));

    expect(() => {
      writer.writeUint8Array(bytes(2, SECOND_VALUE));
    }).toThrow(Error);

    expect(Array.from(writer.getData())).toEqual(Array.from(bytes(LIMIT - 1, FIRST_VALUE)));
  });

  it('上限が 0 なら、空の断片は書け、1 バイトの断片は例外になる', () => {
    const writer = new LimitedWriter(0);

    writer.writeUint8Array(new Uint8Array(0));
    expect(writer.exceeded).toBe(false);

    expect(() => {
      writer.writeUint8Array(bytes(1, FIRST_VALUE));
    }).toThrow(Error);
    expect(writer.exceeded).toBe(true);
  });

  it('複数の断片は、書いた順につながる', () => {
    const writer = new LimitedWriter(LIMIT);

    writer.writeUint8Array(Uint8Array.of(FIRST_VALUE, FIRST_VALUE));
    writer.writeUint8Array(Uint8Array.of(SECOND_VALUE));
    writer.writeUint8Array(Uint8Array.of(THIRD_VALUE, THIRD_VALUE, THIRD_VALUE));

    expect(Array.from(writer.getData())).toEqual([
      FIRST_VALUE,
      FIRST_VALUE,
      SECOND_VALUE,
      THIRD_VALUE,
      THIRD_VALUE,
      THIRD_VALUE,
    ]);
  });

  it('書いた配列を、あとで書き換えても、集めた中身は変わらない（ライブラリが使い回す領域を借りない）', () => {
    const writer = new LimitedWriter(LIMIT);
    const reused = Uint8Array.of(FIRST_VALUE, FIRST_VALUE, FIRST_VALUE);

    writer.writeUint8Array(reused);
    reused.fill(SECOND_VALUE);
    writer.writeUint8Array(reused);

    expect(Array.from(writer.getData())).toEqual([
      FIRST_VALUE,
      FIRST_VALUE,
      FIRST_VALUE,
      SECOND_VALUE,
      SECOND_VALUE,
      SECOND_VALUE,
    ]);
  });

  it('getData が返した配列を書き換えても、次の getData には響かない', () => {
    const writer = new LimitedWriter(LIMIT);
    writer.writeUint8Array(bytes(3, FIRST_VALUE));

    writer.getData().fill(SECOND_VALUE);

    expect(Array.from(writer.getData())).toEqual([FIRST_VALUE, FIRST_VALUE, FIRST_VALUE]);
  });
});
