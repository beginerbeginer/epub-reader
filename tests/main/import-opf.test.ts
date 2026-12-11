import { describe, expect, it } from 'vitest';
import {
  isFixedLayout,
  readBibliography,
  readPackageVersion,
  readStructure,
} from '../../src/main/import/opf.ts';
import type { Bibliography, OpfStructure } from '../../src/main/import/opf.ts';
import { parseXml } from '../../src/main/import/xml.ts';
import type { XmlElement } from '../../src/main/import/xml.ts';
import {
  DC_NS,
  DEFAULT_MANIFEST,
  DEFAULT_SPINE,
  OPF_NS,
  opfXml,
  packageXml,
} from './support/opf-xml.ts';

// OPF（package document）から、版・manifest と spine・レイアウト・書誌を読む部品（詳細設計§9.6.4〜9.6.7。M2-07c1）。
// OPF の文字列を、実際の XML の読み取り（parseXml）に通して渡す。
//
// あえてやらなかったこと：
// - 本物の EPUB の OPF を使うこと。著作物をリポジトリに入れない（CLAUDE.md の 12）。標準の位置に書いた、小さな OPF を、
//   試験ごとに作る（support/opf-xml.ts）。接頭辞・名前空間の書き方を試す試験は、文字列を直接書く。
// - 保護の判定（M2-07c2）と、href の解決・表紙の取り出し（M2-08）の試験。ここは、OPF の文字列から値を読むところまで。

/**
 * 空白が長く続く文字列の試験で並べる、空白の数。正規表現で前後の空白を除く書き方（`\s+$` の形）は、長さの二乗で時間が増える
 * （実測：4 万文字で約 2.7 秒、8 万文字で約 9.4 秒）。20 万文字なら、そういう書き方は 1 分近くかかって試験が落ち、1 文字ずつ見る書き方は一瞬で終わる。
 */
const LONG_WHITESPACE_RUN = 200_000;

/** 試験の文書から、ルートの要素を取り出す。読めなければ、試験を落とす。 */
function rootOf(xml: string): XmlElement {
  const result = parseXml(new TextEncoder().encode(xml));
  if (!result.ok) {
    throw new Error(`読めるはずの XML が、${result.error} で失敗しました`);
  }
  return result.value;
}

/** 読めるはずの OPF から、manifest と spine を取り出す。読めなければ、試験を落とす。 */
function structureOf(root: XmlElement): OpfStructure {
  const result = readStructure(root);
  if (!result.ok) {
    throw new Error(`読めるはずの manifest と spine が、${result.error} で失敗しました`);
  }
  return result.value;
}

function versionOf(xml: string): ReturnType<typeof readPackageVersion> {
  return readPackageVersion(rootOf(xml));
}

function structureResultOf(xml: string): ReturnType<typeof readStructure> {
  return readStructure(rootOf(xml));
}

function fixedLayoutOf(xml: string): boolean {
  const root = rootOf(xml);
  return isFixedLayout(root, structureOf(root));
}

function bibliographyOf(xml: string): Bibliography {
  const root = rootOf(xml);
  return readBibliography(root, structureOf(root));
}

/** 試験用の、spine の itemref の `properties` だけを持つ structure。 */
function structureWithSpineProperties(
  ...spineProperties: readonly (readonly string[])[]
): OpfStructure {
  return {
    manifest: [],
    spine: spineProperties.map((properties, index) => ({
      idref: `c${String(index + 1)}`,
      properties,
    })),
  };
}

describe('readPackageVersion', () => {
  it.each(['3.0', '3.1'])('version="%s" は、そのまま返る', (version) => {
    expect(versionOf(opfXml({ version }))).toEqual({ ok: true, value: version });
  });

  it.each(['2.0', '3.2', '4.0', '10.0', '3.10', '03.0', '3.00', '0.0', '1.2'])(
    'version="%s" は、UNSUPPORTED_VERSION（数字.数字の形で、3.0・3.1 でない）',
    (version) => {
      expect(versionOf(opfXml({ version }))).toEqual({ ok: false, error: 'UNSUPPORTED_VERSION' });
    },
  );

  it.each([
    '30',
    '',
    ' ',
    '3',
    '3.',
    '.0',
    '3.0.1',
    'v3.0',
    ' 3.0',
    '3.0 ',
    '３.０',
    '3,0',
    '-3.0',
    '3.0a',
  ])('version="%s" は、INVALID_VERSION（数字.数字の形でない）', (version) => {
    expect(versionOf(opfXml({ version }))).toEqual({ ok: false, error: 'INVALID_VERSION' });
  });

  it('version 属性がない → INVALID_VERSION', () => {
    expect(versionOf(opfXml({ version: null }))).toEqual({ ok: false, error: 'INVALID_VERSION' });
  });

  it('接頭辞つきの version（名前空間のある属性）だけがある → INVALID_VERSION', () => {
    const xml = `<package xmlns="${OPF_NS}" xmlns:o="${OPF_NS}" o:version="3.0"/>`;

    expect(versionOf(xml)).toEqual({ ok: false, error: 'INVALID_VERSION' });
  });

  it('接頭辞つきの package でも、version を読める', () => {
    expect(versionOf(`<o:package xmlns:o="${OPF_NS}" version="3.1"/>`)).toEqual({
      ok: true,
      value: '3.1',
    });
  });

  it('ルートが package でない → CORRUPT', () => {
    expect(versionOf(`<other xmlns="${OPF_NS}" version="3.0"/>`)).toEqual({
      ok: false,
      error: 'CORRUPT',
    });
  });

  it('package の名前空間が OPF でない → CORRUPT', () => {
    expect(versionOf('<package xmlns="urn:other" version="3.0"/>')).toEqual({
      ok: false,
      error: 'CORRUPT',
    });
  });

  it('package に名前空間がない → CORRUPT', () => {
    expect(versionOf('<package version="3.0"/>')).toEqual({ ok: false, error: 'CORRUPT' });
  });

  it('ルートの確かめは、版の確かめより先（別の名前空間で、版も不正）→ CORRUPT', () => {
    expect(versionOf('<package xmlns="urn:other" version="2.0"/>')).toEqual({
      ok: false,
      error: 'CORRUPT',
    });
  });
});

