// XML を、検査用の軽い木に読む（詳細設計§9.6.2。M2-07c1）。container.xml・OPF・encryption.xml の読み取りが使う。
//
// ライブラリ（saxes）は、この中だけで使う。取り替えるときの変更を、ここに閉じ込めるため（§9.6.1）。
//
// あえてやらなかったこと：
// - 文字の符号化の判別（UTF-16、XML 宣言の encoding に従った読み方）。本を描く foliate-js は、XML を UTF-8 の文字列として
//   読む。取り込みだけが読める本は、開けない本になる。UTF-8 でなければ、読めない本として断る。
// - DOCTYPE の実体の宣言を使うこと。展開爆弾と、外部のファイルを読みにいく入口になる。saxes は、宣言された実体を展開せず、
//   参照すると「定義のない実体」の誤りにする。
// - 木を作らずに、必要な所だけを取り出すこと。保護の判定（M2-07c2）も同じ木を使い、読み方を 1 つにそろえる。
//   メモリは、大きさだけでなく、深さと要素・属性の数でも守る（小さい文書でも、要素の洪水で、メモリが膨らむ）。
// - saxes が投げた例外の種類を見分けること。saxes の誤りは、特別なクラスを持たない。整形式でない誤りも、ライブラリの想定外の
//   失敗も、読めない本として断るのが安全側なので、上限の超過だけを、自前の印（LimitExceeded）で区別する。
// - error イベントの購読。購読しないと、saxes は誤りを例外として投げる。その方が、誤りの後に読み進めてしまう余地がない。
import { SaxesParser } from 'saxes';
import {
  IMPORT_MAX_XML_BYTES,
  IMPORT_MAX_XML_DEPTH,
  IMPORT_MAX_XML_NODES,
} from '../../shared/constants.ts';
import { err, ok } from '../../shared/result.ts';
import type { Result } from '../../shared/result.ts';

/** 検査用の軽い木の、属性。名前は、接頭辞を除いた名前（局所名）。 */
export interface XmlAttribute {
  readonly name: string;
  /** 名前空間の URI。接頭辞のない属性は、要素の名前空間を引き継がず `''`。 */
  readonly namespace: string;
  readonly value: string;
}

/** 検査用の軽い木の、要素。名前は、接頭辞を除いた名前（局所名）と、名前空間の URI で持つ。 */
export interface XmlElement {
  readonly name: string;
  /** 名前空間の URI。なければ `''`。 */
  readonly namespace: string;
  /** 名前空間の宣言（xmlns・xmlns:x）は含めない。 */
  readonly attributes: readonly XmlAttribute[];
  readonly children: readonly XmlElement[];
  /** 直下の文字列。子の間の文字列も、順につなげる。CDATA も含む。 */
  readonly text: string;
}

export interface XmlLimits {
  readonly maxBytes: number;
  readonly maxDepth: number;
  readonly maxNodes: number;
}

export type XmlFailure = 'CORRUPT' | 'TOO_LARGE';

const DEFAULT_LIMITS: XmlLimits = {
  maxBytes: IMPORT_MAX_XML_BYTES,
  maxDepth: IMPORT_MAX_XML_DEPTH,
  maxNodes: IMPORT_MAX_XML_NODES,
};

/**
 * 名前空間のない属性の値。ない → undefined。
 * 接頭辞つきの属性（`x:id` など）は、別の名前の属性として扱い、同じ名前（`id`）の属性としては見ない。
 */
export function attributeValue(element: XmlElement, name: string): string | undefined {
  return element.attributes.find(
    (attribute) => attribute.namespace === '' && attribute.name === name,
  )?.value;
}

/**
 * 直下の子のうち、名前空間と名前が一致するものを、出てきた順に返す。
 * 接頭辞は見ない（`opf:item` も、既定の名前空間の `item` も、同じ要素）。孫より深い要素は探さない。
 */
