import { describe, expect, it, vi } from 'vitest';
import { guardWebContents } from '../../src/main/security/guard-web-contents.ts';
import type { GuardedContents, SecurityEvent } from '../../src/main/security/types.ts';

// webContents ごとの設定（詳細設計§7.2）：遷移の拒否と、新規窓の拒否。Electron の webContents を、記録するだけの偽物に替えて、
// 登録された受け口を取り出し、直接呼んで確かめる。どの URL を通すかの判定は security-policy.test.ts が確かめる。
// ここでは、判定の結果が、preventDefault・応答・observer の通知に、正しくつながっているかを見る。
//
// あえてやらなかったこと：本物の webContents で、本文からの遷移・window.open が止まること。それは M1-05d の実Electronの試験
// （SEC-04。F-10 の本文が、遷移・新規窓を試みる）が確かめる。

interface NavigationEvent {
  url: string;
  isMainFrame: boolean;
  preventDefault: () => void;
}
type NavigationListener = (event: NavigationEvent) => void;
type OpenHandler = (details: { url: string }) => { action: 'deny' };

interface Fake {
  readonly contents: GuardedContents;
  readonly listeners: Map<string, NavigationListener>;
  readonly state: { openHandler?: OpenHandler; openHandlerCount: number };
}

function fakeContents(): Fake {
  const listeners = new Map<string, NavigationListener>();
  const state: Fake['state'] = { openHandlerCount: 0 };
  const contents: GuardedContents = {
    on(event, listener) {
      listeners.set(event, listener);
      return contents;
    },
    setWindowOpenHandler(handler) {
      state.openHandler = handler;
      state.openHandlerCount += 1;
    },
  };
  return { contents, listeners, state };
}

function guarded(
  options: { devServerOrigin?: string | null; observer?: (event: SecurityEvent) => void } = {},
): Fake {
  const fake = fakeContents();
  guardWebContents(fake.contents, {
    devServerOrigin: options.devServerOrigin ?? null,
    ...(options.observer ? { observer: options.observer } : {}),
  });
  return fake;
}

/** 遷移の通知を起こして、止められたか（preventDefault が呼ばれたか）を返す */
function navigate(fake: Fake, eventName: string, url: string, isMainFrame: boolean): boolean {
  const preventDefault = vi.fn();
  const listener = fake.listeners.get(eventName);
  if (!listener) throw new Error(`${eventName} の受け口がない`);
  listener({ url, isMainFrame, preventDefault });
  return preventDefault.mock.calls.length > 0;
}

const NAVIGATION_EVENTS = ['will-navigate', 'will-frame-navigate'] as const;

describe('guardWebContents：遷移', () => {
  it('will-navigate と will-frame-navigate の、2つだけに受け口を付ける', () => {
    const fake = guarded();

    expect([...fake.listeners.keys()].sort()).toStrictEqual([
      'will-frame-navigate',
      'will-navigate',
    ]);
  });

  describe.each(NAVIGATION_EVENTS)('%s', (eventName) => {
    it.each(['app://ui/index.html', 'app://ui/assets/chunk-1.js', 'app://ui/'])(
      '自アプリ（%s）への遷移は止めない',
      (url) => {
        const observer = vi.fn();
        const fake = guarded({ observer });

        expect(navigate(fake, eventName, url, true)).toBe(false);
        expect(observer).not.toHaveBeenCalled();
      },
    );

    it.each([
      'https://example.com/',
      'http://localhost:5173/',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'app://ui.example.com/',
      'app://ui@example.com/',
      'app://book/x',
      'blob:app://ui/6f1f7a53-4a52-4a5c-9d52-0d3b5d4b8c11',
      'about:blank',
      'not a url',
    ])(
      'メインフレームの、自アプリでない遷移（%s）は止め、observer に navigation-blocked を渡す',
      (url) => {
        const events: SecurityEvent[] = [];
        const fake = guarded({ observer: (event) => events.push(event) });

        expect(navigate(fake, eventName, url, true)).toBe(true);
        expect(events).toStrictEqual([{ kind: 'navigation-blocked', url, isMainFrame: true }]);
      },
    );

    it.each([
      'blob:app://ui/6f1f7a53-4a52-4a5c-9d52-0d3b5d4b8c11',
      'about:blank',
      'about:srcdoc',
      'app://ui/index.html',
    ])('サブフレームには、本文の読み込みに使う %s も許す', (url) => {
      const observer = vi.fn();
      const fake = guarded({ observer });

      expect(navigate(fake, eventName, url, false)).toBe(false);
      expect(observer).not.toHaveBeenCalled();
    });

    it.each([
      'https://example.com/',
      'file:///etc/passwd',
      'blob:https://example.com/x',
      'javascript:alert(1)',
    ])('サブフレームでも、外への遷移（%s）は止め、isMainFrame: false で知らせる', (url) => {
      const events: SecurityEvent[] = [];
      const fake = guarded({ observer: (event) => events.push(event) });

      expect(navigate(fake, eventName, url, false)).toBe(true);
      expect(events).toStrictEqual([{ kind: 'navigation-blocked', url, isMainFrame: false }]);
    });

    it('開発サーバーのオリジンは、渡したときだけ通す', () => {
      const dev = guarded({ devServerOrigin: 'http://localhost:5173' });
      const prod = guarded({ devServerOrigin: null });

      expect(navigate(dev, eventName, 'http://localhost:5173/', true)).toBe(false);
      expect(navigate(dev, eventName, 'http://localhost:5174/', true)).toBe(true);
      expect(navigate(prod, eventName, 'http://localhost:5173/', true)).toBe(true);
    });

    it('observer がなくても止める', () => {
      const fake = guarded();

      expect(navigate(fake, eventName, 'https://example.com/', true)).toBe(true);
    });

    it('observer が例外を投げても、先に止めてある', () => {
      const fake = guarded({
        observer: () => {
          throw new Error('observer is broken');
        },
      });
      const preventDefault = vi.fn();
      const listener = fake.listeners.get(eventName);

      expect(() =>
        listener?.({ url: 'https://example.com/', isMainFrame: true, preventDefault }),
      ).toThrow('observer is broken');
      expect(preventDefault).toHaveBeenCalledTimes(1);
    });
  });
});

describe('guardWebContents：新規窓', () => {
  it('window.open の受け口を、1回だけ付ける', () => {
    expect(guarded().state.openHandlerCount).toBe(1);
  });

  it.each([
    'https://example.com/',
    'app://ui/index.html',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'about:blank',
    '',
  ])('どんなURL（%j）でも、拒否し、observer に window-open-denied を渡す', (url) => {
    const events: SecurityEvent[] = [];
    const fake = guarded({ observer: (event) => events.push(event) });

    expect(fake.state.openHandler?.({ url })).toStrictEqual({ action: 'deny' });
    expect(events).toStrictEqual([{ kind: 'window-open-denied', url }]);
  });

  it('observer がなくても拒否する', () => {
    const fake = guarded();

    expect(fake.state.openHandler?.({ url: 'https://example.com/' })).toStrictEqual({
      action: 'deny',
    });
  });
});
