import { createHash } from 'node:crypto';
import { writeZip, type ZipEntry } from './zip.ts';

// 合成EPUBの組み立て（docs/05 §3.2）：mimetype、META-INF/container.xml、パッケージ文書（OPF）と、
// 資源（本文、目次、画像、CSS など）を、ZIP の項目の並びにする。
//
// 本文や目次の中身（XHTML）は、この部品の仕事ではない。F-03 などの生成の側が作って、資源として渡す。
//
// あえてやらなかったこと：
// - EPUB の仕様に合っているかの検査（nav がちょうど1つ、dcterms:modified の書式、リンク先の存在など）。
//   それは EPUBCheck の仕事で、M0-07c で、生成した本を実際に検査する。ここでは、組み立て自体の
//   取り違え（id や href の重複、spine が未登録の id を指す）だけを、すぐ例外にする。
//   仕様に合わない本は、拒否用の本（F-11）に要るので、検査で作れなくしない。
// - XML の読み書きの依存（fast-xml-parser など）を足さない。OPF は小さく形が決まっているので、
//   文字列で組み立て、試験は期待する全文と比べる。
// - 日時（dcterms:modified）と識別子を、乱数や今の時刻から作らない。固定値と、名前から決まる UUID にする。

/** パッケージ文書と資源を置くフォルダ。 */
const PACKAGE_DIRECTORY = 'EPUB';
/** ZIP の中のパッケージ文書の場所。container.xml がここを指す。 */
export const PACKAGE_PATH = `${PACKAGE_DIRECTORY}/package.opf`;
/** 更新日時の既定値。今の時刻にすると、書くたびにバイト列が変わる。 */
export const DEFAULT_MODIFIED = '2026-01-01T00:00:00Z';

const MIMETYPE = 'application/epub+zip';
/** fixtureIdentifier の名前空間。UUID v5 の入力にする、ずっと変えない値（変えると、全部の識別子が変わる）。 */
const FIXTURE_NAMESPACE = '4d3f0a3e-8a7b-5c11-9e2d-6f1b7a0c5e42';

/** パッケージの中の資源（マニフェストの1項目と、ZIP の1項目）。 */
export interface EpubResource {
  /** マニフェストの id。spine が指す。 */
  readonly id: string;
  /**
   * パッケージ文書からの相対の場所（例：`text/ch1.xhtml`）。ZIP の中では `EPUB/` の下に置く。
   * 絶対URL（`https://…`）なら、EPUB の外にある資源（リモート資源）。マニフェストにだけ書き、ZIP には入れない。
   */
  readonly href: string;
  readonly mediaType: string;
  /** 中身。リモート資源（絶対URL）では使われない（空でよい）。 */
  readonly data: string | Uint8Array;
  /** マニフェストの properties（`nav`、`cover-image`、`svg` など）。 */
  readonly properties?: readonly string[];
}

export interface EpubSpec {
  /** dc:identifier。 */
  readonly identifier: string;
  readonly title: string;
  /** dc:language。 */
  readonly language: string;
  readonly creators?: readonly string[];
  /** dcterms:modified（`2026-01-01T00:00:00Z` の形）。省略すると DEFAULT_MODIFIED。 */
  readonly modified?: string;
  /** spine の page-progression-direction。省略すると、書かない。 */
  readonly pageProgressionDirection?: 'ltr' | 'rtl';
  readonly resources: readonly EpubResource[];
  /** 読む順。マニフェストの id を並べる。 */
  readonly spine: readonly string[];
}

function lines(...text: string[]): string {
  return text.join('\n') + '\n';
}

