import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type {
  EngineOpened,
  RenderSettings,
  TocItem,
} from '../../src/renderer/application/ports/reader-engine.ts';
import type { Theme } from '../../src/shared/types/settings.ts';
import { contrastRatio, toCssRgb } from '../unit/support/contrast.ts';
import { THEME_COLORS } from '../unit/support/theme-values.ts';
import {
  applySettings,
  bodyComputed,
  bodyFrame,
  bootEngine,
  closeBook,
  engineBookUrl,
  eventCount,
  expectInViewport,
  goToHref,
  openBook,
  quiet,
  recordedEvents,
  relocationsSince,
  viewCount,
  type EngineBookId,
} from './support/engine-harness.ts';
import { registerPageErrorGuard } from './support/sp02-common.ts';

// アダプタ（FoliateEngine。M3-06c-1）の、本文の見た目（applySettings。詳細設計§5.4、テスト計画書§5.6）。
// 実物の foliate-js を、Chromium で、アダプタを通して動かし、本文の iframe の計算済みスタイルと、段落の位置で確かめる。
// 設定から CSS の文字列を組み立てる部分（どの設定が、どの宣言になるか）は、単体試験（tests/unit/book-styles.test.ts）が
// 確かめる。ここは、その CSS が、書籍の CSS に勝って、実際の本文に効くこと、設定を変えても位置が動かないことを確かめる。
//
// あえてやらなかったこと：
// - 値を、定数ファイル（src/shared/constants.ts）から読むこと。読むと、定数を書き換えても、試験が通ってしまう。UI設計書§5 の
//   値を、ここに書き写す。色は、UI設計書§4.1 の表の写し（tests/unit/support/theme-values.ts）と突き合わせる。
// - 画像比較。エンジンだけの足場の画面は、読書の画面の見た目の基準にならない。設定を当てた本文の画像比較は、読書の画面が
//   できてから（M3-08）撮る。位置と計算済みスタイルの検査は、ここで行う（CLAUDE.md の必ず守ること2）。
// - 表示方式（flow）の変更と、縦書きのスクロール固定。試験は、foliate-engine-flow.spec.ts（M3-06c-2）。ここの縦書きの本
//   （F-04）は、アダプタが固定する、スクロール表示のまま、見た目の設定が効くことを見る。
// - 試験の題名を、ループで作ること。題名が文字列の定数でないと、タグ（@AC-xx）を読めない（pnpm check:trace）。

/** UI設計書§5：本文の文字の基準の大きさ（px）。文字の倍率を掛けて、本文の大きさにする。 */
const BASE_FONT_PX = 18;
/** UI設計書§5：余白の1段階の大きさ（px）。 */
const MARGIN_STEP_PX = 16;
/** UI設計書§4.1（AC-33）：文字と背景のコントラスト比の下限。 */
const MIN_CONTRAST_RATIO = 4.5;

/** F-03 の第2章の `p-2-16` の始まり（SP-02 の試験と同じ。章の番号 1、body の20番目の子）。 */
const VALID_POSITION = 'epubcfi(/6/4!/4/40[p-2-16])';

/** 書籍の CSS が指定する色（書籍の色が、設定に負けることを見る）。 */
const BOOK_WHITE = 'rgb(255, 255, 255)';
const BOOK_RED = 'rgb(255, 0, 0)';
const BOOK_GREEN = 'rgb(0, 160, 0)';
const BOOK_BLUE = 'rgb(0, 0, 255)';

const BASE_SETTINGS: RenderSettings = {
  theme: 'light',
  fontFamily: 'book',
  fontScale: 1,
  lineHeight: 1.7,
  margin: 2,
  flow: 'paginated',
};

function withSettings(changes: Partial<RenderSettings>): RenderSettings {
  return { ...BASE_SETTINGS, ...changes };
}

/** 文字の倍率から、本文の計算済みの `font-size`。 */
function fontSizeOf(scale: number): string {
  return `${String(BASE_FONT_PX * scale)}px`;
}

function pixels(value: number): string {
  return `${String(value)}px`;
}

const HEX_RADIX = 16;
const HEX_DIGITS_PER_CHANNEL = 2;

