import { expect, test, type Page, type TestInfo } from '@playwright/test';
import {
  installSp02Harness,
  type AppliedLayout,
  type Sp02Layout,
  type Sp02OpenOptions,
} from './sp02-harness.ts';

// SP-02 の試験（M1-02a の位置の復元、M1-02b の復元の通知と無効な位置）が、共に使う部品。
// 試験データの場所、条件（画面の大きさと文字の大きさ）、本を開く道具の置き方、ページの例外の見張り。
//
// あえてやらなかったこと：SP-01 の試験（sp01-harness.ts）と共通にすること。SP-01 は、組み方向と
// 縦書きの配置を見る別の道具で、条件の当て方も、目印の判定も違う。揃えると、片方の変更が、
// もう片方の試験を壊す。

// ---------------------------------------------------------------------------------------------
// 試験データと、条件
// ---------------------------------------------------------------------------------------------

export type BookId = 'F-01' | 'F-03' | 'F-04';

/** 草枕（F-01）の章の番号（spine）。二・三・四。段落が多い。 */
export const KUSAMAKURA_SECTIONS = { two: 3, three: 4, four: 5 } as const;

/** 保存の条件。 */
export const BASE: Sp02Layout = { width: 800, height: 600, fontPercent: 100 };

// 復元の条件。名前は、失敗の報告に出る。`same` は、保存と同じ条件。
export const FONT150: Sp02Layout = { ...BASE, fontPercent: 150 };
export const FONT80: Sp02Layout = { ...BASE, fontPercent: 80 };
export const WIDTH500: Sp02Layout = { ...BASE, width: 500 };
export const WIDTH1000: Sp02Layout = { ...BASE, width: 1000 };
export const WIDTH500_FONT150: Sp02Layout = { ...BASE, width: 500, fontPercent: 150 };
/** 縦書きは、1行の長さが、画面の幅でなく高さで決まるので、高さも変える。 */
export const HEIGHT400: Sp02Layout = { ...BASE, height: 400 };
export const HEIGHT400_FONT150: Sp02Layout = { ...BASE, height: 400, fontPercent: 150 };

// ---------------------------------------------------------------------------------------------
// 試験の補助
// ---------------------------------------------------------------------------------------------

/** 条件の当たり方の誤差。画面の大きさ（px）。 */
const SIZE_TOLERANCE = 1;
/** 条件の当たり方の誤差。文字の大きさの比。 */
const FONT_RATIO_TOLERANCE = 0.02;

/**
 * 画面に当たっている条件が、指定どおりか。画面の大きさ（px）と、文字の大きさの比で見る。
 * 文字の大きさは、本の CSS が pt で決めていても、100% の条件で取った大きさ（baseFontPx）との比にすれば、
 * 本の CSS の影響が消える。復元したあとで条件を続けて変える試験も、この確認を通す。条件が当たらないまま
 * 「目印が画面に出たまま」と判定すると、何も変えていない試験が、通ってしまう。
 */
export function expectLayoutApplied(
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

/**
 * リポジトリの根。playwright.config.ts がある場所。
 * config.rootDir は、testDir（ここでは tests/）を指すので使えない。Node.js の path も、
 * この試験は tsconfig.web.json の下にあって import できないので、文字列で切る。
 */
export function repositoryRoot(testInfo: TestInfo): string {
  const { configFile } = testInfo.config;
  if (!configFile) throw new Error('playwright.config.ts の場所が分からない');
  return configFile.slice(0, configFile.lastIndexOf('/'));
}

export function bookUrl(testInfo: TestInfo, id: BookId): string {
  const root = repositoryRoot(testInfo);
  return id === 'F-01'
    ? `/@fs${root}/tests/fixtures/samples/kusamakura-japanese-vertical-writing.epub`
    : `/@fs${root}/tests/fixtures/generated/${id}.epub`;
}

/** 本を読み込み、道具を置く。呼ぶたびに、画面ごと作り直す（本物の再読み込み）。 */
export async function boot(page: Page, testInfo: TestInfo): Promise<void> {
  await page.goto('/');
  await page.evaluate(installSp02Harness, `/@fs${repositoryRoot(testInfo)}/vendor/foliate-js`);
}

export function openBook(page: Page, url: string, options: Sp02OpenOptions): Promise<void> {
  return page.evaluate(
    ({ bookUrl: target, openOptions }) => window.sp02.open(target, openOptions),
    { bookUrl: url, openOptions: options },
  );
}

// ---------------------------------------------------------------------------------------------
// ページの例外の見張り
// ---------------------------------------------------------------------------------------------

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
export type PageErrorKind = 'load-race' | 'resize-notice' | 'unknown';

export const classifyPageError = (error: Error): PageErrorKind => {
  if (
    error.name === 'TypeError' &&
    /^Cannot destructure property 'style' of 'el' as it is null\.?$/.test(error.message)
  )
    return 'load-race';
  if (/^ResizeObserver loop completed with undelivered notifications\.?$/.test(error.message))
    return 'resize-notice';
  return 'unknown';
};

/**
 * ページの例外の見張りを、いまの `test.describe` に置く。捕まえていない例外が1つでもあれば、その試験を
 * 失敗にする（許す2つは、`classifyPageError` が決める）。`test.describe` の中で、1回だけ呼ぶ。
 */
export function registerPageErrorGuard(): void {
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
}
