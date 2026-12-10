import { expect, test, type Page, type TestInfo } from '@playwright/test';
import {
  installSp02Harness,
  type AppliedLayout,
  type Flow,
  type MarkerState,
  type ParagraphState,
  type SavedPositions,
  type Sp02Layout,
  type Sp02Marker,
  type Sp02OpenOptions,
} from './support/sp02-harness.ts';

// SP-02：位置の保存と復元を、固定したコミットの foliate-js で確かめる（docs/06 §3 SP-02。結果は
// docs/spikes/SP-02.md）。foliate-js（vendor/foliate-js）を、アプリのアダプタを通さずに、Chromium の
// 中で直接呼ぶ。道具（tests/engine/support/sp02-harness.ts）の中の、保存する位置の決め方・条件の
// 当て方・復元は、アダプタ（M3-06）が、あとで本番のコードとして書くことの下書きで、ここは、その下書きが
// 動くことの確認でもある。
// 試験データは、F-03（横書き）・F-04（縦書き）と、草枕（F-01。縦書き）。F-03・F-04 は、Playwright の
// globalSetup が、試験の前に生成する（docs/05 §3.2）。本とその期待値（F-0x.expected.json）は、Vite
// 開発サーバーの /@fs/ から取る。草枕は、tests/fixtures/samples/ にある。
//
// 試験の名前の ①〜③・⑥ は、スパイク計画書の「確かめること」の番号。④⑤⑦（復元の途中の通知と、無効な
// 位置）は、M1-02b が確かめる。測り方と、試験の計画は、docs/05 §5.3・§5.4。
//
// あえてやらなかったこと：
// - アダプタ（src/renderer/adapters/foliate/）を通さない。SP-02 の目的は、foliate-js の上で、保存した
//   位置への復元が成り立つことの確認で、アダプタは、この結果を読んでから書く。
// - 頁数・行数・座標の値そのものを断定しない。フォントが macOS と Linux で違い、頁の割れ方が変わる。
//   見るのは、目印の最初の行が画面の中にあるかだけ。「見えている範囲の始点では、画面の外に出る
//   組み合わせがある」（⑥）も、個数でなく、あるかどうかで見る。
// - 目印の段落が、画面と重なるだけでは、画面内と見なさない。前の頁から続く段落は、始まりを画面の
//   外に残したまま、矩形が重なる。利用者が見たいのは、目印の始まり。判定そのものも、頁をまたぐ
//   段落で確かめる（「測り方の自己確認」）。
// - Electron・CSP・通信遮断の下では動かさない。エンジン契約試験は、Vite 開発サーバー上の Chromium で
//   動く（docs/05 §2）。
// - 待つときは、時間でなく状態を待つ（waitForTimeout を使わない）。組みが落ち着くのは、続くフレームの
//   前後で、位置・大きさ・読み込みが変わらなくなったとき（道具の `settle`）。
// - 復元の途中で届く通知（仮の位置、同じ位置の繰り返し）と、無効な位置は、ここで確かめない（M1-02b）。

// ---------------------------------------------------------------------------------------------
// 試験データと、条件
// ---------------------------------------------------------------------------------------------

type BookId = 'F-01' | 'F-03' | 'F-04';

/** 草枕（F-01）の章の番号（spine）。二・三・四。段落が多い。 */
const KUSAMAKURA_SECTIONS = { two: 3, three: 4, four: 5 } as const;

/** 保存の条件。 */
const BASE: Sp02Layout = { width: 800, height: 600, fontPercent: 100 };

// 復元の条件。名前は、失敗の報告に出る。`same` は、保存と同じ条件。
const FONT150: Sp02Layout = { ...BASE, fontPercent: 150 };
const FONT80: Sp02Layout = { ...BASE, fontPercent: 80 };
const WIDTH500: Sp02Layout = { ...BASE, width: 500 };
const WIDTH1000: Sp02Layout = { ...BASE, width: 1000 };
const WIDTH500_FONT150: Sp02Layout = { ...BASE, width: 500, fontPercent: 150 };
/** 縦書きは、1行の長さが、画面の幅でなく高さで決まるので、高さも変える。 */
const HEIGHT400: Sp02Layout = { ...BASE, height: 400 };
const HEIGHT400_FONT150: Sp02Layout = { ...BASE, height: 400, fontPercent: 150 };

const HORIZONTAL_LAYOUTS: Record<string, Sp02Layout> = {
  same: BASE,
  font150: FONT150,
  font80: FONT80,
  width500: WIDTH500,
  width1000: WIDTH1000,
  'width500-font150': WIDTH500_FONT150,
};

const VERTICAL_LAYOUTS: Record<string, Sp02Layout> = {
  same: BASE,
  font150: FONT150,
  font80: FONT80,
  width500: WIDTH500,
  height400: HEIGHT400,
  'height400-font150': HEIGHT400_FONT150,
};

