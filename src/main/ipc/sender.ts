import { isTrustedPageUrl } from '../security/policy.ts';

// IPC の送信元の検査（詳細設計§6.5）。Electron に依存しない。
//
// Electron の `event`（`IpcMainInvokeEvent`）と `WebFrameMain` の、使う部分だけの型を受ける。試験が、本物の Electron なしに、
// 偽物を渡して答えを見るため。本物の `event` は、この型に代入できる（src/main/index.ts の型検査が確かめる。配線は M2-05c2）。
//
// あえてやらなかったこと：
// - webContents を、オブジェクトの同一性（`===`）で比べること。id で比べれば、偽物でも試験でき、閉じたウインドウの
//   オブジェクトを抱え続けることもない。
// - フレームの `origin` で比べること。`app:` の origin は、WHATWG の URL では 'null' になり、別のスキームの `null` と区別できない
//   （詳細設計§7.2）。URL を解析して、スキーム・ホスト名・ポート・認証情報で比べる（`isTrustedPageUrl`）。
// - フレームの URL の、前方一致での比較。`app://ui.example.com/` や `app://ui@example.com/` が通ってしまう。

/** `WebFrameMain` の、使う部分。 */
export interface SenderFrameLike {
  readonly url: string;
  /** 親のフレーム。最上位のフレームは `null`。 */
  readonly parent: SenderFrameLike | null;
}

/** `IpcMainInvokeEvent` の、使う部分。 */
export interface InvokeEventLike {
  readonly sender: { readonly id: number };
  /** 呼び出したフレーム。フレームが消えたあとは `null`。 */
  readonly senderFrame: SenderFrameLike | null;
}

export interface SenderCheckOptions {
  /** メインウインドウの `webContents.id`。ウインドウがまだない間は `null`（すべて断る）。呼び出しのたびに読む。 */
  readonly trustedContentsId: () => number | null;
  /** 開発時（`pnpm dev`）の、開発サーバーのオリジン。配布した .app と試験用ビルドでは `null`（詳細設計§7.1）。 */
  readonly devServerOrigin: string | null;
}

/**
 * 呼び出しが、信頼できる送信元からかを答える関数を作る。次のすべてが成り立つときだけ、真：
 * フレームがある、メインウインドウの `webContents` からである、最上位のフレームである、フレームの URL が自アプリの画面である。
 */
export function createSenderCheck(
  options: SenderCheckOptions,
): (event: InvokeEventLike) => boolean {
  return (event) => {
    const frame = event.senderFrame;
    if (frame === null) return false;
    // ウインドウがまだない間は null が返り、どの id とも等しくない（すべて断る）
    if (event.sender.id !== options.trustedContentsId()) return false;
    if (frame.parent !== null) return false;
    return isTrustedPageUrl(frame.url, options.devServerOrigin);
  };
}