describe('readStructure：正常', () => {
  it('manifest と spine を、順に読む', () => {
    expect(structureResultOf(opfXml())).toEqual({
      ok: true,
      value: {
        manifest: [
          { id: 'c1', href: 'text/ch1.xhtml', mediaType: 'application/xhtml+xml', properties: [] },
          { id: 'c2', href: 'text/ch2.xhtml', mediaType: 'application/xhtml+xml', properties: [] },
          {
            id: 'nav',
            href: 'nav.xhtml',
            mediaType: 'application/xhtml+xml',
            properties: ['nav'],
          },
        ],
        spine: [
          { idref: 'c1', properties: [] },
          { idref: 'c2', properties: [] },
        ],
      },
    });
  });

  it('属性がなければ、空の文字列・空の並び', () => {
    const xml = opfXml({ manifest: '<item id="c1"/><item/>', spine: '<itemref idref="c1"/>' });

    expect(structureResultOf(xml)).toEqual({
      ok: true,
      value: {
        manifest: [
          { id: 'c1', href: '', mediaType: '', properties: [] },
          { id: '', href: '', mediaType: '', properties: [] },
        ],
        spine: [{ idref: 'c1', properties: [] }],
      },
    });
  });

  it('属性の値は、そのまま（前後の空白も、直さない）', () => {
    const xml = opfXml({
      manifest: '<item id=" c1 " href=" a b.xhtml " media-type=" text/x "/>',
      spine: '<itemref idref=" c1 "/>',
    });

    expect(structureResultOf(xml)).toEqual({
      ok: true,
      value: {
        manifest: [{ id: ' c1 ', href: ' a b.xhtml ', mediaType: ' text/x ', properties: [] }],
        spine: [{ idref: ' c1 ', properties: [] }],
      },
    });
  });

  it('properties は、空白（半角の空白・タブ・改行・CR）で分けた語の並び（空の語は捨てる）', () => {
    const xml = opfXml({
      manifest: '<item id="c1" properties="  a   b&#10;c&#9;d&#13;e  "/>',
      spine: '<itemref idref="c1" properties="x&#10;y   z"/>',
    });

    expect(structureResultOf(xml)).toEqual({
      ok: true,
      value: {
        manifest: [{ id: 'c1', href: '', mediaType: '', properties: ['a', 'b', 'c', 'd', 'e'] }],
        spine: [{ idref: 'c1', properties: ['x', 'y', 'z'] }],
      },
    });
  });

  it('properties は、XML の空白だけで分ける（U+00A0・全角の空白では、分けない）', () => {
    const xml = opfXml({
      manifest: '<item id="c1" properties="a\u00A0b\u3000c d"/>',
      spine: '<itemref idref="c1"/>',
    });

    const result = structureResultOf(xml);

    expect(result.ok && result.value.manifest[0]?.properties).toEqual(['a\u00A0b\u3000c', 'd']);
  });

  it('properties が空の文字列・空白だけ → 空の並び', () => {
    const xml = opfXml({
      manifest: '<item id="c1" properties=""/><item id="c2" properties="  "/>',
      spine: '<itemref idref="c1" properties=" "/>',
    });

    expect(structureResultOf(xml)).toEqual({
      ok: true,
      value: {
        manifest: [
          { id: 'c1', href: '', mediaType: '', properties: [] },
          { id: 'c2', href: '', mediaType: '', properties: [] },
        ],
        spine: [{ idref: 'c1', properties: [] }],
      },
    });
  });

  it('接頭辞つきの package・manifest・item・spine・itemref でも、同じ', () => {
    const xml =
      `<o:package xmlns:o="${OPF_NS}" version="3.0"><o:manifest>` +
      '<o:item id="c1" href="a.xhtml" media-type="application/xhtml+xml"/></o:manifest>' +
      '<o:spine><o:itemref idref="c1"/></o:spine></o:package>';

    expect(structureResultOf(xml)).toEqual({
      ok: true,
      value: {
        manifest: [
          { id: 'c1', href: 'a.xhtml', mediaType: 'application/xhtml+xml', properties: [] },
        ],
        spine: [{ idref: 'c1', properties: [] }],
      },
    });
  });

  it('id が重複した item は、エラーにしない（どちらも読む）', () => {
    const xml = opfXml({
      manifest: '<item id="c1" href="a"/><item id="c1" href="b"/>',
      spine: '<itemref idref="c1"/>',
    });

    const result = structureResultOf(xml);

    expect(result.ok && result.value.manifest.map((item) => item.href)).toEqual(['a', 'b']);
  });

  it('linear="no" の itemref も、数える（spine が、それだけでもよい）', () => {
    const xml = opfXml({ spine: '<itemref idref="c1" linear="no"/>' });

    expect(structureResultOf(xml)).toEqual({
      ok: true,
      value: expect.objectContaining({ spine: [{ idref: 'c1', properties: [] }] }) as OpfStructure,
    });
  });

  it('同じ idref の itemref が 2 つあっても、エラーにしない', () => {
    const xml = opfXml({ spine: '<itemref idref="c1"/><itemref idref="c1"/>' });

    const result = structureResultOf(xml);

    expect(result.ok && result.value.spine.length).toBe(2);
  });

  it('最初の manifest・spine だけを読む（2 つ目は、読まない）', () => {
    const xml = packageXml(
      '<metadata/>' +
        `<manifest>${DEFAULT_MANIFEST}</manifest><manifest><item id="late" href="late.xhtml"/></manifest>` +
        '<spine><itemref idref="c1"/></spine><spine><itemref idref="c2"/><itemref idref="c2"/></spine>',
    );

    const result = structureResultOf(xml);

    expect(result.ok && result.value.manifest.map((item) => item.id)).toEqual(['c1', 'c2', 'nav']);
    expect(result.ok && result.value.spine.map((item) => item.idref)).toEqual(['c1']);
  });

  it('manifest・spine の直下にない item・itemref は、読まない', () => {
    const xml = packageXml(
      '<metadata/>' +
        '<manifest><item id="c1" href="a"/><wrapper><item id="deep" href="b"/></wrapper></manifest>' +
        '<spine><itemref idref="c1"/><wrapper><itemref idref="deep"/></wrapper></spine>',
    );

    const result = structureResultOf(xml);

    expect(result.ok && result.value.manifest.map((item) => item.id)).toEqual(['c1']);
    expect(result.ok && result.value.spine.map((item) => item.idref)).toEqual(['c1']);
  });

  it('別の名前空間の item・itemref は、読まない', () => {
    const xml = packageXml(
      '<metadata/>' +
        '<manifest><item id="c1" href="a"/><item xmlns="urn:other" id="foreign" href="b"/></manifest>' +
        '<spine><itemref idref="c1"/><itemref xmlns="urn:other" idref="foreign"/></spine>',
    );

    const result = structureResultOf(xml);

    expect(result.ok && result.value.manifest.map((item) => item.id)).toEqual(['c1']);
    expect(result.ok && result.value.spine.map((item) => item.idref)).toEqual(['c1']);
  });

  it('別の名前空間の属性（x:id など）は、同じ名前の属性として読まない', () => {
    const xml = packageXml(
      '<metadata/>' +
        '<manifest xmlns:x="urn:x"><item id="c1" x:href="ignored" href="used" x:properties="p"/></manifest>' +
        '<spine xmlns:x="urn:x"><itemref idref="c1" x:properties="p"/></spine>',
    );

    expect(structureResultOf(xml)).toEqual({
      ok: true,
      value: {
        manifest: [{ id: 'c1', href: 'used', mediaType: '', properties: [] }],
        spine: [{ idref: 'c1', properties: [] }],
      },
    });
  });
});

