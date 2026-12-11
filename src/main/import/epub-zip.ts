import { Reader, ZipReader } from '@zip.js/zip.js/lib/zip-core-native.js';
import type { Entry, FileEntry } from '@zip.js/zip.js/lib/zip-core-native.js';
import {
  ZIP_MAX_ENTRIES,
  ZIP_MAX_ENTRY_BYTES,
  ZIP_MAX_TOTAL_BYTES_BOOK,
} from '../../shared/constants.ts';
import { err, ok } from '../../shared/result.ts';
import type { Result } from '../../shared/result.ts';
import { LimitedWriter } from './limited-writer.ts';
import { openFileSource } from './zip-source.ts';
import type { ZipSource } from './zip-source.ts';

// EPUB（ZIP）の読み出し（詳細設計§9.5。M2-07b）。取り込みの判定（§9.2）の 3・4 と、必要な項目だけを読む部品。
// XML を読むこと（M2-07c）、ファイルへ展開すること（表紙の取り出し。M2-08）は、ここではしない。
//
// あえてやらなかったこと：
// - 厳しさ（`strictness`）を `strict` にすること。先頭・末尾の余りも断るので、取り込める本が減る。曖昧な ZIP
//   （終端の記録が複数あるなど）は、既定の `balanced` が断る。
// - 申告の展開サイズだけを信じること。zip.js は、申告より多くは展開しないが、ライブラリの動きに頼らず、
//   読んだ量でも止める（`LimitedWriter`）。ライブラリを上げたときに、この守りが崩れないようにするため。
// - 項目の名前を、正規化・大文字小文字の無視・百分率の復号で探すこと。呼ぶ側（OPF の読み取り。M2-07c）が、
//   決めた形に直してから、完全一致で探す。大文字小文字だけが違う名前を、重複として断ることもしない
//   （EPUB 3.2 OCF は誤りとするが、完全一致で探す限り、害がない）。
// - `mimetype` の局所ヘッダーに、追加の欄がないことの検査。EPUB 3.2 OCF は、ないことを求めるが、判定の結果が
//   変わらず、断る本が増えるだけ。
// - 入力の読み出しの失敗を、`CORRUPT` などの理由にすること。読めないのは、本でなく、環境の問題（作業コピーを
//   読めない）。壊れていない本を、壊れていると答えると、利用者は、本を捨ててしまう。例外のまま、呼ぶ側へ投げる。
// - ZIP の暗号化を、開くときに調べること。暗号化された項目は、読むときの失敗（`CORRUPT`）として現れる。
//   本の保護（DRM）の判定は、`encryption.xml` で行う（§9.3。M2-07c）。
// - `checkOverlappingEntry`（項目の重なりの検査）。項目の展開サイズの合計に上限があり、重なった項目で
//   読む量は増やせない。

/** 取り込みの ZIP の上限。 */
export interface ZipLimits {
  /** 項目の数（ディレクトリも数える）。 */
  readonly maxEntries: number;
  /** 1 項目の、ヘッダーの申告の展開サイズ（バイト）。 */
  readonly maxEntryBytes: number;
  /** すべての項目の、申告の展開サイズの合計（バイト）。 */
  readonly maxTotalBytes: number;
}

/** 開けないときの理由（取り込みの判定の理由の、ZIP の層で決まるもの）。 */
export type ZipOpenFailure = 'NOT_EPUB' | 'CORRUPT' | 'TOO_LARGE';
/** 項目を読めないときの理由。 */
export type ZipReadFailure = 'CORRUPT' | 'TOO_LARGE';

/** 開いた EPUB（ZIP）。 */
export interface EpubZip {
  /** 項目（ディレクトリを除く）があるか。名前は、完全一致。 */
  readonly has: (name: string) => boolean;
  /**
   * 項目の中身を、最大 `maxBytes` まで読む。ない項目・ディレクトリは `ok(null)`。
   * 入力の読み出しが失敗したときは、理由にせず、その例外を投げる。`close` のあとは、例外を投げる。
   */
  readonly readBytes: (
    name: string,
    maxBytes: number,
  ) => Promise<Result<Uint8Array | null, ZipReadFailure>>;
  /** 閉じる（入力も閉じる）。何度呼んでもよい。 */
  readonly close: () => Promise<void>;
}

