import { describe, expect, it } from 'vitest';
import { createFlushCoordinator, createQuitGate } from '../../src/main/lifecycle/quit-flush.ts';
import { ok } from '../../src/shared/result.ts';

// 終了時の保存待ち（詳細設計§7.4「main の側」。M2-06b）。時計は偽物（手で進める）。`send`・`flush`・`drain` も偽物で、
// 呼ばれた順を記録する。
//
// あえてやらなかったこと：
// - 実際の時間を待つこと。偽の時計で、「時間切れ」を、手で起こす。
// - 実 Electron での確認（ウインドウ・終了の要求）。tests/e2e/quit-flush.spec.ts が確かめる。

const TIMEOUT = 100;

/** 手で進める時計。`advance(ms)` で、期限が来た予約を、予約の順に呼ぶ。 */
function fakeTimer(): {
  timer: {
    set(callback: () => void, ms: number): unknown;
    clear(handle: unknown): void;
  };
  advance(ms: number): void;
  pending(): number;
} {
  let now = 0;
  let next = 0;
  const jobs = new Map<number, { at: number; callback: () => void }>();
  return {
    timer: {
      set: (callback, ms) => {
        next += 1;
        jobs.set(next, { at: now + ms, callback });
        return next;
      },
      clear: (handle) => {
        jobs.delete(handle as number);
      },
    },
    advance: (ms) => {
      now += ms;
      for (const [id, job] of [...jobs]) {
        if (job.at <= now) {
          jobs.delete(id);
          job.callback();
        }
      }
    },
    pending: () => jobs.size,
  };
}

/** 約束を、外から解決できるようにする。 */
function deferred(): { promise: Promise<void>; resolve: () => void; reject: (e: unknown) => void } {
  let resolve: () => void = () => undefined;
  let reject: (e: unknown) => void = () => undefined;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/** 待っている約束が、進めるだけ進む。 */
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
};

describe('createFlushCoordinator', () => {
  it('requestId は 1 から増え、send に届く。同じ requestId の応えで done になり、時計が止まる', async () => {
    const clock = fakeTimer();
    const sent: number[] = [];
    const coordinator = createFlushCoordinator({
      send: (payload) => {
        sent.push(payload.requestId);
        return true;
      },
      timeoutMs: TIMEOUT,
      timer: clock.timer,
    });

    const first = coordinator.request();
    expect(sent).toEqual([1]);
    expect(clock.pending()).toBe(1);
    expect(await coordinator.handlers['lifecycle:flushDone']({ requestId: 1 })).toStrictEqual(
      ok(undefined),
    );
    expect(await first).toBe('done');
    expect(clock.pending()).toBe(0);

    const second = coordinator.request();
    expect(sent).toEqual([1, 2]);
    await coordinator.handlers['lifecycle:flushDone']({ requestId: 2 });
    expect(await second).toBe('done');
  });

  it('応えが届かなければ、timeoutMs で timeout になる（それより前は待つ）', async () => {
    const clock = fakeTimer();
    const coordinator = createFlushCoordinator({
      send: () => true,
      timeoutMs: TIMEOUT,
      timer: clock.timer,
    });
    let outcome: string | undefined;

    void coordinator.request().then((value) => {
      outcome = value;
    });
    clock.advance(TIMEOUT - 1);
    await settle();
    expect(outcome).toBeUndefined();

    clock.advance(1);
    await settle();
    expect(outcome).toBe('timeout');
  });

  it('send が false（ウインドウがない・壊れている）なら、待たずに no-window。時計は使わない', async () => {
    const clock = fakeTimer();
    const coordinator = createFlushCoordinator({
      send: () => false,
      timeoutMs: TIMEOUT,
      timer: clock.timer,
    });

    expect(await coordinator.request()).toBe('no-window');
    expect(clock.pending()).toBe(0);
  });

  it('send が例外を投げても（ウインドウが壊れている）、no-window。時計は止める', async () => {
    const clock = fakeTimer();
    const coordinator = createFlushCoordinator({
      send: () => {
        throw new Error('Object has been destroyed');
      },
      timeoutMs: TIMEOUT,
      timer: clock.timer,
    });

    expect(await coordinator.request()).toBe('no-window');
    expect(clock.pending()).toBe(0);
  });

  it('知らない・古い requestId の応えは無視する（待っている依頼は、そのまま）', async () => {
    const clock = fakeTimer();
    const coordinator = createFlushCoordinator({
      send: () => true,
      timeoutMs: TIMEOUT,
      timer: clock.timer,
    });
    let outcome: string | undefined;
    void coordinator.request().then((value) => {
      outcome = value;
    });

    expect(await coordinator.handlers['lifecycle:flushDone']({ requestId: 99 })).toStrictEqual(
      ok(undefined),
    );
    await settle();
    expect(outcome).toBeUndefined();

    clock.advance(TIMEOUT);
    await settle();
    expect(outcome).toBe('timeout');
    // 時間切れのあとに届いた応えも、無視する（例外にならない）
    expect(await coordinator.handlers['lifecycle:flushDone']({ requestId: 1 })).toStrictEqual(
      ok(undefined),
    );
  });
});

