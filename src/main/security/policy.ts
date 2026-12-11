import {
  APP_HOST_UI,
  APP_SCHEME,
  DEV_SERVER_URL_ENV,
  EXTERNAL_URL_MAX_LENGTH,
} from '../../shared/constants.ts';

// 通信の遮断・遷移・外部リンク・開発サーバーの判定（詳細設計§7.2）。Electron に依存しない。URL の文字列を受けて、真偽を返す。
//
// 比較は、`new URL()` で解析した部品（スキーム・ホスト名・ポート・認証情報）で行い、文字列の前方一致では行わない。
// 前方一致は、`app://ui.example.com/`・`app://ui@example.com/`・`http://localhost:51730/` のような形で通ってしまう。
// `app:` は、WHATWG の URL では `origin` が 'null' になるので、`origin` でも比べられない。
//
// あえてやらなかったこと：解析できないURLを、通すこと。解析できないものは、すべて止める側に倒す。
// 通すのは、許可の一覧にあるものだけで、悪いURLの一覧は持たない。

const HTTP_PROTOCOLS = ['http:', 'https:'];
// 開発サーバーのページと同じ側に開く WebSocket（ホットリロード）。http の開発サーバーには ws、https には wss
const DEV_SERVER_SOCKET_PROTOCOL: Readonly<Record<string, string>> = {
  'http:': 'ws:',
  'https:': 'wss:',
};

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/** 開発サーバーのオリジンを解析する。http・https のURLでなければ null（開発サーバーなし。何も通さない側に倒す） */
function parseDevServer(devServerOrigin: string | null): URL | null {
  if (devServerOrigin === null) return null;
  const devServer = parseUrl(devServerOrigin);
  if (devServer === null || !HTTP_PROTOCOLS.includes(devServer.protocol)) return null;
  return devServer;
}

/** 自アプリの画面（app://ui/…）か。ポートと認証情報がつくものは、別のもの（`app://ui:8080/`、`app://ui@example.com/`） */
function isOwnAppUrl(url: URL): boolean {
  return (
    url.protocol === `${APP_SCHEME}:` &&
    url.hostname === APP_HOST_UI &&
    url.port === '' &&
    url.username === '' &&
    url.password === ''
  );
}

/** 開発サーバーと、ホスト名・ポートが同じで、認証情報のないURLか（スキームは見ない） */
function isSameServer(url: URL, devServer: URL): boolean {
  return (
    url.hostname === devServer.hostname &&
    url.port === devServer.port &&
    url.username === '' &&
    url.password === ''
  );
}

/** 開発サーバーのページ（http・https。スキームも同じ）か */
function isDevServerPage(url: URL, devServer: URL | null): boolean {
  return devServer !== null && url.protocol === devServer.protocol && isSameServer(url, devServer);
}

/** 開発サーバーとの WebSocket（ホットリロード）か */
function isDevServerSocket(url: URL, devServer: URL | null): boolean {
  return (
    devServer !== null &&
    url.protocol === DEV_SERVER_SOCKET_PROTOCOL[devServer.protocol] &&
    isSameServer(url, devServer)
  );
}

/** `blob:<埋め込まれたURL>` の、埋め込まれたURLが、自アプリか開発サーバーのページか */
function isOwnBlob(url: URL, devServer: URL | null): boolean {
  // blob: のURLは、`origin` を、埋め込まれたURLから決める。ただし app: は、origin が 'null' なので、自分で取り出して調べる
  const inner = parseUrl(url.pathname);
  return inner !== null && (isOwnAppUrl(inner) || isDevServerPage(inner, devServer));
}

/**
 * 通信の遮断（`onBeforeRequest`）で通してよいか。通すのは：
 * `app:`・`data:`・`devtools:`、埋め込まれたURLが自アプリの `blob:`、開発時だけ、開発サーバー（ページと WebSocket）。
 */
