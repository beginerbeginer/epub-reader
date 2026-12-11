// 試験用の OPF（package document）の文字列を作る部品。
//
// あえてやらなかったこと：接頭辞や名前空間の書き方を試す試験で使うこと。そういう試験は、書き方そのものが
// 試験の中身なので、この部品を通さず、文字列を直接書く（部品が、書き方をそろえてしまい、違いを隠すため）。

/** OPF の名前空間。 */
export const OPF_NS = 'http://www.idpf.org/2007/opf';
/** Dublin Core（dc:）の名前空間。 */
export const DC_NS = 'http://purl.org/dc/elements/1.1/';

/** 既定の manifest の中身：章 2 つと、目次。 */
export const DEFAULT_MANIFEST =
  '<item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>' +
  '<item id="c2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>' +
  '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>';

/** 既定の spine の中身：章 2 つ。 */
export const DEFAULT_SPINE = '<itemref idref="c1"/><itemref idref="c2"/>';

/** 既定の metadata の中身：書名だけ。 */
export const DEFAULT_METADATA = '<dc:title>書名</dc:title>';

/**
 * package の要素を、既定の名前空間（OPF）で書き、中身（`inner`）を、そのまま入れる。
 * `dc:` の接頭辞は、package に宣言してある。`attributes` は、version などの、属性の文字列（そのまま入れる）。
 */
export function packageXml(inner: string, attributes = 'version="3.0"'): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    `<package xmlns="${OPF_NS}" xmlns:dc="${DC_NS}" ${attributes} unique-identifier="book-id">` +
    `${inner}</package>`
  );
}

export interface OpfParts {
  /** package の version 属性。`null` は、属性なし。既定は `3.0`。 */
  readonly version?: string | null;
  /** metadata の中身（`dc:` の接頭辞が使える）。 */
  readonly metadata?: string;
  /** manifest の中身。`null` は、manifest の要素なし。 */
  readonly manifest?: string | null;
  /** spine の中身。`null` は、spine の要素なし。 */
  readonly spine?: string | null;
  /** spine の要素の属性。先頭に空白をつけて書く（例：` page-progression-direction="rtl"`）。 */
  readonly spineAttributes?: string;
}

/** 標準の位置（package の直下に metadata・manifest・spine）に書いた、OPF の文字列を作る。 */
export function opfXml(parts: OpfParts = {}): string {
  const manifest =
    parts.manifest === null ? '' : `<manifest>${parts.manifest ?? DEFAULT_MANIFEST}</manifest>`;
  const spine =
    parts.spine === null
      ? ''
      : `<spine${parts.spineAttributes ?? ''}>${parts.spine ?? DEFAULT_SPINE}</spine>`;
  return packageXml(
    `<metadata>${parts.metadata ?? DEFAULT_METADATA}</metadata>${manifest}${spine}`,
    parts.version === null ? '' : `version="${parts.version ?? '3.0'}"`,
  );
}
