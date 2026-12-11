import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ImportRejectReason } from '../../../src/shared/types/import.ts';
import { containerXml, fixtureIdentifier } from './epub.ts';
import { buildF11, f11Base, type RejectBook } from './f11.ts';
import { readZip } from './readers.ts';
import { writeZip } from './zip.ts';

// tests/fixtures/build/f11.ts（F-11 拒否用セット。docs/05 §3.1、§3.2）の試験。
// 実行：node --test "tests/fixtures/build/*.test.ts"（pnpm test:scripts）。
//
// F-11 の役目は、取り込みの判定（詳細設計§9）が、判定表の行ごとに、決めた理由で断ることを確かめる材料になること。
// 1冊が、理由のわからない複数の不正を持つと、断った理由が、決めた不正のせいだと言えなくなる。
// そこで、すべての本を、ふつうのリフロー型 EPUB 3（土台）から、決めた1か所だけを変えて作り、
// ここでは、土台との違いが、その1か所だけであることを、別に書いた読み手（readers.ts）で確かめる。
//
// あえてやらなかったこと：
// - 判定そのものを確かめること。判定は、取り込みの判定の側の試験（tests/main/）が、この本を使って確かめる。
// - 土台の本に EPUBCheck をかけること。拒否用の本は、意図した不正を含むので、検査の対象にしない（docs/05 §3.2）。

const EXPECTED: readonly (readonly [string, ImportRejectReason | null])[] = [
  ['F-11-not-epub', 'NOT_EPUB'],
  ['F-11-corrupt-zip', 'CORRUPT'],
  ['F-11-no-mimetype', 'NOT_EPUB'],
  ['F-11-epub2', 'UNSUPPORTED_VERSION'],
  ['F-11-version-30', 'INVALID_VERSION'],
  ['F-11-fixed-all', 'FIXED_LAYOUT'],
  ['F-11-fixed-partial', 'FIXED_LAYOUT'],
  ['F-11-lcp', 'DRM'],
  ['F-11-adobe-drm', 'DRM'],
  ['F-11-unknown-protection', 'UNKNOWN_PROTECTION'],
  ['F-11-rights-only', null],
];

const BASE_NAMES = [
  'mimetype',
  'META-INF/container.xml',
  'EPUB/package.opf',
  'EPUB/nav.xhtml',
  'EPUB/text/ch1.xhtml',
  'EPUB/text/ch2.xhtml',
];

const OPF = 'EPUB/package.opf';
const ENCRYPTION = 'META-INF/encryption.xml';
const RIGHTS = 'META-INF/rights.xml';
const LICENSE = 'META-INF/license.lcpl';

const MODIFIED_LINE = '    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>';
const ITEMREF_CH2 = '    <itemref idref="ch2"/>';

/** 土台の OPF の全文（手で書いた期待値）。 */
function baseOpf(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id">',
    '  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">',
    `    <dc:identifier id="pub-id">${fixtureIdentifier('F-11')}</dc:identifier>`,
    '    <dc:title>拒否用の本の土台 F-11</dc:title>',
    '    <dc:language>ja</dc:language>',
    '    <dc:creator>試験用の著者</dc:creator>',
    MODIFIED_LINE,
    '  </metadata>',
    '  <manifest>',
    '    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '    <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>',
    '    <item id="ch2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>',
    '  </manifest>',
    '  <spine>',
    '    <itemref idref="ch1"/>',
    ITEMREF_CH2,
    '  </spine>',
    '</package>',
    '',
  ].join('\n');
}

const ADEPT_RIGHTS = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<adept:rights xmlns:adept="http://ns.adobe.com/adept">',
  '  <adept:licenseToken>',
  `    <adept:resource>${fixtureIdentifier('F-11-rights')}</adept:resource>`,
  '  </adept:licenseToken>',
  '</adept:rights>',
  '',
].join('\n');

function encryptionFor(algorithm: string, uri: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">',
    '  <enc:EncryptedData>',
    `    <enc:EncryptionMethod Algorithm="${algorithm}"/>`,
    '    <enc:CipherData>',
    `      <enc:CipherReference URI="${uri}"/>`,
    '    </enc:CipherData>',
    '  </enc:EncryptedData>',
    '</encryption>',
    '',
  ].join('\n');
}

function book(id: string): RejectBook {
  const found = buildF11().find((candidate) => candidate.id === id);
  assert.ok(found, `${id} がない`);
  return found;
}

