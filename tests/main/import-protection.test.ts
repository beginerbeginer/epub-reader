import { describe, expect, it } from 'vitest';
import { checkProtection } from '../../src/main/import/protection.ts';
import { IMPORT_MAX_XML_BYTES, IMPORT_MAX_XML_DEPTH } from '../../src/shared/constants.ts';
import { fakeZip } from './support/fake-zip.ts';
import type { FakeEntry, FakeZip } from './support/fake-zip.ts';
import { SOURCE_FAILURE } from './support/zip-craft.ts';

// 保護の判定（詳細設計§9.3。M2-07c2）。試験計画書§5.24。
// ZIP は、項目の名前と中身だけを持つ偽物（support/fake-zip.ts）。encryption.xml・rights.xml の文字列を、
// 実際の XML の読み取り（parseXml）に通して判定する。
// 本物の ZIP を通した確かめ（F-11 の本、判定の順序）は、import-inspect.test.ts が行う。
//
// あえてやらなかったこと：
// - 本物の保護（LCP の鍵、ADEPT の暗号化）を作ること。判定が見るのは、ファイルの有無、暗号化の方式の値、対象の名前、
//   rights.xml のルート要素の名前空間だけで、復号はしない。
// - 暗号化された資源が、ZIP に実際にあるか、本当に暗号化されているかの確かめ。判定が見るのは、宣言だけ（§9.3）。

const ENCRYPTION = 'META-INF/encryption.xml';
const RIGHTS = 'META-INF/rights.xml';
const LICENSE = 'META-INF/license.lcpl';

const OCF_NS = 'urn:oasis:names:tc:opendocument:xmlns:container';
const ENC_NS = 'http://www.w3.org/2001/04/xmlenc#';
const ADEPT_NS = 'http://ns.adobe.com/adept';

/** IDPF のフォント難読化（EPUB 3.3 §4.4.5）と、Adobe のフォント難読化。 */
const IDPF_FONT = 'http://www.idpf.org/2008/embedding';
const ADOBE_FONT = 'http://ns.adobe.com/pdf/enc#RC';
/** ふつうの暗号化（フォントの難読化ではない）。Adobe ADEPT が章に使う方式。 */
const AES128 = `${ENC_NS}aes128-cbc`;
const UNKNOWN_CIPHER = 'http://example.invalid/unknown-cipher';

const FONT = 'EPUB/fonts/body.ttf';
const CHAPTER = 'EPUB/text/ch1.xhtml';

const NO_PROTECTION = { ok: true, value: null } as const;
const DRM = { ok: false, error: 'DRM' } as const;
const UNKNOWN_PROTECTION = { ok: false, error: 'UNKNOWN_PROTECTION' } as const;
const CORRUPT = { ok: false, error: 'CORRUPT' } as const;
const TOO_LARGE = { ok: false, error: 'TOO_LARGE' } as const;

/** EncryptedData 1 つ（xmlenc の接頭辞は enc）。`null` は、その属性なし。 */
function encryptedData(algorithm: string | null, uri: string | null): string {
  const method =
    algorithm === null
      ? '<enc:EncryptionMethod/>'
      : `<enc:EncryptionMethod Algorithm="${algorithm}"/>`;
  const reference = uri === null ? '<enc:CipherReference/>' : `<enc:CipherReference URI="${uri}"/>`;
  return `<enc:EncryptedData>${method}<enc:CipherData>${reference}</enc:CipherData></enc:EncryptedData>`;
}

/** encryption.xml（ルートは、OCF の encryption）。中身（EncryptedData など）を、そのまま入れる。 */
function encryptionXml(...items: readonly string[]): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    `<encryption xmlns="${OCF_NS}" xmlns:enc="${ENC_NS}">${items.join('')}</encryption>`
  );
}

/** Adobe ADEPT の rights.xml（ルートが ADEPT の名前空間。接頭辞つき）。 */
function adeptRights(): string {
  return `<?xml version="1.0"?><adept:rights xmlns:adept="${ADEPT_NS}"><adept:licenseToken/></adept:rights>`;
}

function nested(depth: number): string {
  return '<a>'.repeat(depth) + '</a>'.repeat(depth);
}

