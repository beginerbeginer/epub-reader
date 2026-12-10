import { expect, test, type Frame, type Page, type TestInfo } from '@playwright/test';
import {
  installSp01Harness,
  type Axis,
  type Box,
  type DigitsMeasure,
  type LoadedSection,
  type RubyMeasure,
  type Sp01Options,
} from './support/sp01-harness.ts';

// SP-01：縦書き・ルビ・縦中横・組み方向を、固定したコミットの foliate-js で確かめる（docs/06 §3 SP-01。
// 結果は docs/spikes/SP-01.md）。foliate-js（vendor/foliate-js）を、アプリのアダプタを通さずに、
// Chromium の中で直接呼ぶ。道具（tests/engine/support/sp01-harness.ts）の中の、本文の組み方向の判定・
// 表示方式の切り替え・本の CSS の書き換えは、アダプタ（M3-06）が、あとで本番のコードとして書く
// ことの下書きで、ここは、その下書きが動くことの確認でもある。
// 試験データは、F-04（縦書き）・F-05（縦横混在）・F-06（右開き横書き）と、草枕（F-01）。
// F-04〜F-06 は、Playwright の globalSetup が、試験の前に生成する（docs/05 §3.2）。本とその期待値
// （F-0x.expected.json）は、Vite 開発サーバーの /@fs/ から取る。草枕は、tests/fixtures/samples/ にある。
//
// 試験の名前の ①〜⑥ は、スパイク計画書の「確かめること」の番号。⑦（本物の Electron・CSP の下での
// ルビ）は、M1-01d が、tests/e2e/ で確かめる。測り方は docs/05 §5.3。
//
// あえてやらなかったこと：
// - アダプタ（src/renderer/adapters/foliate/）を通さない。SP-01 の目的は、foliate-js の上で、
//   縦書きの組版と、組み方向の見方が成り立つことの確認で、アダプタは、この結果を読んでから書く。
// - 頁数・行数・座標の値そのものを断定しない。フォントが macOS と Linux で違い、行の幅も頁の割れ方も
//   変わる。見るのは、左右・上下の関係と、1px の誤差だけ。縦中横の高さがほぼ1文字分かどうかも見ない
//   （組まなくても、数字が横倒しに並んで、その高さが1文字分に近くなることがあり、見分けられない）。
// - `-webkit-text-combine` は、確かめない。草枕が使うのは `-epub-text-combine` だけで、現状の組み版の
//   試験データに、他の書き方がない。
// - Electron・CSP・通信遮断の下では動かさない。エンジン契約試験は、Vite 開発サーバー上の Chromium で
//   動く（docs/05 §2）。本の CSS が CSP に止められる問題と、その下でのルビは、M1-05・M1-01d の受け持ち。
// - ルビの位置を、端の隙間（rt の左端と、親文字の右端）では見ない。親文字の矩形（テキストの Range）は
//   フォントの上下の余白を含み、rt との重なりが、フォントで 0〜8px 変わる。1px の誤差の端の判定は、
//   フォントを替えると落ちる。rt の中心が、親文字の中心より右にあるかで見る（docs/05 §5.3）。
// - 待つときは、時間でなく状態を待つ（waitForTimeout を使わない）。組みが落ち着くのは、続く2フレームの
//   前後で、画面内の段落とスクロール位置が変わらなくなったとき。

// ---------------------------------------------------------------------------------------------
// 試験データと、期待値
// ---------------------------------------------------------------------------------------------

type BookId = 'F-01' | 'F-04' | 'F-05' | 'F-06';
type GeneratedBookId = Exclude<BookId, 'F-01'>;

interface ExpectedChapter {
  number: number;
  href: string;
  writingMode: string;
  paragraphs: { id: string; text: string }[];
}

interface ExpectedBook {
  pageProgressionDirection: string | null;
  chapters: ExpectedChapter[];
}

interface ExpectedRuby {
  id: string;
  paragraphId: string;
  base: string;
  reading: string;
}

interface ExpectedDigits {
  id: string;
  paragraphId: string;
  text: string;
}

interface ExpectedF04 extends ExpectedBook {
  ruby: ExpectedRuby[];
  tcy: ExpectedDigits[];
  plainDigits: ExpectedDigits[];
}

/** 草枕（F-01）の章。spine の項目の名前の末尾で探す。 */
const KUSAMAKURA = {
  /** 一：縦書き。最初のルビは 山路／やまみち。段落は `.main_text > p`。 */
  chapterOne: '/一.xhtml',
  /** 後付：縦中横（`span.tcy`）がある。最初の2桁は「22」。 */
  colophon: '/後付.xhtml',
} as const;

/** 位置の誤差（px）。docs/05 §5.3。 */
const TOLERANCE = 1;

/**
 * ルビの位置の試験で、本文に指定するフォント。親文字の矩形が rt に食い込む量は、フォントで変わる
 * （この作業場の Chromium で 0〜5.5px。docs/spikes/SP-01.md）。名前つきのフォントは、無い環境では、
 * 次の候補に落ちる（その場合、同じ見た目の確認になるだけで、落ちはしない）。
 */
const FONT_FAMILIES = [
  'serif',
  'sans-serif',
  'monospace',
  '"Noto Sans CJK JP", sans-serif',
  '"IPAGothic", sans-serif',
  '"Hiragino Sans", sans-serif',
  '"Hiragino Mincho ProN", serif',
] as const;

/** 組みが落ち着いたと見なすために、続けて待つフレームの数。 */
const SETTLE_FRAMES = 2;

const DEFAULT_OPTIONS: Sp01Options = {
  rewriteTextCombine: true,
  flowTiming: 'frame',
  horizontalFlow: 'paginated',
};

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

/** 生成した本の期待値（F-0x.expected.json）。無いファイルは、Vite が index.html を 200 で返すので、中身の種類で見る。 */
async function expectedOf<T>(page: Page, testInfo: TestInfo, id: GeneratedBookId): Promise<T> {
  const response = await page.request.get(
    `/@fs${repositoryRoot(testInfo)}/tests/fixtures/generated/${id}.expected.json`,
  );
  expect(
    response.headers()['content-type'] ?? '',
    `${id}.expected.json が取れる（Playwright の globalSetup が生成する）`,
  ).toContain('json');
  return (await response.json()) as T;
}

/** foliate-js を読み込み、本文を表示する要素と、試験の道具（window.sp01）を置く。本は開かない。 */
async function installHarness(page: Page, testInfo: TestInfo): Promise<void> {
  await page.goto('/');
  await page.evaluate(installSp01Harness, `/@fs${repositoryRoot(testInfo)}/vendor/foliate-js`);
}

