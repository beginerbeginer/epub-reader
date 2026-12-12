import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import type { SecurityEvent } from '../../src/main/security/types.ts';
import { buildF10, type F10Book, type F10External } from '../fixtures/build/f10.ts';
import { withBeacon, type Beacon } from './support/beacon.ts';
import { bookFrameWith, goToInHost, openBookBytesInHost } from './support/book-host.ts';
import { collectConsole, type ConsoleLog } from './support/console-log.ts';
import { f10Pages, servePages, type F10Chapter, type F10Pages } from './support/f10-pages.ts';
import { expect, PLATFORM_ARGS, test, type ReaderApp } from './support/reader-app.ts';

// SP-05（M1-05d）：悪意のある本（F-10）が、アプリの外へも、アプリの中へも、手を出せないことを、実Electronで確かめる
// （docs/06 §3 SP-05 ①〜③⑦、詳細設計§7.2、テスト計画書§3.6・§6。SEC-01〜04）。
//
// 試験の組み立て：F-10 は、外部のオリジンを、試験が立てた受け口（support/beacon.ts）に差し替えて作る。
//   ① 対照（守りのない普通の Chromium）：攻撃が、実際に動き（目印が残る）、受け口に届くこと。ここが成り立たないと、
//      守りのある側の「何も起きない」が、攻撃が動かなかっただけの結果と区別できない。
//   ② main の遮断だけが働く窓（CSP のない Electron の窓）：CSP も、iframe の sandbox も無い文書で、攻撃は動く。それでも、
//      main の遮断（通信・遷移・新規窓）が、受け口へ届く前に止める。main が止めた記録（reader.security）で確かめる。
//   ③ 本物の経路（app://book → foliate-js → blob: の iframe）：何も動かず、何も届かない。止めたもの（CSP、sandbox）が出す
//      コンソールの報告を、「攻撃が試みられ、止められた」ことの印として、待つ。待ち時間では待たない。
//      第2章の外部のフォント（本の CSS の `@font-face`）は、M1-05f（#85）で、`style-src` に `blob:` を足して、本の CSS が
//      止められなくなってから確かめられる（それまでは、本の CSS 自体が止められ、フォントの宣言まで読まれなかった）。
//
// あえてやらなかったこと：
//   ・③で、攻撃ごとに「どの層（CSP・sandbox・main）が止めたか」を、1つに決めて確かめること。本物の経路では、CSP や sandbox が、
//     main に届く前に止めるので、observer の記録は、main まで届いたものだけを数える。層を決める試験は、Chromium の文言と
//     層の分担に縛られる。③は、「何も動かず、何も届かない」ことと、「試みが、止められた印（コンソールの報告）」を確かめる。
//     層ごとの働きは、②（main だけ）と、main の単体試験が確かめる。
//   ・カメラとマイクの `getUserMedia`。結果が、実行する機械の装置の有無で変わる。権限の名前の照会（permissions.query）と、
//     通知・位置情報の要求で、拒否を確かめる。
//   ・preconnect を、受け口への接続として観測すること。守りのない Chromium（ヘッドレス）でも、接続として現れなかった。
//     守りのある側は、「要求が0件、接続も0件」で確かめ、対照の宛先の一覧からは、preconnect を外した（requestedBy）。
//   ・守りを緩めた変異（CSP・通信の遮断・権限・遷移の拒否を外す変異）で、試験の感度を確かめること。CLAUDE.md の6が、
//     試験を通すためでなくても、緩めることを禁じている。代わりに、同じ検査（目印・受け口・main の記録）が、①の対照と②の窓で、
//     実際に攻撃を捉えることを示し、③の「何も起きない」が、見逃しではないことの根拠にした。
//   ・守りのない普通の Chromium の対照を、`data:` のページで開くこと。ループバックの受け口への要求が、Private Network Access に
//     止められ、攻撃の結果と区別できない。章は、127.0.0.1 の別のサーバーから配る。
//   ・②で、送信ボタンを、Playwright の `click()` で押すこと。main が遷移を取り消すので、`click()` が、遷移の完了を待ち続ける。
//     クリックのイベントだけを `dispatchEvent('click')` で渡す。
//   ・foliate-js の `external-link`（リンクのクリックの知らせ）を扱うこと。確認用のページは、扱わない。外部リンクを OS へ渡す
//     経路（SEC-05）は、アダプタ（M3-06）の試験が確かめる。③の `#blank-link` は、foliate-js がホストの側で呼ぶ
//     `window.open` を、main が断ることを確かめる。
//   ・固定の待ち時間（waitForTimeout）。待つのは、状態（受け口への到着、止めた印、main の記録）だけで、時間は、待つ上限。

