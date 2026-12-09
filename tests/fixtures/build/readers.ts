// 試験の中でだけ使う、独立した読み手（CRC-32、ZIP、PNG）。
//
// 書き出す側（zip.ts、png.ts）の出力を、書き出す側と同じ部品や同じ思い違いで確かめても、誤りに気づけない。
// そのため、仕様書（ZIP は APPNOTE の 4.3、PNG は ISO/IEC 15948）の位置と大きさを、書き出す側のコードを
// 見ずに、別に書き起こした。zlib.crc32 も使わない。
//
// 読み手は、厳しく読む。想定と違う並び（項目の間のすき間、末尾の余りのバイト、データ記述子）があれば、
// 黙って読み飛ばさずに例外にする。「ふつうでない ZIP を書いてしまった」ことを、見逃さないため。
// ZIP のライブラリ（yauzl など）を使わないのも、同じ理由である。ライブラリは、ふつうでない ZIP を
// 親切に読んでしまう。

/**
 * CRC-32（IEEE 802.3）。1ビットずつ計算する、遅いが短い実装。
 * 表を使う速い実装にしなかったのは、試験で読むデータが小さく、短いほうが見間違えにくいため。
 */
export function referenceCrc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 1) === 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function asBuffer(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

// ---------------------------------------------------------------------------------------------
// ZIP
// ---------------------------------------------------------------------------------------------

/** 局所ヘッダー（項目の前に付く30バイトの固定部分）の値。 */
export interface ZipLocalHeader {
  readonly versionNeeded: number;
  readonly flags: number;
  readonly method: number;
  readonly time: number;
  readonly date: number;
  readonly crc: number;
  readonly compressedSize: number;
  readonly size: number;
  readonly nameLength: number;
  readonly extraLength: number;
}

/** 中央ディレクトリのヘッダー（46バイトの固定部分）の値。 */
export interface ZipCentralHeader extends ZipLocalHeader {
  readonly versionMadeBy: number;
  readonly commentLength: number;
  readonly diskStart: number;
  readonly internalAttributes: number;
  readonly externalAttributes: number;
  readonly localHeaderOffset: number;
}

export interface ZipReadEntry {
  readonly name: string;
  readonly data: Buffer;
  readonly local: ZipLocalHeader;
  readonly central: ZipCentralHeader;
}

/** 終端レコード（22バイト）の値。 */
export interface ZipEnd {
  readonly diskNumber: number;
  readonly centralDirectoryDisk: number;
  readonly entriesOnDisk: number;
  readonly totalEntries: number;
  readonly centralDirectorySize: number;
  readonly centralDirectoryOffset: number;
  readonly commentLength: number;
}

export interface ZipRead {
  readonly entries: readonly ZipReadEntry[];
  readonly end: ZipEnd;
}

const LOCAL_HEADER_SIZE = 30;
const CENTRAL_HEADER_SIZE = 46;
const END_RECORD_SIZE = 22;

const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;

const FLAG_DATA_DESCRIPTOR = 0x0008;

function expectSignature(bytes: Buffer, offset: number, signature: number, what: string): void {
  if (offset < 0 || offset + 4 > bytes.length || bytes.readUInt32LE(offset) !== signature) {
    throw new Error(`${what}の署名が、位置 ${String(offset)} にない`);
  }
}

/**
 * ZIP を読む。コメントのない ZIP（終端レコードが末尾の22バイト）だけを読む。
 * 局所ヘッダーの並びは、すき間なく先頭から続き、そのすぐ後ろに中央ディレクトリ、さらにその後ろに
 * 終端レコードが来る形だけを受け付ける。
 */
export function readZip(input: Uint8Array): ZipRead {
  const bytes = asBuffer(input);

  const endOffset = bytes.length - END_RECORD_SIZE;
  expectSignature(bytes, endOffset, END_SIGNATURE, '終端レコード');
  const end: ZipEnd = {
    diskNumber: bytes.readUInt16LE(endOffset + 4),
    centralDirectoryDisk: bytes.readUInt16LE(endOffset + 6),
    entriesOnDisk: bytes.readUInt16LE(endOffset + 8),
    totalEntries: bytes.readUInt16LE(endOffset + 10),
    centralDirectorySize: bytes.readUInt32LE(endOffset + 12),
    centralDirectoryOffset: bytes.readUInt32LE(endOffset + 16),
    commentLength: bytes.readUInt16LE(endOffset + 20),
  };

  const decoder = new TextDecoder('utf-8', { fatal: true });
  const entries: ZipReadEntry[] = [];
  let centralOffset = end.centralDirectoryOffset;
  let nextLocalOffset = 0;
  for (let index = 0; index < end.totalEntries; index++) {
    expectSignature(bytes, centralOffset, CENTRAL_SIGNATURE, '中央ディレクトリのヘッダー');
    const central: ZipCentralHeader = {
      versionMadeBy: bytes.readUInt16LE(centralOffset + 4),
      versionNeeded: bytes.readUInt16LE(centralOffset + 6),
      flags: bytes.readUInt16LE(centralOffset + 8),
      method: bytes.readUInt16LE(centralOffset + 10),
      time: bytes.readUInt16LE(centralOffset + 12),
      date: bytes.readUInt16LE(centralOffset + 14),
      crc: bytes.readUInt32LE(centralOffset + 16),
      compressedSize: bytes.readUInt32LE(centralOffset + 20),
      size: bytes.readUInt32LE(centralOffset + 24),
      nameLength: bytes.readUInt16LE(centralOffset + 28),
      extraLength: bytes.readUInt16LE(centralOffset + 30),
      commentLength: bytes.readUInt16LE(centralOffset + 32),
      diskStart: bytes.readUInt16LE(centralOffset + 34),
      internalAttributes: bytes.readUInt16LE(centralOffset + 36),
      externalAttributes: bytes.readUInt32LE(centralOffset + 38),
      localHeaderOffset: bytes.readUInt32LE(centralOffset + 42),
    };
    const nameStart = centralOffset + CENTRAL_HEADER_SIZE;
    const centralName = bytes.subarray(nameStart, nameStart + central.nameLength);
    centralOffset = nameStart + central.nameLength + central.extraLength + central.commentLength;

    if (central.localHeaderOffset !== nextLocalOffset) {
      throw new Error(
        `項目 ${String(index)} の局所ヘッダーが、すき間なく並んだ位置（${String(nextLocalOffset)}）にない：${String(central.localHeaderOffset)}`,
      );
    }
    const local = readLocalHeader(bytes, central.localHeaderOffset);
    if ((local.flags & FLAG_DATA_DESCRIPTOR) !== 0) {
      throw new Error('データ記述子には対応していない（書き出す側は付けないはず）');
    }
    const nameStartLocal = central.localHeaderOffset + LOCAL_HEADER_SIZE;
    const localName = bytes.subarray(nameStartLocal, nameStartLocal + local.nameLength);
    if (!localName.equals(centralName)) {
      throw new Error(`項目 ${String(index)} の名前が、局所ヘッダーと中央ディレクトリで違う`);
    }
    const dataStart = nameStartLocal + local.nameLength + local.extraLength;
    if (dataStart + local.compressedSize > end.centralDirectoryOffset) {
      throw new Error(`項目 ${String(index)} のデータが、中央ディレクトリにはみ出している`);
    }
    nextLocalOffset = dataStart + local.compressedSize;

    entries.push({
      name: decoder.decode(centralName),
      data: bytes.subarray(dataStart, dataStart + local.compressedSize),
      local,
      central,
    });
  }

  if (nextLocalOffset !== end.centralDirectoryOffset) {
    throw new Error(
      `最後の項目の後ろ（${String(nextLocalOffset)}）と、中央ディレクトリの始まり（${String(end.centralDirectoryOffset)}）の間に、すき間がある`,
    );
  }
  if (centralOffset !== endOffset) {
    throw new Error(
      `中央ディレクトリの終わり（${String(centralOffset)}）と、終端レコード（${String(endOffset)}）の間に、すき間がある`,
    );
  }
  return { entries, end };
}

function readLocalHeader(bytes: Buffer, offset: number): ZipLocalHeader {
  expectSignature(bytes, offset, LOCAL_SIGNATURE, '局所ヘッダー');
  return {
    versionNeeded: bytes.readUInt16LE(offset + 4),
    flags: bytes.readUInt16LE(offset + 6),
    method: bytes.readUInt16LE(offset + 8),
    time: bytes.readUInt16LE(offset + 10),
    date: bytes.readUInt16LE(offset + 12),
    crc: bytes.readUInt32LE(offset + 14),
    compressedSize: bytes.readUInt32LE(offset + 18),
    size: bytes.readUInt32LE(offset + 22),
    nameLength: bytes.readUInt16LE(offset + 26),
    extraLength: bytes.readUInt16LE(offset + 28),
  };
}

// ---------------------------------------------------------------------------------------------
// PNG
// ---------------------------------------------------------------------------------------------

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface PngChunk {
  readonly type: string;
  readonly data: Buffer;
  /** チャンクの CRC が、種類とデータから計算した値と一致するか。 */
  readonly crcOk: boolean;
}

/**
 * PNG を、チャンクに分けて読む。署名が違う、チャンクが途中で切れている、末尾に余りがある、
 * のいずれでも例外にする（末尾は、最後のチャンクの終わりと一致していなければならない）。
 */
export function readPngChunks(input: Uint8Array): readonly PngChunk[] {
  const bytes = asBuffer(input);
  if (bytes.length < PNG_SIGNATURE.length || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('PNG の署名がない');
  }
  const chunks: PngChunk[] = [];
  let offset = PNG_SIGNATURE.length;
  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) {
      throw new Error(`位置 ${String(offset)} のチャンクが、途中で切れている`);
    }
    const length = bytes.readUInt32BE(offset);
    if (offset + 12 + length > bytes.length) {
      throw new Error(`位置 ${String(offset)} のチャンクが、長さ ${String(length)} に足りない`);
    }
    const typeBytes = bytes.subarray(offset + 4, offset + 8);
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    const crc = bytes.readUInt32BE(offset + 8 + length);
    chunks.push({
      type: typeBytes.toString('latin1'),
      data,
      crcOk: referenceCrc32(Buffer.concat([typeBytes, data])) === crc,
    });
    offset += 12 + length;
  }
  return chunks;
}

export interface PngHeader {
  readonly width: number;
  readonly height: number;
  readonly bitDepth: number;
  readonly colorType: number;
  readonly compression: number;
  readonly filter: number;
  readonly interlace: number;
}

/** IHDR チャンクの13バイトを読む。 */
export function readPngHeader(chunk: PngChunk): PngHeader {
  if (chunk.type !== 'IHDR' || chunk.data.length !== 13) {
    throw new Error('IHDR チャンク（13バイト）ではない');
  }
  return {
    width: chunk.data.readUInt32BE(0),
    height: chunk.data.readUInt32BE(4),
    bitDepth: chunk.data.readUInt8(8),
    colorType: chunk.data.readUInt8(9),
    compression: chunk.data.readUInt8(10),
    filter: chunk.data.readUInt8(11),
    interlace: chunk.data.readUInt8(12),
  };
}