const DEFAULT_LIMITS: ZipLimits = {
  maxEntries: ZIP_MAX_ENTRIES,
  maxEntryBytes: ZIP_MAX_ENTRY_BYTES,
  maxTotalBytes: ZIP_MAX_TOTAL_BYTES_BOOK,
};

/** ZIP の局所ヘッダーの署名（`PK\x03\x04`）。 */
const LOCAL_HEADER_SIGNATURE = Uint8Array.of(0x50, 0x4b, 0x03, 0x04);
/** EPUB の先頭の項目の、名前と中身（EPUB 3.2 OCF の「ZIP File Requirements」）。 */
const MIMETYPE_NAME = 'mimetype';
const MIMETYPE_CONTENT = new TextEncoder().encode('application/epub+zip');
/** 圧縮方式の番号：無圧縮と Deflate。EPUB 3.2 OCF が認めるのは、この 2 つだけ。 */
const METHOD_STORED = 0;
const METHOD_DEFLATED = 8;
/**
 * zip.js の読み手に渡す設定。Worker は起こさず、CRC-32 を確かめる（zip.js の既定は、確かめない）。
 * 項目の読み出し（`getData`）は、この設定を引き継ぐので、そちらには渡さない（二重に渡すと、片方が効いて
 * いなくても、試験で気づけない）。
 */
const ZIP_OPTIONS = { useWebWorkers: false, checkSignature: true } as const;