/** 計算済みの色（`rgb(31, 35, 40)`）を、コントラスト比の計算に渡せる `#RRGGBB` に直す。不透明でなければ、失敗にする。 */
function hexOf(css: string): string {
  const match = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(css);
  if (match === null) throw new Error(`不透明な rgb(…) ではない：${css}`);
  const channels = match
    .slice(1)
    .map((channel) => Number(channel).toString(HEX_RADIX).padStart(HEX_DIGITS_PER_CHANNEL, '0'));
  return `#${channels.join('')}`;
}

/** 目次の見出しから、移動先（href）を探す。階層の中も探す。 */
function findHref(toc: TocItem[], label: string): string | undefined {
  for (const item of toc) {
    if (item.label === label) return item.href;
    const inChildren = findHref(item.children, label);
    if (inChildren !== undefined) return inChildren;
  }
  return undefined;
}

function hrefOf(toc: TocItem[], label: string): string {
  const found = findHref(toc, label);
  if (found === undefined) throw new Error(`目次に、${label} が無い`);
  return found;
}

/** 本を開き、組み直しの通知が済むまで待つ。開けなかったら、試験を失敗にする。 */
async function openAndSettle(
  page: Page,
  testInfo: TestInfo,
  id: EngineBookId,
  lastLocation?: string,
): Promise<EngineOpened> {
  const result = await openBook(page, engineBookUrl(testInfo, id), lastLocation);
  if (!result.ok) throw new Error(`開けなかった：${JSON.stringify(result.error)}`);
  await quiet(page);
  return result.value;
}

/** 空白を除き、引用符を単引用符にそろえる（ブラウザが返す書き方の違いを吸収する）。 */
function compactFont(value: string): string {
  return value.replace(/\s+/g, '').replace(/"/g, "'");
}

const COLOR_PROPERTIES = ['background-color', 'color'] as const;

/** 画面（ホストのページ）の `:root` に、いま効いている、本文の文字の変数。 */
function hostFonts(page: Page): Promise<{ mincho: string; gothic: string }> {
  return page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    return {
      mincho: style.getPropertyValue('--font-body-mincho'),
      gothic: style.getPropertyValue('--font-body-gothic'),
    };
  });
}

/** 段落の、本文の iframe の中での位置（`left` か `top`。px）。 */
async function edgeOf(page: Page, id: string, edge: 'left' | 'top'): Promise<number> {
  const frame = await bodyFrame(page);
  return frame
    .locator(`#${id}`)
    .evaluate((element, side) => element.getBoundingClientRect()[side], edge);
}

/**
 * 書籍の CSS が、背景と文字の色を指定している状態を作る。書籍の文書の `<head>` の先頭に、規則を足す（書籍の CSS は、
 * 設定の CSS より前にある）。`html, body` と `p` は `!important`、`h1` は `!important` なし。`span#book-inline` は、
 * 要素の `style`（`p` の `!important` に負けないよう、段落そのものではなく、段落の中の `span` に付ける）。
 */
async function paintBookColors(page: Page): Promise<void> {
  const frame = await bodyFrame(page);
  await frame.evaluate(
    ({ white, red, green, blue }) => {
      const style = document.createElement('style');
      style.textContent = [
        `html, body { background-color: ${white} !important; color: ${white} !important; }`,
        `p { color: ${red} !important; }`,
        `h1 { color: ${green}; }`,
      ].join('\n');
      document.head.prepend(style);
      const second = document.getElementById('p-1-2');
      if (second === null) throw new Error('段落が無い');
      const inline = document.createElement('span');
      inline.id = 'book-inline';
      inline.textContent = '色つきの文字';
      inline.style.color = blue;
      second.append(inline);
    },
    { white: BOOK_WHITE, red: BOOK_RED, green: BOOK_GREEN, blue: BOOK_BLUE },
  );
}

