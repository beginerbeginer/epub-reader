import { expect, test, type Frame, type Page, type TestInfo } from '@playwright/test';
import type {
  CfiModule,
  F03Expected,
  F03TocItem,
  FoliateView,
  InitOptions,
  NavigationTarget,
  OverlayerClass,
  RecordedEvent,
  SpHarness,
  TocItem,
} from './support/foliate-types.ts';

// SP-00：foliate-js の API を、固定したコミットで確定する（docs/06 §3 SP-00。結果は docs/spikes/SP-00.md）。
// foliate-js（vendor/foliate-js）を、アプリのアダプタを通さずに、Chromium の中で直接呼ぶ。
// 試験データは F-03（tests/fixtures/build/f03.ts）。Playwright の globalSetup が、試験の前に生成する
// （docs/05 §3.2）。本とその期待値（F-03.expected.json）は、Vite 開発サーバーの /@fs/ から取る。
//
// 試験の名前の ①〜⑧ は、スパイク計画書の「確かめること」の番号。
//
// あえてやらなかったこと：
// - アダプタ（src/renderer/adapters/foliate/）を通さない。SP-00 の目的は foliate-js 自身の API の
//   確定で、アダプタは、この結果を読んでから書く。
// - 頁数・行数・1頁の字数のような、レイアウトで変わる数値を断定しない。フォントが macOS と Linux で
//   違い、頁の割れ方が変わる。位置は、段落IDが画面内にあるか（toBeInViewport）で見る。
// - Electron・CSP・通信遮断の下では動かさない。エンジン契約試験は、Vite 開発サーバー上の
//   Chromium で動く（docs/05 §2）。配布相当の設定のもとでの確認は SP-05・SP-07 が受け持つ。
// - 固定したコミットの内部の値（定数の中身、内部クラスの名前）を、断定しない。確かめるのは、
//   アダプタが頼る、公開された振る舞いだけ。
// - 待つときは、時間でなく状態を待つ（waitForTimeout を使わない）。relocate が続けて何回届くかは、
//   タイミングで変わるので、回数は断定しない。

// ---------------------------------------------------------------------------------------------
// ブラウザの中で動く部分
// ---------------------------------------------------------------------------------------------

/**
 * foliate-js の ES モジュールを読み込み、本文を表示する要素と、試験の道具（window.sp）を置く。
 * page.evaluate に渡して、ブラウザの中で動かすので、外側の変数は使えない（引数の root だけ）。
 */
async function installHarness(root: string): Promise<void> {
  const [viewModule, CFI, overlayerModule] = (await Promise.all([
    import(`${root}/view.js`),
    import(`${root}/epubcfi.js`),
    import(`${root}/overlayer.js`),
  ])) as [Record<string, unknown>, CfiModule, { Overlayer: OverlayerClass }];

  // 別の iframe の Document・Range・Element は、instanceof で見分けられない（realm が違う）ので、
  // 形で見分けて、JSON にできる値に直す
  const summarize = (value: unknown, depth = 0): unknown => {
    if (value === undefined) return '(undefined)';
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) return value;
    if (typeof value === 'function') return `function(${String(value.length)})`;
    if (typeof value !== 'object') return `(${typeof value})`;
    const object = value as Record<string, unknown>;
    if (typeof object.nodeType === 'number') {
      const node = value as Node & { id?: string };
      if (node.nodeType === Node.DOCUMENT_NODE) return 'Document';
      return `<${node.nodeName}${node.id ? `#${node.id}` : ''}>`;
    }
    if ('startContainer' in object && 'collapsed' in object) {
      const range = value as Range;
      return {
        range: true,
        text: range.toString(),
        startOffset: range.startOffset,
        endOffset: range.endOffset,
      };
    }
    if (depth > 3) return '…';
    if (Array.isArray(value)) return value.map((item) => summarize(item, depth + 1));
    return Object.fromEntries(
      Object.entries(object).map(([key, item]) => [key, summarize(item, depth + 1)]),
    );
  };

  const view = document.createElement('foliate-view') as FoliateView;
  // 画面の中に固定する。流れの中に置くと、アプリの表示の下に隠れて、頁が画面の外に出ることがある
  view.style.cssText =
    'position:fixed;top:0;left:0;width:800px;height:600px;background:#fff;z-index:2147483647';
  document.body.append(view);

  const events: RecordedEvent[] = [];
  const prevent = new Set<string>();
  for (const name of [
    'load',
    'relocate',
    'create-overlay',
    'link',
    'external-link',
    'draw-annotation',
    'show-annotation',
  ]) {
    view.addEventListener(name, (event) => {
      events.push({
        name,
        detail: summarize((event as CustomEvent<unknown>).detail),
        cancelable: event.cancelable,
      });
      if (prevent.has(name)) event.preventDefault();
    });
  }

  // 実際には開かない。既定の振る舞い（外部リンクは window.open）を、呼び出しの記録で確かめる
  const opened: unknown[][] = [];
  window.open = (...args: unknown[]) => {
    opened.push(args);
    return null;
  };

  // 本文内リンクの既定の振る舞い（this.goTo）を、呼び出しの記録で確かめる
  const goToCalls: unknown[] = [];
  const originalGoTo = view.goTo.bind(view);
  view.goTo = (target) => {
    goToCalls.push(target);
    return originalGoTo(target);
  };

  const harness: SpHarness = {
    view,
    CFI,
    Overlayer: overlayerModule.Overlayer,
    viewExports: Object.keys(viewModule).sort(),
    events,
    opened,
    goToCalls,
    prevent,
    autoDraw: false,
    summarize,
    textRange(doc, paragraphId, start, end) {
      const root = doc.getElementById(paragraphId);
      if (!root) throw new Error(`段落 ${paragraphId} がない`);
      const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const range = doc.createRange();
      let offset = 0;
      let started = false;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const { length } = node as Text;
        if (!started && start < offset + length) {
          range.setStart(node, start - offset);
          started = true;
        }
        if (started && end <= offset + length) {
          range.setEnd(node, end - offset);
          return range;
        }
        offset += length;
      }
      throw new Error(`段落 ${paragraphId} の ${String(start)}〜${String(end)} がない`);
    },
  };

  view.addEventListener('draw-annotation', (event) => {
    if (!harness.autoDraw) return;
    const { draw, annotation } = (
      event as CustomEvent<{
        draw: (func: OverlayerClass['highlight'], options?: Record<string, unknown>) => void;
        annotation: { color?: string };
      }>
    ).detail;
    draw(overlayerModule.Overlayer.highlight, { color: annotation.color ?? 'yellow' });
  });

  window.sp = harness;
}

// ---------------------------------------------------------------------------------------------
// 試験の補助
// ---------------------------------------------------------------------------------------------

/**
 * リポジトリの根。playwright.config.ts がある場所。
 * config.rootDir は、testDir（ここでは tests/）を指すので使えない。Node.js の path も、
 * この試験は tsconfig.web.json の下にあって import できないので、文字列で切る。
 */
function repositoryRoot(testInfo: TestInfo): string {
  const { configFile } = testInfo.config;
  if (!configFile) throw new Error('playwright.config.ts の場所が分からない');
  return configFile.slice(0, configFile.lastIndexOf('/'));
}

const generatedUrl = (testInfo: TestInfo, file: string): string =>
  `/@fs${repositoryRoot(testInfo)}/tests/fixtures/generated/${file}`;

interface OpenBookOptions {
  /** false なら、本を開かない（open の失敗や、開く前の状態を確かめる試験） */
  open?: boolean;
  /** open のあとの init の引数。false なら、init しない（読み込み時の変換を、表示の前に仕掛ける試験） */
  init?: InitOptions | false;
}

/** foliate-js を読み込み、F-03 を開いて、本文の先頭を表示する。期待値（F-03.expected.json）を返す。 */
async function openBook(
  page: Page,
  testInfo: TestInfo,
  options: OpenBookOptions = {},
): Promise<{ expected: F03Expected; bookUrl: string }> {
  const { open = true, init = { showTextStart: true } } = options;
  const bookUrl = generatedUrl(testInfo, 'F-03.epub');
  // 試験データが無いことは、先に確かめる（無いファイルは、Vite が index.html を 200 で返すので、
  // 本の読み込みの失敗として現れて、原因が見えにくい）。取れたかは、中身の種類で見る
  const response = await page.request.get(generatedUrl(testInfo, 'F-03.expected.json'));
  expect(
    response.headers()['content-type'] ?? '',
    'F-03.expected.json が取れる（Playwright の globalSetup が生成する）',
  ).toContain('json');
  const expected = (await response.json()) as F03Expected;

  await page.goto('/');
  await page.evaluate(installHarness, `/@fs${repositoryRoot(testInfo)}/vendor/foliate-js`);
  if (open) await page.evaluate((url) => window.sp.view.open(url), bookUrl);
  if (open && init) {
    await page.evaluate((initOptions) => window.sp.view.init(initOptions), init);
    await waitForSettledLocation(page);
  }
  return { expected, bookUrl };
}

/** 本文を表示している iframe（blob: の URL）。Playwright から見えるフレームとして取る。 */
function blobFrames(page: Page): Frame[] {
  return page.frames().filter((frame) => frame.url().startsWith('blob:'));
}

/** 本文のフレーム。章が変わると作り直されるので、そのつど取り直す。 */
async function bookFrame(page: Page): Promise<Frame> {
  await expect
    .poll(() => blobFrames(page).length, { message: '本文のフレームが1つだけある' })
    .toBe(1);
  const [frame] = blobFrames(page);
  if (!frame) throw new Error('本文のフレームが見つからない');
  return frame;
}

/** 段落（または要素）のIDが、画面の中にある。 */
async function expectInViewport(page: Page, id: string): Promise<void> {
  await expect((await bookFrame(page)).locator(`#${id}`)).toBeInViewport();
}

const displayedSections = (page: Page): Promise<number[]> =>
  page.evaluate(() => window.sp.view.renderer.getContents().map((content) => content.index));

const eventsNamed = (page: Page, name: string): Promise<RecordedEvent[]> =>
  page.evaluate((target) => window.sp.events.filter((event) => event.name === target), name);

const lastLocationCfi = (page: Page): Promise<string | null> =>
  page.evaluate(() => window.sp.view.lastLocation?.cfi ?? null);

/** relocate の fraction（本全体の進み具合）。仮の relocate では NaN。 */
const relocateFraction = (event: RecordedEvent): number =>
  (event.detail as { fraction: number }).fraction;

/**
 * 本を最初に表示した直後は、仮の relocate（fraction が NaN、範囲が空、CFI が章の本文を指すだけ）が、
 * 本物の relocate より先に届くことがある（②の「relocate の detail の形」）。位置を読む試験は、
 * 本物（fraction が有限）が届くのを待ってから読む。
 */
const waitForSettledLocation = (page: Page): Promise<void> =>
  expect
    .poll(
      () =>
        page.evaluate(() => {
          const location = window.sp.view.lastLocation;
          return location ? Number.isFinite(location.fraction) : false;
        }),
      { message: '仮ではない relocate が届く（fraction が有限）' },
    )
    .toBe(true);

type Occurrence = F03Expected['repeatedWord']['occurrences'][number];

/** init の試験が、期待する結果。shows が null は、何も表示しないこと。 */
interface InitExpectation {
  rejects: boolean;
  shows: { section: number; paragraph: string } | null;
}

/** 目次の項目の、比べる部分（label・href・入れ子）。 */
interface TocShape {
  label: string;
  href: string;
  subitems: TocShape[] | null;
}

/** F-03 の同語「灯台」の、ordinal 番目（1始まり）の出現。 */
function occurrenceAt(expected: F03Expected, ordinal: number): Occurrence {
  const found = expected.repeatedWord.occurrences.find((item) => item.ordinal === ordinal);
  if (!found) throw new Error(`「${expected.repeatedWord.word}」の ${String(ordinal)} 番目がない`);
  return found;
}

/** view の公開メソッド（プロトタイプの順）と、引数の数（length）。 */
const VIEW_METHODS: readonly (readonly [string, number])[] = [
  ['open', 1],
  ['close', 0],
  ['goToTextStart', 0],
  ['init', 1],
  ['addAnnotation', 2],
  ['deleteAnnotation', 1],
  ['showAnnotation', 1],
  ['getCFI', 2],
  ['resolveCFI', 1],
  ['resolveNavigation', 1],
  ['goTo', 1],
  ['goToFraction', 1],
  ['select', 1],
  ['deselect', 0],
  ['getSectionFractions', 0],
  ['getProgressOf', 2],
  ['getTOCItemOf', 1],
  ['prev', 1],
  ['next', 1],
  ['goLeft', 0],
  ['goRight', 0],
  ['search', 1],
  ['clearSearch', 0],
  ['initTTS', 0],
  ['startMediaOverlay', 0],
];