/** ZIP の項目を、名前から中身を引ける形にする。名前が重なっていれば、例外にする。 */
function entriesOf(epub: Uint8Array): Map<string, Buffer> {
  const map = new Map<string, Buffer>();
  for (const entry of readZip(epub).entries) {
    assert.ok(!map.has(entry.name), `名前が重なっている：${entry.name}`);
    map.set(entry.name, Buffer.from(entry.data));
  }
  return map;
}

function baseEntries(): Map<string, Buffer> {
  return entriesOf(writeZip(f11Base().entries));
}

function textOf(entries: Map<string, Buffer>, name: string): string {
  const data = entries.get(name);
  assert.ok(data, `${name} がない`);
  return data.toString('utf8');
}

interface Difference {
  /** 土台にない項目（変えた本の並び順）。 */
  readonly added: string[];
  /** 土台にあって、なくなった項目。 */
  readonly removed: string[];
  /** どちらにもあって、中身が違う項目。 */
  readonly changed: string[];
}

function difference(base: Map<string, Buffer>, variant: Map<string, Buffer>): Difference {
  return {
    added: [...variant.keys()].filter((name) => !base.has(name)),
    removed: [...base.keys()].filter((name) => !variant.has(name)),
    changed: [...variant.keys()].filter((name) => {
      const before = base.get(name);
      return before !== undefined && !before.equals(variant.get(name) ?? Buffer.alloc(0));
    }),
  };
}

