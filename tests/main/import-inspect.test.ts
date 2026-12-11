import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openEpubZip } from '../../src/main/import/epub-zip.ts';
import { inspectEpub, inspectEpubSource } from '../../src/main/import/inspect.ts';
import type { InspectedEpub } from '../../src/main/import/inspect.ts';
import { IMPORT_MAX_XML_DEPTH } from '../../src/shared/constants.ts';
import type { Result } from '../../src/shared/result.ts';
import type { ImportRejectReason } from '../../src/shared/types/import.ts';
import { PACKAGE_PATH } from '../fixtures/build/epub.ts';
import { buildF11 } from '../fixtures/build/f11.ts';
import type { ZipEntry } from '../fixtures/build/zip.ts';
import {
  baseEntries,
  renamedEntry,
  replaceInEntry,
  withAddedEntry,
  withEntry,
  withoutEntry,
  zipBytes,
} from './support/epub-entries.ts';
import { openFdCount } from './support/open-fds.ts';
import { SOURCE_FAILURE, craftZip, memorySource } from './support/zip-craft.ts';
import type { CraftEntry, FakeSource } from './support/zip-craft.ts';

// 取り込みの判定の組み立て（詳細設計§9.7。M2-07c2）。試験計画書§5.24。AC-03 の判定表の各行を確かめる。
// 本は、拒否用の本 F-11（tests/fixtures/build/f11.ts）の 11 冊と、その土台を 1 か所だけ変えた本。
// ZIP は、`memorySource`（読み出しの依頼と閉じた回数を記録し、決めた依頼を失敗させられる偽の入力）か、
// 一時フォルダのファイルで渡す。
//
// あえてやらなかったこと：
// - ファイルのコピーと SHA-256、登録・重複の試験。M2-08 の仕事で、ここは「コピーした本を開いて、判定する」部品だけ。
// - E2E で、画面から取り込む試験。取り込みの画面（M3-04）ができてから。AC-03 のうち、判定表の各行は、ここで確かめる。
// - 判定の途中の部品（版・構造・レイアウト・書誌）の細かい試験の繰り返し。import-opf.test.ts・import-container.test.ts・
//   import-protection.test.ts が確かめる。ここでは、部品を表の順に組み立てたときの理由と、順序を確かめる。

const CONTAINER = 'META-INF/container.xml';
const ENCRYPTION = 'META-INF/encryption.xml';
const RIGHTS = 'META-INF/rights.xml';
const LICENSE = 'META-INF/license.lcpl';
const OPF = PACKAGE_PATH;

const ENC_NS = 'http://www.w3.org/2001/04/xmlenc#';
const OCF_NS = 'urn:oasis:names:tc:opendocument:xmlns:container';
const IDPF_FONT = 'http://www.idpf.org/2008/embedding';
const ADOBE_FONT = 'http://ns.adobe.com/pdf/enc#RC';
const UNKNOWN_CIPHER = 'http://example.invalid/unknown-cipher';
const FONT_PATH = 'EPUB/fonts/body.ttf';
const CHAPTER_PATH = 'EPUB/text/ch1.xhtml';

/** 記述子の漏れを見つけるための、繰り返しの回数と、数の差の許容。 */
const CYCLES = 20;
const FD_TOLERANCE = 3;
/** 申告の展開サイズを、わざと大きくする値（UInt32 に収まる、2 GiB − 1）。 */
const HUGE_DECLARED_BYTES = 0x7fffffff;
/** 中身と合わない CRC-32（読むと、CORRUPT になる）。 */
const WRONG_CRC = 0x12345678;
/** F-11 の土台の書誌（f11.ts の TITLE・CREATOR・LANGUAGE）。 */
const BASE_BIBLIOGRAPHY = {
  title: '拒否用の本の土台 F-11',
  authors: ['試験用の著者'],
  language: 'ja',
  pageProgressionDirection: 'default',
  cover: null,
} as const;

