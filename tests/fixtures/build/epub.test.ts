import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  buildEpub,
  containerXml,
  DEFAULT_MODIFIED,
  epubEntries,
  type EpubResource,
  type EpubSpec,
  escapeXml,
  fixtureIdentifier,
  PACKAGE_PATH,
  packageOpf,
  uuidV5,
} from './epub.ts';
import { readZip } from './readers.ts';
import { writeZip } from './zip.ts';

// tests/fixtures/build/epub.ts（合成EPUBの組み立て：mimetype、container.xml、パッケージ文書。docs/05 §3.2）の試験。
// 実行：node --test "tests/fixtures/build/*.test.ts"（pnpm test:scripts）。
//
// XML は、期待する全文と比べる。XML の読み手（依存）を足さずに済み、空白や属性の順まで決まる。
// 仕様に合っているか（EPUBCheck）は、M0-07c で、生成した本を実際に検査して確かめる。

function lines(...text: string[]): string {
  return text.join('\n') + '\n';
}

const XHTML = 'application/xhtml+xml';

const nav: EpubResource = {
  id: 'nav',
  href: 'nav.xhtml',
  mediaType: XHTML,
  properties: ['nav'],
  data: '<nav/>',
};
const chapter: EpubResource = { id: 'c1', href: 'text/c1.xhtml', mediaType: XHTML, data: '本文' };
const cover: EpubResource = {
  id: 'cover',
  href: 'images/cover.png',
  mediaType: 'image/png',
  properties: ['cover-image'],
  data: Uint8Array.of(0x89, 0x50, 0x4e, 0x47),
};

const baseSpec: EpubSpec = {
  identifier: 'urn:uuid:12345678-1234-5234-8234-123456789abc',
  title: 'テスト本',
  language: 'ja',
  resources: [nav, chapter],
  spine: ['c1'],
};