describe('readStructure：CORRUPT', () => {
  it('manifest がない', () => {
    expect(structureResultOf(opfXml({ manifest: null }))).toEqual({ ok: false, error: 'CORRUPT' });
  });

  it('spine がない', () => {
    expect(structureResultOf(opfXml({ spine: null }))).toEqual({ ok: false, error: 'CORRUPT' });
  });

  it('itemref が 0 件', () => {
    expect(structureResultOf(opfXml({ spine: '' }))).toEqual({ ok: false, error: 'CORRUPT' });
  });

  it('idref がない', () => {
    expect(structureResultOf(opfXml({ spine: '<itemref/>' }))).toEqual({
      ok: false,
      error: 'CORRUPT',
    });
  });

  it('idref が空（id のない item があっても、一致とは扱わない）', () => {
    const xml = opfXml({
      manifest: '<item href="a"/><item id="c1"/>',
      spine: '<itemref idref=""/>',
    });

    expect(structureResultOf(xml)).toEqual({ ok: false, error: 'CORRUPT' });
  });

  it('idref が、manifest のどの id とも一致しない', () => {
    expect(structureResultOf(opfXml({ spine: '<itemref idref="nope"/>' }))).toEqual({
      ok: false,
      error: 'CORRUPT',
    });
  });

  it('2 つ目以降の itemref の idref が、一致しない（最初だけでなく、すべてを確かめる）', () => {
    expect(
      structureResultOf(opfXml({ spine: '<itemref idref="c1"/><itemref idref="nope"/>' })),
    ).toEqual({ ok: false, error: 'CORRUPT' });
  });

  it('idref の指す先が、2 つ目の manifest にしかない', () => {
    const xml = packageXml(
      '<metadata/><manifest><item id="c1" href="a"/></manifest>' +
        '<manifest><item id="late" href="b"/></manifest><spine><itemref idref="late"/></spine>',
    );

    expect(structureResultOf(xml)).toEqual({ ok: false, error: 'CORRUPT' });
  });

  it('manifest が、別の名前空間にある', () => {
    const xml = packageXml(
      `<metadata/><manifest xmlns="urn:other">${DEFAULT_MANIFEST}</manifest><spine>${DEFAULT_SPINE}</spine>`,
    );

    expect(structureResultOf(xml)).toEqual({ ok: false, error: 'CORRUPT' });
  });

  it('spine が、package の直下でなく、深い所にある', () => {
    const xml = packageXml(
      `<metadata/><manifest>${DEFAULT_MANIFEST}</manifest><wrapper><spine>${DEFAULT_SPINE}</spine></wrapper>`,
    );

    expect(structureResultOf(xml)).toEqual({ ok: false, error: 'CORRUPT' });
  });

  it('ルートが package でない', () => {
    const xml =
      `<other xmlns="${OPF_NS}"><manifest>${DEFAULT_MANIFEST}</manifest>` +
      `<spine>${DEFAULT_SPINE}</spine></other>`;

    expect(structureResultOf(xml)).toEqual({ ok: false, error: 'CORRUPT' });
  });

  it('package の名前空間が OPF でない', () => {
    const xml =
      `<package xmlns="urn:other"><manifest>${DEFAULT_MANIFEST}</manifest>` +
      `<spine>${DEFAULT_SPINE}</spine></package>`;

    expect(structureResultOf(xml)).toEqual({ ok: false, error: 'CORRUPT' });
  });
});

