import { describe, expect, it } from 'vitest';
import { acquireSingleInstance } from '../../src/main/lifecycle/single-instance.ts';

// 単一インスタンス（詳細設計§7.1「単一インスタンス」。M2-06a）。`app`・ウインドウは偽物で、呼ばれた操作を順に記録する。
//
// あえてやらなかったこと：
// - 実 Electron での起動の確認。tests/e2e/single-instance.spec.ts が確かめる（2 つ目が、ウインドウを開かずに終わる）。
// - 前面に出た結果（実際のウインドウの最小化・フォーカスの状態）。仮想画面では当てにならない。ここでは、呼んだ操作を見る。

type Listener = () => void;

function fakeApp(lockResult: boolean): {
  app: {
    requestSingleInstanceLock(): boolean;
    on(event: 'second-instance', listener: Listener): unknown;
  };
  lockCalls: () => number;
  listeners: () => Listener[];
} {
  let lockCalls = 0;
  const listeners: Listener[] = [];
  return {
    app: {
      requestSingleInstanceLock: () => {
        lockCalls += 1;
        return lockResult;
      },
      on: (_event, listener) => {
        listeners.push(listener);
        return undefined;
      },
    },
    lockCalls: () => lockCalls,
    listeners: () => listeners,
  };
}

function fakeWindow(minimized: boolean): {
  window: {
    isMinimized(): boolean;
    restore(): void;
    show(): void;
    focus(): void;
  };
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    window: {
      isMinimized: () => minimized,
      restore: () => {
        calls.push('restore');
      },
      show: () => {
        calls.push('show');
      },
      focus: () => {
        calls.push('focus');
      },
    },
  };
}

describe('acquireSingleInstance', () => {
  it('ロックを取れたら acquired。ロックの要求は 1 回だけ、second-instance の受け手を 1 つ登録する', () => {
    const fake = fakeApp(true);

    const result = acquireSingleInstance({ app: fake.app, window: () => null });

    expect(result).toBe('acquired');
    expect(fake.lockCalls()).toBe(1);
    expect(fake.listeners()).toHaveLength(1);
  });

  it('ロックを取れなければ refused。second-instance の受け手は登録しない', () => {
    const fake = fakeApp(false);

    const result = acquireSingleInstance({ app: fake.app, window: () => null });

    expect(result).toBe('refused');
    expect(fake.lockCalls()).toBe(1);
    expect(fake.listeners()).toEqual([]);
  });

  it('second-instance を受けたら、最小化されていれば戻して、表示して、フォーカスを移す（この順）', () => {
    const fake = fakeApp(true);
    const window = fakeWindow(true);
    acquireSingleInstance({ app: fake.app, window: () => window.window });

    fake.listeners()[0]?.();

    expect(window.calls).toEqual(['restore', 'show', 'focus']);
  });

  it('最小化されていなければ、戻さずに、表示して、フォーカスを移す', () => {
    const fake = fakeApp(true);
    const window = fakeWindow(false);
    acquireSingleInstance({ app: fake.app, window: () => window.window });

    fake.listeners()[0]?.();

    expect(window.calls).toEqual(['show', 'focus']);
  });

  it('受けるたびに、そのときのウインドウを見る：ウインドウがまだない・閉じたあと（null）は何もせず、できたあとは前面に出す', () => {
    const fake = fakeApp(true);
    const window = fakeWindow(false);
    let current: ReturnType<typeof fakeWindow>['window'] | null = null;
    acquireSingleInstance({ app: fake.app, window: () => current });

    fake.listeners()[0]?.();
    expect(window.calls).toEqual([]);

    current = window.window;
    fake.listeners()[0]?.();
    expect(window.calls).toEqual(['show', 'focus']);

    current = null;
    fake.listeners()[0]?.();
    expect(window.calls).toEqual(['show', 'focus']);
  });
});