describe('escapeXml', () => {
  test('& < > " を、実体参照にする。& は最初に（二重に変えない）', () => {
    assert.equal(escapeXml('<a href="x">&</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;');
    assert.equal(escapeXml('&amp;'), '&amp;amp;');
  });

  test('ほかの文字（日本語、改行、アポストロフィ）は、そのまま', () => {
    assert.equal(escapeXml("日本語\nit's"), "日本語\nit's");
  });
});

describe('containerXml', () => {
  test('パッケージ文書の場所（EPUB/package.opf）を指す', () => {
    assert.equal(PACKAGE_PATH, 'EPUB/package.opf');
    assert.equal(
      containerXml(),
      lines(
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">',
        '  <rootfiles>',
        '    <rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/>',
        '  </rootfiles>',
        '</container>',
      ),
    );
  });
});

describe('packageOpf', () => {
  test('すべてを指定した例の全文（書誌、固定の更新日時、マニフェストの属性、読む順）', () => {
    assert.equal(
      packageOpf({
        ...baseSpec,
        creators: ['著者A', '著者B'],
        resources: [nav, chapter, cover],
        spine: ['c1'],
      }),
      lines(
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id">',
        '  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">',
        '    <dc:identifier id="pub-id">urn:uuid:12345678-1234-5234-8234-123456789abc</dc:identifier>',
        '    <dc:title>テスト本</dc:title>',
        '    <dc:language>ja</dc:language>',
        '    <dc:creator>著者A</dc:creator>',
        '    <dc:creator>著者B</dc:creator>',
        '    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>',
        '  </metadata>',
        '  <manifest>',
        '    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
        '    <item id="c1" href="text/c1.xhtml" media-type="application/xhtml+xml"/>',
        '    <item id="cover" href="images/cover.png" media-type="image/png" properties="cover-image"/>',
        '  </manifest>',
        '  <spine>',
        '    <itemref idref="c1"/>',
        '  </spine>',
        '</package>',
      ),
    );
  });

  test('更新日時の既定は、固定値（今の時刻を使わない）。指定すれば、その値', () => {
    assert.equal(DEFAULT_MODIFIED, '2026-01-01T00:00:00Z');
    assert.match(
      packageOpf(baseSpec),
      /<meta property="dcterms:modified">2026-01-01T00:00:00Z<\/meta>/,
    );
    assert.match(
      packageOpf({ ...baseSpec, modified: '2027-02-03T04:05:06Z' }),
      /<meta property="dcterms:modified">2027-02-03T04:05:06Z<\/meta>/,
    );
  });

  test('著者がなければ dc:creator を書かない。空の配列でも同じ', () => {
    assert.doesNotMatch(packageOpf(baseSpec), /dc:creator/);
    assert.doesNotMatch(packageOpf({ ...baseSpec, creators: [] }), /dc:creator/);
  });

  test('ページを進める向きは、指定したときだけ spine に書く', () => {
    assert.match(packageOpf(baseSpec), /<spine>\n/);
    assert.match(
      packageOpf({ ...baseSpec, pageProgressionDirection: 'rtl' }),
      /<spine page-progression-direction="rtl">\n/,
    );
    assert.match(
      packageOpf({ ...baseSpec, pageProgressionDirection: 'ltr' }),
      /<spine page-progression-direction="ltr">\n/,
    );
  });

  test('properties は、空白で区切って並べる。なければ属性ごと書かない', () => {
    const opf = packageOpf({
      ...baseSpec,
      resources: [
        nav,
        { ...chapter, properties: ['svg', 'scripted'] },
        { id: 'css', href: 'style.css', mediaType: 'text/css', data: '', properties: [] },
      ],
    });
    assert.match(
      opf,
      /<item id="c1" href="text\/c1.xhtml" media-type="application\/xhtml\+xml" properties="svg scripted"\/>/,
    );
    assert.match(opf, /<item id="css" href="style.css" media-type="text\/css"\/>/);
  });

  test('読む順（spine）は、与えた id の順。マニフェストは、与えた資源の順', () => {
    const second: EpubResource = { ...chapter, id: 'c2', href: 'text/c2.xhtml' };
    const opf = packageOpf({ ...baseSpec, resources: [nav, chapter, second], spine: ['c2', 'c1'] });
    assert.ok(opf.indexOf('id="c1"') < opf.indexOf('id="c2"'), 'マニフェストの順');
    assert.ok(opf.indexOf('idref="c2"') < opf.indexOf('idref="c1"'), 'spine の順');
  });

  test('書誌の値と属性の値は、XML として書き出す（& < > " を実体参照にする）', () => {
    const opf = packageOpf({
      ...baseSpec,
      identifier: 'urn:x:a&b',
      title: 'Tom & Jerry <1> "x"',
      language: 'x<y',
      creators: ['A & B'],
      modified: '2026&01',
      resources: [
        nav,
        { ...chapter, id: 'a"b', href: 'a&b.xhtml', mediaType: 'a<b', properties: ['p"q', 'r>s'] },
      ],
      spine: ['a"b'],
    });
    assert.match(opf, /<dc:identifier id="pub-id">urn:x:a&amp;b<\/dc:identifier>/);
    assert.match(opf, /<dc:title>Tom &amp; Jerry &lt;1&gt; &quot;x&quot;<\/dc:title>/);
    assert.match(opf, /<dc:language>x&lt;y<\/dc:language>/);
    assert.match(opf, /<dc:creator>A &amp; B<\/dc:creator>/);
    assert.match(opf, /<meta property="dcterms:modified">2026&amp;01<\/meta>/);
    assert.match(
      opf,
      /<item id="a&quot;b" href="a&amp;b.xhtml" media-type="a&lt;b" properties="p&quot;q r&gt;s"\/>/,
    );
    assert.match(opf, /<itemref idref="a&quot;b"\/>/);
  });

  test('id が重複する、spine が未登録の id を指す、href が重複するときは、例外にする', () => {
    assert.throws(
      () => packageOpf({ ...baseSpec, resources: [nav, { ...chapter, id: 'nav' }] }),
      /id.*nav/,
    );
    assert.throws(
      () => packageOpf({ ...baseSpec, resources: [nav, { ...chapter, href: 'nav.xhtml' }] }),
      /href.*nav\.xhtml/,
    );
    assert.throws(() => packageOpf({ ...baseSpec, spine: ['c1', 'missing'] }), /spine.*missing/);
  });
});

describe('epubEntries', () => {
  const spec: EpubSpec = { ...baseSpec, resources: [nav, chapter, cover], spine: ['c1'] };

  test('mimetype、container.xml、パッケージ文書の順に並べ、そのあとに資源を、与えた順に並べる', () => {
    assert.deepEqual(
      epubEntries(spec).map((entry) => entry.name),
      [
        'mimetype',
        'META-INF/container.xml',
        'EPUB/package.opf',
        'EPUB/nav.xhtml',
        'EPUB/text/c1.xhtml',
        'EPUB/images/cover.png',
      ],
    );
  });

  test('mimetype の中身は application/epub+zip（改行なしの20バイト）', () => {
    const first = epubEntries(spec)[0];
    assert.ok(first);
    assert.equal(first.name, 'mimetype');
    assert.equal(first.data, 'application/epub+zip');
    assert.equal(Buffer.byteLength(first.data), 20);
  });

  test('container.xml が指す場所に、パッケージ文書がある', () => {
    const entries = epubEntries(spec);
    const container = entries.find((entry) => entry.name === 'META-INF/container.xml');
    const fullPath = /full-path="([^"]+)"/.exec(String(container?.data))?.[1];
    assert.equal(fullPath, PACKAGE_PATH);
    assert.equal(entries.find((entry) => entry.name === fullPath)?.data, packageOpf(spec));
  });

  test('資源の中身は、そのまま入る（文字列は文字列、バイト列はバイト列）', () => {
    const entries = epubEntries(spec);
    assert.equal(entries.find((entry) => entry.name === 'EPUB/text/c1.xhtml')?.data, '本文');
    assert.deepEqual(
      entries.find((entry) => entry.name === 'EPUB/images/cover.png')?.data,
      Uint8Array.of(0x89, 0x50, 0x4e, 0x47),
    );
  });

  test('仕様が正しくなければ、例外にする（packageOpf と同じ検査）', () => {
    assert.throws(() => epubEntries({ ...baseSpec, spine: ['missing'] }), /missing/);
  });

  // EPUB の外にある資源（リモート資源。外部のフォント、音声など）は、パッケージ文書の項目にだけ書く。
  // ZIP にも入れると、EPUBCheck が PKG-009 などで拒む（コンテナの中にない資源が、中にあることになる）。
  test('href が絶対URL（スキームで始まる）の資源は、マニフェストにだけ書き、ZIP の項目にしない', () => {
    const remote: EpubResource = {
      id: 'remote-font',
      href: 'https://external.invalid/font.woff2',
      mediaType: 'font/woff2',
      data: '',
    };
    const withRemote: EpubSpec = { ...baseSpec, resources: [nav, remote, chapter] };
    assert.deepEqual(
      epubEntries(withRemote).map((entry) => entry.name),
      [
        'mimetype',
        'META-INF/container.xml',
        'EPUB/package.opf',
        'EPUB/nav.xhtml',
        'EPUB/text/c1.xhtml',
      ],
    );
    assert.ok(
      packageOpf(withRemote).includes(
        '<item id="remote-font" href="https://external.invalid/font.woff2" media-type="font/woff2"/>',
      ),
    );
  });

  test('スキームの判定：大文字のスキームも絶対URL。途中のコロンだけでは、絶対URLにしない（text/a:b.xhtml は相対）', () => {
    const resources: EpubResource[] = [
      nav,
      { id: 'upper', href: 'HTTP://external.invalid/a', mediaType: 'audio/mpeg', data: '' },
      { id: 'colon', href: 'text/a:b.xhtml', mediaType: XHTML, data: '本文' },
    ];
    assert.deepEqual(
      epubEntries({ ...baseSpec, resources, spine: ['colon'] })
        .map((entry) => entry.name)
        .slice(3),
      ['EPUB/nav.xhtml', 'EPUB/text/a:b.xhtml'],
    );
  });
});

