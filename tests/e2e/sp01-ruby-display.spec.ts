import type { Frame, Page } from '@playwright/test';
import { bookFrameWith, goToInHost, openBookInHost } from './support/book-host.ts';
import { generatedBook, readExpected } from './support/book-store.ts';
import { collectConsole } from './support/console-log.ts';
import { expect, test } from './support/reader-app.ts';

// SP-01（M1-01d）⑦：配布相当の設定（実Electron。CSP・通信遮断）で、F-04 のルビが表示される
// （docs/06 §3 SP-01 の「併せて記録すること」、SP-05 ④のルビの分。テスト計画書§6「M1-01d」、詳細設計§7.1）。
// F-04 を、確認用のページ（`app://ui/adapters/foliate/e2e-host.html`）で開き、ルビ5つを、本文のフレームの中で測る。
//   ① ルビの表示：5つのすべてで、親文字と読みが期待どおり、`rt` が `ruby-text` として、空でない矩形で出て、`rp`（括弧）は出ない。
//   ② 現状の記録：本の CSS が、CSP の `style-src` に止められ、縦書きにならない。`rt` は、親文字の上に出る。
//   ③ 切り分け：本の CSS を `<style>` に写すと、縦書きになり、`rt` が親文字の右に出る。
//   ④ 期待する失敗（`test.fail`）：本の CSS が、そのまま効いて、縦書きになり、`rt` が親文字の右に出る。
//
// ②で見つかったこと：F-04 の縦書き（`html` の `writing-mode`）は、本の CSS（`css/book.css`）にあり、foliate-js が
// `blob:` の URL の `<link>` にするので、F-09 と同じ理由（SP-05 ⑤）で、いまの CSP に止められる。ルビの表示（①）は、
// 本の CSS に頼らないので、止められても成り立つ。縦書きの配置（右）は、CSS が効いたときだけ成り立つ（③）。
// CSP は CLAUDE.md 6 の守る設定なので、緩めるかどうかは利用者が決める（M1-05f、#85）。それまで、②の記録と、④の期待する失敗で残す。
// #85 が通ったら、②を消し、④の `test.fail` を外す（外し忘れても、通ってしまえば、Playwright が失敗にする）。
//
// あえてやらなかったこと：
// - 縦中横・段落の並び・進む向きの確認。エンジンの描画は、エンジン契約試験（SP-01 ①〜⑥）で確かめた。実際の画面での確認は、
//   アダプタ（M3-06）のあとの M3-08・M3-09 の仕事。ここは、SP-05 ④に残っていたルビの分だけを、実Electronで確かめる。
// - CSP を緩めて④を通すこと。緩めるかどうかは、利用者が決める（上のとおり）。切り分け（③）は、CSP が許す `<style>` の書き込みだけを使う。
// - 本の CSS が止められたかどうかを、`<link>` の `sheet` で見ること。止められた `<link>` にも `sheet` は付き、読み出しが
//   `SecurityError` になるだけで、null にならない（M1-05c で確かめた）。違反の報告（コンソールのエラー）と、描画の結果で見る。
// - ルビの位置を、ピクセル数で断定すること。位置は、左右・上下の関係だけで見る。ピクセル数は、フォントで変わる。
// - 親文字の矩形と `rt` の矩形の、端の隙間（誤差1px）で見ること。親文字の `Range` の矩形は、フォントの上下の余白を含むので、
//   `rt` の矩形と、フォントによって 0〜8px 重なる（実測は docs/spikes/SP-01.md）。端の隙間で見ると、フォントを変えただけで落ちる。
//   `rt` の中心が、親文字の中心より、縦書きは右、横書きは上にあるかで見る。エンジン契約試験も、同じ見方に直した（#98）。
// - 見た目の画像比較。確認用のページは、画面ではなく、実験の道具。見た目の試験は、画面（M3）の仕事。
// - エンジン契約試験の測り方（tests/engine/sp01-vertical-writing.spec.ts）との共有。向こうは、`tsconfig.web.json`（DOM あり）、
//   こちらは、DOM を持たない型検査で、測る場所（ブラウザの中・本文のフレームの中）も違う。別に書いた（見方は、同じ。#98）。

/** 位置の誤差（px）。テスト計画書§5.3。 */
const TOLERANCE = 1;