/** 草枕の復元の条件。大きい本なので、数を絞る。 */
const KUSAMAKURA_LAYOUTS: Record<string, Sp02Layout> = {
  same: BASE,
  font150: FONT150,
  height400: HEIGHT400,
  'height400-font150': HEIGHT400_FONT150,
};

/** 草枕の目印（章の中の `p` の順番）。章ごとの `p` の数は、二が105、三が46、四が165。 */
const KUSAMAKURA_MARKERS: Sp02Marker[] = [
  { section: KUSAMAKURA_SECTIONS.two, ordinal: 2 },
  { section: KUSAMAKURA_SECTIONS.two, ordinal: 100 },
  { section: KUSAMAKURA_SECTIONS.three, ordinal: 44 },
  { section: KUSAMAKURA_SECTIONS.four, ordinal: 82 },
];

/**
 * F-03 の目印の数。3つの章 ×（先頭・中ほど・末尾近く）。⑥ で、測った組み合わせの数を固定するのに使う。
 * 数を固定しないと、条件を変えた組み合わせの見分け（`isChangedLayout`）が壊れて、測る対象が変わっても、
 * 「画面の外に出た組み合わせがある」という結論は変わらずに通ってしまう。
 */
const F03_MARKER_COUNT = 9;

/**
 * 横書きの復元の条件のうち、保存と同じ条件（`same`）以外の数。`HORIZONTAL_LAYOUTS` から数えると、
 * 条件の見分け（`isChangedLayout`）が壊れたときに、期待する数も一緒に壊れて、気づけない。
 */
const HORIZONTAL_CHANGED_LAYOUT_COUNT = 5;

/** 条件の当たり方の誤差。画面の大きさ（px）。 */
const SIZE_TOLERANCE = 1;
/** 条件の当たり方の誤差。文字の大きさの比。 */
const FONT_RATIO_TOLERANCE = 0.02;

/** 頁をまたぐ段落を探して、めくる頁の数の上限。見つからないときに、試験が止まらないように。 */
const MAX_PAGES_TO_SEARCH = 40;

/** 復元したあとで、続けて変える条件（横書き）。最後に、保存の条件へ戻す。 */
const LIVE_CHANGES: [string, Sp02Layout][] = [
  ['font150', FONT150],
  ['width500-font150', WIDTH500_FONT150],
  ['font80', FONT80],
  ['same', BASE],
];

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

function bookUrl(testInfo: TestInfo, id: BookId): string {
  const root = repositoryRoot(testInfo);
  return id === 'F-01'
    ? `/@fs${root}/tests/fixtures/samples/kusamakura-japanese-vertical-writing.epub`
    : `/@fs${root}/tests/fixtures/generated/${id}.epub`;
}

/** 生成した本の期待値のうち、この試験が読む部分（章ごとの段落のID）。 */
interface ExpectedParagraphs {
  chapters: { paragraphs: { id: string }[] }[];
}

/**
 * 生成した本の目印。章ごとに、先頭（最初の段落）・中ほど・末尾近く（最後の1つ前）の3つ。無いファイルは、
 * Vite が index.html を 200 で返すので、中身の種類で見る。
 */
async function generatedMarkers(
  page: Page,
  testInfo: TestInfo,
  id: 'F-03' | 'F-04',
): Promise<Sp02Marker[]> {
  const response = await page.request.get(
    `/@fs${repositoryRoot(testInfo)}/tests/fixtures/generated/${id}.expected.json`,
  );
  expect(
    response.headers()['content-type'] ?? '',
    `${id}.expected.json が取れる（Playwright の globalSetup が生成する）`,
  ).toContain('json');
  const expected = (await response.json()) as ExpectedParagraphs;
  return expected.chapters.flatMap(({ paragraphs }, section) =>
    [0, Math.floor(paragraphs.length / 2), paragraphs.length - 2].map((position) => {
      const paragraph = paragraphs[position];
      if (!paragraph)
        throw new Error(
          `${id} の第${String(section + 1)}章に、${String(position)} 番目の段落がない`,
        );
      return { section, id: paragraph.id };
    }),
  );
}

const labelOf = (marker: Sp02Marker): string =>
  'id' in marker ? marker.id : `${String(marker.section)}章の ${String(marker.ordinal)} 番目の p`;

/** 本を読み込み、道具を置く。呼ぶたびに、画面ごと作り直す（本物の再読み込み）。 */
async function boot(page: Page, testInfo: TestInfo): Promise<void> {
  await page.goto('/');
  await page.evaluate(installSp02Harness, `/@fs${repositoryRoot(testInfo)}/vendor/foliate-js`);
}

