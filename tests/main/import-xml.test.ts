import { describe, expect, it } from 'vitest';
import { parseXml } from '../../src/main/import/xml.ts';
import type { XmlElement, XmlLimits } from '../../src/main/import/xml.ts';
import {
  IMPORT_MAX_XML_BYTES,
  IMPORT_MAX_XML_DEPTH,
  IMPORT_MAX_XML_NODES,
} from '../../src/shared/constants.ts';

// XML を木に読む部品（詳細設計§9.6.2。M2-07c1）。ファイルにも ZIP にも触らないので、文字列（UTF-8 のバイト列）を渡す。
//
// あえてやらなかったこと：
// - saxes の内部の細かい動き（イベントの順序、位置の記録など）の試験。取り込みに必要な性質（名前空間の解決、
//   整形式でない XML を断ること、実体を展開しないこと）だけを、外から確かめる。ライブラリを取り替えても、
//   この試験が通れば、取り込みの判定は変わらない。
// - 本物の EPUB の XML の読み込み。container.xml・OPF の読み方は、import-container.test.ts・import-opf.test.ts が確かめる。

const OPF_NS = 'http://www.idpf.org/2007/opf';
const XML_NS = 'http://www.w3.org/XML/1998/namespace';

/** 上限の試験で、動かしたい 1 つの上限だけを小さくするための、広い上限。 */
const WIDE_LIMITS: XmlLimits = { maxBytes: 1_000_000, maxDepth: 1000, maxNodes: 1_000_000 };
/** 要素・属性の数の上限の試験で使う、小さな上限。 */
const SMALL_NODES = 100;
/** 深さの上限の試験で使う、小さな上限。 */
const SMALL_DEPTH = 8;
/** 大きさの上限の試験で使う、小さな上限（バイト）。 */
const SMALL_BYTES = 64;
/** 要素の洪水の試験で並べる、要素の数（約 4 MB。既定の上限より、十分に多い）。 */
const FLOOD_ELEMENTS = 1_000_000;

function limitsWith(override: Partial<XmlLimits>): XmlLimits {
  return { ...WIDE_LIMITS, ...override };
}

/** 試験の文書を、UTF-8 のバイト列にする。 */
function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** 読めるはずの XML から、ルートの要素を取り出す。読めなければ、試験を落とす。 */
function rootOf(input: string | Uint8Array, limits?: XmlLimits): XmlElement {
  const result = parseXml(typeof input === 'string' ? utf8(input) : input, limits);
  if (!result.ok) {
    throw new Error(`読めるはずの XML が、${result.error} で失敗しました`);
  }
  return result.value;
}

/** 読めないはずの XML から、失敗の理由を取り出す。読めてしまったら、試験を落とす。 */
function reasonOf(input: string | Uint8Array, limits?: XmlLimits): string {
  const result = parseXml(typeof input === 'string' ? utf8(input) : input, limits);
  if (result.ok) {
    throw new Error('読めないはずの XML が、読めてしまいました');
  }
  return result.error;
}

