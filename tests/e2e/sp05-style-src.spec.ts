import type { Frame, Page } from '@playwright/test';
import { APP_CSP, CSP_HEADER_NAME } from '../../src/main/security/csp.ts';
import { buildEpub, fixtureIdentifier } from '../fixtures/build/epub.ts';
import { navDocument, xhtmlDocument } from '../fixtures/build/xhtml.ts';
import {
  bookFrameWith,
  bookHostUrl,
  openBookBytesInHost,
  openBookInHost,
  waitForBookHost,
  type BookHostOptions,
} from './support/book-host.ts';
import { generatedBook, placeBook } from './support/book-store.ts';
import { collectConsole, type ConsoleLog } from './support/console-log.ts';
import { expect, test, type ReaderApp } from './support/reader-app.ts';

// SP-05（M1-05e）⑨：CSP の `style-src 'unsafe-inline'` を外せるか（docs/06 §3 SP-05 の「併せて記録すること」⑨、詳細設計§7.2、
// 基本設計§8.1 層1）。外したときの様子を、確認用のページに、`style-src 'self'` だけの方針を、`<meta>` で重ねて確かめる
// （`csp=` の指定。support/book-host.ts）。方針は、重ねるほど狭まるので、製品の CSP は、ゆるまない。
// 確かめるのは、次の5つ。
//   ① 製品の CSP のまま：F-03 の組み（列の幅、ページ数）が決まり、「Applying inline style」の違反の報告が出ない。
//   ② 重ねると：列の幅が決まらず、ページ数が減り、違反の報告が出る。第1章の最初の段落は、画面内に出たまま。
//   ③ 本のインラインのスタイル（`style` 属性と、`<style>` 要素）：製品の CSP のままなら効き、重ねると効かない。
//   ④ CSSOM（`adoptedStyleSheets`）の経路：重ねても、違反なしで効く。外すときの、パッチの手がかり。
//   ⑤ 製品の CSP は、変わっていない：確認用のページの応答のヘッダが、`csp.ts` の `APP_CSP` と一致する。
//
// ②で見つかったこと：`'unsafe-inline'` を外すと、foliate-js 自身の `<style>`（描画の土台の書式）が止まり、ページの組みが
// 崩れる。崩れても、第1章の最初の段落は、画面内にあるので、「画面内にあるか」だけの試験では、崩れに気づけない。
// ③で見つかったこと：本が持つ、インラインのスタイルも、同じ理由で止まる。外すには、foliate-js の `<style>` を、CSSOM に直すパッチと、
// 本のインラインのスタイルの扱い（CSSOM に写すか、捨てるか）の決定が要る。どちらも、アダプタ（M3-06）の仕事。
//
// あえてやらなかったこと：
// - 製品の CSP（src/main/security/csp.ts）を変えること。CLAUDE.md 6 の守る設定。この試験は、狭める方向の方針を、試験用のページに
//   重ねるだけで、製品の設定には、触らない。
// - 重ねた側で、本の CSS（`blob:` の `<link>`）が効くかを見ること。重ねる方針 `style-src 'self'` は、製品が足した `blob:`
//   （M1-05f、#85）も止めるので、重ねた側では、本の CSS は効かない。本の CSS が効くことは、製品の CSP のままで、M1-05c（F-09）と
//   M1-01d（F-04）の試験が確かめる。
// - 違反の報告の件数を、決め打ちで比べること。件数は、foliate-js の `<style>` の数に依存して、版で変わる。報告が1件以上あることと、
//   製品の CSP のままなら0件であることだけを見る。
// - 画像比較。ここで確かめるのは、組みの数値（列の幅、ページ数、段落の幅）と、計算済みの色。

/** 重ねる方針。いまの CSP の `style-src` から、`'unsafe-inline'` を除いたもの。 */
const STRICT_STYLE_SRC = "style-src 'self'";
/** 「インラインのスタイルを止めた」報告の文面（Chromium）。 */
const INLINE_STYLE_VIOLATION =
  /Applying inline style violates the following Content Security Policy directive/;
/** 列の幅が決まった形（例：`316px`）。決まらないときは、`auto`。 */
const PIXEL_VALUE = /^\d+(\.\d+)?px$/;

const FIRST_PARAGRAPH_ID = 'p-1-1';

