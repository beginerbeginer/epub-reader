import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type { Flow, RecordedEvent, Sp02Layout, Sp02Marker } from './support/sp02-harness.ts';
import {
  BASE,
  FONT150,
  HEIGHT400,
  KUSAMAKURA_SECTIONS,
  boot,
  bookUrl,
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

const RESTORE_SCENARIOS: RestoreScenario[] = [
  {
    name: 'F-03（頁をめくる）',
    book: 'F-03',
    flow: 'paginated',
    marker: { section: 1, id: 'p-2-16' },
    layouts: { same: BASE, font150: FONT150 },
  },
  {
    name: 'F-03（スクロール）',
    book: 'F-03',
    flow: 'scrolled',
    marker: { section: 2, id: 'p-3-13' },
    layouts: { same: BASE, font150: FONT150 },
  },
  {
    name: 'F-04（縦書き）',
    book: 'F-04',
    flow: 'scrolled',
    marker: { section: 1, id: 'p-2-16' },
    layouts: { same: BASE, height400: HEIGHT400 },
  },
  {
    name: 'F-01 草枕（縦書き）',
    book: 'F-01',
    flow: 'scrolled',
    marker: { section: KUSAMAKURA_SECTIONS.three, ordinal: 20 },
    layouts: { same: BASE, height400: HEIGHT400 },
  },
];

/** 割合を「0」と見るときの桁数（浮動小数点の誤差と、-0 を、同じに見る）。 */
const FRACTION_DIGITS = 5;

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

// ---------------------------------------------------------------------------------------------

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
            expect(provisional.start).not.toBeNull();
            expect(
              await compare(page, provisional.start ?? '', saved),
              `${label}：章の先頭の仮の位置は、保存した位置より前`,
            ).toBeLessThan(0);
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
});