describe('parseXml：木の形', () => {
  it('要素の名前・名前空間・属性・子・文字列が、期待どおりに出る', () => {
    const root = rootOf(
      '<root xmlns="urn:a" xmlns:p="urn:p" id="1" p:k="v" xml:lang="ja">' +
        'head<child>c1</child>mid<p:other/>tail</root>',
    );

    expect(root).toEqual({
      name: 'root',
      namespace: 'urn:a',
      attributes: [
        { name: 'id', namespace: '', value: '1' },
        { name: 'k', namespace: 'urn:p', value: 'v' },
        { name: 'lang', namespace: XML_NS, value: 'ja' },
      ],
      children: [
        { name: 'child', namespace: 'urn:a', attributes: [], children: [], text: 'c1' },
        { name: 'other', namespace: 'urn:p', attributes: [], children: [], text: '' },
      ],
      text: 'headmidtail',
    });
  });

  it('接頭辞つきと、既定の名前空間は、同じ名前・同じ名前空間になる', () => {
    const prefixed = rootOf(`<o:package xmlns:o="${OPF_NS}"><o:metadata/></o:package>`);
    const plain = rootOf(`<package xmlns="${OPF_NS}"><metadata/></package>`);

    expect(prefixed).toEqual(plain);
    expect(plain.name).toBe('package');
    expect(plain.namespace).toBe(OPF_NS);
  });

  it('名前空間のない要素は、namespace が空の文字列', () => {
    expect(rootOf('<a><b/></a>')).toEqual({
      name: 'a',
      namespace: '',
      attributes: [],
      children: [{ name: 'b', namespace: '', attributes: [], children: [], text: '' }],
      text: '',
    });
  });

  it('接頭辞のない属性は、要素の名前空間を引き継がない', () => {
    const root = rootOf('<a xmlns="urn:a" k="v"/>');

    expect(root.attributes).toEqual([{ name: 'k', namespace: '', value: 'v' }]);
  });

  it('名前空間の宣言（xmlns・xmlns:x）は、属性に入らない', () => {
    const root = rootOf('<a xmlns="urn:a" xmlns:x="urn:x" xmlns:y="urn:y"/>');

    expect(root.attributes).toEqual([]);
  });

  it('子の間の文字列も、順につながる', () => {
    expect(rootOf('<a>1<b/>2<c/>3</a>').text).toBe('123');
  });

  it('入れ子の木を、そのまま読む', () => {
    const root = rootOf('<a><b><c><d/></c></b></a>');

    expect(root.children[0]?.children[0]?.children[0]?.name).toBe('d');
  });
});

describe('parseXml：文字列', () => {
  it('CDATA と、定義済みの実体・文字参照が、文字列に入る', () => {
    const root = rootOf('<a>x<![CDATA[<y>&]]>z&lt;&amp;&gt;&quot;&apos;&#x3042;&#12354;</a>');

    expect(root.text).toBe('x<y>&z<&>"\'ああ');
  });

  it('改行コードは、LF にそろう（CRLF・CR とも）', () => {
    expect(rootOf('<a>x\r\ny\rz</a>').text).toBe('x\ny\nz');
  });

  it('属性の値の実体も展開される', () => {
    const root = rootOf('<a k="1&amp;2&#x3042;"/>');

    expect(root.attributes).toEqual([{ name: 'k', namespace: '', value: '1&2あ' }]);
  });

  it('コメント・処理命令・DOCTYPE は、木に入らない', () => {
    const root = rootOf(
      '<?xml version="1.0"?><!DOCTYPE a PUBLIC "-//X//Y" "y.dtd"><!-- 前 --><a><!-- c --><?pi data?>t</a><!-- 後 -->',
    );

    expect(root).toEqual({ name: 'a', namespace: '', attributes: [], children: [], text: 't' });
  });

  it('空白も、そのまま残す（呼ぶ側が、必要なら削る）', () => {
    expect(rootOf('<a>  x \n y  </a>').text).toBe('  x \n y  ');
  });
});

describe('parseXml：実体は展開しない', () => {
  it('DOCTYPE で宣言した実体（内部）の参照は、CORRUPT', () => {
    expect(reasonOf('<!DOCTYPE a [<!ENTITY x "yyy">]><a>&x;</a>')).toBe('CORRUPT');
  });

  it('展開爆弾（実体の入れ子）は、展開されずに、CORRUPT', () => {
    const bomb =
      '<!DOCTYPE a [<!ENTITY a "aaaaaaaaaa">' +
      '<!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">' +
      '<!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;">' +
      '<!ENTITY d "&c;&c;&c;&c;&c;&c;&c;&c;&c;&c;">]><a>&d;</a>';

    expect(reasonOf(bomb)).toBe('CORRUPT');
  });

  it('外部の実体は、読みにいかず、CORRUPT', () => {
    expect(reasonOf('<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>')).toBe(
      'CORRUPT',
    );
  });

  it('属性の値の中の、定義のない実体も、CORRUPT', () => {
    expect(reasonOf('<!DOCTYPE a [<!ENTITY x "y">]><a k="&x;"/>')).toBe('CORRUPT');
  });
});