describe('buildEpub', () => {
  const spec: EpubSpec = { ...baseSpec, resources: [nav, chapter, cover], spine: ['c1'] };

  test('epubEntries を、そのまま ZIP にしたもの（読み戻すと、同じ名前と中身）', () => {
    const zip = readZip(buildEpub(spec));
    const expected = epubEntries(spec);
    assert.deepEqual(
      zip.entries.map((entry) => entry.name),
      expected.map((entry) => entry.name),
    );
    assert.deepEqual(buildEpub(spec), writeZip(expected));
  });

  test('先頭は mimetype。圧縮なし・余分なフィールドなしで、バイト30に名前、バイト38に中身がある', () => {
    const bytes = buildEpub(spec);
    // ファイルの種類を調べる道具（file コマンドなど）は、この位置の文字列で EPUB かを見分ける
    assert.equal(bytes.subarray(30, 38).toString('latin1'), 'mimetype');
    assert.equal(bytes.subarray(38, 58).toString('latin1'), 'application/epub+zip');
    const first = readZip(bytes).entries[0];
    assert.ok(first);
    assert.equal(first.name, 'mimetype');
    assert.equal(first.local.method, 0);
    assert.equal(first.local.extraLength, 0);
    assert.equal(first.central.method, 0);
    assert.equal(first.central.extraLength, 0);
  });

  test('同じ仕様から、同じバイト列になる', () => {
    assert.deepEqual(buildEpub(spec), buildEpub({ ...spec }));
  });
});