/** 3つのテーマの確かめの共通部分：本文・リンクの色が、tokens.css の値で、コントラスト比が足りる。 */
async function expectThemeColors(page: Page, testInfo: TestInfo, theme: Theme): Promise<void> {
  await bootEngine(page);
  await openAndSettle(page, testInfo, 'F-03');

  await applySettings(page, withSettings({ theme }));

  const colors = THEME_COLORS[theme];
  const pair = { 'background-color': toCssRgb(colors.bg), color: toCssRgb(colors.text) };
  await expect
    .poll(() => bodyComputed(page, 'html', COLOR_PROPERTIES), { message: 'html の背景と文字' })
    .toEqual(pair);
  expect(await bodyComputed(page, 'body', COLOR_PROPERTIES), 'body の背景と文字').toEqual(pair);
  expect(await bodyComputed(page, '#fnref-1', ['color']), 'リンクの文字').toEqual({
    color: toCssRgb(colors.accent),
  });
  // 設計書の値と食い違っていなくても、実際に表示されている色で、読める比になっていること（AC-33）
  const shown = await bodyComputed(page, 'body', COLOR_PROPERTIES);
  expect(
    contrastRatio(hexOf(shown['background-color']), hexOf(shown.color)),
    '本文の文字と背景',
  ).toBeGreaterThanOrEqual(MIN_CONTRAST_RATIO);
  const link = await bodyComputed(page, '#fnref-1', ['color']);
  expect(
    contrastRatio(hexOf(shown['background-color']), hexOf(link.color)),
    'リンクと背景',
  ).toBeGreaterThanOrEqual(MIN_CONTRAST_RATIO);
}

/** 書籍の CSS が色を指定していても、設定が勝つ（ダーク・セピアは、書籍の文字の色まで置き換える）。 */
async function expectBookColorsHandled(
  page: Page,
  testInfo: TestInfo,
  theme: Theme,
  replacesBookText: boolean,
): Promise<void> {
  await bootEngine(page);
  await openAndSettle(page, testInfo, 'F-03');
  await paintBookColors(page);

  await applySettings(page, withSettings({ theme }));

  const colors = THEME_COLORS[theme];
  const pair = { 'background-color': toCssRgb(colors.bg), color: toCssRgb(colors.text) };
  await expect
    .poll(() => bodyComputed(page, 'body', COLOR_PROPERTIES), {
      message: '書籍が白地に白文字を指定していても、背景と文字は組で、設定の色になる',
    })
    .toEqual(pair);
  expect(await bodyComputed(page, 'html', COLOR_PROPERTIES), 'html').toEqual(pair);

  const text = { color: toCssRgb(colors.text) };
  const expected = replacesBookText
    ? { paragraph: text, heading: text, inline: text }
    : {
        paragraph: { color: BOOK_RED },
        heading: { color: BOOK_GREEN },
        inline: { color: BOOK_BLUE },
      };
  expect(await bodyComputed(page, '#p-1-1', ['color']), '段落（書籍：!important）').toEqual(
    expected.paragraph,
  );
  expect(await bodyComputed(page, '#ch-1', ['color']), '見出し（書籍：!important なし）').toEqual(
    expected.heading,
  );
  expect(
    await bodyComputed(page, '#book-inline', ['color']),
    '段落の中の文字（書籍：要素の style）',
  ).toEqual(expected.inline);

  const shown = await bodyComputed(page, 'body', COLOR_PROPERTIES);
  expect(
    contrastRatio(hexOf(shown['background-color']), hexOf(shown.color)),
    '本文の文字と背景',
  ).toBeGreaterThanOrEqual(MIN_CONTRAST_RATIO);
}

test.describe('FoliateEngine.applySettings：テーマの色', () => {
  registerPageErrorGuard();

  test('ライト：本文の背景・文字・リンクの計算済みの色が、tokens.css の値と同じ。コントラスト比は 4.5 以上 @AC-20 @AC-33', async ({
    page,
  }, testInfo) => {
    await expectThemeColors(page, testInfo, 'light');
  });

  test('ダーク：本文の背景・文字・リンクの計算済みの色が、tokens.css の値と同じ。コントラスト比は 4.5 以上 @AC-20 @AC-33', async ({
    page,
  }, testInfo) => {
    await expectThemeColors(page, testInfo, 'dark');
  });

  test('セピア：本文の背景・文字・リンクの計算済みの色が、tokens.css の値と同じ。コントラスト比は 4.5 以上 @AC-20 @AC-33', async ({
    page,
  }, testInfo) => {
    await expectThemeColors(page, testInfo, 'sepia');
  });

  test('ダーク：書籍の CSS が色を指定していても、背景と文字は組で設定が勝ち、書籍の文字の色は置き換わる @AC-20 @AC-33', async ({
    page,
  }, testInfo) => {
    await expectBookColorsHandled(page, testInfo, 'dark', true);
  });

  test('セピア：書籍の CSS が色を指定していても、背景と文字は組で設定が勝ち、書籍の文字の色は置き換わる @AC-20 @AC-33', async ({
    page,
  }, testInfo) => {
    await expectBookColorsHandled(page, testInfo, 'sepia', true);
  });

  test('ライト：書籍の CSS が色を指定していても、背景と文字は組で設定が勝つ。書籍の文字の色（段落・見出し）は残る @AC-20 @AC-33', async ({
    page,
  }, testInfo) => {
    await expectBookColorsHandled(page, testInfo, 'light', false);
  });
});

