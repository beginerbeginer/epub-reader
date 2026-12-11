import { crc32, deflateRawSync } from 'node:zlib';
import type { ZipSource } from '../../../src/main/import/zip-source.ts';

// ZIP の読み出し（詳細設計§9.5。M2-07b）の試験の補助。
//
// 試験が欲しいのは、ふつうの ZIP より、1 か所だけ偽った ZIP（展開サイズの申告、CRC-32、圧縮方式、フラグ、
// 本体）である。zip.js などの書き込みの部品は、正しい ZIP しか作れず、偽る口もない。そこで、ZIP の形式
// （局所ヘッダー、中央ディレクトリ、終端の記録）を、ここで直接組み立てる。
// 何を作るかは、この補助自身の試験でなく、読む側の試験の「正常な本は開ける」が確かめる
// （補助が、正しくない ZIP を作っていれば、その試験が落ちる）。
//
// あえてやらなかったこと：
// - tests/fixtures/build/zip.ts（writeZip）を使うこと。あれは、無圧縮で、申告を偽れず、合成 EPUB の
//   生成（EPUBCheck を通る本）のためのもの。試験のために偽る口を足すと、本の生成に影響する。
// - ZIP64 や、データ記述子（ヘッダーでなく、あとに置くサイズの記録）を作ること。EPUB の判定が見る範囲
//   （M2-07b）に、必要がない。

const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_HEADER_SIGNATURE = 0x02014b50;
const END_RECORD_SIGNATURE = 0x06054b50;
const LOCAL_HEADER_BYTES = 30;
const CENTRAL_HEADER_BYTES = 46;
const END_RECORD_BYTES = 22;
/** 汎用ビットフラグの 11 番目（名前が UTF-8）。 */
const UTF8_NAME_FLAG = 0x0800;
const VERSION_NEEDED = 20;
/** 日付・時刻の欄は、試験の結果に関わらないので、決まった値を入れる。 */
const DOS_TIME = 0;
const DOS_DATE = 0x21;
const METHOD_STORED = 0;
const METHOD_DEFLATED = 8;

/** 1 項目ぶんの指定。申告（展開サイズ・CRC-32・圧縮方式・フラグ）と本体は、わざと偽れる。 */
export interface CraftEntry {
  /** 項目の名前（UTF-8）。`/` で終わる名前は、ディレクトリ。 */
  readonly name: string;
  /** 展開後の中身。既定は空。 */
  readonly data?: string | Uint8Array;
  /** 圧縮方式の番号。0 は無圧縮、8 は Deflate。既定は 0。ほかの番号は、本体を `body` で指定する。 */
  readonly method?: number;
  /** ZIP に入る本体を、直接指定する。指定がなければ、`method` に従って `data` から作る。 */
  readonly body?: Uint8Array;
  /** ヘッダーに書く展開サイズ。既定は、`data` の長さ。 */
  readonly declaredSize?: number;
  /** ヘッダーに書く圧縮後のサイズ。既定は、本体の長さ。 */
  readonly declaredCompressedSize?: number;
  /** ヘッダーに書く CRC-32。既定は、`data` の CRC-32。 */
  readonly crc?: number;
  /** 汎用ビットフラグ。既定は、名前が UTF-8 であることを示す 0x0800。 */
  readonly flags?: number;
  /** 中央ディレクトリに書く、局所ヘッダーの位置。既定は、実際の位置。 */
  readonly localOffset?: number;
  /** 中央ディレクトリに書く、外部の属性（32 ビット）。既定は 0。上位 16 ビットが、Unix のモード。 */
  readonly externalAttributes?: number;
}

export interface CraftOptions {
  /** 中央ディレクトリの項目を、逆の順に並べる（局所ヘッダーの並びと、中央ディレクトリの並びを、ずらす）。 */
  readonly reverseCentralDirectory?: boolean;
  /**
   * 終端の記録を、2 つ重ねる。1 つ目の記録のコメントが、2 つ目の記録そのもので、どちらも、ファイルの
   * 終わりに届き、同じ中央ディレクトリを指す（どちらが本物か、決められない ZIP）。
   */
  readonly doubleEndRecord?: boolean;
}

function bytesOf(data: string | Uint8Array | undefined): Buffer {
  if (data === undefined) {
    return Buffer.alloc(0);
  }
  return typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data);
}

function endRecord(
  entryCount: number,
  directoryBytes: number,
  directoryOffset: number,
  commentBytes: number,
): Buffer {
  const record = Buffer.alloc(END_RECORD_BYTES);
  record.writeUInt32LE(END_RECORD_SIGNATURE, 0);
  // このディスクの番号、中央ディレクトリを持つディスクの番号：どちらも 0
  record.writeUInt16LE(entryCount, 8);
  record.writeUInt16LE(entryCount, 10);
  record.writeUInt32LE(directoryBytes, 12);
  record.writeUInt32LE(directoryOffset, 16);
  record.writeUInt16LE(commentBytes, 20);
  return record;
}