describe('uuidV5・fixtureIdentifier', () => {
  test('uuidV5：Python の uuid.uuid5(NAMESPACE_DNS, "python.org") と同じ値になる', () => {
    assert.equal(
      uuidV5('6ba7b810-9dad-11d1-80b4-00c04fd430c8', 'python.org'),
      '886313e1-3b8a-5372-9b90-0c9aee199e5d',
    );
  });

  test('uuidV5：名前空間が UUID（16バイト）でなければ、例外にする', () => {
    assert.throws(() => uuidV5('not-a-uuid', 'x'), RangeError);
    assert.throws(() => uuidV5('6ba7b810-9dad-11d1-80b4-00c04fd430', 'x'), RangeError);
  });

  test('fixtureIdentifier：本の名前から、決まった urn:uuid を作る（名前が違えば違う値）', () => {
    // Python の uuid.uuid5(UUID("4d3f0a3e-8a7b-5c11-9e2d-6f1b7a0c5e42"), name) で求めた値
    assert.equal(fixtureIdentifier('F-03'), 'urn:uuid:f16f37d8-00c1-5900-859d-ba8f14d991e4');
    assert.equal(fixtureIdentifier('F-04'), 'urn:uuid:90bf99a6-861b-5ab5-959e-3789ecc36cd0');
  });

  test('fixtureIdentifier：名前は UTF-8 で扱う（日本語の名前でも、決まった値）', () => {
    // Latin-1 などで扱うと、日本語の名前が、別の名前と同じバイト列になりうる
    assert.equal(fixtureIdentifier('日本語'), 'urn:uuid:2193ab44-6b3d-5bef-a3a6-d41d0f63d785');
  });

  test('fixtureIdentifier：UUID の形式（版 5、変種 8〜b）に合う', () => {
    assert.match(
      fixtureIdentifier('何か'),
      /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});