const F11_BOOKS = buildF11();

function rejected(reason: ImportRejectReason): { ok: false; error: ImportRejectReason } {
  return { ok: false, error: reason };
}

async function inspectEntries(
  entries: readonly ZipEntry[],
): Promise<Result<InspectedEpub, ImportRejectReason>> {
  return inspectEpubSource(memorySource(zipBytes(entries)));
}

// ---------------------------------------------------------------------------------------------
// 土台の変え方（1 か所だけ）
// ---------------------------------------------------------------------------------------------

function nested(depth: number): string {
  return '<a>'.repeat(depth) + '</a>'.repeat(depth);
}

function encryptionXml(algorithm: string, uri: string): string {
  return (
    `<encryption xmlns="${OCF_NS}" xmlns:enc="${ENC_NS}"><enc:EncryptedData>` +
    `<enc:EncryptionMethod Algorithm="${algorithm}"/>` +
    `<enc:CipherData><enc:CipherReference URI="${uri}"/></enc:CipherData>` +
    '</enc:EncryptedData></encryption>'
  );
}

const adeptRights = `<adept:rights xmlns:adept="http://ns.adobe.com/adept"><adept:licenseToken/></adept:rights>`;

type Change = (entries: readonly ZipEntry[]) => ZipEntry[];

const withLicense: Change = (entries) =>
  withAddedEntry(entries, { name: LICENSE, data: '{"id":"urn:uuid:test"}' });

const withEpub2: Change = (entries) =>
  replaceInEntry(entries, OPF, 'version="3.0"', 'version="2.0"');

const withVersion30: Change = (entries) =>
  replaceInEntry(entries, OPF, 'version="3.0"', 'version="30"');

const withFixedLayoutMeta: Change = (entries) =>
  replaceInEntry(
    entries,
    OPF,
    '</metadata>',
    '<meta property="rendition:layout">pre-paginated</meta></metadata>',
  );

const withEmptySpine: Change = (entries) =>
  replaceInEntry(
    replaceInEntry(entries, OPF, '<itemref idref="ch1"/>', ''),
    OPF,
    '<itemref idref="ch2"/>',
    '',
  );

const withDanglingItemref: Change = (entries) =>
  replaceInEntry(entries, OPF, 'idref="ch2"', 'idref="nowhere"');

const withUnknownCipher: Change = (entries) =>
  withAddedEntry(entries, {
    name: ENCRYPTION,
    data: encryptionXml(UNKNOWN_CIPHER, CHAPTER_PATH),
  });

const withBrokenEncryption: Change = (entries) =>
  withAddedEntry(entries, { name: ENCRYPTION, data: '<encryption>' });

const withDeepEncryption: Change = (entries) =>
  withAddedEntry(entries, { name: ENCRYPTION, data: nested(IMPORT_MAX_XML_DEPTH + 1) });

const withDeepContainer: Change = (entries) =>
  withEntry(entries, CONTAINER, nested(IMPORT_MAX_XML_DEPTH + 1));

const withDeepOpf: Change = (entries) => withEntry(entries, OPF, nested(IMPORT_MAX_XML_DEPTH + 1));

const withoutContainer: Change = (entries) => withoutEntry(entries, CONTAINER);
const withoutOpf: Change = (entries) => withoutEntry(entries, OPF);
const withoutMimetype: Change = (entries) => withoutEntry(entries, 'mimetype');

/** フォントを難読化しただけの本（manifest にフォントを足し、字体の項目と encryption.xml を足す）。 */
function withObfuscatedFont(algorithm: string): Change {
  return (entries) => {
    const declared = replaceInEntry(
      entries,
      OPF,
      '</manifest>',
      '<item id="font" href="fonts/body.ttf" media-type="font/ttf"/></manifest>',
    );
    const withFont = withAddedEntry(declared, {
      name: FONT_PATH,
      data: new Uint8Array([0, 1, 2, 3]),
    });
    return withAddedEntry(withFont, {
      name: ENCRYPTION,
      data: encryptionXml(algorithm, FONT_PATH),
    });
  };
}