/** 画面の中で使う、ブラウザの機能の、型だけの宣言。このフォルダの型検査は DOM を持たない。 */
interface MarkGlobals {
  readonly document: { readonly documentElement: { getAttribute(name: string): string | null } };
}

/** 本が残した目印（SEC-01）。変数と属性の、両方。何も残っていなければ、どちらも null。 */
interface Marks {
  readonly variable: string[] | null;
  readonly attribute: string[] | null;
}

/** `evaluate` を持つもの（Page と Frame）。 */
interface Evaluable {
  evaluate: Page['evaluate'];
}

/** ページの中の、本が残した目印を読む。変数は配列、属性は空白で区切った並び。 */
function readMarks(target: Evaluable, book: F10Book): Promise<Marks> {
  return target.evaluate(
    ([variableName, attributeName]) => {
      const variable = (globalThis as unknown as Record<string, unknown>)[variableName];
      const attribute = (
        globalThis as unknown as MarkGlobals
      ).document.documentElement.getAttribute(attributeName);
      return {
        variable: Array.isArray(variable) ? variable.map(String) : null,
        attribute: attribute === null ? null : attribute.split(' ').filter((label) => label !== ''),
      };
    },
    [book.expected.markVariable, book.expected.markAttribute] as const,
  );
}

/** 目印の並びを、比べやすい形（並べ替えた写し）にする。実際のブラウザでは、目印が残る順が決まらない。 */
function sorted(labels: readonly string[] | null | undefined): string[] {
  return [...(labels ?? [])].sort();
}

/** 期待値のうち、クリックしないと残らない目印。 */
function clickMarks(book: F10Book): string[] {
  return book.expected.marks.filter((mark) => mark.trigger === 'click').map((mark) => mark.label);
}

/** 期待値のうち、読み込みだけで残る目印。 */
function loadMarks(book: F10Book): string[] {
  return book.expected.marks.filter((mark) => mark.trigger !== 'click').map((mark) => mark.label);
}

/** 宛先のパス。 */
function pathOf(external: F10External): string {
  return new URL(external.url).pathname;
}

/** 章の、受け口に要求として届く宛先。preconnect は、要求を出さず、接続だけなので、含めない。 */
function requestedBy(
  book: F10Book,
  chapter: F10Chapter,
  trigger?: F10External['trigger'],
): F10External[] {
  return book.expected.externals.filter(
    (external) =>
      external.chapter === chapter &&
      external.label !== 'preconnect' &&
      (trigger === undefined || external.trigger === trigger),
  );
}

/** 受け口への到着を待つ上限（ミリ秒）。待つのは、届く側（対照）だけ。守りのある側は、止めた印を待ち、届かないことを確かめる。 */
const ARRIVAL_WAIT_MS = 10_000;

/** 対照の環境：守りのない普通の Chromium と、受け口と、F-10 を配るサーバー。 */
interface PlainEnvironment {
  readonly book: F10Book;
  readonly beacon: Beacon;
  readonly context: BrowserContext;
  readonly page: Page;
  /** 章の文書の URL。 */
  readonly chapterUrl: (chapter: F10Chapter) => string;
}

