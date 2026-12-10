import { createHash } from 'node:crypto';
import { escapeXml } from './epub.ts';

// 試験用フォントの書き手（TrueType）と、IDPF 方式のフォント難読化（docs/05 §3.5）。F-09 が使う。
//
// 字形は、四角い箱だけ。送り幅を字形ごとに自由に決められるので、「このフォントで描かれた」ことを、
// 描画された文字列の幅だけで判定できる（ふつうの書体では、字の幅が、フォントの違いのほかにも、
// 文字の組み合わせで変わる）。送り幅を、ふつうの書体とは大きく違う値（1字が 1〜2em など）にすれば、
// 取り違えようがない。
//
// あえてやらなかったこと：
// - 実在のフォント（OFL などのライセンスつきのもの）を、リポジトリに入れない。著作物とライセンスつきの
//   ファイルを入れない決まり（CLAUDE.md 12）と、生成を決定的にする決まり（docs/05 §3.2）による。
// - フォントの作成に、ライブラリ（opentype.js、fonttools など）を使わない。ZIP・PNG と同じく、
//   書いたバイト列を、別の読み手（font-readers.ts）と実ブラウザで確かめる。依存を足さず、日時などを
//   固定できる。
// - 日時（head の created・modified）を、今の時刻にしない。0 に固定する。生成のたびにバイト列が変わる。
// - 輪郭を曲線にしたり、ヒンティングの命令を書いたりしない。箱の4点だけ。確かめたいのは幅で、形ではない。
// - 複合字形、横書き以外の表（vhea・vmtx）、GSUB・GPOS、kern などを書かない。字の幅が、字形の組み合わせで
//   変わってしまう（カーニングなど）と、幅から「どのフォントか」を判定できなくなる。
// - 短い形式でない loca（indexToLocFormat 1）は書かない。字形は 1000 個までに絞り、字形の並びを、短い形式で
//   書ける大きさに収める。

export interface FontGlyph {
  /** この字形に対応する、基本多言語面の1文字。空白（trim で空になる文字）は、輪郭のない字形になる。 */
  readonly char: string;
  /** 送り幅（フォント単位）。1〜65535 の整数。 */
  readonly advance: number;
}

export interface FontSpec {
  /** ファミリー名（CSS の font-family に書く名前）。英字で始まる、英数字と空白の32文字以内。 */
  readonly familyName: string;
  /** 1emの大きさ（フォント単位）。16〜16384 の整数。 */
  readonly unitsPerEm: number;
  /** .notdef（字形番号 0）の送り幅。 */
  readonly notdefAdvance: number;
  /** 字形番号 1 から、この順に並べる。 */
  readonly glyphs: readonly FontGlyph[];
}

/** 字形の箱の高さ（1emに対する比）と、上下の高さ。 */
const BOX_HEIGHT = 0.7;
const ASCENDER = 0.8;
const DESCENDER = 0.2;
/** 箱の左右の余白（送り幅に対する比）。 */
const SIDE_BEARING = 0.1;

const SFNT_VERSION = 0x00010000;
const HEAD_MAGIC = 0x5f0f3cf5;
/** ファイル全体の32ビット語の和が、head の checkSumAdjustment を含めて、この値になる。 */
const CHECKSUM_TARGET = 0xb1b0afba;
/**
 * 送り幅の上限。字形の外枠（送り幅から左右の余白を引いた値）と、OS/2 の平均の幅は、16ビットの符号つき整数で
 * 書く。hmtx の送り幅は 65535 まで書けるが、外枠が書けなくなる。
 */
const MAX_ADVANCE = 0x7fff;
/**
 * 字形の数の上限（.notdef を含めない）。loca は短い形式（位置の半分を16ビットで書く）なので、字形（34 バイト）
 * の並びが 131070 バイトに収まる 3855 個までしか書けない。使い道（F-09 は 27 個）には十分な、切りのよい値にする。
 */
const MAX_GLYPHS = 1000;
const WINDOWS_PLATFORM = 3;
const UNICODE_BMP_ENCODING = 1;
const ENGLISH_US = 0x0409;
const FAMILY_NAME = /^[A-Za-z][A-Za-z0-9 ]{0,31}$/;