/**
 * 章の読み込みと、画面の大きさの通知（ResizeObserver）が重なると、foliate-js が、本文がまだ無い文書を
 * 描こうとして、捕まえられない例外を出す。描画は、読み込みの終わりに整うので、読書には響かない。
 * 重なるかどうかは、負荷しだいで、試験のたびに揺れる。この例外だけは、数えて許す（数は、試験の注記に残す）。
 * 呼び出しの名前（stack）では絞らない。名前は、Chromium の版で変わりうる。メッセージだけで、十分に絞れる。
 */
const isRenderDuringLoad = (error: Error): boolean =>
  error.name === 'TypeError' &&
  /^Cannot destructure property 'style' of 'el' as it is null\.?$/.test(error.message);

// ---------------------------------------------------------------------------------------------

test.describe('SP-00 foliate-js のAPI（固定したコミット） @spike', () => {
  let pageErrors: string[] = [];
  let loadingRaces = 0;
  test.beforeEach(({ page }) => {
    pageErrors = [];
    loadingRaces = 0;
    page.on('pageerror', (error) => {
      if (isRenderDuringLoad(error)) loadingRaces += 1;
      else pageErrors.push(error.stack ?? error.message);
    });
  });
  test.afterEach(() => {
    if (loadingRaces > 0) {
      test.info().annotations.push({
        type: '既知の例外',
        description: `章の読み込みと画面の大きさの通知が重なって、foliate-js が例外を出した（${String(loadingRaces)}回）。SP-00 の「分かったこと」`,
      });
    }
    expect(pageErrors, 'ページで、捕まえていない例外が出ていない').toEqual([]);
  });

  // =========================================================================================
  test.describe('① foliate-view のメソッドと引数', () => {
    test('公開メソッドの名前と、引数の数が、固定したコミットのとおり', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo, { open: false });
      const methods = await page.evaluate(() => {
        const prototype = Object.getPrototypeOf(window.sp.view) as object;
        return Object.getOwnPropertyNames(prototype)
          .filter((name) => name !== 'constructor')
          .map((name) => {
            const value = Object.getOwnPropertyDescriptor(prototype, name)?.value as unknown;
            return [name, typeof value === 'function' ? value.length : null];
          });
      });
      expect(methods).toEqual(VIEW_METHODS);
    });

    test('view.js の export と、カスタム要素', async ({ page }, testInfo) => {
      await openBook(page, testInfo, { open: false });
      const info = await page.evaluate(() => {
        // 型の上では、renderer は必ずある。open の前は無いので、ゆるい型で見る
        const loose: { renderer?: unknown } = window.sp.view;
        return {
          exports: window.sp.viewExports,
          defined: customElements.get('foliate-view') !== undefined,
          hasRendererBeforeOpen: loose.renderer !== undefined,
        };
      });
      expect(info).toEqual({
        exports: ['NotFoundError', 'ResponseError', 'UnsupportedTypeError', 'View', 'makeBook'],
        defined: true,
        hasRendererBeforeOpen: false,
      });
    });

    test('open：取得に失敗した・空だった・EPUBでなかったとき、別々の例外で拒否する', async ({
      page,
    }, testInfo) => {
      await page.route('**/__sp00__/missing.epub', (route) =>
        route.fulfill({ status: 404, body: 'not found' }),
      );
      await page.route('**/__sp00__/empty.epub', (route) =>
        route.fulfill({ status: 200, body: '' }),
      );
      await page.route('**/__sp00__/text.epub', (route) =>
        route.fulfill({ status: 200, body: 'これはEPUBではない' }),
      );
      await openBook(page, testInfo, { open: false });
      const errors = await page.evaluate(async () => {
        const result: Record<string, string> = {};
        for (const name of ['missing', 'empty', 'text']) {
          const view = document.createElement('foliate-view') as FoliateView;
          try {
            await view.open(`/__sp00__/${name}.epub`);
            result[name] = '(開けた)';
          } catch (error) {
            // name は、どれも Error になる。クラスの名前で見分ける
            result[name] = (error as Error).constructor.name;
          }
        }
        return result;
      });
      expect(errors).toEqual({
        missing: 'ResponseError',
        empty: 'NotFoundError',
        text: 'UnsupportedTypeError',
      });
    });

    test('open のあと、book と renderer が使える。まだ何も表示しない', async ({
      page,
    }, testInfo) => {
      const { expected } = await openBook(page, testInfo, { init: false });
      const info = await page.evaluate(() => {
        const { view } = window.sp;
        const { book, renderer } = view;
        return {
          sections: book.sections.map((section) => ({ id: section.id, cfi: section.cfi })),
          // 目次は入れ子。節の無い項目の subitems は null（空の配列ではない）
          toc: book.toc.map(function shape(item: TocItem): TocShape {
            return {
              label: item.label,
              href: item.href,
              subitems: item.subitems?.map(shape) ?? null,
            };
          }),
          title: book.metadata.title,
          rendererTag: renderer.tagName,
          isFixedLayout: view.isFixedLayout,
          bookFunctions: (['resolveHref', 'resolveCFI', 'isExternal', 'destroy'] as const).map(
            (name) => typeof book[name],
          ),
          transformTarget: book.transformTarget instanceof EventTarget,
          displayed: renderer.getContents().length,
          events: window.sp.events.length,
        };
      });
      expect(info.sections).toEqual([
        { id: 'EPUB/text/ch1.xhtml', cfi: 'epubcfi(/6/2)' },
        { id: 'EPUB/text/ch2.xhtml', cfi: 'epubcfi(/6/4)' },
        { id: 'EPUB/text/ch3.xhtml', cfi: 'epubcfi(/6/6)' },
      ]);
      // href は、本の中のパス（zip の根から）。F-03.expected.json の href は、OPF のある EPUB/ からの相対
      const shapeOf = (item: F03TocItem): TocShape => ({
        label: item.title,
        href: `EPUB/${item.href}`,
        subitems: item.children.length > 0 ? item.children.map(shapeOf) : null,
      });
      expect(info.toc).toEqual(expected.toc.map(shapeOf));
      expect(info.title).toBe(expected.title);
      expect(info.rendererTag).toBe('FOLIATE-PAGINATOR');
      expect(info.isFixedLayout).toBe(false);
      expect(info.bookFunctions).toEqual(['function', 'function', 'function', 'function']);
      expect(info.transformTarget).toBe(true);
      expect(info.displayed).toBe(0);
      expect(info.events).toBe(0);
    });

    // init の lastLocation の扱い。復元に使う位置が壊れていたときの振る舞い（SP-02 ⑤の前提）。
    // 試験のタイトルは、文字列の定数で書く（追跡の検査 TR-04）。ループで作らず、1つずつ書く
    const checkInit = async (
      page: Page,
      testInfo: TestInfo,
      lastLocation: string,
      expectation: InitExpectation,
    ): Promise<void> => {
      await openBook(page, testInfo, { init: false });
      const outcome = await page.evaluate(async (location) => {
        const { view } = window.sp;
        let rejected = false;
        try {
          await view.init({ lastLocation: location, showTextStart: true });
        } catch {
          rejected = true;
        }
        const contents = view.renderer.getContents();
        return {
          rejected,
          shown: contents.length ? (contents[0]?.index ?? null) : null,
          hasLastLocation: Boolean(view.lastLocation),
        };
      }, lastLocation);
      expect(outcome.rejected).toBe(expectation.rejects);
      expect(outcome.shown).toBe(expectation.shows?.section ?? null);
      if (expectation.shows) await expectInViewport(page, expectation.shows.paragraph);
      else expect(outcome.hasLastLocation).toBe(false);
    };
    const SHOWS_TEXT_START = { section: 0, paragraph: 'p-1-1' };

    test('init：lastLocation が、正しい位置（CFI）', async ({ page }, testInfo) => {
      await checkInit(page, testInfo, 'epubcfi(/6/4!/4/10[p-2-4])', {
        rejects: false,
        shows: { section: 1, paragraph: 'p-2-4' },
      });
    });

    test('init：lastLocation が、範囲外の章を指す位置（CFI）。何も表示しないまま、成功で終わる', async ({
      page,
    }, testInfo) => {
      await checkInit(page, testInfo, 'epubcfi(/6/999!/4/2)', { rejects: false, shows: null });
    });

    test('init：lastLocation が、解釈できない文字列。本文の先頭を表示する', async ({
      page,
    }, testInfo) => {
      await checkInit(page, testInfo, 'garbage', { rejects: false, shows: SHOWS_TEXT_START });
    });

    test('init：lastLocation が、存在しない href。本文の先頭を表示する', async ({
      page,
    }, testInfo) => {
      await checkInit(page, testInfo, 'EPUB/text/none.xhtml', {
        rejects: false,
        shows: SHOWS_TEXT_START,
      });
    });

    test('init：lastLocation が、空文字列。本文の先頭を表示する', async ({ page }, testInfo) => {
      await checkInit(page, testInfo, '', { rejects: false, shows: SHOWS_TEXT_START });
    });

    test('init：lastLocation が、文書の中の道筋が壊れた位置（CFI）。拒否するが、先頭の章は表示される', async ({
      page,
    }, testInfo) => {
      await checkInit(page, testInfo, 'epubcfi(/6/2!/4/xx)', {
        rejects: true,
        shows: SHOWS_TEXT_START,
      });
    });

    // 位置も showTextStart も渡さない init。アダプタは、いつも showTextStart を渡すので、この形は使わない。
    // 使う人が現れたときに、先頭の章の先頭が出ることだけを確かめておく
    test('init：lastLocation も showTextStart も渡さないと、next() で最初の頁から表示する', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo, { init: false });
      await page.evaluate(() => window.sp.view.init({}));
      expect(await displayedSections(page)).toEqual([0]);
      await expectInViewport(page, 'p-1-1');
    });

    // goTo に渡せる形と、戻り値
    const checkGoTo = async (
      page: Page,
      testInfo: TestInfo,
      target: NavigationTarget,
      expectation: { index: number; anchor: 'function' | 'undefined'; paragraph: string },
    ): Promise<void> => {
      await openBook(page, testInfo);
      const resolved = await page.evaluate(async (value) => {
        const result = await window.sp.view.goTo(value);
        return result ? { index: result.index, anchor: typeof result.anchor } : null;
      }, target);
      expect(resolved).toEqual({ index: expectation.index, anchor: expectation.anchor });
      expect(await displayedSections(page)).toEqual([expectation.index]);
      await expectInViewport(page, expectation.paragraph);
    };

    test('goTo：本の中のパスと断片（href#id）', async ({ page }, testInfo) => {
      await checkGoTo(page, testInfo, 'EPUB/text/ch1.xhtml#p-1-12', {
        index: 0,
        anchor: 'function',
        paragraph: 'p-1-12',
      });
    });

    test('goTo：目次の href（章の中の節）', async ({ page }, testInfo) => {
      await checkGoTo(page, testInfo, 'EPUB/text/ch2.xhtml#sec-2-2', {
        index: 1,
        anchor: 'function',
        paragraph: 'sec-2-2',
      });
    });

    test('goTo：章の番号。章の先頭に移り、anchor は返さない', async ({ page }, testInfo) => {
      await checkGoTo(page, testInfo, 2, { index: 2, anchor: 'undefined', paragraph: 'p-3-1' });
    });

    test('goTo：getCFI で作った範囲CFIで、その段落に移る', async ({ page }, testInfo) => {
      await openBook(page, testInfo);
      const result = await page.evaluate(async () => {
        const { view } = window.sp;
        const doc = await view.book.sections[1]?.createDocument();
        if (!doc) throw new Error('章の文書を作れない');
        const cfi = view.getCFI(1, window.sp.textRange(doc, 'p-2-4', 0, 5));
        const resolved = await view.goTo(cfi);
        return { cfi, index: resolved?.index ?? null };
      });
      // 章の接頭辞（/6/4!）と、本文の中の道筋、文字の位置（範囲の始まりと終わり）
      expect(result.cfi).toBe('epubcfi(/6/4!/4/10[p-2-4],/1:0,/1:5)');
      expect(result.index).toBe(1);
      await expectInViewport(page, 'p-2-4');
    });

    test('goTo：{ fraction } は、本全体の割合（章のサイズで重みづけ）で章を選ぶ', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo);
      const picked: (number | null)[] = [];
      for (const fraction of [0.1, 0.5, 0.9]) {
        const resolved = await page.evaluate(
          (value) => window.sp.view.goTo({ fraction: value }),
          fraction,
        );
        picked.push(resolved?.index ?? null);
        expect(await displayedSections(page)).toEqual([resolved?.index]);
      }
      expect(picked).toEqual([0, 1, 2]);
    });

    test('goToFraction：本全体の割合で移る。戻り値はない', async ({ page }, testInfo) => {
      await openBook(page, testInfo);
      const returned = await page.evaluate(async () => {
        const value = await window.sp.view.goToFraction(0.9);
        return value === undefined ? '(undefined)' : 'other';
      });
      expect(returned).toBe('(undefined)');
      expect(await displayedSections(page)).toEqual([2]);
    });

    // 解決できない入力は、例外にならず、何も起きない。ただし、範囲外の章を指す CFI は、
    // 成功のような戻り値（index が -1）で返り、何も起きない
    const checkGoToIgnored = async (
      page: Page,
      testInfo: TestInfo,
      target: NavigationTarget | null | undefined,
      resolvedIndex: number | null,
    ): Promise<void> => {
      await openBook(page, testInfo, { init: false });
      // 先頭の次の章に移っておく。何かが起きれば、位置が変わって気づける
      await page.evaluate(() => window.sp.view.init({ lastLocation: 'EPUB/text/ch2.xhtml#p-2-1' }));
      await waitForSettledLocation(page);
      const before = {
        cfi: await lastLocationCfi(page),
        sections: await displayedSections(page),
      };
      const resolved = await page.evaluate(async (value: NavigationTarget | null | undefined) => {
        const result = await window.sp.view.goTo(value);
        return result ? { index: result.index } : null;
      }, target);
      expect(resolved === null ? null : resolved.index).toBe(resolvedIndex);
      expect({
        cfi: await lastLocationCfi(page),
        sections: await displayedSections(page),
      }).toEqual(before);
    };

    test('goTo：存在しない hrefは、例外にならず、位置も変わらない', async ({ page }, testInfo) => {
      await checkGoToIgnored(page, testInfo, 'EPUB/text/none.xhtml#x', null);
    });

    test('goTo：解釈できない文字列は、例外にならず、位置も変わらない', async ({
      page,
    }, testInfo) => {
      await checkGoToIgnored(page, testInfo, 'garbage', null);
    });

    test('goTo：undefinedは、例外にならず、位置も変わらない', async ({ page }, testInfo) => {
      await checkGoToIgnored(page, testInfo, undefined, null);
    });

    test('goTo：nullは、例外にならず、位置も変わらない', async ({ page }, testInfo) => {
      await checkGoToIgnored(page, testInfo, null, null);
    });

    test('goTo：範囲外の章を指すCFI（index が -1 で返る）は、例外にならず、位置も変わらない', async ({
      page,
    }, testInfo) => {
      await checkGoToIgnored(page, testInfo, 'epubcfi(/6/999!/4/2)', -1);
    });

    // 章は指せるが、章の中の節点を解決できない CFI。goTo は、先に章を表示してから、節点を探す。
    // 探すところで失敗すると、例外はコンソールに出すだけで握りつぶし、戻り値は undefined になる。
    // 戻り値は失敗なのに、表示は、その章の先頭に変わっている（アダプタは、戻り値で成功を見分けられるが、
    // 位置が変わったことは、戻り値からは分からない）
    const checkGoToPartial = async (
      page: Page,
      testInfo: TestInfo,
      target: string,
    ): Promise<void> => {
      await openBook(page, testInfo);
      await page.evaluate(() => window.sp.view.goTo(2));
      await expect.poll(() => displayedSections(page)).toEqual([2]);
      const resolved = await page.evaluate(async (value) => {
        const result = await window.sp.view.goTo(value);
        return result ? { index: result.index } : null;
      }, target);
      expect(resolved).toBeNull();
      expect(await displayedSections(page)).toEqual([0]);
      await expectInViewport(page, 'p-1-1');
    };

    test('goTo：章は指せるが、節点の書き方が壊れているCFIは、戻り値が undefined のまま、その章の先頭に移る', async ({
      page,
    }, testInfo) => {
      await checkGoToPartial(page, testInfo, 'epubcfi(/6/2!/4/xx)');
    });

    test('goTo：章は指せるが、文書の中に無い節点を指しているCFIは、戻り値が undefined のまま、その章の先頭に移る', async ({
      page,
    }, testInfo) => {
      await checkGoToPartial(page, testInfo, 'epubcfi(/6/2!/4/998/1:0)');
    });

    test('resolveCFI・resolveNavigation・getCFI：入力ごとの戻り値と例外', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo);
      const result = await page.evaluate(() => {
        const { view } = window.sp;
        const attempt = (run: () => unknown): unknown => {
          try {
            return window.sp.summarize(run());
          } catch (error) {
            return { threw: (error as Error).name };
          }
        };
        return {
          cfiValid: attempt(() => view.resolveCFI('epubcfi(/6/4!/4/10[p-2-4])')),
          cfiOutOfRange: attempt(() => view.resolveCFI('epubcfi(/6/999!/4/2)')),
          cfiGarbage: attempt(() => view.resolveCFI('garbage')),
          navigationHref: attempt(() => view.resolveNavigation('EPUB/text/ch3.xhtml#p-3-2')),
          navigationIndex: attempt(() => view.resolveNavigation(1)),
          navigationUnknown: attempt(() => view.resolveNavigation('garbage')),
          cfiOfSection: attempt(() => view.getCFI(1)),
          cfiOfMissingSection: attempt(() => view.getCFI(99)),
        };
      });
      expect(result).toEqual({
        cfiValid: { index: 1, anchor: 'function(1)' },
        cfiOutOfRange: { index: -1, anchor: 'function(1)' },
        cfiGarbage: { threw: 'TypeError' },
        navigationHref: { index: 2, anchor: 'function(1)' },
        navigationIndex: { index: 1 },
        navigationUnknown: null,
        cfiOfSection: 'epubcfi(/6/4)',
        cfiOfMissingSection: { threw: 'TypeError' },
      });
    });

    test('goToTextStart：本文の先頭に戻る。目次の標識（bodymatter）が無い本では、最初の章の先頭', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo);
      await page.evaluate(() => window.sp.view.goTo(2));
      expect(await displayedSections(page)).toEqual([2]);
      const resolved = await page.evaluate(async () => {
        const result = await window.sp.view.goToTextStart();
        return result ? { index: result.index, anchor: typeof result.anchor } : null;
      });
      expect(resolved).toEqual({ index: 0, anchor: 'undefined' });
      expect(await displayedSections(page)).toEqual([0]);
      await expectInViewport(page, 'p-1-1');
    });

    test('next・prev：本の終わりと始まりでは、何も起きない', async ({ page }, testInfo) => {
      await openBook(page, testInfo);
      const result = await page.evaluate(async () => {
        const { view } = window.sp;
        const { renderer } = view;
        await renderer.lastSection();
        let steps = 0;
        // 頁数はレイアウトで変わるので、数えずに、終わりに着くまで進める
        while (!renderer.atEnd && steps < 200) {
          await view.next();
          steps += 1;
        }
        const atEnd = { atEnd: renderer.atEnd, section: renderer.getContents()[0]?.index };
        const cfiAtEnd = view.lastLocation?.cfi;
        await view.next();
        const afterNext = {
          atEnd: renderer.atEnd,
          section: renderer.getContents()[0]?.index,
          sameCfi: view.lastLocation?.cfi === cfiAtEnd,
        };
        await renderer.firstSection();
        await view.prev();
        const atStart = { atStart: renderer.atStart, section: renderer.getContents()[0]?.index };
        return { reached: steps < 200, atEnd, afterNext, atStart };
      });
      expect(result).toEqual({
        reached: true,
        atEnd: { atEnd: true, section: 2 },
        afterNext: { atEnd: true, section: 2, sameCfi: true },
        atStart: { atStart: true, section: 0 },
      });
    });

    // 頁をめくる操作（キーや余白のクリック）の土台。章の境目を、ユーザーは意識しない。
    // atStart・atEnd は、本の始まり・終わりのこと（章の端ではない）。頁の番号は、前後に空白の頁が1枚ずつ
    // あるので、最初の実際の頁が 1、最後が pages - 2（⑤）
    test('next・prev：章の終わりで next すると次の章の最初の頁へ、章の始まりで prev すると前の章の最後の頁へ', async ({
      page,
    }, testInfo) => {
      const { expected } = await openBook(page, testInfo);
      const result = await page.evaluate(async () => {
        const { view } = window.sp;
        const { renderer } = view;
        const section = (): number | undefined => renderer.getContents()[0]?.index;
        // 頁数はレイアウトで変わるので、数えずに、章が変わるまで進める
        let steps = 0;
        while (section() === 0 && steps < 200) {
          await view.next();
          steps += 1;
        }
        const afterNext = { reached: steps < 200, section: section(), page: renderer.page };
        await view.prev();
        const afterPrev = {
          section: section(),
          onLastPage: renderer.page === renderer.pages - 2,
        };
        return { afterNext, afterPrev };
      });
      expect(result).toEqual({
        afterNext: { reached: true, section: 1, page: 1 },
        afterPrev: { section: 0, onLastPage: true },
      });
      const lastParagraph = expected.chapters[0]?.paragraphs.at(-1);
      if (!lastParagraph) throw new Error('F-03 の第1章に段落がない');
      await expectInViewport(page, lastParagraph.id);
    });

    test('renderer：章の単位で移る（nextSection・prevSection・firstSection・lastSection）', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo);
      // どの移動も、移った先の章の、最初の実際の頁（頁の番号 1。⑤）に着く。前の章へ戻るときも、その章の先頭
      const landed: { section: number; page: number }[] = [];
      for (const move of [
        'nextSection',
        'nextSection',
        'prevSection',
        'lastSection',
        'firstSection',
      ] as const) {
        await page.evaluate((name) => window.sp.view.renderer[name](), move);
        landed.push({
          section: (await displayedSections(page))[0] ?? -1,
          page: await page.evaluate(() => window.sp.view.renderer.page),
        });
      }
      expect(landed).toEqual([
        { section: 1, page: 1 },
        { section: 2, page: 1 },
        { section: 1, page: 1 },
        { section: 2, page: 1 },
        { section: 0, page: 1 },
      ]);
    });

    test('getTOCItemOf：href・CFI から、目次の項目を返す。解決できなければ undefined', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo);
      const items = await page.evaluate(async () => {
        const { view } = window.sp;
        const label = async (target: NavigationTarget): Promise<string | undefined> =>
          (await view.getTOCItemOf(target))?.label;
        return {
          section: await label('EPUB/text/ch2.xhtml#sec-2-2'),
          chapter: await label('epubcfi(/6/4!/4/10[p-2-4])'),
          garbage: await label('garbage'),
        };
      });
      expect(items).toEqual({
        section: '2.2 岬へ',
        chapter: '第2章 海沿いの道',
        garbage: undefined,
      });
    });

    test('search：本の全体を検索し、進み具合・章ごとの結果・完了の順に返す。CFIは期待した位置を指す', async ({
      page,
    }, testInfo) => {
      const { expected } = await openBook(page, testInfo);
      const result = await page.evaluate(async () => {
        const { view } = window.sp;
        const kinds: string[] = [];
        const progress: number[] = [];
        const labels: string[] = [];
        const hits: { cfi: string; match: string }[] = [];
        for await (const item of view.search({ query: '灯台' })) {
          if (item === 'done') kinds.push('done');
          else if ('progress' in item) {
            kinds.push('progress');
            progress.push(item.progress);
          } else if ('subitems' in item) {
            kinds.push('章ごとの結果');
            labels.push(item.label);
            for (const hit of item.subitems) hits.push({ cfi: hit.cfi, match: hit.excerpt.match });
          } else kinds.push('単独の結果');
        }
        // CFI から、表示していない章の文書で、範囲を作り直す
        const located: {
          paragraphId: string | undefined;
          start: number;
          end: number;
          text: string;
        }[] = [];
        for (const { cfi } of hits) {
          const { index, anchor } = view.resolveCFI(cfi);
          const doc = await view.book.sections[index]?.createDocument();
          if (!doc || typeof anchor !== 'function') throw new Error('章の文書を作れない');
          const range = anchor(doc) as Range;
          located.push({
            paragraphId: range.startContainer.parentElement?.id,
            start: range.startOffset,
            end: range.endOffset,
            text: range.toString(),
          });
        }
        return { kinds, progress, labels, matches: hits.map((hit) => hit.match), located };
      });
      expect(result.kinds).toEqual([
        'progress',
        '章ごとの結果',
        'progress',
        '章ごとの結果',
        'progress',
        '章ごとの結果',
        'done',
      ]);
      expect(result.progress).toHaveLength(3);
      for (const [i, value] of result.progress.entries()) {
        expect(value).toBeCloseTo((i + 1) / 3, 5);
      }
      expect(result.labels).toEqual(expected.chapters.map((chapter) => chapter.title));
      expect(result.matches).toEqual(['灯台', '灯台', '灯台', '灯台', '灯台']);
      expect(result.located).toEqual(
        expected.repeatedWord.occurrences.map((occurrence) => ({
          paragraphId: occurrence.paragraphId,
          start: occurrence.start,
          end: occurrence.end,
          text: occurrence.text,
        })),
      );
    });

    test('search：index を渡すと、その章だけを検索し、結果（cfi と excerpt）を1件ずつ返す', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo);
      const found = await page.evaluate(async () => {
        const result: { kind: string; match: string | null }[] = [];
        for await (const item of window.sp.view.search({ query: '灯台', index: 1 })) {
          if (item === 'done') result.push({ kind: 'done', match: null });
          else if ('cfi' in item) result.push({ kind: '結果', match: item.excerpt.match });
          else result.push({ kind: '別の形', match: null });
        }
        return result;
      });
      expect(found).toEqual([
        { kind: '結果', match: '灯台' },
        { kind: 'done', match: null },
      ]);
    });

    test('search：表示中の章の結果は枠で描かれ、clearSearch で消える', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo);
      const drawn = () =>
        page.evaluate(
          () => window.sp.view.renderer.getContents()[0]?.overlayer?.element.children.length ?? -1,
        );
      await page.evaluate(async () => {
        const items: unknown[] = [];
        for await (const item of window.sp.view.search({ query: '灯台' })) items.push(item);
        return items.length;
      });
      // 先頭の章（表示中）には、2か所ある
      await expect.poll(drawn).toBe(2);
      await page.evaluate(() => {
        window.sp.view.clearSearch();
      });
      await expect.poll(drawn).toBe(0);
    });
  });

  // =========================================================================================
  test.describe('② イベント', () => {
    // 仮の relocate（次の次の試験）は、load より前に届くこともある。load・create-overlay・本物の relocate の
    // 順序と回数を確かめる
    test('表示すると、load は1回、そのあとに create-overlay が1回届き、本物の relocate は load のあとで同じ位置で続く', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo);
      const isSettled = (event: RecordedEvent): boolean =>
        event.name === 'relocate' && Number.isFinite(relocateFraction(event));
      const recorded = (): Promise<RecordedEvent[]> => page.evaluate(() => window.sp.events);
      // 待つ条件は、あとで確かめる条件と同じにする。仮の relocate を数えると、本物が1回しか届いていないのに、
      // 待ちが終わってしまう。最初の relocate と create-overlay の順は、一定でない。create-overlay の
      // あとにも本物の relocate が届くことは、届くまで待って確かめる
      await expect
        .poll(async () => {
          const events = await recorded();
          const overlayAt = events.findIndex((event) => event.name === 'create-overlay');
          return {
            settledAtLeastTwice: events.filter(isSettled).length >= 2,
            settledAfterOverlay: overlayAt >= 0 && events.slice(overlayAt + 1).some(isSettled),
          };
        })
        .toEqual({ settledAtLeastTwice: true, settledAfterOverlay: true });

      const events = await recorded();
      const names = events.map((event) => event.name);
      expect(names.filter((name) => name === 'load')).toHaveLength(1);
      expect(names.filter((name) => name === 'create-overlay')).toHaveLength(1);
      expect(names.indexOf('load')).toBeLessThan(names.indexOf('create-overlay'));
      // 本物の relocate（fraction が有限）は、load のあとに、同じ位置で続く。仮のものは、数えない
      const settled = events.filter(isSettled);
      expect(new Set(settled.map((event) => (event.detail as { cfi: string }).cfi)).size).toBe(1);
      expect(events.findIndex(isSettled)).toBeGreaterThan(names.indexOf('load'));
    });

    test('load と create-overlay の detail は { doc, index } と { index }', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo);
      const [load] = await eventsNamed(page, 'load');
      const [overlay] = await eventsNamed(page, 'create-overlay');
      expect(load).toEqual({
        name: 'load',
        detail: { doc: 'Document', index: 0 },
        cancelable: false,
      });
      expect(overlay).toEqual({ name: 'create-overlay', detail: { index: 0 }, cancelable: false });
    });

    // 本を最初に表示した直後は、仮の relocate が、本物より先に届くことがある（30回に2〜5回ほど）。
    // 仮の relocate は、fraction が NaN で、範囲が空で、CFI は章の本文（body）を指すだけ。続いて、
    // 本物の relocate が、同じ位置のまま、fraction だけ変えて何度か届く（途中の値 → 落ち着いた値）。
    // タイミングで変わるので、仮のものが届くことは断定せず、届いたときの形と、本物の形を確かめる。
    // 位置の保存や進捗には、本物（fraction が有限）だけを使う
    test('relocate の detail の形。最初の表示の直後は、fraction が NaN で範囲が空の、仮のものが先に届くことがある', async ({
      page,
    }, testInfo) => {
      const { expected } = await openBook(page, testInfo);
      const events = await eventsNamed(page, 'relocate');
      expect(events.length).toBeGreaterThan(0);
      let settledSeen = false;
      for (const event of events) {
        const detail = event.detail as {
          cfi: string;
          range: { range: boolean; text: string };
        } & Record<string, unknown>;
        expect(Object.keys(detail).sort()).toEqual(
          ['cfi', 'fraction', 'location', 'pageItem', 'range', 'section', 'time', 'tocItem'].sort(),
        );
        expect(detail.section).toEqual({ current: 0, total: 3 });
        expect(detail.pageItem).toBeNull();
        expect(detail.tocItem).toMatchObject({
          label: expected.toc[0]?.title,
          href: 'EPUB/text/ch1.xhtml',
        });
        expect(detail.range.range).toBe(true);
        const fraction = relocateFraction(event);
        if (Number.isNaN(fraction)) {
          // 仮：本物より前にだけ届く。範囲は空で、CFI は、章の本文を指すだけ
          expect(settledSeen, '仮の relocate は、本物より前に届く').toBe(false);
          expect(detail.range.text).toBe('');
          expect(detail.cfi).toBe('epubcfi(/6/2!/4)');
        } else {
          // 本物：0〜1 の進み具合と、画面に見えている範囲（空でない）。CFI は範囲CFI
          settledSeen = true;
          expect(fraction).toBeGreaterThanOrEqual(0);
          expect(fraction).toBeLessThanOrEqual(1);
          expect(detail.range.text.length).toBeGreaterThan(0);
          expect(detail.cfi).toMatch(/^epubcfi\(\/6\/2!\/4,/);
        }
      }
      expect(settledSeen, '本物の relocate が届いている').toBe(true);
    });

    test('relocate の cfi は範囲CFI。始点に直して goTo に渡すと、その頁に戻る', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo);
      const result = await page.evaluate(async () => {
        const { view, CFI } = window.sp;
        const first = view.lastLocation?.cfi ?? '';
        const start = CFI.collapse(first);
        await view.goTo(2);
        await view.goTo(start);
        return { first, start, section: view.renderer.getContents()[0]?.index };
      });
      expect(result.first).toContain(',');
      expect(result.start).not.toContain(',');
      expect(result.section).toBe(0);
      await expectInViewport(page, 'p-1-1');
    });

    test('章が変わると、load → create-overlay の順で、新しい章の index つきで届く', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo);
      await page.evaluate(() => {
        window.sp.events.length = 0;
        return window.sp.view.goTo(1);
      });
      await expect.poll(async () => (await eventsNamed(page, 'create-overlay')).length).toBe(1);
      const names = (await page.evaluate(() => window.sp.events)).map((event) => event.name);
      expect(names.indexOf('load')).toBeGreaterThanOrEqual(0);
      expect(names.indexOf('load')).toBeLessThan(names.indexOf('create-overlay'));
      expect((await eventsNamed(page, 'load'))[0]?.detail).toEqual({ doc: 'Document', index: 1 });
      expect((await eventsNamed(page, 'create-overlay'))[0]?.detail).toEqual({ index: 1 });
    });

    test('link：本文内リンク（脚注）を押すと届く。既定では、その href へ goTo する', async ({
      page,
    }, testInfo) => {
      const { expected } = await openBook(page, testInfo);
      const callsBefore = await page.evaluate(() => window.sp.goToCalls.length);
      await (await bookFrame(page)).locator(`#${expected.footnote.referenceId}`).click();
      await expect.poll(async () => (await eventsNamed(page, 'link')).length).toBe(1);
      const [link] = await eventsNamed(page, 'link');
      expect(link).toEqual({
        name: 'link',
        // href は、本の中のパスに直してある。a は、押された <a>
        detail: {
          a: `<a#${expected.footnote.referenceId}>`,
          href: `EPUB/text/ch1.xhtml#${expected.footnote.noteId}`,
        },
        cancelable: true,
      });
      // goTo は呼ばれる。そのあと、頁がどうなるかは、次の2つの試験が確かめる
      await expect
        .poll(() => page.evaluate(() => window.sp.goToCalls.length))
        .toBe(callsBefore + 1);
      expect(await page.evaluate(() => window.sp.goToCalls.slice(-1))).toEqual([
        `EPUB/text/ch1.xhtml#${expected.footnote.noteId}`,
      ]);
    });

    // 同じ章の中のリンクは、押した直後の1フレームのあいだは、移動が打ち消される。
    // paginator.js が、本文の文書の focusin（押すと、リンクにフォーカスが入る）で、次のフレームに、
    // フォーカスを受けた要素へスクロールするため。リンクを押した速さ（mousedown と click が1フレームの内）で
    // 起きる。Playwright の click() でも、手元では4回中4回、同じ結果になった。ここでは、
    // フォーカスと click を同じタスクで行い、順序を決めて、起きるかどうかを確かめる。
    // 戻り値は、link のあとの、頁の左端（start）の並びと、2フレーム待ったあとの値
    const pressLink = (page: Page, linkId: string, workaround: boolean) =>
      page.evaluate(
        async ({ id, useWorkaround }) => {
          const { view } = window.sp;
          const anchor = view.renderer.getContents()[0]?.doc.getElementById(id);
          if (!anchor) throw new Error('リンクがない');
          const initial = view.renderer.start;
          const starts: number[] = [];
          view.addEventListener('relocate', () => {
            starts.push(view.renderer.start);
          });
          if (useWorkaround) {
            // 既定の goTo を止めて、次のフレームの、focusin の処理のあとに、自分で goTo する
            view.addEventListener('link', (event) => {
              event.preventDefault();
              const { href } = (event as CustomEvent<{ href: string }>).detail;
              requestAnimationFrame(() => {
                void view.goTo(href);
              });
            });
          }
          anchor.focus();
          anchor.click();
          await new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
              requestAnimationFrame(() => {
                resolve();
              });
            });
          });
          return { initial, starts, final: view.renderer.start };
        },
        { id: linkId, useWorkaround: workaround },
      );

    test('link：同じ章の中への移動は、押した直後の1フレームのうちは、リンクのある頁へ戻される', async ({
      page,
    }, testInfo) => {
      const { expected } = await openBook(page, testInfo);
      const result = await pressLink(page, expected.footnote.referenceId, false);
      // いったん脚注の頁へ移り（relocate）、そのあと、リンクの頁へ戻る
      expect(result.starts.length).toBeGreaterThanOrEqual(2);
      expect(result.starts[0]).toBeGreaterThan(result.initial);
      expect(result.final).toBe(result.initial);
      await expectInViewport(page, expected.footnote.referenceId);
      await expect(
        (await bookFrame(page)).locator(`#${expected.footnote.noteId}`),
      ).not.toBeInViewport();
    });

    test('link：既定の goTo を止めて、次のフレームに自分で goTo すれば、脚注の頁に留まる', async ({
      page,
    }, testInfo) => {
      const { expected } = await openBook(page, testInfo);
      const result = await pressLink(page, expected.footnote.referenceId, true);
      expect(result.final).toBeGreaterThan(result.initial);
      await expectInViewport(page, expected.footnote.noteId);
    });

    test('link：preventDefault すると、goTo しない', async ({ page }, testInfo) => {
      const { expected } = await openBook(page, testInfo);
      await page.evaluate(() => window.sp.prevent.add('link'));
      const callsBefore = await page.evaluate(() => window.sp.goToCalls.length);
      await (await bookFrame(page)).locator(`#${expected.footnote.referenceId}`).click();
      await expect.poll(async () => (await eventsNamed(page, 'link')).length).toBe(1);
      expect(await page.evaluate(() => window.sp.goToCalls.length)).toBe(callsBefore);
    });

    test('external-link：外部リンクを押すと届く。既定では window.open(href, "_blank")', async ({
      page,
    }, testInfo) => {
      const { expected } = await openBook(page, testInfo);
      await page.evaluate(() => window.sp.view.goTo('EPUB/text/ch3.xhtml#p-3-2'));
      await (await bookFrame(page)).locator(`a[href="${expected.externalLink.href}"]`).click();
      await expect.poll(async () => (await eventsNamed(page, 'external-link')).length).toBe(1);
      const [external] = await eventsNamed(page, 'external-link');
      expect(external).toEqual({
        name: 'external-link',
        // href_ は、属性のままの値。a は、押された <a>
        detail: { a: '<a>', href_: expected.externalLink.href },
        cancelable: true,
      });
      expect(await page.evaluate(() => window.sp.opened)).toEqual([
        [expected.externalLink.href, '_blank'],
      ]);
    });

    test('external-link：preventDefault すると、window.open しない', async ({ page }, testInfo) => {
      const { expected } = await openBook(page, testInfo);
      await page.evaluate(() => {
        window.sp.prevent.add('external-link');
        return window.sp.view.goTo('EPUB/text/ch3.xhtml#p-3-2');
      });
      await (await bookFrame(page)).locator(`a[href="${expected.externalLink.href}"]`).click();
      await expect.poll(async () => (await eventsNamed(page, 'external-link')).length).toBe(1);
      expect(await page.evaluate(() => window.sp.opened)).toEqual([]);
    });

    test('external-link：スキームを問わず（javascript:・mailto:・file:・data: を含む）届き、既定では window.open する', async ({
      page,
    }, testInfo) => {
      const { expected } = await openBook(page, testInfo);
      const hrefs = [
        'https://example.com/',
        'http://example.com/',
        'mailto:x@example.com',
        'javascript:void(0)',
        'file:///etc/passwd',
        'data:text/plain,hi',
        'tel:123',
      ];
      await page.evaluate(() => window.sp.view.goTo('EPUB/text/ch3.xhtml#p-3-2'));
      await page.evaluate(
        ({ selector, targets }) => {
          const anchor = window.sp.view.renderer
            .getContents()[0]
            ?.doc.querySelector<HTMLAnchorElement>(selector);
          if (!anchor) throw new Error('外部リンクがない');
          // 同じ <a> の href を書き換えて、押したことにする。href の属性の値で、外部かどうかが決まる
          for (const href of targets) {
            anchor.setAttribute('href', href);
            anchor.click();
          }
        },
        { selector: `#${expected.externalLink.paragraphId} a`, targets: hrefs },
      );
      await expect
        .poll(async () => (await eventsNamed(page, 'external-link')).length)
        .toBe(hrefs.length);
      const details = (await eventsNamed(page, 'external-link')).map(
        (event) => (event.detail as { href_: string }).href_,
      );
      expect(details).toEqual(hrefs);
      expect(await page.evaluate(() => window.sp.opened)).toEqual(
        hrefs.map((href) => [href, '_blank']),
      );
    });

    test('draw-annotation：addAnnotation で、表示中の章の注釈が届く。draw に描画関数を渡して描く', async ({
      page,
    }, testInfo) => {
      const { expected } = await openBook(page, testInfo);
      const second = occurrenceAt(expected, 2);
      const result = await page.evaluate(async (target) => {
        const { view } = window.sp;
        window.sp.autoDraw = true;
        const doc = view.renderer.getContents()[0]?.doc;
        if (!doc) throw new Error('表示していない');
        const value = view.getCFI(
          0,
          window.sp.textRange(doc, target.paragraphId, target.start, target.end),
        );
        const returned = await view.addAnnotation({ value, color: 'rgb(255, 128, 0)' });
        const overlay = view.renderer.getContents()[0]?.overlayer?.element;
        const group = overlay?.firstElementChild;
        return {
          value,
          returned,
          drawn: {
            children: overlay?.children.length,
            tag: group?.tagName,
            fill: group?.getAttribute('fill'),
            hasRects: (group?.children.length ?? 0) > 0,
          },
        };
      }, second);
      expect(result.returned).toEqual({ index: 0, label: expected.chapters[0]?.title });
      expect(result.drawn).toEqual({
        children: 1,
        tag: 'g',
        fill: 'rgb(255, 128, 0)',
        hasRects: true,
      });
      const [drawEvent] = await eventsNamed(page, 'draw-annotation');
      expect(drawEvent).toEqual({
        name: 'draw-annotation',
        detail: {
          draw: 'function(2)',
          annotation: { value: result.value, color: 'rgb(255, 128, 0)' },
          doc: 'Document',
          range: {
            range: true,
            text: second.text,
            startOffset: second.start,
            endOffset: second.end,
          },
        },
        cancelable: false,
      });
    });

    test('show-annotation：描いた注釈を、実際にクリックすると、値・章の番号・範囲つきで届く', async ({
      page,
    }, testInfo) => {
      const { expected } = await openBook(page, testInfo);
      const second = occurrenceAt(expected, 2);
      const point = await page.evaluate(async (target) => {
        const { view } = window.sp;
        window.sp.autoDraw = true;
        const doc = view.renderer.getContents()[0]?.doc;
        const iframe = doc?.defaultView?.frameElement;
        if (!doc || !iframe) throw new Error('表示していない');
        const range = window.sp.textRange(doc, target.paragraphId, target.start, target.end);
        const value = view.getCFI(0, range);
        await view.addAnnotation({ value });
        const rect = range.getClientRects()[0];
        if (!rect) throw new Error('範囲に矩形がない');
        // 範囲の矩形は iframe の中の座標。iframe の位置を足して、ページの座標にする
        const frame = iframe.getBoundingClientRect();
        return {
          value,
          x: frame.left + rect.left + rect.width / 2,
          y: frame.top + rect.top + rect.height / 2,
        };
      }, second);
      await page.mouse.click(point.x, point.y);
      await expect.poll(async () => (await eventsNamed(page, 'show-annotation')).length).toBe(1);
      const [shown] = await eventsNamed(page, 'show-annotation');
      expect(shown).toEqual({
        name: 'show-annotation',
        detail: {
          value: point.value,
          index: 0,
          range: {
            range: true,
            text: second.text,
            startOffset: second.start,
            endOffset: second.end,
          },
        },
        cancelable: false,
      });
    });

    test('注釈を描いていない場所を押しても、show-annotation は届かない', async ({
      page,
    }, testInfo) => {
      const { expected } = await openBook(page, testInfo);
      const second = occurrenceAt(expected, 2);
      await page.evaluate(async (target) => {
        const { view } = window.sp;
        window.sp.autoDraw = true;
        const doc = view.renderer.getContents()[0]?.doc;
        if (!doc) throw new Error('表示していない');
        await view.addAnnotation({
          value: view.getCFI(
            0,
            window.sp.textRange(doc, target.paragraphId, target.start, target.end),
          ),
        });
      }, second);
      // 注釈の無い段落の本文を押す
      await (await bookFrame(page)).locator('#p-1-1').click();
      // 押した結果は、クリックの処理が終わってから見る。ここでは、段落を1つ押しただけなので、
      // 何も届かないことを、位置の変化がないことで確かめる
      expect(await eventsNamed(page, 'show-annotation')).toEqual([]);
    });

    test('showAnnotation：注釈の位置へ移り、show-annotation が届く（表示していない章でも）', async ({
      page,
    }, testInfo) => {
      const { expected } = await openBook(page, testInfo);
      const third = occurrenceAt(expected, 3);
      const value = await page.evaluate(async (target) => {
        const { view } = window.sp;
        const doc = await view.book.sections[1]?.createDocument();
        if (!doc) throw new Error('章の文書を作れない');
        const cfi = view.getCFI(
          1,
          window.sp.textRange(doc, target.paragraphId, target.start, target.end),
        );
        await view.showAnnotation({ value: cfi });
        return cfi;
      }, third);
      expect(await displayedSections(page)).toEqual([1]);
      await expectInViewport(page, third.paragraphId);
      const [shown] = await eventsNamed(page, 'show-annotation');
      expect(shown?.detail).toEqual({
        value,
        index: 1,
        range: { range: true, text: third.text, startOffset: third.start, endOffset: third.end },
      });
    });

    test('addAnnotation：表示していない章には描かれない。戻り値は章の番号と目次の名前', async ({
      page,
    }, testInfo) => {
      const { expected } = await openBook(page, testInfo);
      const third = occurrenceAt(expected, 3);
      const returned = await page.evaluate(async (target) => {
        const { view } = window.sp;
        window.sp.autoDraw = true;
        const doc = await view.book.sections[1]?.createDocument();
        if (!doc) throw new Error('章の文書を作れない');
        const cfi = view.getCFI(
          1,
          window.sp.textRange(doc, target.paragraphId, target.start, target.end),
        );
        const result = await view.addAnnotation({ value: cfi });
        // その章を表示しても、勝手には描かれない（注釈は、foliate-js が覚えない）
        await view.goTo(1);
        return {
          result,
          children: view.renderer.getContents()[0]?.overlayer?.element.children.length ?? -1,
        };
      }, third);
      expect(returned).toEqual({
        result: { index: 1, label: expected.chapters[1]?.title },
        children: 0,
      });
      expect(await eventsNamed(page, 'draw-annotation')).toEqual([]);
    });

    // drawAnnotations は、位置が解決できなかった注釈の ID を返す（詳細設計§5.4）。
    // addAnnotation が、解決できないことを、どう知らせるか
    test('addAnnotation：解決できない位置の知らせ方', async ({ page }, testInfo) => {
      const { expected } = await openBook(page, testInfo);
      const outcomes = await page.evaluate(async () => {
        const { view } = window.sp;
        window.sp.autoDraw = true;
        const attempt = async (value: string): Promise<unknown> => {
          try {
            return { resolved: await view.addAnnotation({ value }) };
          } catch (error) {
            return { rejected: (error as Error).name };
          }
        };
        return {
          garbage: await attempt('garbage'),
          outOfRange: await attempt('epubcfi(/6/999!/4/2)'),
          missingNodeDisplayed: await attempt('epubcfi(/6/2!/4/998/1:0)'),
          missingNodeHidden: await attempt('epubcfi(/6/4!/4/998/1:0)'),
        };
      });
      expect(outcomes).toEqual({
        // 解釈できない文字列と、表示中の章の中に無い節点は、TypeError で拒否される
        garbage: { rejected: 'TypeError' },
        missingNodeDisplayed: { rejected: 'TypeError' },
        // 範囲外の章は、何も描かず、index: -1 を返して成功する（goTo と同じ、黙った何もしない）
        outOfRange: { resolved: { index: -1, label: '' } },
        // 表示していない章は、節点があるかを確かめられず、成功を返す。描かれないので、あとでその章を
        // 表示して create-overlay が届くまで、解決できない位置だと分からない
        missingNodeHidden: { resolved: { index: 1, label: expected.chapters[1]?.title } },
      });
    });

    test('注釈は、章を離れると消える。create-overlay のたびに、描き直す必要がある', async ({
      page,
    }, testInfo) => {
      const { expected } = await openBook(page, testInfo);
      const second = occurrenceAt(expected, 2);
      const counts = await page.evaluate(async (target) => {
        const { view } = window.sp;
        window.sp.autoDraw = true;
        const children = (): number =>
          view.renderer.getContents()[0]?.overlayer?.element.children.length ?? -1;
        const doc = view.renderer.getContents()[0]?.doc;
        if (!doc) throw new Error('表示していない');
        const value = view.getCFI(
          0,
          window.sp.textRange(doc, target.paragraphId, target.start, target.end),
        );
        await view.addAnnotation({ value });
        const drawn = children();
        await view.goTo(1);
        await view.goTo(0);
        const afterReturn = children();
        await view.addAnnotation({ value });
        return { drawn, afterReturn, afterReadd: children() };
      }, second);
      expect(counts).toEqual({ drawn: 1, afterReturn: 0, afterReadd: 1 });
    });

    test('deleteAnnotation：描いた注釈を消す', async ({ page }, testInfo) => {
      const { expected } = await openBook(page, testInfo);
      const second = occurrenceAt(expected, 2);
      const counts = await page.evaluate(async (target) => {
        const { view } = window.sp;
        window.sp.autoDraw = true;
        const children = (): number =>
          view.renderer.getContents()[0]?.overlayer?.element.children.length ?? -1;
        const doc = view.renderer.getContents()[0]?.doc;
        if (!doc) throw new Error('表示していない');
        const value = view.getCFI(
          0,
          window.sp.textRange(doc, target.paragraphId, target.start, target.end),
        );
        await view.addAnnotation({ value });
        const drawn = children();
        await view.deleteAnnotation({ value });
        return { drawn, afterDelete: children() };
      }, second);
      expect(counts).toEqual({ drawn: 1, afterDelete: 0 });
    });

    test('選択：本文の iframe の文書に selectionchange が届く。選択の範囲は、その文書の Range', async ({
      page,
    }, testInfo) => {
      const { expected } = await openBook(page, testInfo);
      const second = occurrenceAt(expected, 2);
      const selected = await page.evaluate(async (target) => {
        const { view } = window.sp;
        const doc = view.renderer.getContents()[0]?.doc;
        const selection = doc?.getSelection();
        if (!doc || !selection) throw new Error('表示していない');
        const changed = new Promise<void>((resolve) => {
          doc.addEventListener(
            'selectionchange',
            () => {
              resolve();
            },
            { once: true },
          );
        });
        selection.removeAllRanges();
        selection.addRange(window.sp.textRange(doc, target.paragraphId, target.start, target.end));
        await changed;
        const range = selection.getRangeAt(0);
        const rect = range.getBoundingClientRect();
        return {
          text: selection.toString(),
          cfiMatches:
            view.getCFI(0, range) ===
            view.getCFI(0, window.sp.textRange(doc, target.paragraphId, target.start, target.end)),
          hasRect: rect.width > 0 && rect.height > 0,
          // 本文の文書の Range は、アプリのページの Range ではない（別の realm）
          sameRealm: range instanceof Range,
        };
      }, second);
      expect(selected).toEqual({
        text: second.text,
        cfiMatches: true,
        hasRect: true,
        sameRealm: false,
      });
    });
  });

  // =========================================================================================
  test.describe('③ Overlayer の描画関数', () => {
    test('描画関数は、矩形から SVG の <g> を作る（highlight・underline・strikethrough・squiggly・outline）', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo, { open: false });
      const result = await page.evaluate(() => {
        const { Overlayer } = window.sp;
        const rects = [{ left: 10, top: 20, right: 40, bottom: 32, width: 30, height: 12 }];
        const attributes = (element: Element, names: string[]): Record<string, string | null> =>
          Object.fromEntries(names.map((name) => [name, element.getAttribute(name)]));
        const shape = (group: SVGElement, group_names: string[], child_names: string[]) => ({
          tag: group.tagName,
          group: attributes(group, group_names),
          children: Array.from(group.children, (child): Record<string, string | null> => ({
            tag: child.tagName,
            ...attributes(child, child_names),
          })),
        });
        const box = ['x', 'y', 'width', 'height'];
        const highlightGroup = Overlayer.highlight(rects, { color: 'blue' });
        const image = Overlayer.copyImage(rects, { src: 'blob:image' });
        return {
          statics: Object.getOwnPropertyNames(Overlayer)
            .filter(
              (name) =>
                typeof (Overlayer as unknown as Record<string, unknown>)[name] === 'function',
            )
            .sort(),
          highlight: shape(highlightGroup, ['fill'], box),
          highlightStyle: {
            opacity: highlightGroup.style.opacity,
            blendMode: highlightGroup.style.mixBlendMode,
          },
          copyImage: { tag: image.tagName, ...attributes(image, ['href', ...box]) },
          underline: shape(Overlayer.underline(rects, { color: 'blue', width: 2 }), ['fill'], box),
          underlineVertical: shape(
            Overlayer.underline(rects, { color: 'blue', width: 2, writingMode: 'vertical-rl' }),
            ['fill'],
            box,
          ),
          strikethrough: shape(
            Overlayer.strikethrough(rects, { color: 'blue', width: 2 }),
            ['fill'],
            box,
          ),
          squiggly: shape(
            Overlayer.squiggly(rects, { color: 'blue', width: 2 }),
            ['fill', 'stroke', 'stroke-width'],
            ['d'],
          ),
          outline: shape(
            Overlayer.outline(rects, { color: 'blue' }),
            ['fill', 'stroke', 'stroke-width'],
            [...box, 'rx'],
          ),
        };
      });
      expect(result.statics).toEqual(
        ['copyImage', 'highlight', 'outline', 'squiggly', 'strikethrough', 'underline'].sort(),
      );
      expect(result.highlight).toEqual({
        tag: 'g',
        group: { fill: 'blue' },
        children: [{ tag: 'rect', x: '10', y: '20', width: '30', height: '12' }],
      });
      // 蛍光ペンの濃さと重ね方は、CSS の変数で変えられる（変数が無いときの既定は、濃さ .3、重ね方は通常）
      expect(result.highlightStyle).toEqual({
        opacity: 'var(--overlayer-highlight-opacity, .3)',
        blendMode: 'var(--overlayer-highlight-blend-mode, normal)',
      });
      // 画像の複製は、<g> でなく <image> を1つ返す（矩形は先頭の1つだけを使う）
      expect(result.copyImage).toEqual({
        tag: 'image',
        href: 'blob:image',
        x: '10',
        y: '20',
        width: '30',
        height: '12',
      });
      // 下線は、矩形の下端（bottom）に、太さの分だけ重ねる
      expect(result.underline.children).toEqual([
        { tag: 'rect', x: '10', y: '30', width: '30', height: '2' },
      ]);
      // 縦書きの指定（writingMode）では、矩形の右端（right）に、縦に引く
      expect(result.underlineVertical.children).toEqual([
        { tag: 'rect', x: '38', y: '20', width: '2', height: '12' },
      ]);
      expect(result.strikethrough.children).toEqual([
        { tag: 'rect', x: '10', y: '26', width: '30', height: '2' },
      ]);
      expect(result.squiggly.group).toEqual({ fill: 'none', stroke: 'blue', 'stroke-width': '2' });
      expect(result.squiggly.children[0]?.tag).toBe('path');
      expect(result.squiggly.children[0]?.d).toMatch(/^M10 32/);
      expect(result.outline.group).toEqual({ fill: 'none', stroke: 'blue', 'stroke-width': '3' });
      expect(result.outline.children).toEqual([
        { tag: 'rect', x: '10', y: '20', width: '30', height: '12', rx: '3' },
      ]);
    });

    test('Overlayer：add・hitTest・remove・redraw', async ({ page }, testInfo) => {
      const { expected } = await openBook(page, testInfo);
      const second = occurrenceAt(expected, 2);
      const result = await page.evaluate((target) => {
        const { Overlayer } = window.sp;
        const doc = window.sp.view.renderer.getContents()[0]?.doc;
        if (!doc) throw new Error('表示していない');
        const range = window.sp.textRange(doc, target.paragraphId, target.start, target.end);
        const rect = range.getClientRects()[0];
        if (!rect) throw new Error('範囲に矩形がない');
        const inside = { x: rect.left + 1, y: rect.top + 1 };
        const overlayer = new Overlayer();
        const hit = (point: { x: number; y: number }) => {
          const [key, found] = overlayer.hitTest(point);
          return key === undefined ? null : { key, sameRange: found === range };
        };
        overlayer.add('a', range, Overlayer.highlight, { color: 'red' });
        const afterA = overlayer.element.children.length;
        overlayer.add('b', range, Overlayer.underline, { color: 'red' });
        const hitBoth = hit(inside);
        // 同じキーで足すと、置き換わる
        overlayer.add('b', range, Overlayer.underline, { color: 'blue' });
        const afterReplace = overlayer.element.children.length;
        overlayer.remove('b');
        const hitAfterRemove = hit(inside);
        overlayer.remove('no-such-key');
        // 範囲の位置が変わったあとで redraw すると、新しい位置で描き直す（矩形を取り直す）
        const paragraph = range.startContainer.parentElement;
        if (!paragraph) throw new Error('段落がない');
        paragraph.style.transform = 'translateY(40px)';
        const moved = range.getClientRects()[0];
        if (!moved) throw new Error('移動したあとの範囲に矩形がない');
        overlayer.redraw();
        const drawnY = overlayer.element.querySelector('rect')?.getAttribute('y');
        return {
          afterA,
          hitBoth,
          afterReplace,
          hitAfterRemove,
          hitOutside: hit({ x: -10, y: -10 }),
          afterRedraw: overlayer.element.children.length,
          tag: overlayer.element.tagName,
          movedDown: moved.top > rect.top,
          drawnAtMovedRect: drawnY === String(moved.top),
          hitMoved: hit({ x: moved.left + 1, y: moved.top + 1 }),
          hitOld: hit(inside),
        };
      }, second);
      expect(result).toEqual({
        afterA: 1,
        // 後から足した注釈が先に当たる
        hitBoth: { key: 'b', sameRange: true },
        afterReplace: 2,
        hitAfterRemove: { key: 'a', sameRange: true },
        hitOutside: null,
        afterRedraw: 1,
        tag: 'svg',
        movedDown: true,
        drawnAtMovedRect: true,
        hitMoved: { key: 'a', sameRange: true },
        hitOld: null,
      });
    });
  });

  // =========================================================================================
  test.describe('④ epubcfi.js', () => {
    test('export の一覧', async ({ page }, testInfo) => {
      await openBook(page, testInfo, { open: false });
      const names = await page.evaluate(() => Object.keys(window.sp.CFI).sort());
      expect(names).toEqual([
        'collapse',
        'compare',
        'fake',
        'fromCalibreHighlight',
        'fromCalibrePos',
        'fromElements',
        'fromRange',
        'isCFI',
        'joinIndir',
        'parse',
        'toElement',
        'toRange',
      ]);
    });

    test('fromRange・toRange：範囲 → CFI → 範囲 が往復する。表示中の文書でも、表示していない章の文書でも、同じCFI', async ({
      page,
    }, testInfo) => {
      const { expected } = await openBook(page, testInfo);
      const second = occurrenceAt(expected, 2);
      const result = await page.evaluate(async (target) => {
        const { view, CFI } = window.sp;
        const shown = view.renderer.getContents()[0]?.doc;
        const inert = await view.book.sections[0]?.createDocument();
        if (!shown || !inert) throw new Error('文書がない');
        const rangeShown = window.sp.textRange(shown, target.paragraphId, target.start, target.end);
        const rangeInert = window.sp.textRange(inert, target.paragraphId, target.start, target.end);
        const full = view.getCFI(0, rangeShown);
        const inChapter = CFI.fromRange(rangeShown);
        const back = CFI.toRange(shown, CFI.parse(inChapter));
        const resolved = view.resolveCFI(full);
        const viaView =
          typeof resolved.anchor === 'function' ? (resolved.anchor(inert) as Range) : null;
        return {
          full,
          sameForInert: view.getCFI(0, rangeInert) === full,
          inChapter,
          back: {
            text: back.toString(),
            startOffset: back.startOffset,
            endOffset: back.endOffset,
            sameNode: back.startContainer === rangeShown.startContainer,
          },
          viaView: viaView ? { text: viaView.toString(), startOffset: viaView.startOffset } : null,
        };
      }, second);
      // 章の接頭辞（/6/2!）は、view.getCFI が足す。epubcfi.js の fromRange は、章の文書の中だけを表す
      expect(result.full).toBe(
        `epubcfi(/6/2!/4/6[${second.paragraphId}],/1:${String(second.start)},/1:${String(second.end)})`,
      );
      expect(result.sameForInert).toBe(true);
      expect(result.inChapter).toBe(
        `epubcfi(/4/6[${second.paragraphId}],/1:${String(second.start)},/1:${String(second.end)})`,
      );
      expect(result.back).toEqual({
        text: second.text,
        startOffset: second.start,
        endOffset: second.end,
        sameNode: true,
      });
      expect(result.viaView).toEqual({ text: second.text, startOffset: second.start });
    });

    test('compare：-1・0・1 を返す。章をまたいでも、文書の順になる', async ({ page }, testInfo) => {
      const { expected } = await openBook(page, testInfo);
      const result = await page.evaluate(async (targets) => {
        const { view, CFI } = window.sp;
        const cfis: string[] = [];
        for (const target of targets) {
          const index = Number(target.paragraphId.split('-')[1]) - 1;
          const doc = await view.book.sections[index]?.createDocument();
          if (!doc) throw new Error('章の文書を作れない');
          cfis.push(
            view.getCFI(
              index,
              window.sp.textRange(doc, target.paragraphId, target.start, target.end),
            ),
          );
        }
        const [first, second, third] = cfis;
        if (first === undefined || second === undefined || third === undefined)
          throw new Error('CFI がない');
        return {
          cfis,
          ordered: [
            CFI.compare(first, second),
            CFI.compare(second, first),
            CFI.compare(first, first),
          ],
          acrossSections: [CFI.compare(second, third), CFI.compare(third, second)],
          // 範囲CFIは、自分の始点（collapse）より後ろ、終点（collapse の第2引数）より前に並ぶ
          rangeAgainstItsPoints: [
            CFI.compare(first, CFI.collapse(first)),
            CFI.compare(first, CFI.collapse(first, true)),
          ],
          sortedFromReversed: [...cfis].reverse().sort(CFI.compare),
        };
      }, expected.repeatedWord.occurrences);
      expect(result.ordered).toEqual([-1, 1, 0]);
      expect(result.acrossSections).toEqual([-1, 1]);
      expect(result.rangeAgainstItsPoints).toEqual([1, -1]);
      expect(result.sortedFromReversed).toEqual(result.cfis);
    });

    test('collapse・isCFI・joinIndir・fake・fromElements・parse の振る舞い', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo);
      const result = await page.evaluate(async () => {
        const { view, CFI } = window.sp;
        const inert = await view.book.sections[0]?.createDocument();
        const first = inert?.getElementById('p-1-2');
        const next = inert?.getElementById('p-1-3');
        if (!first || !next) throw new Error('段落がない');
        const range = 'epubcfi(/6/2!/4/6[p-1-2],/1:32,/1:34)';
        return {
          start: CFI.collapse(range),
          end: CFI.collapse(range, true),
          isCfi: [
            CFI.isCFI.test(range),
            CFI.isCFI.test('garbage'),
            CFI.isCFI.test(`${range} 末尾`),
            CFI.isCFI.test(`先頭 ${range}`),
          ],
          joined: CFI.joinIndir('epubcfi(/6/2)', 'epubcfi(/4/6[p-1-2])'),
          fakeFrom: CFI.fake.fromIndex(2),
          fakeTo: CFI.fake.toIndex((CFI.parse('epubcfi(/6/6)') as unknown[][])[0]),
          fromElements: CFI.fromElements([first, next]),
          parsed: CFI.parse(range),
        };
      });
      expect(result).toEqual({
        start: 'epubcfi(/6/2!/4/6[p-1-2]/1:32)',
        end: 'epubcfi(/6/2!/4/6[p-1-2]/1:34)',
        isCfi: [true, false, false, false],
        joined: 'epubcfi(/6/2!/4/6[p-1-2])',
        fakeFrom: 'epubcfi(/6/6)',
        fakeTo: 2,
        fromElements: ['epubcfi(/4/6[p-1-2])', 'epubcfi(/4/8[p-1-3])'],
        parsed: {
          parent: [
            [{ index: 6 }, { index: 2 }],
            [{ index: 4 }, { index: 6, id: 'p-1-2' }],
          ],
          start: [[{ index: 1, offset: 32 }]],
          end: [[{ index: 1, offset: 34 }]],
        },
      });
    });
  });

  // =========================================================================================
  test.describe('⑤ paginator の属性とスタイル', () => {
    test('観測する属性は、flow・gap・margin・max-inline-size・max-block-size・max-column-count', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo);
      const result = await page.evaluate(() => {
        const paginator = customElements.get('foliate-paginator') as unknown as
          { observedAttributes: string[] } | undefined;
        return {
          tag: window.sp.view.renderer.tagName,
          observed: [...(paginator?.observedAttributes ?? [])].sort(),
        };
      });
      expect(result).toEqual({
        tag: 'FOLIATE-PAGINATOR',
        observed: [
          'flow',
          'gap',
          'margin',
          'max-block-size',
          'max-column-count',
          'max-inline-size',
        ],
      });
    });

    test('flow：属性が無ければ頁をめくる表示。scrolled にすると、スクロール表示になる', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo);
      const before = await page.evaluate(() => {
        const { renderer } = window.sp.view;
        return { flow: renderer.getAttribute('flow'), scrolled: renderer.scrolled };
      });
      expect(before).toEqual({ flow: null, scrolled: false });

      // scrolled と size は、属性を読むだけで、描き直したかどうかは分からない。本文の段組み（column-width）で見る
      const columnWidth = async (): Promise<string> =>
        (await bookFrame(page)).evaluate(
          () => getComputedStyle(document.documentElement).columnWidth,
        );
      expect(await columnWidth()).toMatch(/^[\d.]+px$/);

      // 属性を変えた呼び出しの中で（描画の合間を待たずに）、render() が1回呼ばれる。本文の段組みだけでは、
      // この呼び出しで描き直されたのか、あとから ResizeObserver が描き直したのか、見分けがつかない
      // （flow を変えると表示領域の大きさも変わるので、どちらの経路でも描き直される）。呼び出しを数えて見分ける
      const renderCalls = await page.evaluate(() => {
        const { renderer } = window.sp.view;
        const original = renderer.render.bind(renderer);
        let calls = 0;
        renderer.render = (): void => {
          calls += 1;
          original();
        };
        renderer.setAttribute('flow', 'scrolled');
        return calls;
      });
      expect(renderCalls).toBe(1);
      // スクロール表示の size は、表示領域の高さ（頁めくりのときは、頁の幅）
      await expect
        .poll(() =>
          page.evaluate(() => ({
            scrolled: window.sp.view.renderer.scrolled,
            sizeIsHeight: window.sp.view.renderer.size === window.sp.view.clientHeight,
          })),
        )
        .toEqual({ scrolled: true, sizeIsHeight: true });
      // 描き直された結果、本文の段組みが外れる
      await expect.poll(columnWidth).toBe('auto');
      await expectInViewport(page, 'p-1-1');

      // 属性を外すと、頁めくりの表示に戻り、本文は段組みになる
      await page.evaluate(() => {
        window.sp.view.renderer.removeAttribute('flow');
      });
      await expect.poll(columnWidth).toMatch(/^[\d.]+px$/);
      await expectInViewport(page, 'p-1-1');
    });

    // 画面の大きさの通知が、章の読み込みと重なったときの失敗（上の isRenderDuringLoad）を、偶然に任せず、
    // 必ず起こす。章の <head> に置いた <script> は、本文の body より前に動くので、そこから render() を呼ぶ。
    // 通知の経路（ResizeObserver → Paginator.render）は、この render() の呼び出しと同じところに着く
    test('render：章を読み込んでいる最中（本文の body がまだ無い間）に呼ぶと、TypeError になる。読み込みが終われば、正しく表示される', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo, { init: false });
      await page.evaluate(async () => {
        const { view } = window.sp;
        const script =
          '<script>try { parent.sp.view.renderer.render(); } catch (error) { ' +
          "parent.sp.events.push({ name: 'render-error', detail: error.name + ': ' + error.message, cancelable: false }); }</script>";
        view.book.transformTarget.addEventListener('data', (event) => {
          const detail = (event as CustomEvent<{ data: unknown; type: string }>).detail;
          if (typeof detail.data !== 'string' || detail.type !== 'application/xhtml+xml') return;
          detail.data = detail.data.replace('</head>', `${script}</head>`);
        });
        await view.init({ showTextStart: true });
      });
      await waitForSettledLocation(page);

      const errors = (await eventsNamed(page, 'render-error')).map((event) => event.detail);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(
        /^TypeError: Cannot destructure property 'style' of 'el' as it is null/,
      );
      // 読み込みが終わると、foliate-js が自分で描き直すので、本文は正しく表示される
      await expectInViewport(page, 'p-1-1');
    });

    test('gap：減らすと、頁の幅（size）が広がる。0% で、表示領域の幅になる', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo);
      const { width, defaultSize } = await page.evaluate(() => ({
        width: window.sp.view.clientWidth,
        defaultSize: window.sp.view.renderer.size,
      }));
      expect(defaultSize).toBeLessThan(width);

      await page.evaluate(() => {
        window.sp.view.renderer.setAttribute('gap', '0%');
      });
      await expect.poll(() => page.evaluate(() => window.sp.view.renderer.size)).toBe(width);
    });

    // 頁を組む向き（横書き）では、margin は上下の余白になる。増やすと、1頁に入る行が減り、頁が増える。
    // 頁の数そのものは、フォントで変わるので断定しない。同じ本文を、余白だけ変えて比べる
    test('margin：増やすと頁が増え、減らすと頁が減る。値は単位つきの長さ（px）で渡す', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo);
      // 余白を変えると、組み直しが走る。頁の数が、続けて何フレームか変わらなくなるのを待って読む
      const pagesWith = (margin: string | null): Promise<number> =>
        page.evaluate(async (value) => {
          const { renderer } = window.sp.view;
          if (value === null) renderer.removeAttribute('margin');
          else renderer.setAttribute('margin', value);
          const STABLE_FRAMES = 8;
          const MAX_FRAMES = 300;
          let last = renderer.pages;
          let stable = 0;
          for (let frame = 0; stable < STABLE_FRAMES; frame += 1) {
            if (frame >= MAX_FRAMES) throw new Error('頁の数が落ち着かない');
            await new Promise<void>((resolve) => {
              requestAnimationFrame(() => {
                resolve();
              });
            });
            if (renderer.pages === last) stable += 1;
            else {
              last = renderer.pages;
              stable = 0;
            }
          }
          return last;
        }, margin);
      const standard = await pagesWith(null);
      const wide = await pagesWith('120px');
      const none = await pagesWith('0px');
      expect(wide).toBeGreaterThan(standard);
      expect(none).toBeLessThan(standard);
      // 単位の無い値は、CSS（余白の行の高さ）と、foliate-js の計算（数として読む）で、受け取り方が食い違う。
      // 同じ「120」でも、120px とは違う組みになる。単位をつけて渡すこと
      expect(await pagesWith('120')).not.toBe(wide);
    });

    test('setStyles：文字列は本のCSSのあとに足す。[前, 後] の前は本のCSSの前、後はあとに足す', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo);
      const ratios = await page.evaluate(() => {
        const { view } = window.sp;
        // 行の高さ ÷ 文字の大きさ。本のCSSは body{line-height:1.8}
        const ratio = (): number => {
          const doc = view.renderer.getContents()[0]?.doc;
          const element = doc?.getElementById('p-1-2');
          if (!doc?.defaultView || !element) throw new Error('段落がない');
          const style = doc.defaultView.getComputedStyle(element);
          return parseFloat(style.lineHeight) / parseFloat(style.fontSize);
        };
        const book = ratio();
        view.renderer.setStyles('body{line-height:3}');
        const afterOnly = ratio();
        view.renderer.setStyles(['body{line-height:2}', '']);
        const beforeOnly = ratio();
        view.renderer.setStyles(['body{line-height:2}', 'body{line-height:3}']);
        const both = ratio();
        return { book, afterOnly, beforeOnly, both };
      });
      // 本のCSSより前に置いたものは、本のCSSに負ける。あとに置いたものは、勝つ
      expect(ratios.book).toBeCloseTo(1.8, 2);
      expect(ratios.afterOnly).toBeCloseTo(3, 2);
      expect(ratios.beforeOnly).toBeCloseTo(1.8, 2);
      expect(ratios.both).toBeCloseTo(3, 2);
    });

    test('setStyles：章を移っても、指定したスタイルは残る', async ({ page }, testInfo) => {
      await openBook(page, testInfo);
      await page.evaluate(() => {
        window.sp.view.renderer.setStyles('body{line-height:3}');
      });
      await page.evaluate(() => window.sp.view.goTo(1));
      await expect.poll(() => displayedSections(page)).toEqual([1]);
      const ratio = await page.evaluate(() => {
        const doc = window.sp.view.renderer.getContents()[0]?.doc;
        const element = doc?.getElementById('p-2-1');
        if (!doc?.defaultView || !element) throw new Error('段落がない');
        const style = doc.defaultView.getComputedStyle(element);
        return parseFloat(style.lineHeight) / parseFloat(style.fontSize);
      });
      expect(ratio).toBeCloseTo(3, 2);
    });
  });

  // =========================================================================================
  test.describe('⑥ 本文の iframe', () => {
    test('blob: のURLで、アプリと同じオリジン。sandbox は allow-same-origin と allow-scripts', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo);
      const info = await page.evaluate(() => {
        const content = window.sp.view.renderer.getContents()[0];
        const iframe = content?.doc.defaultView?.frameElement as
          HTMLIFrameElement | null | undefined;
        if (!content || !iframe) throw new Error('iframe がない');
        return {
          sameOriginBlob: iframe.src.startsWith(`blob:${location.origin}/`),
          sandbox: [...iframe.sandbox].sort(),
          scrolling: iframe.getAttribute('scrolling'),
          contentType: content.doc.contentType,
          parentIsApp: content.doc.defaultView?.parent === window,
        };
      });
      expect(info).toEqual({
        sameOriginBlob: true,
        sandbox: ['allow-same-origin', 'allow-scripts'],
        scrolling: 'no',
        contentType: 'application/xhtml+xml',
        parentIsApp: true,
      });
    });

    test('本文の中から、アプリのページに手が届く。Playwright からは、本文のフレームとして見える', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo);
      const frame = await bookFrame(page);
      // 同じオリジンでなければ、SecurityError になる
      expect(await frame.evaluate(() => window.parent.location.href)).toBe(page.url());
      expect(await frame.evaluate(() => document.contentType)).toBe('application/xhtml+xml');
    });

    test('foliate-view と foliate-paginator の shadow root は閉じている（外から shadowRoot が見えない）', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo);
      const roots = await page.evaluate(() => ({
        view: window.sp.view.shadowRoot,
        renderer: window.sp.view.renderer.shadowRoot,
      }));
      expect(roots).toEqual({ view: null, renderer: null });
    });

    test('本文の iframe は、いつも1つだけ。章を移ると、入れ替わる（頁めくり・スクロール表示のどちらでも）', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo);
      const urlsOfFrames = (): string[] => blobFrames(page).map((frame) => frame.url());
      await expect.poll(() => urlsOfFrames().length).toBe(1);

      for (const flow of ['paginated', 'scrolled']) {
        await page.evaluate((value) => {
          window.sp.view.renderer.setAttribute('flow', value);
        }, flow);
        const [current] = urlsOfFrames();
        await page.evaluate(() => window.sp.view.renderer.nextSection());
        await expect
          .poll(() => {
            const urls = urlsOfFrames();
            return urls.length === 1 && urls[0] !== current;
          })
          .toBe(true);
        // 表示している文書も、1つだけ
        expect(await page.evaluate(() => window.sp.view.renderer.getContents().length)).toBe(1);
      }
    });

    test('選択は、1つの章の文書の中に収まる。ほかの章の文書は、画面に無い', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo);
      const result = await page.evaluate(() => {
        const contents = window.sp.view.renderer.getContents();
        const doc = contents[0]?.doc;
        const selection = doc?.getSelection();
        if (!doc || !selection) throw new Error('表示していない');
        selection.selectAllChildren(doc.body);
        return {
          contents: contents.length,
          // 本文の全部を選んでも、選択の範囲は、この文書の中
          sameDocument: selection.getRangeAt(0).commonAncestorContainer.ownerDocument === doc,
          rangeCount: selection.rangeCount,
        };
      });
      expect(result).toEqual({ contents: 1, sameDocument: true, rangeCount: 1 });
    });
  });

  // =========================================================================================
  test.describe('⑦ 読み込み時の変換（book.transformTarget）', () => {
    test('load：章・CSS・画像を読み込むたびに届く。detail は {type, isScript, allow}', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo, { init: false });
      const details = await page.evaluate(async () => {
        const { view } = window.sp;
        const seen: { keys: string[]; type: string; isScript: boolean; allow: boolean }[] = [];
        view.book.transformTarget.addEventListener('load', (event) => {
          const detail = (event as CustomEvent<{ type: string; isScript: boolean; allow: boolean }>)
            .detail;
          seen.push({
            keys: Object.keys(detail).sort(),
            type: detail.type,
            isScript: detail.isScript,
            allow: detail.allow,
          });
        });
        await view.init({ lastLocation: 'EPUB/text/ch2.xhtml#fig-1' });
        return seen;
      });
      expect(new Set(details.map((detail) => detail.type))).toEqual(
        new Set(['application/xhtml+xml', 'text/css', 'image/png']),
      );
      expect(details.every((detail) => detail.keys.join() === 'allow,isScript,type')).toBe(true);
      expect(details.every((detail) => !detail.isScript && detail.allow)).toBe(true);
    });

    test('load：allow を false にした資源は、読み込まれない（図が表示されない）', async ({
      page,
    }, testInfo) => {
      const { expected } = await openBook(page, testInfo, { init: false });
      const imageWidth = (block: boolean): Promise<number> =>
        page.evaluate(async (blockImages) => {
          const { view } = window.sp;
          if (blockImages) {
            view.book.transformTarget.addEventListener('load', (event) => {
              const detail = (event as CustomEvent<{ type: string; allow: boolean }>).detail;
              if (detail.type === 'image/png') detail.allow = false;
            });
          }
          await view.init({ lastLocation: 'EPUB/text/ch2.xhtml#fig-1' });
          const image = view.renderer
            .getContents()[0]
            ?.doc.querySelector<HTMLImageElement>('#fig-1 img');
          if (!image) throw new Error('図の要素がない');
          if (!image.complete) {
            await new Promise<void>((resolve) => {
              image.addEventListener(
                'load',
                () => {
                  resolve();
                },
                { once: true },
              );
              image.addEventListener(
                'error',
                () => {
                  resolve();
                },
                { once: true },
              );
            });
          }
          return image.naturalWidth;
        }, block);

      // 止めない本と、止めた本を、別々のページで開いて比べる
      expect(await imageWidth(false)).toBe(expected.figure.width);
      await page.reload();
      await openBook(page, testInfo, { init: false });
      expect(await imageWidth(true)).toBe(0);
    });

    test('data：章の XHTML は文字列で届く。書き換えると、書き換えた内容が表示される', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo, { init: false });
      const result = await page.evaluate(async () => {
        const { view } = window.sp;
        const seen: { name: string; type: string; kind: string; keys: string[] }[] = [];
        view.book.transformTarget.addEventListener('data', (event) => {
          const detail = (event as CustomEvent<{ data: unknown; type: string; name: string }>)
            .detail;
          seen.push({
            name: detail.name,
            type: detail.type,
            kind:
              typeof detail.data === 'string'
                ? 'string'
                : Object.prototype.toString.call(detail.data),
            keys: Object.keys(detail).sort(),
          });
          if (typeof detail.data === 'string' && detail.type === 'application/xhtml+xml') {
            detail.data = detail.data.replace('第1章・第2段落', '書き換え済み・第2段落');
          }
        });
        await view.init({ showTextStart: true });
        const doc = view.renderer.getContents()[0]?.doc;
        return { seen, text: doc?.getElementById('p-1-2')?.textContent ?? null };
      });
      expect(result.text?.startsWith('書き換え済み・第2段落')).toBe(true);
      const sections = result.seen.filter((item) => item.type === 'application/xhtml+xml');
      expect(sections).toEqual([
        {
          name: 'EPUB/text/ch1.xhtml',
          type: 'application/xhtml+xml',
          kind: 'string',
          keys: ['data', 'type'],
        },
      ]);
      // name は、読み取り専用で、列挙されない（keys に出ない）
      expect(result.seen.some((item) => item.keys.includes('name'))).toBe(false);
    });

    test('本の中の <script> は、foliate-js では取り除かれず、動く。アプリのページにも届く（無害化は、アプリの責任）', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo, { init: false });
      await page.evaluate(async () => {
        const { view } = window.sp;
        view.book.transformTarget.addEventListener('data', (event) => {
          const detail = (event as CustomEvent<{ data: unknown; type: string }>).detail;
          if (typeof detail.data !== 'string' || detail.type !== 'application/xhtml+xml') return;
          detail.data = detail.data.replace(
            '</body>',
            '<script>window.parent.__sp00 = window.location.protocol;</script></body>',
          );
        });
        await view.init({ showTextStart: true });
      });
      await expect
        .poll(() => page.evaluate(() => (window as unknown as { __sp00?: string }).__sp00))
        .toBe('blob:');
    });

    test('変換は、表示する文書にだけ掛かる。createDocument の文書には、掛からない', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo, { init: false });
      const result = await page.evaluate(async () => {
        const { view } = window.sp;
        let dataEvents = 0;
        view.book.transformTarget.addEventListener('data', (event) => {
          dataEvents += 1;
          const detail = (event as CustomEvent<{ data: unknown }>).detail;
          if (typeof detail.data === 'string') {
            detail.data = detail.data.replace('第1章・第2段落', '書き換え済み・第2段落');
          }
        });
        const inert = await view.book.sections[0]?.createDocument();
        return { dataEvents, text: inert?.getElementById('p-1-2')?.textContent ?? null };
      });
      expect(result.dataEvents).toBe(0);
      expect(result.text?.startsWith('第1章・第2段落')).toBe(true);
    });
  });

  // =========================================================================================
  test.describe('⑧ 表示していない章の文書（createDocument）と、本を閉じる動作', () => {
    test('createDocument：章を画面に出さずに、文書を返す。窓に属さず（スクリプトも動かない）、CSSの参照は相対のまま', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo);
      const result = await page.evaluate(async () => {
        const { view } = window.sp;
        const before = view.renderer.getContents().map((content) => content.index);
        const doc = await view.book.sections[2]?.createDocument();
        return {
          before,
          after: view.renderer.getContents().map((content) => content.index),
          contentType: doc?.contentType,
          detached: doc?.defaultView === null,
          namespace: doc?.documentElement.namespaceURI,
          paragraphs: doc?.querySelectorAll('p[id^="p-3-"]').length,
          stylesheet: doc?.querySelector('link[rel="stylesheet"]')?.getAttribute('href'),
        };
      });
      expect(result).toEqual({
        before: [0],
        after: [0],
        contentType: 'application/xhtml+xml',
        detached: true,
        namespace: 'http://www.w3.org/1999/xhtml',
        paragraphs: 24,
        stylesheet: '../css/book.css',
      });
    });

    test('createDocument：全章の全段落の本文が、期待値（F-03.expected.json）と一致する', async ({
      page,
    }, testInfo) => {
      const { expected } = await openBook(page, testInfo);
      const mismatches = await page.evaluate(async (chapters) => {
        const { view } = window.sp;
        const found: string[] = [];
        for (const [index, chapter] of chapters.entries()) {
          const doc = await view.book.sections[index]?.createDocument();
          for (const paragraph of chapter.paragraphs) {
            if (doc?.getElementById(paragraph.id)?.textContent !== paragraph.text)
              found.push(paragraph.id);
          }
        }
        return found;
      }, expected.chapters);
      expect(mismatches).toEqual([]);
    });

    test('close：何も表示していない view を閉じると、例外になる（foliate-js の内部が、表示した章を前提にしている）', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo, { init: false });
      const error = await page.evaluate(() => {
        try {
          window.sp.view.close();
          return null;
        } catch (caught) {
          return (caught as Error).name;
        }
      });
      expect(error).toBe('TypeError');
    });

    test('close：表示している本を閉じると、本文の iframe が消え、blob URL が解放される。book.destroy は呼ばれない', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo);
      const result = await page.evaluate(() => {
        const { view } = window.sp;
        let revoked = 0;
        const revoke = URL.revokeObjectURL.bind(URL);
        URL.revokeObjectURL = (url: string): void => {
          revoked += 1;
          revoke(url);
        };
        let destroyed = 0;
        const destroy = view.book.destroy.bind(view.book);
        view.book.destroy = (): void => {
          destroyed += 1;
          destroy();
        };
        view.close();
        URL.revokeObjectURL = revoke;
        return { revoked, destroyed, lastLocation: view.lastLocation };
      });
      expect(result.revoked).toBeGreaterThan(0);
      expect(result.destroyed).toBe(0);
      expect(result.lastLocation).toBeNull();
      await expect.poll(() => blobFrames(page).length).toBe(0);
    });

    // close() は、book.destroy() を呼ばない（表示中の章を unload するだけ）。アダプタが close() のあとに
    // book.destroy() を別に呼ぶので、destroy 単独で、表示中の章の blob URL を含む、読み込み済みの資源を
    // まとめて解放することを確かめる
    test('book.destroy：表示中の章を含む、読み込んだ資源の blob URL を解放する', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo);
      const sectionUrl = (await bookFrame(page)).url();
      expect(sectionUrl).toMatch(/^blob:/);
      const revoked = await page.evaluate(() => {
        const urls: string[] = [];
        const revoke = URL.revokeObjectURL.bind(URL);
        URL.revokeObjectURL = (url: string): void => {
          urls.push(url);
          revoke(url);
        };
        window.sp.view.book.destroy();
        URL.revokeObjectURL = revoke;
        return urls;
      });
      expect(revoked).toContain(sectionUrl);
      expect(revoked.every((url) => url.startsWith('blob:'))).toBe(true);
    });

    test('open：前の本を閉じずに開くと、前の本の表示要素が残る（open は close を呼ばない）', async ({
      page,
    }, testInfo) => {
      const { bookUrl } = await openBook(page, testInfo);
      const renderers = await page.evaluate(async (url) => {
        const { view } = window.sp;
        const first = view.renderer;
        await view.open(url);
        return { replaced: view.renderer !== first, firstConnected: first.isConnected };
      }, bookUrl);
      // 新しい renderer に替わるが、前の renderer は、閉じない限り、画面に残る
      expect(renderers).toEqual({ replaced: true, firstConnected: true });
    });
  });
});
