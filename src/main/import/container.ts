// META-INF/container.xml から、OPF（package document）のパスを読む（詳細設計§9.6.3。M2-07c1）。
//
// あえてやらなかったこと：
// - パスの正規化（先頭の `/`・`./`、`%` の復号）。ここは、書いてあるとおりのパスを返す。呼ぶ側が、その名前で ZIP の項目を
//   完全一致で探し（§9.5）、なければ読めない本として断る。ここで直すと、判定する名前と、本を描く側が引く名前が、食い違う余地ができる。
// - 最初の rootfile だけを見ること。foliate-js は、media-type が OPF の最初の rootfile を選ぶ（判定した OPF と、
//   表示に使う OPF が、食い違わないように、同じ選び方にする）。
// - 2 つ目以降の rootfiles を見ること。標準では、rootfiles は 1 つで、foliate-js も最初の rootfiles の外は見ない。
import { err, ok } from '../../shared/result.ts';
import type { Result } from '../../shared/result.ts';
import { attributeValue, childrenOf } from './xml.ts';
import type { XmlElement } from './xml.ts';

/** container.xml の名前空間（EPUB Open Container Format）。 */
const OCF_NAMESPACE = 'urn:oasis:names:tc:opendocument:xmlns:container';

/** OPF（package document）を指す rootfile の media-type。 */
const OPF_MEDIA_TYPE = 'application/oebps-package+xml';

/**
 * container.xml の木から、OPF のパス（`full-path`）を返す。
 * ルートが違う、`rootfiles` がない、OPF の `rootfile` がない、`full-path` がない・空 → `CORRUPT`。
 */
export function readRootfilePath(root: XmlElement): Result<string, 'CORRUPT'> {
  if (root.namespace !== OCF_NAMESPACE || root.name !== 'container') {
    return err('CORRUPT');
  }
  const rootfiles = childrenOf(root, OCF_NAMESPACE, 'rootfiles')[0];
  if (rootfiles === undefined) {
    return err('CORRUPT');
  }
  const rootfile = childrenOf(rootfiles, OCF_NAMESPACE, 'rootfile').find(
    (candidate) => attributeValue(candidate, 'media-type') === OPF_MEDIA_TYPE,
  );
  if (rootfile === undefined) {
    return err('CORRUPT');
  }
  // full-path のない（空の）OPF の rootfile の次を、探しにいかない。壊れた container.xml として断る。
  const fullPath = attributeValue(rootfile, 'full-path');
  return fullPath === undefined || fullPath === '' ? err('CORRUPT') : ok(fullPath);
}
