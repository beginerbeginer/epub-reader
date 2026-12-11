import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { BOOK_ID_PATTERN } from '../../src/shared/constants.ts';
import { IPC_INVOKE_CHANNELS, IPC_PUSH_CHANNELS } from '../../src/shared/ipc/channels.ts';
import { parseIpcInput, parseIpcPush } from '../../src/shared/ipc/input.ts';

// IPC の入力の検証の性質（詳細設計§6.4。M2-05a）。例の試験が見落とす入力（深い入れ子、奇妙な値、プロトタイプのない
// オブジェクト）を、乱数で探す。画面から届く値は、信頼しないので、どんな値でも、例外を投げずに、結果の値で答えることを守る。

const channelArbitrary = fc.constantFrom(...IPC_INVOKE_CHANNELS);
const anything = fc.anything({
  withBigInt: true,
  withBoxedValues: true,
  withDate: true,
  withMap: true,
  withNullPrototype: true,
  withObjectString: true,
  withSet: true,
  withTypedArray: true,
  withSparseArray: true,
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

describe('parseIpcInput の性質', () => {
  it('どんな値でも、どの経路でも、例外を投げず、成功か VALIDATION の失敗を返す', () => {
    fc.assert(
      fc.property(channelArbitrary, anything, (channel, payload) => {
        const result = parseIpcInput(channel, payload);
        if (!result.ok) {
          expect(result.error.code).toBe('VALIDATION');
          expect(typeof result.error.detail).toBe('string');
        }
      }),
    );
  });

  it('通ったとき、bookId を持つなら、規則に合う（BOOK_ID_PATTERN）。値は、プロトタイプが Object のオブジェクトか undefined', () => {
    fc.assert(
      fc.property(channelArbitrary, anything, (channel, payload) => {
        const result = parseIpcInput(channel, payload);
        if (!result.ok) return;
        const value: unknown = result.value;
        if (value === undefined) return;
        expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
        if (isRecord(value) && 'bookId' in value) {
          expect(typeof value.bookId === 'string' && BOOK_ID_PATTERN.test(value.bookId)).toBe(true);
        }
      }),
    );
  });

  it('失敗の detail は、文字列の入力の値を含まない（入力に、目印の文字列を入れる）', () => {
    const marker = fc.stringMatching(/^SECRET-[a-z0-9]{12}$/);
    fc.assert(
      fc.property(channelArbitrary, marker, (channel, secret) => {
        for (const payload of [
          secret,
          { bookId: secret },
          { url: secret },
          { text: [secret] },
          [secret],
        ]) {
          const result = parseIpcInput(channel, payload);
          if (!result.ok) expect(result.error.detail).not.toContain(secret);
        }
      }),
    );
  });
});

describe('parseIpcPush の性質', () => {
  it('どんな値でも、どの通知でも、例外を投げず、成功か VALIDATION の失敗を返す', () => {
    fc.assert(
      fc.property(fc.constantFrom(...IPC_PUSH_CHANNELS), anything, (channel, payload) => {
        const result = parseIpcPush(channel, payload);
        if (!result.ok) {
          expect(result.error.code).toBe('VALIDATION');
          expect(typeof result.error.detail).toBe('string');
        }
      }),
    );
  });
});