function toError(value: unknown): Error {
  return value instanceof Error
    ? value
    : new Error('入力の読み出しで、Error でない値が投げられました', { cause: value });
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/**
 * zip.js に渡す読み手。入力の読み出しの失敗を、最初の 1 つだけ覚える。zip.js は、読み出しの失敗を、別のエラー
 * （「終端の記録が見つからない」など）に包んで投げ直すことがあり、そのままでは、環境の問題が、本の問題に見える。
 */
class SourceReader extends Reader<ZipSource> {
  private readonly source: ZipSource;
  private firstFailure: Error | undefined;

  constructor(source: ZipSource) {
    super(source);
    this.source = source;
    this.size = source.size;
  }

  override async readUint8Array(index: number, length: number): Promise<Uint8Array> {
    try {
      return await this.source.readAt(index, length);
    } catch (error) {
      const failure = toError(error);
      this.firstFailure ??= failure;
      throw failure;
    }
  }

  /** 最初に起きた、入力の読み出しの失敗。なければ undefined。 */
  failure(): Error | undefined {
    return this.firstFailure;
  }
}

/** 入力の読み出しが失敗していたら、その例外を投げる（zip.js の別のエラーを、本の問題にしない）。 */
function rethrowInputFailure(reader: SourceReader): void {
  const failure = reader.failure();
  if (failure !== undefined) {
    throw failure;
  }
}

/** 項目の中身を読む。開くときの `mimetype` と、`readBytes` が使う。 */
async function readEntry(
  entry: FileEntry,
  reader: SourceReader,
  maxBytes: number,
): Promise<Result<Uint8Array, ZipReadFailure>> {
  if (entry.uncompressedSize > maxBytes) {
    return err('TOO_LARGE');
  }
  if (entry.compressionMethod !== METHOD_STORED && entry.compressionMethod !== METHOD_DEFLATED) {
    return err('CORRUPT');
  }
  const writer = new LimitedWriter(maxBytes);
  try {
    return ok(await entry.getData(writer));
  } catch {
    rethrowInputFailure(reader);
    return err(writer.exceeded ? 'TOO_LARGE' : 'CORRUPT');
  }
}

async function closeAll(zipReader: ZipReader<ZipSource>, source: ZipSource): Promise<void> {
  try {
    await zipReader.close();
  } finally {
    await source.close();
  }
}

class OpenedZip implements EpubZip {
  private readonly source: ZipSource;
  private readonly reader: SourceReader;
  private readonly zipReader: ZipReader<ZipSource>;
  private readonly files: ReadonlyMap<string, FileEntry>;
  private closing: Promise<void> | undefined;

  constructor(
    source: ZipSource,
    reader: SourceReader,
    zipReader: ZipReader<ZipSource>,
    files: ReadonlyMap<string, FileEntry>,
  ) {
    this.source = source;
    this.reader = reader;
    this.zipReader = zipReader;
    this.files = files;
  }

  has(name: string): boolean {
    return this.files.has(name);
  }

  async readBytes(
    name: string,
    maxBytes: number,
  ): Promise<Result<Uint8Array | null, ZipReadFailure>> {
    if (this.closing !== undefined) {
      throw new Error('閉じた ZIP の項目は、読めません');
    }
    const entry = this.files.get(name);
    if (entry === undefined) {
      return ok(null);
    }
    return readEntry(entry, this.reader, maxBytes);
  }

  close(): Promise<void> {
    this.closing ??= closeAll(this.zipReader, this.source);
    return this.closing;
  }
}

/** 先頭の署名・項目の数と大きさ・名前の重複・`mimetype` を確かめ、読める項目（ディレクトリを除く）を集める。 */
async function inspect(
  source: ZipSource,
  reader: SourceReader,
  zipReader: ZipReader<ZipSource>,
  limits: ZipLimits,
): Promise<Result<ReadonlyMap<string, FileEntry>, ZipOpenFailure>> {
  const head = await source.readAt(0, LOCAL_HEADER_SIGNATURE.length);
  if (!sameBytes(head, LOCAL_HEADER_SIGNATURE)) {
    return err('NOT_EPUB');
  }

  const files = new Map<string, FileEntry>();
  const names = new Set<string>();
  let atStart: Entry | undefined;
  let count = 0;
  let total = 0;
  try {
    for await (const entry of zipReader.getEntriesGenerator()) {
      count += 1;
      if (count > limits.maxEntries) {
        return err('TOO_LARGE');
      }
      if (entry.uncompressedSize > limits.maxEntryBytes) {
        return err('TOO_LARGE');
      }
      total += entry.uncompressedSize;
      if (total > limits.maxTotalBytes) {
        return err('TOO_LARGE');
      }
      if (names.has(entry.filename)) {
        return err('CORRUPT');
      }
      names.add(entry.filename);
      if (entry.offset === 0) {
        // 先頭を指す項目が 2 つあると、どちらが `mimetype` か決まらない
        if (atStart !== undefined) {
          return err('CORRUPT');
        }
        atStart = entry;
      }
      if (!entry.directory) {
        files.set(entry.filename, entry);
      }
    }
  } catch {
    rethrowInputFailure(reader);
    return err('CORRUPT');
  }

  if (
    atStart === undefined ||
    atStart.directory ||
    atStart.filename !== MIMETYPE_NAME ||
    atStart.compressionMethod !== METHOD_STORED ||
    atStart.uncompressedSize !== MIMETYPE_CONTENT.length
  ) {
    return err('NOT_EPUB');
  }
  const content = await readEntry(atStart, reader, MIMETYPE_CONTENT.length);
  if (!content.ok) {
    return err('CORRUPT');
  }
  if (!sameBytes(content.value, MIMETYPE_CONTENT)) {
    return err('NOT_EPUB');
  }
  return ok(files);
}

/**
 * `source` を、EPUB（ZIP）として開く。`source` の持ち主になり、失敗を返すとき・例外を投げるときも、返す前に閉じる。
 * 入力の読み出しが失敗したときは、理由にせず、その例外を投げる。
 */
export async function openEpubZip(
  source: ZipSource,
  limits: ZipLimits = DEFAULT_LIMITS,
): Promise<Result<EpubZip, ZipOpenFailure>> {
  const reader = new SourceReader(source);
  const zipReader = new ZipReader(reader, ZIP_OPTIONS);
  let inspected: Result<ReadonlyMap<string, FileEntry>, ZipOpenFailure>;
  try {
    inspected = await inspect(source, reader, zipReader, limits);
  } catch (error) {
    await closeAll(zipReader, source);
    throw toError(error);
  }
  if (!inspected.ok) {
    await closeAll(zipReader, source);
    return inspected;
  }
  return ok(new OpenedZip(source, reader, zipReader, inspected.value));
}

/** ファイルを、EPUB（ZIP）として開く。ファイルを開けないときは、例外（`ENOENT` など）を投げる。 */
export async function openEpubZipFile(
  path: string,
  limits?: ZipLimits,
): Promise<Result<EpubZip, ZipOpenFailure>> {
  const source = await openFileSource(path);
  return openEpubZip(source, limits);
}
