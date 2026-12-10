import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  type Inline,
  inlineText,
  inlineXhtml,
  navDocument,
  type TocNode,
  xhtmlDocument,
} from './xhtml.ts';

// tests/fixtures/build/xhtml.ts（合成EPUBの本文と目次のXHTMLを、文字列で組み立てる部品。docs/05 §3.2）の試験。
// 実行：node --test "tests/fixtures/build/*.test.ts"（pnpm test:scripts）。
//
// XHTML は、期待する全文と比べる。XML を読み書きする依存を足さずに済み、空白や属性の順まで決まる。
// 仕様に合っているか（EPUBCheck）は、M0-07c で、生成した本を実際に検査して確かめる。

function lines(...text: string[]): string {
  return text.join('\n') + '\n';
}

const noteReference: Inline = {
  href: '#fn-1',
  id: 'fnref-1',
  epubType: 'noteref',
  text: '[1]',
};

describe('inlineText（段落の本文テキスト）', () => {
  test('文字列だけなら、そのまま', () => {
    assert.equal(inlineText(['はじまり']), 'はじまり');
  });

  test('リンクは、リンクの文字を、前後の文字列の間に入れる（href や属性は入らない）', () => {
    assert.equal(
      inlineText(['港の注意書き。', noteReference, '海は広い。']),
      '港の注意書き。[1]海は広い。',
    );
  });

  test('空の並びは、空の文字列', () => {
    assert.equal(inlineText([]), '');
  });

  test('エスケープしない（実体参照にする前の、人が読む文字のまま）', () => {
    assert.equal(inlineText(['A & B <C>']), 'A & B <C>');
  });

  test('ルビは、親文字だけを入れる（読みと括弧は、本文テキストに入らない。検索の対象にしないため）', () => {
    assert.equal(
      inlineText(['古い', { base: '灯台', reading: 'とうだい' }, 'が立つ']),
      '古い灯台が立つ',
    );
  });

  test('クラスつきの span は、その文字を入れる（class や id は入らない）', () => {
    assert.equal(
      inlineText(['平成', { text: '22', className: 'tcy', id: 'tcy-1' }, '年']),
      '平成22年',
    );
  });
});

describe('inlineXhtml（段落の中身）', () => {
  test('文字列は、& < > " を実体参照にする', () => {
    assert.equal(inlineXhtml(['a&b<c>"d"']), 'a&amp;b&lt;c&gt;&quot;d&quot;');
  });

  test('空白や改行を足さずに、並べた順につなぐ', () => {
    assert.equal(
      inlineXhtml(['前', { href: 'https://example.com/', text: '外部' }, '後']),
      '前<a href="https://example.com/">外部</a>後',
    );
  });

  test('リンク：href と文字を、エスケープして書く', () => {
    assert.equal(
      inlineXhtml([{ href: 'https://example.com/?a=1&b="2"', text: 'x&y' }]),
      '<a href="https://example.com/?a=1&amp;b=&quot;2&quot;">x&amp;y</a>',
    );
  });

  test('リンク：id と epub:type は、href のあとに、この順で書く', () => {
    assert.equal(
      inlineXhtml([noteReference]),
      '<a href="#fn-1" id="fnref-1" epub:type="noteref">[1]</a>',
    );
  });

  test('リンク：id だけ、epub:type だけも書ける', () => {
    assert.equal(inlineXhtml([{ href: '#a', id: 'x', text: 't' }]), '<a href="#a" id="x">t</a>');
    assert.equal(
      inlineXhtml([{ href: '#a', epubType: 'noteref', text: 't' }]),
      '<a href="#a" epub:type="noteref">t</a>',
    );
  });

  test('リンク：id・epub:type の値もエスケープする', () => {
    assert.equal(
      inlineXhtml([{ href: '#a', id: 'x"y', epubType: 'a&b', text: 't' }]),
      '<a href="#a" id="x&quot;y" epub:type="a&amp;b">t</a>',
    );
  });

  test('ルビ：親文字、括弧（rp）、読み（rt）、括弧の順に、ruby の中へ書く', () => {
    assert.equal(
      inlineXhtml([{ base: '港', reading: 'みなと' }]),
      '<ruby>港<rp>(</rp><rt>みなと</rt><rp>)</rp></ruby>',
    );
  });

  test('ルビ：id は ruby 要素に書く', () => {
    assert.equal(
      inlineXhtml([{ base: '港', reading: 'みなと', id: 'ruby-1' }]),
      '<ruby id="ruby-1">港<rp>(</rp><rt>みなと</rt><rp>)</rp></ruby>',
    );
  });

  test('ルビ：親文字・読み・id をエスケープする', () => {
    assert.equal(
      inlineXhtml([{ base: 'a&b', reading: '<c>', id: 'x"y' }]),
      '<ruby id="x&quot;y">a&amp;b<rp>(</rp><rt>&lt;c&gt;</rt><rp>)</rp></ruby>',
    );
  });

  test('span：class を書く。id があれば、class のあとに書く', () => {
    assert.equal(inlineXhtml([{ text: '10', className: 'tcy' }]), '<span class="tcy">10</span>');
    assert.equal(
      inlineXhtml([{ text: '10', className: 'tcy', id: 'tcy-1' }]),
      '<span class="tcy" id="tcy-1">10</span>',
    );
  });

  test('span：文字・class・id をエスケープする', () => {
    assert.equal(
      inlineXhtml([{ text: '<1>', className: 'a"b', id: 'x&y' }]),
      '<span class="a&quot;b" id="x&amp;y">&lt;1&gt;</span>',
    );
  });

  test('文字列・リンク・ルビ・span を混ぜても、要素の間に空白も改行も足さない', () => {
    assert.equal(
      inlineXhtml([
        '前',
        { base: '港', reading: 'みなと' },
        { text: '10', className: 'tcy' },
        { href: '#a', text: 'x' },
        '後',
      ]),
      '前<ruby>港<rp>(</rp><rt>みなと</rt><rp>)</rp></ruby><span class="tcy">10</span><a href="#a">x</a>後',
    );
  });

  test('空の並びは、空の文字列', () => {
    assert.equal(inlineXhtml([]), '');
  });
});