describe('isFixedLayout：package の rendition:layout', () => {
  const layoutMeta = (text: string, attributes = 'property="rendition:layout"'): string =>
    opfXml({ metadata: `<dc:title>t</dc:title><meta ${attributes}>${text}</meta>` });

  it.each([
    ['そのまま', 'pre-paginated', 'property="rendition:layout"'],
    ['前後の空白・改行つき', '\n  pre-paginated \t\n', 'property="rendition:layout"'],
    ['refines つき', 'pre-paginated', 'refines="#c1" property="rendition:layout"'],
    ['id・scheme つき', 'pre-paginated', 'id="l" scheme="x:y" property="rendition:layout"'],
  ])('pre-paginated（%s）→ true', (_label, text, attributes) => {
    expect(fixedLayoutOf(layoutMeta(text, attributes))).toBe(true);
  });

  it('reflowable の meta と、pre-paginated の meta があれば、1 か所でも固定なので true', () => {
    const xml = opfXml({
      metadata:
        '<meta property="rendition:layout">reflowable</meta>' +
        '<meta property="rendition:layout">pre-paginated</meta>',
    });

    expect(fixedLayoutOf(xml)).toBe(true);
  });

  it('接頭辞つきの meta でも、同じ', () => {
    const xml = packageXml(
      '<metadata xmlns:o="http://www.idpf.org/2007/opf"><o:meta property="rendition:layout">pre-paginated</o:meta></metadata>' +
        `<manifest>${DEFAULT_MANIFEST}</manifest><spine>${DEFAULT_SPINE}</spine>`,
    );

    expect(fixedLayoutOf(xml)).toBe(true);
  });

  it.each([
    ['reflowable', 'reflowable'],
    ['別の値', 'foo'],
    ['大文字小文字が違う', 'PRE-PAGINATED'],
    ['前に語がつく', 'x-pre-paginated'],
    ['後ろに語がつく', 'pre-paginated-x'],
    ['語が別れている', 'pre paginated'],
    ['空', ''],
  ])('値が %s → false', (_label, text) => {
    expect(fixedLayoutOf(layoutMeta(text))).toBe(false);
  });

  it('rendition:layout の指定がない → false', () => {
    expect(fixedLayoutOf(opfXml())).toBe(false);
  });

  it('property が rendition:layout でない（値が pre-paginated でも）→ false', () => {
    expect(fixedLayoutOf(layoutMeta('pre-paginated', 'property="rendition:orientation"'))).toBe(
      false,
    );
  });

  it('property がない meta → false', () => {
    expect(fixedLayoutOf(layoutMeta('pre-paginated', 'name="rendition:layout"'))).toBe(false);
  });

  it('値が content 属性にあって、文字列が空 → false', () => {
    const xml = opfXml({
      metadata: '<meta property="rendition:layout" content="pre-paginated"/>',
    });

    expect(fixedLayoutOf(xml)).toBe(false);
  });

  it('Kindle の書き方（name="fixed-layout"）は、見ない → false', () => {
    const xml = opfXml({ metadata: '<meta name="fixed-layout" content="true"/>' });

    expect(fixedLayoutOf(xml)).toBe(false);
  });

  it('別の名前空間の meta は、見ない → false', () => {
    const xml = opfXml({
      metadata: '<meta xmlns="urn:other" property="rendition:layout">pre-paginated</meta>',
    });

    expect(fixedLayoutOf(xml)).toBe(false);
  });

  it('metadata の直下でない meta は、見ない（package の直下）→ false', () => {
    const xml = packageXml(
      '<metadata/><meta property="rendition:layout">pre-paginated</meta>' +
        `<manifest>${DEFAULT_MANIFEST}</manifest><spine>${DEFAULT_SPINE}</spine>`,
    );

    expect(fixedLayoutOf(xml)).toBe(false);
  });

  it('metadata が複数あれば、どれにあっても true（2 つ目の metadata の meta も見る）', () => {
    const xml = packageXml(
      '<metadata><meta property="rendition:layout">reflowable</meta></metadata>' +
        '<metadata><meta property="rendition:layout">pre-paginated</meta></metadata>' +
        `<manifest>${DEFAULT_MANIFEST}</manifest><spine>${DEFAULT_SPINE}</spine>`,
    );

    expect(fixedLayoutOf(xml)).toBe(true);
  });

  it('metadata の直下でない meta は、見ない（深い所）→ false', () => {
    const xml = opfXml({
      metadata: '<wrapper><meta property="rendition:layout">pre-paginated</meta></wrapper>',
    });

    expect(fixedLayoutOf(xml)).toBe(false);
  });
});

