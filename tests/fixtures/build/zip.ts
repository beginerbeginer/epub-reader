import { crc32 } from 'node:zlib';

// 合成EPUBを入れる ZIP の書き出し（docs/05 §3.2）。
//
// 同じ入力から、いつ、どこで書いても、同じバイト列になる ZIP を書く。EPUB の本の識別子（bookId）は
// ファイルの内容のハッシュなので、バイト列が変わると、試験が期待する値も変わってしまう。
//
// あえてやらなかったこと：
// - 圧縮はしない（すべての項目を stored で書く）。deflate の出力は、zlib の版や CPU の命令で変わることが
//   あり、同じ入力から同じバイト列にならない。圧縮つきの ZIP の読み込みは、IDPFサンプル（F-01、F-02）が
//   受け持つ。
// - 今の時刻を使わない。日時は 1980-01-01 00:00:00（DOS形式で表せる最小の値）に固定する。
// - 余分なフィールド、データ記述子、コメント、ディレクトリの項目を付けない。EPUB の先頭の mimetype は、
//   余分なフィールドがあってはならず、ほかの項目も、同じ形にそろえたほうが読み手の差が出にくい。
// - ZIP64 は書かない。項目が 65534 個を超える本や、全体が 4 GiB を超える本は、試験でも作らない。0xFFFF と
//   0xFFFFFFFF は「この欄では足りない（ZIP64 を見よ）」という印に予約された値なので、項目数は、その1つ手前
//   までにする。大きさや位置が 4 GiB に届くときは、検査を足さず、Buffer の書き込みが RangeError で失敗する
//   のに任せる（4 GiB の試験データは作れず、足した検査を試験で確かめられないため）。
// - 項目の名前を検査・補正しない。「../」や絶対パス、同じ名前の2つ目も、そのまま書く。不正な ZIP を
//   取り込む側が断ることを試すには（F-11、F-15）、不正な ZIP を作れなければならない。
// - ZIP のライブラリ（archiver、fflate など）を使わない。ライブラリは、名前を直したり、日時を今にしたり、
//   圧縮したりするのが普通で、上のことを1つずつ止める手間のほうが、自前で書くより大きい。自前なら、依存も
//   増えず、書いた結果を独立した読み手（readers.ts）で確かめられる。

/** ZIP に入れる1項目。 */
export interface ZipEntry {
  /** ZIP の中の名前。直さず、そのまま書く。 */
  readonly name: string;
  /** 中身。文字列は UTF-8 で書く。 */
  readonly data: string | Uint8Array;
}

const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;

const LOCAL_HEADER_SIZE = 30;
const CENTRAL_HEADER_SIZE = 46;
const END_RECORD_SIZE = 22;

/** 展開に必要な版。2.0（20）は、stored と UTF-8 の名前を読める最も古い版として、広く使われる値。 */
const VERSION_NEEDED = 20;
/** 作った環境（上位1バイト。3 は Unix）と、版（下位1バイト）。外部の属性を Unix のモードとして読ませる。 */
const VERSION_MADE_BY = (3 << 8) | VERSION_NEEDED;
/** 汎用フラグのビット11：名前が UTF-8。 */
const FLAG_UTF8 = 0x0800;
const METHOD_STORED = 0;
/** DOS形式の時刻：00:00:00。 */
const DOS_TIME = 0;
/** DOS形式の日付：1980-01-01（年は 1980 からの差を7ビット、月を4ビット、日を5ビット）。 */
const DOS_DATE = (0 << 9) | (1 << 5) | 1;
/** 外部の属性：通常のファイル、権限 0644（上位16ビットが Unix のモード）。 */
const EXTERNAL_ATTRIBUTES = (0o100644 << 16) >>> 0;

const MAX_ENTRIES = 0xfffe;
const MAX_NAME_BYTES = 0xffff;

function hasNonAscii(bytes: Uint8Array): boolean {
  return bytes.some((byte) => byte >= 0x80);
}

/** 項目を、与えた順に並べて、ZIP のバイト列にする。 */
export function writeZip(entries: readonly ZipEntry[]): Buffer {
  if (entries.length > MAX_ENTRIES) {
    throw new RangeError(
      `項目が多すぎる（${String(entries.length)} 個）。ZIP64 は書かないので、${String(MAX_ENTRIES)} 個まで`,
    );
  }

  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;
  let centralSize = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    if (name.length > MAX_NAME_BYTES) {
      throw new RangeError(
        `項目の名前が長すぎる（${String(name.length)} バイト）。${String(MAX_NAME_BYTES)} バイトまで`,
      );
    }
    const data = typeof entry.data === 'string' ? Buffer.from(entry.data, 'utf8') : entry.data;
    const flags = hasNonAscii(name) ? FLAG_UTF8 : 0;
    const crc = crc32(data);

    const local = Buffer.alloc(LOCAL_HEADER_SIZE);
    local.writeUInt32LE(LOCAL_SIGNATURE, 0);
    local.writeUInt16LE(VERSION_NEEDED, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(METHOD_STORED, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.byteLength, 18); // 圧縮後の大きさ（stored なので、元と同じ）
    local.writeUInt32LE(data.byteLength, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28); // 余分なフィールドの長さ

    const central = Buffer.alloc(CENTRAL_HEADER_SIZE);
    central.writeUInt32LE(CENTRAL_SIGNATURE, 0);
    central.writeUInt16LE(VERSION_MADE_BY, 4);
    central.writeUInt16LE(VERSION_NEEDED, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(METHOD_STORED, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.byteLength, 20);
    central.writeUInt32LE(data.byteLength, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30); // 余分なフィールドの長さ
    central.writeUInt16LE(0, 32); // コメントの長さ
    central.writeUInt16LE(0, 34); // 始まるディスクの番号
    central.writeUInt16LE(0, 36); // 内部の属性
    central.writeUInt32LE(EXTERNAL_ATTRIBUTES, 38);
    central.writeUInt32LE(offset, 42); // 局所ヘッダーの位置

    localParts.push(local, name, data);
    centralParts.push(central, name);
    offset += LOCAL_HEADER_SIZE + name.length + data.byteLength;
    centralSize += CENTRAL_HEADER_SIZE + name.length;
  }

  const end = Buffer.alloc(END_RECORD_SIZE);
  end.writeUInt32LE(END_SIGNATURE, 0);
  end.writeUInt16LE(0, 4); // このディスクの番号
  end.writeUInt16LE(0, 6); // 中央ディレクトリのあるディスクの番号
  end.writeUInt16LE(entries.length, 8); // このディスクの項目数
  end.writeUInt16LE(entries.length, 10); // 全体の項目数
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16); // 中央ディレクトリの位置
  end.writeUInt16LE(0, 20); // コメントの長さ

  return Buffer.concat([...localParts, ...centralParts, end]);
}
