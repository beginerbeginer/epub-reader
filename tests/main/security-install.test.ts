import { describe, expect, it, vi } from 'vitest';
import { APP_CSP } from '../../src/main/security/csp.ts';
import { installSecurity } from '../../src/main/security/install-security.ts';
import type { SecurityEvent, SecuritySession } from '../../src/main/security/types.ts';

// セッションの設定（詳細設計§7.2）：通信の遮断、CSP、権限。Electron の session を、記録するだけの偽物に替えて、
// 登録された受け口を取り出し、直接呼んで確かめる。判定そのもの（どの URL を通すか）は security-policy.test.ts が確かめるので、
// ここでは、判定の結果が、受け口の応答（cancel、ヘッダ、許可・拒否）と observer の通知に、正しくつながっているかを見る。
//
// あえてやらなかったこと：本物の Electron の session を使うこと。本物でしか確かめられないこと（通信が実際に止まる、
// 権限の要求が実際に拒否される）は、M1-05c・M1-05d の実Electronの試験が確かめる。

type Headers = Record<string, string[]>;
type RequestListener = (
  details: { url: string; resourceType: string },
  callback: (response: { cancel: boolean }) => void,
) => void;
type HeadersListener = (
  details: { url: string; responseHeaders?: Headers },
  callback: (response: { responseHeaders?: Headers }) => void,
) => void;
type PermissionRequestHandler = (
  webContents: unknown,
  permission: string,
  callback: (granted: boolean) => void,
  details: { requestingUrl: string },
) => void;
type PermissionCheckHandler = (
  webContents: unknown,
  permission: string,
  requestingOrigin: string,
) => boolean;

interface Fake {
  readonly session: SecuritySession;
  readonly beforeRequest: {
    filter?: { urls: string[] };
    listener?: RequestListener;
    count: number;
  };
  readonly headersReceived: { listener?: HeadersListener; count: number };
  readonly permission: { request?: PermissionRequestHandler; check?: PermissionCheckHandler };
}

function fakeSession(): Fake {
  const beforeRequest: Fake['beforeRequest'] = { count: 0 };
  const headersReceived: Fake['headersReceived'] = { count: 0 };
  const permission: Fake['permission'] = {};
  const session: SecuritySession = {
    webRequest: {
      onBeforeRequest(filter, listener) {
        beforeRequest.filter = filter;
        beforeRequest.listener = listener;
        beforeRequest.count += 1;
      },
      onHeadersReceived(listener) {
        headersReceived.listener = listener;
        headersReceived.count += 1;
      },
    },
    setPermissionRequestHandler(handler) {
      permission.request = handler;
    },
    setPermissionCheckHandler(handler) {
      permission.check = handler;
    },
  };
  return { session, beforeRequest, headersReceived, permission };
}

function installed(
  options: { devServerOrigin?: string | null; observer?: (event: SecurityEvent) => void } = {},
): Fake {
  const fake = fakeSession();
  installSecurity(fake.session, {
    devServerOrigin: options.devServerOrigin ?? null,
    ...(options.observer ? { observer: options.observer } : {}),
  });
  return fake;
}

function decide(fake: Fake, url: string, resourceType = 'xhr'): { cancel: boolean }[] {
  const answers: { cancel: boolean }[] = [];
  fake.beforeRequest.listener?.({ url, resourceType }, (response) => answers.push(response));
  return answers;
}

function respond(
  fake: Fake,
  url: string,
  responseHeaders?: Headers,
): { responseHeaders?: Headers }[] {
  const answers: { responseHeaders?: Headers }[] = [];
  fake.headersReceived.listener?.(
    responseHeaders ? { url, responseHeaders } : { url },
    (response) => answers.push(response),
  );
  return answers;
}