describe('isFixedLayout：itemref の rendition:layout-pre-paginated', () => {
  // 読むのは、試験の中で（describe の本体で読むと、失敗したとき、ファイル全体が、試験の 0 件のまま落ちる）
  const defaultRoot = (): XmlElement => rootOf(opfXml());

  it.each([
    [['rendition:layout-pre-paginated']],
    [['page-spread-left', 'rendition:layout-pre-paginated', 'x']],
  ])('1 つ目の itemref の properties が %j → true', (properties) => {
    expect(isFixedLayout(defaultRoot(), structureWithSpineProperties(properties))).toBe(true);
  });

  it('2 つ目以降の itemref にあっても、true（すべての itemref を見る）', () => {
    expect(
      isFixedLayout(
        defaultRoot(),
        structureWithSpineProperties([], [], ['rendition:layout-pre-paginated']),
      ),
    ).toBe(true);
  });

  it.each([
    ['rendition:layout-reflowable'],
    ['rendition:layout-pre-paginated-x'],
    ['x-rendition:layout-pre-paginated'],
    ['layout-pre-paginated'],
    ['pre-paginated'],
    ['rendition:layout'],
  ])('語が %s → false（語が完全に一致したときだけ true）', (token) => {
    expect(isFixedLayout(defaultRoot(), structureWithSpineProperties([token]))).toBe(false);
  });

  it('itemref に properties がない → false', () => {
    expect(isFixedLayout(defaultRoot(), structureWithSpineProperties([], []))).toBe(false);
  });

  it('manifest の item の properties にある語は、見ない → false', () => {
    const structure: OpfStructure = {
      manifest: [
        { id: 'c1', href: 'a', mediaType: 'x', properties: ['rendition:layout-pre-paginated'] },
      ],
      spine: [{ idref: 'c1', properties: [] }],
    };

    expect(isFixedLayout(defaultRoot(), structure)).toBe(false);
  });

  it('itemref が reflowable でも、package が pre-paginated なら true（打ち消さない）', () => {
    const fixedRoot = rootOf(
      opfXml({ metadata: '<meta property="rendition:layout">pre-paginated</meta>' }),
    );

    expect(
      isFixedLayout(fixedRoot, structureWithSpineProperties(['rendition:layout-reflowable'])),
    ).toBe(true);
  });

  it('package が reflowable でも、itemref が pre-paginated なら true（打ち消さない）', () => {
    const reflowableRoot = rootOf(
      opfXml({ metadata: '<meta property="rendition:layout">reflowable</meta>' }),
    );

    expect(
      isFixedLayout(
        reflowableRoot,
        structureWithSpineProperties(['rendition:layout-pre-paginated']),
      ),
    ).toBe(true);
  });
});

