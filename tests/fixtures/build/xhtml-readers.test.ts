import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  readAttributeValues,
  readElements,
  readIds,
  readLinks,
  readToc,
  textOf,
  textWithoutReadings,
} from './xhtml-readers.ts';

// tests/fixtures/build/xhtml-readers.ts（試験の中でだけ使う、XHTML の読み手）の試験。
// 実行：node --test "tests/fixtures/build/*.test.ts"（pnpm test:scripts）。
//
// 読み手は、F-03 の試験で「生成したXHTMLが期待値のJSONと合うか」を確かめる物差しになる。
// 物差しが狂っていると、何を測っても気づけない。そのため、書き出す側（xhtml.ts）の出力ではなく、
// 手で書いた小さなXHTMLで、読み手を確かめる。

describe('textOf（本文テキスト）', () => {
  test('タグを除いて、文字だけを残す（入れ子でも）', () => {
    assert.equal(textOf('前<a href="#x" id="y">[1]</a>後<b><i>強調</i></b>'), '前[1]後強調');
  });

  test('実体参照を、文字に戻す（文字参照は、十進も十六進も）', () => {
    assert.equal(textOf('a&amp;b &lt;c&gt; &quot;d&quot; &apos;e&apos;'), 'a&b <c> "d" \'e\'');
    assert.equal(textOf('&#12354;&#x3044;&#x3046;'), 'あいう');
  });

  test('戻した文字を、さらに戻さない（&amp;lt; は、&lt; という文字のまま）', () => {
    assert.equal(textOf('&amp;lt;'), '&lt;');
    assert.equal(textOf('&amp;amp;'), '&amp;');
  });

  test('知らない実体参照は、そのまま残す', () => {
    assert.equal(textOf('&nbsp;と&unknown;'), '&nbsp;と&unknown;');
  });

  test('改行や空白は、そのまま残す（整形の空白を取り除くかは、呼ぶ側が決める）', () => {
    assert.equal(textOf('<p>\n a \n</p>'), '\n a \n');
  });

  test('基本多言語面の外の文字参照も、1つの文字に戻す。Unicode の範囲（0x10FFFF）を超える参照は、そのまま残す', () => {
    assert.equal(textOf('&#x1F600;'), '\u{1F600}');
    assert.equal(textOf('&#x10FFFF;'), '\u{10FFFF}');
    assert.equal(textOf('&#1114111;'), '\u{10FFFF}');
    assert.equal(textOf('&#x110000;'), '&#x110000;');
    assert.equal(textOf('&#1114112;'), '&#1114112;');
  });
});

describe('textWithoutReadings（読みを除いた本文テキスト）', () => {
  test('ルビの読み（rt）と括弧（rp）を除いて、親文字だけを残す', () => {
    assert.equal(
      textWithoutReadings('前<ruby id="r">港<rp>(</rp><rt>みなと</rt><rp>)</rp></ruby>後'),
      '前港後',
    );
  });

  test('ルビが2つあっても、それぞれの読みだけを除く（間の文字は食べない）', () => {
    assert.equal(
      textWithoutReadings(
        '<ruby>灯台<rp>(</rp><rt>とうだい</rt><rp>)</rp></ruby>と<ruby>岬<rp>(</rp><rt>みさき</rt><rp>)</rp></ruby>',
      ),
      '灯台と岬',
    );
  });

  test('属性つきの rt・rp も除く', () => {
    assert.equal(
      textWithoutReadings('<ruby>窓<rp class="p">(</rp><rt lang="ja">まど</rt><rp>)</rp></ruby>'),
      '窓',
    );
  });

  test('rt・rp 以外の要素の文字は残す（a、span）。名前が rt・rp で始まるだけの別の要素の文字も残す', () => {
    assert.equal(
      textWithoutReadings(
        '<a href="#x">[1]</a><span class="tcy">10</span><rtc>残る</rtc><rpx>残る</rpx>',
      ),
      '[1]10残る残る',
    );
  });

  test('実体参照は、読みを除いたあとで、文字に戻す', () => {
    assert.equal(
      textWithoutReadings('a&amp;b<ruby>c<rp>(</rp><rt>&lt;d&gt;</rt><rp>)</rp></ruby>'),
      'a&bc',
    );
  });

  test('ルビのない文は、textOf と同じ', () => {
    const markup = '前<a href="#x" id="y">[1]</a>後&#12354;';
    assert.equal(textWithoutReadings(markup), textOf(markup));
  });
});

