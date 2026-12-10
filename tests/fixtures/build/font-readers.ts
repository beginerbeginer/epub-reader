import { createHash } from 'node:crypto';

// 試験用のフォント（font.ts が書く TrueType）を読む、独立した読み手（docs/05 §3.2）。
//
// font.ts の書き手と、同じ部品を使わない。書き手の取り違え（表の長さ、並び、チェックサム、文字と字形の対応）を、
// 別の手順で読んで見つけるための部品なので、書き手が使う定数や関数を import しない。
//
// あえてやらなかったこと：
// - フォント一般を読めるようにしない。読むのは、font.ts が書く形（TrueType の輪郭、cmap の形式4、
//   短い形式の loca）だけ。ほかの形に出会ったら、黙って読み飛ばさず、例外にする。
// - 字形の輪郭の点まで読まない。字形の大きさ（外枠）と送り幅だけを確かめる。描かれる形は、実ブラウザの
//   試験（M1-05c）が、描画の幅で確かめる。

/** 表の1項目（表ディレクトリの1行と、その中身）。 */
export interface ReadFontTable {
  readonly tag: string;
  readonly checksum: number;
  readonly offset: number;
  readonly length: number;
  /** パディングを含まない、表の中身。 */
  readonly data: Buffer;
}

export interface ReadFontHeader {
  readonly sfntVersion: number;
  readonly numTables: number;
  readonly searchRange: number;
  readonly entrySelector: number;
  readonly rangeShift: number;
}

export interface ReadGlyphBox {
  readonly xMin: number;
  readonly yMin: number;
  readonly xMax: number;
  readonly yMax: number;
}

export interface ReadFont {
  readonly header: ReadFontHeader;
  /** 表ディレクトリの順。 */
  readonly tables: readonly ReadFontTable[];
  readonly fileLength: number;
  /** ファイル全体の32ビット語の和（head の checkSumAdjustment を含む）。正しければ 0xB1B0AFBA。 */
  readonly wholeFileSum: number;
  readonly head: {
    readonly checkSumAdjustment: number;
    readonly magicNumber: number;
    readonly flags: number;
    readonly unitsPerEm: number;
    readonly created: bigint;
    readonly modified: bigint;
    readonly box: ReadGlyphBox;
    readonly indexToLocFormat: number;
  };
  readonly hhea: {
    readonly ascender: number;
    readonly descender: number;
    readonly advanceWidthMax: number;
    readonly numberOfHMetrics: number;
  };
  readonly numGlyphs: number;
  /** 字形ごとの送り幅（フォント単位）。 */
  readonly advances: readonly number[];
  /** 字形ごとの左の余白（hmtx）。 */
  readonly leftSideBearings: readonly number[];
  /** 文字（コードポイント）→ 字形番号。cmap の形式4。 */
  readonly cmap: ReadonlyMap<number, number>;
  readonly cmapSegmentCount: number;
  /** 名前ID → 文字列（Windows・Unicode BMP・英語（米国））。 */
  readonly names: ReadonlyMap<number, string>;
  /** 字形ごとの外枠。輪郭のない字形（空白）は undefined。 */
  readonly glyphBoxes: readonly (ReadGlyphBox | undefined)[];
  /** 字形ごとの輪郭の数（輪郭のない字形は 0）。 */
  readonly contourCounts: readonly number[];
  /** 字形ごとの点の数（輪郭のない字形は 0）。 */
  readonly pointCounts: readonly number[];
  readonly os2: {
    readonly version: number;
    readonly firstCharIndex: number;
    readonly lastCharIndex: number;
    readonly weightClass: number;
  };
  readonly postFormat: number;
}

function fail(message: string): never {
  throw new Error(`フォントを読めない：${message}`);
}

/** 32ビット語の和（4バイトに満たない末尾は、0で埋めて足す）。 */
export function sumOfWords(bytes: Uint8Array): number {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let sum = 0;
  for (let offset = 0; offset < buffer.length; offset += 4) {
    let word = 0;
    for (let index = 0; index < 4; index += 1) {
      word = word * 256 + (buffer[offset + index] ?? 0);
    }
    sum = (sum + word) % 2 ** 32;
  }
  return sum;
}

function requireTable(tables: readonly ReadFontTable[], tag: string): ReadFontTable {
  const table = tables.find((candidate) => candidate.tag === tag);
  if (table === undefined) {
    return fail(`${tag} の表がない`);
  }
  return table;
}

function readUtf16Be(data: Buffer): string {
  if (data.length % 2 !== 0) {
    return fail('UTF-16BE の文字列の長さが奇数');
  }
  let text = '';
  for (let offset = 0; offset < data.length; offset += 2) {
    text += String.fromCharCode(data.readUInt16BE(offset));
  }
  return text;
}

