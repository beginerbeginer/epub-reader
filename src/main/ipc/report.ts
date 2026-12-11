import type { IpcInvokeChannel } from '../../shared/ipc/channels.ts';

// 処理が投げた例外の、ログ用の 1 行（詳細設計§6.5「配線」）。`registerIpc` の `onUnexpectedError` に渡す。
// 例外は、画面には渡らない（固定の文言の失敗だけが返る）ので、ここで書く 1 行が、処理の失敗を調べる手がかりになる。
// Electron に依存しない。書き出す先（`process.stderr`）は、呼ぶ側（`main/index.ts`）が渡す。試験が、偽物を渡して、書いた行を見るため。
//
// あえてやらなかったこと：
// - スタックを書くこと。パスや内部の名前が、長く並ぶ。メッセージだけで、経路と原因が分かる。
// - ロガーの導入。ロガーは、まだない。必要になった時点で、`write` に、ロガーを渡せばよい。

/** 例外の、ログ用の説明。`Error` はメッセージだけ（名前もスタックも含まない）。それ以外は、文字列にしたもの。 */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 例外を、経路の名前つきの 1 行（改行で終わる）にして、`write` に渡す関数を作る。 */
export function createErrorReporter(
  write: (line: string) => void,
): (channel: IpcInvokeChannel, error: unknown) => void {
  return (channel, error) => {
    write(`IPC の処理が、例外で終わった（${channel}）：${errorMessage(error)}\n`);
  };
}
