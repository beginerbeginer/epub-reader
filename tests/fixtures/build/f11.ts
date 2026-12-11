import type { ImportRejectReason } from '../../../src/shared/types/import.ts';
import { epubEntries, fixtureIdentifier, PACKAGE_PATH, type EpubSpec } from './epub.ts';
import { navDocument, xhtmlDocument } from './xhtml.ts';
import { writeZip, type ZipEntry } from './zip.ts';

// F-11 拒否用セット（docs/05 §3.1、§3.2）の生成。M2-07a で作る。
//
// 取り込みの判定（詳細設計§9）が、判定表の行ごとに、決めた理由で断ることを確かめる材料。
// すべての本を、ふつうのリフロー型 EPUB 3（土台。章が 2 つ）から、決めた1か所だけを変えて作る。
// 1冊が、理由のわからない複数の不正を持つと、断った理由が、決めた不正のせいだと言えなくなるため。
// 土台との違いが、その1か所だけであることは、f11.test.ts が、独立した読み手（readers.ts）で確かめる。
//
// 11 冊のうち、10 冊は拒否する本。残る 1 冊（rights.xml だけ）は、見た目が DRM に近いが、拒否しない本
// （権利情報だけでは拒否しない。基本設計§7.1）。拒否しない理由も、判定の試験が確かめる行なので、同じ一覧に入れる。
//
// あえてやらなかったこと：
// - 本物の保護（LCP のライセンス、ADEPT の暗号化）を作らない。判定が見るのは、ファイルの有無、暗号化の方式の値、
//   名前空間だけで、復号はしない（取り込みで暗号化された資源を読むことはない）。本物の鍵や署名を入れると、
//   実在の事業者の仕組みを、リポジトリに入れることになる。LCP のライセンスは、決まった形の仮のJSON、
//   ADEPT の rights.xml は、名前空間だけを持つ仮の文書にした。提供元の名前には、予約された `.invalid` を使う。
// - EPUB 2 の本を、本物の EPUB 2 の形（NCX の目次など）にしない。判定が見るのは、OPF の version の値だけ。
//   ほかも違えば、断った理由が、版のせいだと言えなくなる。
// - 破損した ZIP を、バイトを書き換えて作らない。土台の ZIP の、中央ディレクトリより前だけを残す
//   （ダウンロードが途中で切れた形）。書き換えは、どのバイトを壊したかで、読み手ごとに結果が分かれる。
// - 判定の上限（項目数、展開後の大きさ）を超える本は、ここに入れない。大きな本は、生成にも読むにも時間がかかり、
//   上限は、判定の試験が、その場で小さな値を指定して確かめる（M2-07b）。
// - 土台に EPUBCheck をかけない。拒否用の本は、意図した不正を含むので、検査の対象にしない（docs/05 §3.2）。

const ID = 'F-11';
const TITLE = '拒否用の本の土台 F-11';
const CREATOR = '試験用の著者';
const LANGUAGE = 'ja';
const XHTML_TYPE = 'application/xhtml+xml';

const CONTAINER_PATH = 'META-INF/container.xml';
const ENCRYPTION_PATH = 'META-INF/encryption.xml';
const RIGHTS_PATH = 'META-INF/rights.xml';
const LICENSE_PATH = 'META-INF/license.lcpl';

/** 暗号化が指す、本の中の資源（container.xml からの相対ではなく、ZIP の中の場所）。 */
const ENCRYPTED_RESOURCE = 'EPUB/text/ch1.xhtml';

/** W3C の XML 暗号化の AES-128-CBC。IDPF・Adobe のフォント難読化ではない、ふつうの暗号化の方式。 */
const AES128_CBC_ALGORITHM = 'http://www.w3.org/2001/04/xmlenc#aes128-cbc';
/** どの仕様にもない方式。予約されたドメイン（.invalid）に置いた。 */
const UNKNOWN_ALGORITHM = 'http://example.invalid/unknown-cipher';
const ADEPT_NAMESPACE = 'http://ns.adobe.com/adept';

/** 終端レコードの大きさと、その中の「中央ディレクトリの位置」の場所（zip.ts は、コメントを付けない）。 */
const END_RECORD_SIZE = 22;
const END_RECORD_CENTRAL_OFFSET = 16;

const CHAPTERS = [
  { id: 'ch1', href: 'text/ch1.xhtml', title: '第1章', heading: 'ch-1', paragraph: 'p-1-1' },
  { id: 'ch2', href: 'text/ch2.xhtml', title: '第2章', heading: 'ch-2', paragraph: 'p-2-1' },
] as const;