function applyAll(...changes: readonly Change[]): ZipEntry[] {
  return changes.reduce<ZipEntry[]>((entries, change) => change(entries), baseEntries());
}

// ---------------------------------------------------------------------------------------------

describe('inspectEpubSource：受理する本', () => {
  it('ふつうのリフロー型 EPUB 3 は受理し、OPF の名前（full-path のまま）と、書誌を返す', async () => {
    expect(await inspectEntries(baseEntries())).toEqual({
      ok: true,
      value: { packagePath: 'EPUB/package.opf', bibliography: BASE_BIBLIOGRAPHY },
    });
  });

  it('OPF が別の場所にあっても、container.xml の full-path のまま返す', async () => {
    const entries = replaceInEntry(
      renamedEntry(baseEntries(), OPF, 'OEBPS/content.opf'),
      CONTAINER,
      'full-path="EPUB/package.opf"',
      'full-path="OEBPS/content.opf"',
    );

    expect(await inspectEntries(entries)).toEqual({
      ok: true,
      value: { packagePath: 'OEBPS/content.opf', bibliography: BASE_BIBLIOGRAPHY },
    });
  });

  it('package の version が 3.1 でも、受理する', async () => {
    const entries = replaceInEntry(baseEntries(), OPF, 'version="3.0"', 'version="3.1"');

    expect((await inspectEntries(entries)).ok).toBe(true);
  });

  it('書誌は、OPF のとおりに返す（書名・著者・言語・ページ進行方向・表紙）', async () => {
    const entries = replaceInEntry(
      replaceInEntry(
        replaceInEntry(
          baseEntries(),
          OPF,
          '<dc:title>拒否用の本の土台 F-11</dc:title>',
          '<dc:title>別の書名</dc:title><dc:creator>共著者</dc:creator>',
        ),
        OPF,
        '<spine>',
        '<spine page-progression-direction="rtl">',
      ),
      OPF,
      '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
      '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>' +
        '<item id="cover" href="cover.jpg" media-type="image/jpeg" properties="cover-image"/>',
    );

    const result = await inspectEntries(entries);

    expect(result).toEqual({
      ok: true,
      value: {
        packagePath: 'EPUB/package.opf',
        bibliography: {
          title: '別の書名',
          authors: ['共著者', '試験用の著者'],
          language: 'ja',
          pageProgressionDirection: 'rtl',
          cover: {
            id: 'cover',
            href: 'cover.jpg',
            mediaType: 'image/jpeg',
            properties: ['cover-image'],
          },
        },
      },
    });
  });

  it.each([
    ['IDPF', IDPF_FONT],
    ['Adobe', ADOBE_FONT],
  ])(
    '%s の方式で、フォントを難読化しただけの本は、受理する（AC-03）',
    async (_label, algorithm) => {
      const result = await inspectEntries(applyAll(withObfuscatedFont(algorithm)));

      expect(result.ok).toBe(true);
    },
  );

  it('フォントの難読化だけの本は、ADEPT の rights.xml があっても受理する（権利情報だけでは断らない）', async () => {
    const entries = withAddedEntry(applyAll(withObfuscatedFont(IDPF_FONT)), {
      name: RIGHTS,
      data: adeptRights,
    });

    expect((await inspectEntries(entries)).ok).toBe(true);
  });
});

describe('inspectEpubSource：F-11 の拒否用の本（判定表の各行）', () => {
  it('F-11 は 11 冊で、拒否する本が 10 冊、受理する本が 1 冊（空の一覧で、試験が通ってしまわないように）', () => {
    expect(F11_BOOKS).toHaveLength(11);
    expect(F11_BOOKS.filter((book) => book.expectedReason === null)).toHaveLength(1);
  });

  it.each(F11_BOOKS.map((book) => [book.id, book] as const))(
    '%s は、決めた理由で断る（受理する本は、受理する）。入力は 1 回だけ閉じる',
    async (_id, book) => {
      const source = memorySource(book.epub);

      const result = await inspectEpubSource(source);

      if (book.expectedReason === null) {
        expect(result.ok).toBe(true);
      } else {
        expect(result).toEqual(rejected(book.expectedReason));
      }
      expect(source.closeCount()).toBe(1);
    },
  );
});