describe('readBibliography：書名・著者・言語', () => {
  it('標準の位置の dc:title・dc:creator・dc:language を読む', () => {
    const xml = opfXml({
      metadata:
        '<dc:title>吾輩は猫である</dc:title><dc:creator>夏目 漱石</dc:creator><dc:language>ja</dc:language>',
    });

    expect(bibliographyOf(xml)).toMatchObject({
      title: '吾輩は猫である',
      authors: ['夏目 漱石'],
      language: 'ja',
    });
  });

  it('何もないときは、書名・言語が null、著者が空の並び', () => {
    expect(bibliographyOf(opfXml({ metadata: '' }))).toEqual({
      title: null,
      authors: [],
      language: null,
      pageProgressionDirection: 'default',
      cover: null,
    });
  });

  it('書名は、空でない最初のもの（空・空白だけは、飛ばす）', () => {
    const xml = opfXml({
      metadata:
        '<dc:title></dc:title><dc:title> \n </dc:title><dc:title>B</dc:title><dc:title>C</dc:title>',
    });

    expect(bibliographyOf(xml).title).toBe('B');
  });

  it('著者は、空でないものすべて（出てきた順。重複は消さない。空は飛ばす）', () => {
    const xml = opfXml({
      metadata:
        '<dc:creator>A</dc:creator><dc:creator/><dc:creator>B</dc:creator><dc:creator> </dc:creator><dc:creator>A</dc:creator>',
    });

    expect(bibliographyOf(xml).authors).toEqual(['A', 'B', 'A']);
  });

  it('著者は、role などの属性で絞り込まない', () => {
    const xml = opfXml({
      metadata:
        '<dc:creator opf:role="aut" xmlns:opf="http://www.idpf.org/2007/opf">著者</dc:creator>' +
        '<dc:creator id="t">訳者</dc:creator><dc:contributor>寄稿者</dc:contributor>',
    });

    expect(bibliographyOf(xml).authors).toEqual(['著者', '訳者']);
  });

  it('言語は、空でない最初のもの（形は、確かめない）', () => {
    const xml = opfXml({
      metadata:
        '<dc:language></dc:language><dc:language>not a language</dc:language><dc:language>en</dc:language>',
    });

    expect(bibliographyOf(xml).language).toBe('not a language');
  });

  it('CDATA の書名も読める', () => {
    expect(
      bibliographyOf(opfXml({ metadata: '<dc:title><![CDATA[A & B]]></dc:title>' })).title,
    ).toBe('A & B');
  });

  it('dc の接頭辞でなくても、名前空間が DC なら読む', () => {
    const xml = opfXml({
      metadata: `<d:title xmlns:d="${DC_NS}">T</d:title><d:creator xmlns:d="${DC_NS}">C</d:creator>`,
    });

    expect(bibliographyOf(xml)).toMatchObject({ title: 'T', authors: ['C'] });
  });

  it('dc の接頭辞でも、名前空間が DC でなければ読まない', () => {
    const xml = opfXml({
      metadata:
        '<dc:title xmlns:dc="urn:other">T</dc:title><dc:creator xmlns:dc="urn:other">C</dc:creator>',
    });

    expect(bibliographyOf(xml)).toMatchObject({ title: null, authors: [] });
  });

  it('名前空間が DC でない（OPF の title など）は、読まない', () => {
    expect(bibliographyOf(opfXml({ metadata: '<title>T</title>' })).title).toBeNull();
  });

  it('metadata が複数あれば、出てきた順に、すべて見る（書名・著者・言語）', () => {
    const xml = packageXml(
      '<metadata><dc:creator>A</dc:creator></metadata>' +
        '<metadata><dc:title>後の書名</dc:title><dc:creator>B</dc:creator><dc:language>ja</dc:language></metadata>' +
        `<manifest>${DEFAULT_MANIFEST}</manifest><spine>${DEFAULT_SPINE}</spine>`,
    );

    expect(bibliographyOf(xml)).toMatchObject({
      title: '後の書名',
      authors: ['A', 'B'],
      language: 'ja',
    });
  });

  it('metadata の直下でない dc:title は、読まない（package の直下）', () => {
    const xml = packageXml(
      `<metadata/><dc:title>X</dc:title><manifest>${DEFAULT_MANIFEST}</manifest><spine>${DEFAULT_SPINE}</spine>`,
    );

    expect(bibliographyOf(xml).title).toBeNull();
  });

  it('metadata の直下でない dc:title は、読まない（深い所）', () => {
    const xml = opfXml({ metadata: '<wrapper><dc:title>X</dc:title></wrapper>' });

    expect(bibliographyOf(xml).title).toBeNull();
  });
});

