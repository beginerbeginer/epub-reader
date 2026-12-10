import { APP_SCHEME } from '../../shared/constants.ts';
import { withAppCsp } from './csp.ts';
import { isAllowedRequestUrl } from './policy.ts';
import type { SecurityOptions, SecuritySession } from './types.ts';

// セッションの設定（詳細設計§7.2）：通信の遮断、CSP、権限。
// 要求を判定したら、先に答え（callback）を返してから、observer に知らせる。observer は試験用ビルドだけが渡す記録の受け口で、
// それが例外を投げても、要求が答えを待ったまま宙に浮かないようにするため。

function isAppUrl(rawUrl: string): boolean {
  try {
    return new URL(rawUrl).protocol === `${APP_SCHEME}:`;
  } catch {
    return false;
  }
}

/**
 * 通信を遮断し、`app:` の応答に CSP を付け、権限の要求をすべて拒否する。
 *
 * あえてやらなかったこと：CSP を、開発サーバーの応答に付けること。Vite が HTML に差し込むインラインのスクリプト
 * （React の Fast Refresh）が、`script-src 'self'` で動かなくなる。CSP の検証は、`app://ui` から読む試験用ビルドで行う。
 */
export function installSecurity(session: SecuritySession, options: SecurityOptions): void {
  const { devServerOrigin, observer } = options;

  session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    if (isAllowedRequestUrl(details.url, devServerOrigin)) {
      callback({ cancel: false });
      return;
    }
    callback({ cancel: true });
    observer?.({ kind: 'request-blocked', url: details.url, resourceType: details.resourceType });
  });

  session.webRequest.onHeadersReceived((details, callback) => {
    if (!isAppUrl(details.url)) {
      callback({});
      return;
    }
    callback({ responseHeaders: withAppCsp(details.responseHeaders) });
  });

  session.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    callback(false);
    observer?.({
      kind: 'permission-denied',
      permission,
      origin: details.requestingUrl,
      phase: 'request',
    });
  });

  session.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    observer?.({ kind: 'permission-denied', permission, origin: requestingOrigin, phase: 'check' });
    return false;
  });
}