describe('parseXml：符号化', () => {
  it('BOM つきの UTF-8 は、BOM を捨てて読める', () => {
    const bytes = Uint8Array.of(0xef, 0xbb, 0xbf, ...utf8('<a>あ</a>'));

    expect(rootOf(bytes).text).toBe('あ');
  });

  it('BOM なしの、日本語の UTF-8 を読める（全角の空白も、そのまま）', () => {
    expect(rootOf('<a>日本語の書名　全角の空白</a>').text).toBe('日本語の書名　全角の空白');
  });

  it.each([
    ['単独の 0xFF', Uint8Array.of(0x3c, 0x61, 0x3e, 0xff, 0x3c, 0x2f, 0x61, 0x3e)],
    [
      '途中で切れた多バイトの文字',
      Uint8Array.of(0x3c, 0x61, 0x3e, 0xe3, 0x81, 0x3c, 0x2f, 0x61, 0x3e),
    ],
    ['過長な符号', Uint8Array.of(0x3c, 0x61, 0x3e, 0xc0, 0xaf, 0x3c, 0x2f, 0x61, 0x3e)],
    ['サロゲートの符号', Uint8Array.of(0x3c, 0x61, 0x3e, 0xed, 0xa0, 0x80, 0x3c, 0x2f, 0x61, 0x3e)],
  ])('UTF-8 として正しくない（%s）と CORRUPT', (_label, bytes) => {
    expect(reasonOf(bytes)).toBe('CORRUPT');
  });

  it.each([
    [
      'リトルエンディアン',
      Uint8Array.of(0xff, 0xfe, 0x3c, 0x00, 0x61, 0x00, 0x2f, 0x00, 0x3e, 0x00),
    ],
    [
      'ビッグエンディアン',
      Uint8Array.of(0xfe, 0xff, 0x00, 0x3c, 0x00, 0x61, 0x00, 0x2f, 0x00, 0x3e),
    ],
  ])('BOM つきの UTF-16（%s）は CORRUPT', (_label, bytes) => {
    expect(reasonOf(bytes)).toBe('CORRUPT');
  });

  it('XML 宣言が ISO-8859-1 でも、UTF-8 として読む（ASCII だけなら読める）', () => {
    expect(rootOf('<?xml version="1.0" encoding="ISO-8859-1"?><a>abc</a>').text).toBe('abc');
  });

  it('XML 宣言が ISO-8859-1 で、Latin-1 の 1 バイトの文字（0xE9）があると、CORRUPT', () => {
    const bytes = Uint8Array.of(
      ...utf8('<?xml version="1.0" encoding="ISO-8859-1"?><a>caf'),
      0xe9,
      ...utf8('</a>'),
    );

    expect(reasonOf(bytes)).toBe('CORRUPT');
  });
});

describe('parseXml：整形式でない文書は CORRUPT', () => {
  it.each([
    ['閉じ忘れ', '<a><b>'],
    ['対応しない閉じタグ', '<a><b></a></b>'],
    ['複数のルート', '<a/><b/>'],
    ['ルートの外の文字（前）', 'x<a/>'],
    ['ルートの外の文字（後）', '<a/>x'],
    ['重複した属性', '<a x="1" x="2"/>'],
    ['束縛のない接頭辞（要素）', '<x:a/>'],
    ['束縛のない接頭辞（属性）', '<a x:k="v"/>'],
    ['定義のない実体', '<a>&nbsp;</a>'],
    ['使えない文字（制御文字）', '<a>\u0001</a>'],
    ['使えない文字（U+FFFE）', '<a>￾</a>'],
    ['属性の値の <', '<a k="<"/>'],
    ['値のない属性', '<a k/>'],
    ['引用符のない属性', '<a k=v/>'],
    ['途中で切れた文書（開始タグの途中）', '<a><b'],
    ['途中で切れた文書（コメントの途中）', '<a><!-- c'],
    ['空', ''],
    ['空白だけ', ' \n '],
    ['先頭の空白のあとの XML 宣言', ' <?xml version="1.0"?><a/>'],
    ['接頭辞の取り消し', '<a xmlns:x=""/>'],
    ['要素でない文書', 'hello'],
  ])('%s', (_label, text) => {
    expect(reasonOf(text)).toBe('CORRUPT');
  });

  it('失敗しても例外は投げず、値で返す', () => {
    expect(() => parseXml(utf8('<a><b>'))).not.toThrow();
  });
});