function openBook(page: Page, url: string, options: Sp02OpenOptions): Promise<void> {
  return page.evaluate(
    ({ bookUrl: target, openOptions }) => window.sp02.open(target, openOptions),
    { bookUrl: url, openOptions: options },
  );
}

interface Moved {
  positions: SavedPositions;
  /** 移動した直後の、目印の判定。移動そのものが成り立っていることの確認に使う。 */
  state: MarkerState;
  applied: AppliedLayout;
}

/** 保存の条件で本を開き、目印へ移動して、保存する位置の2つの候補を取る。 */
function moveTo(page: Page, url: string, flow: Flow, marker: Sp02Marker): Promise<Moved> {
  return page.evaluate(
    async ({ bookUrl: target, layout, flowName, markerRef }) => {
      await window.sp02.open(target, { layout, flow: flowName });
      await window.sp02.goToMarker(markerRef);
      return {
        positions: window.sp02.savedPositions(markerRef),
        state: window.sp02.markerState(markerRef),
        applied: window.sp02.appliedLayout(),
      };
    },
    { bookUrl: url, layout: BASE, flowName: flow, markerRef: marker },
  );
}

interface Restored {
  state: MarkerState;
  applied: AppliedLayout;
}

/** 新しい `foliate-view` で、条件を当てて、保存した位置へ復元して、目印の判定を取る。 */
function restoreAt(
  page: Page,
  url: string,
  flow: Flow,
  layout: Sp02Layout,
  marker: Sp02Marker,
  lastLocation: string,
): Promise<Restored> {
  return page.evaluate(
    async ({ bookUrl: target, openOptions, markerRef }) => {
      await window.sp02.open(target, openOptions);
      return {
        state: window.sp02.markerState(markerRef),
        applied: window.sp02.appliedLayout(),
      };
    },
    { bookUrl: url, openOptions: { layout, flow, lastLocation }, markerRef: marker },
  );
}

type Strategy = keyof SavedPositions;

/** 復元の1回分の結果。 */
interface Cell {
  marker: string;
  layout: string;
  strategy: Strategy;
  state: MarkerState;
}

const describeCell = (cell: Cell): string => `${cell.strategy} / ${cell.layout} / ${cell.marker}`;

interface MatrixOptions {
  url: string;
  flow: Flow;
  layouts: Record<string, Sp02Layout>;
  markers: Sp02Marker[];
  strategies: Strategy[];
}

/**
 * 目印ごとに、保存の条件で移動して位置を取り、条件ごと・保存する位置の候補ごとに、復元して判定する。
 * 移動した直後に、目印が画面に出ていないとき（移動そのものが成り立たないとき）は、試験を失敗させる。
 */
async function restoreMatrix(page: Page, options: MatrixOptions): Promise<Cell[]> {
  const cells: Cell[] = [];
  for (const marker of options.markers) {
    const moved = await moveTo(page, options.url, options.flow, marker);
    expect(
      moved.state.startOnScreen,
      `${labelOf(marker)} へ移動した直後に、最初の行が画面に出ている`,
    ).toBe(true);
    for (const [layoutName, layout] of Object.entries(options.layouts)) {
      for (const strategy of options.strategies) {
        const restored = await restoreAt(
          page,
          options.url,
          options.flow,
          layout,
          marker,
          moved.positions[strategy],
        );
        cells.push({
          marker: labelOf(marker),
          layout: layoutName,
          strategy,
          state: restored.state,
        });
      }
    }
  }
  return cells;
}

const failuresOf = (
  cells: Cell[],
  strategy: Strategy,
  layoutFilter?: (name: string) => boolean,
): string[] =>
  cells
    .filter(
      (cell) =>
        cell.strategy === strategy &&
        (layoutFilter?.(cell.layout) ?? true) &&
        !(cell.state.displayed && cell.state.startOnScreen),
    )
    .map(describeCell);

const isSameLayout = (name: string): boolean => name === 'same';
const isChangedLayout = (name: string): boolean => name !== 'same';

/**
 * 画面に当たっている条件が、指定どおりか。画面の大きさ（px）と、文字の大きさの比で見る。
 * 文字の大きさは、本の CSS が pt で決めていても、100% の条件で取った大きさ（baseFontPx）との比にすれば、
 * 本の CSS の影響が消える。復元したあとで条件を続けて変える試験も、この確認を通す。条件が当たらないまま
 * 「目印が画面に出たまま」と判定すると、何も変えていない試験が、通ってしまう。
 */