describe('readBibliography：空白の整え方', () => {
  const titleOf = (text: string): string | null =>
    bibliographyOf(opfXml({ metadata: `<dc:title>${text}</dc:title>` })).title;

  it('前後の空白を除き、中の連続する空白を、1 つの半角の空白にする', () => {
    expect(titleOf('\n  A \t B   C\n')).toBe('A B C');
  });

  it.each([
    ['半角の空白', ' '],
    ['タブ', '\t'],
    ['LF（文字参照）', '&#10;'],
    ['CR（文字参照）', '&#13;'],
  ])('前後の %s を除く', (_label, space) => {
    expect(titleOf(`${space}${space}A${space}${space}`)).toBe('A');
  });

  it('空白が 20 万文字続いても、すぐに整える（時間が、長さの二乗で増えない）', () => {
    const run = ' '.repeat(LONG_WHITESPACE_RUN);

    expect(titleOf(`a${run}b${run}`)).toBe('a b');
  });

  it('改行・タブの文字参照も、空白として整える', () => {
    expect(titleOf('A&#10;&#9;&#13;B')).toBe('A B');
  });

  it('全角の空白は、触らない（前後も、中も）', () => {
    expect(titleOf('　姓　名　')).toBe('　姓　名　');
  });

  it('全角の空白だけの書名は、空ではない（そのまま）', () => {
    expect(titleOf('　')).toBe('　');
  });

  it('改行しない空白（U+00A0）は、触らない', () => {
    expect(titleOf('a  b')).toBe('a  b');
  });

  it('著者・言語も、同じように整える', () => {
    const xml = opfXml({
      metadata: '<dc:creator>  夏目\n 漱石 </dc:creator><dc:language>\n ja \t</dc:language>',
    });

    expect(bibliographyOf(xml)).toMatchObject({ authors: ['夏目 漱石'], language: 'ja' });
  });
});

describe('readBibliography：ページ進行方向', () => {
  it.each(['ltr', 'rtl', 'default'])('page-progression-direction="%s" → その値', (value) => {
    const xml = opfXml({ spineAttributes: ` page-progression-direction="${value}"` });

    expect(bibliographyOf(xml).pageProgressionDirection).toBe(value);
  });

  it.each(['RTL', 'auto', '', ' rtl', 'rtl '])(
    'page-progression-direction="%s" → default（ほかの値）',
    (value) => {
      const xml = opfXml({ spineAttributes: ` page-progression-direction="${value}"` });

      expect(bibliographyOf(xml).pageProgressionDirection).toBe('default');
    },
  );

  it('spine が複数あれば、最初の spine の属性を使う', () => {
    const xml = packageXml(
      '<metadata/>' +
        `<manifest>${DEFAULT_MANIFEST}</manifest>` +
        `<spine page-progression-direction="rtl">${DEFAULT_SPINE}</spine>` +
        `<spine page-progression-direction="ltr">${DEFAULT_SPINE}</spine>`,
    );

    expect(bibliographyOf(xml).pageProgressionDirection).toBe('rtl');
  });

  it('属性がない → default', () => {
    expect(bibliographyOf(opfXml()).pageProgressionDirection).toBe('default');
  });
});

