// WCAG 2.2 の、相対輝度とコントラスト比（達成基準 1.4.3。UI設計書§4.1 の比の計算式）。
// 色の値の「正」は設計書で、ここは、CSS に書いた値が、必要な比を満たすかを、試験で確かめる道具。
//
// あえてやらなかったこと：
// - `culori` などの色の依存を入れること。計算は、10行ほどで書け、式が WCAG の文書と1対1で読める。
// - 透明（アルファ）を扱うこと。アプリの色の変数は、すべて不透明な `#RRGGBB`。半透明の色は、背景との合成が要り、
//   「実効背景」を決める話になる（それは、実際の表示を測る UI の試験〔axe〕が受け持つ）。

export type Rgb = readonly [number, number, number];

const HEX_PATTERN = /^#([0-9a-f]{6})$/i;

// 1バイトを取り出すための、ビットのずらし幅と、マスク。
const BITS_PER_BYTE = 8;
const BYTE_MASK = 0xff;
const MAX_CHANNEL = 255;

/** `#RRGGBB`（大文字でも小文字でも）を、0〜255 の3つの数に直す。 */
export function parseHex(hex: string): Rgb {
  const digits = HEX_PATTERN.exec(hex)?.[1];
  if (digits === undefined) {
    throw new Error(`#RRGGBB の形ではありません: ${hex}`);
  }
  const value = Number.parseInt(digits, 16);
  return [
    (value >> (BITS_PER_BYTE * 2)) & BYTE_MASK,
    (value >> BITS_PER_BYTE) & BYTE_MASK,
    value & BYTE_MASK,
  ];
}

/** ブラウザの計算済みスタイルが返す形（`rgb(31, 35, 40)`）。 */
export function toCssRgb(hex: string): string {
  const [red, green, blue] = parseHex(hex);
  return `rgb(${red.toString()}, ${green.toString()}, ${blue.toString()})`;
}

// sRGB の閾値は、0.04045（WCAG 2.2）。0.03928 と書く古い資料もあるが、8ビットの値では、結果が変わらない。
const LINEAR_THRESHOLD = 0.04045;
const LINEAR_DIVISOR = 12.92;
const GAMMA_OFFSET = 0.055;
const GAMMA_DIVISOR = 1.055;
const GAMMA_EXPONENT = 2.4;

function linearChannel(value: number): number {
  const scaled = value / MAX_CHANNEL;
  return scaled <= LINEAR_THRESHOLD
    ? scaled / LINEAR_DIVISOR
    : ((scaled + GAMMA_OFFSET) / GAMMA_DIVISOR) ** GAMMA_EXPONENT;
}

const RED_WEIGHT = 0.2126;
const GREEN_WEIGHT = 0.7152;
const BLUE_WEIGHT = 0.0722;

/** 相対輝度（0 が黒、1 が白）。 */
export function relativeLuminance(hex: string): number {
  const [red, green, blue] = parseHex(hex);
  return (
    RED_WEIGHT * linearChannel(red) +
    GREEN_WEIGHT * linearChannel(green) +
    BLUE_WEIGHT * linearChannel(blue)
  );
}

const FLARE = 0.05;

/** コントラスト比（1〜21）。2色の順番は、問わない。 */
export function contrastRatio(a: string, b: string): number {
  const luminanceA = relativeLuminance(a);
  const luminanceB = relativeLuminance(b);
  const lighter = Math.max(luminanceA, luminanceB);
  const darker = Math.min(luminanceA, luminanceB);
  return (lighter + FLARE) / (darker + FLARE);
}