/** 本文のフレームの中で、本の CSS が効いて縦書きになったときの `writing-mode`。 */
const VERTICAL = 'vertical-rl';
const HORIZONTAL = 'horizontal-tb';

/** 試験データ F-04 の期待値のうち、この試験が使う部分（テスト計画書§3.8）。 */
interface F04Expected {
  readonly chapters: readonly {
    readonly href: string;
    readonly paragraphs: readonly { readonly id: string }[];
  }[];
  readonly ruby: readonly ExpectedRuby[];
}
interface ExpectedRuby {
  readonly id: string;
  readonly paragraphId: string;
  readonly base: string;
  readonly reading: string;
}

interface Rect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

/** 1つのルビの測定。矩形は、本文のフレームの座標（`getBoundingClientRect()`）。 */
interface RubyMeasure {
  /** 本文ルート（`body`）の計算済み `writing-mode`。 */
  readonly writingMode: string;
  /** 親文字（`rp`・`rt` より前の部分）のテキストと、その `Range` の矩形。 */
  readonly baseText: string;
  readonly base: Rect;
  readonly readingText: string;
  readonly rt: Rect;
  readonly rtDisplay: string;
  readonly rpDisplays: readonly string[];
}

/** 本文のフレームの中で使う、ブラウザの機能の、型だけの宣言。このフォルダの型検査は DOM を持たない。 */
interface FrameElement {
  readonly firstChild: object | null;
  readonly textContent: string | null;
  querySelector(selector: string): FrameElement | null;
  querySelectorAll(selector: string): ArrayLike<FrameElement>;
  getBoundingClientRect(): Rect;
}
interface FrameRange {
  setStartBefore(node: object): void;
  setEndBefore(node: object): void;
  selectNodeContents(node: object): void;
  toString(): string;
  getBoundingClientRect(): Rect;
}
interface FrameGlobals {
  readonly document: {
    readonly body: object;
    readonly head: { append(element: object): void };
    getElementById(id: string): FrameElement | null;
    createRange(): FrameRange;
    createElement(tag: string): { textContent: string };
    querySelectorAll(selector: string): ArrayLike<{ readonly href: string }>;
  };
  getComputedStyle(element: object): { readonly display: string; readonly writingMode: string };
  fetch(url: string): Promise<{ text(): Promise<string> }>;
}

/** ルビ（`<ruby id="…">`）を、本文のフレームの中で測る。 */
function measureRuby(frame: Frame, id: string): Promise<RubyMeasure> {
  return frame.evaluate((target) => {
    const page = globalThis as unknown as FrameGlobals;
    const ruby = page.document.getElementById(target);
    if (ruby === null) throw new Error(`#${target} が、本文の中にない`);
    const rt = ruby.querySelector('rt');
    const marker = ruby.querySelector('rp, rt');
    const first = ruby.firstChild;
    if (rt === null || marker === null || first === null)
      throw new Error(`#${target} に、親文字か rt がない`);
    // `ruby` 要素の矩形は、`rt` を含むので、親文字の矩形には使えない。親文字のテキストの範囲で測る
    const range = page.document.createRange();
    range.setStartBefore(first);
    range.setEndBefore(marker);
    return {
      writingMode: page.getComputedStyle(page.document.body).writingMode,
      baseText: range.toString(),
      base: JSON.parse(JSON.stringify(range.getBoundingClientRect())) as Rect,
      readingText: rt.textContent ?? '',
      rt: JSON.parse(JSON.stringify(rt.getBoundingClientRect())) as Rect,
      rtDisplay: page.getComputedStyle(rt).display,
      rpDisplays: Array.from(
        ruby.querySelectorAll('rp'),
        (rp) => page.getComputedStyle(rp).display,
      ),
    };
  }, id);
}

/**
 * ルビ（`<ruby id="…">`）の、親文字のテキストノードだけの矩形。`measureRuby` とは別の測り方で、親文字の
 * 矩形を確かめるのに使う。中心の前後で見ると、親文字の矩形に `ruby` 要素の矩形（`rt` を含む）を使っても
 * 通ってしまうので、測り方そのものを確かめる。
 */