describe('inspectEpubSource：ZIP を開くときの失敗', () => {
  it('申告の大きさが上限を超える項目があれば、TOO_LARGE', async () => {
    const book = craftZip([
      { name: 'mimetype', data: 'application/epub+zip' },
      { name: 'big.bin', data: 'x', declaredSize: HUGE_DECLARED_BYTES },
    ]);
    const source = memorySource(book);

    expect(await inspectEpubSource(source)).toEqual(rejected('TOO_LARGE'));
    expect(source.closeCount()).toBe(1);
  });

  it('mimetype がなければ、ほかの不正（DRM）より先に NOT_EPUB', async () => {
    expect(await inspectEntries(applyAll(withoutMimetype, withLicense))).toEqual(
      rejected('NOT_EPUB'),
    );
  });
});

describe('inspectEpubSource：container.xml と OPF', () => {
  it('container.xml がなければ、CORRUPT', async () => {
    expect(await inspectEntries(applyAll(withoutContainer))).toEqual(rejected('CORRUPT'));
  });

  it.each([
    ['XML でない', 'これは XML ではありません'],
    ['ルートが container でない', '<notcontainer/>'],
    ['rootfile がない', `<container xmlns="${OCF_NS}"><rootfiles/></container>`],
  ])('container.xml が壊れている（%s）なら、CORRUPT', async (_label, text) => {
    expect(await inspectEntries(withEntry(baseEntries(), CONTAINER, text))).toEqual(
      rejected('CORRUPT'),
    );
  });

  it('container.xml に、OPF を指す rootfile がなければ、CORRUPT', async () => {
    const entries = replaceInEntry(
      baseEntries(),
      CONTAINER,
      'media-type="application/oebps-package+xml"',
      'media-type="application/pdf"',
    );

    expect(await inspectEntries(entries)).toEqual(rejected('CORRUPT'));
  });

  it('rootfile に full-path がなければ、CORRUPT', async () => {
    const entries = replaceInEntry(baseEntries(), CONTAINER, ' full-path="EPUB/package.opf"', '');

    expect(await inspectEntries(entries)).toEqual(rejected('CORRUPT'));
  });

  it('container.xml の入れ子が深すぎれば、TOO_LARGE', async () => {
    expect(await inspectEntries(applyAll(withDeepContainer))).toEqual(rejected('TOO_LARGE'));
  });

  it('full-path が指す項目がなければ、CORRUPT', async () => {
    expect(await inspectEntries(applyAll(withoutOpf))).toEqual(rejected('CORRUPT'));
  });

  it.each([
    ['先頭に /', '/EPUB/package.opf'],
    ['先頭に ./', './EPUB/package.opf'],
    ['大文字小文字が違う', 'EPUB/Package.opf'],
    ['% の符号', '%45PUB/package.opf'],
    ['別の場所', 'OEBPS/package.opf'],
  ])(
    'full-path の書き方が項目の名前と違う（%s）なら、直さず、CORRUPT（完全一致で探す）',
    async (_label, fullPath) => {
      const entries = replaceInEntry(
        baseEntries(),
        CONTAINER,
        'full-path="EPUB/package.opf"',
        `full-path="${fullPath}"`,
      );

      expect(await inspectEntries(entries)).toEqual(rejected('CORRUPT'));
    },
  );

  it.each([
    ['XML でない', 'これは XML ではありません'],
    ['ルートが package でない', '<notpackage/>'],
  ])('OPF が壊れている（%s）なら、CORRUPT', async (_label, text) => {
    expect(await inspectEntries(withEntry(baseEntries(), OPF, text))).toEqual(rejected('CORRUPT'));
  });

  it('OPF の入れ子が深すぎれば、TOO_LARGE', async () => {
    expect(await inspectEntries(applyAll(withDeepOpf))).toEqual(rejected('TOO_LARGE'));
  });

  it('package の version がなければ、INVALID_VERSION', async () => {
    const entries = replaceInEntry(baseEntries(), OPF, ' version="3.0"', '');

    expect(await inspectEntries(entries)).toEqual(rejected('INVALID_VERSION'));
  });
});

