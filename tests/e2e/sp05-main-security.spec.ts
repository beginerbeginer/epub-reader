import { createServer, get } from 'node:http';
import type { AddressInfo } from 'node:net';
import { APP_UI_ENTRY_URL } from '../../src/shared/constants.ts';
import { expect, test, type ReaderApp } from './support/reader-app.ts';

// SP-05（M1-05b）：main のセキュリティ設定と、`app` プロトコルを、実Electronで確かめる（docs/06 §3 SP-05、詳細設計§7.1〜§7.3）。
// 各部品の判定（どの URL を許すか、どの経路を拒むか）は、コンポーネントテスト（tests/main/、tests/unit/）で網羅している。
// ここで確かめるのは、実Electronでしか分からない、次の3つ。
//   ① 配線：起動の順序どおりに、スキームの登録・セキュリティ設定・プロトコルのハンドラが、本物の session と
//      WebContents に付き、画面が app://ui/index.html から出る。
//   ② Chromium の URL 解析のあとに届く URL でも、データの外を読めない（Node の `new URL` と同じ結果とは限らない）。
//   ③ 画面から、本物の通信・遷移・新規窓・権限・インラインのスクリプトが、止まる。
//
// あえてやらなかったこと：
// - 本と表紙の中身を返す試験。ここでは、データフォルダの置き場を使わず、拒否の判定だけを見る。中身を返すところは、
//   一時フォルダを使うコンポーネントテスト（tests/main/app-protocol.test.ts）が、3 MB の本のストリームも含めて確かめている。
//   実Electronで、置いた本のバイト列が届くことと、本が表示されることは、tests/e2e/sp05-book-display.spec.ts（M1-05c）が確かめる。
// - 通信を止めた層（onBeforeRequest か CSP か）の見分け。どちらも、画面から見れば「届かない」だけで、試験は、
//   外へ出ないこと（遮断の結果）を確かめる。層ごとの働きは、MT が確かめる。止めた記録を受ける差し込み口（observer）を
//   実Electronで使う試験は、M1-05d（#81）が行う。
// - iframe と sendBeacon の遮断。完了を、決まった事象で待てない（iframe は、止められても load が来ることがあり、
//   sendBeacon は、結果が返らない）。待ち時間で済ませると不安定になるので、MT に任せる。

/** 画面（renderer）の中で使う、ブラウザの機能の、型だけの宣言。このフォルダの型検査は DOM を持たない。 */
interface PageResponse {
  readonly status: number;
  text(): Promise<string>;
}
interface PageEventTarget {
  addEventListener(
    type: string,
    listener: (event: { readonly violatedDirective: string }) => void,
    options?: { readonly once?: boolean },
  ): void;
}
interface PageElement {
  textContent: string;
}
interface PageWebSocket {
  onopen: (() => void) | null;
  onerror: (() => void) | null;
}
interface PageImage {
  onload: (() => void) | null;
  onerror: (() => void) | null;
  src: string;
}
interface PageGlobals {
  readonly isSecureContext: boolean;
  readonly location: { href: string; readonly origin: string };
  readonly document: PageEventTarget & {
    createElement(tag: string): PageElement;
    querySelector(selector: string): PageElement | null;
    readonly head: { append(element: PageElement): void };
  };
  readonly navigator: {
    readonly permissions: {
      query(descriptor: { name: string }): Promise<{ readonly state: string }>;
    };
    readonly geolocation: {
      getCurrentPosition(
        success: () => void,
        failure: (error: { readonly code: number }) => void,
      ): void;
    };
  };
  readonly Notification: { requestPermission(): Promise<string> };
  readonly WebSocket: new (url: string) => PageWebSocket;
  readonly Image: new () => PageImage;
  fetch(url: string): Promise<PageResponse>;
  open(url: string, target?: string): unknown;
  eval(code: string): unknown;
  __pwned?: boolean;
}

/** 画面から fetch した結果。通らなかった（CORS・CSP・遮断で拒まれた）ときは 'failed'。 */
type PageFetchResult = { readonly status: number; readonly body: string } | 'failed';

/** 画面から、URL を順に fetch して、応答の状態と本文を返す。 */
function fetchFromPage(
  reader: ReaderApp,
  urls: readonly string[],
): Promise<Record<string, PageFetchResult>> {
  return reader.window.evaluate(async (targets) => {
    const page = globalThis as unknown as PageGlobals;
    const results: Record<string, PageFetchResult> = {};
    for (const target of targets) {
      try {
        const response = await page.fetch(target);
        results[target] = { status: response.status, body: await response.text() };
      } catch {
        results[target] = 'failed';
      }
    }
    return results;
  }, urls);
}