/** 土台の仕様。F-11 のどの本も、ここから作る。 */
function baseSpec(): EpubSpec {
  return {
    identifier: fixtureIdentifier(ID),
    title: TITLE,
    language: LANGUAGE,
    creators: [CREATOR],
    resources: [
      {
        id: 'nav',
        href: 'nav.xhtml',
        mediaType: XHTML_TYPE,
        properties: ['nav'],
        data: navDocument({
          title: '目次',
          language: LANGUAGE,
          toc: CHAPTERS.map((chapter) => ({ title: chapter.title, href: chapter.href })),
        }),
      },
      ...CHAPTERS.map((chapter) => ({
        id: chapter.id,
        href: chapter.href,
        mediaType: XHTML_TYPE,
        data: xhtmlDocument({
          title: chapter.title,
          language: LANGUAGE,
          body: [
            `<h1 id="${chapter.heading}">${chapter.title}</h1>`,
            `<p id="${chapter.paragraph}">これは、取り込みの判定を確かめるための、拒否用の本の土台です。</p>`,
          ].join('\n'),
        }),
      })),
    ],
    spine: CHAPTERS.map((chapter) => chapter.id),
  };
}

/** F-11 の土台（拒否の理由がない、ふつうのリフロー型 EPUB 3）。 */
export interface F11Base {
  readonly spec: EpubSpec;
  /** ZIP の項目の並び。writeZip に渡せば、土台の EPUB になる。 */
  readonly entries: readonly ZipEntry[];
}

export function f11Base(): F11Base {
  const spec = baseSpec();
  return { spec, entries: epubEntries(spec) };
}

/** F-11 の本 1 冊。 */
export interface RejectBook {
  /** 本の名前（`F-11-epub2` など）。ファイル名の元になる。 */
  readonly id: string;
  readonly epub: Uint8Array;
  /** 土台から変えた、1か所。 */
  readonly defect: string;
  /** 判定が返すはずの拒否の理由。拒否しない本（受理する本）は null。 */
  readonly expectedReason: ImportRejectReason | null;
}

// ---------------------------------------------------------------------------------------------
// 土台の変え方
// ---------------------------------------------------------------------------------------------

/** 1か所だけ置き換える。置き換える前の文字列が、ちょうど1つでなければ、例外にする（何も変わらない本を作らない）。 */
function replaceOnce(text: string, from: string, to: string): string {
  const parts = text.split(from);
  if (parts.length !== 2) {
    throw new Error(
      `${JSON.stringify(from)} が、ちょうど1つではない（${String(parts.length - 1)} 個）`,
    );
  }
  return text.replace(from, () => to);
}

function textOf(entry: ZipEntry): string {
  return typeof entry.data === 'string' ? entry.data : Buffer.from(entry.data).toString('utf8');
}

/** パッケージ文書（OPF）の文字列を変える。 */
function changeOpf(
  entries: readonly ZipEntry[],
  change: (opf: string) => string,
): readonly ZipEntry[] {
  let changed = 0;
  const result = entries.map((entry) => {
    if (entry.name !== PACKAGE_PATH) {
      return entry;
    }
    changed += 1;
    return { name: entry.name, data: change(textOf(entry)) };
  });
  if (changed !== 1) {
    throw new Error(`${PACKAGE_PATH} が、ちょうど1つではない（${String(changed)} 個）`);
  }
  return result;
}

/** container.xml のすぐ後ろに、項目を足す（META-INF の項目は、container.xml の仲間として並べる）。 */
function addToMetaInf(
  entries: readonly ZipEntry[],
  added: readonly ZipEntry[],
): readonly ZipEntry[] {
  const index = entries.findIndex((entry) => entry.name === CONTAINER_PATH);
  if (index < 0) {
    throw new Error(`${CONTAINER_PATH} がない`);
  }
  return [...entries.slice(0, index + 1), ...added, ...entries.slice(index + 1)];
}

/** 暗号化の記述（encryption.xml）。資源を1つだけ、与えた方式で暗号化したことにする。 */
function encryptionXml(algorithm: string, resource: string): string {
  return (
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">',
      '  <enc:EncryptedData>',
      `    <enc:EncryptionMethod Algorithm="${algorithm}"/>`,
      '    <enc:CipherData>',
      `      <enc:CipherReference URI="${resource}"/>`,
      '    </enc:CipherData>',
      '  </enc:EncryptedData>',
      '</encryption>',
    ].join('\n') + '\n'
  );
}

/** Adobe ADEPT の名前空間を持つ、仮の rights.xml（権利情報）。接頭辞つきの形で書く。 */
function adeptRightsXml(): string {
  return (
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      `<adept:rights xmlns:adept="${ADEPT_NAMESPACE}">`,
      '  <adept:licenseToken>',
      `    <adept:resource>${fixtureIdentifier('F-11-rights')}</adept:resource>`,
      '  </adept:licenseToken>',
      '</adept:rights>',
    ].join('\n') + '\n'
  );
}

/** 決まった形の、仮の LCP のライセンス。判定が見るのは、このファイルがあることだけ。 */
function lcpLicenseJson(): string {
  return (
    JSON.stringify(
      {
        id: fixtureIdentifier('F-11-lcp'),
        issued: '2026-01-01T00:00:00Z',
        provider: 'https://lcp.example.invalid/',
      },
      null,
      2,
    ) + '\n'
  );
}