describe('inspectEpubSource：spine・固定レイアウト', () => {
  it('spine が空なら、CORRUPT', async () => {
    expect(await inspectEntries(applyAll(withEmptySpine))).toEqual(rejected('CORRUPT'));
  });

  it('itemref が、manifest にない id を指していれば、CORRUPT', async () => {
    expect(await inspectEntries(applyAll(withDanglingItemref))).toEqual(rejected('CORRUPT'));
  });

  it('manifest がなければ、CORRUPT', async () => {
    const entries = replaceInEntry(baseEntries(), OPF, '<manifest>', '<notmanifest>');

    expect(
      await inspectEntries(replaceInEntry(entries, OPF, '</manifest>', '</notmanifest>')),
    ).toEqual(rejected('CORRUPT'));
  });

  it('itemref が 1 つだけ固定レイアウトでも、FIXED_LAYOUT（1 か所でもあれば断る）', async () => {
    const entries = replaceInEntry(
      baseEntries(),
      OPF,
      '<itemref idref="ch2"/>',
      '<itemref idref="ch2" properties="rendition:layout-pre-paginated"/>',
    );

    expect(await inspectEntries(entries)).toEqual(rejected('FIXED_LAYOUT'));
  });

  it('package が reflowable と書いてあれば、固定レイアウトではない', async () => {
    const entries = replaceInEntry(
      baseEntries(),
      OPF,
      '</metadata>',
      '<meta property="rendition:layout">reflowable</meta></metadata>',
    );

    expect((await inspectEntries(entries)).ok).toBe(true);
  });
});

describe('inspectEpubSource：保護', () => {
  it.each([
    ['閉じていない要素', withBrokenEncryption, 'CORRUPT'],
    ['入れ子が深すぎる', withDeepEncryption, 'TOO_LARGE'],
  ] as const)('encryption.xml が読めない（%s）なら、%s', async (_label, change, reason) => {
    expect(await inspectEntries(applyAll(change))).toEqual(rejected(reason));
  });

  it('未知の方式の暗号化は、UNKNOWN_PROTECTION', async () => {
    expect(await inspectEntries(applyAll(withUnknownCipher))).toEqual(
      rejected('UNKNOWN_PROTECTION'),
    );
  });

  it('未知の方式の暗号化があっても、ADEPT の rights.xml が一緒なら、DRM', async () => {
    const entries = withAddedEntry(applyAll(withUnknownCipher), {
      name: RIGHTS,
      data: adeptRights,
    });

    expect(await inspectEntries(entries)).toEqual(rejected('DRM'));
  });

  it('license.lcpl があれば、encryption.xml がなくても DRM', async () => {
    expect(await inspectEntries(applyAll(withLicense))).toEqual(rejected('DRM'));
  });
});