/** foliate-js を読み込み、本を開く。`init` まで済ませる。 */
async function openBook(
  page: Page,
  testInfo: TestInfo,
  id: BookId,
  overrides: Partial<Sp01Options> = {},
): Promise<void> {
  const settings: Sp01Options = { ...DEFAULT_OPTIONS, ...overrides };
  await installHarness(page, testInfo);
  await page.evaluate(({ url, options }) => window.sp01.open(url, options), {
    url: bookUrl(testInfo, id),
    options: settings,
  });
}

/** spine の項目のうち、名前が `suffix` で終わるものの番号。 */
async function sectionIndexOf(page: Page, suffix: string): Promise<number> {
  const ids = await page.evaluate(() =>
    window.sp01.view.book.sections.map((section) => section.id),
  );
  const index = ids.findIndex((id) => id.endsWith(suffix));
  expect(index, `本の spine に、${suffix} で終わる項目がある`).toBeGreaterThanOrEqual(0);
  return index;
}

const stateOf = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const { start, size, viewSize } = window.sp01.view.renderer;
    return JSON.stringify({ start, size, viewSize, visible: window.sp01.visibleParagraphIds() });
  });

/** 組みが落ち着くまで待つ：続く2フレームの前後で、画面内の段落・スクロール位置・全体の大きさが同じ。 */
async function settle(page: Page): Promise<void> {
  await expect
    .poll(
      async () => {
        const before = await stateOf(page);
        await page.evaluate((frames) => window.sp01.waitForFrames(frames), SETTLE_FRAMES);
        return (await stateOf(page)) === before;
      },
      { message: '組みが落ち着く（画面内の段落・スクロール位置・全体の大きさが変わらない）' },
    )
    .toBe(true);
}

/** `index` の章を表示し、表示方式が組み方向に合って、組みが落ち着くまで待つ。 */
async function showSection(page: Page, index: number): Promise<void> {
  await page.evaluate(async (target) => {
    await window.sp01.view.goTo(target);
  }, index);
  await expect
    .poll(() => page.evaluate((target) => window.sp01.isReady(target), index), {
      message: `章 ${String(index)} が表示され、表示方式が組み方向に合う`,
    })
    .toBe(true);
  await settle(page);
}

/** 章を表示し、spine の番号を返す。 */
async function showChapter(page: Page, chapter: ExpectedChapter): Promise<number> {
  const index = await sectionIndexOf(page, `/${chapter.href}`);
  await showSection(page, index);
  return index;
}

const visibleIds = (page: Page): Promise<string[]> =>
  page.evaluate(() => window.sp01.visibleParagraphIds());

const loadedSections = (page: Page): Promise<LoadedSection[]> =>
  page.evaluate(() => [...window.sp01.loaded]);

/** 段落ID（p-<章>-<段落>）の、段落の番号。同じ章の中だけで比べる。 */
const paragraphNumber = (id: string): number => Number(id.split('-').at(-1));

/** 段落ID（p-<章>-<段落>）の、章の番号。 */
const chapterNumber = (id: string): number => Number(id.split('-')[1]);

const axisOfMode = (writingMode: string): Axis =>
  writingMode.startsWith('vertical') ? 'vertical' : 'horizontal';

/** 本文のフレーム（blob: の URL）。章が変わると作り直されるので、そのつど取り直す。 */
async function bookFrame(page: Page): Promise<Frame> {
  await expect
    .poll(() => page.frames().filter((frame) => frame.url().startsWith('blob:')).length, {
      message: '本文のフレームが1つだけある',
    })
    .toBe(1);
  const frame = page.frames().find((candidate) => candidate.url().startsWith('blob:'));
  if (!frame) throw new Error('本文のフレームが見つからない');
  return frame;
}

function adjacentPairs<T>(items: readonly T[]): (readonly [T, T])[] {
  return items.slice(1).flatMap((next, index) => {
    const previous = items[index];
    return previous === undefined ? [] : [[previous, next] as const];
  });
}

/**
 * 縦書きの段落の並び（docs/05 §5.3）：隣り合う段落の組のすべてで、後の段落の左端が、前の段落より小さい。
 * 合成本では、上端もそろう（実際の本は、字下げなどで、そろうとは限らない）。守られない組の説明を返す。
 */
function verticalOrderProblems(boxes: readonly Box[], sameTop = true): string[] {
  return adjacentPairs(boxes).flatMap(([previous, next], index) => {
    const label = `${String(index + 1)}番目と${String(index + 2)}番目の段落`;
    const problems: string[] = [];
    if (next.left >= previous.left)
      problems.push(
        `${label}：後の段落の左端（${String(next.left)}）が、前（${String(previous.left)}）より小さくない`,
      );
    if (sameTop && Math.abs(next.top - previous.top) > TOLERANCE)
      problems.push(`${label}：上端がそろわない（${String(previous.top)}・${String(next.top)}）`);
    return problems;
  });
}

/**
 * 横書きの段落の並び（docs/05 §5.3）：隣り合う段落の組のすべてで、後の段落の上端が、前の段落より大きい。
 * 合成本では、左端もそろう。ページ送りでは、段落が列に割れるので、スクロール表示で測る。
 */
function horizontalOrderProblems(boxes: readonly Box[]): string[] {
  return adjacentPairs(boxes).flatMap(([previous, next], index) => {
    const label = `${String(index + 1)}番目と${String(index + 2)}番目の段落`;
    const problems: string[] = [];
    if (next.top <= previous.top)
      problems.push(
        `${label}：後の段落の上端（${String(next.top)}）が、前（${String(previous.top)}）より大きくない`,
      );
    if (Math.abs(next.left - previous.left) > TOLERANCE)
      problems.push(`${label}：左端がそろわない（${String(previous.left)}・${String(next.left)}）`);
    return problems;
  });
}

const centerX = (box: Box): number => (box.left + box.right) / 2;
const centerY = (box: Box): number => (box.top + box.bottom) / 2;

/**
 * ルビが、縦書きの配置になっている：rt の中心が、親文字の中心より、誤差を超えて右にあり、親文字と
 * 同じ高さの範囲にある。
 *
 * rt の左端と親文字の右端の隙間では見ない。親文字の矩形（テキストの `Range`）は、フォントの上下の
 * 余白を含むので、rt の矩形がそこへ、フォントによって 0〜8px 食い込む。隙間を 1px の誤差で見ると、
 * フォントを替えただけで落ちる。中心の差は、フォントと大きさ（12・16・24px）を替えて測っても、9px 以上
 * あり、誤差の 1px と間違えない（docs/05 §5.3、docs/spikes/SP-01.md）。
 */