/** 外へ出ないことを確かめるための、手元のサーバー。届いた要求のパスを覚える。 */
interface Beacon {
  /** `http://127.0.0.1:<port>` */
  readonly origin: string;
  /** 届いた要求のパス。 */
  readonly received: string[];
  close(): Promise<void>;
}

// 1×1 の GIF。画像の読み込みが「届いたかどうか」を、onload と onerror で見分けるために返す
const TINY_GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

async function startBeacon(): Promise<Beacon> {
  const received: string[] = [];
  const server = createServer((request, response) => {
    received.push(request.url ?? '');
    // CORS で断られたのが、通信が止まった理由にならないように、許可しておく
    response.setHeader('access-control-allow-origin', '*');
    response.setHeader('content-type', 'image/gif');
    response.end(TINY_GIF);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${String(port)}`,
    received,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}

/** 手元のサーバーに、試験のプロセスから要求を出す。サーバーが動いていて、要求が記録されることの確認（対照）に使う。 */
function requestFromTest(url: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    get(url, (response) => {
      response.resume();
      response.once('end', resolve);
    }).once('error', reject);
  });
}

/** 手元のサーバーを動かして、試験の本体に渡す。試験の終わりに、必ず止める。対照として、サーバーが要求を記録することも確かめる。 */
async function withBeacon(body: (beacon: Beacon) => Promise<void>): Promise<void> {
  const beacon = await startBeacon();
  try {
    await requestFromTest(`${beacon.origin}/control`);
    expect(beacon.received, '対照：試験のプロセスからの要求は、サーバーに届く').toEqual([
      '/control',
    ]);
    beacon.received.length = 0;
    await body(beacon);
  } finally {
    await beacon.close();
  }
}

/** main の globalThis に置く、遷移の記録。evaluate の関数の中だけで使う。 */
interface NavigationRecord {
  readonly url: string;
  readonly prevented: boolean;
}
interface NavigationHolder {
  __sp05Navigations: NavigationRecord[];
}

/**
 * 画面が遷移しようとしたことを、main で記録する。この記録の登録は、設計の `guardWebContents` の登録のあとなので、
 * ここで読む `defaultPrevented` は、ガードの判断のあとの値になる。
 * 記録するのは `will-frame-navigate`。Electron は、メインフレームの遷移でも、先にこれを出し、これが止められると、
 * `will-navigate` を出さずに遷移をやめる（試験で確かめた）。`will-navigate` を見張ると、止まったことを見逃す。
 */
async function recordNavigations(reader: ReaderApp): Promise<void> {
  await reader.app.evaluate(({ BrowserWindow }) => {
    const holder = globalThis as unknown as NavigationHolder;
    holder.__sp05Navigations = [];
    const contents = BrowserWindow.getAllWindows()[0]?.webContents;
    if (contents === undefined) throw new Error('ウインドウが無い');
    contents.on('will-frame-navigate', (event) => {
      holder.__sp05Navigations.push({ url: event.url, prevented: event.defaultPrevented });
    });
  });
}

function readNavigations(reader: ReaderApp): Promise<NavigationRecord[]> {
  return reader.app.evaluate(() => (globalThis as unknown as NavigationHolder).__sp05Navigations);
}

test.describe('SP-05 main のセキュリティ設定と app プロトコル @spike', () => {
  test.describe('① 配線', () => {
    test('画面は app://ui/index.html から、安全なコンテキストで表示される', async ({
      launchReaderApp,
    }) => {
      const reader = await launchReaderApp();

      await expect(reader.window.getByTestId('hello')).toHaveText('Hello');
      expect(reader.window.url()).toBe(APP_UI_ENTRY_URL);
      const page = await reader.window.evaluate(() => {
        const globals = globalThis as unknown as PageGlobals;
        return { origin: globals.location.origin, secure: globals.isSecureContext };
      });
      // secure: true の登録が効いていること（Web Crypto などが使える）。origin が app://ui であること（本と表紙は別のオリジン）
      expect(page).toEqual({ origin: 'app://ui', secure: true });
    });

    test('CSP が画面で効いている：インラインのスクリプトも eval も動かない', async ({
      launchReaderApp,
    }) => {
      const reader = await launchReaderApp();
      await expect(reader.window.getByTestId('hello')).toHaveText('Hello');

      const outcome = await reader.window.evaluate(
        () =>
          new Promise<{ violated: string; ran: boolean; evalError: string }>((settle) => {
            const page = globalThis as unknown as PageGlobals;
            // 違反の報告は、あとから非同期で届く。届いたときに、スクリプトが動いていないことを見る
            page.document.addEventListener(
              'securitypolicyviolation',
              (event) => {
                let evalError = 'none';
                try {
                  page.eval('1');
                } catch (error) {
                  evalError = error instanceof Error ? error.name : 'unknown';
                }
                settle({
                  violated: event.violatedDirective,
                  ran: page.__pwned === true,
                  evalError,
                });
              },
              { once: true },
            );
            const script = page.document.createElement('script');
            script.textContent = 'globalThis.__pwned = true';
            page.document.head.append(script);
          }),
      );

      expect(outcome).toEqual({ violated: 'script-src-elem', ran: false, evalError: 'EvalError' });
    });
  });

  test.describe('② Chromium の URL 解析のあとでも、データの外を読めない', () => {
    // [何を確かめるか, 画面から出す URL, 返る状態, 返る本文]。本文は、状態の文言だけ（ファイルの中身が混ざらない）。
    // Chromium は、URL を main に渡す前に、`.` と `%2e` の区間を畳む。`%2f` と `%5c` は、そのまま残る。
    // 状態は、判定の順序（詳細設計§7.3）の、どの段で止まるかの記録でもある。
    const REQUESTS: readonly (readonly [string, string, number, string])[] = [
      ['エンコードした / で親へ出る（拒否）', 'app://ui/..%2f..%2fpackage.json', 403, 'Forbidden'],
      [
        '途中のエンコードした / で親へ出る',
        'app://ui/assets/..%2f..%2f..%2fpackage.json',
        403,
        'Forbidden',
      ],
      [
        'エンコードした `..` と / で親へ出る',
        'app://ui/%2e%2e%2f%2e%2e%2fpackage.json',
        403,
        'Forbidden',
      ],
      ['エンコードした `\\` で親へ出る', 'app://ui/%5c..%5cpackage.json', 400, 'Bad Request'],
      ['エンコードした NUL', 'app://ui/index.html%00', 400, 'Bad Request'],
      ['空の区間', 'app://ui//index.html', 400, 'Bad Request'],
      [
        '`%2e%2e` の区間は、Chromium が畳み、画面の外のファイルには届かない',
        'app://ui/%2e%2e/%2e%2e/package.json',
        404,
        'Not Found',
      ],
      ['`..` の区間も、Chromium が畳む', 'app://ui/assets/../../package.json', 404, 'Not Found'],
      ['ファイル名の無い app://ui/', 'app://ui/', 404, 'Not Found'],
      ['無いファイル', 'app://ui/nope.js', 404, 'Not Found'],
      ['知らないホスト', 'app://elsewhere/index.html', 404, 'Not Found'],
      ['bookId の形が違う本', 'app://book/not-a-book-id', 400, 'Bad Request'],
      ['bookId の形が違う表紙', 'app://cover/not-a-book-id', 400, 'Bad Request'],
    ];

    test('どの要求も、決めた状態で断られ、本文に、ファイルの中身が混ざらない。別オリジン（app://book・app://cover）への fetch も、画面から通る', async ({
      launchReaderApp,
    }) => {
      const reader = await launchReaderApp();
      await expect(reader.window.getByTestId('hello')).toHaveText('Hello');

      const results = await fetchFromPage(
        reader,
        REQUESTS.map(([, url]) => url),
      );

      // 'failed' になる要求があれば、その要求は、ハンドラに届く前に、CORS・CSP・遮断のどれかで拒まれている
      // （本と表紙は別のオリジンなので、`corsEnabled` の登録と、CSP の `connect-src` が効いているかも、ここで分かる）
      for (const [description, url, status, body] of REQUESTS) {
        expect(results[url], `${description}：${url}`).toEqual({ status, body });
      }
    });
  });

  test.describe('③ 画面から、外へ出られない', () => {
    test('外のサーバーへの fetch・WebSocket・画像の読み込みは、要求が届く前に止まる', async ({
      launchReaderApp,
    }) => {
      await withBeacon(async (beacon) => {
        const reader = await launchReaderApp();
        await expect(reader.window.getByTestId('hello')).toHaveText('Hello');

        const outcome = await reader.window.evaluate(async (origin) => {
          const page = globalThis as unknown as PageGlobals;
          const fetched = await page.fetch(`${origin}/fetch`).then(
            () => 'reached',
            () => 'blocked',
          );
          const socket = await new Promise<string>((settle) => {
            const connection = new page.WebSocket(`${origin.replace('http', 'ws')}/websocket`);
            connection.onopen = () => {
              settle('reached');
            };
            connection.onerror = () => {
              settle('blocked');
            };
          });
          const image = await new Promise<string>((settle) => {
            const picture = new page.Image();
            picture.onload = () => {
              settle('reached');
            };
            picture.onerror = () => {
              settle('blocked');
            };
            picture.src = `${origin}/image`;
          });
          return { fetched, socket, image };
        }, beacon.origin);

        expect(outcome).toEqual({ fetched: 'blocked', socket: 'blocked', image: 'blocked' });
        expect(beacon.received, 'サーバーには、何も届かない').toEqual([]);
      });
    });

    test('画面を外のページへ遷移させようとしても、遷移の前に止まる', async ({
      launchReaderApp,
    }) => {
      await withBeacon(async (beacon) => {
        const reader = await launchReaderApp();
        await expect(reader.window.getByTestId('hello')).toHaveText('Hello');
        await recordNavigations(reader);
        const target = `${beacon.origin}/navigate`;

        await reader.window.evaluate((url) => {
          (globalThis as unknown as PageGlobals).location.href = url;
        }, target);

        // 遷移の開始が main に届くのを待つ。届いた時点で、ガードが止めている（prevented）
        await expect
          .poll(() => readNavigations(reader))
          .toEqual([{ url: target, prevented: true }]);
        // 画面は、そのまま残る。止められた遷移を、Playwright は、終わらない遷移として覚え、locator は、その終わりを
        // 待ち続ける。このため、画面の中は、locator を通さずに、直接読む
        const page = await reader.window.evaluate(() => {
          const globals = globalThis as unknown as PageGlobals;
          return {
            href: globals.location.href,
            hello: globals.document.querySelector('[data-testid="hello"]')?.textContent,
          };
        });
        expect(page).toEqual({ href: APP_UI_ENTRY_URL, hello: 'Hello' });
        expect(beacon.received, 'サーバーには、何も届かない').toEqual([]);
      });
    });

    test('window.open は、行き先が、外のページでも、自分の画面でも、拒否され、新しいウインドウは開かない', async ({
      launchReaderApp,
    }) => {
      await withBeacon(async (beacon) => {
        const reader = await launchReaderApp();
        await expect(reader.window.getByTestId('hello')).toHaveText('Hello');

        // 拒否されると、window.open は、その場で null を返す
        const opened = await reader.window.evaluate((origin) => {
          const page = globalThis as unknown as PageGlobals;
          return [`${origin}/open`, 'app://ui/index.html'].map((url) =>
            page.open(url, '_blank') === null ? 'denied' : 'opened',
          );
        }, beacon.origin);

        expect(opened).toEqual(['denied', 'denied']);
        const windows = await reader.app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().map((window) => window.webContents.getURL()),
        );
        expect(windows).toEqual([APP_UI_ENTRY_URL]);
        expect(beacon.received, 'サーバーには、何も届かない').toEqual([]);
      });
    });
  });

  test.describe('④ 権限', () => {
    test('通知と位置情報は、要求も確認も拒否される', async ({ launchReaderApp }) => {
      const reader = await launchReaderApp();
      await expect(reader.window.getByTestId('hello')).toHaveText('Hello');

      const outcome = await reader.window.evaluate(async () => {
        const page = globalThis as unknown as PageGlobals;
        const notification = await page.Notification.requestPermission();
        const geolocationState = (await page.navigator.permissions.query({ name: 'geolocation' }))
          .state;
        const geolocationError = await new Promise<number>((settle) => {
          page.navigator.geolocation.getCurrentPosition(
            () => {
              settle(0);
            },
            (error) => {
              settle(error.code);
            },
          );
        });
        return { notification, geolocationState, geolocationError };
      });

      // 位置情報のエラーコード 1 は、PERMISSION_DENIED
      expect(outcome).toEqual({
        notification: 'denied',
        geolocationState: 'denied',
        geolocationError: 1,
      });
    });
  });
});