describe('readElements（同じ名前の要素を、出てきた順に）', () => {
  const xml = [
    '<body>',
    '<p id="p-1-1">一<a href="#n" epub:type="noteref">[1]</a>二</p>',
    '<pre>これは p ではない</pre>',
    '<p id="p-1-2" class="x &amp; y">三</p>',
    '<p>idなし</p>',
    '<br/>',
    '</body>',
  ].join('\n');

  test('属性（実体参照は戻す）、中身そのまま、本文テキスト、開始タグの位置を返す', () => {
    const paragraphs = readElements(xml, 'p');
    assert.equal(paragraphs.length, 3);
    const [first, second, third] = paragraphs;
    assert.ok(first && second && third);
    assert.deepEqual(first.attributes, { id: 'p-1-1' });
    assert.equal(first.inner, '一<a href="#n" epub:type="noteref">[1]</a>二');
    assert.equal(first.text, '一[1]二');
    assert.equal(first.index, xml.indexOf('<p id="p-1-1">'));
    assert.deepEqual(second.attributes, { id: 'p-1-2', class: 'x & y' });
    assert.equal(second.text, '三');
    assert.deepEqual(third.attributes, {});
    assert.equal(third.text, 'idなし');
  });

  test('名前が前方一致するだけの要素（pre）は、拾わない', () => {
    assert.equal(readElements(xml, 'pre').length, 1);
    assert.equal(readElements(xml, 'pr').length, 0);
  });

  test('空要素（<br/>）は、中身が空で、開始タグの位置は返す', () => {
    const [br] = readElements(xml, 'br');
    assert.ok(br);
    assert.equal(br.inner, '');
    assert.equal(br.text, '');
    assert.equal(br.index, xml.indexOf('<br/>'));
  });

  test('接頭辞つきのタグ名（dc:title）は、接頭辞も含めて1つの名前として読む', () => {
    const xml = '<metadata><dc:title id="t">題</dc:title></metadata>';
    const [title] = readElements(xml, 'dc:title');
    assert.ok(title);
    assert.equal(title.text, '題');
    assert.deepEqual(title.attributes, { id: 't' });
    assert.deepEqual(readElements(xml, 'title'), []);
  });

  test('ない名前は、空の配列', () => {
    assert.deepEqual(readElements(xml, 'section'), []);
  });

  test('名前空間つきの属性（epub:type、xml:lang）も、名前のまま読む', () => {
    const [aside] = readElements(
      '<aside epub:type="footnote" id="fn-1" xml:lang="ja"><p>x</p></aside>',
      'aside',
    );
    assert.ok(aside);
    assert.deepEqual(aside.attributes, { 'epub:type': 'footnote', id: 'fn-1', 'xml:lang': 'ja' });
  });

  test('閉じタグがない要素は、例外にする（組み立ての誤りを、黙って読み飛ばさない）', () => {
    assert.throws(() => readElements('<p id="a">閉じない', 'p'), /閉じ/);
  });
});

describe('readIds（id 属性）', () => {
  test('すべての要素の id を、出てきた順に返す。data-id や xml:id のような別の属性は拾わない', () => {
    const xml =
      '<h1 id="ch-1">a</h1><p data-id="no" id="p-1-1" xml:id="no">b</p><img id="i" src="x"/>';
    assert.deepEqual(readIds(xml), ['ch-1', 'p-1-1', 'i']);
  });

  test('id がなければ、空の配列', () => {
    assert.deepEqual(readIds('<p>x</p>'), []);
  });
});

describe('readAttributeValues（href や src の値）', () => {
  test('a に限らず、すべての要素から、出てきた順に集める（実体参照は戻す）', () => {
    const xml = [
      '<link rel="stylesheet" href="../css/book.css"/>',
      '<a href="#fn-1">a</a>',
      '<img src="../images/a.png" alt="x"/>',
      '<a href="https://example.com/?a=1&amp;b=2">b</a>',
    ].join('');
    assert.deepEqual(readAttributeValues(xml, 'href'), [
      '../css/book.css',
      '#fn-1',
      'https://example.com/?a=1&b=2',
    ]);
    assert.deepEqual(readAttributeValues(xml, 'src'), ['../images/a.png']);
  });

  test('名前が後ろ一致するだけの属性（data-href）は、拾わない', () => {
    assert.deepEqual(readAttributeValues('<a data-href="x" href="y">t</a>', 'href'), ['y']);
  });
});