function rubyProblems(measure: RubyMeasure, label: string): string[] {
  const problems: string[] = [];
  if (measure.rtDisplay !== 'ruby-text')
    problems.push(`${label}：rt の display が ruby-text でない（${measure.rtDisplay}）`);
  if (!(measure.rt.right > measure.rt.left && measure.rt.bottom > measure.rt.top))
    problems.push(`${label}：rt の矩形が空`);
  if (centerX(measure.rt) - centerX(measure.base) <= TOLERANCE)
    problems.push(
      `${label}：rt の中心（${String(centerX(measure.rt))}）が、親文字の中心（${String(centerX(measure.base))}）より右にない`,
    );
  if (measure.rt.top >= measure.base.bottom || measure.rt.bottom <= measure.base.top)
    problems.push(`${label}：rt が、親文字と同じ高さの範囲にない`);
  return problems;
}

/** 2桁の数字が、横に並んでいる（2桁目が1桁目の右。上端がそろう）。 */
function sideBySideProblems(measure: DigitsMeasure, label: string): string[] {
  const problems: string[] = [];
  if (measure.second.left < measure.first.right - TOLERANCE)
    problems.push(`${label}：2桁目が、1桁目の右にない`);
  if (Math.abs(measure.second.top - measure.first.top) > TOLERANCE)
    problems.push(`${label}：2つの数字の上端がそろわない`);
  return problems;
}

/** 2桁の数字が、縦に並んでいる（2桁目が1桁目の下。左端がそろう）。 */
function stackedProblems(measure: DigitsMeasure, label: string): string[] {
  const problems: string[] = [];
  if (measure.second.top < measure.first.bottom - TOLERANCE)
    problems.push(`${label}：2桁目が、1桁目の下にない`);
  if (Math.abs(measure.second.left - measure.first.left) > TOLERANCE)
    problems.push(`${label}：2つの数字の左端がそろわない`);
  return problems;
}

/** 表示中の文書の、要素 `id` の、ルビの測定。 */
const measureRuby = (page: Page, id: string): Promise<RubyMeasure> =>
  page.evaluate((target) => {
    const { doc } = window.sp01.current();
    const element = doc.getElementById(target);
    if (!element) throw new Error(`${target} がない`);
    return window.sp01.rubyMeasure(element);
  }, id);

/**
 * 要素 `id`（ruby）の、親文字のテキストノードだけの矩形。足場（`rubyMeasure`）とは別の測り方で、
 * 親文字の矩形を確かめるのに使う。ruby 要素の矩形は、rt を含むので使えない。
 */
const baseTextBox = (page: Page, id: string): Promise<Box> =>
  page.evaluate((target) => {
    const { doc } = window.sp01.current();
    const text = doc.getElementById(target)?.firstChild;
    if (text?.nodeType !== Node.TEXT_NODE)
      throw new Error(`${target} の最初の子が、テキストでない`);
    const range = doc.createRange();
    range.selectNodeContents(text);
    const rect = range.getBoundingClientRect();
    return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
  }, id);

/** 表示中の文書の、要素 `id` の、2桁の数字の測定。 */
const measureDigits = (page: Page, id: string): Promise<DigitsMeasure> =>
  page.evaluate((target) => {
    const { doc } = window.sp01.current();
    const element = doc.getElementById(target);
    if (!element) throw new Error(`${target} がない`);
    return window.sp01.digitsMeasure(element);
  }, id);

/**
 * 章の中の、読み進んだ位置。章の番号と、画面内の最初の段落の番号。
 * 進む操作が、章を越えることもあるので、章の番号を先に比べる。
 */
async function readingPosition(page: Page): Promise<[number, number]> {
  const index = await page.evaluate(() => window.sp01.current().index);
  const [first] = await visibleIds(page);
  return [index, first === undefined ? Number.NaN : paragraphNumber(first)];
}

type Movement = 'later' | 'earlier' | 'same';

/** `after` が、`before` より、読み進んだ位置か、戻った位置か。 */
function movement(after: readonly [number, number], before: readonly [number, number]): Movement {
  const [section, paragraph] = [after[0] - before[0], after[1] - before[1]];
  const difference = section === 0 ? paragraph : section;
  if (difference > 0) return 'later';
  return difference < 0 ? 'earlier' : 'same';
}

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

