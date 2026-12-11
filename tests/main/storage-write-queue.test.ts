import { describe, expect, it } from 'vitest';
import { createWriteQueue } from '../../src/main/storage/write-queue.ts';

// 書き込みキュー（詳細設計§8.3。M2-02）。処理の始まりと終わりを、止めたり進めたりできる約束（`Deferred`）で操り、
// 順序を確かめる。時間（`setTimeout`）には、頼らない。

/** 処理の数（順序の試験）。 */
const MANY = 10;

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
}

function deferred(): Deferred {
  let resolveFn: (() => void) | undefined;
  let rejectFn: ((error: Error) => void) | undefined;
  const promise = new Promise<void>((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
  });
  return {
    promise,
    resolve: () => {
      resolveFn?.();
    },
    reject: (error) => {
      rejectFn?.(error);
    },
  };
}

/** 待っている約束の続きを、すべて動かす（マイクロタスクを使い切る）。 */
function flush(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

/** 約束が、いま終わっているか（終わるのを待たずに、確かめる）。 */
async function isSettled(promise: Promise<unknown>): Promise<boolean> {
  const pending = Symbol('pending');
  const result = await Promise.race([
    promise.then(
      () => 'settled',
      () => 'settled',
    ),
    flush().then(() => pending),
  ]);
  return result !== pending;
}

/** 始まりと終わりを、記録する処理。`gate` が終わるまで、終わらない。 */
function recorded(log: string[], name: string, gate: Deferred): () => Promise<string> {
  return async () => {
    log.push(`${name}:start`);
    await gate.promise;
    log.push(`${name}:end`);
    return name;
  };
}

describe('WriteQueue.run：同じキー', () => {
  it('呼んだ順に、前の処理が終わってから、1つずつ始まる', async () => {
    const queue = createWriteQueue();
    const log: string[] = [];
    const gateA = deferred();
    const gateB = deferred();

    const a = queue.run('library', recorded(log, 'A', gateA));
    const b = queue.run('library', recorded(log, 'B', gateB));
    await flush();
    expect(log).toStrictEqual(['A:start']);

    gateA.resolve();
    await flush();
    expect(log).toStrictEqual(['A:start', 'A:end', 'B:start']);

    gateB.resolve();
    await Promise.all([a, b]);
    expect(log).toStrictEqual(['A:start', 'A:end', 'B:start', 'B:end']);
  });

  it('多くの処理が、呼んだ順に、重ならずに動く', async () => {
    const queue = createWriteQueue();
    const log: string[] = [];
    const gates = Array.from({ length: MANY }, () => deferred());

    const results = gates.map((gate, index) => queue.run('k', recorded(log, String(index), gate)));
    // 逆の順に終わらせようとしても、呼んだ順に動く
    for (const gate of [...gates].reverse()) gate.resolve();
    await Promise.all(results);

    const expected = gates.flatMap((_, index) => [
      `${String(index)}:start`,
      `${String(index)}:end`,
    ]);
    expect(log).toStrictEqual(expected);
  });

  it('先の処理が終わったあとに足した処理も、まだ動いている処理の、あとに動く', async () => {
    const queue = createWriteQueue();
    const log: string[] = [];
    const gateA = deferred();
    const gateB = deferred();

    void queue.run('k', recorded(log, 'A', gateA));
    void queue.run('k', recorded(log, 'B', gateB));
    gateA.resolve();
    await flush();
    void queue.run('k', () => {
      log.push('C:start');
      return Promise.resolve();
    });
    await flush();
    expect(log).toStrictEqual(['A:start', 'A:end', 'B:start']);

    gateB.resolve();
    await queue.drain();
    expect(log).toStrictEqual(['A:start', 'A:end', 'B:start', 'B:end', 'C:start']);
  });

  it('同じキーの処理は、前の処理が終わる前に、始まらない（先の処理の途中では、あとの処理の始まりが出ない）', async () => {
    const queue = createWriteQueue();
    const log: string[] = [];
    const gate = deferred();

    void queue.run('k', recorded(log, 'first', gate));
    void queue.run('k', () => {
      log.push('second:start');
      return Promise.resolve();
    });
    await flush();
    await flush();

    expect(log).toStrictEqual(['first:start']);
    gate.resolve();
    await queue.drain();
    expect(log).toStrictEqual(['first:start', 'first:end', 'second:start']);
  });
});

describe('WriteQueue.run：違うキー', () => {
  it('互いを待たない（片方が終わらなくても、もう片方は終わる）', async () => {
    const queue = createWriteQueue();
    const log: string[] = [];
    const stuck = deferred();

    const slow = queue.run('userdata:a', recorded(log, 'slow', stuck));
    const fast = queue.run('userdata:b', () => {
      log.push('fast');
      return Promise.resolve('fast-result');
    });

    await expect(fast).resolves.toBe('fast-result');
    expect(await isSettled(slow)).toBe(false);
    expect(log).toStrictEqual(['slow:start', 'fast']);

    stuck.resolve();
    await slow;
  });

  it('キーは、文字列として、完全に一致したものだけが同じ', async () => {
    const queue = createWriteQueue();
    const log: string[] = [];
    const gate = deferred();

    void queue.run('a', recorded(log, 'a', gate));
    void queue.run('a ', () => {
      log.push('a-space');
      return Promise.resolve();
    });
    void queue.run('', () => {
      log.push('empty');
      return Promise.resolve();
    });
    await flush();

    expect(log).toStrictEqual(['a:start', 'a-space', 'empty']);
    gate.resolve();
    await queue.drain();
  });
});

describe('WriteQueue.run：結果と失敗', () => {
  it('処理の値を返す', async () => {
    const queue = createWriteQueue();

    await expect(queue.run('k', () => Promise.resolve(42))).resolves.toBe(42);
    await expect(queue.run('k', () => Promise.resolve({ ok: true }))).resolves.toStrictEqual({
      ok: true,
    });
  });

  it('処理が拒否されたら、同じ例外で拒否される。同じキーのあとの処理は、動く', async () => {
    const queue = createWriteQueue();
    const boom = new Error('boom');
    const gate = deferred();

    const failing = queue.run('k', async () => {
      await gate.promise;
      throw boom;
    });
    const next = queue.run('k', () => Promise.resolve('next'));
    gate.resolve();

    await expect(failing).rejects.toBe(boom);
    await expect(next).resolves.toBe('next');
  });

  it('処理が、その場で例外を投げても、拒否と同じに扱い、あとの処理は動く', async () => {
    const queue = createWriteQueue();
    const boom = new Error('sync boom');

    const failing = queue.run('k', (): Promise<never> => {
      throw boom;
    });
    const next = queue.run('k', () => Promise.resolve('next'));

    await expect(failing).rejects.toBe(boom);
    await expect(next).resolves.toBe('next');
  });

  it('ほかのキーの処理は、失敗の影響を受けない', async () => {
    const queue = createWriteQueue();

    const failing = queue.run('a', () => Promise.reject(new Error('a failed')));
    const other = queue.run('b', () => Promise.resolve('b ok'));

    await expect(failing).rejects.toThrow('a failed');
    await expect(other).resolves.toBe('b ok');
  });
});

describe('WriteQueue.drain', () => {
  it('処理がなければ、すぐ終わる', async () => {
    const queue = createWriteQueue();

    await expect(queue.drain()).resolves.toBeUndefined();
  });

  it('動いている処理と、待っている処理が、すべて終わるまで、終わらない（複数のキー）', async () => {
    const queue = createWriteQueue();
    const gateA = deferred();
    const gateB = deferred();
    const gateC = deferred();
    void queue.run('a', recorded([], 'a1', gateA));
    void queue.run('a', recorded([], 'a2', gateB));
    void queue.run('b', recorded([], 'b1', gateC));

    const drained = queue.drain();
    expect(await isSettled(drained)).toBe(false);

    gateA.resolve();
    gateC.resolve();
    expect(await isSettled(drained)).toBe(false);

    gateB.resolve();
    await drained;
  });

  it('待つあいだに足された処理も、待つ', async () => {
    const queue = createWriteQueue();
    const first = deferred();
    const added = deferred();
    void queue.run('a', recorded([], 'first', first));

    const drained = queue.drain();
    void queue.run('a', recorded([], 'added', added));
    void queue.run('late-key', recorded([], 'late', added));
    first.resolve();
    await flush();
    expect(await isSettled(drained)).toBe(false);

    added.resolve();
    await drained;
  });

  it('処理が失敗しても、拒否されない（失敗は、その処理を呼んだ側が受け取る）', async () => {
    const queue = createWriteQueue();
    const failing = queue.run('a', () => Promise.reject(new Error('a failed')));
    const failingSync = queue.run('b', (): Promise<never> => {
      throw new Error('b failed');
    });

    await expect(queue.drain()).resolves.toBeUndefined();

    await expect(failing).rejects.toThrow('a failed');
    await expect(failingSync).rejects.toThrow('b failed');
  });

  it('同時に2回呼んでも、両方が、終わるまで待つ', async () => {
    const queue = createWriteQueue();
    const gate = deferred();
    void queue.run('a', recorded([], 'a', gate));

    const first = queue.drain();
    const second = queue.drain();
    expect(await isSettled(first)).toBe(false);
    expect(await isSettled(second)).toBe(false);

    gate.resolve();
    await Promise.all([first, second]);
  });

  it('終わったあとも、キューは使える。使い終わったキーの記録を、残さない（残ると、drain が終わらない）', async () => {
    const queue = createWriteQueue();

    await queue.run('userdata:1', () => Promise.resolve());
    await queue.run('userdata:2', () => Promise.reject(new Error('x')).catch(() => undefined));
    await queue.drain();

    await expect(queue.run('userdata:1', () => Promise.resolve('again'))).resolves.toBe('again');
    await expect(queue.drain()).resolves.toBeUndefined();
  });
});