async function judge(
  files: Readonly<Record<string, FakeEntry>>,
): ReturnType<typeof checkProtection> {
  return checkProtection(fakeZip(files));
}

/** 判定して、ZIP が受けた読み出しの依頼も返す。 */
async function judgeWithRequests(
  files: Readonly<Record<string, FakeEntry>>,
): Promise<{ result: Awaited<ReturnType<typeof checkProtection>>; zip: FakeZip }> {
  const zip = fakeZip(files);
  return { result: await checkProtection(zip), zip };
}

function requestedNames(zip: FakeZip): readonly string[] {
  return zip.requests().map((request) => request.name);
}

describe('checkProtection：保護なし', () => {
  it('encryption.xml も license.lcpl もなければ、保護なし', async () => {
    expect(
      await judge({ mimetype: 'application/epub+zip', 'EPUB/package.opf': '<package/>' }),
    ).toEqual(NO_PROTECTION);
  });

  it('rights.xml だけがあって、暗号化がなければ、保護なし（権利情報だけでは断らない。rights.xml は読まない）', async () => {
    const { result, zip } = await judgeWithRequests({ [RIGHTS]: adeptRights() });

    expect(result).toEqual(NO_PROTECTION);
    expect(requestedNames(zip)).not.toContain(RIGHTS);
  });

  it('EncryptedData が 1 つもない encryption.xml は、保護なし', async () => {
    expect(await judge({ [ENCRYPTION]: encryptionXml() })).toEqual(NO_PROTECTION);
  });

  it('EncryptedKey だけの encryption.xml は、保護なし（鍵の運び方は、資源を指さない）', async () => {
    const key =
      '<enc:EncryptedKey><enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#rsa-1_5"/>' +
      '<enc:CipherData><enc:CipherValue>AAAA</enc:CipherValue></enc:CipherData></enc:EncryptedKey>';

    expect(await judge({ [ENCRYPTION]: encryptionXml(key) })).toEqual(NO_PROTECTION);
  });

  it('名前空間が xmlenc でない EncryptedData は、見ない', async () => {
    const other =
      '<EncryptedData xmlns="urn:example:other"><EncryptionMethod Algorithm="urn:example:cipher"/>' +
      `<CipherData><CipherReference URI="${CHAPTER}"/></CipherData></EncryptedData>`;

    expect(await judge({ [ENCRYPTION]: encryptionXml(other) })).toEqual(NO_PROTECTION);
  });

  it('META-INF の外の license.lcpl・encryption.xml や、名前が少し違う項目は、見ない（名前は完全一致）', async () => {
    const files = {
      'EPUB/META-INF/license.lcpl': '{}',
      'license.lcpl': '{}',
      'META-INF/license.lcpl.bak': '{}',
      'META-INF/Encryption.xml': encryptionXml(encryptedData(AES128, CHAPTER)),
      'EPUB/META-INF/encryption.xml': encryptionXml(encryptedData(AES128, CHAPTER)),
    };

    expect(await judge(files)).toEqual(NO_PROTECTION);
  });
});