describe('inspectEpubSource：判定の順序（複数の不正があるとき、表の順で最初の理由になる）', () => {
  it.each([
    ['container.xml がなく、DRM でもある', 'CORRUPT', [withLicense, withoutContainer]],
    ['OPF がなく、DRM でもある', 'CORRUPT', [withoutOpf, withLicense]],
    [
      'container.xml の入れ子が深すぎて、DRM でもある',
      'TOO_LARGE',
      [withDeepContainer, withLicense],
    ],
    ['OPF の入れ子が深すぎて、DRM でもある', 'TOO_LARGE', [withDeepOpf, withLicense]],
    ['EPUB 2 で、DRM でもある', 'UNSUPPORTED_VERSION', [withEpub2, withLicense]],
    ['版が不正で、DRM でもある', 'INVALID_VERSION', [withVersion30, withLicense]],
    [
      'EPUB 2 で、encryption.xml が壊れている',
      'UNSUPPORTED_VERSION',
      [withEpub2, withBrokenEncryption],
    ],
    ['EPUB 2 で、固定レイアウトでもある', 'UNSUPPORTED_VERSION', [withEpub2, withFixedLayoutMeta]],
    ['DRM で、spine が空でもある', 'DRM', [withLicense, withEmptySpine]],
    ['DRM で、固定レイアウトでもある', 'DRM', [withLicense, withFixedLayoutMeta]],
    [
      '未知の暗号化で、固定レイアウトでもある',
      'UNKNOWN_PROTECTION',
      [withUnknownCipher, withFixedLayoutMeta],
    ],
    [
      'encryption.xml が壊れていて、固定レイアウトでもある',
      'CORRUPT',
      [withBrokenEncryption, withFixedLayoutMeta],
    ],
    [
      'encryption.xml の入れ子が深すぎて、固定レイアウトでもある',
      'TOO_LARGE',
      [withDeepEncryption, withFixedLayoutMeta],
    ],
    ['spine が空で、固定レイアウトでもある', 'CORRUPT', [withEmptySpine, withFixedLayoutMeta]],
    [
      'itemref の指す先がなく、固定レイアウトでもある',
      'CORRUPT',
      [withDanglingItemref, withFixedLayoutMeta],
    ],
  ] as const)('%s → %s', async (_label, reason, changes) => {
    expect(await inspectEntries(applyAll(...changes))).toEqual(rejected(reason));
  });
});

describe('inspectEpubSource：読む項目', () => {
  /** 指定した項目の CRC-32 を、中身と合わない値にした本（その項目を読むと、CORRUPT になる）。 */
  function bookWithWrongCrc(names: readonly string[]): Buffer {
    const entries: CraftEntry[] = baseEntries().map((entry) => ({
      name: entry.name,
      data: entry.data,
      ...(names.includes(entry.name) ? { crc: WRONG_CRC } : {}),
    }));
    return craftZip(entries);
  }

  it('本文・目次の項目が壊れていても、読まないので、受理する', async () => {
    const book = bookWithWrongCrc([CHAPTER_PATH, 'EPUB/text/ch2.xhtml', 'EPUB/nav.xhtml']);

    expect((await inspectEpubSource(memorySource(book))).ok).toBe(true);
  });

  it.each([CONTAINER, OPF])('判定が読む項目（%s）が壊れていれば、CORRUPT', async (name) => {
    const book = bookWithWrongCrc([name]);

    expect(await inspectEpubSource(memorySource(book))).toEqual(rejected('CORRUPT'));
  });

  it('encryption.xml が壊れていれば（読むので）、CORRUPT', async () => {
    const entries: CraftEntry[] = withAddedEntry(baseEntries(), {
      name: ENCRYPTION,
      data: encryptionXml(IDPF_FONT, FONT_PATH),
    }).map((entry) => ({
      name: entry.name,
      data: entry.data,
      ...(entry.name === ENCRYPTION ? { crc: WRONG_CRC } : {}),
    }));

    expect(await inspectEpubSource(memorySource(craftZip(entries)))).toEqual(rejected('CORRUPT'));
  });
});

