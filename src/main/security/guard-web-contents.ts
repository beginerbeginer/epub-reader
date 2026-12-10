import { isAllowedNavigation } from './policy.ts';
import type { GuardedContents, NavigationEvent, SecurityOptions } from './types.ts';

/**
 * webContents ごとの設定（詳細設計§7.2）：遷移と新規窓の拒否。作られるすべての webContents に付ける（§7.1 の 4）。
 *
 * 遷移は、自アプリ以外を `preventDefault()` で止める。`will-navigate` は、サブフレームの遷移を受けないので、
 * サブフレームも受ける `will-frame-navigate` にも、同じ受け口を付ける。
 * 新規窓は、`window.open` も `target="_blank"` も、常に拒否する。外部リンクは、画面の明示操作から
 * `shell:openExternal`（§6）で受ける。
 *
 * 止めてから、observer に知らせる。observer は試験用ビルドだけが渡す記録の受け口で、それが例外を投げても、
 * 遷移が通ってしまわないようにするため。
 */
export function guardWebContents(contents: GuardedContents, options: SecurityOptions): void {
  const { devServerOrigin, observer } = options;

  const guardNavigation = (event: NavigationEvent): void => {
    if (isAllowedNavigation(event.url, event.isMainFrame, devServerOrigin)) return;
    event.preventDefault();
    observer?.({ kind: 'navigation-blocked', url: event.url, isMainFrame: event.isMainFrame });
  };
  contents.on('will-navigate', guardNavigation);
  contents.on('will-frame-navigate', guardNavigation);

  contents.setWindowOpenHandler(({ url }) => {
    observer?.({ kind: 'window-open-denied', url });
    return { action: 'deny' };
  });
}