describe('checkProtection：フォントの難読化だけなら、保護なし（AC-03）', () => {
  it.each([
    ['IDPF', IDPF_FONT],
    ['Adobe', ADOBE_FONT],
  ])('%s の方式で、フォントを難読化しただけの本は、保護なし', async (_label, algorithm) => {
    const files = { [ENCRYPTION]: encryptionXml(encryptedData(algorithm, FONT)) };

    expect(await judge(files)).toEqual(NO_PROTECTION);
  });

  it.each([
    'EPUB/fonts/body.ttf',
    'EPUB/fonts/body.otf',
    'EPUB/fonts/body.ttc',
    'EPUB/fonts/body.woff',
    'EPUB/fonts/body.woff2',
    'EPUB/Fonts/BKANT.TTF',
    'EPUB/fonts/Body.WoFf2',
    'body.otf',
    '.ttf',
    'EPUB/fonts.v2/body.min.ttf',
  ])('フォントの資源（%s）の難読化は、保護なし', async (uri) => {
    const files = { [ENCRYPTION]: encryptionXml(encryptedData(IDPF_FONT, uri)) };

    expect(await judge(files)).toEqual(NO_PROTECTION);
  });

  it('IDPF と Adobe の方式が混ざっても、どれもフォントなら、保護なし', async () => {
    const files = {
      [ENCRYPTION]: encryptionXml(
        encryptedData(IDPF_FONT, 'EPUB/fonts/a.ttf'),
        encryptedData(ADOBE_FONT, 'EPUB/fonts/b.otf'),
        encryptedData(IDPF_FONT, 'EPUB/fonts/c.woff2'),
      ),
    };

    expect(await judge(files)).toEqual(NO_PROTECTION);
  });

  it('フォントの難読化だけなら、ADEPT の rights.xml があっても、保護なし（rights.xml は読まない）', async () => {
    const { result, zip } = await judgeWithRequests({
      [ENCRYPTION]: encryptionXml(encryptedData(IDPF_FONT, FONT)),
      [RIGHTS]: adeptRights(),
    });

    expect(result).toEqual(NO_PROTECTION);
    expect(requestedNames(zip)).not.toContain(RIGHTS);
  });

  it('ルート要素の名前は、見ない（EncryptedData を探す）', async () => {
    const root = (inner: string): string =>
      `<other xmlns="urn:example:other" xmlns:enc="${ENC_NS}">${inner}</other>`;

    expect(await judge({ [ENCRYPTION]: root(encryptedData(IDPF_FONT, FONT)) })).toEqual(
      NO_PROTECTION,
    );
    expect(await judge({ [ENCRYPTION]: root(encryptedData(AES128, CHAPTER)) })).toEqual(
      UNKNOWN_PROTECTION,
    );
  });
});

describe('checkProtection：EncryptedData の探し方（本を開く foliate-js と同じ）', () => {
  it('ルート要素そのものが EncryptedData でも、見つける', async () => {
    const root = (algorithm: string, uri: string): string =>
      `<enc:EncryptedData xmlns:enc="${ENC_NS}"><enc:EncryptionMethod Algorithm="${algorithm}"/>` +
      `<enc:CipherData><enc:CipherReference URI="${uri}"/></enc:CipherData></enc:EncryptedData>`;

    expect(await judge({ [ENCRYPTION]: root(AES128, CHAPTER) })).toEqual(UNKNOWN_PROTECTION);
    expect(await judge({ [ENCRYPTION]: root(IDPF_FONT, FONT) })).toEqual(NO_PROTECTION);
  });

  it('ほかの要素の、深い所にある EncryptedData も見つける', async () => {
    const wrapped = `<wrapper><inner>${encryptedData(AES128, CHAPTER)}</inner></wrapper>`;

    expect(await judge({ [ENCRYPTION]: encryptionXml(wrapped) })).toEqual(UNKNOWN_PROTECTION);
  });

  it('EncryptedData の中に入った EncryptedData も、見つける', async () => {
    const inner = encryptedData(AES128, CHAPTER);
    const outer =
      `<enc:EncryptedData><enc:EncryptionMethod Algorithm="${IDPF_FONT}"/>` +
      `<enc:CipherData><enc:CipherReference URI="${FONT}"/></enc:CipherData>${inner}</enc:EncryptedData>`;

    expect(await judge({ [ENCRYPTION]: encryptionXml(outer) })).toEqual(UNKNOWN_PROTECTION);
  });

  it('EncryptionMethod は、最初の 1 つだけを見る', async () => {
    const twoMethods = (first: string, second: string): string =>
      `<enc:EncryptedData><enc:EncryptionMethod Algorithm="${first}"/>` +
      `<enc:EncryptionMethod Algorithm="${second}"/>` +
      `<enc:CipherData><enc:CipherReference URI="${FONT}"/></enc:CipherData></enc:EncryptedData>`;

    expect(await judge({ [ENCRYPTION]: encryptionXml(twoMethods(IDPF_FONT, AES128)) })).toEqual(
      NO_PROTECTION,
    );
    expect(await judge({ [ENCRYPTION]: encryptionXml(twoMethods(AES128, IDPF_FONT)) })).toEqual(
      UNKNOWN_PROTECTION,
    );
  });

  it('CipherReference は、最初の 1 つだけを見る', async () => {
    const twoReferences = (first: string, second: string): string =>
      `<enc:EncryptedData><enc:EncryptionMethod Algorithm="${IDPF_FONT}"/><enc:CipherData>` +
      `<enc:CipherReference URI="${first}"/><enc:CipherReference URI="${second}"/>` +
      '</enc:CipherData></enc:EncryptedData>';

    expect(await judge({ [ENCRYPTION]: encryptionXml(twoReferences(FONT, CHAPTER)) })).toEqual(
      NO_PROTECTION,
    );
    expect(await judge({ [ENCRYPTION]: encryptionXml(twoReferences(CHAPTER, FONT)) })).toEqual(
      UNKNOWN_PROTECTION,
    );
  });

  it('入れ子になった EncryptionMethod は、文書の順で先の（外側の）ものを見る', async () => {
    const methods = (outer: string, inner: string): string =>
      `<enc:EncryptedData><enc:EncryptionMethod Algorithm="${outer}">` +
      `<enc:EncryptionMethod Algorithm="${inner}"/></enc:EncryptionMethod>` +
      `<enc:CipherData><enc:CipherReference URI="${FONT}"/></enc:CipherData></enc:EncryptedData>`;

    expect(await judge({ [ENCRYPTION]: encryptionXml(methods(IDPF_FONT, AES128)) })).toEqual(
      NO_PROTECTION,
    );
    expect(await judge({ [ENCRYPTION]: encryptionXml(methods(AES128, IDPF_FONT)) })).toEqual(
      UNKNOWN_PROTECTION,
    );
  });

  it('入れ子になった CipherReference は、文書の順で先の（外側の）ものを見る', async () => {
    const references = (outer: string, inner: string): string =>
      `<enc:EncryptedData><enc:EncryptionMethod Algorithm="${IDPF_FONT}"/><enc:CipherData>` +
      `<enc:CipherReference URI="${outer}"><enc:CipherReference URI="${inner}"/></enc:CipherReference>` +
      '</enc:CipherData></enc:EncryptedData>';

    expect(await judge({ [ENCRYPTION]: encryptionXml(references(FONT, CHAPTER)) })).toEqual(
      NO_PROTECTION,
    );
    expect(await judge({ [ENCRYPTION]: encryptionXml(references(CHAPTER, FONT)) })).toEqual(
      UNKNOWN_PROTECTION,
    );
  });
});