export function isAllowedRequestUrl(rawUrl: string, devServerOrigin: string | null): boolean {
  const url = parseUrl(rawUrl);
  if (url === null) return false;
  const devServer = parseDevServer(devServerOrigin);
  switch (url.protocol) {
    case `${APP_SCHEME}:`:
    case 'data:':
    case 'devtools:':
      return true;
    case 'blob:':
      return isOwnBlob(url, devServer);
    case 'http:':
    case 'https:':
      return isDevServerPage(url, devServer);
    case 'ws:':
    case 'wss:':
      return isDevServerSocket(url, devServer);
    default:
      return false;
  }
}

/**
 * 遷移（`will-navigate`・`will-frame-navigate`）を許してよいか。許すのは、自アプリ（`app://ui/…`）と、開発時の開発サーバー。
 * サブフレームには、これに加えて、本文の読み込みに使う `blob:app://ui/…` と `about:blank`・`about:srcdoc` を許す。
 */
export function isAllowedNavigation(
  rawUrl: string,
  isMainFrame: boolean,
  devServerOrigin: string | null,
): boolean {
  if (!isMainFrame && (rawUrl === 'about:blank' || rawUrl === 'about:srcdoc')) return true;
  const url = parseUrl(rawUrl);
  if (url === null) return false;
  const devServer = parseDevServer(devServerOrigin);
  if (isOwnAppUrl(url) || isDevServerPage(url, devServer)) return true;
  return !isMainFrame && url.protocol === 'blob:' && isOwnBlob(url, devServer);
}

/**
 * IPC の送信元として信頼する画面の URL か（詳細設計§6.5）。信頼するのは、自アプリの画面（`app://ui/…`）と、
 * 開発時だけ、開発サーバーのページ。最上位のフレームの遷移に許す URL（`isAllowedNavigation` の主フレーム）と、同じ集合になる。
 *
 * あえてやらなかったこと：`isAllowedNavigation(url, true, …)` を呼ぶだけにすること。遷移の許可と、IPC の送信元の信頼は、
 * 別の問いで、遷移に許す URL が増えても、送信元は増やしたくない。いまは同じ集合で、食い違わないことは、試験が見張る。
 */
export function isTrustedPageUrl(rawUrl: string, devServerOrigin: string | null): boolean {
  const url = parseUrl(rawUrl);
  if (url === null) return false;
  return isOwnAppUrl(url) || isDevServerPage(url, parseDevServer(devServerOrigin));
}

/**
 * 外部リンクの検査。OSへ渡してよければ、解析したあとのURL（`URL.href`）を返す。だめなら null。
 * 渡すのは、元の文字列ではなく `href`：`new URL()` が取り除く改行・タブや、スキームの大文字小文字の違いを、OSに持ち込まない。
 */
export function parseExternalUrl(value: unknown): string | null {
  // 文字列だけ（IPC の引数は、型の違う値で来うる）。URL や String のオブジェクトも、文字列ではないので断る
  if (typeof value !== 'string') return null;
  // 長さは、解析の前に数える（解析が消す改行を、大量に詰めて、上限をすり抜けられないように）
  if (value.length > EXTERNAL_URL_MAX_LENGTH) return null;
  const url = parseUrl(value);
  if (url === null || !HTTP_PROTOCOLS.includes(url.protocol)) return null;
  return url.href;
}

/**
 * 開発サーバーのオリジンを決める（詳細設計§7.1「開発サーバーの扱い」）。決まらなければ null。
 * 配布した .app と試験用ビルドでは、環境変数があっても見ない。見ると、環境変数ひとつで、
 * 通信の遮断が許してしまうオリジンの、任意のページを表示できてしまう。
 */
export function resolveDevServerOrigin(input: {
  env: Readonly<Record<string, string | undefined>>;
  packaged: boolean;
  testBuild: boolean;
}): string | null {
  if (input.packaged || input.testBuild) return null;
  const value = input.env[DEV_SERVER_URL_ENV];
  if (value === undefined || value === '') return null;
  const url = parseUrl(value);
  if (url === null || !HTTP_PROTOCOLS.includes(url.protocol)) return null;
  return url.origin;
}
