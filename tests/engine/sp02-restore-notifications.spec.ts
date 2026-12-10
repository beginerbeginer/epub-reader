import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type {
  Flow,
  RecordedEvent,
  Sp02Layout,
  Sp02Marker,
  Sp02OpenOptions,
} from './support/sp02-harness.ts';
import {
  BASE,
  FONT150,
  FONT80,
  HEIGHT400,
  HEIGHT400_FONT150,
  KUSAMAKURA_SECTIONS,
  WIDTH1000,
  WIDTH500,
  WIDTH500_FONT150,
  boot,
  bookUrl,
  expectLayoutApplied,
  openBook,
  registerPageErrorGuard,
  type BookId,
} from './support/sp02-common.ts';

// SP-02 ④⑤⑦：復元の途中で届く通知と、無効な位置を、固定したコミットの foliate-js で確かめる
// （docs/06 §3 SP-02。結果は docs/spikes/SP-02.md）。M1-02a（sp02-position-restore.spec.ts）と同じ道具
// （tests/engine/support/sp02-harness.ts）で、foliate-js を、アプリのアダプタを通さずに、Chromium の中で
// 直接呼ぶ。試験の計画は docs/05 §5.4（M1-02b）。
//
// この試験の中の「保存する側の規則」（`replaySaver`）と「守った開き方」（道具の `restore: 'guarded'`）は、
// アダプタ（M3-06）と PositionSaver（M3-12）が、あとで本番のコードとして書くことの下書きで、ここは、
// foliate-js の実際の通知に当てて、その規則で足りることの確認でもある。
//
// あえてやらなかったこと：
// - アダプタ（src/renderer/adapters/foliate/）を通さない。保存する側の本物は、M3-12 が UT つきで書く。
// - 通知の個数・割合の値を断定しない。復元のあとの同じ位置の `anchor` は、いまは3回だが、フォントと
//   タイミングで変わりうる。見るのは、`reason` の種類と、あるかないか、と、順番だけ。
// - エラーメッセージの文言を断定しない。Chromium と foliate-js の版で変わる。見るのは、例外が出るか、
//   何が表示されるか。
// - 待つときは、時間でなく状態を待つ（waitForTimeout を使わない）。何も届かないこと（空白のまま）を
//   見る1か所だけは、フレームの数で区切る（道具の `waitFrames`）。届くのを待つ対象がないため。

// ---------------------------------------------------------------------------------------------
// 条件と、試験データ
// ---------------------------------------------------------------------------------------------

/** 復元の途中の通知を見る組み合わせ。保存の条件（BASE）と、保存と違う条件で復元する。 */
interface RestoreScenario {
  name: string;
  book: BookId;
  flow: Flow;
  marker: Sp02Marker;
  layouts: Record<string, Sp02Layout>;
}

const F03_PAGINATED: RestoreScenario = {
  name: 'F-03（頁をめくる）',
  book: 'F-03',
  flow: 'paginated',
  marker: { section: 1, id: 'p-2-16' },
  layouts: { same: BASE, font150: FONT150 },
};

const F03_SCROLLED: RestoreScenario = {
  name: 'F-03（スクロール）',
  book: 'F-03',
  flow: 'scrolled',
  marker: { section: 2, id: 'p-3-13' },
  layouts: { same: BASE, font150: FONT150 },
};

const F04_SCROLLED: RestoreScenario = {
  name: 'F-04（縦書き）',
  book: 'F-04',
  flow: 'scrolled',
  marker: { section: 1, id: 'p-2-16' },
  layouts: { same: BASE, height400: HEIGHT400 },
};

const F01_SCROLLED: RestoreScenario = {
  name: 'F-01 草枕（縦書き）',
  book: 'F-01',
  flow: 'scrolled',
  marker: { section: KUSAMAKURA_SECTIONS.three, ordinal: 20 },
  layouts: { same: BASE, height400: HEIGHT400 },
};

const RESTORE_SCENARIOS: RestoreScenario[] = [
  F03_PAGINATED,
  F03_SCROLLED,
  F04_SCROLLED,
  F01_SCROLLED,
];

/** 別の章への移動に使う目印（F-03 の第3章）。F-03 の復元の目印（第2章）とは、別の章。 */
const F03_JUMP_MARKER: Sp02Marker = { section: 2, id: 'p-3-13' };

/** マウスホイールの1回の移動量（px）。 */
const WHEEL_DELTA = 250;

/**
 * 静かな時間（ms）。foliate-js は、スクロールの通知を、動きが止まってから 250ms 置いてまとめて出し、
 * プログラムの移動（復元・移動）の直後の最初の通知を捨てる。その時間と、ホイールのなめらかなスクロールが
 * 終わる時間を、超える長さ。
 */
const QUIET_MS = 700;

/** 何も届かないことを見るときに待つフレームの数（60fps で、約0.5秒）。 */
const SILENCE_FRAMES = 30;

/**
 * 「復元の直後のホイールは捨てられる」を見るときの、間引きの時間の内に入ったと見なす、スクロールの間隔の上限（ms）。
 * foliate-js の間引き（250ms）より、余裕をもって短い。ホイールの最初のスクロールが、その前のスクロールから
 * この時間より後に届いたときは、間引きが先に終わっているので、捨てられるかどうかは、確かめられない。
 */
const IN_WINDOW_MS = 200;

/** 間引きの時間の内でホイールが始まるまで、復元からやり直す回数の上限。遅い環境で、窓を外し続けたときの歯止め。 */
const WINDOW_ATTEMPTS = 5;

/** 無効な位置。`raw` は、`view.init` にそのまま渡したときの、素の foliate-js の振る舞い。 */
interface InvalidPosition {
  name: string;
  cfi: string;
  raw: 'first-section' | 'blank' | 'throws';
}

