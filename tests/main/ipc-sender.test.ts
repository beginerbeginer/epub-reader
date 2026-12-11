import { describe, expect, it } from 'vitest';
import { createSenderCheck } from '../../src/main/ipc/sender.ts';
import type { InvokeEventLike, SenderFrameLike } from '../../src/main/ipc/sender.ts';
import { isAllowedNavigation, isTrustedPageUrl } from '../../src/main/security/policy.ts';

// IPC の送信元の検査（詳細設計§6.5）。Electron を起こさず、`event` の、使う部分だけの偽物を渡して、答えを見る。
// 実Electronで、本当に信頼できる画面だけが通ることは、M2-05c2 の実 Electron の試験（tests/e2e/ipc-wiring.spec.ts）が確かめる。
//
// あえてやらなかったこと：
// - 実在しそうなホスト名の網羅。信頼するのは「自アプリの画面」だけで、悪い URL の一覧は持たない。
//   信頼するものを細かく確かめ、信頼しないものは、種類（スキーム、前方一致の抜け道、解析できない形）ごとに確かめる。
// - 画面の URL の、前後の空白の扱い。Chromium が渡す URL は、整った形で、空白は付かない

const WINDOW_ID = 7;
const OTHER_WINDOW_ID = 8;
const DEV = 'http://localhost:5173';
const APP_PAGE = 'app://ui/index.html';

function topFrame(url: string): SenderFrameLike {
  return { url, parent: null };
}

function eventOf(frame: SenderFrameLike | null, senderId: number = WINDOW_ID): InvokeEventLike {
  return { sender: { id: senderId }, senderFrame: frame };
}

function checkOf(devServerOrigin: string | null = null): (event: InvokeEventLike) => boolean {
  return createSenderCheck({ trustedContentsId: () => WINDOW_ID, devServerOrigin });
}

describe('isTrustedPageUrl：信頼する画面の URL', () => {
  it.each([
    'app://ui/index.html',
    'app://ui/',
    'app://ui',
    'app://ui/adapters/foliate/e2e-host.html',
    'app://ui/assets/index-abc123.js',
    'APP://ui/index.html',
  ])('信頼する：%s', (url) => {
    expect(isTrustedPageUrl(url, null)).toBe(true);
  });

  it.each([
    // 前方一致の抜け道（ホスト・ポート・認証情報が、別のもの）
    'app://ui.example.com/',
    'app://ui@example.com/',
    'app://ui:8080/',
    'app://uix/',
    'app://UI/index.html',
    // 自アプリの、画面以外のホスト（本・表紙）と、ホストのない形
    `app://book/${'a'.repeat(64)}`,
    `app://cover/${'a'.repeat(64)}`,
    'app://other/anything',
    'app:///index.html',
    'app:ui/index.html',
    // 別のスキーム
    'blob:app://ui/6f1f7a53-4a52-4a5c-9d52-0d3b5d4b8c11',
    'about:blank',
    'about:srcdoc',
    'https://example.com/',
    'http://localhost:5173/',
    'file:///Users/me/index.html',
    'data:text/html,<p>x</p>',
    'javascript:alert(1)',
    'devtools://devtools/bundled/devtools_app.html',
    'chrome-error://chromewebdata/',
    // 解析できない形
    '',
    'ui',
    '/index.html',
    'not a url',
  ])('信頼しない：%s', (url) => {
    expect(isTrustedPageUrl(url, null)).toBe(false);
  });

  it.each([
    'http://localhost:5173/',
    'http://localhost:5173',
    'http://localhost:5173/index.html',
    'HTTP://LOCALHOST:5173/x',
  ])('開発サーバーがあるとき、そのページを信頼する：%s', (url) => {
    expect(isTrustedPageUrl(url, DEV)).toBe(true);
  });

  it.each([
    'http://localhost:5174/',
    'http://127.0.0.1:5173/',
    'http://localhost.example.com:5173/',
    'http://user:pw@localhost:5173/',
    'http://user@localhost:5173/',
    'https://localhost:5173/',
    'ws://localhost:5173/',
    'wss://localhost:5173/',
    'http://localhost/',
    'blob:http://localhost:5173/6f1f7a53-4a52-4a5c-9d52-0d3b5d4b8c11',
    'file:///Users/me/index.html',
    'https://example.com/',
  ])('開発サーバーがあっても、信頼しない：%s', (url) => {
    expect(isTrustedPageUrl(url, DEV)).toBe(false);
  });

  it('開発サーバーがあっても、自アプリの画面は、変わらず信頼する', () => {
    expect(isTrustedPageUrl(APP_PAGE, DEV)).toBe(true);
    expect(isTrustedPageUrl('app://ui.example.com/', DEV)).toBe(false);
  });

  it.each(['', 'not a url', 'ftp://localhost:5173/', 'app://ui/', 'localhost:5173'])(
    '開発サーバーのオリジンが、http・https の URL でないとき（%s）、開発サーバーのページは、信頼しない',
    (origin) => {
      expect(isTrustedPageUrl('http://localhost:5173/', origin)).toBe(false);
    },
  );

  it('最上位のフレームの遷移を許す URL と、同じ答えを返す（遷移の許可と、送信元の信頼が、食い違わない）', () => {
    const urls = [
      APP_PAGE,
      'app://ui/',
      'app://ui.example.com/',
      'app://ui@example.com/',
      'app://ui:8080/',
      'app://book/x',
      'blob:app://ui/6f1f7a53-4a52-4a5c-9d52-0d3b5d4b8c11',
      'about:blank',
      'about:srcdoc',
      'http://localhost:5173/',
      'http://localhost:5174/',
      'https://example.com/',
      'file:///x',
      '',
      'not a url',
    ];
    for (const origin of [null, DEV]) {
      for (const url of urls) {
        expect(isTrustedPageUrl(url, origin), `${url} / ${String(origin)}`).toBe(
          isAllowedNavigation(url, true, origin),
        );
      }
    }
  });
});

