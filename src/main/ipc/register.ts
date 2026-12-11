import { IPC_INVOKE_CHANNELS } from '../../shared/ipc/channels.ts';
import type { IpcInvokeChannel } from '../../shared/ipc/channels.ts';
import type { IpcInput, IpcOutput } from '../../shared/ipc/contract.ts';
import { parseIpcInput } from '../../shared/ipc/input.ts';
import { err } from '../../shared/result.ts';
import type { Result } from '../../shared/result.ts';
import type { AppError } from '../../shared/types/errors.ts';
import { invalid } from '../../shared/validation.ts';
import type { InvokeEventLike } from './sender.ts';

// 経路の登録の部品（詳細設計§6.5）。送信元の検査 → 引数の数 → 入力の検証 → 処理、の順に調べて、結果を `Result` で返す。
// Electron に依存しない（`ipcMain` の、使う部分だけの型を受ける）。試験が、偽物を渡して、登録された受け口を直接呼ぶため。
//
// あえてやらなかったこと：
// - 処理に、event を渡すこと。処理が、送信元に依存しないようにする。送信元の検査は、ここの 1 か所で済ませる。
// - 例外のメッセージ・スタックを、`detail` に入れること。パスや内部の名前が、画面に出る。元の例外は、`onUnexpectedError`
//   （main のログ用）に渡す。
// - 例外を、そのまま投げ返すこと。`ipcMain.handle` が投げた例外は、画面の側で、メッセージつきの失敗になる（Electron の仕様）。
//   失敗は、すべて `Result` にそろえる（詳細設計§6.1）。
// - 報告の失敗（`onUnexpectedError` が投げること）を、応答に載せること。報告は、応答の邪魔をしない。

/** 経路ごとの処理。検証ずみの入力を受けて、`Result` を返す。token・bookId が有効かは、処理が決める。 */
export type IpcHandler<C extends IpcInvokeChannel> = (
  input: IpcInput<C>,
) => Promise<Result<IpcOutput<C>, AppError>>;

export type IpcHandlers = { readonly [C in IpcInvokeChannel]: IpcHandler<C> };

/** `ipcMain` の、使う部分。 */
export interface IpcMainLike {
  handle(channel: string, listener: (event: InvokeEventLike, ...args: unknown[]) => unknown): void;
}

export interface RegisterIpcOptions {
  readonly ipcMain: IpcMainLike;
  /** 呼び出しの送信元が、信頼できるか（`createSenderCheck` が返す関数）。 */
  readonly isTrustedSender: (event: InvokeEventLike) => boolean;
  /** 処理を渡した経路だけを登録する。渡さなかった経路は、登録しない。 */
  readonly handlers: Partial<IpcHandlers>;
  /** 処理が投げた例外を受ける（ログ用。画面には渡らない）。 */
  readonly onUnexpectedError?: (channel: IpcInvokeChannel, error: unknown) => void;
}

/** 例外のときに、画面へ返す `detail`。固定の文言で、例外の中身を含めない。 */
const UNEXPECTED_DETAIL = '処理中に予期しない例外が起きた';
/** `ipcRenderer.invoke(channel, payload)` の、payload の数。 */
const PAYLOAD_ARGS_MAX = 1;

function report(options: RegisterIpcOptions, channel: IpcInvokeChannel, error: unknown): void {
  try {
    options.onUnexpectedError?.(channel, error);
  } catch {
    // 報告の失敗は、応答に載せない（上の「あえてやらなかったこと」）
  }
}

function listenerFor<C extends IpcInvokeChannel>(
  channel: C,
  handler: IpcHandler<C>,
  options: RegisterIpcOptions,
): (event: InvokeEventLike, ...args: unknown[]) => Promise<Result<IpcOutput<C>, AppError>> {
  return async (event, ...args) => {
    try {
      if (!options.isTrustedSender(event)) {
        return err(invalid('sender: 信頼する画面からの呼び出しではない'));
      }
      if (args.length > PAYLOAD_ARGS_MAX) {
        return err(invalid('args: 引数は 1 つまででなければならない'));
      }
      const parsed = parseIpcInput(channel, args[0]);
      if (!parsed.ok) return err(parsed.error);
      return await handler(parsed.value);
    } catch (error) {
      report(options, channel, error);
      return err({ code: 'IO', detail: UNEXPECTED_DETAIL });
    }
  };
}

// 型引数 C は、経路名と、その経路の処理（IpcHandler<C>）の対応を、本体の中で保つために要る。
// シグネチャには 1 回しか現れないが、外すと、24 経路の処理の型の和集合になり、`listenerFor` に渡せない。
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- 上の理由
function registerChannel<C extends IpcInvokeChannel>(
  channel: C,
  options: RegisterIpcOptions,
): void {
  const handler = options.handlers[channel];
  if (handler === undefined) return;
  options.ipcMain.handle(channel, listenerFor(channel, handler, options));
}

/** 処理を渡した経路を、`ipcMain.handle` に登録する。 */
export function registerIpc(options: RegisterIpcOptions): void {
  for (const channel of IPC_INVOKE_CHANNELS) registerChannel(channel, options);
}
