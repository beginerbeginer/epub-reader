import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createTokenRegistry, TOKEN_PURPOSES } from '../../src/main/ipc/token-registry.ts';
import type { TokenPurpose, TokenRegistry } from '../../src/main/ipc/token-registry.ts';
import { TOKEN_BYTES, TOKEN_PATTERN, TOKEN_TTL_MS } from '../../src/shared/constants.ts';

// token の登録簿（詳細設計§6.5）。時計と乱数を差し替えて、期限・使い捨て・用途を確かめる。Electron は使わない。
//
// 設計書の値は、定数を参照せずに、ここに書く。定数をそのまま使うと、定数を書き換えても、境界の試験が一緒に動いて、通ってしまう。
//
// あえてやらなかったこと：
// - 実時間で待つこと。時計は、試験が進める数（ミリ秒）で、`setTimeout` も `vi.useFakeTimers` も使わない
// - 検証関数（M2-05a）との組み合わせ。発行した token が検証を通ることは、ipc-sec07.test.ts が確かめる

const TTL_MS = 60_000;
const RANDOM_BYTES = 16;
const START_MS = 1_000;
const IMPORT_PATH = '/Users/宮垣/本 1.epub';
const OTHER_PATH = '/Users/宮垣/本 2.epub';
const MISSING_TOKEN = 'f'.repeat(32);

interface Fixture {
  readonly registry: TokenRegistry;
  readonly clock: { now: number };
  readonly requestedSizes: number[];
}

/** 呼ばれるたびに、違う並びのバイトを返す乱数（1 回目は 00 01 02 …、2 回目は 10 11 12 …）。 */
function fixture(size: number = RANDOM_BYTES): Fixture {
  const clock = { now: START_MS };
  const requestedSizes: number[] = [];
  let calls = 0;
  const registry = createTokenRegistry({
    now: () => clock.now,
    randomBytes: (requested) => {
      requestedSizes.push(requested);
      const base = calls * 16;
      calls += 1;
      return Uint8Array.from({ length: size }, (_, index) => (base + index) % 256);
    },
  });
  return { registry, clock, requestedSizes };
}

function issued(
  registry: TokenRegistry,
  purpose: TokenPurpose = 'import',
  path = IMPORT_PATH,
): string {
  return registry.issue(purpose, path);
}

describe('設計書の値（詳細設計§13）', () => {
  it('期限は 60,000 ミリ秒、乱数は 16 バイト。用途は 4 つ', () => {
    expect(TOKEN_TTL_MS).toBe(TTL_MS);
    expect(TOKEN_BYTES).toBe(RANDOM_BYTES);
    expect([...TOKEN_PURPOSES]).toStrictEqual([
      'import',
      'restore',
      'backup-save',
      'markdown-save',
    ]);
  });
});

describe('発行（issue）', () => {
  it('token は、渡した乱数を小文字の16進にした 32 文字で、TOKEN_PATTERN に合う（先頭の 0 も落とさない）', () => {
    const { registry } = fixture();
    const token = issued(registry);
    expect(token).toBe('000102030405060708090a0b0c0d0e0f');
    expect(token).toMatch(TOKEN_PATTERN);
  });

  it('乱数は、16 バイトで頼む。2 つ目の token は、別の乱数から作る', () => {
    const { registry, requestedSizes } = fixture();
    const first = issued(registry);
    const second = issued(registry);
    expect(requestedSizes).toStrictEqual([RANDOM_BYTES, RANDOM_BYTES]);
    expect(second).toBe('101112131415161718191a1b1c1d1e1f');
    expect(second).not.toBe(first);
  });

  it('16進の桁は、ff や 0a のような、上位・下位の桁がそろったバイトでも、2 桁になる', () => {
    const registry = createTokenRegistry({
      now: () => START_MS,
      randomBytes: () =>
        Uint8Array.from([
          0xff, 0x0a, 0xa0, 0x00, 0x7f, 0x80, 0x01, 0x10, 0xfe, 0xef, 0x09, 0x90, 0xab, 0xcd, 0xde,
          0xad,
        ]),
    });
    expect(issued(registry)).toBe('ff0aa0007f800110feef0990abcddead');
  });

  it('本物の乱数（node:crypto）で 1,000 個作ると、すべて形に合い、重複しない', () => {
    const registry = createTokenRegistry({ now: () => START_MS, randomBytes });
    const tokens = Array.from({ length: 1_000 }, () => issued(registry));
    expect(tokens.every((token) => TOKEN_PATTERN.test(token))).toBe(true);
    expect(new Set(tokens).size).toBe(tokens.length);
  });

  it.each([0, 1, 15, 17, 32])(
    '乱数が %i バイトで返ると、形に合わない token を作らず、例外を投げて、記録も増やさない',
    (size) => {
      const { registry } = fixture(size);
      expect(() => issued(registry)).toThrow(/TOKEN_PATTERN/);
      expect(registry.recordCount()).toBe(0);
    },
  );
});