/** PDF の先頭バイトで始まる、ZIP でないファイル（ごく小さな PDF の形。参照の表は付けない）。 */
function pdfBytes(): Buffer {
  return Buffer.concat([
    Buffer.from('%PDF-1.4\n', 'latin1'),
    // 2行目：バイナリを含むことを示す印（PDF の慣習。先頭が ZIP の署名でないことは、ここに関わらない）
    Buffer.from([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]),
    Buffer.from(
      [
        '1 0 obj',
        '<< /Type /Catalog /Pages 2 0 R >>',
        'endobj',
        '2 0 obj',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        'endobj',
        '3 0 obj',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
        'endobj',
        'trailer',
        '<< /Root 1 0 R >>',
        '%%EOF',
        '',
      ].join('\n'),
      'latin1',
    ),
  ]);
}

/** 途中で切れた ZIP：土台の ZIP の、中央ディレクトリより前だけ。先頭は ZIP の署名のまま。 */
function truncatedZip(entries: readonly ZipEntry[]): Buffer {
  const zip = writeZip(entries);
  const centralOffset = zip.readUInt32LE(zip.length - END_RECORD_SIZE + END_RECORD_CENTRAL_OFFSET);
  return zip.subarray(0, centralOffset);
}

/** F-11 の本。並びは、判定の順序（詳細設計§9.2）に近い順。 */
export function buildF11(): RejectBook[] {
  const { entries } = f11Base();
  const rightsEntry: ZipEntry = { name: RIGHTS_PATH, data: adeptRightsXml() };

  return [
    {
      id: 'F-11-not-epub',
      epub: pdfBytes(),
      defect: 'PDF の先頭バイトで始まる、ZIP でないファイル',
      expectedReason: 'NOT_EPUB',
    },
    {
      id: 'F-11-corrupt-zip',
      epub: truncatedZip(entries),
      defect: '中央ディレクトリと終端の記録がない（ZIP が途中で切れている）',
      expectedReason: 'CORRUPT',
    },
    {
      id: 'F-11-no-mimetype',
      epub: writeZip(entries.filter((entry) => entry.name !== 'mimetype')),
      defect: 'mimetype の項目がない',
      expectedReason: 'NOT_EPUB',
    },
    {
      id: 'F-11-epub2',
      epub: writeZip(
        changeOpf(entries, (opf) => replaceOnce(opf, 'version="3.0"', 'version="2.0"')),
      ),
      defect: 'OPF の version が 2.0',
      expectedReason: 'UNSUPPORTED_VERSION',
    },
    {
      id: 'F-11-version-30',
      epub: writeZip(
        changeOpf(entries, (opf) => replaceOnce(opf, 'version="3.0"', 'version="30"')),
      ),
      defect: 'OPF の version が 30（版の形が不正）',
      expectedReason: 'INVALID_VERSION',
    },
    {
      id: 'F-11-fixed-all',
      epub: writeZip(
        changeOpf(entries, (opf) =>
          replaceOnce(
            opf,
            '  </metadata>',
            '    <meta property="rendition:layout">pre-paginated</meta>\n  </metadata>',
          ),
        ),
      ),
      defect: 'パッケージ全体が固定レイアウト（rendition:layout が pre-paginated）',
      expectedReason: 'FIXED_LAYOUT',
    },
    {
      id: 'F-11-fixed-partial',
      epub: writeZip(
        changeOpf(entries, (opf) =>
          replaceOnce(
            opf,
            '<itemref idref="ch2"/>',
            '<itemref idref="ch2" properties="rendition:layout-pre-paginated"/>',
          ),
        ),
      ),
      defect:
        '章 2 の spine 項目だけが固定レイアウト（itemref の properties に rendition:layout-pre-paginated）',
      expectedReason: 'FIXED_LAYOUT',
    },
    {
      id: 'F-11-lcp',
      epub: writeZip(addToMetaInf(entries, [{ name: LICENSE_PATH, data: lcpLicenseJson() }])),
      defect: 'LCP のライセンスファイル（META-INF/license.lcpl）がある',
      expectedReason: 'DRM',
    },
    {
      id: 'F-11-adobe-drm',
      epub: writeZip(
        addToMetaInf(entries, [
          { name: ENCRYPTION_PATH, data: encryptionXml(AES128_CBC_ALGORITHM, ENCRYPTED_RESOURCE) },
          rightsEntry,
        ]),
      ),
      defect: '字体でない資源の暗号化（encryption.xml）と、Adobe ADEPT の rights.xml がある',
      expectedReason: 'DRM',
    },
    {
      id: 'F-11-unknown-protection',
      epub: writeZip(
        addToMetaInf(entries, [
          { name: ENCRYPTION_PATH, data: encryptionXml(UNKNOWN_ALGORITHM, ENCRYPTED_RESOURCE) },
        ]),
      ),
      defect: '未知の方式の暗号化（encryption.xml）がある',
      expectedReason: 'UNKNOWN_PROTECTION',
    },
    {
      id: 'F-11-rights-only',
      epub: writeZip(addToMetaInf(entries, [rightsEntry])),
      defect: 'rights.xml だけがある（暗号化はない。拒否しない）',
      expectedReason: null,
    },
  ];
}