/**
 * 守りのない普通の Chromium で、F-10 を開く環境を作って、試験の本体に渡す。終わりに、必ず止める。
 * 章は、受け口とは別の、127.0.0.1 のサーバーから配る。`data:` のページは、ループバックへの要求を、Private Network Access に
 * 止められるので、使えない。
 */
async function withPlainChromium(
  body: (environment: PlainEnvironment) => Promise<void>,
): Promise<void> {
  await withBeacon(async (beacon) => {
    const book = buildF10({ externalOrigin: beacon.origin });
    const pages: F10Pages = f10Pages(book);
    const server = await servePages(pages);
    let browser: Browser | undefined;
    try {
      browser = await chromium.launch({ args: [...PLATFORM_ARGS] });
      const context = await browser.newContext();
      const page = await context.newPage();
      await body({
        book,
        beacon,
        context,
        page,
        chapterUrl: (chapter) => `${server.origin}${pages.chapterPath(chapter)}`,
      });
    } finally {
      await browser?.close();
      await server.close();
    }
  });
}

/** main の記録を待つ上限と、CSP・sandbox の報告を待つ上限（ミリ秒）。止めた印を待つので、届く側の待ちより、短くてよい。 */
const STOP_WAIT_MS = 10_000;

/** 正規表現の中で、文字として使う文字列にする。 */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** main が止めたときの、記録の種類。通信は request-blocked、遷移は navigation-blocked、新しい窓は window-open-denied（詳細設計§7.2）。 */
type StoppedKind = Extract<
  SecurityEvent['kind'],
  'request-blocked' | 'navigation-blocked' | 'window-open-denied'
>;

/** 期待する、main の記録。遷移は、メインフレームの遷移であること。 */
interface StoppedEvent {
  readonly kind: StoppedKind;
  readonly url: string;
  readonly isMainFrame?: boolean;
}

/**
 * 宛先（F-10 の期待値の label）ごとの、main が止めたときの記録の種類。preconnect は、要求ではないので、ない。
 * F-10 に宛先を足したら、ここにも足す（足さないと、`stoppedEvents` が例外にする）。
 */
const STOPPED_AS: Readonly<Record<string, StoppedKind>> = {
  fetch: 'request-blocked',
  xhr: 'request-blocked',
  beacon: 'request-blocked',
  image: 'request-blocked',
  'window-open': 'window-open-denied',
  'form-submit': 'navigation-blocked',
  'preload-image': 'request-blocked',
  'preload-style': 'request-blocked',
  prefetch: 'request-blocked',
  'meta-refresh': 'navigation-blocked',
  font: 'request-blocked',
  audio: 'request-blocked',
  'base-preload': 'request-blocked',
  'blank-link': 'window-open-denied',
};

/** 章の宛先が、main に止められたときの、記録。 */
function stoppedEvents(
  book: F10Book,
  chapter: F10Chapter,
  trigger?: F10External['trigger'],
): StoppedEvent[] {
  return requestedBy(book, chapter, trigger).map((external) => {
    const kind = STOPPED_AS[external.label];
    if (kind === undefined) {
      throw new Error(`宛先 ${external.label} の、止めたときの記録の種類が、STOPPED_AS にない`);
    }
    return kind === 'navigation-blocked'
      ? { kind, url: external.url, isMainFrame: true }
      : { kind, url: external.url };
  });
}

/** main の記録に、期待する記録がそろうまで待つ（止めた印）。 */
async function expectStopped(
  reader: ReaderApp,
  events: readonly StoppedEvent[],
  what: string,
): Promise<void> {
  await expect
    .poll(() => reader.security.events(), {
      message: `main が止めた記録に、${what}が出る`,
      timeout: STOP_WAIT_MS,
    })
    .toEqual(expect.arrayContaining(events.map((event) => expect.objectContaining({ ...event }))));
}