describe('xhtmlDocument（本文の文書）', () => {
  test('全文：宣言、DOCTYPE、名前空間、言語、文字コード、タイトル、スタイルシート、本文', () => {
    assert.equal(
      xhtmlDocument({
        title: '第1章 港の朝',
        language: 'ja',
        stylesheets: ['../css/book.css'],
        body: '<h1 id="ch-1">第1章 港の朝</h1>\n<p id="p-1-1">本文</p>',
      }),
      lines(
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<!DOCTYPE html>',
        '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="ja" xml:lang="ja">',
        '<head>',
        '<meta charset="utf-8"/>',
        '<title>第1章 港の朝</title>',
        '<link rel="stylesheet" type="text/css" href="../css/book.css"/>',
        '</head>',
        '<body>',
        '<h1 id="ch-1">第1章 港の朝</h1>',
        '<p id="p-1-1">本文</p>',
        '</body>',
        '</html>',
      ),
    );
  });

  test('スタイルシートを省くと、link を書かない', () => {
    const xhtml = xhtmlDocument({ title: 't', language: 'ja', body: '<p>x</p>' });
    assert.ok(!xhtml.includes('<link'));
  });

  test('スタイルシートは、与えた順に、すべて書く（href はエスケープする）', () => {
    const xhtml = xhtmlDocument({
      title: 't',
      language: 'ja',
      stylesheets: ['../css/a.css', '../css/b&c.css'],
      body: '',
    });
    assert.ok(
      xhtml.includes(
        lines(
          '<link rel="stylesheet" type="text/css" href="../css/a.css"/>',
          '<link rel="stylesheet" type="text/css" href="../css/b&amp;c.css"/>',
          '</head>',
        ),
      ),
    );
  });

  test('タイトルと言語は、エスケープして書く。lang と xml:lang は同じ値', () => {
    const xhtml = xhtmlDocument({ title: 'A & B <C>', language: 'en"x', body: '' });
    assert.ok(xhtml.includes('<title>A &amp; B &lt;C&gt;</title>'));
    assert.ok(xhtml.includes(' lang="en&quot;x" xml:lang="en&quot;x">'));
  });

  test('本文は、そのまま入れる（エスケープしない。組み立てた側の責任）', () => {
    const xhtml = xhtmlDocument({ title: 't', language: 'ja', body: '<p>&amp;</p>' });
    assert.ok(xhtml.includes('<body>\n<p>&amp;</p>\n</body>'));
  });

  test('末尾は改行1つ', () => {
    const xhtml = xhtmlDocument({ title: 't', language: 'ja', body: '' });
    assert.ok(xhtml.endsWith('</html>\n'));
    assert.ok(!xhtml.endsWith('\n\n'));
  });

  // <base> は、URL を持つほかの要素より前になければ、効かない（HTML の決まり）。スタイルシートの link より前に置く。
  test('head：<title> のあと、スタイルシートの前に、与えた順に、そのまま書く', () => {
    const xhtml = xhtmlDocument({
      title: 't',
      language: 'ja',
      stylesheets: ['../css/book.css'],
      head: ['<base href="https://x.invalid/a/"/>', '<meta name="a" content="&amp;"/>'],
      body: '',
    });
    assert.ok(
      xhtml.includes(
        lines(
          '<title>t</title>',
          '<base href="https://x.invalid/a/"/>',
          '<meta name="a" content="&amp;"/>',
          '<link rel="stylesheet" type="text/css" href="../css/book.css"/>',
          '</head>',
        ),
      ),
    );
  });

  test('head を省く、または空の配列なら、何も足さない', () => {
    const plain = xhtmlDocument({ title: 't', language: 'ja', body: '<p>x</p>' });
    assert.equal(xhtmlDocument({ title: 't', language: 'ja', head: [], body: '<p>x</p>' }), plain);
    assert.ok(plain.includes(lines('<title>t</title>', '</head>')));
  });

  test('bodyAttributes：<body> に、与えた順に書く。値は、エスケープする', () => {
    const xhtml = xhtmlDocument({
      title: 't',
      language: 'ja',
      bodyAttributes: { onload: 'f("a")', class: 'x&y' },
      body: '',
    });
    assert.ok(xhtml.includes('<body onload="f(&quot;a&quot;)" class="x&amp;y">\n'));
  });

  test('bodyAttributes を省く、または空なら、属性のない <body>', () => {
    const plain = xhtmlDocument({ title: 't', language: 'ja', body: '' });
    assert.equal(
      xhtmlDocument({ title: 't', language: 'ja', bodyAttributes: {}, body: '' }),
      plain,
    );
    assert.ok(plain.includes('<body>\n'));
  });

  test('bodyAttributes の名前は、属性名として使える文字だけ。ほかは、例外にする（名前はエスケープしないため）', () => {
    for (const name of ['', 'a b', 'a"b', 'a=b', '1a', 'a>', 'a/']) {
      assert.throws(
        () =>
          xhtmlDocument({ title: 't', language: 'ja', bodyAttributes: { [name]: 'x' }, body: '' }),
        RangeError,
        JSON.stringify(name),
      );
    }
    assert.doesNotThrow(() =>
      xhtmlDocument({
        title: 't',
        language: 'ja',
        bodyAttributes: { 'epub:type': 'bodymatter', 'data-a.b_c': '1' },
        body: '',
      }),
    );
  });
});