describe('checkProtection：フォントの難読化でない暗号化は、断る', () => {
  it('章を AES-128-CBC で暗号化した本は、rights.xml がなければ UNKNOWN_PROTECTION', async () => {
    const files = { [ENCRYPTION]: encryptionXml(encryptedData(AES128, CHAPTER)) };

    expect(await judge(files)).toEqual(UNKNOWN_PROTECTION);
  });

  it('どの仕様にもない方式の暗号化も、UNKNOWN_PROTECTION', async () => {
    const files = { [ENCRYPTION]: encryptionXml(encryptedData(UNKNOWN_CIPHER, CHAPTER)) };

    expect(await judge(files)).toEqual(UNKNOWN_PROTECTION);
  });

  it('同じ暗号化でも、rights.xml のルートが ADEPT の名前空間なら、DRM', async () => {
    const files = {
      [ENCRYPTION]: encryptionXml(encryptedData(AES128, CHAPTER)),
      [RIGHTS]: adeptRights(),
    };

    expect(await judge(files)).toEqual(DRM);
  });

  it('ADEPT の名前空間は、既定の名前空間として書いてあっても（接頭辞なし）、DRM', async () => {
    const files = {
      [ENCRYPTION]: encryptionXml(encryptedData(AES128, CHAPTER)),
      [RIGHTS]: `<rights xmlns="${ADEPT_NS}"><licenseToken/></rights>`,
    };

    expect(await judge(files)).toEqual(DRM);
  });

  it('フォントの難読化と、章の暗号化が混ざった本は、章のほうで断る（順序によらない）', async () => {
    const fontFirst = encryptionXml(encryptedData(IDPF_FONT, FONT), encryptedData(AES128, CHAPTER));
    const chapterFirst = encryptionXml(
      encryptedData(AES128, CHAPTER),
      encryptedData(IDPF_FONT, FONT),
    );
    const middle = encryptionXml(
      encryptedData(IDPF_FONT, FONT),
      encryptedData(AES128, CHAPTER),
      encryptedData(ADOBE_FONT, 'EPUB/fonts/b.otf'),
    );

    expect(await judge({ [ENCRYPTION]: fontFirst })).toEqual(UNKNOWN_PROTECTION);
    expect(await judge({ [ENCRYPTION]: chapterFirst })).toEqual(UNKNOWN_PROTECTION);
    expect(await judge({ [ENCRYPTION]: middle })).toEqual(UNKNOWN_PROTECTION);
    expect(await judge({ [ENCRYPTION]: middle, [RIGHTS]: adeptRights() })).toEqual(DRM);
  });

  it.each([
    ['章（.xhtml）', 'EPUB/text/ch1.xhtml'],
    ['画像（.jpg）', 'EPUB/images/cover.jpg'],
    ['拡張子がない', 'EPUB/fonts/regular'],
    ['ディレクトリの名前にだけ . がある', 'EPUB/fonts.ttf/regular'],
    ['/ で終わる', 'EPUB/fonts.ttf/'],
    ['拡張子の後ろに文字が続く（.ttfx）', 'EPUB/fonts/body.ttfx'],
    ['拡張子の前に文字がつながる（.xttf）', 'EPUB/fonts/body.xttf'],
    ['拡張子の後ろに空白が続く', 'EPUB/fonts/body.ttf '],
    ['一覧にない形式（.eot）', 'EPUB/fonts/body.eot'],
    ['拡張子の名前だけ（. がない）', 'EPUB/fonts/ttf'],
    ['拡張子と同じ名前だけ（. も / もない）', 'ttf'],
    ['拡張子と同じ名前だけ（. も / もない。woff2）', 'woff2'],
    ['空', ''],
  ])('IDPF の方式でも、対象がフォントでない（%s）なら、UNKNOWN_PROTECTION', async (_label, uri) => {
    const files = { [ENCRYPTION]: encryptionXml(encryptedData(IDPF_FONT, uri)) };

    expect(await judge(files)).toEqual(UNKNOWN_PROTECTION);
  });

  it.each([
    ['AES-128-CBC', AES128],
    ['IDPF の値の大文字小文字が違う', IDPF_FONT.toUpperCase()],
    ['IDPF の値の前に空白', ` ${IDPF_FONT}`],
    ['IDPF の値の後ろに空白', `${IDPF_FONT} `],
    ['IDPF の値の後ろに /', `${IDPF_FONT}/`],
    ['Adobe の値の大文字小文字が違う', ADOBE_FONT.toLowerCase()],
    ['空', ''],
  ])('対象がフォントでも、方式が違う（%s）なら、UNKNOWN_PROTECTION', async (_label, algorithm) => {
    const files = { [ENCRYPTION]: encryptionXml(encryptedData(algorithm, FONT)) };

    expect(await judge(files)).toEqual(UNKNOWN_PROTECTION);
  });

  it.each([
    [
      'EncryptionMethod がない',
      `<enc:EncryptedData><enc:CipherData><enc:CipherReference URI="${FONT}"/></enc:CipherData></enc:EncryptedData>`,
    ],
    ['Algorithm 属性がない', encryptedData(null, FONT)],
    [
      'CipherReference がない',
      `<enc:EncryptedData><enc:EncryptionMethod Algorithm="${IDPF_FONT}"/><enc:CipherData><enc:CipherValue>AAAA</enc:CipherValue></enc:CipherData></enc:EncryptedData>`,
    ],
    ['URI 属性がない', encryptedData(IDPF_FONT, null)],
    [
      'Algorithm が、接頭辞つきの属性（名前空間のない属性ではない）',
      `<enc:EncryptedData><enc:EncryptionMethod xmlns:x="urn:example:x" x:Algorithm="${IDPF_FONT}"/><enc:CipherData><enc:CipherReference URI="${FONT}"/></enc:CipherData></enc:EncryptedData>`,
    ],
    [
      'URI が、接頭辞つきの属性',
      `<enc:EncryptedData><enc:EncryptionMethod Algorithm="${IDPF_FONT}"/><enc:CipherData><enc:CipherReference xmlns:x="urn:example:x" x:URI="${FONT}"/></enc:CipherData></enc:EncryptedData>`,
    ],
    [
      'EncryptionMethod が、xmlenc でない名前空間',
      `<enc:EncryptedData><EncryptionMethod xmlns="urn:example:other" Algorithm="${IDPF_FONT}"/><enc:CipherData><enc:CipherReference URI="${FONT}"/></enc:CipherData></enc:EncryptedData>`,
    ],
    [
      'CipherReference が、xmlenc でない名前空間',
      `<enc:EncryptedData><enc:EncryptionMethod Algorithm="${IDPF_FONT}"/><enc:CipherData><CipherReference xmlns="urn:example:other" URI="${FONT}"/></enc:CipherData></enc:EncryptedData>`,
    ],
  ])('EncryptedData の形が足りない（%s）なら、UNKNOWN_PROTECTION', async (_label, item) => {
    expect(await judge({ [ENCRYPTION]: encryptionXml(item) })).toEqual(UNKNOWN_PROTECTION);
  });
});