/** `view.init` が例外で終わる位置の1つ（第2章はあるが、その中の道筋が壊れている）。 */
const THROWING_POSITION = 'epubcfi(/6/4!/4/9998)';

const INVALID_POSITIONS: InvalidPosition[] = [
  { name: '解釈できない文字列', cfi: 'not a cfi', raw: 'first-section' },
  { name: '空', cfi: '', raw: 'first-section' },
  { name: '中身が空の epubcfi()', cfi: 'epubcfi()', raw: 'first-section' },
  { name: '奇数の段階', cfi: 'epubcfi(/6/5!/4/2)', raw: 'first-section' },
  { name: '存在しない章', cfi: 'epubcfi(/6/998!/4/2)', raw: 'blank' },
  { name: '章の数の次の章', cfi: 'epubcfi(/6/8!/4/2)', raw: 'blank' },
  { name: '章はあるが、道筋が壊れた位置', cfi: THROWING_POSITION, raw: 'throws' },
  { name: '範囲の道筋が壊れた位置', cfi: 'epubcfi(/6/4!/4,/2,/9999)', raw: 'throws' },
  { name: '`!` がない位置', cfi: 'epubcfi(/6/4)', raw: 'throws' },
];

/** 有効な位置（対照）。F-03 の第2章の `p-2-16` の始まり。 */
const VALID_POSITION = 'epubcfi(/6/4!/4/40[p-2-16])';
/** 有効な位置（対照）。F-03 の第1章（先頭の章）の、先頭の要素。章の番号が 0 の位置が、使えること。 */
const VALID_FIRST_SECTION_POSITION = 'epubcfi(/6/2!/4/2)';
/** ID の注記だけが違う有効な位置。foliate-js は、道筋で解く。 */
const VALID_POSITION_WITH_OTHER_ID = 'epubcfi(/6/4!/4/40[nonexistent])';

/** F-03 の第1章の最初の段落（本文の開始位置で、画面に出る）。 */
const FIRST_PARAGRAPH: Sp02Marker = { section: 0, id: 'p-1-1' };
/** F-03 の第2章の最初の段落（章の先頭）。 */
const SECOND_CHAPTER_START: Sp02Marker = { section: 1, id: 'p-2-1' };
/** 有効な位置（対照）が指す段落。 */
const VALID_MARKER: Sp02Marker = { section: 1, id: 'p-2-16' };

/** 別の章の位置（F-03 の第3章の `p-3-13` の始まり）。第2章を表示しているとき、表示されていない章の位置。 */
const OTHER_CHAPTER_POSITION = 'epubcfi(/6/6!/4/28[p-3-13])';

/** 利用者の操作で動いたあとの位置を、保存する数（目印から `next()` を重ねる）。 */
const USER_POSITION_COUNT = 3;

/**
 * 測る復元の数（F-03 の2つの表示方式 18 + 18、F-04 の 18、草枕の 12）。数を式から求めると、条件や位置を
 * 減らしても、試験が通り続ける。減らしたことに気づけるように、数そのものを固定する。
 */
const USER_POSITION_RESTORES = 66;

/** 利用者の操作で保存した位置を、条件を変えて復元する組み合わせ。 */
interface UserPositionScenario {
  name: string;
  book: BookId;
  flow: Flow;
  /** この目印から、`next()` を重ねて、保存する位置を作る。本の終わりに届かない場所（章の途中）。 */
  marker: Sp02Marker;
  layouts: Record<string, Sp02Layout>;
}

const HORIZONTAL_LAYOUTS: Record<string, Sp02Layout> = {
  same: BASE,
  font150: FONT150,
  font80: FONT80,
  width500: WIDTH500,
  width1000: WIDTH1000,
  'width500-font150': WIDTH500_FONT150,
};

const F04_LAYOUTS: Record<string, Sp02Layout> = {
  same: BASE,
  font150: FONT150,
  font80: FONT80,
  width500: WIDTH500,
  height400: HEIGHT400,
  'height400-font150': HEIGHT400_FONT150,
};

const KUSAMAKURA_LAYOUTS: Record<string, Sp02Layout> = {
  same: BASE,
  font150: FONT150,
  height400: HEIGHT400,
  'height400-font150': HEIGHT400_FONT150,
};

const USER_POSITION_SCENARIOS: UserPositionScenario[] = [
  {
    name: 'F-03（頁をめくる）',
    book: 'F-03',
    flow: 'paginated',
    marker: VALID_MARKER,
    layouts: HORIZONTAL_LAYOUTS,
  },
  {
    name: 'F-03（スクロール）',
    book: 'F-03',
    flow: 'scrolled',
    marker: VALID_MARKER,
    layouts: HORIZONTAL_LAYOUTS,
  },
  {
    name: 'F-04（縦書き）',
    book: 'F-04',
    flow: 'scrolled',
    marker: { section: 1, id: 'p-2-16' },
    layouts: F04_LAYOUTS,
  },
  {
    name: 'F-01 草枕（縦書き）',
    book: 'F-01',
    flow: 'scrolled',
    marker: { section: KUSAMAKURA_SECTIONS.three, ordinal: 20 },
    layouts: KUSAMAKURA_LAYOUTS,
  },
];

/** 割合を「0」と見るときの桁数（浮動小数点の誤差と、-0 を、同じに見る）。 */
const FRACTION_DIGITS = 5;

/** 復元した位置が、章の先頭（割合 0）から離れていると見なす、最小の割合。 */
const MIN_RESTORED_FRACTION = 0.1;

// ---------------------------------------------------------------------------------------------
// 保存する側の規則（下書き）。記録した通知に当てて、保存される位置を求める
// ---------------------------------------------------------------------------------------------

/** 利用者の操作で動いたときの `reason`（スクロール表示の `next`・`prev` は、理由が無い）。 */
const USER_REASONS: ReadonlySet<string | null> = new Set(['page', 'scroll', 'snap', null]);