describe('消費（consume）：使い捨て', () => {
  it('発行した token は、記録したパスを、そのまま（変えずに）返す', () => {
    const { registry } = fixture();
    const token = issued(registry, 'import', IMPORT_PATH);
    expect(registry.consume(token, 'import')).toStrictEqual({ ok: true, value: IMPORT_PATH });
  });

  it('1 回使うと無効：2 回目は「発行の記録にない」で断る', () => {
    const { registry } = fixture();
    const token = issued(registry);
    expect(registry.consume(token, 'import').ok).toBe(true);
    expect(registry.consume(token, 'import')).toStrictEqual({
      ok: false,
      error: { code: 'VALIDATION', detail: 'token: 発行の記録にない' },
    });
  });

  it('使ったあとは、別の用途で試しても、発行の記録にない（用途の違いでなく）', () => {
    const { registry } = fixture();
    const token = issued(registry, 'import');
    expect(registry.consume(token, 'import').ok).toBe(true);
    expect(registry.consume(token, 'restore')).toStrictEqual({
      ok: false,
      error: { code: 'VALIDATION', detail: 'token: 発行の記録にない' },
    });
  });

  it('発行していない token（形は正しい）は、発行の記録にないとして断る', () => {
    const { registry } = fixture();
    issued(registry);
    expect(registry.consume(MISSING_TOKEN, 'import')).toStrictEqual({
      ok: false,
      error: { code: 'VALIDATION', detail: 'token: 発行の記録にない' },
    });
  });

  it('別の登録簿で発行した token は、断る（登録簿ごとに、記録を持つ）', () => {
    const one = fixture();
    const other = fixture();
    const token = issued(one.registry);
    expect(other.registry.consume(token, 'import').ok).toBe(false);
    expect(one.registry.consume(token, 'import').ok).toBe(true);
  });

  it.each(['', 'x', 'F'.repeat(32), '__proto__', 'constructor', 'toString', 'hasOwnProperty'])(
    '形の合わない文字列（%s）が来ても、例外を投げず、発行の記録にないとして断る',
    (token) => {
      const { registry } = fixture();
      issued(registry);
      expect(registry.consume(token, 'import')).toStrictEqual({
        ok: false,
        error: { code: 'VALIDATION', detail: 'token: 発行の記録にない' },
      });
    },
  );

  it('失敗の detail は、token の値もパスも含まない', () => {
    const { registry, clock } = fixture();
    const token = issued(registry, 'import', IMPORT_PATH);
    const results = [
      registry.consume(MISSING_TOKEN, 'import'),
      registry.consume(token, 'restore'),
      (() => {
        clock.now += TTL_MS;
        return registry.consume(token, 'import');
      })(),
    ];
    for (const result of results) {
      expect(result.ok).toBe(false);
      const text = JSON.stringify(result);
      expect(text).not.toContain(token);
      expect(text).not.toContain(MISSING_TOKEN);
      expect(text).not.toContain('Users');
    }
  });
});

describe('期限', () => {
  it('発行から 60,000 ミリ秒より 1 ミリ秒短いあいだは、使える', () => {
    const { registry, clock } = fixture();
    const token = issued(registry);
    clock.now = START_MS + TTL_MS - 1;
    expect(registry.consume(token, 'import')).toStrictEqual({ ok: true, value: IMPORT_PATH });
  });

  it('ちょうど 60,000 ミリ秒経つと、期限切れで断る', () => {
    const { registry, clock } = fixture();
    const token = issued(registry);
    clock.now = START_MS + TTL_MS;
    expect(registry.consume(token, 'import')).toStrictEqual({
      ok: false,
      error: { code: 'VALIDATION', detail: 'token: 期限切れ' },
    });
  });

  it('期限が切れてからも、期限切れで断る。期限切れを知らせたあとは、記録が消えて、発行の記録にない', () => {
    const { registry, clock } = fixture();
    const token = issued(registry);
    clock.now = START_MS + TTL_MS * 5;
    expect(registry.consume(token, 'import')).toStrictEqual({
      ok: false,
      error: { code: 'VALIDATION', detail: 'token: 期限切れ' },
    });
    expect(registry.recordCount()).toBe(0);
    expect(registry.consume(token, 'import')).toStrictEqual({
      ok: false,
      error: { code: 'VALIDATION', detail: 'token: 発行の記録にない' },
    });
  });

  it('期限は、token ごとに、発行した時刻から数える（あとから発行したものは、あとまで使える）', () => {
    const { registry, clock } = fixture();
    const early = issued(registry, 'import', IMPORT_PATH);
    clock.now = START_MS + 30_000;
    const late = issued(registry, 'import', OTHER_PATH);
    clock.now = START_MS + TTL_MS;
    expect(registry.consume(early, 'import')).toStrictEqual({
      ok: false,
      error: { code: 'VALIDATION', detail: 'token: 期限切れ' },
    });
    expect(registry.consume(late, 'import')).toStrictEqual({ ok: true, value: OTHER_PATH });
  });

  it('使ったあとの時刻は、関係しない：期限の直前に使えて、そのあとは、期限内でも使えない', () => {
    const { registry, clock } = fixture();
    const token = issued(registry);
    clock.now = START_MS + TTL_MS - 1;
    expect(registry.consume(token, 'import').ok).toBe(true);
    expect(registry.consume(token, 'import').ok).toBe(false);
  });

  it('期限切れと用途違いが重なるときは、期限切れを知らせて、記録を消す', () => {
    const { registry, clock } = fixture();
    const token = issued(registry, 'import');
    clock.now = START_MS + TTL_MS;
    expect(registry.consume(token, 'restore')).toStrictEqual({
      ok: false,
      error: { code: 'VALIDATION', detail: 'token: 期限切れ' },
    });
    expect(registry.recordCount()).toBe(0);
  });
});