describe('checkProtection：rights.xml（Adobe ADEPT）', () => {
  const encrypted = encryptionXml(encryptedData(AES128, CHAPTER));

  it.each([
    ['別の名前空間のルート', '<rights xmlns="urn:example:rights"/>'],
    ['名前空間のないルート', '<rights/>'],
    [
      'ADEPT の名前空間が、子の要素にだけある',
      `<rights xmlns="urn:example:rights"><adept:token xmlns:adept="${ADEPT_NS}"/></rights>`,
    ],
    ['ADEPT に似た名前空間（末尾に / がある）', `<r:rights xmlns:r="${ADEPT_NS}/"/>`],
    [
      'ADEPT に似た名前空間（大文字小文字が違う）',
      `<r:rights xmlns:r="${ADEPT_NS.toUpperCase()}"/>`,
    ],
    ['XML でない', 'これは XML ではありません'],
    ['閉じていない要素（名前空間は ADEPT）', `<adept:rights xmlns:adept="${ADEPT_NS}">`],
    ['空', ''],
  ])('rights.xml が ADEPT のルートでない（%s）なら、UNKNOWN_PROTECTION', async (_label, rights) => {
    expect(await judge({ [ENCRYPTION]: encrypted, [RIGHTS]: rights })).toEqual(UNKNOWN_PROTECTION);
  });

  it('rights.xml がなければ、UNKNOWN_PROTECTION', async () => {
    expect(await judge({ [ENCRYPTION]: encrypted })).toEqual(UNKNOWN_PROTECTION);
  });

  it.each(['CORRUPT', 'TOO_LARGE'] as const)(
    'rights.xml を ZIP が読めない（%s）なら、ADEPT とは決められず、UNKNOWN_PROTECTION',
    async (failure) => {
      expect(await judge({ [ENCRYPTION]: encrypted, [RIGHTS]: { failure } })).toEqual(
        UNKNOWN_PROTECTION,
      );
    },
  );

  it('rights.xml の入れ子が深すぎれば（ルートが ADEPT でも）、読めないので UNKNOWN_PROTECTION', async () => {
    const depth = IMPORT_MAX_XML_DEPTH + 1;
    const deep = `<r xmlns="${ADEPT_NS}">${nested(depth)}</r>`;

    expect(await judge({ [ENCRYPTION]: encrypted, [RIGHTS]: deep })).toEqual(UNKNOWN_PROTECTION);
  });

  it('rights.xml は、暗号化を断るときだけ、encryption.xml のあとに、1 回だけ読む（読む上限は IMPORT_MAX_XML_BYTES）', async () => {
    const { result, zip } = await judgeWithRequests({
      [ENCRYPTION]: encrypted,
      [RIGHTS]: adeptRights(),
    });

    expect(result).toEqual(DRM);
    expect(zip.requests()).toEqual([
      { name: ENCRYPTION, maxBytes: IMPORT_MAX_XML_BYTES },
      { name: RIGHTS, maxBytes: IMPORT_MAX_XML_BYTES },
    ]);
  });

  it('フォントの難読化だけの本は、encryption.xml を 1 回だけ読み、rights.xml は読まない', async () => {
    const { zip } = await judgeWithRequests({
      [ENCRYPTION]: encryptionXml(encryptedData(IDPF_FONT, FONT)),
      [RIGHTS]: adeptRights(),
    });

    expect(zip.requests()).toEqual([{ name: ENCRYPTION, maxBytes: IMPORT_MAX_XML_BYTES }]);
  });
});