describe('inspectEpubSource：入力を閉じること', () => {
  const CLOSE_FAILURE = new Error('閉じるときの失敗（試験用）');

  /** 閉じるときに、失敗する入力（閉じる処理そのものは、元の入力に任せる）。 */
  function withFailingClose(source: FakeSource): FakeSource {
    return {
      ...source,
      close: async () => {
        await source.close();
        throw CLOSE_FAILURE;
      },
    };
  }

  /** 閉じる処理を、`release` が呼ばれるまで止める入力（閉じ終わる前に返ってこないことを確かめる）。 */
  function deferredClose(source: FakeSource): {
    source: FakeSource;
    release: () => void;
    closeStarted: () => boolean;
    closeFinished: () => boolean;
  } {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = false;
    let finished = false;
    return {
      source: {
        ...source,
        close: async () => {
          started = true;
          await gate;
          await source.close();
          finished = true;
        },
      },
      release: () => {
        release();
      },
      closeStarted: () => started,
      closeFinished: () => finished,
    };
  }

  /** タイマーを使わず、待っている処理（マイクロタスク）が進み終わるまで、イベントループを 1 周させる。 */
  function flushEventLoop(): Promise<void> {
    return new Promise((resolve) => {
      setImmediate(resolve);
    });
  }

  /** ZIP を開くまでに、入力が受けた読み出しの数。 */
  async function readsDuringOpen(bytes: Uint8Array): Promise<number> {
    const source = memorySource(bytes);
    const opened = await openEpubZip(source);
    if (!opened.ok) {
      throw new Error(`開けるはずの本が、${opened.error} で開けませんでした`);
    }
    const count = source.reads().length;
    await opened.value.close();
    return count;
  }

  it('成功したときも、理由を返したときも、入力を 1 回だけ閉じる', async () => {
    const accepted = memorySource(zipBytes(baseEntries()));
    const refused = memorySource(zipBytes(applyAll(withEpub2)));

    expect((await inspectEpubSource(accepted)).ok).toBe(true);
    expect(await inspectEpubSource(refused)).toEqual(rejected('UNSUPPORTED_VERSION'));
    expect(accepted.closeCount()).toBe(1);
    expect(refused.closeCount()).toBe(1);
  });

  it('入力の読み出しが、どの依頼で失敗しても、その例外をそのまま投げ、入力を 1 回閉じる', async () => {
    const bytes = zipBytes(baseEntries());
    const probe = memorySource(bytes);
    expect((await inspectEpubSource(probe)).ok).toBe(true);
    const total = probe.reads().length;
    // 失敗させる依頼が、1 つもないと、下の繰り返しが空になり、何も確かめずに通ってしまう
    expect(total).toBeGreaterThan(0);

    for (let index = 0; index < total; index += 1) {
      const source = memorySource(bytes, (call) => call.index === index);

      await expect(inspectEpubSource(source)).rejects.toBe(SOURCE_FAILURE);
      expect(source.closeCount()).toBe(1);
    }
  });

  it('ZIP を開いたあとの読み出しの例外は、閉じるときの失敗より、元の例外を優先して投げる', async () => {
    const bytes = zipBytes(baseEntries());
    const probe = memorySource(bytes);
    await inspectEpubSource(probe);
    const opened = await readsDuringOpen(bytes);
    const total = probe.reads().length;
    // 開いたあとに読む依頼が、1 つもないと、下の繰り返しが空になり、何も確かめずに通ってしまう
    expect(total).toBeGreaterThan(opened);

    for (let index = opened; index < total; index += 1) {
      const source = withFailingClose(memorySource(bytes, (call) => call.index === index));

      await expect(inspectEpubSource(source)).rejects.toBe(SOURCE_FAILURE);
    }
  });

  it.each([
    ['成功', () => zipBytes(baseEntries()), undefined],
    ['理由を返す失敗', () => zipBytes(applyAll(withEpub2)), undefined],
    ['読み出しの例外', () => zipBytes(baseEntries()), 'after-open'],
  ] as const)(
    '%s のときも、入力を閉じ終わってから返す（閉じるのを待たずに返さない）',
    async (_label, book, failure) => {
      const bytes = book();
      const failingRead = failure === undefined ? -1 : await readsDuringOpen(bytes); // 開いたあとの、最初の依頼を失敗させる
      const gate = deferredClose(memorySource(bytes, (call) => call.index === failingRead));
      let settled = false;

      const promise = inspectEpubSource(gate.source).finally(() => {
        settled = true;
      });
      // 閉じるのを止めたまま、イベントループを回しても、返ってこない
      await flushEventLoop();
      expect(gate.closeStarted()).toBe(true);
      expect(settled).toBe(false);

      gate.release();
      if (failure === undefined) {
        await expect(promise).resolves.toBeDefined();
      } else {
        await expect(promise).rejects.toBe(SOURCE_FAILURE);
      }
      expect(gate.closeFinished()).toBe(true);
    },
  );

  it('成功したあと・理由を返したあとの、閉じるときの失敗は、そのまま投げる（隠さない）', async () => {
    const accepted = withFailingClose(memorySource(zipBytes(baseEntries())));
    const refused = withFailingClose(memorySource(zipBytes(applyAll(withEpub2))));

    await expect(inspectEpubSource(accepted)).rejects.toBe(CLOSE_FAILURE);
    await expect(inspectEpubSource(refused)).rejects.toBe(CLOSE_FAILURE);
  });
});