function baseTextRect(frame: Frame, id: string): Promise<Rect> {
  return frame.evaluate((target) => {
    const page = globalThis as unknown as FrameGlobals;
    const text = page.document.getElementById(target)?.firstChild;
    if (text === null || text === undefined) throw new Error(`#${target} に、親文字がない`);
    const textRange = page.document.createRange();
    textRange.selectNodeContents(text);
    return JSON.parse(JSON.stringify(textRange.getBoundingClientRect())) as Rect;
  }, id);
}

/**
 * 本の CSS（blob: の URL の `<link>`）の中身を、同じ文書の `<style>` に写す。返すのは、写した数。
 * CSP が `style-src 'unsafe-inline'` を許すので、`<style>` の書き込みは止まらない。CSP を変えずに、本の CSS が効いたときの
 * 描画を調べるための切り分けで、アプリの動きを変えるものではない。sp05-book-display.spec.ts に同じものがある。
 * 3つ目の試験が使うようになったら、support/ に取り出す。
 */
function copyBookStylesheets(frame: Frame): Promise<number> {
  return frame.evaluate(async () => {
    const page = globalThis as unknown as FrameGlobals;
    const links = Array.from(page.document.querySelectorAll('link[rel="stylesheet"]'));
    for (const link of links) {
      const style = page.document.createElement('style');
      style.textContent = await (await page.fetch(link.href)).text();
      page.document.head.append(style);
    }
    return links.length;
  });
}

/** 矩形が、空でない（幅も高さもある）。 */
const isNonEmpty = (rect: Rect): boolean => rect.right > rect.left && rect.bottom > rect.top;

/** 矩形の中心。 */
const centerX = (rect: Rect): number => (rect.left + rect.right) / 2;
const centerY = (rect: Rect): number => (rect.top + rect.bottom) / 2;

/** 矩形の位置から、ルビの配置を判定する部分。 */
type Placement = Pick<RubyMeasure, 'base' | 'rt'>;

/**
 * `rt` が、親文字の右にある（縦書きの配置）：`rt` の中心が、親文字の中心より、誤差を超えて右にあり、上下の範囲が重なる。
 * 端の隙間では見ない（親文字の矩形が、フォントによって `rt` に食い込むため。このファイルの先頭のコメント）。
 */
function isRightOfBase({ base, rt }: Placement): boolean {
  return centerX(rt) - centerX(base) > TOLERANCE && rt.top < base.bottom && rt.bottom > base.top;
}

/** `rt` が、親文字の上にある（横書きの配置）：`rt` の中心が、親文字の中心より、誤差を超えて上にあり、左右の範囲が重なる。 */
function isAboveBase({ base, rt }: Placement): boolean {
  return centerY(base) - centerY(rt) > TOLERANCE && rt.left < base.right && rt.right > base.left;
}

/** 試験用の矩形（左上と大きさから）。 */
const box = (left: number, top: number, width: number, height: number): Rect => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
});

/** ルビを含む章へ移り、そのルビを持つ本文のフレームを返す。 */
async function frameOfRuby(
  window: Page,
  expected: F04Expected,
  ruby: ExpectedRuby,
): Promise<Frame> {
  const chapter = expected.chapters.find((candidate) =>
    candidate.paragraphs.some((paragraph) => paragraph.id === ruby.paragraphId),
  );
  if (chapter === undefined) throw new Error(`${ruby.id} を含む章が、F-04 の期待値にない`);
  // goTo に渡す href は、本の中のパス（zip の根から）。期待値の href は、OPF のある EPUB/ からの相対
  await goToInHost(window, `EPUB/${chapter.href}#${ruby.id}`);
  return bookFrameWith(window, ruby.id);
}

function firstRuby(expected: F04Expected): ExpectedRuby {
  const [ruby] = expected.ruby;
  if (ruby === undefined) throw new Error('F-04 の期待値に、ルビがない');
  return ruby;
}