describe('checkProtection：license.lcpl（Readium LCP）', () => {
  it('license.lcpl があれば、DRM（あるかないかだけを見る。何も読まない）', async () => {
    const { result, zip } = await judgeWithRequests({ [LICENSE]: '' });

    expect(result).toEqual(DRM);
    expect(zip.requests()).toEqual([]);
  });

  it('encryption.xml がフォントの難読化だけでも、license.lcpl があれば DRM', async () => {
    const files = {
      [LICENSE]: '{}',
      [ENCRYPTION]: encryptionXml(encryptedData(IDPF_FONT, FONT)),
    };

    expect(await judge(files)).toEqual(DRM);
  });

  it('encryption.xml が壊れていても、license.lcpl があれば、先に DRM が決まる（読まない）', async () => {
    const { result, zip } = await judgeWithRequests({ [LICENSE]: '{}', [ENCRYPTION]: '<broken' });

    expect(result).toEqual(DRM);
    expect(zip.requests()).toEqual([]);
  });
});

describe('checkProtection：encryption.xml が読めないとき', () => {
  it.each([
    ['閉じていない要素', '<encryption>'],
    ['XML でない', 'これは XML ではありません'],
    ['空', ''],
    ['複数のルート', '<a/><b/>'],
  ])('XML として読めない（%s）なら、CORRUPT', async (_label, text) => {
    expect(await judge({ [ENCRYPTION]: text })).toEqual(CORRUPT);
  });

  it('入れ子が IMPORT_MAX_XML_DEPTH を超えれば、TOO_LARGE', async () => {
    const files = { [ENCRYPTION]: nested(IMPORT_MAX_XML_DEPTH + 1) };

    expect(await judge(files)).toEqual(TOO_LARGE);
  });

  it.each([
    ['CORRUPT', CORRUPT],
    ['TOO_LARGE', TOO_LARGE],
  ] as const)(
    'ZIP が encryption.xml を読めない理由（%s）は、そのまま返す',
    async (failure, expected) => {
      expect(await judge({ [ENCRYPTION]: { failure } })).toEqual(expected);
    },
  );

  it('読めないときは、rights.xml を読みにいかない', async () => {
    const { result, zip } = await judgeWithRequests({
      [ENCRYPTION]: '<encryption>',
      [RIGHTS]: adeptRights(),
    });

    expect(result).toEqual(CORRUPT);
    expect(requestedNames(zip)).toEqual([ENCRYPTION]);
  });
});