type SaverRule = 'naive' | 'by-reason';

/**
 * 通知を順に受けて、最後に保存されている位置を返す。`initial` は、復元元の位置。
 * - `naive`（素直な規則）：届いた通知の、見えている範囲の始点を、そのつど保存する。
 * - `by-reason`（理由で絞る規則）：`reason` が利用者の操作のものだけを保存する。
 * 保存の間隔（デバウンス）は、ここでは見ない。最後に残る値だけを見る。
 */
function replaySaver(initial: string, events: readonly RecordedEvent[], rule: SaverRule): string {
  let saved = initial;
  for (const event of events) {
    if (event.source !== 'relocate' || event.start === null) continue;
    if (rule === 'by-reason' && !USER_REASONS.has(event.reason)) continue;
    saved = event.start;
  }
  return saved;
}

// ---------------------------------------------------------------------------------------------
// 試験の補助
// ---------------------------------------------------------------------------------------------

interface SavedPoints {
  target: string;
  visibleStart: string;
}

/** 保存の条件で本を開き、目印へ移動して、保存する位置の2つの候補を取る。 */
function savePoints(
  page: Page,
  testInfo: TestInfo,
  scenario: Pick<RestoreScenario, 'book' | 'flow' | 'marker'>,
): Promise<SavedPoints> {
  return page.evaluate(
    async ({ url, layout, flow, marker }) => {
      await window.sp02.open(url, { layout, flow });
      await window.sp02.goToMarker(marker);
      return window.sp02.savedPositions(marker);
    },
    {
      url: bookUrl(testInfo, scenario.book),
      layout: BASE,
      flow: scenario.flow,
      marker: scenario.marker,
    },
  );
}

/** 通知を記録しながら、条件を当てて、保存した位置へ復元する。`init-start` から、復元の終わりまでの通知。 */
async function restoreRecorded(
  page: Page,
  testInfo: TestInfo,
  scenario: Pick<RestoreScenario, 'book' | 'flow'>,
  layout: Sp02Layout,
  lastLocation: string,
): Promise<RecordedEvent[]> {
  await openBook(page, bookUrl(testInfo, scenario.book), {
    layout,
    flow: scenario.flow,
    lastLocation,
    record: true,
  });
  return eventsOf(page);
}

const eventsOf = (page: Page): Promise<RecordedEvent[]> =>
  page.evaluate(() => window.sp02.events());

/** 印のあとに届いた通知。 */
function eventsAfter(events: readonly RecordedEvent[], name: string): RecordedEvent[] {
  const at = events.findIndex((event) => event.source === 'mark' && event.name === name);
  if (at < 0) throw new Error(`印 ${name} が記録にない`);
  return events.slice(at + 1);
}

/** 通知の `reason`（位置の通知だけ。理由が無いものは null）。 */
const reasonsOf = (events: readonly RecordedEvent[]): (string | null)[] =>
  events.flatMap((event) => (event.source === 'relocate' ? [event.reason] : []));

const compare = (page: Page, a: string, b: string): Promise<number> =>
  page.evaluate(({ first, second }) => window.sp02.comparePositions(first, second), {
    first: a,
    second: b,
  });

/** 復元の通知を、`reason` の種類ごとに数える。種類の有無を見るのに使う（個数は断定しない）。 */
const countOf = (reasons: readonly (string | null)[], reason: string | null): number =>
  reasons.filter((value) => value === reason).length;

/** いま見えている範囲の始点（保存の対象になる位置）。 */
const visibleStartOf = (page: Page): Promise<string> =>
  page.evaluate(() => window.sp02.visibleStart());

const markOf = (page: Page, name: string): Promise<void> =>
  page.evaluate((markName) => {
    window.sp02.mark(markName);
  }, name);

/** スクロール表示の、章の中の位置（px）。 */
const startOf = (page: Page): Promise<number> =>
  page.evaluate(() => window.sp02.view.renderer.start);

type TryOpenOptions = Pick<
  Sp02OpenOptions,
  'restore' | 'lastLocation' | 'settle' | 'breakSections'
>;

/** F-03（頁をめくる）を、保存の条件で開く。`view.init` の例外は、投げずに、`error` で返す。 */
function tryOpenF03(
  page: Page,
  testInfo: TestInfo,
  options: TryOpenOptions,
): Promise<{ error: string | null }> {
  const openOptions: Sp02OpenOptions = {
    layout: BASE,
    flow: 'paginated',
    record: true,
    ...options,
  };
  return page.evaluate((args) => window.sp02.tryOpen(args.url, args.openOptions), {
    url: bookUrl(testInfo, 'F-03'),
    openOptions,
  });
}

/** 表示されている章の番号。 */
const shownOf = (page: Page): Promise<number[]> => page.evaluate(() => window.sp02.shown());

const waitFrames = (page: Page, frames: number): Promise<void> =>
  page.evaluate((count) => window.sp02.waitFrames(count), frames);

/** `view.close()` の例外のメッセージ。例外が出なければ null。 */
const closeViewOf = (page: Page): Promise<string | null> =>
  page.evaluate(() => window.sp02.closeView());

const outcomeOf = (page: Page): Promise<{ status: string; error: string | null } | null> =>
  page.evaluate(() => window.sp02.restoreOutcome());

const markerStateOf = (
  page: Page,
  marker: Sp02Marker,
): Promise<{ displayed: boolean; startOnScreen: boolean }> =>
  page.evaluate((target) => window.sp02.markerState(target), marker);

/**
 * 保存の条件で本を開き、目印から `next()` を重ねて、利用者の操作で保存される位置（見えている範囲の始点）を
 * 作る。あわせて、保存の条件での本文の文字の大きさ（px）を返す（条件が当たったかの確認に使う）。
 */