/** 小さな本の、段落のID。属性・要素で色を付ける段落と、何も付けない対照。 */
const FROM_ATTRIBUTE_ID = 'from-attribute';
const FROM_ELEMENT_ID = 'from-element';
const PLAIN_ID = 'plain';
const ATTRIBUTE_COLOR = 'rgb(1, 2, 3)';
const ELEMENT_COLOR = 'rgb(4, 5, 6)';
const ADOPTED_COLOR = 'rgb(7, 8, 9)';

/** 確認用のページの `globalThis`。 */
interface LayoutContent {
  readonly doc: {
    readonly documentElement: object;
    readonly defaultView: {
      getComputedStyle(element: object): { readonly columnWidth: string };
    } | null;
  };
}
interface HostGlobals {
  readonly e2eHost?: {
    readonly view: {
      readonly renderer: { readonly pages: number; getContents(): readonly LayoutContent[] };
    };
  };
  readonly document: {
    querySelectorAll(selector: string): ArrayLike<{ getAttribute(name: string): string | null }>;
  };
}

/** 本文のフレームの `globalThis`。 */
interface FrameGlobals {
  readonly document: {
    adoptedStyleSheets: object[];
    getElementById(id: string): object | null;
  };
  readonly CSSStyleSheet: new () => { replaceSync(text: string): void };
  getComputedStyle(element: object): { readonly color: string };
}

/** 試験が、その場で作る小さな本。インラインのスタイルを、属性と要素の両方で持つ。 */
function tinyBook(): Buffer {
  const language = 'ja';
  const title = 'style-src の確認';
  return buildEpub({
    identifier: fixtureIdentifier('sp05-style-src'),
    title,
    language,
    resources: [
      {
        id: 'nav',
        href: 'nav.xhtml',
        mediaType: 'application/xhtml+xml',
        properties: ['nav'],
        data: navDocument({ title, language, toc: [{ title: '第1章', href: 'ch1.xhtml' }] }),
      },
      {
        id: 'ch1',
        href: 'ch1.xhtml',
        mediaType: 'application/xhtml+xml',
        data: xhtmlDocument({
          title: '第1章',
          language,
          head: [`<style>#${FROM_ELEMENT_ID} { color: ${ELEMENT_COLOR}; }</style>`],
          body: [
            `<p id="${FROM_ATTRIBUTE_ID}" style="color: ${ATTRIBUTE_COLOR}">属性で色を付けた段落。</p>`,
            `<p id="${FROM_ELEMENT_ID}">要素で色を付けた段落。</p>`,
            `<p id="${PLAIN_ID}">何も付けない段落。</p>`,
          ].join('\n'),
        }),
      },
    ],
    spine: ['ch1'],
  });
}

interface OpenedBook {
  readonly reader: ReaderApp;
  readonly consoleLog: ConsoleLog;
}

/** アプリを起動し、F-03 を、確認用のページで開く（`options.csp` で、方針を重ねる）。 */
async function openF03(
  launch: () => Promise<ReaderApp>,
  options: BookHostOptions = {},
): Promise<OpenedBook> {
  const reader = await launch();
  const consoleLog = collectConsole(reader.window);
  await openBookInHost(reader, generatedBook('F-03'), options);
  return { reader, consoleLog };
}

/** foliate-js の組み：本文の列の幅（計算済み）と、ページ数。 */
function readLayout(window: Page): Promise<{ columnWidth: string; pages: number }> {
  return window.evaluate(() => {
    const host = (globalThis as unknown as HostGlobals).e2eHost;
    if (host === undefined) throw new Error('確認用のページが、開かれていない');
    const content = host.view.renderer.getContents()[0];
    if (content === undefined) throw new Error('本文が、まだ無い');
    const style = content.doc.defaultView?.getComputedStyle(content.doc.documentElement);
    return { columnWidth: style?.columnWidth ?? '', pages: host.view.renderer.pages };
  });
}

/** 段落（`id`）の幅。ウインドウの表示領域での値（CSS ピクセル）。 */
async function widthOf(frame: Frame, id: string): Promise<number> {
  const box = await frame.locator(`#${id}`).boundingBox();
  if (box === null) throw new Error(`#${id} が、画面に見えていない`);
  return box.width;
}

