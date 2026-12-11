import { IMPORT_MAX_XML_BYTES } from '../../shared/constants.ts';
import { ok } from '../../shared/result.ts';
import type { Result } from '../../shared/result.ts';
import type { EpubZip } from './epub-zip.ts';
import { parseXml } from './xml.ts';
import type { XmlElement } from './xml.ts';

// ZIP の項目を、XML の木にして読む（詳細設計§9.7。M2-07c2）。
// container.xml・OPF・encryption.xml・rights.xml の読み出しが使う。
//
// あえてやらなかったこと：
// - 項目がないことを、失敗にすること。必須かどうか（container.xml・OPF は必須、encryption.xml・rights.xml は任意）は、
//   呼ぶ側の決まりで、読み出しの部品が決めることではない。
// - 読み出しの上限を、呼ぶ側が決められるようにすること。XML の項目の上限は、どれも同じ値（IMPORT_MAX_XML_BYTES）で、
//   引数にすると、読む場所ごとに、値がずれる余地ができる。
// - ZIP の入力の失敗（例外）を、読めない本の理由にすること。ZIP の読み手（epub-zip.ts）が、入出力の失敗を例外として
//   投げる。ここで握りつぶすと、一時的な入出力の失敗が、壊れた本として断られる。

/**
 * 項目を読み、XML の木にして返す。項目がなければ `ok(null)`。
 * 失敗の理由は、ZIP が項目を読めない（`CORRUPT`・`TOO_LARGE`）か、XML として読めない・上限を超える（同じ 2 つ）。
 */
export async function readXmlEntry(
  zip: Pick<EpubZip, 'readBytes'>,
  name: string,
): Promise<Result<XmlElement | null, 'CORRUPT' | 'TOO_LARGE'>> {
  const bytes = await zip.readBytes(name, IMPORT_MAX_XML_BYTES);
  if (!bytes.ok) {
    return bytes;
  }
  if (bytes.value === null) {
    return ok(null);
  }
  return parseXml(bytes.value);
}