function makeGate(overrides: {
  flush?: () => Promise<unknown>;
  drain?: () => Promise<void>;
  onError?: (error: unknown) => void;
}): {
  gate: ReturnType<typeof createQuitGate>;
  clock: ReturnType<typeof fakeTimer>;
  log: string[];
} {
  const clock = fakeTimer();
  const log: string[] = [];
  const gate = createQuitGate({
    flush: () => {
      log.push('flush');
      return overrides.flush?.() ?? Promise.resolve('done');
    },
    drain: () => {
      log.push('drain');
      return overrides.drain?.() ?? Promise.resolve();
    },
    timeoutMs: TIMEOUT,
    onError: (error) => {
      log.push(`error:${error instanceof Error ? error.message : String(error)}`);
      overrides.onError?.(error);
    },
    timer: clock.timer,
  });
  return { gate, clock, log };
}

const eventOf = (log: string[]): { preventDefault(): void } => ({
  preventDefault: () => {
    log.push('prevent');
  },
});

describe('createQuitGate', () => {
  it('最初の要求は、止めて、flush → drain → proceed の順に進む', async () => {
    const { gate, log } = makeGate({});

    gate.guard(eventOf(log), () => {
      log.push('proceed');
    });
    await settle();

    expect(log).toEqual(['prevent', 'flush', 'drain', 'proceed']);
  });

  it('終わったあとは、時計の予約が残らない（待ちが、先に終わっても、時間切れの予約を取り消す）', async () => {
    const { gate, clock, log } = makeGate({});

    gate.guard(eventOf(log), () => {
      log.push('proceed');
    });
    await settle();

    expect(log).toEqual(['prevent', 'flush', 'drain', 'proceed']);
    expect(clock.pending()).toBe(0);
  });

  it('onError が例外を投げても、終了は止まらない（報告の失敗は、無視する）', async () => {
    const { gate, log } = makeGate({
      flush: () => Promise.reject(new Error('flush失敗')),
      onError: () => {
        throw new Error('報告の失敗');
      },
    });

    gate.guard(eventOf(log), () => {
      log.push('proceed');
    });
    await settle();

    expect(log.at(-1)).toBe('proceed');
    expect(log).toContain('drain');
  });

  it('flush が終わるまで drain は始めず、drain が終わるまで proceed しない', async () => {
    const flushing = deferred();
    const draining = deferred();
    const { gate, log } = makeGate({
      flush: () => flushing.promise,
      drain: () => draining.promise,
    });

    gate.guard(eventOf(log), () => {
      log.push('proceed');
    });
    await settle();
    expect(log).toEqual(['prevent', 'flush']);

    flushing.resolve();
    await settle();
    expect(log).toEqual(['prevent', 'flush', 'drain']);

    draining.resolve();
    await settle();
    expect(log).toEqual(['prevent', 'flush', 'drain', 'proceed']);
  });

  it('flush が timeoutMs で終わらなくても、drain へ進む（時計が止まるまで、ほかを待たない）', async () => {
    const { gate, clock, log } = makeGate({ flush: () => new Promise<void>(() => undefined) });

    gate.guard(eventOf(log), () => {
      log.push('proceed');
    });
    await settle();
    clock.advance(TIMEOUT - 1);
    await settle();
    expect(log).toEqual(['prevent', 'flush']);

    clock.advance(1);
    await settle();
    expect(log).toEqual(['prevent', 'flush', 'drain', 'proceed']);
  });

  it('drain が timeoutMs で終わらなくても、proceed する', async () => {
    const { gate, clock, log } = makeGate({ drain: () => new Promise<void>(() => undefined) });

    gate.guard(eventOf(log), () => {
      log.push('proceed');
    });
    await settle();
    expect(log).toEqual(['prevent', 'flush', 'drain']);

    clock.advance(TIMEOUT);
    await settle();
    expect(log).toEqual(['prevent', 'flush', 'drain', 'proceed']);
  });

  it('flush・drain が例外を投げても、onError に渡して、drain・proceed へ進む', async () => {
    const { gate, log } = makeGate({
      flush: () => Promise.reject(new Error('flush失敗')),
      drain: () => Promise.reject(new Error('drain失敗')),
    });

    gate.guard(eventOf(log), () => {
      log.push('proceed');
    });
    await settle();

    expect(log).toEqual([
      'prevent',
      'flush',
      'error:flush失敗',
      'drain',
      'error:drain失敗',
      'proceed',
    ]);
  });

  it('flush・drain が、同期で例外を投げても、同じ', async () => {
    const clock = fakeTimer();
    const log: string[] = [];
    const gate = createQuitGate({
      flush: () => {
        throw new Error('同期のflush失敗');
      },
      drain: () => {
        throw new Error('同期のdrain失敗');
      },
      timeoutMs: TIMEOUT,
      onError: (error) => {
        log.push(`error:${error instanceof Error ? error.message : String(error)}`);
      },
      timer: clock.timer,
    });

    gate.guard(eventOf(log), () => {
      log.push('proceed');
    });
    await settle();

    expect(log).toEqual(['prevent', 'error:同期のflush失敗', 'error:同期のdrain失敗', 'proceed']);
  });

  it('待っている間の 2 回目の要求は、止めるだけ（flush・drain・proceed は、先の 1 回だけ）', async () => {
    const flushing = deferred();
    const { gate, log } = makeGate({ flush: () => flushing.promise });

    gate.guard(eventOf(log), () => {
      log.push('proceed1');
    });
    gate.guard(eventOf(log), () => {
      log.push('proceed2');
    });
    await settle();
    expect(log).toEqual(['prevent', 'prevent', 'flush']);

    flushing.resolve();
    await settle();

    expect(log).toEqual(['prevent', 'prevent', 'flush', 'drain', 'proceed1']);
  });

  it('終わったあとの要求は、止めず、何もしない（proceed が起こした 2 回目の要求が、そのまま通る）', async () => {
    const { gate, log } = makeGate({});
    gate.guard(eventOf(log), () => {
      log.push('proceed');
    });
    await settle();
    log.length = 0;

    gate.guard(eventOf(log), () => {
      log.push('proceed again');
    });
    await settle();

    expect(log).toEqual([]);
  });

  it('proceed が例外を投げても、onError に渡す（未処理の拒否にならない）', async () => {
    const { gate, log } = makeGate({});

    gate.guard(eventOf(log), () => {
      throw new Error('proceed失敗');
    });
    await settle();

    expect(log.at(-1)).toBe('error:proceed失敗');
  });
});
