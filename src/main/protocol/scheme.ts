import type { Protocol } from 'electron';
import { APP_SCHEME } from '../../shared/constants.ts';

/**
 * app スキームを、権限つきで登録する。`app` の準備完了の前に呼ぶ（詳細設計§7.1 の 3）。
 *
 * `bypassCSP` は付けない。`standard` と `secure` は、`app://ui` を安全なオリジン（Web Crypto が使える）にするため、
 * `supportFetchAPI` は `fetch` のため。`corsEnabled` は、画面（`app://ui`）から、別のホスト名の `app://book/<bookId>` を
 * `fetch` するため（理由と確かめた結果は、詳細設計§7.3）。
 */
export function registerAppScheme(protocol: Pick<Protocol, 'registerSchemesAsPrivileged'>): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
    },
  ]);
}