/** 局所ヘッダー・本体・中央ディレクトリ・終端の記録を、順に並べた ZIP を作る。 */
export function craftZip(entries: readonly CraftEntry[], options: CraftOptions = {}): Buffer {
  const local: Uint8Array[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = bytesOf(entry.data);
    const method = entry.method ?? METHOD_STORED;
    const body = entry.body ?? (method === METHOD_DEFLATED ? deflateRawSync(data) : data);
    const flags = entry.flags ?? UTF8_NAME_FLAG;
    const crc = entry.crc ?? crc32(data);
    const compressedSize = entry.declaredCompressedSize ?? body.length;
    const size = entry.declaredSize ?? data.length;

    const header = Buffer.alloc(LOCAL_HEADER_BYTES);
    header.writeUInt32LE(LOCAL_HEADER_SIGNATURE, 0);
    header.writeUInt16LE(VERSION_NEEDED, 4);
    header.writeUInt16LE(flags, 6);
    header.writeUInt16LE(method, 8);
    header.writeUInt16LE(DOS_TIME, 10);
    header.writeUInt16LE(DOS_DATE, 12);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(compressedSize, 18);
    header.writeUInt32LE(size, 22);
    header.writeUInt16LE(name.length, 26);
    // 追加の欄の長さ（28）：0
    local.push(header, name, body);

    const record = Buffer.alloc(CENTRAL_HEADER_BYTES);
    record.writeUInt32LE(CENTRAL_HEADER_SIGNATURE, 0);
    record.writeUInt16LE(VERSION_NEEDED, 4);
    record.writeUInt16LE(VERSION_NEEDED, 6);
    record.writeUInt16LE(flags, 8);
    record.writeUInt16LE(method, 10);
    record.writeUInt16LE(DOS_TIME, 12);
    record.writeUInt16LE(DOS_DATE, 14);
    record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(compressedSize, 20);
    record.writeUInt32LE(size, 24);
    record.writeUInt16LE(name.length, 28);
    // 追加の欄・コメントの長さ（30・32）、ディスクの番号（34）、内部の属性（36）：0
    record.writeUInt32LE(entry.externalAttributes ?? 0, 38);
    record.writeUInt32LE(entry.localOffset ?? offset, 42);
    central.push(Buffer.concat([record, name]));

    offset += header.length + name.length + body.length;
  }

  const directory = Buffer.concat(
    options.reverseCentralDirectory === true ? central.reverse() : central,
  );
  if (options.doubleEndRecord === true) {
    const second = endRecord(entries.length, directory.length, offset, 0);
    const first = endRecord(entries.length, directory.length, offset, second.length);
    return Buffer.concat([...local, directory, first, second]);
  }
  return Buffer.concat([
    ...local,
    directory,
    endRecord(entries.length, directory.length, offset, 0),
  ]);
}

/** 読み出しが失敗したときに、偽の入力が投げる例外（同じ値が、そのまま呼ぶ側に届くことを確かめる）。 */
export const SOURCE_FAILURE = new Error('読み出しの失敗（試験用）');

/** 偽の入力が受けた、読み出しの依頼。 */
export interface ReadCall {
  /** 何番目の依頼か（0 から）。 */
  readonly index: number;
  readonly offset: number;
  readonly length: number;
}

/** メモリ上のバイト列を読む、`ZipSource` の偽物。依頼と、閉じた回数を記録し、決めた依頼を失敗させられる。 */
export interface FakeSource extends ZipSource {
  /** 受けた依頼（受けた順）。 */
  readonly reads: () => readonly ReadCall[];
  /** `close` が呼ばれた回数。 */
  readonly closeCount: () => number;
}

/**
 * 依頼を失敗させるときの指定。`true` は `SOURCE_FAILURE` を投げ、`{ value }` は、その値（`Error` でなくてもよい）
 * を投げる。`false` は、失敗させない。
 */
export type FailureSpec = boolean | { readonly value: unknown };

/**
 * `shouldFail` が失敗を指定した依頼は、例外を投げて失敗する（依頼は、失敗したものも記録する）。
 * 範囲を超える読み出しは、本物のファイルと同じく、短い配列（なければ空）を返す。
 */
export function memorySource(
  bytes: Uint8Array,
  shouldFail: (call: ReadCall) => FailureSpec = () => false,
): FakeSource {
  const calls: ReadCall[] = [];
  let closes = 0;
  return {
    size: bytes.length,
    readAt: (offset, length) => {
      const call: ReadCall = { index: calls.length, offset, length };
      calls.push(call);
      const failure = shouldFail(call);
      if (failure === true) {
        return Promise.reject(SOURCE_FAILURE);
      }
      if (failure !== false) {
        // `Error` でない値も、そのまま投げる（試験が、その扱いを確かめるため）
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- Error でない値を投げたときの扱いを確かめるため
        return Promise.reject(failure.value);
      }
      return Promise.resolve(bytes.slice(offset, offset + length));
    },
    close: () => {
      closes += 1;
      return Promise.resolve();
    },
    reads: () => calls,
    closeCount: () => closes,
  };
}