function expectLayoutApplied(
  label: string,
  actual: AppliedLayout,
  layout: Sp02Layout,
  baseFontPx: number,
): void {
  expect(Math.abs(actual.viewWidth - layout.width), `${label}：画面の幅`).toBeLessThanOrEqual(
    SIZE_TOLERANCE,
  );
  expect(Math.abs(actual.viewHeight - layout.height), `${label}：画面の高さ`).toBeLessThanOrEqual(
    SIZE_TOLERANCE,
  );
  expect(
    Math.abs(actual.bodyFontPx / baseFontPx - layout.fontPercent / 100),
    `${label}：文字の大きさの比（100% の条件に対して）`,
  ).toBeLessThanOrEqual(FONT_RATIO_TOLERANCE);
}

/** ①：保存と同じ条件で復元して、どちらの位置でも、目印の最初の行が画面に出る（F-03）。 */
async function expectSameLayoutRestores(page: Page, testInfo: TestInfo, flow: Flow): Promise<void> {
  await boot(page, testInfo);
  const markers = await generatedMarkers(page, testInfo, 'F-03');
  const cells = await restoreMatrix(page, {
    url: bookUrl(testInfo, 'F-03'),
    flow,
    layouts: { same: BASE },
    markers,
    strategies: ['target', 'visibleStart'],
  });
  expect(cells).toHaveLength(markers.length * 2);
  expect(failuresOf(cells, 'target'), '移動先の始点').toEqual([]);
  expect(failuresOf(cells, 'visibleStart'), '見えている範囲の始点').toEqual([]);
}

/** ②：条件を変えて復元して、移動先の始点は、すべての条件で、目印の最初の行が画面に出る（F-03）。 */
async function expectChangedLayoutRestores(
  page: Page,
  testInfo: TestInfo,
  flow: Flow,
): Promise<void> {
  await boot(page, testInfo);
  const markers = await generatedMarkers(page, testInfo, 'F-03');
  const cells = await restoreMatrix(page, {
    url: bookUrl(testInfo, 'F-03'),
    flow,
    layouts: HORIZONTAL_LAYOUTS,
    markers,
    strategies: ['target'],
  });
  expect(cells).toHaveLength(markers.length * Object.keys(HORIZONTAL_LAYOUTS).length);
  expect(failuresOf(cells, 'target')).toEqual([]);
}

/** ②：復元したあとで、条件を続けて変えても、目印の最初の行が画面に出たまま（F-03）。 */
async function expectLiveChangesKeepMarker(
  page: Page,
  testInfo: TestInfo,
  flow: Flow,
): Promise<void> {
  await boot(page, testInfo);
  const markers = await generatedMarkers(page, testInfo, 'F-03');
  const url = bookUrl(testInfo, 'F-03');
  const failures: string[] = [];
  // 3つの章から、1つずつ（中ほどの目印）
  for (const marker of markers.filter((_, index) => index % 3 === 1)) {
    const moved = await moveTo(page, url, flow, marker);
    await openBook(page, url, { layout: BASE, flow, lastLocation: moved.positions.target });
    const base = await page.evaluate(() => window.sp02.appliedLayout());
    expect(base.bodyFontPx, '本文の文字の大きさが、取れている').toBeGreaterThan(0);
    for (const [name, layout] of LIVE_CHANGES) {
      const { applied, state } = await page.evaluate(
        async ({ layoutRef, markerRef }) => {
          await window.sp02.applyLayout(layoutRef);
          return {
            applied: window.sp02.appliedLayout(),
            state: window.sp02.markerState(markerRef),
          };
        },
        { layoutRef: layout, markerRef: marker },
      );
      // 条件が、実際に当たったことを、先に確かめる
      expectLayoutApplied(`${name}（続けて変えた）`, applied, layout, base.bodyFontPx);
      if (!(state.displayed && state.startOnScreen)) failures.push(`${name} / ${labelOf(marker)}`);
    }
  }
  expect(failures).toEqual([]);
}

/**
 * ページで捕まえていない例外のうち、読書にも位置にも響かず、負荷しだいで揺れる2つを、数えて許す（数は、
 * 試験の注記に残す）。それ以外の例外は、すべて失敗にする。許す例外を、広く取ると、本物の壊れが、数えられて
 * 消える。呼び出しの名前（stack）では絞らない。名前は、Chromium の版で変わりうる。型とメッセージだけで、
 * 十分に絞れる。
 *
 * - `load-race`：章の読み込みと、画面の大きさの通知（ResizeObserver）が重なると、foliate-js が、本文がまだ
 *   無い文書を描こうとして出す例外。描画は、読み込みの終わりに整う（SP-00 ⑤。SP-01 の試験も許す）。この試験は、
 *   本を開き直し、画面の大きさを変えるので、SP-01 より、よく重なる。
 * - `resize-notice`：画面の大きさを変えると、foliate-js の ResizeObserver の処理が、その場で、さらに大きさを
 *   変えることがあり、Chromium が、「届けきれなかった通知は、次のフレームに回した」と報せる。通知は、次の
 *   フレームで届くので、位置には響かない。
 */