/** IDPF のフォント難読化の方式（EPUB 3 の OCF）。encryption.xml の Algorithm に書く。 */
export const IDPF_OBFUSCATION_ALGORITHM = 'http://www.idpf.org/2008/embedding';
/** 難読化で XOR する、先頭のバイト数。 */
export const IDPF_OBFUSCATED_BYTES = 1040;

interface Outline {
  readonly xMin: number;
  readonly xMax: number;
}

interface PlacedGlyph {
  readonly advance: number;
  /** 輪郭がなければ undefined。 */
  readonly outline: Outline | undefined;
  /** cmap に載せる文字（.notdef は載せない）。 */
  readonly codePoint: number | undefined;
}

function checkSpec(spec: FontSpec): void {
  if (!FAMILY_NAME.test(spec.familyName)) {
    throw new RangeError(
      `ファミリーの名前 ${JSON.stringify(spec.familyName)} は、英字で始まる、英数字と空白の32文字以内でなければならない`,
    );
  }
  if (!Number.isInteger(spec.unitsPerEm) || spec.unitsPerEm < 16 || spec.unitsPerEm > 16384) {
    throw new RangeError(
      `単位（unitsPerEm）は16〜16384の整数でなければならない：${String(spec.unitsPerEm)}`,
    );
  }
  const checkAdvance = (advance: number, what: string): void => {
    if (!Number.isInteger(advance) || advance < 1 || advance > MAX_ADVANCE) {
      throw new RangeError(
        `${what}送り幅は1〜${String(MAX_ADVANCE)}の整数でなければならない：${String(advance)}`,
      );
    }
  };
  checkAdvance(spec.notdefAdvance, '.notdef の');
  if (spec.glyphs.length === 0) {
    throw new RangeError('字形が1つもない');
  }
  if (spec.glyphs.length > MAX_GLYPHS) {
    throw new RangeError(
      `字形が多すぎる（${String(MAX_GLYPHS)}個まで）：${String(spec.glyphs.length)}`,
    );
  }
  const seen = new Set<number>();
  for (const glyph of spec.glyphs) {
    const characters = Array.from(glyph.char);
    if (characters.length !== 1) {
      throw new RangeError(`字形の文字は1文字でなければならない：${JSON.stringify(glyph.char)}`);
    }
    const codePoint = glyph.char.codePointAt(0) ?? 0;
    // U+FFFF は、cmap の最後の印（区間の終わり）に使う
    if (codePoint > 0xfffe || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
      throw new RangeError(
        `字形の文字は、基本多言語面の文字（サロゲートと U+FFFF を除く）でなければならない：${JSON.stringify(glyph.char)}`,
      );
    }
    if (seen.has(codePoint)) {
      throw new RangeError(`字形の文字が重なっている：${JSON.stringify(glyph.char)}`);
    }
    seen.add(codePoint);
    checkAdvance(glyph.advance, `${JSON.stringify(glyph.char)} の`);
  }
}

function placeGlyphs(spec: FontSpec): PlacedGlyph[] {
  const outlineOf = (advance: number): Outline => {
    const inset = Math.round(advance * SIDE_BEARING);
    return { xMin: inset, xMax: advance - inset };
  };
  return [
    { advance: spec.notdefAdvance, outline: outlineOf(spec.notdefAdvance), codePoint: undefined },
    ...spec.glyphs.map((glyph) => ({
      advance: glyph.advance,
      outline: glyph.char.trim() === '' ? undefined : outlineOf(glyph.advance),
      codePoint: glyph.char.codePointAt(0),
    })),
  ];
}

/** 32ビット語の和（4バイトに満たない末尾は、0で埋めて数える）。 */
function checksum(bytes: Buffer): number {
  let sum = 0;
  for (let offset = 0; offset < bytes.length; offset += 4) {
    const word = Buffer.alloc(4);
    bytes.copy(word, 0, offset, Math.min(offset + 4, bytes.length));
    sum = (sum + word.readUInt32BE(0)) % 2 ** 32;
  }
  return sum;
}