describe('navDocument（目次の文書）', () => {
  const toc: TocNode[] = [
    { title: '第1章', href: 'text/ch1.xhtml' },
    {
      title: '第2章',
      href: 'text/ch2.xhtml',
      children: [
        { title: '2.1', href: 'text/ch2.xhtml#sec-2-1' },
        { title: '2.2', href: 'text/ch2.xhtml#sec-2-2' },
      ],
    },
  ];

  test('全文：nav（epub:type="toc"）の中に、入れ子の ol・li・a を書く', () => {
    assert.equal(
      navDocument({ title: '目次', language: 'ja', toc }),
      lines(
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<!DOCTYPE html>',
        '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="ja" xml:lang="ja">',
        '<head>',
        '<meta charset="utf-8"/>',
        '<title>目次</title>',
        '</head>',
        '<body>',
        '<nav epub:type="toc" id="toc">',
        '<h1>目次</h1>',
        '<ol>',
        '<li><a href="text/ch1.xhtml">第1章</a></li>',
        '<li><a href="text/ch2.xhtml">第2章</a>',
        '<ol>',
        '<li><a href="text/ch2.xhtml#sec-2-1">2.1</a></li>',
        '<li><a href="text/ch2.xhtml#sec-2-2">2.2</a></li>',
        '</ol>',
        '</li>',
        '</ol>',
        '</nav>',
        '</body>',
        '</html>',
      ),
    );
  });

  test('子がない項目（children なし、空の配列）は、入れ子の ol を書かない（空の ol は、EPUB の目次として不正）', () => {
    const nav = navDocument({
      title: '目次',
      language: 'ja',
      toc: [
        { title: 'a', href: 'a.xhtml', children: [] },
        { title: 'b', href: 'b.xhtml' },
      ],
    });
    assert.ok(nav.includes('<li><a href="a.xhtml">a</a></li>\n<li><a href="b.xhtml">b</a></li>\n'));
    assert.equal(nav.match(/<ol>/g)?.length, 1);
  });

  test('3階層も、入れ子にする', () => {
    const nav = navDocument({
      title: '目次',
      language: 'ja',
      toc: [
        {
          title: 'a',
          href: 'a.xhtml',
          children: [
            { title: 'b', href: 'a.xhtml#b', children: [{ title: 'c', href: 'a.xhtml#c' }] },
          ],
        },
      ],
    });
    assert.ok(
      nav.includes(
        lines(
          '<ol>',
          '<li><a href="a.xhtml">a</a>',
          '<ol>',
          '<li><a href="a.xhtml#b">b</a>',
          '<ol>',
          '<li><a href="a.xhtml#c">c</a></li>',
          '</ol>',
          '</li>',
          '</ol>',
          '</li>',
          '</ol>',
        ),
      ),
    );
  });

  test('項目の題と href は、エスケープして書く', () => {
    const nav = navDocument({
      title: '目次',
      language: 'ja',
      toc: [{ title: 'A & <B>', href: 'a.xhtml?x=1&y="2"' }],
    });
    assert.ok(
      nav.includes('<li><a href="a.xhtml?x=1&amp;y=&quot;2&quot;">A &amp; &lt;B&gt;</a></li>'),
    );
  });

  test('目次の題は、<title> と見出し（h1）の両方に、エスケープして書く', () => {
    const nav = navDocument({ title: 'A & B', language: 'ja', toc });
    assert.ok(nav.includes('<title>A &amp; B</title>'));
    assert.ok(nav.includes('<h1>A &amp; B</h1>'));
  });
});