describe('installSecurity：通信の遮断', () => {
  it('すべてのURLを対象にして、1回だけ登録する', () => {
    const fake = installed();

    expect(fake.beforeRequest.count).toBe(1);
    expect(fake.beforeRequest.filter).toStrictEqual({ urls: ['<all_urls>'] });
  });

  it.each([
    'app://ui/index.html',
    `app://book/${'a'.repeat(64)}`,
    'data:text/plain,hello',
    'devtools://devtools/bundled/devtools_app.html',
    'blob:app://ui/6f1f7a53-4a52-4a5c-9d52-0d3b5d4b8c11',
  ])('許可するURL（%s）は、取り消さない。observer にも知らせない', (url) => {
    const observer = vi.fn();
    const fake = installed({ observer });

    expect(decide(fake, url)).toStrictEqual([{ cancel: false }]);
    expect(observer).not.toHaveBeenCalled();
  });

  it.each([
    ['https://example.com/', 'xhr'],
    ['http://127.0.0.1:8080/', 'script'],
    ['ws://example.com/socket', 'webSocket'],
    ['file:///etc/passwd', 'mainFrame'],
    ['ftp://example.com/', 'other'],
    ['not a url', 'other'],
    ['http://localhost:5173/', 'xhr'],
  ])(
    '許可しないURL（%s）は取り消し、observer に request-blocked（URL と種類つき）を渡す',
    (url, resourceType) => {
      const events: SecurityEvent[] = [];
      const fake = installed({ observer: (event) => events.push(event) });

      expect(decide(fake, url, resourceType)).toStrictEqual([{ cancel: true }]);
      expect(events).toStrictEqual([{ kind: 'request-blocked', url, resourceType }]);
    },
  );

  it('開発サーバーのオリジンを渡したときだけ、そのオリジンを通す', () => {
    const dev = installed({ devServerOrigin: 'http://localhost:5173' });
    const prod = installed({ devServerOrigin: null });

    expect(decide(dev, 'http://localhost:5173/src/main.tsx')).toStrictEqual([{ cancel: false }]);
    expect(decide(dev, 'ws://localhost:5173/')).toStrictEqual([{ cancel: false }]);
    expect(decide(dev, 'http://localhost:5174/')).toStrictEqual([{ cancel: true }]);
    expect(decide(dev, 'https://example.com/')).toStrictEqual([{ cancel: true }]);
    expect(decide(prod, 'http://localhost:5173/src/main.tsx')).toStrictEqual([{ cancel: true }]);
  });

  it('observer がなくても動く（本番は、observer を渡さない）', () => {
    const fake = installed();

    expect(decide(fake, 'https://example.com/')).toStrictEqual([{ cancel: true }]);
    expect(decide(fake, 'app://ui/index.html')).toStrictEqual([{ cancel: false }]);
  });

  it('observer が例外を投げても、先に判定を返してある（要求が宙に浮かない）', () => {
    const fake = installed({
      observer: () => {
        throw new Error('observer is broken');
      },
    });
    const answers: { cancel: boolean }[] = [];

    expect(() =>
      fake.beforeRequest.listener?.({ url: 'https://example.com/', resourceType: 'xhr' }, (r) =>
        answers.push(r),
      ),
    ).toThrow('observer is broken');
    expect(answers).toStrictEqual([{ cancel: true }]);
  });

  it('判定のたびに、callback を1回だけ呼ぶ', () => {
    const fake = installed();
    const callback = vi.fn();

    fake.beforeRequest.listener?.({ url: 'app://ui/x', resourceType: 'script' }, callback);
    fake.beforeRequest.listener?.({ url: 'https://x.example/', resourceType: 'script' }, callback);

    expect(callback).toHaveBeenCalledTimes(2);
  });
});