test.describe('SP-01 縦書き・ルビ・縦中横・組み方向（固定したコミット） @spike', () => {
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
  // 測り方（判定の関数）の自己確認。ブラウザを使わない。試験が、誤った配置も通してしまう（何も確かめていない）
  // ことが、ないようにする。
  test.describe('測り方の自己確認：判定の関数が、正しい配置を通し、誤った配置を捉える', () => {
    const box = (left: number, top: number, width = 10, height = 10): Box => ({
      left,
      top,
      right: left + width,
      bottom: top + height,
    });

    test('縦書きの段落の並び：後の段落が左にあれば通り、右・同じ位置・上端のずれは捉える', () => {
      const rightmost = box(100, 0);
      expect(verticalOrderProblems([rightmost, box(80, 0)]), '後の段落が左').toEqual([]);
      expect(verticalOrderProblems([box(80, 0), rightmost]), '後の段落が右').not.toEqual([]);
      expect(verticalOrderProblems([rightmost, box(100, 0)]), '同じ位置').not.toEqual([]);
      expect(verticalOrderProblems([rightmost, box(80, TOLERANCE)]), '上端のずれが誤差内').toEqual(
        [],
      );
      expect(
        verticalOrderProblems([rightmost, box(80, TOLERANCE + 0.5)]),
        '上端のずれが誤差を超える',
      ).not.toEqual([]);
      expect(
        verticalOrderProblems([rightmost, box(80, 30)], false),
        '上端を見ない指定なら、ずれてもよい',
      ).toEqual([]);
      expect(
        verticalOrderProblems([rightmost, box(80, 0), box(90, 0)]),
        '隣り合う組のすべてを見る（2番目と3番目が逆）',
      ).toHaveLength(1);
    });

    test('横書きの段落の並び：後の段落が下にあれば通り、上・同じ位置・左端のずれは捉える', () => {
      const topmost = box(0, 100);
      expect(horizontalOrderProblems([topmost, box(0, 120)]), '後の段落が下').toEqual([]);
      expect(horizontalOrderProblems([box(0, 120), topmost]), '後の段落が上').not.toEqual([]);
      expect(horizontalOrderProblems([topmost, box(0, 100)]), '同じ位置').not.toEqual([]);
      expect(horizontalOrderProblems([topmost, box(TOLERANCE, 120)]), '左端のずれが誤差内').toEqual(
        [],
      );
      expect(
        horizontalOrderProblems([topmost, box(TOLERANCE + 0.5, 120)]),
        '左端のずれが誤差を超える',
      ).not.toEqual([]);
      expect(
        horizontalOrderProblems([topmost, box(0, 120), box(0, 110)]),
        '隣り合う組のすべてを見る（2番目と3番目が逆）',
      ).toHaveLength(1);
    });

    test('ルビ：rt の中心が親文字の中心より右にあれば通り（食い込みは問わない）、右にないもの（左・上・真上）は捉える', () => {
      // 親文字は、左100・右120（幅20）・上0・下40。中心の x は 110。
      const measure = (rt: Box, rtDisplay = 'ruby-text'): RubyMeasure => ({
        base: box(100, 0, 20, 40),
        rt,
        baseText: '山路',
        readingText: 'やまみち',
        rtDisplay,
      });
      // 幅10の rt を、中心が x になるように置く。
      const rtCenteredAt = (x: number): Box => box(x - 5, 0, 10, 40);
      expect(rubyProblems(measure(box(120, 0, 10, 40)), 'ルビ'), '右に隣り合う').toEqual([]);
      // 親文字の矩形は、フォントの余白を含み、rt に食い込む。食い込みは、判定に関係しない。
      for (const overlap of [TOLERANCE, TOLERANCE + 0.5, 5, 8]) {
        expect(
          rubyProblems(measure(box(120 - overlap, 5, 10, 30)), 'ルビ'),
          `親文字の矩形に ${String(overlap)}px 食い込んでも、中心が右なら通る`,
        ).toEqual([]);
      }
      expect(
        rubyProblems(measure(rtCenteredAt(110 + TOLERANCE)), 'ルビ'),
        '中心の差が、誤差ちょうど',
      ).not.toEqual([]);
      expect(
        rubyProblems(measure(rtCenteredAt(110 + TOLERANCE + 0.5)), 'ルビ'),
        '中心の差が、誤差を超える',
      ).toEqual([]);
      expect(
        rubyProblems(measure(rtCenteredAt(110)), 'ルビ'),
        '親文字の真上（中心が同じ）',
      ).not.toEqual([]);
      expect(rubyProblems(measure(box(80, 0, 10, 40)), 'ルビ'), '左にある').not.toEqual([]);
      expect(
        rubyProblems(measure(box(100, -12, 20, 10)), 'ルビ'),
        '上にある（横書きの配置）',
      ).not.toEqual([]);
      expect(
        rubyProblems(measure(box(120, 40, 10, 10)), 'ルビ'),
        '右でも、親文字と同じ高さの範囲にない（下）',
      ).not.toEqual([]);
      expect(
        rubyProblems(measure(box(120, -10, 10, 10)), 'ルビ'),
        '右でも、親文字と同じ高さの範囲にない（上）',
      ).not.toEqual([]);
      // 中心は右で、高さの範囲の中にある。空の検査だけが、捉える。
      expect(rubyProblems(measure(box(125, 10, 0, 0)), 'ルビ'), '矩形が空').not.toEqual([]);
      expect(
        rubyProblems(measure(box(120, 0, 10, 40), 'none'), 'ルビ'),
        'rt の display が ruby-text でない（rt が表示されない）',
      ).not.toEqual([]);
    });

    test('縦中横：2桁が横に並べば「横に並ぶ」、縦に並べば「縦に並ぶ」を通し、もう一方では捉える', () => {
      const digits = (first: Box, second: Box): DigitsMeasure => ({
        text: '22',
        first,
        second,
        combine: 'all',
      });
      const sideBySide = digits(box(0, 0, 8, 16), box(8, 0, 8, 16));
      const stacked = digits(box(0, 0, 16, 8), box(0, 8, 16, 8));
      expect(sideBySideProblems(sideBySide, '22')).toEqual([]);
      expect(sideBySideProblems(stacked, '22'), '縦に並んでいる').not.toEqual([]);
      expect(stackedProblems(stacked, '22')).toEqual([]);
      expect(stackedProblems(sideBySide, '22'), '横に並んでいる').not.toEqual([]);
      expect(
        sideBySideProblems(digits(box(0, 0, 8, 16), box(8 - TOLERANCE, TOLERANCE, 8, 16)), '22'),
        '誤差内',
      ).toEqual([]);
      expect(
        sideBySideProblems(digits(box(0, 0, 8, 16), box(8, TOLERANCE + 0.5, 8, 16)), '22'),
        '上端のずれが誤差を超える',
      ).not.toEqual([]);
      expect(
        stackedProblems(digits(box(0, 0, 16, 8), box(TOLERANCE + 0.5, 8, 16, 8)), '22'),
        '左端のずれが誤差を超える',
      ).not.toEqual([]);
    });

    test('読み進んだ位置：章を先に、そのあと段落の番号で比べる', () => {
      expect(movement([2, 1], [1, 9]), '章が進めば、段落の番号が小さくても進んでいる').toBe(
        'later',
      );
      expect(movement([1, 9], [2, 1]), '章が戻れば、戻っている').toBe('earlier');
      expect(movement([1, 5], [1, 3])).toBe('later');
      expect(movement([1, 3], [1, 5])).toBe('earlier');
      expect(movement([1, 3], [1, 3])).toBe('same');
    });
  });

  // =========================================================================================
  test.describe('① 縦書きの文書：本文ルートの組み方向と、行の向き', () => {
    test('F-04：3つの章とも、本文ルートが vertical-rl で、後の段落ほど左にある', async ({
      page,
    }, testInfo) => {
      const expected = await expectedOf<ExpectedF04>(page, testInfo, 'F-04');
      await openBook(page, testInfo, 'F-04');
      for (const chapter of expected.chapters) {
        await showChapter(page, chapter);
        const layout = await page.evaluate(() => window.sp01.layout('p[id]'));
        const label = `第${String(chapter.number)}章`;
        expect(layout.writingMode, `${label}：本文ルート（body）の計算済み writing-mode`).toBe(
          'vertical-rl',
        );
        expect(layout.boxes, `${label}：段落の数`).toHaveLength(chapter.paragraphs.length);
        expect(verticalOrderProblems(layout.boxes), `${label}：段落の並び`).toEqual([]);
      }
    });

    test('F-05：縦書きは body に指定した章だけで、そこでも本文ルートが vertical-rl。横書きの章は、後の段落ほど下', async ({
      page,
    }, testInfo) => {
      const expected = await expectedOf<ExpectedBook>(page, testInfo, 'F-05');
      // 横書きの章の段落を、縦に並べて測るため、横書きもスクロール表示にする（ページ送りは列に割れる）
      await openBook(page, testInfo, 'F-05', { horizontalFlow: 'scrolled' });
      for (const chapter of expected.chapters) {
        await showChapter(page, chapter);
        const layout = await page.evaluate(() => window.sp01.layout('p[id]'));
        const label = `第${String(chapter.number)}章（${chapter.writingMode}）`;
        expect(layout.writingMode, `${label}：本文ルート（body）の計算済み writing-mode`).toBe(
          chapter.writingMode,
        );
        expect(layout.boxes, `${label}：段落の数`).toHaveLength(chapter.paragraphs.length);
        const problems =
          axisOfMode(chapter.writingMode) === 'vertical'
            ? verticalOrderProblems(layout.boxes)
            : horizontalOrderProblems(layout.boxes);
        expect(problems, `${label}：段落の並び`).toEqual([]);
      }
    });

    test('草枕（F-01）：本の CSS の -epub-writing-mode が効き、一の章は vertical-rl で、後の段落ほど左にある', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo, 'F-01');
      await showSection(page, await sectionIndexOf(page, KUSAMAKURA.chapterOne));
      const layout = await page.evaluate(() => window.sp01.layout('.main_text > p'));
      expect(layout.writingMode, '本文ルート（body）の計算済み writing-mode').toBe('vertical-rl');
      expect(layout.boxes.length, '段落がある').toBeGreaterThan(1);
      // 実際の本は、字下げなどで、上端がそろうとは限らない
      expect(verticalOrderProblems(layout.boxes, false), '段落の並び').toEqual([]);
    });
  });

  // =========================================================================================
  test.describe('② ルビ：rt が親文字の右', () => {
    test('F-04：すべてのルビで、rt が親文字の右にあり、親文字と読みが期待どおり', async ({
      page,
    }, testInfo) => {
      const expected = await expectedOf<ExpectedF04>(page, testInfo, 'F-04');
      expect(expected.ruby.length, '期待値にルビがある').toBeGreaterThan(0);
      await openBook(page, testInfo, 'F-04');
      for (const chapter of expected.chapters) {
        const rubies = expected.ruby.filter(
          (ruby) => chapterNumber(ruby.paragraphId) === chapter.number,
        );
        if (rubies.length === 0) continue;
        await showChapter(page, chapter);
        for (const ruby of rubies) {
          const measure = await measureRuby(page, ruby.id);
          expect(measure.baseText, `${ruby.id}：親文字`).toBe(ruby.base);
          expect(measure.readingText, `${ruby.id}：読み`).toBe(ruby.reading);
          // 中心の前後で見ると、親文字の矩形に ruby 要素の矩形（rt を含む）を使っても、通ってしまう。
          // 足場が、親文字のテキストだけを測っていることを、別の測り方で確かめる。
          expect(measure.base, `${ruby.id}：親文字の矩形は、親文字のテキストだけの矩形`).toEqual(
            await baseTextBox(page, ruby.id),
          );
          expect(rubyProblems(measure, ruby.id), `${ruby.id}：ルビの位置`).toEqual([]);
        }
      }
    });

    test('草枕（F-01）：一の章のすべてのルビで、rt が親文字の右にある', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo, 'F-01');
      await showSection(page, await sectionIndexOf(page, KUSAMAKURA.chapterOne));
      const measures = await page.evaluate(() => {
        const { doc } = window.sp01.current();
        return [...doc.querySelectorAll('ruby')].map((ruby) => window.sp01.rubyMeasure(ruby));
      });
      expect(measures.length, 'ルビがある').toBeGreaterThan(0);
      expect(
        [measures[0]?.baseText, measures[0]?.readingText],
        '最初のルビは、山路／やまみち（本を取り違えていない）',
      ).toEqual(['山路', 'やまみち']);
      expect(
        measures.flatMap((measure, index) =>
          rubyProblems(measure, `${String(index + 1)}番目（${measure.baseText}）`),
        ),
        'すべてのルビの位置',
      ).toEqual([]);
    });

    test('対照：横書きに上書きすると、rt の中心は親文字の右になく、上に出る（測り方が、横書きの配置を見逃さない）', async ({
      page,
    }, testInfo) => {
      const expected = await expectedOf<ExpectedF04>(page, testInfo, 'F-04');
      const [ruby] = expected.ruby;
      const [chapter] = expected.chapters;
      if (!ruby || !chapter) throw new Error('期待値に、ルビか章がない');
      await openBook(page, testInfo, 'F-04');
      await showChapter(page, chapter);
      await page.evaluate(() => {
        const { doc } = window.sp01.current();
        doc.documentElement.style.setProperty('writing-mode', 'horizontal-tb', 'important');
      });
      const measure = await measureRuby(page, ruby.id);
      expect(
        centerX(measure.rt) - centerX(measure.base),
        'rt の中心が、親文字の中心より、右に出ていない',
      ).toBeLessThanOrEqual(TOLERANCE);
      expect(
        centerY(measure.base) - centerY(measure.rt),
        'rt の中心が、親文字の中心より、上にある',
      ).toBeGreaterThan(TOLERANCE);
      expect(rubyProblems(measure, ruby.id), '縦書きの配置の検査には、通らない').not.toEqual([]);
    });

    test('フォントを替えても、rt の中心は親文字の右にある（親文字の矩形の食い込みに、判定が揺れない）', async ({
      page,
    }, testInfo) => {
      const expected = await expectedOf<ExpectedF04>(page, testInfo, 'F-04');
      const [ruby] = expected.ruby;
      const [chapter] = expected.chapters;
      if (!ruby || !chapter) throw new Error('期待値に、ルビか章がない');
      await openBook(page, testInfo, 'F-04');
      await showChapter(page, chapter);
      for (const fontFamily of FONT_FAMILIES) {
        const applied = await page.evaluate((family) => {
          const { doc } = window.sp01.current();
          doc.documentElement.style.setProperty('font-family', family, 'important');
          const view = doc.defaultView;
          if (!view) throw new Error('本文の window がない');
          return view.getComputedStyle(doc.body).fontFamily;
        }, fontFamily);
        // 計算済みの値は、空白のない名前（IPAGothic）の引用符を外して返すので、引用符を除いて比べる。
        expect(
          applied.replaceAll('"', ''),
          `${fontFamily}：指定したフォントが、本文に効いている`,
        ).toBe(fontFamily.replaceAll('"', ''));
        const measure = await measureRuby(page, ruby.id);
        expect(measure.baseText, `${fontFamily}：親文字`).toBe(ruby.base);
        expect(
          rubyProblems(measure, `${ruby.id}（${fontFamily}）`),
          `${fontFamily}：ルビの位置`,
        ).toEqual([]);
      }
    });
  });

  // =========================================================================================
  test.describe('③ 縦中横：2桁の数字が横に並ぶ', () => {
    test('F-04：縦中横（tcy）の数字は横に並び、組まない数字（plain）は縦に並ぶ', async ({
      page,
    }, testInfo) => {
      const expected = await expectedOf<ExpectedF04>(page, testInfo, 'F-04');
      expect(expected.tcy.length, '期待値に縦中横がある').toBeGreaterThan(0);
      expect(expected.plainDigits.length, '期待値に、組まない数字がある').toBeGreaterThan(0);
      await openBook(page, testInfo, 'F-04');
      for (const chapter of expected.chapters) {
        const inChapter = (item: ExpectedDigits): boolean =>
          chapterNumber(item.paragraphId) === chapter.number;
        const combined = expected.tcy.filter(inChapter);
        const plain = expected.plainDigits.filter(inChapter);
        if (combined.length === 0 && plain.length === 0) continue;
        await showChapter(page, chapter);
        for (const item of combined) {
          const measure = await measureDigits(page, item.id);
          expect(measure.text, `${item.id}：数字`).toBe(item.text);
          expect(measure.combine, `${item.id}：text-combine-upright`).toBe('all');
          expect(sideBySideProblems(measure, item.id), `${item.id}：横に並ぶ`).toEqual([]);
        }
        for (const item of plain) {
          const measure = await measureDigits(page, item.id);
          expect(measure.text, `${item.id}：数字`).toBe(item.text);
          expect(measure.combine, `${item.id}：text-combine-upright`).toBe('none');
          expect(stackedProblems(measure, item.id), `${item.id}：縦に並ぶ`).toEqual([]);
        }
      }
    });

    test('草枕（F-01）：-epub-text-combine は、そのままでは効かず（縦に並ぶ）、書き換えると横に並ぶ', async ({
      page,
    }, testInfo) => {
      const measureColophon = async (
        rewriteTextCombine: boolean,
      ): Promise<{ measure: DigitsMeasure; rewrites: number }> => {
        await openBook(page, testInfo, 'F-01', { rewriteTextCombine });
        await showSection(page, await sectionIndexOf(page, KUSAMAKURA.colophon));
        return page.evaluate(() => {
          const { doc } = window.sp01.current();
          const target = [...doc.querySelectorAll('span.tcy')].find(
            (element) => element.textContent.length === 2,
          );
          if (!target) throw new Error('2桁の縦中横がない');
          return { measure: window.sp01.digitsMeasure(target), rewrites: window.sp01.rewrites };
        });
      };

      const asIs = await measureColophon(false);
      expect(asIs.measure.text, '数字（本を取り違えていない）').toBe('22');
      expect(asIs.rewrites, '書き換えていない').toBe(0);
      expect(asIs.measure.combine, '書き換えないと、text-combine-upright は none のまま').toBe(
        'none',
      );
      expect(stackedProblems(asIs.measure, '22'), '書き換えないと、縦に並ぶ').toEqual([]);

      const rewritten = await measureColophon(true);
      expect(rewritten.measure.text, '数字（本を取り違えていない）').toBe('22');
      expect(rewritten.rewrites, '本の CSS の text-combine を書き換えた').toBeGreaterThan(0);
      expect(rewritten.measure.combine, '書き換えると、text-combine-upright は all').toBe('all');
      expect(sideBySideProblems(rewritten.measure, '22'), '書き換えると、横に並ぶ').toEqual([]);
    });

    test('書き換えの規則：text-combine: horizontal だけを、text-combine-upright: all に直す', async ({
      page,
    }, testInfo) => {
      await installHarness(page, testInfo);
      const unchanged = (input: string): { input: string; output: string; rewrites: number } => ({
        input,
        output: input,
        rewrites: 0,
      });
      const cases = [
        {
          input: 'span.tcy { text-combine: horizontal; }',
          output: 'span.tcy { text-combine-upright: all; }',
          rewrites: 1,
        },
        {
          input: 'a{text-combine:horizontal}b{text-combine:horizontal}',
          output: 'a{text-combine-upright: all}b{text-combine-upright: all}',
          rewrites: 2,
        },
        {
          input: 'a { TEXT-COMBINE : Horizontal !important; }',
          output: 'a { text-combine-upright: all !important; }',
          rewrites: 1,
        },
        // 直さないもの：標準の書き方、すでに別の値、別の名前（変数）の一部
        unchanged('a { text-combine-upright: all; }'),
        unchanged('a { text-combine-upright: digits 2; }'),
        unchanged('a { --text-combine: horizontal; }'),
      ];
      for (const { input, output, rewrites } of cases) {
        const result = await page.evaluate((css) => {
          const before = window.sp01.rewrites;
          const rewritten = window.sp01.rewriteCss(css);
          return { output: rewritten, rewrites: window.sp01.rewrites - before };
        }, input);
        expect(result, input).toEqual({ output, rewrites });
      }
    });
  });

  // =========================================================================================
  test.describe('④ F-06：横書き・右開きの本は、横書きのまま', () => {
    test('本文ルートは horizontal-tb・ltr で、後の段落ほど下にある。book.dir は rtl で、通知される組み方向は横書き', async ({
      page,
    }, testInfo) => {
      const expected = await expectedOf<ExpectedBook>(page, testInfo, 'F-06');
      expect(expected.pageProgressionDirection, '期待値は、右開き').toBe('rtl');
      await openBook(page, testInfo, 'F-06', { horizontalFlow: 'scrolled' });
      for (const chapter of expected.chapters) {
        await showChapter(page, chapter);
        const layout = await page.evaluate(() => window.sp01.layout('p[id]'));
        const label = `第${String(chapter.number)}章`;
        expect(layout.writingMode, `${label}：本文ルートの writing-mode`).toBe('horizontal-tb');
        expect(layout.direction, `${label}：本文ルートの direction（右開きでも ltr）`).toBe('ltr');
        expect(layout.boxes, `${label}：段落の数`).toHaveLength(chapter.paragraphs.length);
        expect(horizontalOrderProblems(layout.boxes), `${label}：段落の並び`).toEqual([]);
      }
      expect(
        await page.evaluate(() => window.sp01.view.book.dir),
        'book.dir（ページ進行方向）は、期待値のとおり',
      ).toBe(expected.pageProgressionDirection);
      const loaded = await loadedSections(page);
      expect(loaded.length, '章を表示した（load が届いた）').toBeGreaterThan(0);
      expect(
        loaded.map((section) => section.axis),
        '通知される組み方向は、すべて横書き',
      ).toEqual(loaded.map(() => 'horizontal'));
    });
  });

  // =========================================================================================
  test.describe('⑤ F-05：文書が変わるたびに、組み方向が変わる', () => {
    test('横書き→縦書き→横書きと移ると、load のたびに見える組み方向が、その章のとおりに変わる（表示方式は変えない）', async ({
      page,
    }, testInfo) => {
      const expected = await expectedOf<ExpectedBook>(page, testInfo, 'F-05');
      await openBook(page, testInfo, 'F-05', { flowTiming: 'never' });
      expect(
        await page.evaluate(() => window.sp01.view.book.dir),
        'F-05 は、ページ進行方向を指定しない',
      ).toBeNull();
      const indices: number[] = [];
      for (const chapter of expected.chapters) indices.push(await showChapter(page, chapter));

      const loaded = await loadedSections(page);
      for (const [order, chapter] of expected.chapters.entries()) {
        const index = indices[order];
        const entries = loaded.filter((section) => section.index === index);
        expect(entries.length, `第${String(chapter.number)}章：load が届いた`).toBeGreaterThan(0);
        expect(
          entries.map((section) => section.writingMode),
          `第${String(chapter.number)}章：load の時点の、本文ルートの writing-mode`,
        ).toEqual(entries.map(() => chapter.writingMode));
        expect(
          entries.map((section) => section.axis),
          `第${String(chapter.number)}章：load の時点の、組み方向`,
        ).toEqual(entries.map(() => axisOfMode(chapter.writingMode)));
      }
    });

    test('表示方式が、文書の組み方向に合わせて切り替わる（縦書きはスクロール、横書きは保存した方式）。移る順に依らない', async ({
      page,
    }, testInfo) => {
      const expected = await expectedOf<ExpectedBook>(page, testInfo, 'F-05');
      await openBook(page, testInfo, 'F-05');
      // 横書きの章は、ページ送り（保存した方式）に戻る。縦書きの章を挟んで、行き来する
      for (const index of [0, 1, 2, 1, 0, 1]) {
        const chapter = expected.chapters[index];
        if (!chapter) throw new Error(`期待値に、${String(index)} 番目の章がない`);
        await showChapter(page, chapter);
        const vertical = axisOfMode(chapter.writingMode) === 'vertical';
        expect(
          await page.evaluate(() => window.sp01.view.renderer.scrolled),
          `第${String(chapter.number)}章（${chapter.writingMode}）：スクロール表示か`,
        ).toBe(vertical);
      }
    });

    // 前の文書が、次のフレームの前に外れるかは、読み込みの速さで変わる。外れる場合も、外れない場合も、
    // 最後の章に合い、例外が出ないことを確かめる。外れる場合を確実に作る試験は、この次。
    test('章を続けて移しても、最後の章の組み方向に合い、例外が出ない', async ({
      page,
    }, testInfo) => {
      const expected = await expectedOf<ExpectedBook>(page, testInfo, 'F-05');
      const vertical = expected.chapters.find(
        (chapter) => axisOfMode(chapter.writingMode) === 'vertical',
      );
      const last = expected.chapters.at(-1);
      if (!vertical || !last) throw new Error('期待値に、縦書きの章か、最後の章がない');
      expect(axisOfMode(last.writingMode), '最後の章は横書き').toBe('horizontal');
      await openBook(page, testInfo, 'F-05');
      const verticalIndex = await sectionIndexOf(page, `/${vertical.href}`);
      const lastIndex = await sectionIndexOf(page, `/${last.href}`);
      // 縦書きの章が表示されたら、次のフレームを待たずに、横書きの章へ移る
      await page.evaluate(
        async ({ from, to }) => {
          await window.sp01.view.goTo(from);
          await window.sp01.view.goTo(to);
        },
        { from: verticalIndex, to: lastIndex },
      );
      await showSection(page, lastIndex);
      expect(
        await page.evaluate(() => window.sp01.view.renderer.scrolled),
        '最後の章（横書き）に合って、ページ送りになっている',
      ).toBe(false);
    });

    test('次のフレームの前に表示から外れた文書の load は、無視される（その文書の組み方向で、表示方式を変えず、例外も出ない）', async ({
      page,
    }, testInfo) => {
      await openBook(page, testInfo, 'F-05');
      await showSection(page, 0);
      expect(
        await page.evaluate(() => window.sp01.view.renderer.scrolled),
        '最初の章は横書きで、ページ送り',
      ).toBe(false);

      // 縦書きの文書の load を送り、同じ処理の中で、その文書を表示から外す（iframe を取り除くと、window が null になる）
      const shown = await page.evaluate(async (frames) => {
        const frame = document.createElement('iframe');
        document.body.append(frame);
        const doc = frame.contentDocument;
        if (!doc) throw new Error('iframe の文書がない');
        doc.body.style.writingMode = 'vertical-rl';
        window.sp01.view.dispatchEvent(new CustomEvent('load', { detail: { doc, index: -1 } }));
        frame.remove();
        const detached = doc.defaultView === null;
        await window.sp01.waitForFrames(frames);
        return { detached, scrolled: window.sp01.view.renderer.scrolled };
      }, SETTLE_FRAMES + 1);
      expect(shown.detached, '外した文書は、window から外れている').toBe(true);
      expect(shown.scrolled, '外れた文書（縦書き）に合わせて、表示方式を変えない').toBe(false);
    });
  });

  // =========================================================================================
  test.describe('⑥ 縦書きは、スクロール表示に固定され、進むと、本文が右へ流れる', () => {
    test('F-04：next() で、最初の段落が右へ出て、後の段落が左から入る。prev() で戻る', async ({
      page,
    }, testInfo) => {
      const expected = await expectedOf<ExpectedF04>(page, testInfo, 'F-04');
      const [chapter] = expected.chapters;
      const first = chapter?.paragraphs[0]?.id;
      if (!chapter || !first) throw new Error('期待値に、章か段落がない');
      await openBook(page, testInfo, 'F-04');
      await showChapter(page, chapter);
      expect(
        await page.evaluate(() => window.sp01.view.renderer.scrolled),
        '縦書きは、スクロール表示に固定されている',
      ).toBe(true);

      const before = await visibleIds(page);
      expect(before, '開いた直後は、最初の段落が画面にある').toContain(first);
      const frame = await bookFrame(page);
      await expect(
        frame.locator(`#${first}`),
        'Playwright の判定でも、最初の段落は画面にある',
      ).toBeInViewport();

      await page.evaluate(async () => {
        await window.sp01.view.next();
      });
      await settle(page);
      const after = await visibleIds(page);
      expect(after, '進むと、最初の段落は、画面から出る').not.toContain(first);
      await expect(
        frame.locator(`#${first}`),
        'Playwright の判定でも、最初の段落は画面から出る',
      ).not.toBeInViewport();
      const moved = await page.evaluate((id) => {
        const { doc } = window.sp01.current();
        const element = doc.getElementById(id);
        if (!element) throw new Error(`${id} がない`);
        return { paragraph: window.sp01.hostBoxOf(element), viewport: window.sp01.viewport() };
      }, first);
      expect(
        moved.paragraph.left,
        '最初の段落は、画面の右へ出た（本文が、右へ流れた）',
      ).toBeGreaterThanOrEqual(moved.viewport.right - TOLERANCE);

      const numbers = (ids: readonly string[]): number[] => ids.map(paragraphNumber);
      expect(after.length, '進んだあとも、画面に段落がある').toBeGreaterThan(0);
      expect(
        Math.min(...numbers(after)),
        '入ってきた段落は、前の画面の最後の段落以降（境目の段落は、両方に入りうる）',
      ).toBeGreaterThanOrEqual(Math.max(...numbers(before)));
      expect(Math.max(...numbers(after)), '後の段落が、左から入ってきた').toBeGreaterThan(
        Math.max(...numbers(before)),
      );

      await page.evaluate(async () => {
        await window.sp01.view.prev();
      });
      await settle(page);
      expect(await visibleIds(page), 'prev() で、元の画面に戻る').toEqual(before);
    });

    test('対照：表示方式を変えずに、ページ送りのままだと、next() で本文が上へ動く（右へは動かない）', async ({
      page,
    }, testInfo) => {
      const expected = await expectedOf<ExpectedF04>(page, testInfo, 'F-04');
      const [chapter] = expected.chapters;
      const first = chapter?.paragraphs[0]?.id;
      if (!chapter || !first) throw new Error('期待値に、章か段落がない');
      await openBook(page, testInfo, 'F-04', { flowTiming: 'never' });
      await showChapter(page, chapter);
      expect(
        await page.evaluate(() => window.sp01.view.renderer.scrolled),
        '表示方式を変えていないので、ページ送り',
      ).toBe(false);

      const boxOfFirst = (): Promise<Box> =>
        page.evaluate((id) => {
          const { doc } = window.sp01.current();
          const element = doc.getElementById(id);
          if (!element) throw new Error(`${id} がない`);
          return window.sp01.hostBoxOf(element);
        }, first);
      const before = await boxOfFirst();
      await page.evaluate(async () => {
        await window.sp01.view.next();
      });
      await settle(page);
      const after = await boxOfFirst();
      expect(after.top, '最初の段落は、上へ動いた').toBeLessThan(before.top - TOLERANCE);
      expect(Math.abs(after.left - before.left), '左右には動かない').toBeLessThanOrEqual(TOLERANCE);
    });

    test('現状の記録：表示方式を load のハンドラの中で同期的に変えると、縦書きの文書が壊れる。次のフレームで変えれば壊れない', async ({
      page,
    }, testInfo) => {
      const measureVertical = async (
        flowTiming: 'immediate' | 'frame',
      ): Promise<{
        viewSize: number;
        scrollWidth: number;
      }> => {
        const expected = await expectedOf<ExpectedBook>(page, testInfo, 'F-05');
        const chapter = expected.chapters.find((candidate) =>
          candidate.writingMode.startsWith('vertical'),
        );
        if (!chapter) throw new Error('期待値に、縦書きの章がない');
        await openBook(page, testInfo, 'F-05', { flowTiming });
        const index = await sectionIndexOf(page, `/${chapter.href}`);
        await page.evaluate(async (target) => {
          await window.sp01.view.goTo(target);
        }, index);
        // 壊れた状態は、isReady では待てない（isReady は、組みが整ったことを見る）。表示方式が変わって、落ち着くまで待つ
        await expect
          .poll(
            () =>
              page.evaluate(
                (target) =>
                  window.sp01.current().index === target && window.sp01.view.renderer.scrolled,
                index,
              ),
            { message: '縦書きの章が、スクロール表示になる' },
          )
          .toBe(true);
        await settle(page);
        return page.evaluate(() => ({
          viewSize: window.sp01.view.renderer.viewSize,
          scrollWidth: window.sp01.current().doc.documentElement.scrollWidth,
        }));
      };

      const immediate = await measureVertical('immediate');
      expect(
        immediate.viewSize + TOLERANCE,
        '同期的に変えると、全体の幅（viewSize）が、本文の幅（scrollWidth）に足りない（壊れる）',
      ).toBeLessThan(immediate.scrollWidth);

      const deferred = await measureVertical('frame');
      expect(
        deferred.viewSize + TOLERANCE,
        '次のフレームで変えると、全体の幅が、本文の幅に足りる',
      ).toBeGreaterThanOrEqual(deferred.scrollWidth);
    });

    test('現状の記録：goLeft() が進むか戻るかは、book.dir だけで決まる（縦書きでも）。F-04（rtl）は進み、F-05（指定なし）は戻る', async ({
      page,
    }, testInfo) => {
      const movementOfGoLeft = async (id: 'F-04' | 'F-05'): Promise<Movement> => {
        const expected = await expectedOf<ExpectedBook>(page, testInfo, id);
        const chapter = expected.chapters.find((candidate) =>
          candidate.writingMode.startsWith('vertical'),
        );
        if (!chapter) throw new Error('期待値に、縦書きの章がない');
        await openBook(page, testInfo, id);
        await showChapter(page, chapter);
        // 章の先頭から、1画面進める。戻る向きも、章の中で確かめるため
        await page.evaluate(async () => {
          await window.sp01.view.next();
        });
        await settle(page);
        const before = await readingPosition(page);
        await page.evaluate(async () => {
          await window.sp01.view.goLeft();
        });
        await settle(page);
        return movement(await readingPosition(page), before);
      };

      expect(await movementOfGoLeft('F-04'), 'F-04（book.dir が rtl）：goLeft() は進む').toBe(
        'later',
      );
      expect(
        await movementOfGoLeft('F-05'),
        'F-05（book.dir が指定なし）：同じ縦書きでも、goLeft() は戻る',
      ).toBe('earlier');
    });
  });
});