/** TrueType フォント（font.ts が書く形）を読む。形が違えば、例外にする。 */
export function readFont(input: Uint8Array): ReadFont {
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (bytes.length < 12) {
    return fail('12バイトより短い');
  }
  const header: ReadFontHeader = {
    sfntVersion: bytes.readUInt32BE(0),
    numTables: bytes.readUInt16BE(4),
    searchRange: bytes.readUInt16BE(6),
    entrySelector: bytes.readUInt16BE(8),
    rangeShift: bytes.readUInt16BE(10),
  };
  if (header.sfntVersion !== 0x00010000) {
    return fail(`sfnt の版が 0x00010000 でない（0x${header.sfntVersion.toString(16)}）`);
  }
  const directoryEnd = 12 + 16 * header.numTables;
  if (bytes.length < directoryEnd) {
    return fail('表ディレクトリがファイルより長い');
  }
  const tables: ReadFontTable[] = [];
  for (let index = 0; index < header.numTables; index += 1) {
    const entry = 12 + 16 * index;
    const offset = bytes.readUInt32BE(entry + 8);
    const length = bytes.readUInt32BE(entry + 12);
    if (offset + length > bytes.length) {
      return fail(`${bytes.toString('latin1', entry, entry + 4)} の表がファイルの外に出ている`);
    }
    tables.push({
      tag: bytes.toString('latin1', entry, entry + 4),
      checksum: bytes.readUInt32BE(entry + 4),
      offset,
      length,
      data: bytes.subarray(offset, offset + length),
    });
  }

  const headTable = requireTable(tables, 'head').data;
  const hheaTable = requireTable(tables, 'hhea').data;
  const maxpTable = requireTable(tables, 'maxp').data;
  const hmtxTable = requireTable(tables, 'hmtx').data;
  const locaTable = requireTable(tables, 'loca').data;
  const glyfTable = requireTable(tables, 'glyf').data;
  const cmapTable = requireTable(tables, 'cmap').data;
  const nameTable = requireTable(tables, 'name').data;
  const os2Table = requireTable(tables, 'OS/2').data;
  const postTable = requireTable(tables, 'post').data;

  const head = {
    checkSumAdjustment: headTable.readUInt32BE(8),
    magicNumber: headTable.readUInt32BE(12),
    flags: headTable.readUInt16BE(16),
    unitsPerEm: headTable.readUInt16BE(18),
    created: headTable.readBigUInt64BE(20),
    modified: headTable.readBigUInt64BE(28),
    box: {
      xMin: headTable.readInt16BE(36),
      yMin: headTable.readInt16BE(38),
      xMax: headTable.readInt16BE(40),
      yMax: headTable.readInt16BE(42),
    },
    indexToLocFormat: headTable.readInt16BE(50),
  };
  if (head.indexToLocFormat !== 0) {
    return fail('loca は、短い形式（indexToLocFormat 0）だけを読む');
  }

  const hhea = {
    ascender: hheaTable.readInt16BE(4),
    descender: hheaTable.readInt16BE(6),
    advanceWidthMax: hheaTable.readUInt16BE(10),
    numberOfHMetrics: hheaTable.readUInt16BE(34),
  };

  const numGlyphs = maxpTable.readUInt16BE(4);
  if (hhea.numberOfHMetrics !== numGlyphs) {
    return fail('numberOfHMetrics が字形の数と違う（送り幅だけの省略形は読まない）');
  }
  if (hmtxTable.length !== 4 * numGlyphs) {
    return fail(`hmtx の長さが ${String(4 * numGlyphs)} でない（${String(hmtxTable.length)}）`);
  }
  const advances: number[] = [];
  const leftSideBearings: number[] = [];
  for (let glyph = 0; glyph < numGlyphs; glyph += 1) {
    advances.push(hmtxTable.readUInt16BE(4 * glyph));
    leftSideBearings.push(hmtxTable.readInt16BE(4 * glyph + 2));
  }

  if (locaTable.length !== 2 * (numGlyphs + 1)) {
    return fail(
      `loca の長さが ${String(2 * (numGlyphs + 1))} でない（${String(locaTable.length)}）`,
    );
  }
  const glyphBoxes: (ReadGlyphBox | undefined)[] = [];
  const contourCounts: number[] = [];
  const pointCounts: number[] = [];
  for (let glyph = 0; glyph < numGlyphs; glyph += 1) {
    const start = 2 * locaTable.readUInt16BE(2 * glyph);
    const end = 2 * locaTable.readUInt16BE(2 * glyph + 2);
    if (end < start || end > glyfTable.length) {
      return fail(`字形 ${String(glyph)} の範囲が逆、または glyf の外に出ている`);
    }
    if (end === start) {
      glyphBoxes.push(undefined);
      contourCounts.push(0);
      pointCounts.push(0);
      continue;
    }
    const contours = glyfTable.readInt16BE(start);
    if (contours < 0) {
      return fail(`字形 ${String(glyph)} は複合字形（読まない）`);
    }
    // 輪郭が 0 個なら、最後の輪郭の終わりの点が、字形のデータの中にない。点の数を、でたらめに読まない
    if (contours === 0) {
      return fail(`字形 ${String(glyph)} は、データがあるのに輪郭が 0 個（読まない）`);
    }
    glyphBoxes.push({
      xMin: glyfTable.readInt16BE(start + 2),
      yMin: glyfTable.readInt16BE(start + 4),
      xMax: glyfTable.readInt16BE(start + 6),
      yMax: glyfTable.readInt16BE(start + 8),
    });
    contourCounts.push(contours);
    const lastEndPoint = glyfTable.readUInt16BE(start + 10 + 2 * (contours - 1));
    pointCounts.push(lastEndPoint + 1);
  }

  const cmap = new Map<number, number>();
  if (cmapTable.readUInt16BE(0) !== 0 || cmapTable.readUInt16BE(2) !== 1) {
    return fail('cmap は、版 0・符号化レコード 1 件だけを読む');
  }
  if (cmapTable.readUInt16BE(4) !== 3 || cmapTable.readUInt16BE(6) !== 1) {
    return fail('cmap のレコードは、Windows・Unicode BMP（3, 1）だけを読む');
  }
  const subtable = cmapTable.subarray(cmapTable.readUInt32BE(8));
  if (subtable.readUInt16BE(0) !== 4) {
    return fail('cmap の形式は 4 だけを読む');
  }
  const segmentCount = subtable.readUInt16BE(6) / 2;
  const endCodes = 14;
  const startCodes = endCodes + 2 * segmentCount + 2;
  const idDeltas = startCodes + 2 * segmentCount;
  const idRangeOffsets = idDeltas + 2 * segmentCount;
  for (let segment = 0; segment < segmentCount; segment += 1) {
    const end = subtable.readUInt16BE(endCodes + 2 * segment);
    const start = subtable.readUInt16BE(startCodes + 2 * segment);
    const delta = subtable.readUInt16BE(idDeltas + 2 * segment);
    const rangeOffset = subtable.readUInt16BE(idRangeOffsets + 2 * segment);
    if (rangeOffset !== 0) {
      return fail('cmap の idRangeOffset は 0 だけを読む');
    }
    if (start === 0xffff) continue; // 最後の印の区間
    for (let code = start; code <= end; code += 1) {
      cmap.set(code, (code + delta) % 0x10000);
    }
  }

  const names = new Map<number, string>();
  const nameCount = nameTable.readUInt16BE(2);
  const stringOffset = nameTable.readUInt16BE(4);
  for (let index = 0; index < nameCount; index += 1) {
    const record = 6 + 12 * index;
    const platform = nameTable.readUInt16BE(record);
    const encoding = nameTable.readUInt16BE(record + 2);
    const language = nameTable.readUInt16BE(record + 4);
    if (platform !== 3 || encoding !== 1 || language !== 0x0409) {
      return fail('name のレコードは、Windows・Unicode BMP・英語（米国）だけを読む');
    }
    const nameId = nameTable.readUInt16BE(record + 6);
    const length = nameTable.readUInt16BE(record + 8);
    const offset = stringOffset + nameTable.readUInt16BE(record + 10);
    names.set(nameId, readUtf16Be(nameTable.subarray(offset, offset + length)));
  }

  return {
    header,
    tables,
    fileLength: bytes.length,
    wholeFileSum: sumOfWords(bytes),
    head,
    hhea,
    numGlyphs,
    advances,
    leftSideBearings,
    cmap,
    cmapSegmentCount: segmentCount,
    names,
    glyphBoxes,
    contourCounts,
    pointCounts,
    os2: {
      version: os2Table.readUInt16BE(0),
      firstCharIndex: os2Table.readUInt16BE(64),
      lastCharIndex: os2Table.readUInt16BE(66),
      weightClass: os2Table.readUInt16BE(4),
    },
    postFormat: postTable.readUInt32BE(0),
  };
}