test.describe('SP-01 ⑦ 実Electronでの F-04 のルビの表示（確認用のページ） @spike', () => {
  test('測り方の自己確認：右・上の判定は、食い込みを通し、逆の側・同じ中心・範囲の外れを捉える。空の矩形も捉える', () => {
    // 縦書き：親文字は幅17・高さ24、rt は幅9・高さ24。実測では、rt は親文字に1px 食い込む（フォントによっては5px）
    const vertical = (rt: Rect): Placement => ({ base: box(100, 100, 17, 24), rt });
    expect(isRightOfBase(vertical(box(117, 100, 9, 24))), '右に隣り合う').toBe(true);
    expect(isRightOfBase(vertical(box(116, 100, 9, 24))), '1px 食い込む').toBe(true);
    expect(isRightOfBase(vertical(box(112, 100, 9, 24))), '5px 食い込む').toBe(true);
    expect(isRightOfBase(vertical(box(105.5, 100, 9, 24))), '中心が、誤差を超えて右').toBe(true);
    expect(isRightOfBase(vertical(box(105, 100, 9, 24))), '中心が、誤差ちょうどだけ右').toBe(false);
    expect(isRightOfBase(vertical(box(104, 100, 9, 24))), '中心が同じ（親文字に重なる）').toBe(
      false,
    );
    expect(isRightOfBase(vertical(box(83, 100, 9, 24))), '左にある').toBe(false);
    expect(isRightOfBase(vertical(box(100, 87, 17, 9))), '上にある（横書きの配置）').toBe(false);
    expect(isRightOfBase(vertical(box(117, 60, 9, 24))), '右だが、上下の範囲が重ならない').toBe(
      false,
    );
    expect(isRightOfBase(vertical(box(117, 124, 9, 24))), '右だが、下端と上端が接するだけ').toBe(
      false,
    );
    expect(isRightOfBase(vertical(box(117, 123, 9, 24))), '右で、上下の範囲が1px 重なる').toBe(
      true,
    );
    expect(isAboveBase(vertical(box(117, 100, 9, 24))), '縦書きの配置は、上でない').toBe(false);

    // 横書き：親文字は幅24・高さ17、rt は幅24・高さ9
    const horizontal = (rt: Rect): Placement => ({ base: box(100, 100, 24, 17), rt });
    expect(isAboveBase(horizontal(box(100, 91, 24, 9))), '上に隣り合う').toBe(true);
    expect(isAboveBase(horizontal(box(100, 92, 24, 9))), '1px 食い込む').toBe(true);
    expect(isAboveBase(horizontal(box(100, 95, 24, 9))), '4px 食い込む').toBe(true);
    expect(isAboveBase(horizontal(box(100, 102.5, 24, 9))), '中心が、誤差を超えて上').toBe(true);
    expect(isAboveBase(horizontal(box(100, 103, 24, 9))), '中心が、誤差ちょうどだけ上').toBe(false);
    expect(isAboveBase(horizontal(box(100, 104, 24, 9))), '中心が同じ（親文字に重なる）').toBe(
      false,
    );
    expect(isAboveBase(horizontal(box(100, 117, 24, 9))), '下にある').toBe(false);
    expect(isAboveBase(horizontal(box(117, 100, 9, 24))), '右にある（縦書きの配置）').toBe(false);
    expect(isAboveBase(horizontal(box(60, 91, 24, 9))), '上だが、左右の範囲が重ならない').toBe(
      false,
    );
    expect(isAboveBase(horizontal(box(124, 91, 24, 9))), '上だが、右端と左端が接するだけ').toBe(
      false,
    );
    expect(isAboveBase(horizontal(box(123, 91, 24, 9))), '上で、左右の範囲が1px 重なる').toBe(true);
    expect(isRightOfBase(horizontal(box(100, 91, 24, 9))), '横書きの配置は、右でない').toBe(false);

    // 空の矩形：幅か高さが0なら、表示されていない
    expect(isNonEmpty(box(0, 0, 5, 5)), '幅も高さもある').toBe(true);
    expect(isNonEmpty(box(0, 0, 0, 5)), '幅が0').toBe(false);
    expect(isNonEmpty(box(0, 0, 5, 0)), '高さが0').toBe(false);
  });

  test('① F-04 のすべてのルビ（5つ）で、rt が表示され、親文字と読みが期待どおり。rp は表示されない', async ({
    launchReaderApp,
  }) => {
    const expected = await readExpected<F04Expected>('F-04');
    expect(expected.ruby.length, '期待値に、ルビがある').toBeGreaterThan(0);
    const reader = await launchReaderApp();
    await openBookInHost(reader, generatedBook('F-04'));

    for (const ruby of expected.ruby) {
      const frame = await frameOfRuby(reader.window, expected, ruby);
      const measure = await measureRuby(frame, ruby.id);
      expect(measure.baseText, `${ruby.id}：親文字`).toBe(ruby.base);
      expect(measure.readingText, `${ruby.id}：読み`).toBe(ruby.reading);
      expect(measure.base, `${ruby.id}：親文字の矩形は、親文字のテキストだけの矩形`).toEqual(
        await baseTextRect(frame, ruby.id),
      );
      expect(measure.rtDisplay, `${ruby.id}：rt の display`).toBe('ruby-text');
      expect(isNonEmpty(measure.rt), `${ruby.id}：rt の矩形が、空でない`).toBe(true);
      expect(isNonEmpty(measure.base), `${ruby.id}：親文字の矩形が、空でない`).toBe(true);
      expect(measure.rpDisplays.length, `${ruby.id}：rp がある（括弧つきの本）`).toBeGreaterThan(0);
      expect(
        measure.rpDisplays.filter((display) => display !== 'none'),
        `${ruby.id}：rp（括弧）は、表示されない`,
      ).toEqual([]);
    }
  });

  test('② 現状の記録：本の CSS が CSP の style-src に止められ、縦書きにならない。rt は、親文字の上に出る', async ({
    launchReaderApp,
  }) => {
    const expected = await readExpected<F04Expected>('F-04');
    const ruby = firstRuby(expected);
    const reader = await launchReaderApp();
    const log = collectConsole(reader.window);
    await openBookInHost(reader, generatedBook('F-04'));
    const frame = await frameOfRuby(reader.window, expected, ruby);

    await expect
      .poll(() => log.count(/Content Security Policy/i), {
        message: 'CSP の違反の報告が、コンソールに出る',
      })
      .toBeGreaterThan(0);
    // 止まったのは、本の CSS の1つだけ（第1章の `<link>`）。ほかの読み込みは、止まっていない
    const violations = log.texts().filter((text) => /Content Security Policy/i.test(text));
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain('blob:');
    expect(violations[0]).toContain('style-src');

    const measure = await measureRuby(frame, ruby.id);
    expect(measure.writingMode, '縦書きにならない').toBe(HORIZONTAL);
    expect(isAboveBase(measure), 'rt は、親文字の上にある（横書きの配置）').toBe(true);
    expect(isRightOfBase(measure), 'rt は、親文字の右にない').toBe(false);
  });

  test('③ 切り分け：本の CSS を <style> に写すと、縦書きになり、rt が親文字の右に出る', async ({
    launchReaderApp,
  }) => {
    const expected = await readExpected<F04Expected>('F-04');
    const ruby = firstRuby(expected);
    const reader = await launchReaderApp();
    await openBookInHost(reader, generatedBook('F-04'));
    const frame = await frameOfRuby(reader.window, expected, ruby);

    // F-04 は、CSS を1つだけ読み込む
    expect(await copyBookStylesheets(frame), '写した CSS の数').toBe(1);

    await expect
      .poll(async () => (await measureRuby(frame, ruby.id)).writingMode, {
        message: '写した CSS が効いて、本文ルートが縦書きになる',
      })
      .toBe(VERTICAL);
    const measure = await measureRuby(frame, ruby.id);
    expect(isRightOfBase(measure), 'rt は、親文字の右にある（縦書きの配置）').toBe(true);
    expect(isAboveBase(measure), 'rt は、親文字の上にない').toBe(false);
  });

  test('④ 期待する失敗：本の CSS が、そのまま効いて、縦書きになり、rt が親文字の右に出る（M1-05f、#85 が通す）', async ({
    launchReaderApp,
  }) => {
    test.fail(
      true,
      '本の CSS が CSP の style-src に止められる。利用者の判断のあと、M1-05f（#85）が通す',
    );
    const expected = await readExpected<F04Expected>('F-04');
    const ruby = firstRuby(expected);
    const reader = await launchReaderApp();
    await openBookInHost(reader, generatedBook('F-04'));
    const frame = await frameOfRuby(reader.window, expected, ruby);

    await expect
      .poll(async () => (await measureRuby(frame, ruby.id)).writingMode, {
        message: '本の CSS が効いて、本文ルートが縦書きになる',
      })
      .toBe(VERTICAL);
    expect(isRightOfBase(await measureRuby(frame, ruby.id)), 'rt は、親文字の右にある').toBe(true);
  });
});
