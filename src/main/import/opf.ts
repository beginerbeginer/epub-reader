// OPF（package document）から、版・manifest と spine・レイアウト・書誌を読む（詳細設計§9.6.4〜9.6.7。M2-07c1）。
// 木（xml.ts）を受け取る関数で、ファイルにも ZIP にも触らない。保護の判定（M2-07c2）と、href の解決・表紙の取り出し（M2-08）は、しない。
//
// あえてやらなかったこと：
// - 名前空間を見ない探し方（接頭辞つきの名前での一致、要素をどの深さでも探すこと）。foliate-js は、名前空間つきで探す。
//   判定が、描く側と違う要素を見ると、判定した本と、開く本が食い違う。標準の位置（package の直下の manifest など）だけを見る。
// - 属性の値の補正（前後の空白を除く、小文字にそろえる）。書いてあるとおりに使う。version も properties も、そろえて通すと、
//   本を開く側（foliate-js）が受け付けない書き方を、取り込みが通してしまう。例外は、書誌の文字列（表示用）だけ。
// - id の重複・manifest の項目の属性の欠落の検査。本を開く側が受け入れるので、取り込みで断らない。itemref の指す先が、
//   あることだけを確かめる。
// - package の `prefix` 属性による、接頭辞の読み替え（`rendition:` を別の接頭辞に結びつける書き方）。EPUB 3 が
//   あらかじめ決めている接頭辞（`rendition:`）だけを見る。
// - guide の `reference type="cover"` を、表紙として見ること。EPUB 2 の古い書き方で、foliate-js は見るが、取り込みの書誌では
//   見ない（その本は、一覧に、表紙なしで出る。読むことには影響しない）。
// - 正規表現で、前後の空白を除くこと。`\s+$` の形は、空白が長く続く文字列（最大 16 MB）で、時間が二乗で増える。1 文字ずつ見る。
import { err, ok } from '../../shared/result.ts';
import type { Result } from '../../shared/result.ts';
import type { PageProgressionDirection } from '../../shared/types/book.ts';
import { attributeValue, childrenOf } from './xml.ts';
import type { XmlElement } from './xml.ts';

/** OPF の名前空間。 */
const OPF_NAMESPACE = 'http://www.idpf.org/2007/opf';
/** Dublin Core（dc:）の名前空間。 */
const DC_NAMESPACE = 'http://purl.org/dc/elements/1.1/';

/** 取り込める package の版。EPUB 3.0 と 3.1（基本設計§7.1）。 */
const SUPPORTED_VERSIONS = ['3.0', '3.1'] as const;

/** 版の形（数字.数字。ASCII の数字だけ）。3.0・3.1 以外で、この形なら「対応していない版」、そうでなければ「版の書き方が不正」。 */
const VERSION_SHAPE = /^[0-9]+\.[0-9]+$/;

/** XML の空白（半角の空白・タブ・改行・CR）の連なり。全角の空白・U+00A0 は含まない。 */
const XML_WHITESPACE_RUN = /[ \t\r\n]+/;
const XML_WHITESPACE_RUN_GLOBAL = /[ \t\r\n]+/g;

/** 固定レイアウトを表す、package の meta の値と、itemref の properties の語。 */
const LAYOUT_PROPERTY = 'rendition:layout';
const FIXED_LAYOUT_VALUE = 'pre-paginated';
const FIXED_LAYOUT_ITEMREF_TOKEN = 'rendition:layout-pre-paginated';

const COVER_IMAGE_TOKEN = 'cover-image';

const PAGE_PROGRESSION_DIRECTIONS: readonly PageProgressionDirection[] = ['ltr', 'rtl', 'default'];

/** manifest の項目。属性がなければ `''`（`properties` は `[]`）。href は、OPF からの相対のまま。 */
export interface ManifestItem {
  readonly id: string;
  readonly href: string;
  readonly mediaType: string;
  readonly properties: readonly string[];
}

/** spine の項目（itemref）。 */
export interface SpineItem {
  readonly idref: string;
  readonly properties: readonly string[];
}

export interface OpfStructure {
  readonly manifest: readonly ManifestItem[];
  readonly spine: readonly SpineItem[];
}

export interface Bibliography {
  /** 書名がないときの扱いは、取り込み（M2-08）が決める。 */
  readonly title: string | null;
  readonly authors: readonly string[];
  readonly language: string | null;
  readonly pageProgressionDirection: PageProgressionDirection;
  /** href は、OPF からの相対のまま（解決は M2-08）。 */
  readonly cover: ManifestItem | null;
}

export type VersionFailure = 'CORRUPT' | 'UNSUPPORTED_VERSION' | 'INVALID_VERSION';

function isPackage(root: XmlElement): boolean {
  return root.namespace === OPF_NAMESPACE && root.name === 'package';
}

function isXmlSpace(character: string): boolean {
  return character === ' ' || character === '\t' || character === '\n' || character === '\r';
}

/** 空白（XML の 4 種）で分けた語の並び。空の語は捨てる。 */
function splitTokens(value: string): readonly string[] {
  return value.split(XML_WHITESPACE_RUN).filter((token) => token !== '');
}

/** 前後の XML の空白を除き、中の空白の連なりを、1 つの半角の空白にする。全角の空白・U+00A0 は触らない。 */
function normalizeText(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && isXmlSpace(value.charAt(start))) {
    start += 1;
  }
  while (end > start && isXmlSpace(value.charAt(end - 1))) {
    end -= 1;
  }
  return value.slice(start, end).replace(XML_WHITESPACE_RUN_GLOBAL, ' ');
}