/** 1か所だけ置き換える。置き換える前の文字列が、ちょうど1つでなければ、例外にする（試験の取り違えを防ぐ）。 */
function replaceOnce(text: string, from: string, to: string): string {
  assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} が、ちょうど1つではない`);
  return text.replace(from, to);
}

describe('buildF11（F-11 の一覧）', () => {
  test('11 冊。決めた順で、名前は重ならず、ファイル名にそのまま使える', () => {
    const books = buildF11();
    assert.deepEqual(
      books.map((entry) => entry.id),
      EXPECTED.map(([id]) => id),
    );
    assert.equal(new Set(books.map((entry) => entry.id)).size, books.length);
    for (const entry of books) {
      assert.match(entry.id, /^[A-Za-z0-9][A-Za-z0-9-]*$/);
    }
  });

  test('本ごとに、期待する判定を持つ。拒否する本は理由、受理する本（rights.xml だけ）は null', () => {
    for (const [id, reason] of EXPECTED) {
      assert.equal(book(id).expectedReason, reason, id);
    }
    assert.equal(buildF11().filter((entry) => entry.expectedReason === null).length, 1);
  });

  test('本ごとに、意図した不正（defect）を、空でない文で持つ。重ならない', () => {
    const defects = buildF11().map((entry) => entry.defect);
    assert.equal(defects.length, EXPECTED.length);
    for (const defect of defects) {
      assert.ok(defect.length > 0);
    }
    assert.equal(new Set(defects).size, defects.length);
  });

  test('2回作っても、同じバイト列', () => {
    const first = buildF11();
    const second = buildF11();
    assert.equal(first.length, EXPECTED.length);
    assert.equal(second.length, first.length);
    for (const [index, entry] of first.entries()) {
      const other = second[index];
      assert.ok(other);
      assert.ok(Buffer.from(other.epub).equals(Buffer.from(entry.epub)), entry.id);
    }
  });
});

describe('土台（f11Base。F-11 の本は、これから1か所だけを変えて作る）', () => {
  test('ZIP の項目は、mimetype、container.xml、パッケージ文書、目次、章 2 つの順', () => {
    assert.deepEqual([...baseEntries().keys()], BASE_NAMES);
    assert.deepEqual(
      f11Base().entries.map((entry) => entry.name),
      BASE_NAMES,
    );
  });

  test('mimetype は、先頭で、中身は application/epub+zip だけ。container.xml は、パッケージ文書を指す', () => {
    const entries = baseEntries();
    assert.equal(textOf(entries, 'mimetype'), 'application/epub+zip');
    assert.equal(textOf(entries, 'META-INF/container.xml'), containerXml());
    assert.match(textOf(entries, 'META-INF/container.xml'), /full-path="EPUB\/package\.opf"/);
  });

  test('パッケージ文書は、EPUB 3.0 のリフロー型（固定レイアウトの指定なし）で、章が 2 つ', () => {
    assert.equal(textOf(baseEntries(), OPF), baseOpf());
    assert.ok(!baseOpf().includes('rendition:'));
  });

  test('保護の痕跡（encryption.xml、rights.xml、license.lcpl）がない', () => {
    const entries = baseEntries();
    for (const name of [ENCRYPTION, RIGHTS, LICENSE]) {
      assert.ok(!entries.has(name), name);
    }
  });

  test('パッケージ文書の資源は、ZIP の項目としてすべてある（mimetype・META-INF のほかは、パッケージ文書と資源）', () => {
    const entries = baseEntries();
    for (const href of ['nav.xhtml', 'text/ch1.xhtml', 'text/ch2.xhtml']) {
      assert.ok(entries.has(`EPUB/${href}`), href);
      assert.ok(textOf(entries, `EPUB/${href}`).startsWith('<?xml'), href);
    }
  });
});

describe('F-11-not-epub（PDF の先頭バイト）', () => {
  test('先頭が %PDF-。ZIP の署名（PK）で始まらず、ZIP として読めない', () => {
    const { epub } = book('F-11-not-epub');
    const bytes = Buffer.from(epub);
    assert.equal(bytes.subarray(0, 5).toString('latin1'), '%PDF-');
    assert.notEqual(bytes.subarray(0, 2).toString('latin1'), 'PK');
    assert.ok(bytes.length > 100);
    assert.throws(() => readZip(epub));
  });

  test('EPUB の目印（mimetype、application/epub+zip）を含まない', () => {
    const text = Buffer.from(book('F-11-not-epub').epub).toString('latin1');
    assert.ok(!text.includes('mimetype'));
    assert.ok(!text.includes('epub+zip'));
  });
});

describe('F-11-corrupt-zip（途中で切れた ZIP）', () => {
  test('土台の ZIP の、中央ディレクトリより前だけ。先頭は ZIP の署名で、中央ディレクトリと終端の記録がない', () => {
    const base = writeZip(f11Base().entries);
    const centralOffset = base.readUInt32LE(base.length - 22 + 16);
    const bytes = Buffer.from(book('F-11-corrupt-zip').epub);
    assert.ok(centralOffset > 0 && centralOffset < base.length);
    assert.ok(bytes.equals(base.subarray(0, centralOffset)));
    assert.deepEqual([...bytes.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
    assert.ok(!bytes.includes(Buffer.from([0x50, 0x4b, 0x01, 0x02])));
    assert.ok(!bytes.includes(Buffer.from([0x50, 0x4b, 0x05, 0x06])));
  });

  test('ZIP として読めない', () => {
    // book() が、本がないことで投げた例外を、「読めない」と取り違えないよう、呼び出しは throws の外に出す
    const { epub } = book('F-11-corrupt-zip');
    assert.throws(() => readZip(epub));
  });
});

describe('F-11-no-mimetype（mimetype の項目がない）', () => {
  test('土台から、mimetype の項目を 1 つ取っただけ（ほかの項目は、名前・並び・中身とも同じ）', () => {
    const variant = entriesOf(book('F-11-no-mimetype').epub);
    assert.deepEqual(difference(baseEntries(), variant), {
      added: [],
      removed: ['mimetype'],
      changed: [],
    });
    assert.deepEqual([...variant.keys()], BASE_NAMES.slice(1));
  });
});

describe('F-11-epub2・F-11-version-30（OPF の version だけを変える）', () => {
  test('F-11-epub2：version="3.0" を version="2.0" にしただけ', () => {
    const variant = entriesOf(book('F-11-epub2').epub);
    assert.deepEqual(difference(baseEntries(), variant), {
      added: [],
      removed: [],
      changed: [OPF],
    });
    assert.equal(textOf(variant, OPF), replaceOnce(baseOpf(), 'version="3.0"', 'version="2.0"'));
    assert.deepEqual([...variant.keys()], BASE_NAMES);
  });

  test('F-11-version-30：version="3.0" を version="30" にしただけ', () => {
    const variant = entriesOf(book('F-11-version-30').epub);
    assert.deepEqual(difference(baseEntries(), variant), {
      added: [],
      removed: [],
      changed: [OPF],
    });
    assert.equal(textOf(variant, OPF), replaceOnce(baseOpf(), 'version="3.0"', 'version="30"'));
  });
});

describe('F-11-fixed-all・F-11-fixed-partial（固定レイアウト）', () => {
  test('F-11-fixed-all：パッケージ全体を pre-paginated にする meta を、1行足しただけ', () => {
    const variant = entriesOf(book('F-11-fixed-all').epub);
    assert.deepEqual(difference(baseEntries(), variant), {
      added: [],
      removed: [],
      changed: [OPF],
    });
    assert.equal(
      textOf(variant, OPF),
      replaceOnce(
        baseOpf(),
        MODIFIED_LINE,
        `${MODIFIED_LINE}\n    <meta property="rendition:layout">pre-paginated</meta>`,
      ),
    );
  });

  test('F-11-fixed-partial：章 2 の itemref だけに、rendition:layout-pre-paginated を付けた（パッケージ全体の指定はない）', () => {
    const variant = entriesOf(book('F-11-fixed-partial').epub);
    assert.deepEqual(difference(baseEntries(), variant), {
      added: [],
      removed: [],
      changed: [OPF],
    });
    const opf = textOf(variant, OPF);
    assert.equal(
      opf,
      replaceOnce(
        baseOpf(),
        ITEMREF_CH2,
        '    <itemref idref="ch2" properties="rendition:layout-pre-paginated"/>',
      ),
    );
    assert.ok(!opf.includes('rendition:layout"'));
  });
});

describe('F-11-lcp（LCP のライセンスファイル）', () => {
  test('土台に、META-INF/license.lcpl を 1 つ足しただけ。中身は、JSON のオブジェクト', () => {
    const variant = entriesOf(book('F-11-lcp').epub);
    assert.deepEqual(difference(baseEntries(), variant), {
      added: [LICENSE],
      removed: [],
      changed: [],
    });
    const license: unknown = JSON.parse(textOf(variant, LICENSE));
    assert.ok(typeof license === 'object' && license !== null && !Array.isArray(license));
    assert.deepEqual(Object.keys(license).sort(), ['id', 'issued', 'provider']);
    assert.equal((license as { provider: string }).provider, 'https://lcp.example.invalid/');
  });

  test('container.xml のすぐ後ろに足す（ほかの項目の並びは、土台のまま）', () => {
    const names = [...entriesOf(book('F-11-lcp').epub).keys()];
    assert.deepEqual(names, [BASE_NAMES[0], BASE_NAMES[1], LICENSE, ...BASE_NAMES.slice(2)]);
  });
});

describe('F-11-adobe-drm・F-11-unknown-protection・F-11-rights-only（保護）', () => {
  test('F-11-adobe-drm：字体でない資源の暗号化（encryption.xml）と、Adobe ADEPT の rights.xml を足しただけ', () => {
    const variant = entriesOf(book('F-11-adobe-drm').epub);
    assert.deepEqual(difference(baseEntries(), variant), {
      added: [ENCRYPTION, RIGHTS],
      removed: [],
      changed: [],
    });
    assert.equal(
      textOf(variant, ENCRYPTION),
      encryptionFor('http://www.w3.org/2001/04/xmlenc#aes128-cbc', 'EPUB/text/ch1.xhtml'),
    );
    assert.equal(textOf(variant, RIGHTS), ADEPT_RIGHTS);
    assert.deepEqual(
      [...variant.keys()],
      [BASE_NAMES[0], BASE_NAMES[1], ENCRYPTION, RIGHTS, ...BASE_NAMES.slice(2)],
    );
  });

  test('F-11-unknown-protection：未知の方式の encryption.xml を足しただけ（rights.xml はない）', () => {
    const variant = entriesOf(book('F-11-unknown-protection').epub);
    assert.deepEqual(difference(baseEntries(), variant), {
      added: [ENCRYPTION],
      removed: [],
      changed: [],
    });
    assert.equal(
      textOf(variant, ENCRYPTION),
      encryptionFor('http://example.invalid/unknown-cipher', 'EPUB/text/ch1.xhtml'),
    );
  });

  test('F-11-rights-only：Adobe ADEPT の rights.xml を足しただけ（暗号化はない）', () => {
    const variant = entriesOf(book('F-11-rights-only').epub);
    assert.deepEqual(difference(baseEntries(), variant), {
      added: [RIGHTS],
      removed: [],
      changed: [],
    });
    assert.equal(textOf(variant, RIGHTS), ADEPT_RIGHTS);
    assert.ok(!variant.has(ENCRYPTION));
  });

  test('暗号化が指す資源は、どれも、本の中にある', () => {
    for (const id of ['F-11-adobe-drm', 'F-11-unknown-protection']) {
      const entries = entriesOf(book(id).epub);
      const match = /CipherReference URI="([^"]+)"/.exec(textOf(entries, ENCRYPTION));
      assert.ok(match?.[1], id);
      assert.ok(entries.has(match[1]), `${id}：${match[1]}`);
    }
  });
});