/** 文字列を、フォントの送り幅で並べたときの幅（フォント単位）。フォントにない文字は例外にする。 */
export function textAdvance(font: ReadFont, text: string): number {
  let total = 0;
  for (const character of text) {
    const glyph = font.cmap.get(character.codePointAt(0) ?? -1);
    if (glyph === undefined) {
      return fail(`${JSON.stringify(character)} の字形がない`);
    }
    total += font.advances[glyph] ?? fail(`字形 ${String(glyph)} の送り幅がない`);
  }
  return total;
}

/** IDPF の難読化（http://www.idpf.org/2008/embedding）で XOR する長さ。 */
const IDPF_LENGTH = 1040;

/**
 * IDPF の難読化を、元に戻す（EPUB 3 の OCF「Font obfuscation」）。鍵は、パッケージ文書の一意な識別子から、
 * 空白（U+0020、U+0009、U+000D、U+000A）を除いた文字列（UTF-8）の SHA-1（20バイト）。先頭の1040バイトを、
 * この鍵のバイトを繰り返しながら XOR する。XOR は、掛け直すと元に戻る。
 */
export function deobfuscateIdpf(obfuscated: Uint8Array, identifier: string): Buffer {
  const key = createHash('sha1')
    .update(identifier.replace(/[ \t\r\n]/g, ''), 'utf8')
    .digest();
  const output = Buffer.from(obfuscated);
  const length = Math.min(IDPF_LENGTH, output.length);
  for (let index = 0; index < length; index += 1) {
    output[index] = (output[index] ?? 0) ^ (key[index % key.length] ?? 0);
  }
  return output;
}