test.describe('FoliateEngine.applySettings：文字の大きさ・行間・余白・文字の種類', () => {
  registerPageErrorGuard();

  test('文字の大きさ：段落の計算済みの font-size が 18px × 倍率になり、倍率を変えても、いま見ている段落が画面に残る。位置の通知は layout だけ @AC-13 @AC-20', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, testInfo, 'F-03', VALID_POSITION);
    await expectInViewport(page, 'p-2-16', '最初に、保存した位置の段落が出ている');
    const before = await eventCount(page);

    // 最小 → 最大 → 既定 → 中間。拡大・縮小のどちらでも、位置が動かないこと
    for (const scale of [0.75, 2, 1, 1.125]) {
      await applySettings(page, withSettings({ fontScale: scale }));

      await expect
        .poll(() => bodyComputed(page, '#p-2-16', ['font-size']), {
          message: `倍率 ${String(scale)}`,
        })
        .toEqual({ 'font-size': fontSizeOf(scale) });
      await quiet(page);
      await expectInViewport(page, 'p-2-16', `倍率 ${String(scale)} のあとも、同じ段落が出る`);
    }

    const causes = (await relocationsSince(page, before)).map((relocation) => relocation.cause);
    expect(
      causes.filter((cause) => cause !== 'layout'),
      '組み直しの通知は layout だけ（user・jump が混ざらない）',
    ).toEqual([]);
  });

  test('行間：段落・見出しの計算済みの line-height が、倍率 × 文字の大きさ（書籍の指定 1.8 に勝つ） @AC-35', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, testInfo, 'F-03');

    // 最小・既定・最大。書籍の body は line-height: 1.8
    for (const lineHeight of [1.2, 1.7, 2.4]) {
      await applySettings(page, withSettings({ lineHeight }));

      await expect
        .poll(
          async () => {
            const style = await bodyComputed(page, '#p-1-1', ['line-height', 'font-size']);
            return parseFloat(style['line-height']) / parseFloat(style['font-size']);
          },
          { message: `段落：行間 ${String(lineHeight)}` },
        )
        .toBeCloseTo(lineHeight, 2);
      const heading = await bodyComputed(page, '#ch-1', ['line-height', 'font-size']);
      expect(
        parseFloat(heading['line-height']) / parseFloat(heading['font-size']),
        `見出し：行間 ${String(lineHeight)}`,
      ).toBeCloseTo(lineHeight, 2);
    }
  });

  test('余白（横書き）：段階を1つ上げるごとに、本文の左右の余白が 16px ずつ増え、本文の左端が、その分、右へ動く @AC-35', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, testInfo, 'F-03');
    const steps = [0, 1, 2, 3, 5];
    const lefts = new Map<number, number>();

    for (const margin of steps) {
      await applySettings(page, withSettings({ margin }));

      await expect
        .poll(() => bodyComputed(page, 'body', ['padding-left', 'padding-right']), {
          message: `余白 ${String(margin)} 段階`,
        })
        .toEqual({
          'padding-left': pixels(margin * MARGIN_STEP_PX),
          'padding-right': pixels(margin * MARGIN_STEP_PX),
        });
      expect(
        await bodyComputed(page, 'body', ['padding-top', 'padding-bottom']),
        '横書きの上下には、余白を足さない',
      ).toEqual({ 'padding-top': '0px', 'padding-bottom': '0px' });
      await quiet(page);
      lefts.set(margin, await edgeOf(page, 'p-1-1', 'left'));
    }

    const origin = lefts.get(0);
    if (origin === undefined) throw new Error('余白 0 段階の位置が無い');
    for (const margin of steps) {
      expect(lefts.get(margin), `余白 ${String(margin)} 段階の、本文の左端`).toBeCloseTo(
        origin + margin * MARGIN_STEP_PX,
        0,
      );
    }
    await expectInViewport(page, 'p-1-1', '最大の余白でも、本文が画面に出る');
  });

  test('文字の種類：明朝・ゴシックは、tokens.css の文字の並び。本の指定に戻すと、書籍の指定のまま @AC-20', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, testInfo, 'F-03');
    const fonts = await hostFonts(page);
    expect(fonts.mincho, 'tokens.css に、明朝の変数がある').not.toBe('');
    expect(fonts.gothic, 'tokens.css に、ゴシックの変数がある').not.toBe('');
    const family = async (): Promise<string> =>
      compactFont((await bodyComputed(page, '#p-1-1', ['font-family']))['font-family']);
    const original = await family();

    await applySettings(page, withSettings({ fontFamily: 'mincho' }));
    await expect.poll(family, { message: '明朝' }).toBe(compactFont(fonts.mincho));

    await applySettings(page, withSettings({ fontFamily: 'gothic' }));
    await expect.poll(family, { message: 'ゴシック' }).toBe(compactFont(fonts.gothic));

    await applySettings(page, withSettings({ fontFamily: 'book' }));
    await expect.poll(family, { message: '本の指定' }).toBe(original);
  });
});

