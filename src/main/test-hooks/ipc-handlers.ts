import { IPC_INVOKE_CHANNELS } from '../../shared/ipc/channels.ts';
import type { IpcInvokeChannel } from '../../shared/ipc/channels.ts';
import type { IpcOutput } from '../../shared/ipc/contract.ts';
import { err, ok } from '../../shared/result.ts';
import type { AppError } from '../../shared/types/errors.ts';
import type { IpcHandler, IpcHandlers } from '../ipc/register.ts';
import { errorMessage } from '../ipc/report.ts';

// 試験用ビルドだけの、IPC の処理の差し替え（詳細設計§7.1「IPC の処理の差し替え」、テスト計画書§5.21）。
// 呼ぶのは、src/main/index.ts の `if (__READER_TEST_HOOKS__)` の中だけ。本番ビルドでは、ここは呼ばれず、バンドルから消える。
// 実Electronの試験は、`app.evaluate` で、main の globalThis に置いたこの状態を読み書きして、経路ごとの処理の動きを決める。
// 呼ばれた経路と入力、処理が投げた例外も、ここに記録され、試験が読む。
//
// あえてやらなかったこと：
// - 試験が `ipcMain.handle` で、処理を直接置くこと。`registerIpc` を通らないので、送信元の検査と入力の検証が、
//   本物の配線で確かめられない。ここの処理は、`registerIpc` に渡すので、検証を通った呼び出しだけが、処理に届く。
// - 試験用だけの経路（`test:echo` など）を足すこと。経路の契約（詳細設計§6.2）に、本番に残らない経路が入り、
//   `registerIpc` が、`IPC_INVOKE_CHANNELS` の経路だけを登録する作りも崩れる。24 の経路そのものに、処理を差し込む。
// - 差し込む動きを、関数で受けること。`app.evaluate` に渡す関数は、文字列にされて main に送られ、外の変数が見えない。
//   動きは、名前（`kind`）と値で受ける。
// - 本番の処理を、常に上書きすること。差し込みがない経路は、本番の処理を呼ぶ。M2-07 以降の、本番の処理を通す実Electronの
//   試験が、試験用の処理に置き換わらないようにする。
// - 入力の写しを取ること。入力は、`registerIpc` の検証関数が作った新しいオブジェクトで、画面の側の値とは、つながっていない。
// - 記録の数の上限。上限を超えた分を捨てると、「届かなかった」ことを確かめる試験が、黙って少なく数えて通ってしまう
//   （security-log.ts と同じ理由）。
// - 置き場所の名前を、`READER_TEST_` で始めること。その接頭辞は、環境変数の名前の決まりで、本番に出てはならない名前の
//   目印（scripts/build-modes.test.ts）。ここは globalThis のキーで、試験用ビルドにしか入らない。

/** 試験が読み書きする、置き場所（main の globalThis のキー）。試験の補助 `tests/e2e/support/reader-app.ts` が、同じ名前で読む。 */
export const IPC_TEST_KEY = '__readerIpcTest';

/** 差し込みも本番の処理もない経路が、返す失敗の `detail`。「処理がまだない」ことを、試験に見せる。 */
const NO_HANDLER_DETAIL = '試験用ビルド：この経路の処理は、まだない';

/**
 * 試験が、経路の処理に差し込む動き。
 * `ok`：値を、成功として返す（`value` を省くと、値のない成功）。`fail`：失敗を、そのまま返す。
 * `throw`：例外を投げる（受け口が、`IO` の失敗にそろえる。詳細設計§6.5）。
 */
export type IpcTestBehavior =
  | { readonly kind: 'ok'; readonly value?: unknown }
  | { readonly kind: 'fail'; readonly error: AppError }
  | { readonly kind: 'throw'; readonly message: string };

/** 処理に届いた呼び出し。 */
export interface IpcTestCall {
  readonly channel: IpcInvokeChannel;
  readonly input: unknown;
}

/** `onUnexpectedError` が受けた例外。 */
export interface IpcTestError {
  readonly channel: IpcInvokeChannel;
  readonly message: string;
}

/** 試験が読み書きする状態。 */
export interface IpcTestState {
  /** 経路ごとの、差し込んだ動き。消す（`delete`）か `undefined` に戻すと、差し込みを外す。 */
  readonly behaviors: Partial<Record<IpcInvokeChannel, IpcTestBehavior | undefined>>;
  /** 処理に届いた呼び出し（古い順）。送信元・引数の数・入力の検証で止まった呼び出しは、処理に届かないので、入らない。 */
  readonly calls: IpcTestCall[];
  /** `onUnexpectedError` が受けた例外（古い順）。 */
  readonly errors: IpcTestError[];
}

export interface IpcTestHook {
  /** 24 の経路すべての処理。`registerIpc` に渡す。 */
  readonly handlers: IpcHandlers;
  /** `registerIpc` の `onUnexpectedError` から呼ぶ（記録に残す）。 */
  readonly onUnexpectedError: (channel: IpcInvokeChannel, error: unknown) => void;
}

/** 経路の処理を、1 つ作る。呼ばれると、入力を記録し、差し込んだ動き、本番の処理、「処理がない」失敗の順に、使う。 */
function handlerFor<C extends IpcInvokeChannel>(
  channel: C,
  state: IpcTestState,
  production: Partial<IpcHandlers>,
): IpcHandler<C> {
  return (input) => {
    state.calls.push({ channel, input });
    const behavior = state.behaviors[channel];
    if (behavior !== undefined) {
      switch (behavior.kind) {
        case 'ok':
          // 差し込んだ値の型は、試験が決める（呼び出しの先の型に合っているかは、検査しない）
          return Promise.resolve(ok(behavior.value as IpcOutput<C>));
        case 'fail':
          return Promise.resolve(err(behavior.error));
        case 'throw':
          return Promise.reject(new Error(behavior.message));
      }
    }
    const real = production[channel];
    if (real !== undefined) return real(input);
    return Promise.resolve(err({ code: 'IO', detail: NO_HANDLER_DETAIL }));
  };
}

/**
 * 状態を作り、`target`（main では globalThis）の `IPC_TEST_KEY` に置いて、`registerIpc` に渡す部品を返す。
 * 置いた状態は、列挙されない（globalThis の持ち物を数える処理に混ざらない）。
 * 同じ対象にもう一度置くと、置き換わる（前の状態は、読めなくなる）。
 * `production` は、本番の処理（いまは空）。差し込みがない経路で、呼ばれる。
 */
export function installIpcTest(target: object, production: Partial<IpcHandlers>): IpcTestHook {
  const state: IpcTestState = { behaviors: {}, calls: [], errors: [] };
  Object.defineProperty(target, IPC_TEST_KEY, {
    value: state,
    enumerable: false,
    writable: false,
    configurable: true,
  });

  // 24 の経路すべての処理を、一覧から作る。型は、繰り返しでは、全部の経路が揃ったと分からないので、変換する
  // （揃っていることは、試験が、24 すべてについて確かめる）。
  const handlers = Object.fromEntries(
    IPC_INVOKE_CHANNELS.map((channel) => [channel, handlerFor(channel, state, production)]),
  ) as unknown as IpcHandlers;

  return {
    handlers,
    onUnexpectedError: (channel, error) => {
      state.errors.push({ channel, message: errorMessage(error) });
    },
  };
}