/** XML の文字データ・属性値に入れる文字列にする（& < > " を実体参照にする）。 */
export function escapeXml(text: string): string {
  // & を最初に。あとにすると、ほかの置き換えで増えた & まで変えてしまう
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function containerXml(): string {
  return lines(
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">',
    '  <rootfiles>',
    `    <rootfile full-path="${PACKAGE_PATH}" media-type="application/oebps-package+xml"/>`,
    '  </rootfiles>',
    '</container>',
  );
}

function checkSpec(spec: EpubSpec): void {
  const ids = new Set<string>();
  const hrefs = new Set<string>();
  for (const resource of spec.resources) {
    if (ids.has(resource.id)) {
      throw new Error(`資源の id が重複している：${resource.id}`);
    }
    if (hrefs.has(resource.href)) {
      throw new Error(`資源の href が重複している：${resource.href}`);
    }
    ids.add(resource.id);
    hrefs.add(resource.href);
  }
  for (const idref of spec.spine) {
    if (!ids.has(idref)) {
      throw new Error(`spine が、マニフェストにない id を指している：${idref}`);
    }
  }
}

/** パッケージ文書（OPF、EPUB 3.0）。仕様の取り違え（id・href の重複、spine の未登録の id）は、例外にする。 */
export function packageOpf(spec: EpubSpec): string {
  checkSpec(spec);

  const metadata = [
    `    <dc:identifier id="pub-id">${escapeXml(spec.identifier)}</dc:identifier>`,
    `    <dc:title>${escapeXml(spec.title)}</dc:title>`,
    `    <dc:language>${escapeXml(spec.language)}</dc:language>`,
    ...(spec.creators ?? []).map((creator) => `    <dc:creator>${escapeXml(creator)}</dc:creator>`),
    `    <meta property="dcterms:modified">${escapeXml(spec.modified ?? DEFAULT_MODIFIED)}</meta>`,
  ];

  const manifest = spec.resources.map((resource) => {
    const properties = resource.properties ?? [];
    const attribute =
      properties.length > 0 ? ` properties="${escapeXml(properties.join(' '))}"` : '';
    return `    <item id="${escapeXml(resource.id)}" href="${escapeXml(resource.href)}" media-type="${escapeXml(resource.mediaType)}"${attribute}/>`;
  });

  const direction =
    spec.pageProgressionDirection === undefined
      ? ''
      : ` page-progression-direction="${spec.pageProgressionDirection}"`;
  const itemrefs = spec.spine.map((id) => `    <itemref idref="${escapeXml(id)}"/>`);

  return lines(
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id">',
    '  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">',
    ...metadata,
    '  </metadata>',
    '  <manifest>',
    ...manifest,
    '  </manifest>',
    `  <spine${direction}>`,
    ...itemrefs,
    '  </spine>',
    '</package>',
  );
}

/** スキーム（`https:` など）で始まる、絶対URLか。`text/a:b.xhtml` のように、コロンの前に `/` があれば、相対。 */
function isAbsoluteUrl(href: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(href);
}

/**
 * ZIP の項目の並びにする。先頭は mimetype（EPUB の決まり）、次が container.xml、パッケージ文書、
 * 資源（与えた順）。F-11 のように、ほかの項目（暗号化の記述など）を足したいときは、
 * この並びのあとに足して、writeZip に渡す。
 * 絶対URLの資源（リモート資源）は、パッケージ文書のマニフェストにだけ書き、項目にしない。
 */
export function epubEntries(spec: EpubSpec): ZipEntry[] {
  return [
    { name: 'mimetype', data: MIMETYPE },
    { name: 'META-INF/container.xml', data: containerXml() },
    { name: PACKAGE_PATH, data: packageOpf(spec) },
    ...spec.resources
      .filter((resource) => !isAbsoluteUrl(resource.href))
      .map((resource) => ({
        name: `${PACKAGE_DIRECTORY}/${resource.href}`,
        data: resource.data,
      })),
  ];
}

/** EPUB のバイト列。同じ仕様から、同じバイト列になる。 */
export function buildEpub(spec: EpubSpec): Buffer {
  return writeZip(epubEntries(spec));
}

/**
 * 名前から決まる UUID（RFC 4122 の版 5）。名前空間の UUID のバイト列と、名前（UTF-8）をつないで
 * SHA-1 にかけ、先頭の16バイトに、版と変種の印を入れる。
 * SHA-1 は、この規格が決めている。安全な暗号に使う値ではなく、試験用の識別子を決まった値にするためだけに使う。
 */
export function uuidV5(namespace: string, name: string): string {
  const namespaceBytes = Buffer.from(namespace.replaceAll('-', ''), 'hex');
  if (namespaceBytes.length !== 16) {
    throw new RangeError(`名前空間が UUID（16バイト）でない：${namespace}`);
  }
  const bytes = createHash('sha1')
    .update(namespaceBytes)
    .update(name, 'utf8')
    .digest()
    .subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50; // 版 5
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80; // 変種 10xx
  const text = bytes.toString('hex');
  return [
    text.slice(0, 8),
    text.slice(8, 12),
    text.slice(12, 16),
    text.slice(16, 20),
    text.slice(20),
  ].join('-');
}

/** 本の名前（`F-03` など）から決まる、dc:identifier に使う `urn:uuid:…`。 */
export function fixtureIdentifier(name: string): string {
  return `urn:uuid:${uuidV5(FIXTURE_NAMESPACE, name)}`;
}