type PageErrorKind = 'load-race' | 'resize-notice' | 'unknown';

const classifyPageError = (error: Error): PageErrorKind => {
  if (
    error.name === 'TypeError' &&
    /^Cannot destructure property 'style' of 'el' as it is null\.?$/.test(error.message)
  )
    return 'load-race';
  if (/^ResizeObserver loop completed with undelivered notifications\.?$/.test(error.message))
    return 'resize-notice';
  return 'unknown';
};

// ---------------------------------------------------------------------------------------------

test.describe('SP-02 位置の保存と復元（固定したコミットの foliate-js） @spike', () => {
  let pageErrors: string[] = [];
  let knownErrors = { 'load-race': 0, 'resize-notice': 0 };
  test.beforeEach(({ page }) => {
    pageErrors = [];
    knownErrors = { 'load-race': 0, 'resize-notice': 0 };
    page.on('pageerror', (error) => {
      const kind = classifyPageError(error);
      if (kind === 'unknown') pageErrors.push(error.stack ?? error.message);
      else knownErrors[kind] += 1;
    });
  });
  test.afterEach(() => {
    const known = Object.entries(knownErrors)
      .filter(([, count]) => count > 0)
      .map(([kind, count]) => `${kind} ${String(count)}回`);
    if (known.length > 0) {
      test.info().annotations.push({
        type: '既知の例外',
        description: `読書にも位置にも響かない例外を、許した（${known.join('、')}）。SP-00 の「分かったこと」と、この試験の classifyPageError`,
      });
    }
    expect(pageErrors, 'ページで、捕まえていない例外が出ていない').toEqual([]);
  });

  test.describe('測り方の自己確認', () => {
    /** 頁（または画面）をめくりながら、頁をまたぐ段落（始まりが画面の外で、矩形が画面と重なる）を探す。 */
    async function searchSpanningParagraph(
      page: Page,
    ): Promise<{ states: ParagraphState[]; spanning: ParagraphState | undefined }> {
      let states: ParagraphState[] = [];
      for (let turned = 0; turned < MAX_PAGES_TO_SEARCH; turned += 1) {
        states = await page.evaluate(() => window.sp02.paragraphStates());
        const spanning = states.find((state) => state.overlapsScreen && !state.startOnScreen);
        if (spanning) return { states, spanning };
        await page.evaluate(() => window.sp02.next());
      }
      return { states, spanning: undefined };
    }

    const NARROW_AND_LARGE: Sp02Layout = { ...BASE, width: 500, fontPercent: 150 };

    test('頁をめくる横書き：頁をまたぐ段落は、始まりが画面の外にあり、矩形は画面と重なる', async ({
      page,
    }, testInfo) => {
      await boot(page, testInfo);
      await openBook(page, bookUrl(testInfo, 'F-03'), {
        layout: NARROW_AND_LARGE,
        flow: 'paginated',
      });
      const { states, spanning } = await searchSpanningParagraph(page);
      expect(
        spanning,
        '頁をまたぐ段落が見つかる（見つからなければ、この確認は、強い判定と弱い判定の違いを何も確かめない）',
      ).toBeDefined();
      expect(spanning?.startOnScreen).toBe(false);
      expect(spanning?.overlapsScreen).toBe(true);
      // 強い判定は、弱い判定に含まれる。画面の中に始まる段落と、画面の外の段落も、ある
      expect(states.filter((state) => state.startOnScreen && !state.overlapsScreen)).toEqual([]);
      expect(states.some((state) => state.startOnScreen)).toBe(true);
      expect(states.some((state) => !state.startOnScreen && !state.overlapsScreen)).toBe(true);
    });

    test('スクロール表示：上に切れて続く段落は、始まりが画面の外にあり、矩形は画面と重なる', async ({
      page,
    }, testInfo) => {
      await boot(page, testInfo);
      await openBook(page, bookUrl(testInfo, 'F-03'), {
        layout: NARROW_AND_LARGE,
        flow: 'scrolled',
      });
      const { states, spanning } = await searchSpanningParagraph(page);
      expect(spanning, '画面の上で切れて続く段落が見つかる').toBeDefined();
      expect(spanning?.startOnScreen).toBe(false);
      expect(spanning?.overlapsScreen).toBe(true);
      expect(states.filter((state) => state.startOnScreen && !state.overlapsScreen)).toEqual([]);
      expect(states.some((state) => state.startOnScreen)).toBe(true);
    });

    test('縦書き（F-04）：右へ切れて続く段落は、始まりが画面の外にあり、矩形は画面と重なる', async ({
      page,
    }, testInfo) => {
      await boot(page, testInfo);
      await openBook(page, bookUrl(testInfo, 'F-04'), {
        layout: { ...BASE, height: 400, fontPercent: 150 },
        flow: 'scrolled',
      });
      const { states, spanning } = await searchSpanningParagraph(page);
      expect(spanning, '画面の端で切れて続く段落が見つかる').toBeDefined();
      expect(spanning?.startOnScreen).toBe(false);
      expect(spanning?.overlapsScreen).toBe(true);
      expect(states.filter((state) => state.startOnScreen && !state.overlapsScreen)).toEqual([]);
      expect(states.some((state) => state.startOnScreen)).toBe(true);
    });

    test('ページの例外の見張り：知っている2つの例外は許し、似ていても別の例外は、失敗にする', () => {
      expect(
        classifyPageError(
          new TypeError("Cannot destructure property 'style' of 'el' as it is null."),
        ),
        '章の読み込みと画面の大きさの通知が重なった例外',
      ).toBe('load-race');
      expect(
        classifyPageError(
          new Error('ResizeObserver loop completed with undelivered notifications.'),
        ),
        '届けきれなかった大きさの通知を、次のフレームに回した知らせ',
      ).toBe('resize-notice');
      // 似ていても、別の例外は許さない（許してしまうと、本物の壊れが、数えられて消える）
      const notAllowed: [string, Error][] = [
        ['型が違う', new Error("Cannot destructure property 'style' of 'el' as it is null.")],
        [
          '対象が違う',
          new TypeError("Cannot destructure property 'style' of 'doc' as it is null."),
        ],
        ['別の言い方', new TypeError("Cannot read properties of null (reading 'style')")],
        ['別の知らせ', new Error('ResizeObserver loop limit exceeded')],
        ['関係のない例外', new RangeError('Maximum call stack size exceeded')],
      ];
      for (const [label, error] of notAllowed)
        expect(classifyPageError(error), label).toBe('unknown');
    });
  });

  test.describe('条件の自己確認（条件が当たっていない試験は、何も確かめない）', () => {
    /** 条件ごとに、画面の大きさと、文字の大きさが、指定どおりに当たる。文字の大きさは、100% の条件との比で見る。 */
    async function expectLayoutsApplied(
      page: Page,
      url: string,
      flow: Flow,
      marker: Sp02Marker,
      layouts: Record<string, Sp02Layout>,
    ): Promise<void> {
      const appliedFor = (layout: Sp02Layout): Promise<AppliedLayout> =>
        page.evaluate(
          async ({ bookUrl: target, openOptions, markerRef }) => {
            await window.sp02.open(target, openOptions);
            await window.sp02.goToMarker(markerRef);
            return window.sp02.appliedLayout();
          },
          { bookUrl: url, openOptions: { layout, flow }, markerRef: marker },
        );
      const base = await appliedFor(BASE);
      expect(base.bodyFontPx, '本文の文字の大きさが、取れている').toBeGreaterThan(0);
      for (const [name, layout] of Object.entries(layouts)) {
        const actual = await appliedFor(layout);
        expect(actual.flow, `${name}：表示方式`).toBe(flow);
        expectLayoutApplied(name, actual, layout, base.bodyFontPx);
      }
    }

    test('F-03（頁をめくる）：条件が、指定どおりに当たる', async ({ page }, testInfo) => {
      await boot(page, testInfo);
      await expectLayoutsApplied(
        page,
        bookUrl(testInfo, 'F-03'),
        'paginated',
        { section: 1, id: 'p-2-6' },
        HORIZONTAL_LAYOUTS,
      );
    });

    test('F-04（縦書き）：条件が、指定どおりに当たる', async ({ page }, testInfo) => {
      await boot(page, testInfo);
      await expectLayoutsApplied(
        page,
        bookUrl(testInfo, 'F-04'),
        'scrolled',
        { section: 1, id: 'p-2-6' },
        VERTICAL_LAYOUTS,
      );
    });

    test('F-01 草枕（縦書き）：条件が、指定どおりに当たる（本の CSS が、文字の大きさを pt で決めていても）', async ({
      page,
    }, testInfo) => {
      await boot(page, testInfo);
      await expectLayoutsApplied(
        page,
        bookUrl(testInfo, 'F-01'),
        'scrolled',
        { section: KUSAMAKURA_SECTIONS.two, ordinal: 2 },
        KUSAMAKURA_LAYOUTS,
      );
    });
  });

  test.describe('① 保存と同じ条件で、復元する', () => {
    test('F-03（頁をめくる）：どちらの位置でも、目印の最初の行が画面に出る', async ({
      page,
    }, testInfo) => {
      await expectSameLayoutRestores(page, testInfo, 'paginated');
    });

    test('F-03（スクロール）：どちらの位置でも、目印の最初の行が画面に出る', async ({
      page,
    }, testInfo) => {
      await expectSameLayoutRestores(page, testInfo, 'scrolled');
    });
  });

  test.describe('② 条件を変えて、復元する', () => {
    test('F-03（頁をめくる）：移動先の始点は、すべての条件で、目印の最初の行が画面に出る', async ({
      page,
    }, testInfo) => {
      await expectChangedLayoutRestores(page, testInfo, 'paginated');
    });

    test('F-03（スクロール）：移動先の始点は、すべての条件で、目印の最初の行が画面に出る', async ({
      page,
    }, testInfo) => {
      await expectChangedLayoutRestores(page, testInfo, 'scrolled');
    });

    test('F-03（頁をめくる）：復元したあとで、文字の大きさ・画面の幅を続けて変えても、目印の最初の行が画面に出たまま', async ({
      page,
    }, testInfo) => {
      await expectLiveChangesKeepMarker(page, testInfo, 'paginated');
    });

    test('F-03（スクロール）：復元したあとで、文字の大きさ・画面の幅を続けて変えても、目印の最初の行が画面に出たまま', async ({
      page,
    }, testInfo) => {
      await expectLiveChangesKeepMarker(page, testInfo, 'scrolled');
    });

    test('⑥ 現状の記録：F-03（頁をめくる）で、見えている範囲の始点を保存すると、条件を変えた復元で、目印の最初の行が画面の外に出る組み合わせがある', async ({
      page,
    }, testInfo) => {
      await boot(page, testInfo);
      const markers = await generatedMarkers(page, testInfo, 'F-03');
      expect(markers, '目印の数').toHaveLength(F03_MARKER_COUNT);
      const cells = await restoreMatrix(page, {
        url: bookUrl(testInfo, 'F-03'),
        flow: 'paginated',
        layouts: HORIZONTAL_LAYOUTS,
        markers,
        strategies: ['visibleStart'],
      });
      // 測った組み合わせの数を固定する。条件を変えた組み合わせの見分けが壊れて、数が変わっても、
      // 「ある」という結論は変わらないので、数を見ないと気づけない。
      const sameTotal = cells.filter((cell) => isSameLayout(cell.layout)).length;
      const changedTotal = cells.filter((cell) => isChangedLayout(cell.layout)).length;
      expect(sameTotal, '保存と同じ条件で測った組み合わせ（目印の数）').toBe(F03_MARKER_COUNT);
      expect(changedTotal, '条件を変えて測った組み合わせ（目印の数 × 変えた条件の数）').toBe(
        F03_MARKER_COUNT * HORIZONTAL_CHANGED_LAYOUT_COUNT,
      );
      const sameFailures = failuresOf(cells, 'visibleStart', isSameLayout);
      const changedFailures = failuresOf(cells, 'visibleStart', isChangedLayout);
      const byLayout = Object.keys(HORIZONTAL_LAYOUTS)
        .filter(isChangedLayout)
        .map(
          (name) =>
            `${name} ${String(failuresOf(cells, 'visibleStart', (layout) => layout === name).length)}`,
        )
        .join('、');
      test.info().annotations.push({
        type: '測定',
        description: `見えている範囲の始点：条件を変えた ${String(changedTotal)} 通りのうち、${String(changedFailures.length)} 通りで、目印の最初の行が画面の外に出た（保存と同じ条件では ${String(sameFailures.length)} 通り）。条件ごとの内訳：${byLayout}`,
      });
      // 同じ条件では成り立つ（方法が、そもそも壊れているのではない）。変えると、成り立たない組み合わせがある
      expect(sameFailures, '保存と同じ条件').toEqual([]);
      expect(
        changedFailures.length,
        '条件を変えた復元で、画面の外に出た組み合わせ',
      ).toBeGreaterThan(0);
    });

    test('⑥ 現状の記録：F-03（頁をめくる）で、見えている範囲の始点は、保存と同じ条件でも、目印の始点より前にある', async ({
      page,
    }, testInfo) => {
      await boot(page, testInfo);
      const markers = await generatedMarkers(page, testInfo, 'F-03');
      const url = bookUrl(testInfo, 'F-03');
      const notBefore: string[] = [];
      let sample: SavedPositions | undefined;
      for (const marker of markers) {
        const moved = await moveTo(page, url, 'paginated', marker);
        sample ??= moved.positions;
        const order = await page.evaluate(
          ({ visible, target }) => window.sp02.comparePositions(visible, target),
          { visible: moved.positions.visibleStart, target: moved.positions.target },
        );
        if (order >= 0) notBefore.push(labelOf(marker));
      }
      // 比べる道具そのものの確認：同じ位置は0、順番を入れ替えると、符号が逆になる
      expect(sample, '位置が取れている').toBeDefined();
      const checks = await page.evaluate(
        ({ visible, target }) => ({
          same: window.sp02.comparePositions(target, target),
          forward: window.sp02.comparePositions(visible, target),
          backward: window.sp02.comparePositions(target, visible),
        }),
        { visible: sample?.visibleStart ?? '', target: sample?.target ?? '' },
      );
      expect(checks.same, '同じ位置').toBe(0);
      expect(checks.forward, '前にある位置を、先に置く').toBeLessThan(0);
      expect(checks.backward, '順番を入れ替える').toBeGreaterThan(0);
      // 見えている範囲の始点が、目印より前にあるから、条件を変えると、目印を含む頁に、始点が入らなくなる
      expect(notBefore, '見えている範囲の始点が、目印の始点より前にない目印').toEqual([]);
    });
  });

  test.describe('③ 縦書きでも、①②が成り立つ', () => {
    test('F-04：移動先の始点は、すべての条件で、目印の最初の行が画面に出る。見えている範囲の始点も、保存と同じ条件では出る', async ({
      page,
    }, testInfo) => {
      await boot(page, testInfo);
      const markers = await generatedMarkers(page, testInfo, 'F-04');
      const url = bookUrl(testInfo, 'F-04');
      const changed = await restoreMatrix(page, {
        url,
        flow: 'scrolled',
        layouts: VERTICAL_LAYOUTS,
        markers,
        strategies: ['target'],
      });
      expect(changed).toHaveLength(markers.length * Object.keys(VERTICAL_LAYOUTS).length);
      expect(failuresOf(changed, 'target')).toEqual([]);
      const same = await restoreMatrix(page, {
        url,
        flow: 'scrolled',
        layouts: { same: BASE },
        markers,
        strategies: ['visibleStart'],
      });
      expect(failuresOf(same, 'visibleStart')).toEqual([]);
    });

    test('F-01 草枕：移動先の始点は、すべての条件で、目印の最初の行が画面に出る。見えている範囲の始点も、保存と同じ条件では出る', async ({
      page,
    }, testInfo) => {
      await boot(page, testInfo);
      const url = bookUrl(testInfo, 'F-01');
      const changed = await restoreMatrix(page, {
        url,
        flow: 'scrolled',
        layouts: KUSAMAKURA_LAYOUTS,
        markers: KUSAMAKURA_MARKERS,
        strategies: ['target'],
      });
      expect(changed).toHaveLength(
        KUSAMAKURA_MARKERS.length * Object.keys(KUSAMAKURA_LAYOUTS).length,
      );
      expect(failuresOf(changed, 'target')).toEqual([]);
      const same = await restoreMatrix(page, {
        url,
        flow: 'scrolled',
        layouts: { same: BASE },
        markers: KUSAMAKURA_MARKERS,
        strategies: ['visibleStart'],
      });
      expect(failuresOf(same, 'visibleStart')).toEqual([]);
    });
  });

  test.describe('本物の再読み込み（画面ごと作り直しても、同じ結果になる）', () => {
    test('F-03（頁をめくる）と F-04：別の画面（page.goto のやり直し）で復元しても、`foliate-view` を作り直しただけの結果と同じ', async ({
      page,
    }, testInfo) => {
      const checks: { id: 'F-03' | 'F-04'; flow: Flow; layoutName: string; layout: Sp02Layout }[] =
        [
          { id: 'F-03', flow: 'paginated', layoutName: 'font150', layout: FONT150 },
          {
            id: 'F-03',
            flow: 'paginated',
            layoutName: 'width500-font150',
            layout: WIDTH500_FONT150,
          },
          {
            id: 'F-04',
            flow: 'scrolled',
            layoutName: 'height400-font150',
            layout: HEIGHT400_FONT150,
          },
        ];
      await boot(page, testInfo);
      const mismatches: string[] = [];
      for (const check of checks) {
        const url = bookUrl(testInfo, check.id);
        const markers = await generatedMarkers(page, testInfo, check.id);
        // 3つの章から、1つずつ（中ほどの目印）
        for (const marker of markers.filter((_, index) => index % 3 === 1)) {
          const moved = await moveTo(page, url, check.flow, marker);
          for (const strategy of ['target', 'visibleStart'] as const) {
            const inPage = await restoreAt(
              page,
              url,
              check.flow,
              check.layout,
              marker,
              moved.positions[strategy],
            );
            // 画面ごと作り直す（JavaScript の状態が、すべて消える）
            await boot(page, testInfo);
            const reloaded = await restoreAt(
              page,
              url,
              check.flow,
              check.layout,
              marker,
              moved.positions[strategy],
            );
            if (reloaded.state.startOnScreen !== inPage.state.startOnScreen)
              mismatches.push(
                `${strategy} / ${check.layoutName} / ${labelOf(marker)}：作り直し ${String(inPage.state.startOnScreen)}、再読み込み ${String(reloaded.state.startOnScreen)}`,
              );
          }
        }
      }
      expect(mismatches).toEqual([]);
    });
  });
});
