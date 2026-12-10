// main のセキュリティ設定（詳細設計§7.2）の型。実行時の中身を持たない。
//
// Electron の Session・WebContents そのものではなく、使う部分だけの型を受ける。
// 試験が、本物の Electron を起こさずに、記録するだけの偽物を渡して、登録された受け口を直接呼べるようにするため。
// 本物の session・webContents は、この型に代入できる（src/main/index.ts の型検査が確かめる）。

/** 止めた・断ったことの記録（詳細設計§7.2）。 */
export type SecurityEvent =
  | { kind: 'request-blocked'; url: string; resourceType: string }
  | { kind: 'permission-denied'; permission: string; origin: string; phase: 'request' | 'check' }
  | { kind: 'navigation-blocked'; url: string; isMainFrame: boolean }
  | { kind: 'window-open-denied'; url: string };

export interface SecurityOptions {
  /** 開発時（pnpm dev）の、開発サーバーのオリジン（例：http://localhost:5173）。配布した .app と試験用ビルドでは null */
  readonly devServerOrigin: string | null;
  /** 止めた・断ったことの受け口。試験用ビルドだけが渡す（本番では渡さず、何も起きない） */
  readonly observer?: (event: SecurityEvent) => void;
}

export type ResponseHeaders = Record<string, string[]>;

/** installSecurity が使う、Electron の Session の部分 */
export interface SecuritySession {
  readonly webRequest: {
    onBeforeRequest(
      filter: { urls: string[] },
      listener: (
        details: { url: string; resourceType: string },
        callback: (response: { cancel: boolean }) => void,
      ) => void,
    ): void;
    onHeadersReceived(
      listener: (
        details: { url: string; responseHeaders?: ResponseHeaders },
        callback: (response: { responseHeaders?: ResponseHeaders }) => void,
      ) => void,
    ): void;
  };
  setPermissionRequestHandler(
    handler: (
      webContents: unknown,
      permission: string,
      callback: (granted: boolean) => void,
      details: { requestingUrl: string },
    ) => void,
  ): void;
  setPermissionCheckHandler(
    handler: (webContents: unknown, permission: string, requestingOrigin: string) => boolean,
  ): void;
}

/** 遷移の通知（will-navigate・will-frame-navigate）の、使う部分 */
export interface NavigationEvent {
  readonly url: string;
  readonly isMainFrame: boolean;
  preventDefault(): void;
}

/** guardWebContents が使う、Electron の WebContents の部分 */
export interface GuardedContents {
  on(
    event: 'will-navigate' | 'will-frame-navigate',
    listener: (event: NavigationEvent) => void,
  ): unknown;
  setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' }): void;
}