test.describe('FoliateEngine.applySettings：縦書き（F-04）', () => {
  registerPageErrorGuard();

  test('縦書き：色・文字の大きさ・行間が横書きと同じ値で効き、余白は、本文の上下に、段階 × 16px で足される @AC-17 @AC-20 @AC-35', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, testInfo, 'F-04');
    const colors = THEME_COLORS.dark;

    await applySettings(
      page,
      withSettings({ theme: 'dark', fontScale: 1.5, lineHeight: 2, margin: 3 }),
    );

    await expect
      .poll(() => bodyComputed(page, 'body', COLOR_PROPERTIES), { message: '縦書きの本の色' })
      .toEqual({ 'background-color': toCssRgb(colors.bg), color: toCssRgb(colors.text) });
    expect(await bodyComputed(page, '#p-1-1', ['font-size']), '文字の大きさ').toEqual({
      'font-size': fontSizeOf(1.5),
    });
    const style = await bodyComputed(page, '#p-1-1', ['line-height', 'font-size']);
    expect(parseFloat(style['line-height']) / parseFloat(style['font-size']), '行間').toBeCloseTo(
      2,
      2,
    );
    expect(
      await bodyComputed(page, 'body', [
        'padding-top',
        'padding-bottom',
        'padding-left',
        'padding-right',
      ]),
      '縦書きは、上下に余白を足す（左右は足さない）',
    ).toEqual({
      'padding-top': pixels(3 * MARGIN_STEP_PX),
      'padding-bottom': pixels(3 * MARGIN_STEP_PX),
      'padding-left': '0px',
      'padding-right': '0px',
    });

    // 段階を2つ上げると、本文の上端が、32px 下がる
    await quiet(page);
    const top = await edgeOf(page, 'p-1-1', 'top');
    await applySettings(
      page,
      withSettings({ theme: 'dark', fontScale: 1.5, lineHeight: 2, margin: 5 }),
    );
    await expect
      .poll(async () => (await edgeOf(page, 'p-1-1', 'top')) - top, {
        message: '余白を2段階上げた分、本文の上端が下がる',
      })
      .toBeCloseTo(2 * MARGIN_STEP_PX, 0);
  });
});