describe('inspectEpub：本物のファイル', () => {
  let directory = '';

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'epub-reader-inspect-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  function writeBook(name: string, bytes: Uint8Array): string {
    const path = join(directory, name);
    writeFileSync(path, bytes);
    return path;
  }

  it.each(F11_BOOKS.map((book) => [book.id, book] as const))(
    'F-11 の %s を、ファイルで渡しても、決めた理由で断る（受理する本は、受理する）',
    async (_id, book) => {
      const path = writeBook(`${book.id}.epub`, book.epub);

      const result = await inspectEpub(path);

      if (book.expectedReason === null) {
        expect(result.ok).toBe(true);
      } else {
        expect(result).toEqual(rejected(book.expectedReason));
      }
    },
  );

  it('パスは、直さずに使う（前後に空白のある名前のファイルも開ける）', async () => {
    const path = writeBook(' spaced name.epub ', zipBytes(baseEntries()));

    expect((await inspectEpub(path)).ok).toBe(true);
  });

  it('受理する本では、OPF の名前と書誌を返す', async () => {
    const path = writeBook('book.epub', zipBytes(baseEntries()));

    expect(await inspectEpub(path)).toEqual({
      ok: true,
      value: { packagePath: 'EPUB/package.opf', bibliography: BASE_BIBLIOGRAPHY },
    });
  });

  it('ファイルがなければ ENOENT、ディレクトリなら EISDIR の例外を投げる（判定の理由にしない）', async () => {
    const folder = join(directory, 'folder');
    mkdirSync(folder);

    await expect(inspectEpub(join(directory, 'nothing.epub'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await expect(inspectEpub(folder)).rejects.toMatchObject({ code: 'EISDIR' });
  });

  it('成功も、理由を返す失敗も、例外も繰り返して、開いたままの記述子が増えない', async () => {
    const good = writeBook('good.epub', zipBytes(baseEntries()));
    const epub2 = writeBook('epub2.epub', zipBytes(applyAll(withEpub2)));
    const pdf = writeBook('book.pdf', Buffer.from('%PDF-1.7\n'));
    const folder = join(directory, 'folder');
    mkdirSync(folder);
    const before = openFdCount();

    for (let cycle = 0; cycle < CYCLES; cycle += 1) {
      expect((await inspectEpub(good)).ok).toBe(true);
      expect(await inspectEpub(epub2)).toEqual(rejected('UNSUPPORTED_VERSION'));
      expect(await inspectEpub(pdf)).toEqual(rejected('NOT_EPUB'));
      await expect(inspectEpub(folder)).rejects.toMatchObject({ code: 'EISDIR' });
    }

    expect(openFdCount() - before).toBeLessThanOrEqual(FD_TOLERANCE);
  });
});