describe('用途', () => {
  const MISMATCHES = TOKEN_PURPOSES.flatMap((issuedFor) =>
    TOKEN_PURPOSES.filter((usedFor) => usedFor !== issuedFor).map(
      (usedFor): [TokenPurpose, TokenPurpose] => [issuedFor, usedFor],
    ),
  );

  it('用途の組み合わせは、違うもの同士が 12 通り', () => {
    expect(MISMATCHES).toHaveLength(12);
  });

  it.each(MISMATCHES)(
    '%s のために発行した token を、%s に使うと、用途が違うとして断る',
    (issuedFor, usedFor) => {
      const { registry } = fixture();
      const token = issued(registry, issuedFor);
      expect(registry.consume(token, usedFor)).toStrictEqual({
        ok: false,
        error: { code: 'VALIDATION', detail: 'token: 用途が違う' },
      });
    },
  );

  it.each(TOKEN_PURPOSES)('%s のために発行した token は、%s に使える', (purpose) => {
    const { registry } = fixture();
    const token = issued(registry, purpose);
    expect(registry.consume(token, purpose)).toStrictEqual({ ok: true, value: IMPORT_PATH });
  });

  it('用途が違うときは、記録を消さない：そのあと、正しい用途で使える。ただし、1 回だけ', () => {
    const { registry } = fixture();
    const token = issued(registry, 'backup-save');
    expect(registry.consume(token, 'markdown-save').ok).toBe(false);
    expect(registry.consume(token, 'import').ok).toBe(false);
    expect(registry.recordCount()).toBe(1);
    expect(registry.consume(token, 'backup-save')).toStrictEqual({ ok: true, value: IMPORT_PATH });
    expect(registry.consume(token, 'backup-save').ok).toBe(false);
  });
});

describe('記録の掃除', () => {
  it('記録の数は、発行で増え、使うと減る', () => {
    const { registry } = fixture();
    expect(registry.recordCount()).toBe(0);
    const first = issued(registry);
    const second = issued(registry, 'restore', OTHER_PATH);
    expect(registry.recordCount()).toBe(2);
    expect(registry.consume(first, 'import').ok).toBe(true);
    expect(registry.recordCount()).toBe(1);
    expect(registry.consume(second, 'restore').ok).toBe(true);
    expect(registry.recordCount()).toBe(0);
  });

  it('期限切れの記録は、次に発行したときに、まとめて消える（期限内のものは残る）', () => {
    const { registry, clock } = fixture();
    issued(registry, 'import', IMPORT_PATH);
    issued(registry, 'restore', OTHER_PATH);
    clock.now = START_MS + 30_000;
    const alive = issued(registry, 'backup-save', IMPORT_PATH);
    expect(registry.recordCount()).toBe(3);
    clock.now = START_MS + TTL_MS;
    // ここまでは、掃除をしない（発行も消費もしていない）。期限切れの 2 つを、まだ持っている
    expect(registry.recordCount()).toBe(3);
    const newest = issued(registry, 'markdown-save', OTHER_PATH);
    expect(registry.recordCount()).toBe(2);
    expect(registry.consume(alive, 'backup-save').ok).toBe(true);
    expect(registry.consume(newest, 'markdown-save').ok).toBe(true);
  });

  it('発行の時刻から、ちょうど 60,000 ミリ秒の記録も、次の発行で消える', () => {
    const { registry, clock } = fixture();
    issued(registry);
    clock.now = START_MS + TTL_MS - 1;
    issued(registry);
    expect(registry.recordCount()).toBe(2);
    clock.now = START_MS + TTL_MS;
    issued(registry);
    expect(registry.recordCount()).toBe(2);
  });
});

describe('独立', () => {
  it('1 つを使っても、ほかの token は、使える', () => {
    const { registry } = fixture();
    const first = issued(registry, 'import', IMPORT_PATH);
    const second = issued(registry, 'import', OTHER_PATH);
    expect(registry.consume(first, 'import')).toStrictEqual({ ok: true, value: IMPORT_PATH });
    expect(registry.consume(second, 'import')).toStrictEqual({ ok: true, value: OTHER_PATH });
  });

  it('同じパスを 2 回発行すると、別の token になり、それぞれ 1 回ずつ使える', () => {
    const { registry } = fixture();
    const first = issued(registry, 'import', IMPORT_PATH);
    const second = issued(registry, 'import', IMPORT_PATH);
    expect(second).not.toBe(first);
    expect(registry.consume(first, 'import').ok).toBe(true);
    expect(registry.consume(first, 'import').ok).toBe(false);
    expect(registry.consume(second, 'import').ok).toBe(true);
  });
});