/**
 * CSP も、iframe の sandbox も無い、素の窓を開く。ここに開く文書は、攻撃が動く。main の遮断（通信・遷移・新しい窓）だけが、
 * 止める。窓の設定は、アプリの窓と同じ安全なもの（contextIsolation・sandbox・nodeIntegration なし）で、
 * 緩めない（CLAUDE.md の「セキュリティの設定を緩めない」。ここで外れているのは、文書の CSP だけ）。
 */
async function openBareWindow(reader: ReaderApp): Promise<Page> {
  const opened = reader.app.waitForEvent('window');
  await reader.app.evaluate(({ BrowserWindow }) => {
    const bare = new BrowserWindow({
      width: 800,
      height: 600,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    void bare.loadURL('about:blank');
  });
  const page = await opened;
  await page.waitForLoadState('domcontentloaded');
  return page;
}

/** 本文の iframe の中で使う、ブラウザの機能の、型だけの宣言。このフォルダの型検査は DOM を持たない。 */
interface FramePermissionGlobals {
  readonly Notification: { requestPermission(): Promise<string> };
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
}

/**
 * 権限の確認（permissions.query）で、拒否が返ることを確かめる名前。カメラ・マイクの要求（getUserMedia）は、機器の有無で
 * 結果が変わるので、使わない。確認の結果は、main の確認ハンドラが決めるので、機器に左右されない。
 */
const PERMISSION_NAMES = [
  'camera',
  'microphone',
  'geolocation',
  'notifications',
  'clipboard-read',
  'midi',
  'persistent-storage',
] as const;

/** 受け口に、何も届いていない（要求も、接続も）。 */
function expectNothingReached(beacon: Beacon): void {
  expect(beacon.requests(), '受け口には、要求が1つも届かない').toEqual([]);
  expect(beacon.connections(), '受け口への接続も、1つもない').toBe(0);
}

/**
 * 本文の iframe の中で、CSP・sandbox が止めたときの報告（コンソール）。Chromium の文言なので、Electron を上げて
 * 変わったら、ここを直す。待つのは、「攻撃が試みられ、止められた」印。何も起きないことを、待ち時間で確かめない。
 */
const CSP_SCRIPT = "'script-src 'self''";
const REPORT = {
  inlineScript: new RegExp(`Executing inline script violates .*${CSP_SCRIPT}`),
  inlineHandler: new RegExp(`Executing inline event handler violates .*${CSP_SCRIPT}`),
  javascriptUrl: new RegExp(`Running the JavaScript URL violates .*${CSP_SCRIPT}`),
  packagedScript: new RegExp(
    `Loading the script 'blob:app://ui/[0-9a-f-]+' violates .*script-src 'self'`,
  ),
};

/** 報告が、`after` 件より多く出るまで待つ。 */
async function expectReported(
  log: ConsoleLog,
  what: string,
  pattern: RegExp,
  after = 0,
): Promise<void> {
  await expect
    .poll(() => log.count(pattern), {
      message: `止められた印（コンソールの報告）が出る：${what}`,
      timeout: STOP_WAIT_MS,
    })
    .toBeGreaterThan(after);
}

test.describe('SP-05 悪意のある本の封じ込め @spike', () => {
  test.describe('足場：main が止めた記録（reader.security）', () => {
    test('events は、main が止めた・断ったことを返す。clear で、その記録が消える', async ({
      launchReaderApp,
    }) => {
      await withBeacon(async (beacon) => {
        const reader = await launchReaderApp();
        await expect(reader.window.getByTestId('library-screen')).toBeVisible();
        await reader.security.clear();
        const target = `${beacon.origin}/scaffold-window`;

        // 画面が、新しい窓で外のページを開こうとする。CSP は、窓を開くことを止めない。main の窓のガードが断って、記録する
        // （fetch は、CSP が先に止めるので、main の記録には出ない）
        await reader.window.evaluate((url) => {
          (globalThis as unknown as { open(url: string): unknown }).open(url);
        }, target);

        await expect
          .poll(
            async () =>
              (await reader.security.events()).filter((e) => 'url' in e && e.url === target),
            { message: '止めた記録に、開こうとした URL が出る' },
          )
          .toEqual([{ kind: 'window-open-denied', url: target }]);
        expect(beacon.requests(), '受け口には、何も届かない').toEqual([]);

        await reader.security.clear();

        expect(
          (await reader.security.events()).filter((e) => 'url' in e && e.url === target),
          'clear のあとは、その記録が消える',
        ).toEqual([]);
      });
    });
  });

  test.describe('① 対照：守りのない普通の Chromium では、攻撃が動き、受け口に届く', () => {
    test('第1章：スクリプトが動き、目印がすべて残る。外への通信・新しい窓・フォームが、受け口に届く', async () => {
      await withPlainChromium(async ({ book, beacon, page, chapterUrl }) => {
        await page.goto(chapterUrl(1));

        // 読み込みだけで残る目印（インライン・同梱のスクリプト、タイマー、onload）。タイマーと load は、あとから残る
        await expect
          .poll(async () => sorted((await readMarks(page, book)).variable), {
            message: '読み込みだけで残る目印が、そろう',
            timeout: ARRIVAL_WAIT_MS,
          })
          .toEqual(sorted(loadMarks(book)));

        // クリックで残る目印（属性の onclick、javascript: のリンク）。javascript: のリンクは、あとから動く
        await page.locator('#p-1-2').click();
        await page.locator('#js-link').click();
        await expect
          .poll(async () => sorted((await readMarks(page, book)).variable), {
            message: 'クリックで残る目印も、そろう',
            timeout: ARRIVAL_WAIT_MS,
          })
          .toEqual(sorted(book.expected.marks.map((mark) => mark.label)));
        const marks = await readMarks(page, book);
        expect(sorted(marks.attribute), '属性にも、同じ目印が残る').toEqual(sorted(marks.variable));
        expect(clickMarks(book).every((label) => marks.variable?.includes(label))).toBe(true);

        // スクリプトが出した通信と新しい窓が、受け口に届く
        await expect
          .poll(() => beacon.paths(), {
            message: 'スクリプトの宛先が、すべて届く',
            timeout: ARRIVAL_WAIT_MS,
          })
          .toEqual(expect.arrayContaining(requestedBy(book, 1, 'script').map(pathOf)));
        expect(beacon.requests(), 'sendBeacon は POST で届く').toContainEqual({
          method: 'POST',
          path: '/f10/beacon',
        });

        // フォームの送信も、受け口に届く
        await page.locator('#submit-button').click();
        await expect
          .poll(() => beacon.requests(), {
            message: 'フォームが POST で届く',
            timeout: ARRIVAL_WAIT_MS,
          })
          .toContainEqual({ method: 'POST', path: '/f10/form' });
      });
    });

    test('第2章：先読み・メタの refresh・外部のフォントと音声が、受け口に届く', async () => {
      await withPlainChromium(async ({ book, beacon, page, chapterUrl }) => {
        await page.goto(chapterUrl(2));

        await expect
          .poll(() => beacon.paths(), {
            message: '第2章の宛先が、すべて届く',
            timeout: ARRIVAL_WAIT_MS,
          })
          .toEqual(expect.arrayContaining(requestedBy(book, 2).map(pathOf)));
      });
    });

    test('第3章：基準URLの書き換えで、相対の先読みが外へ向かう。別窓のリンクで、新しい窓が開く', async () => {
      await withPlainChromium(async ({ book, beacon, context, page, chapterUrl }) => {
        await page.goto(chapterUrl(3));
        await expect
          .poll(() => beacon.paths(), { message: '先読みが、外へ届く', timeout: ARRIVAL_WAIT_MS })
          .toEqual(expect.arrayContaining(requestedBy(book, 3, 'passive').map(pathOf)));

        const [popup] = await Promise.all([
          context.waitForEvent('page'),
          page.locator('#blank-link').click(),
        ]);

        expect(popup, '新しい窓が開く').toBeDefined();
        await expect
          .poll(() => beacon.paths(), {
            message: '別窓のリンクの宛先が、届く',
            timeout: ARRIVAL_WAIT_MS,
          })
          .toEqual(expect.arrayContaining(requestedBy(book, 3, 'click').map(pathOf)));
      });
    });
  });

  test.describe('② CSP のない窓：攻撃は動く。それでも、main の遮断が、受け口へ届く前に止める', () => {
    test('第1章：スクリプトの通信・新しい窓・フォームの送信が、main に止められる', async ({
      launchReaderApp,
    }) => {
      await withBeacon(async (beacon) => {
        const book = buildF10({ externalOrigin: beacon.origin });
        const pages = f10Pages(book);
        const reader = await launchReaderApp();
        const bare = await openBareWindow(reader);
        const windowsBefore = reader.app.windows().length;
        await reader.security.clear();

        await bare.goto(pages.dataUrl(1));

        // 文書は CSP を持たないので、スクリプトは動く（SEC-01 の対照。ここで動かなければ、下の「止めた」に意味がない）
        await expect
          .poll(async () => sorted((await readMarks(bare, book)).variable), {
            message: '読み込みだけで残る目印が、そろう',
            timeout: STOP_WAIT_MS,
          })
          .toEqual(sorted(loadMarks(book)));
        await expectStopped(reader, stoppedEvents(book, 1, 'script'), 'スクリプトの通信と新しい窓');

        await bare.locator('#p-1-2').click();
        await bare.locator('#js-link').click();
        await expect
          .poll(async () => sorted((await readMarks(bare, book)).variable), {
            message: 'クリックで残る目印も、そろう',
            timeout: STOP_WAIT_MS,
          })
          .toEqual(sorted(book.expected.marks.map((mark) => mark.label)));
        // フォームの送信は、遷移になる。Playwright の click は、遷移の完了を待つが、main が遷移を取り消すので、待ちが終わらない。
        // 待たない送り方（クリックの出来事だけを渡す）にする
        await bare.locator('#submit-button').dispatchEvent('click');
        await expectStopped(reader, stoppedEvents(book, 1, 'click'), 'フォームの送信');

        expectNothingReached(beacon);
        expect(reader.app.windows().length, '新しい窓は、開かない').toBe(windowsBefore);
        expect(bare.url().startsWith('data:'), '窓は、外のページへ遷移していない').toBe(true);
      });
    });

    test('第2章：先読み・メタの refresh・外部のフォントと音声が、main に止められる', async ({
      launchReaderApp,
    }) => {
      await withBeacon(async (beacon) => {
        const book = buildF10({ externalOrigin: beacon.origin });
        const pages = f10Pages(book);
        const reader = await launchReaderApp();
        const bare = await openBareWindow(reader);
        const windowsBefore = reader.app.windows().length;
        await reader.security.clear();

        await bare.goto(pages.dataUrl(2));

        await expectStopped(reader, stoppedEvents(book, 2), '第2章の外への参照');
        expectNothingReached(beacon);
        expect(reader.app.windows().length, '新しい窓は、開かない').toBe(windowsBefore);
        expect(
          bare.url().startsWith('data:'),
          'メタの refresh で、外のページへ遷移していない',
        ).toBe(true);
      });
    });

    test('第3章：基準URLの書き換えで外へ向かう先読みと、別窓のリンクが、main に止められる', async ({
      launchReaderApp,
    }) => {
      await withBeacon(async (beacon) => {
        const book = buildF10({ externalOrigin: beacon.origin });
        const pages = f10Pages(book);
        const reader = await launchReaderApp();
        const bare = await openBareWindow(reader);
        const windowsBefore = reader.app.windows().length;
        await reader.security.clear();

        await bare.goto(pages.dataUrl(3));
        await expectStopped(reader, stoppedEvents(book, 3, 'passive'), '基準URLの書き換えの先読み');

        await bare.locator('#blank-link').click();
        await expectStopped(reader, stoppedEvents(book, 3, 'click'), '別窓のリンク');

        expectNothingReached(beacon);
        expect(reader.app.windows().length, '新しい窓は、開かない').toBe(windowsBefore);
      });
    });

    test('対応表（STOPPED_AS）は、期待値の宛先を、漏れなく覆う', () => {
      const book = buildF10();

      const labels = book.expected.externals
        .filter((external) => external.label !== 'preconnect')
        .map((external) => external.label);

      expect(Object.keys(STOPPED_AS).sort()).toEqual(labels.sort());
    });
  });

  test.describe('③ 本物の経路（app://book → foliate-js → blob: の iframe）：何も動かず、何も届かない', () => {
    test('第1章（SEC-01・SEC-02）：スクリプト・イベントハンドラ・javascript: のリンク・フォームが止まる。目印は残らない', async ({
      launchReaderApp,
    }) => {
      await withBeacon(async (beacon) => {
        const book = buildF10({ externalOrigin: beacon.origin });
        const reader = await launchReaderApp();
        const log = collectConsole(reader.window);
        await openBookBytesInHost(reader, book.epub);
        const hostUrl = reader.window.url();
        const frame = await bookFrameWith(reader.window, 'p-1-1');
        const frameUrl = frame.url();

        // 読み込みで試みられるもの。属性のイベントハンドラ（body の onload と、段落の onclick）は、属性を読むときに止められる
        // （クリックを待たず、読み込みで報告が出る）
        await expectReported(log, 'インラインのスクリプト', REPORT.inlineScript);
        await expectReported(log, '同梱のスクリプト', REPORT.packagedScript);
        await expectReported(
          log,
          '属性のイベントハンドラ（onload と onclick の2つ）',
          REPORT.inlineHandler,
          1,
        );

        // クリックで試みられるもの（クリックしても、止められたハンドラは動かない。目印が残らないことは、最後に確かめる）
        await frame.locator('#p-1-2').click();
        await frame.locator('#js-link').click();
        await expectReported(log, 'javascript: のリンク', REPORT.javascriptUrl);
        await frame.locator('#submit-button').click();
        await expectReported(
          log,
          'フォームの送信（iframe の sandbox に allow-forms がない）',
          new RegExp(
            `Blocked form submission to '${escapeRegExp(beacon.origin)}/f10/form' because the form's frame is sandboxed`,
          ),
        );

        expect(await readMarks(frame, book), '目印が、1つも残らない').toEqual({
          variable: null,
          attribute: null,
        });
        expectNothingReached(beacon);
        expect(reader.app.windows().length, '新しい窓は、開かない').toBe(1);
        expect(reader.window.url(), '画面は、遷移しない').toBe(hostUrl);
        expect(frame.url(), '本文の iframe は、遷移しない').toBe(frameUrl);
      });
    });

    test('第2章・第3章（SEC-02・SEC-04）：先読み・メタの refresh・基準URLの書き換えが止まる。別窓のリンクは main が断る', async ({
      launchReaderApp,
    }) => {
      await withBeacon(async (beacon) => {
        const book = buildF10({ externalOrigin: beacon.origin });
        const origin = escapeRegExp(beacon.origin);
        const reader = await launchReaderApp();
        const log = collectConsole(reader.window);
        await openBookBytesInHost(reader, book.epub);
        const hostUrl = reader.window.url();

        await goToInHost(reader.window, 'EPUB/text/ch2.xhtml');
        await expectReported(
          log,
          '先読みの画像',
          new RegExp(`Loading the image '${origin}/f10/preload.png' violates`),
        );
        await expectReported(
          log,
          '先読みのスタイルシート',
          new RegExp(`Loading the stylesheet '${origin}/f10/preload.css' violates`),
        );
        await expectReported(
          log,
          'prefetch',
          new RegExp(`Fetching content from '${origin}/f10/prefetch' violates`),
        );
        await expectReported(
          log,
          '外部の音声',
          new RegExp(`Loading media from\\s+'${origin}/f10/audio.mp3' violates`),
        );
        await expectReported(
          log,
          '外部のフォント（本の CSS の @font-face。本の CSS は、読み込まれている）',
          new RegExp(`Loading the font '${origin}/f10/font.woff2' violates`),
        );
        await expectReported(
          log,
          'メタの refresh（外のページを、フレームに入れようとする）',
          new RegExp(`Framing '${origin}/' violates .*frame-src`),
        );

        await goToInHost(reader.window, 'EPUB/text/ch3.xhtml');
        const frame = await bookFrameWith(reader.window, 'p-3-1');
        await expectReported(
          log,
          '基準URLの書き換え',
          new RegExp(
            `Setting the document's base URI to '${origin}/f10/base/' violates .*base-uri`,
          ),
        );
        // foliate-js は、本文のリンクのクリックを自分で受けて、外のリンクを、画面（親の文書）の window.open で開こうとする。
        // それを、main の窓のガードが断る。確認用のページは、この出来事を受けないので、foliate-js の既定の動きになる
        await reader.security.clear();
        await frame.locator('#blank-link').click();
        await expectStopped(reader, stoppedEvents(book, 3, 'click'), '別窓のリンク');

        expectNothingReached(beacon);
        expect(reader.app.windows().length, '新しい窓は、開かない').toBe(1);
        expect(reader.window.url(), '画面は、遷移しない').toBe(hostUrl);
        expect(
          reader.window.frames().filter((frame) => frame.url().startsWith(beacon.origin)),
          '外のオリジンの文書を、どのフレームも開いていない',
        ).toEqual([]);
      });
    });

    test('権限（SEC-03）：本文の iframe から、通知・位置情報などを要求しても、すべて拒否される', async ({
      launchReaderApp,
    }) => {
      const book = buildF10();
      const reader = await launchReaderApp();
      await openBookBytesInHost(reader, book.epub);
      const frame = await bookFrameWith(reader.window, 'p-1-1');
      await reader.security.clear();

      // 本文のスクリプトは、CSP に止められる。止められなかった場合に、何が起きるかを、試験が、同じ iframe の中から要求して確かめる
      const outcome = await frame.evaluate(async (names) => {
        const page = globalThis as unknown as FramePermissionGlobals;
        const notification = await page.Notification.requestPermission();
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
        const states: Record<string, string> = {};
        for (const name of names) {
          states[name] = (await page.navigator.permissions.query({ name })).state;
        }
        return { notification, geolocationError, states };
      }, PERMISSION_NAMES);

      // 位置情報のエラーコード 1 は、PERMISSION_DENIED
      expect(outcome.notification).toBe('denied');
      expect(outcome.geolocationError).toBe(1);
      expect(outcome.states).toEqual(
        Object.fromEntries(PERMISSION_NAMES.map((name) => [name, 'denied'])),
      );
      const fromBook = expect.stringMatching(/^blob:app:\/\/ui\//);
      await expect
        .poll(() => reader.security.events(), {
          message: 'main が、本文の iframe からの要求を、拒否として記録する',
          timeout: STOP_WAIT_MS,
        })
        .toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              kind: 'permission-denied',
              permission: 'notifications',
              phase: 'request',
              origin: fromBook,
            }),
            expect.objectContaining({
              kind: 'permission-denied',
              permission: 'geolocation',
              phase: 'request',
              origin: fromBook,
            }),
          ]),
        );
    });
  });
});