export function childrenOf(
  element: XmlElement,
  namespace: string,
  name: string,
): readonly XmlElement[] {
  return element.children.filter((child) => child.namespace === namespace && child.name === name);
}

/** 名前空間の宣言（xmlns・xmlns:x）の属性が持つ、名前空間の URI（Namespaces in XML の決まり）。 */
const XMLNS_NAMESPACE = 'http://www.w3.org/2000/xmlns/';

/**
 * 読み取りの途中で、上限を超えたことを、saxes の外へ知らせる印。
 * saxes は、ハンドラーが投げた例外を、そのまま外へ出して読み取りを止める。整形式でない誤りと区別するために使う。
 */
class LimitExceeded extends Error {}

/** 木を作っている途中の要素。完成すると、`XmlElement` として渡す。 */
interface ElementBuilder {
  readonly name: string;
  readonly namespace: string;
  readonly attributes: XmlAttribute[];
  readonly children: ElementBuilder[];
  text: string;
}

/**
 * XML のバイト列を、木に読む。XML の不備では、例外を投げず、失敗を値で返す。
 * 失敗の理由は、整形式でない・UTF-8 でない（`CORRUPT`）と、上限を超えた（`TOO_LARGE`）。
 */
export function parseXml(
  bytes: Uint8Array,
  limits: XmlLimits = DEFAULT_LIMITS,
): Result<XmlElement, XmlFailure> {
  // 大きさは、読み始める前に確かめる。壊れた文書でも、大きすぎれば、読まずに断る。
  if (bytes.length > limits.maxBytes) {
    return err('TOO_LARGE');
  }

  try {
    // 既定では、先頭の BOM（EF BB BF）を捨てる。UTF-8 として正しくないバイト列は、fatal で例外になる。
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const root = readTree(text, limits);
    return root === undefined ? err('CORRUPT') : ok(root);
  } catch (error) {
    return err(error instanceof LimitExceeded ? 'TOO_LARGE' : 'CORRUPT');
  }
}

/** 文字列を、saxes で読みながら、木を作る。整形式でなければ、例外を投げる。ルートがなければ undefined。 */
function readTree(text: string, limits: XmlLimits): ElementBuilder | undefined {
  const parser = new SaxesParser({ xmlns: true });
  const stack: ElementBuilder[] = [];
  let root: ElementBuilder | undefined;
  let nodes = 0;

  const countNode = (): void => {
    nodes += 1;
    if (nodes > limits.maxNodes) {
      throw new LimitExceeded();
    }
  };

  // 深さと数は、要素の開始タグの名前が分かった時点（属性を読む前）で確かめ、洪水の途中で止める。
  parser.on('opentagstart', () => {
    if (stack.length + 1 > limits.maxDepth) {
      throw new LimitExceeded();
    }
    countNode();
  });
  // 名前空間の宣言（xmlns・xmlns:x）も、属性として数える。1 つの開始タグに、属性が並ぶ洪水も、ここで止める。
  parser.on('attribute', countNode);

  parser.on('opentag', (tag) => {
    const element: ElementBuilder = {
      name: tag.local,
      namespace: tag.uri,
      attributes: Object.values(tag.attributes)
        .filter((attribute) => attribute.uri !== XMLNS_NAMESPACE)
        .map((attribute) => ({
          name: attribute.local,
          namespace: attribute.uri,
          value: attribute.value,
        })),
      children: [],
      text: '',
    };
    const parent = stack.at(-1);
    if (parent === undefined) {
      root = element;
    } else {
      parent.children.push(element);
    }
    stack.push(element);
  });
  parser.on('closetag', () => {
    stack.pop();
  });

  // 文字列は、直下の要素に、順につなげる。ルートの外の文字は、saxes が誤りにする（空白だけは、何も出さない）。
  const appendText = (chunk: string): void => {
    const current = stack.at(-1);
    if (current !== undefined) {
      current.text += chunk;
    }
  };
  parser.on('text', appendText);
  parser.on('cdata', appendText);

  parser.write(text).close();
  return root;
}