describe('parseXml：上限（引数で指定する）', () => {
  it('バイト列が maxBytes ちょうどなら、読める', () => {
    const text = `<a>${'x'.repeat(SMALL_BYTES - '<a></a>'.length)}</a>`;
    expect(utf8(text).length).toBe(SMALL_BYTES);

    expect(rootOf(text, limitsWith({ maxBytes: SMALL_BYTES })).name).toBe('a');
  });

  it('バイト列が maxBytes を 1 バイト超えると、TOO_LARGE', () => {
    const text = `<a>${'x'.repeat(SMALL_BYTES - '<a></a>'.length + 1)}</a>`;
    expect(utf8(text).length).toBe(SMALL_BYTES + 1);

    expect(reasonOf(text, limitsWith({ maxBytes: SMALL_BYTES }))).toBe('TOO_LARGE');
  });

  it('大きさの超過は、中身が壊れていても、TOO_LARGE（読み始めない）', () => {
    expect(reasonOf('<'.repeat(SMALL_BYTES + 1), limitsWith({ maxBytes: SMALL_BYTES }))).toBe(
      'TOO_LARGE',
    );
  });

  it('バイトの数で数える（文字の数ではない）', () => {
    // 「あ」は UTF-8 で 3 バイト。20 個で 60 バイト、<a></a> の 7 バイトと合わせて 67 バイト
    const text = `<a>${'あ'.repeat(20)}</a>`;
    expect(utf8(text).length).toBeGreaterThan(SMALL_BYTES);
    expect(text.length).toBeLessThan(SMALL_BYTES);

    expect(reasonOf(text, limitsWith({ maxBytes: SMALL_BYTES }))).toBe('TOO_LARGE');
  });

  it('入れ子の深さが maxDepth ちょうどなら、読める', () => {
    const text = '<a>'.repeat(SMALL_DEPTH) + '</a>'.repeat(SMALL_DEPTH);

    expect(rootOf(text, limitsWith({ maxDepth: SMALL_DEPTH })).name).toBe('a');
  });

  it('入れ子の深さが maxDepth より 1 深いと、TOO_LARGE', () => {
    const text = '<a>'.repeat(SMALL_DEPTH + 1) + '</a>'.repeat(SMALL_DEPTH + 1);

    expect(reasonOf(text, limitsWith({ maxDepth: SMALL_DEPTH }))).toBe('TOO_LARGE');
  });

  it('深さは、兄弟の要素では増えない（深さ 2 の要素が、いくつ並んでもよい）', () => {
    const text = `<r>${'<a/>'.repeat(SMALL_NODES - 1)}</r>`;

    expect(rootOf(text, limitsWith({ maxDepth: 2 })).children.length).toBe(SMALL_NODES - 1);
  });

  it('深さの超過は、いちばん深い要素が、閉じていない文書でも、TOO_LARGE（先に超えた）', () => {
    expect(reasonOf('<a>'.repeat(SMALL_DEPTH + 1), limitsWith({ maxDepth: SMALL_DEPTH }))).toBe(
      'TOO_LARGE',
    );
  });

  it('要素の数が maxNodes ちょうどなら、読める', () => {
    const text = `<r>${'<a/>'.repeat(SMALL_NODES - 1)}</r>`;

    expect(rootOf(text, limitsWith({ maxNodes: SMALL_NODES })).children.length).toBe(
      SMALL_NODES - 1,
    );
  });

  it('要素の数が maxNodes より 1 つ多いと、TOO_LARGE', () => {
    const text = `<r>${'<a/>'.repeat(SMALL_NODES)}</r>`;

    expect(reasonOf(text, limitsWith({ maxNodes: SMALL_NODES }))).toBe('TOO_LARGE');
  });

  it('属性の数も、要素と合わせて数える（maxNodes ちょうどなら、読める）', () => {
    const attributes = Array.from({ length: SMALL_NODES - 1 }, (_, i) => `a${String(i)}=""`);

    expect(
      rootOf(`<r ${attributes.join(' ')}/>`, limitsWith({ maxNodes: SMALL_NODES })).attributes
        .length,
    ).toBe(SMALL_NODES - 1);
  });

  it('属性の数が maxNodes を超えると、TOO_LARGE（1 つの要素に、属性が並ぶ洪水）', () => {
    const attributes = Array.from({ length: SMALL_NODES }, (_, i) => `a${String(i)}=""`);

    expect(reasonOf(`<r ${attributes.join(' ')}/>`, limitsWith({ maxNodes: SMALL_NODES }))).toBe(
      'TOO_LARGE',
    );
  });

  it('名前空間の宣言も、数に入れる', () => {
    const atLimit = Array.from({ length: SMALL_NODES - 1 }, (_, i) => `xmlns:p${String(i)}="u"`);
    const overLimit = Array.from({ length: SMALL_NODES }, (_, i) => `xmlns:p${String(i)}="u"`);

    expect(rootOf(`<r ${atLimit.join(' ')}/>`, limitsWith({ maxNodes: SMALL_NODES })).name).toBe(
      'r',
    );
    expect(reasonOf(`<r ${overLimit.join(' ')}/>`, limitsWith({ maxNodes: SMALL_NODES }))).toBe(
      'TOO_LARGE',
    );
  });

  it('整形式でない誤りが、上限の超過より先にある文書は、CORRUPT', () => {
    // 3 つ目の要素に届く前に、対応しない閉じタグがある
    expect(reasonOf('<r></x><a/><a/><a/>', limitsWith({ maxNodes: 3 }))).toBe('CORRUPT');
  });

  it('上限の超過が、整形式でない誤りより先にある文書は、TOO_LARGE', () => {
    // 4 つ目の要素で上限を超えたあと、対応しない閉じタグがある
    expect(reasonOf('<r><a/><a/><a/></x>', limitsWith({ maxNodes: 3 }))).toBe('TOO_LARGE');
  });
});