function userPositions(
  page: Page,
  testInfo: TestInfo,
  scenario: Pick<UserPositionScenario, 'book' | 'flow' | 'marker'>,
): Promise<{ positions: string[]; baseFontPx: number }> {
  return page.evaluate(
    async ({ url, layout, flow, marker, count }) => {
      await window.sp02.open(url, { layout, flow });
      const baseFontPx = window.sp02.appliedLayout().bodyFontPx;
      await window.sp02.goToMarker(marker);
      const positions: string[] = [];
      for (let step = 0; step < count; step += 1) {
        await window.sp02.next();
        positions.push(window.sp02.visibleStart());
      }
      return { positions, baseFontPx };
    },
    {
      url: bookUrl(testInfo, scenario.book),
      layout: BASE,
      flow: scenario.flow,
      marker: scenario.marker,
      count: USER_POSITION_COUNT,
    },
  );
}

/** 位置（CFI）の点が、表示されているか、その点の最初の行が、画面の中にあるか。 */
const pointStateOf = (
  page: Page,
  cfi: string,
): Promise<{ displayed: boolean; startOnScreen: boolean }> =>
  page.evaluate((position) => window.sp02.pointState(position), cfi);

/** 通知が、`QUIET_MS` の間、届かなくなるまで待つ。 */
const quiet = (page: Page): Promise<void> => page.evaluate((ms) => window.sp02.quiet(ms), QUIET_MS);

/** 復元が済んだ（`settled`）あとに届いた通知。 */
const sinceSettled = async (page: Page): Promise<RecordedEvent[]> =>
  eventsAfter(await eventsOf(page), 'settled');

// ---------------------------------------------------------------------------------------------

/** スクロール表示の `next()` の通知を見る（3つの本で、同じ確認をする）。 */
async function checkScrolledNext(
  page: Page,
  testInfo: TestInfo,
  scenario: RestoreScenario,
): Promise<void> {
  await boot(page, testInfo);
  const saved = (await savePoints(page, testInfo, scenario)).target;
  await restoreRecorded(page, testInfo, scenario, BASE, saved);
  await quiet(page);
  await page.evaluate(() => window.sp02.next());
  expect(
    countOf(reasonsOf(await sinceSettled(page)), null),
    '理由の無い通知が届く',
  ).toBeGreaterThan(0);
  expect(
    replaySaver(saved, await eventsOf(page), 'by-reason'),
    '理由の無い通知だけでも、保存される位置は、いま見えている範囲の始点',
  ).toBe(await visibleStartOf(page));
  // 続いて `scroll` も届く。次の試験に持ち越さないよう、届くまで待つ
  await expect
    .poll(async () => reasonsOf(await sinceSettled(page)), { message: 'scroll の通知が届く' })
    .toContain('scroll');
  const result = replaySaver(saved, await eventsOf(page), 'by-reason');
  expect(await compare(page, result, saved), '進むと、元の位置より先へ進む').toBeGreaterThan(0);
  expect(result, '保存される位置は、いま見えている範囲の始点').toBe(await visibleStartOf(page));
}

/** 無効な位置を、名前で取る。試験の題と、位置を、結びつける。 */
function invalidPosition(name: string): InvalidPosition {
  const found = INVALID_POSITIONS.find((invalid) => invalid.name === name);
  if (found === undefined) throw new Error(`無効な位置の一覧に、${name} が無い`);
  return found;
}

/** 素の foliate-js に、無効な位置を、そのまま渡したときの振る舞いを見る。 */
async function checkRawBehavior(
  page: Page,
  testInfo: TestInfo,
  invalid: InvalidPosition,
): Promise<void> {
  // 例外と、何も表示されない状態は、そのあとの試験を壊す。1件ごとに、ページを作り直す
  await boot(page, testInfo);
  const { error } = await tryOpenF03(page, testInfo, {
    lastLocation: invalid.cfi,
    settle: false,
  });
  if (invalid.raw === 'throws') {
    expect(error, 'view.init が、例外で終わる').not.toBeNull();
    await expect
      .poll(() => shownOf(page), { message: '位置の章が、表示される' })
      .toEqual([SECOND_CHAPTER_START.section]);
    expect(
      (await markerStateOf(page, SECOND_CHAPTER_START)).startOnScreen,
      '章の先頭が、画面に出ている',
    ).toBe(true);
    return;
  }
  expect(error, 'view.init は、例外を出さずに終わる').toBeNull();
  if (invalid.raw === 'first-section') {
    await expect
      .poll(() => shownOf(page), { message: '先頭の章が、表示される' })
      .toEqual([FIRST_PARAGRAPH.section]);
    expect(
      (await markerStateOf(page, FIRST_PARAGRAPH)).startOnScreen,
      '先頭の段落が、画面に出ている',
    ).toBe(true);
    return;
  }
  await waitFrames(page, SILENCE_FRAMES);
  expect(await shownOf(page), '待っても、何も表示されない').toEqual([]);
  expect(
    await closeViewOf(page),
    '何も表示されていない view は、閉じるときにも例外が出る',
  ).not.toBeNull();
}