describe('readLinks（a 要素）', () => {
  test('href、リンクの文字、ほかの属性を返す。href のない a は、含めない', () => {
    const links = readLinks(
      '<p><a href="#fn-1" id="fnref-1" epub:type="noteref">[1]</a>と<a name="x">名前</a>と<a href="https://example.com/">外部<b>の</b>ページ</a></p>',
    );
    assert.deepEqual(links, [
      {
        href: '#fn-1',
        text: '[1]',
        attributes: { href: '#fn-1', id: 'fnref-1', 'epub:type': 'noteref' },
      },
      {
        href: 'https://example.com/',
        text: '外部のページ',
        attributes: { href: 'https://example.com/' },
      },
    ]);
  });
});

describe('readToc（nav の入れ子の目次）', () => {
  const nav = [
    '<body>',
    '<nav epub:type="landmarks"><ol><li><a href="cover.xhtml">表紙</a></li></ol></nav>',
    '<nav epub:type="toc" id="toc">',
    '<h1>目次</h1>',
    '<ol>',
    '<li><a href="text/ch1.xhtml">第1章</a></li>',
    '<li><a href="text/ch2.xhtml">第2章 &amp; 続き</a>',
    '<ol>',
    '<li><a href="text/ch2.xhtml#sec-2-1">2.1</a>',
    '<ol>',
    '<li><a href="text/ch2.xhtml#deep">深い</a></li>',
    '</ol>',
    '</li>',
    '<li><a href="text/ch2.xhtml#sec-2-2">2.2</a></li>',
    '</ol>',
    '</li>',
    '<li><a href="text/ch3.xhtml">第3章</a></li>',
    '</ol>',
    '</nav>',
    '</body>',
  ].join('\n');

  test('入れ子の構造を、題・href・子の木で返す。toc 以外の nav（landmarks）は読まない', () => {
    assert.deepEqual(readToc(nav), [
      { title: '第1章', href: 'text/ch1.xhtml', children: [] },
      {
        title: '第2章 & 続き',
        href: 'text/ch2.xhtml',
        children: [
          {
            title: '2.1',
            href: 'text/ch2.xhtml#sec-2-1',
            children: [{ title: '深い', href: 'text/ch2.xhtml#deep', children: [] }],
          },
          { title: '2.2', href: 'text/ch2.xhtml#sec-2-2', children: [] },
        ],
      },
      { title: '第3章', href: 'text/ch3.xhtml', children: [] },
    ]);
  });

  test('toc の nav がなければ、例外にする', () => {
    assert.throws(() => readToc('<nav epub:type="landmarks"><ol></ol></nav>'), /toc/);
  });

  test('epub:type のない nav は、toc として読まない', () => {
    const xml = [
      '<nav><ol><li><a href="other.xhtml">別</a></li></ol></nav>',
      '<nav epub:type="toc"><ol><li><a href="ch1.xhtml">第1章</a></li></ol></nav>',
    ].join('');
    assert.deepEqual(readToc(xml), [{ title: '第1章', href: 'ch1.xhtml', children: [] }]);
  });

  test('epub:type は空白で区切った一覧。toc を含む nav は、ほかの値と並んでいても読む', () => {
    const xml = '<nav epub:type="landmarks toc"><ol><li><a href="a.xhtml">題</a></li></ol></nav>';
    assert.deepEqual(readToc(xml), [{ title: '題', href: 'a.xhtml', children: [] }]);
  });

  test('li の外の a（ol の前、li を閉じたあと）は、目次に数えない。直前の li も書き換えない', () => {
    const xml = [
      '<nav epub:type="toc">',
      '<a href="before.xhtml">前</a>',
      '<ol>',
      '<li><a href="ch1.xhtml">第1章</a></li>',
      '<a href="after.xhtml">後</a>',
      '</ol>',
      '</nav>',
    ].join('');
    assert.deepEqual(readToc(xml), [{ title: '第1章', href: 'ch1.xhtml', children: [] }]);
  });
});