/** 本文のフレームの、段落（`id`）の、計算済みの文字の色。 */
function colorOf(frame: Frame, id: string): Promise<string> {
  return frame.evaluate((target) => {
    const page = globalThis as unknown as FrameGlobals;
    const element = page.document.getElementById(target);
    if (element === null) throw new Error(`#${target} が、本文の中に無い`);
    return page.getComputedStyle(element).color;
  }, id);
}

async function readColors(
  frame: Frame,
): Promise<{ attribute: string; element: string; plain: string }> {
  return {
    attribute: await colorOf(frame, FROM_ATTRIBUTE_ID),
    element: await colorOf(frame, FROM_ELEMENT_ID),
    plain: await colorOf(frame, PLAIN_ID),
  };
}

/** `<meta http-equiv="Content-Security-Policy">` の内容（文書の順）。 */
function readMetaPolicies(window: Page): Promise<(string | null)[]> {
  return window.evaluate(() => {
    const page = globalThis as unknown as HostGlobals;
    return Array.from(
      page.document.querySelectorAll('meta[http-equiv="Content-Security-Policy"]'),
      (meta) => meta.getAttribute('content'),
    );
  });
}

test.describe('SP-05 style-src（unsafe-inline を外せるか） @spike', () => {
  test('製品の CSP のまま：F-03 の組み（列の幅、ページ数）が決まり、インラインのスタイルの違反は出ない', async ({
    launchReaderApp,
  }) => {
    const { reader, consoleLog } = await openF03(launchReaderApp);
    await bookFrameWith(reader.window, FIRST_PARAGRAPH_ID);

    // 前提：いまの CSP は、`style-src` に `'unsafe-inline'` を持つ（これを外せるかを、この試験が調べる）
    expect(APP_CSP).toMatch(/style-src[^;]*'unsafe-inline'/);
    await expect
      .poll(async () => (await readLayout(reader.window)).columnWidth, {
        message: '列の幅が、px の値に決まる',
      })
      .toMatch(PIXEL_VALUE);
    expect((await readLayout(reader.window)).pages, 'ページ数が、複数になる').toBeGreaterThan(1);
    expect(consoleLog.count(INLINE_STYLE_VIOLATION), 'インラインのスタイルの違反の報告').toBe(0);
  });

  test("style-src 'self' を重ねると：列の幅が決まらず、ページ数が減り、違反の報告が出る（最初の段落は、画面内のまま）", async ({
    launchReaderApp,
  }) => {
    const baseline = await openF03(launchReaderApp);
    const baselineFrame = await bookFrameWith(baseline.reader.window, FIRST_PARAGRAPH_ID);
    await expect
      .poll(async () => (await readLayout(baseline.reader.window)).columnWidth, {
        message: '基準：列の幅が、px の値に決まる',
      })
      .toMatch(PIXEL_VALUE);
    const baselineLayout = await readLayout(baseline.reader.window);
    const baselineWidth = await widthOf(baselineFrame, FIRST_PARAGRAPH_ID);

    const strict = await openF03(launchReaderApp, { csp: STRICT_STYLE_SRC });
    const strictFrame = await bookFrameWith(strict.reader.window, FIRST_PARAGRAPH_ID);

    // 止めた側の報告が出てから、組みを読む（`auto` は、組みを始める前の、既定の値でもある。止められたあとの値として読む）
    await expect
      .poll(() => strict.consoleLog.count(INLINE_STYLE_VIOLATION), {
        message: 'インラインのスタイルの違反が、報告される',
      })
      .toBeGreaterThan(0);
    const strictLayout = await readLayout(strict.reader.window);
    expect(strictLayout.columnWidth, '列の幅が、決まらない').toBe('auto');
    expect(strictLayout.pages, 'ページ数が、基準より減る').toBeLessThan(baselineLayout.pages);
    expect(
      await widthOf(strictFrame, FIRST_PARAGRAPH_ID),
      '段落が、列の幅に収まらず広がる',
    ).toBeGreaterThan(baselineWidth);
    // 崩れても、最初の段落は、画面内に出ている：画面内にあるかだけでは、崩れに気づけない
    await expect(strictFrame.locator(`#${FIRST_PARAGRAPH_ID}`)).toBeInViewport();
  });

  test('本のインラインのスタイル（style 属性・<style> 要素）：製品の CSP のままなら効き、重ねると効かない', async ({
    launchReaderApp,
  }) => {
    const book = tinyBook();
    const baseline = await launchReaderApp();
    await openBookBytesInHost(baseline, book);
    const baselineFrame = await bookFrameWith(baseline.window, PLAIN_ID);

    await expect
      .poll(() => readColors(baselineFrame), { message: '基準：インラインの色が、効く' })
      .toMatchObject({ attribute: ATTRIBUTE_COLOR, element: ELEMENT_COLOR });
    const plainColor = (await readColors(baselineFrame)).plain;
    expect(plainColor, '対照の段落は、どちらの色でもない').not.toBe(ATTRIBUTE_COLOR);
    expect(plainColor, '対照の段落は、どちらの色でもない').not.toBe(ELEMENT_COLOR);

    const strict = await launchReaderApp();
    const strictLog = collectConsole(strict.window);
    await openBookBytesInHost(strict, book, { csp: STRICT_STYLE_SRC });
    const strictFrame = await bookFrameWith(strict.window, PLAIN_ID);

    await expect
      .poll(() => strictLog.count(INLINE_STYLE_VIOLATION), {
        message: 'インラインのスタイルの違反が、報告される',
      })
      .toBeGreaterThan(0);
    // 止められると、どちらの段落も、対照と同じ色（本の色は、効かない）
    expect(await readColors(strictFrame)).toEqual({
      attribute: plainColor,
      element: plainColor,
      plain: plainColor,
    });
  });

  test('CSSOM（adoptedStyleSheets）の経路：重ねても、違反なしで効く', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    const consoleLog = collectConsole(reader.window);
    await openBookBytesInHost(reader, tinyBook(), { csp: STRICT_STYLE_SRC });
    const frame = await bookFrameWith(reader.window, PLAIN_ID);
    await expect
      .poll(() => consoleLog.count(INLINE_STYLE_VIOLATION), {
        message: '前提：重ねた方針が、インラインのスタイルを止めている',
      })
      .toBeGreaterThan(0);
    const before = await colorOf(frame, PLAIN_ID);
    const violationsBefore = consoleLog.count(INLINE_STYLE_VIOLATION);

    // 本文のフレームの中で、本文のフレーム自身の CSSStyleSheet を作り、文書に採用させる
    await frame.evaluate(
      (target) => {
        const page = globalThis as unknown as FrameGlobals;
        const sheet = new page.CSSStyleSheet();
        sheet.replaceSync(`#${target.id} { color: ${target.color}; }`);
        page.document.adoptedStyleSheets = [...page.document.adoptedStyleSheets, sheet];
      },
      { id: PLAIN_ID, color: ADOPTED_COLOR },
    );

    await expect
      .poll(() => colorOf(frame, PLAIN_ID), { message: 'CSSOM で足した書式が、効く' })
      .toBe(ADOPTED_COLOR);
    expect(before, '足す前は、効いていない').not.toBe(ADOPTED_COLOR);
    expect(consoleLog.count(INLINE_STYLE_VIOLATION), '新しい違反の報告が、出ない').toBe(
      violationsBefore,
    );
  });

  test('製品の CSP は変わっていない：応答のヘッダが APP_CSP と一致し、<meta> の方針は、csp を付けたときだけ足される', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    const placed = await placeBook(reader.userDataDir, generatedBook('F-03'));

    const plain = await reader.window.goto(bookHostUrl(placed.bookId));
    await waitForBookHost(reader.window);
    expect(await plain?.headerValue(CSP_HEADER_NAME), '応答のヘッダ（csp なし）').toBe(APP_CSP);
    expect(await readMetaPolicies(reader.window), '<meta> の方針（csp なし）').toEqual([]);

    const narrowed = await reader.window.goto(
      bookHostUrl(placed.bookId, { csp: STRICT_STYLE_SRC }),
    );
    await waitForBookHost(reader.window);
    expect(await narrowed?.headerValue(CSP_HEADER_NAME), '応答のヘッダ（csp あり）').toBe(APP_CSP);
    expect(await readMetaPolicies(reader.window), '<meta> の方針（csp あり）').toEqual([
      STRICT_STYLE_SRC,
    ]);
  });
});