describe('checkProtection：ZIP の読み出しの例外', () => {
  /** 指定した名前の読み出しだけが、例外で失敗する ZIP。 */
  function failingOn(
    files: Readonly<Record<string, FakeEntry>>,
    failingName: string,
  ): Parameters<typeof checkProtection>[0] {
    const inner = fakeZip(files);
    return {
      has: inner.has,
      readBytes: (name, maxBytes) =>
        name === failingName ? Promise.reject(SOURCE_FAILURE) : inner.readBytes(name, maxBytes),
    };
  }

  it('encryption.xml の読み出しで例外が出たら、その例外をそのまま投げる（読めない本とは扱わない）', async () => {
    const zip = failingOn({ [ENCRYPTION]: encryptionXml() }, ENCRYPTION);

    await expect(checkProtection(zip)).rejects.toBe(SOURCE_FAILURE);
  });

  it('rights.xml の読み出しで例外が出たら、その例外をそのまま投げる（UNKNOWN_PROTECTION にしない）', async () => {
    const files = { [ENCRYPTION]: encryptionXml(encryptedData(AES128, CHAPTER)), [RIGHTS]: '<r/>' };

    await expect(checkProtection(failingOn(files, RIGHTS))).rejects.toBe(SOURCE_FAILURE);
  });
});
