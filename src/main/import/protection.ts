import { err, ok } from '../../shared/result.ts';
import type { Result } from '../../shared/result.ts';
import type { EpubZip } from './epub-zip.ts';
import { readXmlEntry } from './xml-entry.ts';
import { attributeValue } from './xml.ts';
import type { XmlElement } from './xml.ts';

// 保護の判定（詳細設計§9.3。M2-07c2）。
// 見るのは、ファイルの有無、暗号化の方式の値（Algorithm）、暗号化された資源の名前（CipherReference の URI）、
// rights.xml のルート要素の名前空間だけ。復号はしない（取り込みで、暗号化された資源の中身を読むことはない）。
//
// あえてやらなかったこと：
// - LCP を、encryption.xml の RetrievalMethod（license.lcpl#/encryption/content_key）でも見つけること。license.lcpl が
//   ない本は、encryption.xml の暗号化として、UNKNOWN_PROTECTION で断る。どちらも断ることは同じで、理由の表示が違うだけ。
// - EncryptedKey を見ること。どの資源が暗号化されているかは、EncryptedData と CipherReference だけが示す。
// - manifest の media-type で、フォントかどうかを決めること。名前の解決（OPF からの相対、`%` の復号、`..`）が要り、それは
//   表紙の取り出し（M2-08）が作る。実在の本には、Core Media Type でない書き方（application/x-font-ttf など）をした本が
//   多く、manifest で決めると、読める本を、保護された本として断ってしまう。本を開く側（foliate-js）は、型を見ずに、
//   URI の値で難読化を戻すので、拡張子で決めても、通した本は読める。
// - rights.xml の中身（権利の記述）を読むこと。使うのは、ルート要素の名前空間だけ。
// - 暗号化された資源が、ZIP にあるか、本当に暗号化されているかを調べること。判定が見るのは、宣言だけ。
// - 方式の値・URI の補正（前後の空白を除く、大文字小文字をそろえる）。値は、書いてあるとおりに比べる。補正すると、
//   本を開く側が戻さない値を、戻せるものとして通してしまう。拡張子だけは、大文字（`.TTF`）の本が実在するので、
//   大文字小文字を区別しない。

const LICENSE_PATH = 'META-INF/license.lcpl';
const ENCRYPTION_PATH = 'META-INF/encryption.xml';
const RIGHTS_PATH = 'META-INF/rights.xml';

/** XML 暗号化（W3C）の名前空間。encryption.xml の EncryptedData・EncryptionMethod・CipherReference の名前空間。 */
const XML_ENCRYPTION_NAMESPACE = 'http://www.w3.org/2001/04/xmlenc#';
/** Adobe ADEPT の rights.xml の、ルート要素の名前空間。 */
const ADEPT_NAMESPACE = 'http://ns.adobe.com/adept';

/** フォント難読化の方式：IDPF（EPUB 3.3 §4.4.5）と、Adobe。 */
const FONT_OBFUSCATION_ALGORITHMS: ReadonlySet<string> = new Set([
  'http://www.idpf.org/2008/embedding',
  'http://ns.adobe.com/pdf/enc#RC',
]);

/** フォントの資源の拡張子（小文字）。 */
const FONT_EXTENSIONS: ReadonlySet<string> = new Set(['ttf', 'otf', 'ttc', 'woff', 'woff2']);

/** 要素自身と、その子孫のうち、名前空間と名前が一致するものを、文書の順に返す。深さは、どこまでも探す。 */
function findAll(element: XmlElement, namespace: string, name: string): readonly XmlElement[] {
  const own = element.namespace === namespace && element.name === name ? [element] : [];
  return [...own, ...element.children.flatMap((child) => findAll(child, namespace, name))];
}

/**
 * URI の、最後の `.` より後ろが、フォントの拡張子か。`.` がなければ、フォントではない。
 * ディレクトリの名前にだけ `.` がある（`EPUB/fonts.ttf/regular`）ときは、`.` の後ろに `/` が続くので、一覧のどれにも当たらない。
 */
function isFontResource(uri: string): boolean {
  const dot = uri.lastIndexOf('.');
  return dot >= 0 && FONT_EXTENSIONS.has(uri.slice(dot + 1).toLowerCase());
}

/**
 * EncryptedData 1 つが、フォントの難読化か。最初の EncryptionMethod の Algorithm と、最初の CipherReference の URI を見る
 * （本を開く foliate-js の Encryption と同じ）。どちらかがなければ、フォントの難読化ではない。
 */
function isFontObfuscation(data: XmlElement): boolean {
  const method = findAll(data, XML_ENCRYPTION_NAMESPACE, 'EncryptionMethod')[0];
  const reference = findAll(data, XML_ENCRYPTION_NAMESPACE, 'CipherReference')[0];
  const algorithm = method === undefined ? undefined : attributeValue(method, 'Algorithm');
  const uri = reference === undefined ? undefined : attributeValue(reference, 'URI');
  return (
    algorithm !== undefined &&
    uri !== undefined &&
    FONT_OBFUSCATION_ALGORITHMS.has(algorithm) &&
    isFontResource(uri)
  );
}

/** rights.xml のルート要素が、ADEPT の名前空間か。読めない（ない、XML でない、上限を超える）ときは、false。 */
async function hasAdeptRights(zip: Pick<EpubZip, 'readBytes'>): Promise<boolean> {
  const rights = await readXmlEntry(zip, RIGHTS_PATH);
  return rights.ok && rights.value !== null && rights.value.namespace === ADEPT_NAMESPACE;
}

/**
 * 保護の判定。保護がなければ `ok(null)`。あれば、拒否の理由：
 * `DRM`（LCP・Adobe）、`UNKNOWN_PROTECTION`（上以外の暗号化）、`CORRUPT`・`TOO_LARGE`（encryption.xml が読めない）。
 * 項目の読み出しの例外は、そのまま投げる。
 */
export async function checkProtection(
  zip: Pick<EpubZip, 'has' | 'readBytes'>,
): Promise<Result<null, 'DRM' | 'UNKNOWN_PROTECTION' | 'CORRUPT' | 'TOO_LARGE'>> {
  if (zip.has(LICENSE_PATH)) {
    return err('DRM');
  }
  const encryption = await readXmlEntry(zip, ENCRYPTION_PATH);
  if (!encryption.ok) {
    return encryption;
  }
  if (
    encryption.value === null ||
    findAll(encryption.value, XML_ENCRYPTION_NAMESPACE, 'EncryptedData').every(isFontObfuscation)
  ) {
    return ok(null);
  }
  return (await hasAdeptRights(zip)) ? err('DRM') : err('UNKNOWN_PROTECTION');
}