function padTo4(bytes: Buffer): Buffer {
  const padding = (4 - (bytes.length % 4)) % 4;
  return padding === 0 ? bytes : Buffer.concat([bytes, Buffer.alloc(padding)]);
}

/** 箱1つ（点4つ、輪郭1つ）の字形データ。点は、左下から時計回り。座標は、直前の点からの差で書く。 */
function boxGlyph(outline: Outline, top: number): Buffer {
  const data = Buffer.alloc(34);
  data.writeInt16BE(1, 0); // numberOfContours
  data.writeInt16BE(outline.xMin, 2);
  data.writeInt16BE(0, 4);
  data.writeInt16BE(outline.xMax, 6);
  data.writeInt16BE(top, 8);
  data.writeUInt16BE(3, 10); // endPtsOfContours[0]
  data.writeUInt16BE(0, 12); // instructionLength
  data.fill(0x01, 14, 18); // 4点とも、曲線の上の点（座標は、2バイトで書く）
  const xDeltas = [outline.xMin, 0, outline.xMax - outline.xMin, 0];
  const yDeltas = [0, top, 0, -top];
  xDeltas.forEach((delta, index) => data.writeInt16BE(delta, 18 + 2 * index));
  yDeltas.forEach((delta, index) => data.writeInt16BE(delta, 26 + 2 * index));
  return data;
}

function headTable(spec: FontSpec, glyphs: readonly PlacedGlyph[], top: number): Buffer {
  const outlines = glyphs.flatMap((glyph) => (glyph.outline === undefined ? [] : [glyph.outline]));
  const data = Buffer.alloc(54);
  data.writeUInt32BE(SFNT_VERSION, 0); // 表の版 1.0
  data.writeUInt32BE(0x00010000, 4); // fontRevision
  data.writeUInt32BE(0, 8); // checkSumAdjustment（あとで入れる）
  data.writeUInt32BE(HEAD_MAGIC, 12);
  data.writeUInt16BE(0x0003, 16); // flags：基準線が y=0、左の余白の点が x=0
  data.writeUInt16BE(spec.unitsPerEm, 18);
  // created・modified（8バイトずつ）は 0 のまま
  data.writeInt16BE(Math.min(...outlines.map((outline) => outline.xMin)), 36);
  data.writeInt16BE(0, 38);
  data.writeInt16BE(Math.max(...outlines.map((outline) => outline.xMax)), 40);
  data.writeInt16BE(top, 42);
  data.writeUInt16BE(0, 44); // macStyle
  data.writeUInt16BE(8, 46); // lowestRecPPEM
  data.writeInt16BE(2, 48); // fontDirectionHint
  data.writeInt16BE(0, 50); // indexToLocFormat：短い形式
  data.writeInt16BE(0, 52); // glyphDataFormat
  return data;
}

function hheaTable(spec: FontSpec, glyphs: readonly PlacedGlyph[]): Buffer {
  const outlined = glyphs.flatMap((glyph) =>
    glyph.outline === undefined ? [] : [{ advance: glyph.advance, outline: glyph.outline }],
  );
  const data = Buffer.alloc(36);
  data.writeUInt32BE(SFNT_VERSION, 0);
  data.writeInt16BE(Math.round(spec.unitsPerEm * ASCENDER), 4);
  data.writeInt16BE(-Math.round(spec.unitsPerEm * DESCENDER), 6);
  data.writeInt16BE(0, 8); // lineGap
  data.writeUInt16BE(Math.max(...glyphs.map((glyph) => glyph.advance)), 10);
  data.writeInt16BE(Math.min(...outlined.map((item) => item.outline.xMin)), 12);
  data.writeInt16BE(Math.min(...outlined.map((item) => item.advance - item.outline.xMax)), 14);
  data.writeInt16BE(Math.max(...outlined.map((item) => item.outline.xMax)), 16);
  data.writeInt16BE(1, 18); // caretSlopeRise
  data.writeInt16BE(0, 20); // caretSlopeRun
  // caretOffset、reserved、metricDataFormat は 0 のまま
  data.writeUInt16BE(glyphs.length, 34); // numberOfHMetrics
  return data;
}