describe('createSenderCheck：メインウインドウの、最上位のフレームの、自アプリの画面だけを信頼する', () => {
  it('メインウインドウ（id が一致）の、最上位のフレームで、URL が自アプリの画面なら、信頼する', () => {
    expect(checkOf()(eventOf(topFrame(APP_PAGE)))).toBe(true);
  });

  it('senderFrame が null（フレームが、もう消えたあとの呼び出し）なら、信頼しない', () => {
    expect(checkOf()(eventOf(null))).toBe(false);
  });

  it('メインウインドウでない webContents（id が違う）からの呼び出しは、画面が自アプリでも、信頼しない', () => {
    expect(checkOf()(eventOf(topFrame(APP_PAGE), OTHER_WINDOW_ID))).toBe(false);
    expect(checkOf()(eventOf(topFrame(APP_PAGE), 0))).toBe(false);
    expect(checkOf()(eventOf(topFrame(APP_PAGE), -1))).toBe(false);
  });

  it('メインウインドウがまだない間（trustedContentsId が null）は、何も信頼しない', () => {
    const check = createSenderCheck({ trustedContentsId: () => null, devServerOrigin: null });
    expect(check(eventOf(topFrame(APP_PAGE)))).toBe(false);
    expect(check(eventOf(topFrame(APP_PAGE), 0))).toBe(false);
  });

  it('メインウインドウの id は、呼び出しのたびに読む（ウインドウができたあとから、信頼する。閉じたあとは、信頼しない）', () => {
    let current: number | null = null;
    const check = createSenderCheck({ trustedContentsId: () => current, devServerOrigin: null });
    expect(check(eventOf(topFrame(APP_PAGE)))).toBe(false);
    current = WINDOW_ID;
    expect(check(eventOf(topFrame(APP_PAGE)))).toBe(true);
    current = null;
    expect(check(eventOf(topFrame(APP_PAGE)))).toBe(false);
  });

  it('最上位でないフレーム（iframe）からの呼び出しは、URL が自アプリの画面でも、信頼しない', () => {
    const iframe: SenderFrameLike = { url: APP_PAGE, parent: topFrame(APP_PAGE) };
    expect(checkOf()(eventOf(iframe))).toBe(false);
  });

  it('本文の iframe（blob: の URL。親は自アプリの画面）からの呼び出しは、信頼しない', () => {
    const body: SenderFrameLike = {
      url: 'blob:app://ui/6f1f7a53-4a52-4a5c-9d52-0d3b5d4b8c11',
      parent: topFrame(APP_PAGE),
    };
    expect(checkOf()(eventOf(body))).toBe(false);
  });

  it('孫のフレームも、信頼しない', () => {
    const grandchild: SenderFrameLike = {
      url: APP_PAGE,
      parent: { url: APP_PAGE, parent: topFrame(APP_PAGE) },
    };
    expect(checkOf()(eventOf(grandchild))).toBe(false);
  });

  it.each([
    'https://example.com/',
    'file:///Users/me/index.html',
    'app://ui.example.com/',
    'app://ui@example.com/',
    'app://ui:8080/',
    `app://book/${'a'.repeat(64)}`,
    'blob:app://ui/6f1f7a53-4a52-4a5c-9d52-0d3b5d4b8c11',
    'about:blank',
    '',
    'not a url',
  ])('最上位のフレームでも、URL が自アプリの画面でなければ（%s）、信頼しない', (url) => {
    expect(checkOf()(eventOf(topFrame(url)))).toBe(false);
  });

  it('開発サーバーがあるとき、そのページの最上位のフレームを、信頼する。ないときは、信頼しない', () => {
    const page = topFrame('http://localhost:5173/');
    expect(checkOf(DEV)(eventOf(page))).toBe(true);
    expect(checkOf(null)(eventOf(page))).toBe(false);
  });

  it('開発サーバーがあるときも、別のポート・別のホストは信頼せず、iframe・別の webContents・消えたフレームも信頼しない', () => {
    const check = checkOf(DEV);
    expect(check(eventOf(topFrame('http://localhost:5174/')))).toBe(false);
    expect(check(eventOf(topFrame('http://127.0.0.1:5173/')))).toBe(false);
    expect(
      check(eventOf({ url: 'http://localhost:5173/', parent: topFrame('http://localhost:5173/') })),
    ).toBe(false);
    expect(check(eventOf(topFrame('http://localhost:5173/'), OTHER_WINDOW_ID))).toBe(false);
    expect(check(eventOf(null))).toBe(false);
  });
});