test.describe('FoliateEngine.applySettings：渡す順序・本・章', () => {
  registerPageErrorGuard();

  test('本を開く前に渡した設定が、最初の表示から効く @AC-20', async ({ page }, testInfo) => {
    await bootEngine(page);
    const colors = THEME_COLORS.sepia;

    await applySettings(page, withSettings({ theme: 'sepia', fontScale: 1.5, margin: 4 }));
    await openAndSettle(page, testInfo, 'F-03');

    // 待たずに、1回で読む：開いた直後の表示が、すでに設定どおりであること
    expect(await bodyComputed(page, 'body', COLOR_PROPERTIES), '色').toEqual({
      'background-color': toCssRgb(colors.bg),
      color: toCssRgb(colors.text),
    });
    expect(await bodyComputed(page, '#p-1-1', ['font-size']), '文字の大きさ').toEqual({
      'font-size': fontSizeOf(1.5),
    });
    expect(await bodyComputed(page, 'body', ['padding-left']), '余白').toEqual({
      'padding-left': pixels(4 * MARGIN_STEP_PX),
    });
  });

  test('別の本を開いても、渡した設定が効く（本ごとに設定し直さない） @AC-20', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    const colors = THEME_COLORS.dark;
    await openAndSettle(page, testInfo, 'F-03');
    await applySettings(page, withSettings({ theme: 'dark', fontScale: 1.5 }));
    await closeBook(page);

    await openAndSettle(page, testInfo, 'F-04');

    expect(await bodyComputed(page, 'body', COLOR_PROPERTIES), '色').toEqual({
      'background-color': toCssRgb(colors.bg),
      color: toCssRgb(colors.text),
    });
    expect(await bodyComputed(page, '#p-1-1', ['font-size']), '文字の大きさ').toEqual({
      'font-size': fontSizeOf(1.5),
    });
  });

  test('章を移っても、渡した設定が効く @AC-20', async ({ page }, testInfo) => {
    await bootEngine(page);
    const colors = THEME_COLORS.dark;
    const opened = await openAndSettle(page, testInfo, 'F-03');
    await applySettings(page, withSettings({ theme: 'dark', fontScale: 1.5 }));

    const moved = await goToHref(page, hrefOf(opened.toc, '2.2 岬へ'));
    expect(moved.ok, '第2章へ移れる').toBe(true);
    await quiet(page);

    expect(await bodyComputed(page, 'body', COLOR_PROPERTIES), '色').toEqual({
      'background-color': toCssRgb(colors.bg),
      color: toCssRgb(colors.text),
    });
    expect(await bodyComputed(page, '#p-2-16', ['font-size']), '文字の大きさ').toEqual({
      'font-size': fontSizeOf(1.5),
    });
  });

  test('本を閉じたあとの呼び出しは、通知も例外も起こさない。渡した設定は、次に開く本に効く @AC-20', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    const colors = THEME_COLORS.dark;
    await openAndSettle(page, testInfo, 'F-03');
    await closeBook(page);
    const before = await eventCount(page);

    await applySettings(page, withSettings({ theme: 'dark', fontScale: 1.5 }));

    expect(await eventCount(page), '通知が増えない').toBe(before);
    expect(await viewCount(page), '本は閉じたまま').toBe(0);
    await openAndSettle(page, testInfo, 'F-03');
    expect(await bodyComputed(page, 'body', COLOR_PROPERTIES), '次に開いた本の色').toEqual({
      'background-color': toCssRgb(colors.bg),
      color: toCssRgb(colors.text),
    });
    expect(await bodyComputed(page, '#p-1-1', ['font-size']), '次に開いた本の文字の大きさ').toEqual(
      {
        'font-size': fontSizeOf(1.5),
      },
    );
  });
});