function maxpTable(glyphs: readonly PlacedGlyph[]): Buffer {
  const data = Buffer.alloc(32);
  data.writeUInt32BE(SFNT_VERSION, 0);
  data.writeUInt16BE(glyphs.length, 4);
  data.writeUInt16BE(4, 6); // maxPoints
  data.writeUInt16BE(1, 8); // maxContours
  data.writeUInt16BE(2, 14); // maxZones
  return data;
}

function hmtxTable(glyphs: readonly PlacedGlyph[]): Buffer {
  const data = Buffer.alloc(4 * glyphs.length);
  glyphs.forEach((glyph, index) => {
    data.writeUInt16BE(glyph.advance, 4 * index);
    data.writeInt16BE(glyph.outline?.xMin ?? 0, 4 * index + 2);
  });
  return data;
}

/** 字形データの並びと、短い形式の loca。 */
function glyfAndLoca(glyphs: readonly PlacedGlyph[], top: number): { glyf: Buffer; loca: Buffer } {
  const pieces = glyphs.map((glyph) =>
    glyph.outline === undefined ? Buffer.alloc(0) : boxGlyph(glyph.outline, top),
  );
  const loca = Buffer.alloc(2 * (glyphs.length + 1));
  let offset = 0;
  pieces.forEach((piece, index) => {
    loca.writeUInt16BE(offset / 2, 2 * index);
    offset += piece.length;
  });
  loca.writeUInt16BE(offset / 2, 2 * glyphs.length);
  return { glyf: Buffer.concat(pieces), loca };
}

/** cmap の形式4。文字ごとに区間を1つ作り、最後に 0xFFFF の印を置く。 */
function cmapTable(glyphs: readonly PlacedGlyph[]): Buffer {
  const mapped = glyphs
    .flatMap((glyph, glyphId) =>
      glyph.codePoint === undefined ? [] : [{ code: glyph.codePoint, glyphId }],
    )
    .sort((left, right) => left.code - right.code);
  const segments = [
    ...mapped.map(({ code, glyphId }) => ({
      start: code,
      end: code,
      delta: (glyphId - code) & 0xffff,
    })),
    { start: 0xffff, end: 0xffff, delta: 1 },
  ];
  const count = segments.length;
  const selector = Math.floor(Math.log2(count));
  const searchRange = 2 * 2 ** selector;
  const subtable = Buffer.alloc(16 + 8 * count);
  subtable.writeUInt16BE(4, 0); // format
  subtable.writeUInt16BE(subtable.length, 2);
  subtable.writeUInt16BE(0, 4); // language
  subtable.writeUInt16BE(2 * count, 6);
  subtable.writeUInt16BE(searchRange, 8);
  subtable.writeUInt16BE(selector, 10);
  subtable.writeUInt16BE(2 * count - searchRange, 12);
  segments.forEach((segment, index) => {
    subtable.writeUInt16BE(segment.end, 14 + 2 * index);
    subtable.writeUInt16BE(segment.start, 16 + 2 * count + 2 * index);
    subtable.writeUInt16BE(segment.delta, 16 + 4 * count + 2 * index);
    // idRangeOffset は 0 のまま
  });
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0); // version
  header.writeUInt16BE(1, 2); // numTables
  header.writeUInt16BE(WINDOWS_PLATFORM, 4);
  header.writeUInt16BE(UNICODE_BMP_ENCODING, 6);
  header.writeUInt32BE(12, 8);
  return Buffer.concat([header, subtable]);
}