describe('readBibliography：表紙', () => {
  const COVER_ITEM = '<item id="img" href="images/cover.jpg" media-type="image/jpeg"';

  it('properties に cover-image のある項目が、表紙', () => {
    const xml = opfXml({
      manifest: `${DEFAULT_MANIFEST}${COVER_ITEM} properties="cover-image"/>`,
    });

    expect(bibliographyOf(xml).cover).toEqual({
      id: 'img',
      href: 'images/cover.jpg',
      mediaType: 'image/jpeg',
      properties: ['cover-image'],
    });
  });

  it('ほかの語と並んでいても、cover-image の語があれば、表紙', () => {
    const xml = opfXml({
      manifest: `${DEFAULT_MANIFEST}${COVER_ITEM} properties="svg cover-image scripted"/>`,
    });

    expect(bibliographyOf(xml).cover?.id).toBe('img');
  });

  it.each(['cover-images', 'x-cover-image', 'cover', 'image'])(
    'properties の語が %s → 表紙ではない（語が完全に一致したときだけ）',
    (token) => {
      const xml = opfXml({
        manifest: `${DEFAULT_MANIFEST}${COVER_ITEM} properties="${token}"/>`,
      });

      expect(bibliographyOf(xml).cover).toBeNull();
    },
  );

  it('cover-image の項目が複数あれば、最初のもの', () => {
    const xml = opfXml({
      manifest:
        '<item id="first" href="a.jpg" properties="cover-image"/>' +
        '<item id="second" href="b.jpg" properties="cover-image"/>' +
        DEFAULT_MANIFEST,
    });

    expect(bibliographyOf(xml).cover?.id).toBe('first');
  });

  it('EPUB 2 の書き方（meta name="cover" の content が、manifest の id）も、表紙', () => {
    const xml = opfXml({
      metadata: '<meta name="cover" content="img"/>',
      manifest: `${DEFAULT_MANIFEST}${COVER_ITEM}/>`,
    });

    expect(bibliographyOf(xml).cover).toEqual({
      id: 'img',
      href: 'images/cover.jpg',
      mediaType: 'image/jpeg',
      properties: [],
    });
  });

  it('cover-image の項目と、EPUB 2 の meta が食い違うときは、cover-image が勝つ', () => {
    const xml = opfXml({
      metadata: '<meta name="cover" content="legacy"/>',
      manifest:
        '<item id="legacy" href="old.jpg"/>' +
        '<item id="modern" href="new.jpg" properties="cover-image"/>' +
        DEFAULT_MANIFEST,
    });

    expect(bibliographyOf(xml).cover?.id).toBe('modern');
  });

  it('meta の content と同じ id の項目が複数あれば、最初のもの', () => {
    const xml = opfXml({
      metadata: '<meta name="cover" content="dup"/>',
      manifest: `<item id="dup" href="first.jpg"/><item id="dup" href="second.jpg"/>${DEFAULT_MANIFEST}`,
    });

    expect(bibliographyOf(xml).cover?.href).toBe('first.jpg');
  });

  it('meta の content が、manifest のどの id とも一致しない → null', () => {
    const xml = opfXml({ metadata: '<meta name="cover" content="nope"/>' });

    expect(bibliographyOf(xml).cover).toBeNull();
  });

  it('meta の content がない・空 → null（id のない項目があっても、一致とは扱わない）', () => {
    const noContent = opfXml({
      metadata: '<meta name="cover"/>',
      manifest: `<item href="a"/>${DEFAULT_MANIFEST}`,
    });
    const emptyContent = opfXml({
      metadata: '<meta name="cover" content=""/>',
      manifest: `<item href="a"/>${DEFAULT_MANIFEST}`,
    });

    expect(bibliographyOf(noContent).cover).toBeNull();
    expect(bibliographyOf(emptyContent).cover).toBeNull();
  });

  it('name が cover の meta が複数あれば、最初のものだけを見る（本を描く foliate-js と同じ）', () => {
    const xml = opfXml({
      metadata: '<meta name="cover" content="nope"/><meta name="cover" content="img"/>',
      manifest: `${DEFAULT_MANIFEST}${COVER_ITEM}/>`,
    });

    expect(bibliographyOf(xml).cover).toBeNull();
  });

  it('EPUB 2 の meta が、2 つ目の metadata にあっても、表紙', () => {
    const xml = packageXml(
      '<metadata/><metadata><meta name="cover" content="img"/></metadata>' +
        `<manifest>${DEFAULT_MANIFEST}${COVER_ITEM}/></manifest><spine>${DEFAULT_SPINE}</spine>`,
    );

    expect(bibliographyOf(xml).cover?.id).toBe('img');
  });

  it('name の値が違う meta（Cover・cover-image）は、見ない', () => {
    const xml = opfXml({
      metadata: '<meta name="Cover" content="img"/><meta name="cover-image" content="img"/>',
      manifest: `${DEFAULT_MANIFEST}${COVER_ITEM}/>`,
    });

    expect(bibliographyOf(xml).cover).toBeNull();
  });

  it('別の名前空間の meta は、見ない', () => {
    const xml = opfXml({
      metadata: '<meta xmlns="urn:other" name="cover" content="img"/>',
      manifest: `${DEFAULT_MANIFEST}${COVER_ITEM}/>`,
    });

    expect(bibliographyOf(xml).cover).toBeNull();
  });

  it('metadata の直下でない meta は、見ない', () => {
    const xml = packageXml(
      '<metadata/><meta name="cover" content="img"/>' +
        `<manifest>${DEFAULT_MANIFEST}${COVER_ITEM}/></manifest><spine>${DEFAULT_SPINE}</spine>`,
    );

    expect(bibliographyOf(xml).cover).toBeNull();
  });

  it('表紙の項目の href は、OPF からの相対のまま（直さない）', () => {
    const xml = opfXml({
      manifest: `${DEFAULT_MANIFEST}<item id="img" href="../img/%E8%A1%A8.jpg" properties="cover-image"/>`,
    });

    expect(bibliographyOf(xml).cover?.href).toBe('../img/%E8%A1%A8.jpg');
  });

  it('表紙がなければ null', () => {
    expect(bibliographyOf(opfXml()).cover).toBeNull();
  });
});

describe('readBibliography：すべてがそろった本', () => {
  it('書名・著者・言語・方向・表紙を、まとめて読む', () => {
    const xml = opfXml({
      metadata:
        '<dc:title>書名</dc:title><dc:creator>著者1</dc:creator><dc:creator>著者2</dc:creator>' +
        '<dc:language>ja</dc:language>',
      manifest: `${DEFAULT_MANIFEST}<item id="cover" href="c.png" media-type="image/png" properties="cover-image"/>`,
      spineAttributes: ' page-progression-direction="rtl"',
    });

    expect(bibliographyOf(xml)).toEqual({
      title: '書名',
      authors: ['著者1', '著者2'],
      language: 'ja',
      pageProgressionDirection: 'rtl',
      cover: { id: 'cover', href: 'c.png', mediaType: 'image/png', properties: ['cover-image'] },
    });
  });
});
