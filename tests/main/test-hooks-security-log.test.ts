import { describe, expect, it } from 'vitest';
import type { SecurityEvent } from '../../src/main/security/types.ts';
import {
  createSecurityLog,
  installSecurityLog,
  SECURITY_LOG_KEY,
} from '../../src/main/test-hooks/security-log.ts';

// 試験用ビルドだけの、止めた・断ったことの記録（詳細設計§7.2 の `observer`、テスト計画書§6）。
// SEC-02〜04 の「main が止めた数」は、この記録で数える。本番のビルドでは、`observer` を渡さず、記録は作られない。
// 試験（実Electron）は、`app.evaluate` で main の globalThis から記録を読むので、置き場所の名前を、ここで固定する。
//
// あえてやらなかったこと：
// - 記録の数の上限。上限を超えた分を捨てると、「0件」を確かめる試験が、黙って少なく数えて通ってしまう。
//   試験用ビルドが動く時間は短く、1つの記録は小さいので、上限のない配列で足りる。
// - 記録を、ファイルや画面（renderer）へ送ること。送り先が増えるほど、本番に残る仕掛け（IPC など）が増える。
//   記録は、main の中の配列だけに置き、試験が、`app.evaluate` で読む。
// - 本番のバンドルから消えることの検査。それは scripts/build-modes.test.ts の仕事。

const BLOCKED: SecurityEvent = {
  kind: 'request-blocked',
  url: 'https://external.invalid/f10/fetch',
  resourceType: 'xhr',
};
const DENIED: SecurityEvent = {
  kind: 'permission-denied',
  permission: 'notifications',
  origin: 'app://ui/',
  phase: 'request',
};
const NAVIGATION: SecurityEvent = {
  kind: 'navigation-blocked',
  url: 'https://external.invalid/f10/refresh',
  isMainFrame: false,
};
const WINDOW: SecurityEvent = {
  kind: 'window-open-denied',
  url: 'https://external.invalid/f10/link',
};

describe('createSecurityLog：止めた・断ったことの記録', () => {
  it('作った直後は、何も記録されていない', () => {
    expect(createSecurityLog().events()).toEqual([]);
  });

  it('observer に渡された記録を、受け取った順に返す（4種類とも）', () => {
    const log = createSecurityLog();

    log.observer(BLOCKED);
    log.observer(DENIED);
    log.observer(NAVIGATION);
    log.observer(WINDOW);

    expect(log.events()).toEqual([BLOCKED, DENIED, NAVIGATION, WINDOW]);
  });

  it('返した配列を書き換えても、記録は変わらない（試験が、記録を壊さない）', () => {
    const log = createSecurityLog();
    log.observer(BLOCKED);

    const returned = log.events();
    returned.pop();
    returned.push(WINDOW);

    expect(log.events()).toEqual([BLOCKED]);
  });

  it('返した配列の中の記録そのものを書き換えても、記録は変わらない（配列だけでなく、要素も写し）', () => {
    const log = createSecurityLog();
    log.observer(BLOCKED);

    const returned = log.events();
    for (const event of returned) {
      Object.assign(event, { url: 'https://changed.invalid/' });
    }

    expect(returned, '書き換える相手がいた').toHaveLength(1);
    expect(log.events()).toEqual([BLOCKED]);
  });

  it('記録したあとで、渡した記録の元の値を書き換えても、記録は変わらない', () => {
    const log = createSecurityLog();
    const original: SecurityEvent = { kind: 'window-open-denied', url: 'https://a.invalid/' };
    log.observer(original);

    (original as { url: string }).url = 'https://b.invalid/';

    expect(log.events()).toEqual([{ kind: 'window-open-denied', url: 'https://a.invalid/' }]);
  });

  it('clear のあとは空になり、そのあとの記録は、また積まれる', () => {
    const log = createSecurityLog();
    log.observer(BLOCKED);
    log.observer(DENIED);

    log.clear();
    expect(log.events()).toEqual([]);
    log.observer(WINDOW);

    expect(log.events()).toEqual([WINDOW]);
  });

  it('記録の件数に、上限はない（多く記録しても、古いほうも新しいほうも、捨てない）', () => {
    const log = createSecurityLog();
    const total = 1_000;

    for (let index = 0; index < total; index += 1) {
      log.observer({
        kind: 'window-open-denied',
        url: `https://external.invalid/${String(index)}`,
      });
    }

    const recorded = log.events();
    expect(recorded).toHaveLength(total);
    expect(recorded.at(0)).toEqual({
      kind: 'window-open-denied',
      url: 'https://external.invalid/0',
    });
    expect(recorded.at(-1)).toEqual({
      kind: 'window-open-denied',
      url: `https://external.invalid/${String(total - 1)}`,
    });
  });

  it('記録は、作ったものごとに別（ほかの記録に混ざらない）', () => {
    const first = createSecurityLog();
    const second = createSecurityLog();

    first.observer(BLOCKED);

    expect(second.events()).toEqual([]);
  });
});

describe('installSecurityLog：試験が読めるところに、記録を置く', () => {
  it('置き場所の名前は __readerSecurityLog（試験の補助 reader-app.ts が、同じ名前で読む）', () => {
    expect(SECURITY_LOG_KEY).toBe('__readerSecurityLog');
  });

  it('返した observer が受け取った記録を、対象の SECURITY_LOG_KEY から読める', () => {
    const target = {};

    const observer = installSecurityLog(target);
    observer(BLOCKED);
    observer(NAVIGATION);

    const placed = Reflect.get(target, SECURITY_LOG_KEY) as ReturnType<typeof createSecurityLog>;
    expect(placed.events()).toEqual([BLOCKED, NAVIGATION]);
  });

  it('置いた記録は、列挙されない（globalThis の持ち物を数える処理に、混ざらない）', () => {
    const target = {};

    installSecurityLog(target);

    expect(Object.keys(target)).toEqual([]);
    expect(Reflect.has(target, SECURITY_LOG_KEY)).toBe(true);
  });

  it('置いた記録は、代入では差し替えられない（読む側が、いつのまにか別のものを読まされない）', () => {
    const target = {};
    installSecurityLog(target);
    const placed = Reflect.get(target, SECURITY_LOG_KEY) as ReturnType<typeof createSecurityLog>;

    const replaced = Reflect.set(target, SECURITY_LOG_KEY, { events: () => [] });

    expect(replaced, '代入は、断られる').toBe(false);
    expect(Reflect.get(target, SECURITY_LOG_KEY)).toBe(placed);
  });

  it('同じ対象に2回置いても、読めるのは、あとの記録だけ（二重の記録を作らない）', () => {
    const target = {};
    const first = installSecurityLog(target);
    const second = installSecurityLog(target);

    first(BLOCKED);
    second(WINDOW);

    const placed = Reflect.get(target, SECURITY_LOG_KEY) as ReturnType<typeof createSecurityLog>;
    expect(placed.events()).toEqual([WINDOW]);
  });
});