test.describe('SP-02 復元の途中の通知と、無効な位置（固定したコミットの foliate-js） @spike', () => {
  registerPageErrorGuard();

  test.describe('④ 初期表示の途中で、元の位置が上書きされない', () => {
    test('復元の途中と直後に届く通知は、すべて `anchor` か `navigation`。章の先頭の仮の位置が先に届き、`view.init` が終わったあとにも `anchor` が届く', async ({
      page,
    }, testInfo) => {
      await boot(page, testInfo);
      let restores = 0;
      for (const scenario of RESTORE_SCENARIOS) {
        const points = await savePoints(page, testInfo, scenario);
        for (const [layoutName, layout] of Object.entries(scenario.layouts)) {
          for (const strategy of ['target', 'visibleStart'] as const) {
            const label = `${scenario.name} / ${layoutName} / ${strategy}`;
            const saved = points[strategy];
            const events = await restoreRecorded(page, testInfo, scenario, layout, saved);
            restores += 1;
            const reasons = reasonsOf(events);
            expect(
              reasons.filter((reason) => reason !== 'anchor' && reason !== 'navigation'),
              `${label}：利用者の操作の通知（page・scroll・snap・なし）が、復元の途中に届かない`,
            ).toEqual([]);
            expect(countOf(reasons, 'navigation'), `${label}：移動の通知が届く`).toBeGreaterThan(0);
            expect(
              reasonsOf(eventsAfter(events, 'init-resolved')),
              `${label}：view.init が終わったあとにも、同じ位置の anchor が届く`,
            ).toContain('anchor');
            // 章の読み込みのあとの最初の位置の通知は、章の先頭の仮の位置（保存した位置より前）
            const afterLoad = events.slice(events.findIndex((event) => event.source === 'load'));
            const provisional = afterLoad.find(
              (event) => event.source === 'relocate' && event.start !== null,
            );
            expect(provisional, `${label}：章の読み込みのあとに、位置の通知が届く`).toBeDefined();
            if (provisional?.source !== 'relocate') throw new Error('位置の通知ではない');
            expect(provisional.reason, `${label}：最初の通知は、組み直しの anchor`).toBe('anchor');
            expect(provisional.fraction, `${label}：最初の通知は、章の先頭（割合 0）`).toBeCloseTo(
              0,
              FRACTION_DIGITS,
            );
            expect(provisional.index, `${label}：最初の通知は、復元する章の先頭`).toBe(
              scenario.marker.section,
            );
            expect(provisional.start).not.toBeNull();
            expect(
              await compare(page, provisional.start ?? '', saved),
              `${label}：章の先頭の仮の位置は、保存した位置より前`,
            ).toBeLessThan(0);
            const relocates = events.flatMap((event) =>
              event.source === 'relocate' ? [event] : [],
            );
            expect(
              relocates.at(-1)?.fraction,
              `${label}：最後の通知は、章の先頭から離れた、復元した位置`,
            ).toBeGreaterThan(MIN_RESTORED_FRACTION);
          }
        }
      }
      expect(restores, '測った復元の数').toBe(
        RESTORE_SCENARIOS.reduce((sum, { layouts }) => sum + Object.keys(layouts).length * 2, 0),
      );
    });

    test('素直な規則（届いた通知を、そのつど保存する）は、元の位置を、前の位置で上書きすることがある。理由で絞る規則は、いつも元の位置を保つ', async ({
      page,
    }, testInfo) => {
      await boot(page, testInfo);
      const changed: string[] = [];
      const movedBack: string[] = [];
      for (const scenario of RESTORE_SCENARIOS) {
        const points = await savePoints(page, testInfo, scenario);
        for (const [layoutName, layout] of Object.entries(scenario.layouts)) {
          for (const strategy of ['target', 'visibleStart'] as const) {
            const label = `${scenario.name} / ${layoutName} / ${strategy}`;
            const saved = points[strategy];
            const events = await restoreRecorded(page, testInfo, scenario, layout, saved);
            expect(
              replaySaver(saved, events, 'by-reason'),
              `${label}：理由で絞る規則は、元の位置を変えない`,
            ).toBe(saved);
            const naive = replaySaver(saved, events, 'naive');
            if (naive !== saved) changed.push(label);
            if ((await compare(page, naive, saved)) < 0) movedBack.push(label);
          }
        }
      }
      // 現状の記録：素直な規則は、元の位置の値を変える。頁をめくる表示では、前の段落の終わりまで戻すこと
      // がある（位置が前へずれる）。スクロール表示では、同じ文字を、文字の中の位置で書き直したり、少し先の
      // 位置に変えたりする。位置が前へずれるものだけを、取り上げる。
      expect(changed.length, '素直な規則が、元の位置の値を変えた組み合わせがある').toBeGreaterThan(
        0,
      );
      expect(
        movedBack.length,
        '素直な規則が、元の位置より前へ戻した組み合わせがある',
      ).toBeGreaterThan(0);
    });
  });

  test.describe('④ 復元が済んだあとの、利用者の操作と、設定の変更の通知', () => {
    test('頁をめくる表示：`next()` の通知は `page`。理由で絞る規則は、それを保存し、保存される位置は、いま見えている範囲の始点', async ({
      page,
    }, testInfo) => {
      await boot(page, testInfo);
      const saved = (await savePoints(page, testInfo, F03_PAGINATED)).target;
      await restoreRecorded(page, testInfo, F03_PAGINATED, BASE, saved);
      await page.evaluate(() => window.sp02.next());
      const events = await eventsOf(page);
      expect(reasonsOf(eventsAfter(events, 'settled')), '頁をめくった通知').toContain('page');
      const result = replaySaver(saved, events, 'by-reason');
      expect(
        await compare(page, result, saved),
        '頁をめくると、元の位置より先へ進む',
      ).toBeGreaterThan(0);
      expect(result, '保存される位置は、いま見えている範囲の始点').toBe(await visibleStartOf(page));
    });

    test('設定の変更（文字の大きさ）で組み直されるときの通知は、`anchor` だけ。理由で絞る規則は、元の位置を保つ', async ({
      page,
    }, testInfo) => {
      await boot(page, testInfo);
      const saved = (await savePoints(page, testInfo, F03_PAGINATED)).target;
      await restoreRecorded(page, testInfo, F03_PAGINATED, BASE, saved);
      await page.evaluate((layout) => window.sp02.applyLayout(layout), FONT150);
      const events = await eventsOf(page);
      const reasons = reasonsOf(eventsAfter(events, 'settled'));
      expect(reasons, '組み直しの通知が届く').toContain('anchor');
      expect(
        reasons.filter((reason) => reason !== 'anchor'),
        '組み直しの通知は、anchor だけ',
      ).toEqual([]);
      expect(replaySaver(saved, events, 'by-reason'), '元の位置を保つ').toBe(saved);
    });

    test('別の章への移動の通知は、`navigation` と `anchor` だけ。理由で絞る規則は、保存しない（移動先の始点は、移動を頼んだアダプタが保存する）', async ({
      page,
    }, testInfo) => {
      await boot(page, testInfo);
      const saved = (await savePoints(page, testInfo, F03_PAGINATED)).target;
      await restoreRecorded(page, testInfo, F03_PAGINATED, BASE, saved);
      await page.evaluate((marker) => window.sp02.goToMarker(marker), F03_JUMP_MARKER);
      const events = await eventsOf(page);
      const reasons = reasonsOf(eventsAfter(events, 'settled'));
      expect(countOf(reasons, 'navigation'), '移動の通知が届く').toBeGreaterThan(0);
      expect(
        reasons.filter((reason) => reason !== 'anchor' && reason !== 'navigation'),
        '移動の通知は、navigation と anchor だけ',
      ).toEqual([]);
      expect(replaySaver(saved, events, 'by-reason'), '理由で絞る規則は、移動を保存しない').toBe(
        saved,
      );
      const target = await page.evaluate(
        (marker) => window.sp02.savedPositions(marker).target,
        F03_JUMP_MARKER,
      );
      expect(
        await compare(page, target, saved),
        '移動先の始点は、元の位置と違う（保存するのは、アダプタ）',
      ).toBeGreaterThan(0);
    });

    test('スクロール表示：ホイールの通知は `scroll`。理由で絞る規則は、それを保存する', async ({
      page,
    }, testInfo) => {
      await boot(page, testInfo);
      const saved = (await savePoints(page, testInfo, F03_SCROLLED)).target;
      await restoreRecorded(page, testInfo, F03_SCROLLED, BASE, saved);
      await quiet(page);
      await page.mouse.move(BASE.width / 2, BASE.height / 2);
      await page.mouse.wheel(0, WHEEL_DELTA);
      // `scroll` は、スクロールが止まってから届く（foliate-js が、間を置いてまとめる）。届くのを待つ
      await expect
        .poll(async () => reasonsOf(await sinceSettled(page)), { message: 'scroll の通知が届く' })
        .toContain('scroll');
      const result = replaySaver(saved, await eventsOf(page), 'by-reason');
      expect(
        await compare(page, result, saved),
        'ホイールで進むと、元の位置より先へ進む',
      ).toBeGreaterThan(0);
      expect(result, '保存される位置は、いま見えている範囲の始点').toBe(await visibleStartOf(page));
    });

    test('スクロール表示：復元の直後（間引きの時間の内）のホイールは、動くのに `scroll` が届かない。静かな時間を置いたあとなら、届く', async ({
      page,
    }, testInfo) => {
      await boot(page, testInfo);
      const saved = (await savePoints(page, testInfo, F03_SCROLLED)).target;
      // ホイールの位置には、復元の前に、ポインタを置いておく。復元のあと、ホイールまでの手数を減らす
      await page.mouse.move(BASE.width / 2, BASE.height / 2);
      // 捨てられるのは、間引きの時間（動きが止まってから250ms）の内に始めたスクロールだけ。復元からホイールまでが
      // 遅い環境では、間引きが先に終わるので、ページの時計で、ホイールの動きが窓に入ったかを測り、入らなければ、
      // 復元からやり直す（入らなかった回は、何も確かめない。入るまで）
      let before = 0;
      let inWindow = false;
      for (let attempt = 1; attempt <= WINDOW_ATTEMPTS && !inWindow; attempt += 1) {
        await restoreRecorded(page, testInfo, F03_SCROLLED, BASE, saved);
        before = await page.evaluate(() => {
          window.sp02.armScrollGaps();
          return window.sp02.view.renderer.start;
        });
        await page.mouse.wheel(0, WHEEL_DELTA);
        await markOf(page, 'wheeled');
        await quiet(page);
        const gaps = await page.evaluate(() => window.sp02.scrollGaps());
        inWindow = gaps.length > 0 && Math.max(...gaps) < IN_WINDOW_MS;
      }
      expect(
        inWindow,
        `ホイールのスクロールが、間引きの時間の内に収まらなかった（${String(WINDOW_ATTEMPTS)}回やり直した）`,
      ).toBe(true);
      expect(await startOf(page), 'ホイールで、実際には動いた').toBeGreaterThan(before);
      expect(
        countOf(reasonsOf(await sinceSettled(page)), 'scroll'),
        '復元の直後の最初のスクロールの通知は、捨てられる',
      ).toBe(0);
      await page.mouse.wheel(0, WHEEL_DELTA);
      await expect
        .poll(async () => reasonsOf(await sinceSettled(page)), { message: 'scroll の通知が届く' })
        .toContain('scroll');
      expect(
        replaySaver(saved, await eventsOf(page), 'by-reason'),
        '次の通知は、捨てられた動きも含めた、いまの位置を運ぶ',
      ).toBe(await visibleStartOf(page));
    });

    test('スクロール表示（F-03（スクロール））：`next()` の通知は、理由が無い。理由で絞る規則は、それを保存する', async ({
      page,
    }, testInfo) => {
      await checkScrolledNext(page, testInfo, F03_SCROLLED);
    });

    test('スクロール表示（F-04（縦書き））：`next()` の通知は、理由が無い。理由で絞る規則は、それを保存する', async ({
      page,
    }, testInfo) => {
      await checkScrolledNext(page, testInfo, F04_SCROLLED);
    });

    test('スクロール表示（F-01 草枕（縦書き））：`next()` の通知は、理由が無い。理由で絞る規則は、それを保存する', async ({
      page,
    }, testInfo) => {
      await checkScrolledNext(page, testInfo, F01_SCROLLED);
    });
  });

  test.describe('⑤ 位置の復元に失敗するとき', () => {
    test('道具の `open` は、`view.init` の例外を投げる（`tryOpen` は、投げずに返す）', async ({
      page,
    }, testInfo) => {
      await boot(page, testInfo);
      await expect(
        openBook(page, bookUrl(testInfo, 'F-03'), {
          layout: BASE,
          flow: 'paginated',
          lastLocation: THROWING_POSITION,
        }),
      ).rejects.toThrow();
    });

    test('素の foliate-js：解釈できない文字列は、例外を出さずに、先頭の章を表示する', async ({
      page,
    }, testInfo) => {
      await checkRawBehavior(page, testInfo, invalidPosition('解釈できない文字列'));
    });

    test('素の foliate-js：空は、例外を出さずに、先頭の章を表示する', async ({
      page,
    }, testInfo) => {
      await checkRawBehavior(page, testInfo, invalidPosition('空'));
    });

    test('素の foliate-js：中身が空の epubcfi()は、例外を出さずに、先頭の章を表示する', async ({
      page,
    }, testInfo) => {
      await checkRawBehavior(page, testInfo, invalidPosition('中身が空の epubcfi()'));
    });

    test('素の foliate-js：奇数の段階は、例外を出さずに、先頭の章を表示する', async ({
      page,
    }, testInfo) => {
      await checkRawBehavior(page, testInfo, invalidPosition('奇数の段階'));
    });

    test('素の foliate-js：存在しない章は、例外を出さずに、何も表示しない', async ({
      page,
    }, testInfo) => {
      await checkRawBehavior(page, testInfo, invalidPosition('存在しない章'));
    });

    test('素の foliate-js：章の数の次の章は、例外を出さずに、何も表示しない', async ({
      page,
    }, testInfo) => {
      await checkRawBehavior(page, testInfo, invalidPosition('章の数の次の章'));
    });

    test('素の foliate-js：章はあるが、道筋が壊れた位置は、例外で終わり、その章の先頭を表示する', async ({
      page,
    }, testInfo) => {
      await checkRawBehavior(page, testInfo, invalidPosition('章はあるが、道筋が壊れた位置'));
    });

    test('素の foliate-js：範囲の道筋が壊れた位置は、例外で終わり、その章の先頭を表示する', async ({
      page,
    }, testInfo) => {
      await checkRawBehavior(page, testInfo, invalidPosition('範囲の道筋が壊れた位置'));
    });

    test('素の foliate-js：`!` がない位置は、例外で終わり、その章の先頭を表示する', async ({
      page,
    }, testInfo) => {
      await checkRawBehavior(page, testInfo, invalidPosition('`!` がない位置'));
    });

    test('守った開き方：無効な位置は、すべて、本文の開始位置で開き、失敗として返す。閉じるときに、例外が出ない', async ({
      page,
    }, testInfo) => {
      await boot(page, testInfo);
      for (const invalid of INVALID_POSITIONS) {
        const label = `${invalid.name}（${invalid.cfi}）`;
        const { error } = await tryOpenF03(page, testInfo, {
          lastLocation: invalid.cfi,
          restore: 'guarded',
        });
        expect(error, `${label}：例外を出さない`).toBeNull();
        const outcome = await outcomeOf(page);
        expect(outcome?.status, `${label}：失敗として返す`).toBe('failed');
        expect(outcome?.error, `${label}：理由を返す`).not.toBeNull();
        expect(await shownOf(page), `${label}：先頭の章が、表示される`).toEqual([
          FIRST_PARAGRAPH.section,
        ]);
        expect(
          (await markerStateOf(page, FIRST_PARAGRAPH)).startOnScreen,
          `${label}：先頭の段落が、画面に出ている`,
        ).toBe(true);
        expect(await closeViewOf(page), `${label}：閉じるときに、例外が出ない`).toBeNull();
      }
    });

    test('壊れた章（読み込みに失敗する）：素のままなら、`view.init` が例外で終わり、何も表示されない。守った開き方は、本文の開始位置で開く', async ({
      page,
    }, testInfo) => {
      await boot(page, testInfo);
      const raw = await tryOpenF03(page, testInfo, {
        lastLocation: VALID_POSITION,
        breakSections: [VALID_MARKER.section],
        settle: false,
      });
      expect(raw.error, 'view.init が、例外で終わる').not.toBeNull();
      await waitFrames(page, SILENCE_FRAMES);
      expect(await shownOf(page), '何も表示されない').toEqual([]);

      const guarded = await tryOpenF03(page, testInfo, {
        lastLocation: VALID_POSITION,
        breakSections: [VALID_MARKER.section],
        restore: 'guarded',
      });
      expect(guarded.error, '守った開き方は、例外を出さない').toBeNull();
      expect((await outcomeOf(page))?.status, '失敗として返す').toBe('failed');
      expect(await shownOf(page), '先頭の章が、表示される').toEqual([FIRST_PARAGRAPH.section]);
      expect(
        (await markerStateOf(page, FIRST_PARAGRAPH)).startOnScreen,
        '先頭の段落が、画面に出ている',
      ).toBe(true);
    });

    test('対照：有効な位置（先頭の章の位置を含む）は、守った開き方でも、その位置で開く。ID の注記だけが違う位置も、道筋で解いて開く。位置が無ければ、本文の開始位置で開く', async ({
      page,
    }, testInfo) => {
      await boot(page, testInfo);
      for (const cfi of [VALID_POSITION, VALID_POSITION_WITH_OTHER_ID]) {
        const { error } = await tryOpenF03(page, testInfo, {
          lastLocation: cfi,
          restore: 'guarded',
        });
        expect(error, `${cfi}：例外を出さない`).toBeNull();
        expect(await outcomeOf(page), `${cfi}：位置で開く`).toEqual({
          status: 'restored',
          error: null,
        });
        expect(await shownOf(page), `${cfi}：位置の章が、表示される`).toEqual([
          VALID_MARKER.section,
        ]);
        expect(
          (await markerStateOf(page, VALID_MARKER)).startOnScreen,
          `${cfi}：位置の段落が、画面に出ている`,
        ).toBe(true);
      }
      await tryOpenF03(page, testInfo, {
        lastLocation: VALID_FIRST_SECTION_POSITION,
        restore: 'guarded',
      });
      expect(await outcomeOf(page), '先頭の章の位置で開く').toEqual({
        status: 'restored',
        error: null,
      });
      expect(await shownOf(page), '先頭の章が、表示される').toEqual([FIRST_PARAGRAPH.section]);
      await tryOpenF03(page, testInfo, { restore: 'guarded' });
      expect(await outcomeOf(page), '位置が無ければ、本文の開始位置で開く').toEqual({
        status: 'start',
        error: null,
      });
      expect(await shownOf(page), '先頭の章が、表示される').toEqual([FIRST_PARAGRAPH.section]);
      await tryOpenF03(page, testInfo, {});
      expect(await outcomeOf(page), '素のままで開くと、復元の結果は無い').toBeNull();
    });

    test('復元に失敗した本：理由で絞る規則は、無効な位置を保ち、利用者が動かすと、有効な位置に変わる。素直な規則は、無効な位置を、すぐ上書きする', async ({
      page,
    }, testInfo) => {
      await boot(page, testInfo);
      for (const invalid of INVALID_POSITIONS) {
        const label = `${invalid.name}（${invalid.cfi}）`;
        await tryOpenF03(page, testInfo, { lastLocation: invalid.cfi, restore: 'guarded' });
        const restored = await eventsOf(page);
        expect(
          replaySaver(invalid.cfi, restored, 'by-reason'),
          `${label}：理由で絞る規則は、無効な位置を保つ`,
        ).toBe(invalid.cfi);
        expect(
          replaySaver(invalid.cfi, restored, 'naive'),
          `${label}：素直な規則は、本文の開始位置で、上書きする`,
        ).not.toBe(invalid.cfi);
        await page.evaluate(() => window.sp02.next());
        const moved = replaySaver(invalid.cfi, await eventsOf(page), 'by-reason');
        expect(moved, `${label}：利用者が動かすと、いまの位置を保存する`).toBe(
          await visibleStartOf(page),
        );
        await tryOpenF03(page, testInfo, { lastLocation: moved, restore: 'guarded' });
        expect((await outcomeOf(page))?.status, `${label}：保存した位置で、次は開ける`).toBe(
          'restored',
        );
      }
    });
  });

  test.describe('⑦ 利用者の操作で保存した位置の復元', () => {
    test('保存した位置（見えている範囲の始点）は、保存と違う条件で復元しても、その点の最初の行が、画面に出る', async ({
      page,
    }, testInfo) => {
      await boot(page, testInfo);
      let restores = 0;
      for (const scenario of USER_POSITION_SCENARIOS) {
        const { positions, baseFontPx } = await userPositions(page, testInfo, scenario);
        expect(
          new Set(positions).size,
          `${scenario.name}：続けて動かすと、位置が、そのたびに変わる`,
        ).toBe(USER_POSITION_COUNT);
        for (const [layoutName, layout] of Object.entries(scenario.layouts)) {
          for (const [index, position] of positions.entries()) {
            const label = `${scenario.name} / ${layoutName} / ${String(index + 1)}つ目の位置`;
            await openBook(page, bookUrl(testInfo, scenario.book), {
              layout,
              flow: scenario.flow,
              lastLocation: position,
            });
            expectLayoutApplied(
              label,
              await page.evaluate(() => window.sp02.appliedLayout()),
              layout,
              baseFontPx,
            );
            expect(
              await pointStateOf(page, position),
              `${label}：点の最初の行が、画面に出る`,
            ).toEqual({
              displayed: true,
              startOnScreen: true,
            });
            restores += 1;
          }
        }
      }
      expect(restores, '測った復元の数').toBe(USER_POSITION_RESTORES);
    });

    test('判定の確認：復元した点は、画面に出ていると判定され、同じ章の遠い点と、別の章の点は、画面に出ていないと判定される', async ({
      page,
    }, testInfo) => {
      await boot(page, testInfo);
      for (const flow of ['paginated', 'scrolled'] as const) {
        const scenario = { book: 'F-03', flow, marker: VALID_MARKER } as const;
        const {
          positions: [position],
        } = await userPositions(page, testInfo, scenario);
        if (position === undefined) throw new Error('位置が作れなかった');
        await openBook(page, bookUrl(testInfo, 'F-03'), {
          layout: BASE,
          flow,
          lastLocation: position,
        });
        expect(await pointStateOf(page, position), `${flow}：復元した点`).toEqual({
          displayed: true,
          startOnScreen: true,
        });
        const chapterStart = await page.evaluate(
          (marker) => window.sp02.savedPositions(marker).target,
          SECOND_CHAPTER_START,
        );
        expect(await pointStateOf(page, chapterStart), `${flow}：同じ章の、遠い点`).toEqual({
          displayed: true,
          startOnScreen: false,
        });
        expect(await pointStateOf(page, OTHER_CHAPTER_POSITION), `${flow}：別の章の点`).toEqual({
          displayed: false,
          startOnScreen: false,
        });
      }
    });
  });
});
