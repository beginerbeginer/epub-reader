import type { Page } from '@playwright/test';
import { bodyFrame } from '../../engine/support/engine-harness.ts';

// 縦書きの本文の、ルビと縦中横の位置の測定と判定（M3-08b。UI設計書§9.3「位置」、要件 AC-09）。
// 本文は iframe の中なので、測るのは、その中。矩形は iframe の座標のまま、どうしの位置関係だけを見る。
//
// 判定の基準は、エンジン契約試験（tests/engine/sp01-vertical-writing.spec.ts。docs/05 §5.3）と同じ。画像比較の前に、
// 「ルビが親文字の右にある」「縦中横の2桁が横に並ぶ」ことを、位置で確かめる。画像比較の許容差（threshold 0.2、
// maxDiffPixelRatio 0.002）では、小さなルビや2桁の数字の崩れが、画像に出ても、差として数えられないことがある（docs/05 §5.8）。
//
// あえてやらなかったこと：
// - エンジン契約試験の測定・判定の関数を、import して使うこと。あちらは、`window.sp01`（足場の画面に置く道具）と、
//   試験ファイルの中の関数で、アプリの画面を開いた状態では、使えない。ここで、同じ基準を、別に書く。
// - ルビの矩形の隙間（rt の左端と親文字の右端）で見ること。親文字の矩形はフォントの上下の余白を含み、rt がそこへ
//   食い込むので、フォントを替えただけで落ちる。中心の差で見る（sp01-vertical-writing.spec.ts と同じ理由）。

/** 位置の比べで許す誤差（px）。矩形の端の、小数の丸めの分。 */
const TOLERANCE_PX = 1;

/** iframe の座標での矩形。 */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** ルビの測定。`base` は親文字の矩形、`reading` は rt の矩形。 */
export interface RubyMeasure {
  base: Box;
  reading: Box;
  /** rt の計算済みの `display`（ルビの配置になっていれば `ruby-text`）。 */
  readingDisplay: string;
}

/** 2桁の数字の測定。`first` は1桁目、`second` は2桁目の矩形。 */
export interface DigitsMeasure {
  first: Box;
  second: Box;
}

/** 表示中の本文の、`<ruby id>` の測定。 */
export async function measureRuby(page: Page, id: string): Promise<RubyMeasure> {
  const frame = await bodyFrame(page);
  return frame.evaluate((target) => {
    const ruby = document.getElementById(target);
    if (ruby === null) throw new Error(`${target} が、本文に無い`);
    const reading = ruby.querySelector('rt');
    const marker = ruby.querySelector('rp, rt');
    const first = ruby.firstChild;
    if (reading === null || marker === null || first === null)
      throw new Error(`${target} に、親文字か rt が無い`);
    const toBox = (rect: DOMRect): Box => ({
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
    });
    // 親文字は、ruby の先頭から、最初の rp（または rt）の前まで
    const base = document.createRange();
    base.setStartBefore(first);
    base.setEndBefore(marker);
    return {
      base: toBox(base.getBoundingClientRect()),
      reading: toBox(reading.getBoundingClientRect()),
      readingDisplay: getComputedStyle(reading).display,
    };
  }, id);
}

/** 表示中の本文の、2桁の数字だけを入れた要素（`<span id>`）の測定。 */
export async function measureDigits(page: Page, id: string): Promise<DigitsMeasure> {
  const frame = await bodyFrame(page);
  return frame.evaluate((target) => {
    const element = document.getElementById(target);
    if (element === null) throw new Error(`${target} が、本文に無い`);
    const text = element.firstChild;
    if (text?.nodeType !== Node.TEXT_NODE) throw new Error(`${target} の先頭が、テキストでない`);
    const node = text as Text;
    if (node.length !== 2) throw new Error(`${target} が、2桁でない：${node.data}`);
    const boxOf = (start: number, end: number): Box => {
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      const rect = range.getBoundingClientRect();
      return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
    };
    return { first: boxOf(0, 1), second: boxOf(1, 2) };
  }, id);
}

const centerX = (box: Box): number => (box.left + box.right) / 2;

/**
 * ルビが、縦書きの配置になっている：rt の中心が、親文字の中心より、誤差を超えて右にあり、親文字と同じ高さの範囲にある。
 * 問題があれば、その説明を並べて返す（無ければ空）。
 */
export function rubyProblems(measure: RubyMeasure, label: string): string[] {
  const problems: string[] = [];
  const { base, reading } = measure;
  if (measure.readingDisplay !== 'ruby-text')
    problems.push(`${label}：rt の display が ruby-text でない（${measure.readingDisplay}）`);
  if (!(reading.right > reading.left && reading.bottom > reading.top))
    problems.push(`${label}：rt の矩形が空`);
  if (centerX(reading) - centerX(base) <= TOLERANCE_PX)
    problems.push(
      `${label}：rt の中心（${String(centerX(reading))}）が、親文字の中心（${String(centerX(base))}）より右にない`,
    );
  if (reading.top >= base.bottom || reading.bottom <= base.top)
    problems.push(`${label}：rt が、親文字と同じ高さの範囲にない`);
  return problems;
}

/** 2桁の数字が、横に並んでいる（縦中横。2桁目が1桁目の右で、上端がそろう）。 */
export function sideBySideProblems(measure: DigitsMeasure, label: string): string[] {
  const problems: string[] = [];
  if (measure.second.left < measure.first.right - TOLERANCE_PX)
    problems.push(`${label}：2桁目が、1桁目の右にない`);
  if (Math.abs(measure.second.top - measure.first.top) > TOLERANCE_PX)
    problems.push(`${label}：2つの数字の上端がそろわない`);
  return problems;
}

/** 2桁の数字が、縦に並んでいる（縦中横にしない数字。2桁目が1桁目の下で、左端がそろう）。 */
export function stackedProblems(measure: DigitsMeasure, label: string): string[] {
  const problems: string[] = [];
  if (measure.second.top < measure.first.bottom - TOLERANCE_PX)
    problems.push(`${label}：2桁目が、1桁目の下にない`);
  if (Math.abs(measure.second.left - measure.first.left) > TOLERANCE_PX)
    problems.push(`${label}：2つの数字の左端がそろわない`);
  return problems;
}
