import { ok } from '../../shared/result.ts';
import type { IpcHandlers } from '../ipc/register.ts';

// 終了時の保存待ち（詳細設計§7.4「main の側」。M2-06b）。Electron に依存しない：画面へ送る関数・時計は、呼ぶ側が渡す
// （試験では偽物を渡す）。
//
// あえてやらなかったこと：
// - 保存の待ちを、終了の確認ダイアログにすること。利用者に、待たせる理由がない。
// - 待ちの上限を、全体で 1 つにすること。画面への依頼（①）と、書き込みの列（②）は、別の相手を待つので、それぞれに上限を置く。
//   最悪でも `timeoutMs` の 2 倍。
// - 待ちの間に来た 2 回目の要求を、数えて、あとから足すこと。先の待ちが終われば、終了もウインドウも、続く。
// - 保存に失敗したときの、終了の取りやめ。未保存の選択肢（基本設計§6.4）は M5。いまは、失敗を `onError` に渡して、終える。

/** 時計。予約（`set`）と取り消し（`clear`）。試験が、偽物を渡して、手で進める。 */
export interface Timer {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const systemTimer: Timer = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

export type FlushOutcome = 'done' | 'timeout' | 'no-window';

export interface FlushCoordinator {
  /** 画面に、保存を頼む。同じ `requestId` の応え（`lifecycle:flushDone`）を、`timeoutMs` まで待つ。 */
  request(): Promise<FlushOutcome>;
  /** `lifecycle:flushDone` の処理（IPC に登録する）。成功を返す。知らない・古い `requestId` は、無視する。 */
  readonly handlers: Pick<IpcHandlers, 'lifecycle:flushDone'>;
}

export interface FlushCoordinatorDeps {
  /** 画面へ送る。ウインドウがない・壊れているときは `false`（例外でもよい）。 */
  readonly send: (payload: { requestId: number }) => boolean;
  readonly timeoutMs: number;
  readonly timer?: Timer;
}

export function createFlushCoordinator(deps: FlushCoordinatorDeps): FlushCoordinator {
  const timer = deps.timer ?? systemTimer;
  let lastRequestId = 0;
  // 応えを待っている依頼。応えが来たら、時計を止めて、done にする
  const waiting = new Map<number, () => void>();

  return {
    request: () => {
      lastRequestId += 1;
      const requestId = lastRequestId;
      return new Promise<FlushOutcome>((resolve) => {
        // 送る前に登録する：応えが、送った直後に届いても、取りこぼさない
        const handle = timer.set(() => {
          waiting.delete(requestId);
          resolve('timeout');
        }, deps.timeoutMs);
        waiting.set(requestId, () => {
          timer.clear(handle);
          waiting.delete(requestId);
          resolve('done');
        });
        let sent: boolean;
        try {
          sent = deps.send({ requestId });
        } catch {
          sent = false;
        }
        if (!sent) {
          timer.clear(handle);
          waiting.delete(requestId);
          resolve('no-window');
        }
      });
    },
    handlers: {
      'lifecycle:flushDone': ({ requestId }) => {
        waiting.get(requestId)?.();
        return Promise.resolve(ok(undefined));
      },
    },
  };
}

export interface QuitEventLike {
  preventDefault(): void;
}

export interface QuitGate {
  /**
   * 終了の要求（`before-quit`）と、ウインドウを閉じる操作（`close`）の、どちらも通す。最初の要求は、止めて、保存を待ってから、
   * `proceed`（もう 1 度、終了・閉じる操作を起こす）を呼ぶ。待っている間の要求は、止めるだけ。終わったあとの要求は、通す。
   */
  guard(event: QuitEventLike, proceed: () => void): void;
}

export interface QuitGateDeps {
  /** 画面に保存を頼む（`FlushCoordinator.request`）。 */
  readonly flush: () => Promise<unknown>;
  /** 書き込みのキューが空になるのを待つ。データフォルダの束が使えないときは、すぐ終わる。 */
  readonly drain: () => Promise<unknown>;
  readonly timeoutMs: number;
  /** 失敗・例外を受ける（終了は、止めない）。 */
  readonly onError?: (error: unknown) => void;
  readonly timer?: Timer;
}

type GateState = 'idle' | 'flushing' | 'done';

export function createQuitGate(deps: QuitGateDeps): QuitGate {
  const timer = deps.timer ?? systemTimer;
  const report = (error: unknown): void => {
    try {
      deps.onError?.(error);
    } catch {
      // 報告の失敗で、終了を止めない
    }
  };
  let state: GateState = 'idle';

  // `run` を、`timeoutMs` まで待つ。例外（同期も、拒否も）は報告して、先へ進む。
  const bounded = async (run: () => Promise<unknown>): Promise<void> => {
    let handle: unknown;
    const expired = new Promise<void>((resolve) => {
      handle = timer.set(resolve, deps.timeoutMs);
    });
    try {
      await Promise.race([Promise.resolve().then(run), expired]);
    } catch (error) {
      report(error);
    } finally {
      timer.clear(handle);
    }
  };

  const wait = async (proceed: () => void): Promise<void> => {
    await bounded(deps.flush);
    await bounded(deps.drain);
    state = 'done';
    try {
      proceed();
    } catch (error) {
      report(error);
    }
  };

  return {
    guard: (event, proceed) => {
      if (state === 'done') return;
      event.preventDefault();
      if (state === 'flushing') return;
      state = 'flushing';
      void wait(proceed);
    },
  };
}