test.describe('FoliateEngine.applySettings：画面全体のテーマ・呼ぶ順序', () => {
  registerPageErrorGuard();

  test('画面全体のテーマ（html の data-theme）と、本文に渡したテーマが違っても、本文は、渡したテーマの色になる @AC-20', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, testInfo, 'F-03');
    const combinations: { screen: Theme; body: Theme }[] = [
      { screen: 'dark', body: 'light' },
      { screen: 'light', body: 'dark' },
      { screen: 'sepia', body: 'dark' },
      { screen: 'dark', body: 'sepia' },
    ];

    for (const { screen, body } of combinations) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, screen);

      await applySettings(page, withSettings({ theme: body }));

      const colors = THEME_COLORS[body];
      await expect
        .poll(() => bodyComputed(page, 'body', COLOR_PROPERTIES), {
          message: `画面 ${screen}・本文 ${body}`,
        })
        .toEqual({ 'background-color': toCssRgb(colors.bg), color: toCssRgb(colors.text) });
    }
  });

  test('色の変数を読むための要素は、読んだあとに、入れ物に残らない @AC-20', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, testInfo, 'F-03');

    await applySettings(page, withSettings({ theme: 'dark' }));
    await applySettings(page, withSettings({ theme: 'sepia' }));

    expect(
      await page.evaluate(() =>
        Array.from(window.engineHarness.engine.element().children).map((child) => child.tagName),
      ),
      '入れ物の中は、本の表示だけ',
    ).toEqual(['FOLIATE-VIEW']);
  });

  test('open の最中に呼んだ applySettings は、open が終わってから当たり、終わる @AC-20', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);

    const finished = await page.evaluate(
      async ({ target, settings }) => {
        const { engine } = window.engineHarness;
        const order: string[] = [];
        const opening = engine.open(target).then(() => {
          order.push('open');
        });
        const applying = engine.applySettings(settings).then(() => {
          order.push('applySettings');
        });
        await Promise.all([opening, applying]);
        return order;
      },
      { target: engineBookUrl(testInfo, 'F-03'), settings: withSettings({ theme: 'dark' }) },
    );

    expect(finished, '呼んだ順に終わる').toEqual(['open', 'applySettings']);
    const colors = THEME_COLORS.dark;
    expect(await bodyComputed(page, 'body', COLOR_PROPERTIES), '開いた本に、当たっている').toEqual({
      'background-color': toCssRgb(colors.bg),
      color: toCssRgb(colors.text),
    });
  });
});

test.describe('FoliateEngine.applySettings：変数が読めないとき', () => {
  registerPageErrorGuard();

  test('tokens.css が効いていない画面：ENGINE の error が届き、色は足さないが、本は読め、文字の大きさは効く @AC-20', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await page.evaluate(() => {
      // ホストの画面のスタイルシートを、すべて無効にする（色と文字の変数が、読めなくなる）
      for (const sheet of Array.from(document.styleSheets)) sheet.disabled = true;
    });
    await openAndSettle(page, testInfo, 'F-03');

    await applySettings(page, withSettings({ theme: 'dark', fontScale: 1.5 }));

    await expect
      .poll(() => bodyComputed(page, '#p-1-1', ['font-size']), {
        message: '変数に依らない、文字の大きさは効く',
      })
      .toEqual({ 'font-size': fontSizeOf(1.5) });
    expect(await recordedEvents(page), 'ENGINE の error を知らせる').toContainEqual({
      type: 'error',
      error: { code: 'ENGINE', detail: 'テーマの変数が読めなかった' },
    });
    const shown = await bodyComputed(page, 'body', COLOR_PROPERTIES);
    expect(shown.color, '色は足さない（既定の色を、アダプタに持たない）').not.toBe(
      toCssRgb(THEME_COLORS.dark.text),
    );
    await expectInViewport(page, 'p-1-1', '本は読める');
  });

  test('変数が1つでも読めない（ゴシックの変数だけ無い）ときも、色は足さず、ENGINE の error が届く @AC-20', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    // テーマを指定した要素の中だけ、ゴシックの変数を「無い」にする（ほかの変数は、tokens.css のまま）
    await page.addStyleTag({ content: '[data-theme] { --font-body-gothic: initial; }' });
    await openAndSettle(page, testInfo, 'F-03');

    await applySettings(page, withSettings({ theme: 'dark', fontScale: 1.5 }));

    await expect
      .poll(() => bodyComputed(page, '#p-1-1', ['font-size']), { message: '大きさは効く' })
      .toEqual({ 'font-size': fontSizeOf(1.5) });
    expect(await recordedEvents(page), 'ENGINE の error を知らせる').toContainEqual({
      type: 'error',
      error: { code: 'ENGINE', detail: 'テーマの変数が読めなかった' },
    });
    const shown = await bodyComputed(page, 'body', COLOR_PROPERTIES);
    expect(shown.color, '色は足さない').not.toBe(toCssRgb(THEME_COLORS.dark.text));
  });
});