/** package の直下の metadata（複数あれば、すべて、出てきた順）の、直下の、指定した名前空間・名前の要素。 */
function metadataChildren(
  root: XmlElement,
  namespace: string,
  name: string,
): readonly XmlElement[] {
  return childrenOf(root, OPF_NAMESPACE, 'metadata').flatMap((metadata) =>
    childrenOf(metadata, namespace, name),
  );
}

/**
 * package の `version` を読む。3.0・3.1 → ok。
 * ルートが package でない → `CORRUPT`。数字.数字の形で、3.0・3.1 でない → `UNSUPPORTED_VERSION`。それ以外 → `INVALID_VERSION`。
 */
export function readPackageVersion(root: XmlElement): Result<'3.0' | '3.1', VersionFailure> {
  if (!isPackage(root)) {
    return err('CORRUPT');
  }
  const version = attributeValue(root, 'version') ?? '';
  const supported = SUPPORTED_VERSIONS.find((candidate) => candidate === version);
  if (supported !== undefined) {
    return ok(supported);
  }
  return err(VERSION_SHAPE.test(version) ? 'UNSUPPORTED_VERSION' : 'INVALID_VERSION');
}

function readManifestItem(element: XmlElement): ManifestItem {
  return {
    id: attributeValue(element, 'id') ?? '',
    href: attributeValue(element, 'href') ?? '',
    mediaType: attributeValue(element, 'media-type') ?? '',
    properties: splitTokens(attributeValue(element, 'properties') ?? ''),
  };
}

function readSpineItem(element: XmlElement): SpineItem {
  return {
    idref: attributeValue(element, 'idref') ?? '',
    properties: splitTokens(attributeValue(element, 'properties') ?? ''),
  };
}

/**
 * 最初の manifest と、最初の spine を読む。
 * ルートが package でない、manifest・spine がない、itemref が 0 件、itemref の idref が、ない・空・manifest のどの id とも
 * 一致しない → `CORRUPT`。
 */
export function readStructure(root: XmlElement): Result<OpfStructure, 'CORRUPT'> {
  if (!isPackage(root)) {
    return err('CORRUPT');
  }
  const manifestElement = childrenOf(root, OPF_NAMESPACE, 'manifest')[0];
  const spineElement = childrenOf(root, OPF_NAMESPACE, 'spine')[0];
  if (manifestElement === undefined || spineElement === undefined) {
    return err('CORRUPT');
  }

  const manifest = childrenOf(manifestElement, OPF_NAMESPACE, 'item').map(readManifestItem);
  const spine = childrenOf(spineElement, OPF_NAMESPACE, 'itemref').map(readSpineItem);
  if (spine.length === 0) {
    return err('CORRUPT');
  }

  const ids = new Set(manifest.map((item) => item.id));
  // 空の idref は、id のない項目（id が空の文字列として読まれる）と、一致させない。
  if (spine.some((itemref) => itemref.idref === '' || !ids.has(itemref.idref))) {
    return err('CORRUPT');
  }
  return ok({ manifest, spine });
}

/**
 * 固定レイアウトか。package の `rendition:layout` が pre-paginated か、itemref の properties に
 * `rendition:layout-pre-paginated` の語が 1 つでもあれば true。reflowable の指定は、ほかの指定を打ち消さない。
 */
export function isFixedLayout(root: XmlElement, structure: OpfStructure): boolean {
  const packageIsFixed = metadataChildren(root, OPF_NAMESPACE, 'meta').some(
    (meta) =>
      attributeValue(meta, 'property') === LAYOUT_PROPERTY &&
      normalizeText(meta.text) === FIXED_LAYOUT_VALUE,
  );
  return (
    packageIsFixed ||
    structure.spine.some((itemref) => itemref.properties.includes(FIXED_LAYOUT_ITEMREF_TOKEN))
  );
}

function readPageProgressionDirection(root: XmlElement): PageProgressionDirection {
  const spine = childrenOf(root, OPF_NAMESPACE, 'spine')[0];
  const value =
    spine === undefined ? undefined : attributeValue(spine, 'page-progression-direction');
  return PAGE_PROGRESSION_DIRECTIONS.find((direction) => direction === value) ?? 'default';
}

function findCover(root: XmlElement, structure: OpfStructure): ManifestItem | null {
  const byProperty = structure.manifest.find((item) => item.properties.includes(COVER_IMAGE_TOKEN));
  if (byProperty !== undefined) {
    return byProperty;
  }
  // EPUB 2 の書き方。name が cover の meta のうち、最初のものの content を、manifest の id として探す
  // （foliate-js と同じ。2 つ目以降の meta は見ない）。
  const legacyMeta = metadataChildren(root, OPF_NAMESPACE, 'meta').find(
    (meta) => attributeValue(meta, 'name') === 'cover',
  );
  const id = legacyMeta === undefined ? undefined : attributeValue(legacyMeta, 'content');
  if (id === undefined || id === '') {
    return null;
  }
  return structure.manifest.find((item) => item.id === id) ?? null;
}

/** 書誌を読む。欠落は正常で、失敗しない（書名・言語がなければ null、著者がなければ空、方向がなければ default）。 */
export function readBibliography(root: XmlElement, structure: OpfStructure): Bibliography {
  const dublinCore = (name: string): readonly string[] =>
    metadataChildren(root, DC_NAMESPACE, name)
      .map((element) => normalizeText(element.text))
      .filter((text) => text !== '');
  return {
    title: dublinCore('title')[0] ?? null,
    authors: dublinCore('creator'),
    language: dublinCore('language')[0] ?? null,
    pageProgressionDirection: readPageProgressionDirection(root),
    cover: findCover(root, structure),
  };
}