describe('parseXml：既定の上限（詳細設計§13 の定数）', () => {
  it('深さが IMPORT_MAX_XML_DEPTH ちょうどなら読め、1 深いと TOO_LARGE', () => {
    const nested = (depth: number): string => '<a>'.repeat(depth) + '</a>'.repeat(depth);

    expect(rootOf(nested(IMPORT_MAX_XML_DEPTH)).name).toBe('a');
    expect(reasonOf(nested(IMPORT_MAX_XML_DEPTH + 1))).toBe('TOO_LARGE');
  });

  it('要素の数が IMPORT_MAX_XML_NODES ちょうどなら読め、1 つ多いと TOO_LARGE', () => {
    const flat = (count: number): string => `<r>${'<a/>'.repeat(count)}</r>`;

    expect(rootOf(flat(IMPORT_MAX_XML_NODES - 1)).children.length).toBe(IMPORT_MAX_XML_NODES - 1);
    expect(reasonOf(flat(IMPORT_MAX_XML_NODES))).toBe('TOO_LARGE');
  });

  it('大きさが IMPORT_MAX_XML_BYTES ちょうどなら読め、1 バイト超えると TOO_LARGE', () => {
    const sized = (bytes: number): string => `<r>${'x'.repeat(bytes - '<r></r>'.length)}</r>`;

    expect(rootOf(sized(IMPORT_MAX_XML_BYTES)).name).toBe('r');
    expect(reasonOf(sized(IMPORT_MAX_XML_BYTES + 1))).toBe('TOO_LARGE');
  });

  it('要素を 100 万個並べた文書（約 4 MB）は、TOO_LARGE で止まる', () => {
    expect(reasonOf(`<r>${'<a/>'.repeat(FLOOD_ELEMENTS)}</r>`)).toBe('TOO_LARGE');
  });
});