function nameTable(spec: FontSpec): Buffer {
  const family = spec.familyName;
  const strings = [
    family,
    'Regular',
    `${family};1.000`,
    family,
    'Version 1.000',
    `${family.replaceAll(' ', '')}-Regular`,
  ].map((text) => {
    const encoded = Buffer.alloc(2 * text.length);
    for (let index = 0; index < text.length; index += 1) {
      encoded.writeUInt16BE(text.charCodeAt(index), 2 * index);
    }
    return encoded;
  });
  const header = Buffer.alloc(6 + 12 * strings.length);
  header.writeUInt16BE(0, 0); // format
  header.writeUInt16BE(strings.length, 2);
  header.writeUInt16BE(header.length, 4); // stringOffset
  let offset = 0;
  strings.forEach((encoded, index) => {
    const record = 6 + 12 * index;
    header.writeUInt16BE(WINDOWS_PLATFORM, record);
    header.writeUInt16BE(UNICODE_BMP_ENCODING, record + 2);
    header.writeUInt16BE(ENGLISH_US, record + 4);
    header.writeUInt16BE(index + 1, record + 6); // 名前ID 1〜6
    header.writeUInt16BE(encoded.length, record + 8);
    header.writeUInt16BE(offset, record + 10);
    offset += encoded.length;
  });
  return Buffer.concat([header, ...strings]);
}

function os2Table(spec: FontSpec, glyphs: readonly PlacedGlyph[]): Buffer {
  const codes = glyphs.flatMap((glyph) => (glyph.codePoint === undefined ? [] : [glyph.codePoint]));
  const ascender = Math.round(spec.unitsPerEm * ASCENDER);
  const descender = Math.round(spec.unitsPerEm * DESCENDER);
  const data = Buffer.alloc(96);
  data.writeUInt16BE(4, 0); // 版
  data.writeInt16BE(
    Math.round(glyphs.reduce((total, glyph) => total + glyph.advance, 0) / glyphs.length),
    2,
  );
  data.writeUInt16BE(400, 4); // usWeightClass
  data.writeUInt16BE(5, 6); // usWidthClass
  // fsType（8）は 0：埋め込みの制限なし
  data.writeInt16BE(650, 10); // ySubscriptXSize
  data.writeInt16BE(600, 12);
  data.writeInt16BE(75, 16);
  data.writeInt16BE(650, 18); // ySuperscriptXSize
  data.writeInt16BE(600, 20);
  data.writeInt16BE(350, 24);
  data.writeInt16BE(50, 26); // yStrikeoutSize
  data.writeInt16BE(300, 28);
  // sFamilyClass（30）と panose（32〜41）は 0
  data.writeUInt32BE(1, 42); // ulUnicodeRange1：Basic Latin
  data.write('NONE', 58, 'latin1'); // achVendID
  data.writeUInt16BE(0x0040, 62); // fsSelection：REGULAR
  data.writeUInt16BE(Math.min(...codes), 64);
  data.writeUInt16BE(Math.max(...codes), 66);
  data.writeInt16BE(ascender, 68); // sTypoAscender
  data.writeInt16BE(-descender, 70);
  data.writeInt16BE(0, 72);
  data.writeUInt16BE(ascender, 74); // usWinAscent
  data.writeUInt16BE(descender, 76);
  data.writeUInt32BE(1, 78); // ulCodePageRange1：Latin 1
  data.writeInt16BE(Math.round(spec.unitsPerEm * 0.5), 86); // sxHeight
  data.writeInt16BE(Math.round(spec.unitsPerEm * BOX_HEIGHT), 88); // sCapHeight
  data.writeUInt16BE(0, 90); // usDefaultChar
  data.writeUInt16BE(0x20, 92); // usBreakChar
  data.writeUInt16BE(1, 94); // usMaxContext
  return data;
}

function postTable(): Buffer {
  const data = Buffer.alloc(32);
  data.writeUInt32BE(0x00030000, 0); // 形式3：字形の名前を持たない
  data.writeInt16BE(-100, 8); // underlinePosition
  data.writeInt16BE(50, 10); // underlineThickness
  return data;
}