describe('installSecurity：CSP', () => {
  it('応答のヘッダの受け口を、1回だけ登録する', () => {
    expect(installed().headersReceived.count).toBe(1);
  });

  it.each([
    'app://ui/index.html',
    `app://book/${'b'.repeat(64)}`,
    `app://cover/${'b'.repeat(64)}`,
    'app://other/x',
  ])('app: の応答（%s）に、CSP を付ける。ほかのヘッダは残す', (url) => {
    const fake = installed();

    expect(respond(fake, url, { 'Content-Type': ['text/html; charset=utf-8'] })).toStrictEqual([
      {
        responseHeaders: {
          'Content-Type': ['text/html; charset=utf-8'],
          'Content-Security-Policy': [APP_CSP],
        },
      },
    ]);
  });

  it('応答が持つ CSP は、アプリの CSP に置き換える（大文字小文字を問わない）', () => {
    const fake = installed();

    expect(
      respond(fake, 'app://ui/index.html', {
        'content-security-policy': ["default-src *; script-src 'unsafe-inline'"],
      }),
    ).toStrictEqual([{ responseHeaders: { 'Content-Security-Policy': [APP_CSP] } }]);
  });

  it('ヘッダが1つもない応答にも、CSP を付ける', () => {
    const fake = installed();

    expect(respond(fake, 'app://ui/index.html')).toStrictEqual([
      { responseHeaders: { 'Content-Security-Policy': [APP_CSP] } },
    ]);
  });

  it.each([
    'http://localhost:5173/index.html',
    'ws://localhost:5173/',
    'devtools://devtools/bundled/devtools_app.html',
    'data:text/html,hi',
    'blob:app://ui/6f1f7a53-4a52-4a5c-9d52-0d3b5d4b8c11',
    'not a url',
  ])(
    'app: でない応答（%s）は、変えない（開発サーバーの応答に付けると、Vite のインラインのスクリプトが動かなくなる）',
    (url) => {
      const fake = installed({ devServerOrigin: 'http://localhost:5173' });

      expect(respond(fake, url, { 'Content-Type': ['text/html'] })).toStrictEqual([{}]);
    },
  );

  it('CSP の付与を、observer に知らせない', () => {
    const observer = vi.fn();
    const fake = installed({ observer });

    respond(fake, 'app://ui/index.html', {});

    expect(observer).not.toHaveBeenCalled();
  });
});

describe('installSecurity：権限', () => {
  it.each([
    'media',
    'geolocation',
    'notifications',
    'clipboard-read',
    'fullscreen',
    'openExternal',
    'unknown',
    '',
  ])(
    '権限の要求（%j）は、常に拒否し、observer に permission-denied（phase: request）を渡す',
    (permission) => {
      const events: SecurityEvent[] = [];
      const fake = installed({ observer: (event) => events.push(event) });
      const callback = vi.fn();

      fake.permission.request?.({}, permission, callback, { requestingUrl: 'app://ui/index.html' });

      expect(callback).toHaveBeenCalledExactlyOnceWith(false);
      expect(events).toStrictEqual([
        { kind: 'permission-denied', permission, origin: 'app://ui/index.html', phase: 'request' },
      ]);
    },
  );

  it.each(['media', 'geolocation', 'notifications', 'clipboard-read', 'fullscreen', 'unknown'])(
    '権限の確認（%j）は、常に false を返し、observer に permission-denied（phase: check）を渡す',
    (permission) => {
      const events: SecurityEvent[] = [];
      const fake = installed({ observer: (event) => events.push(event) });

      expect(fake.permission.check?.({}, permission, 'app://ui')).toBe(false);
      expect(events).toStrictEqual([
        { kind: 'permission-denied', permission, origin: 'app://ui', phase: 'check' },
      ]);
    },
  );

  it('要求元が、自アプリでも、拒否する', () => {
    const fake = installed();
    const callback = vi.fn();

    fake.permission.request?.({}, 'media', callback, { requestingUrl: 'app://ui/index.html' });

    expect(callback).toHaveBeenCalledExactlyOnceWith(false);
    expect(fake.permission.check?.({}, 'media', 'app://ui')).toBe(false);
  });

  it('observer がなくても動く', () => {
    const fake = installed();
    const callback = vi.fn();

    fake.permission.request?.({}, 'camera', callback, { requestingUrl: 'https://example.com/' });

    expect(callback).toHaveBeenCalledExactlyOnceWith(false);
    expect(fake.permission.check?.({}, 'camera', 'https://example.com')).toBe(false);
  });

  it('observer が例外を投げても、先に拒否してある', () => {
    const fake = installed({
      observer: () => {
        throw new Error('observer is broken');
      },
    });
    const callback = vi.fn();

    expect(() =>
      fake.permission.request?.({}, 'media', callback, { requestingUrl: 'app://ui/' }),
    ).toThrow('observer is broken');
    expect(callback).toHaveBeenCalledExactlyOnceWith(false);
  });
});