/** 試験用の TrueType フォントを書く。同じ入力から、同じバイト列になる。 */
export function buildFont(spec: FontSpec): Buffer {
  checkSpec(spec);
  const glyphs = placeGlyphs(spec);
  const top = Math.round(spec.unitsPerEm * BOX_HEIGHT);
  const { glyf, loca } = glyfAndLoca(glyphs, top);

  const tables = new Map<string, Buffer>([
    ['OS/2', os2Table(spec, glyphs)],
    ['cmap', cmapTable(glyphs)],
    ['glyf', glyf],
    ['head', headTable(spec, glyphs, top)],
    ['hhea', hheaTable(spec, glyphs)],
    ['hmtx', hmtxTable(glyphs)],
    ['loca', loca],
    ['maxp', maxpTable(glyphs)],
    ['name', nameTable(spec)],
    ['post', postTable()],
  ]);
  // 表ディレクトリは、名前（ASCII）の昇順。大文字の OS/2 が、小文字の名前より先に来る
  const tags = [...tables.keys()].sort();

  const count = tags.length;
  const selector = Math.floor(Math.log2(count));
  const searchRange = 16 * 2 ** selector;
  const header = Buffer.alloc(12 + 16 * count);
  header.writeUInt32BE(SFNT_VERSION, 0);
  header.writeUInt16BE(count, 4);
  header.writeUInt16BE(searchRange, 6);
  header.writeUInt16BE(selector, 8);
  header.writeUInt16BE(16 * count - searchRange, 10);

  let offset = header.length;
  let headOffset = 0;
  const bodies: Buffer[] = [];
  tags.forEach((tag, index) => {
    const data = tables.get(tag) ?? Buffer.alloc(0);
    const record = 12 + 16 * index;
    header.write(tag, record, 'latin1');
    header.writeUInt32BE(checksum(data), record + 4);
    header.writeUInt32BE(offset, record + 8);
    header.writeUInt32BE(data.length, record + 12);
    if (tag === 'head') {
      headOffset = offset;
    }
    bodies.push(padTo4(data));
    offset += padTo4(data).length;
  });

  const file = Buffer.concat([header, ...bodies]);
  // 引き算が負になっても、>>> 0 で 32 ビットの符号なしに戻る
  file.writeUInt32BE((CHECKSUM_TARGET - checksum(file)) >>> 0, headOffset + 8);
  return file;
}

/**
 * IDPF の難読化（http://www.idpf.org/2008/embedding）。鍵は、パッケージ文書の一意な識別子から空白
 * （U+0020、U+0009、U+000D、U+000A）を除いた文字列（UTF-8）の SHA-1（20バイト）。先頭の1040バイトを、
 * この鍵のバイトを繰り返しながら XOR する。読む側は、同じ操作で元に戻す。元のデータは書き換えない。
 *
 * あえてやらなかったこと：Adobe の方式（http://ns.adobe.com/pdf/enc#RC）は書かない。保護の判定
 * （詳細設計§9.3）で、IDPF の難読化フォントだけが、保護ではないものとして扱われる。Adobe のほうは
 * F-11（拒否用の本）が、暗号化を装う形で、別に作る。
 */
export function obfuscateIdpf(font: Uint8Array, identifier: string): Buffer {
  const key = createHash('sha1')
    .update(identifier.replace(/[ \t\r\n]/g, ''), 'utf8')
    .digest();
  const output = Buffer.from(font);
  const length = Math.min(IDPF_OBFUSCATED_BYTES, output.length);
  for (let index = 0; index < length; index += 1) {
    output[index] = (output[index] ?? 0) ^ (key[index % key.length] ?? 0);
  }
  return output;
}

/**
 * META-INF/encryption.xml。難読化した資源ごとに EncryptedData を書く。場所は、EPUB コンテナの根
 * （ZIP の先頭）からの相対（`EPUB/fonts/f09.ttf` など）。
 */
export function encryptionXml(paths: readonly string[]): string {
  if (paths.length === 0) {
    throw new RangeError('難読化した資源が1つもない encryption.xml は、仕様に合わない');
  }
  const entries = paths.flatMap((path) => [
    '  <enc:EncryptedData>',
    `    <enc:EncryptionMethod Algorithm="${IDPF_OBFUSCATION_ALGORITHM}"/>`,
    '    <enc:CipherData>',
    `      <enc:CipherReference URI="${escapeXml(path)}"/>`,
    '    </enc:CipherData>',
    '  </enc:EncryptedData>',
  ]);
  return (
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">',
      ...entries,
      '</encryption>',
    ].join('\n') + '\n'
  );
}
