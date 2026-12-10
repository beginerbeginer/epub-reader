import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  buildChapterBody,
  buildToc,
  chapterHref,
  chapterResourceId,
  type ExpectedChapter,
  FILLER_SENTENCES,
  fillerSentences,
  findOccurrences,
  navResource,
  paragraphId,
  paragraphLabel,
  pick,
  standardParagraph,
} from './book-parts.ts';

// tests/fixtures/build/book-parts.ts（合成EPUBの本の間で共通の部品。docs/05 §3.2）の試験。
// 実行：node --test "tests/fixtures/build/*.test.ts"（pnpm test:scripts）。
//
// F-03 から移した部品（段落の id・冒頭の文・埋める文・目次・語の出現）は、F-03 の試験が、生成したEPUBの
// 中身として、すでに確かめている。ここでは、部品そのものを、小さな入力で確かめる。

describe('paragraphId・paragraphLabel・chapterHref・chapterResourceId', () => {
  test('段落の id は p-<章>-<段落>。0で埋めない', () => {
    assert.equal(paragraphId(1, 2), 'p-1-2');
    assert.equal(paragraphId(12, 30), 'p-12-30');
  });

  test('段落の冒頭の文は「第<章>章・第<段落>段落。」', () => {
    assert.equal(paragraphLabel(1, 2), '第1章・第2段落。');
    assert.equal(paragraphLabel(3, 24), '第3章・第24段落。');
  });

  test('章の文書の場所と、マニフェストの id', () => {
    assert.equal(chapterHref(1), 'text/ch1.xhtml');
    assert.equal(chapterHref(12), 'text/ch12.xhtml');
    assert.equal(chapterResourceId(2), 'ch2');
  });
});

describe('pick（添字を、一覧の長さで巻き戻して選ぶ）', () => {
  test('添字が長さを超えたら、先頭から数え直す', () => {
    assert.equal(pick(['a', 'b', 'c'], 0), 'a');
    assert.equal(pick(['a', 'b', 'c'], 2), 'c');
    assert.equal(pick(['a', 'b', 'c'], 3), 'a');
    assert.equal(pick(['a', 'b', 'c'], 7), 'b');
  });

  test('空の一覧からは選べない（範囲の例外）', () => {
    assert.throws(() => pick([], 0), RangeError);
  });
});

describe('fillerSentences（段落を埋める4つの文）', () => {
  test('16個の文は、どれも、句点で終わる。同語（灯台）を含まず、基本多言語面で、NFKC で変わらない', () => {
    assert.equal(FILLER_SENTENCES.length, 16);
    assert.equal(new Set(FILLER_SENTENCES).size, 16);
    for (const sentence of FILLER_SENTENCES) {
      assert.ok(sentence.endsWith('。'), sentence);
      assert.ok(!sentence.includes('灯台'), sentence);
      assert.ok(!/[\ud800-\udfff]/.test(sentence), sentence);
      assert.equal(sentence.normalize('NFKC'), sentence, sentence);
      assert.ok(!/\s/u.test(sentence), sentence);
    }
  });

  test('章と段落から、決まった4つの文を、重ならないように選ぶ', () => {
    for (let chapter = 1; chapter <= 3; chapter++) {
      for (let paragraph = 1; paragraph <= 30; paragraph++) {
        const text = fillerSentences(chapter, paragraph);
        const sentences = text.split('。').slice(0, -1);
        assert.equal(sentences.length, 4, paragraphId(chapter, paragraph));
        assert.equal(
          new Set(sentences).size,
          4,
          `${paragraphId(chapter, paragraph)} に同じ文がある`,
        );
        assert.ok(text.endsWith('。'));
      }
    }
  });

  test('同じ章・段落なら、いつも同じ。段落が違えば（隣でも）、違う並びになる', () => {
    assert.equal(fillerSentences(1, 1), fillerSentences(1, 1));
    assert.notEqual(fillerSentences(1, 1), fillerSentences(1, 2));
    assert.notEqual(fillerSentences(1, 1), fillerSentences(2, 1));
  });

  test('決まった値：第1章の第1段落は、16個の中の、8番目・13番目・2番目・7番目の文', () => {
    // 添字は (章×5 + 段落×3 + 段階×5) を 16 で割った余り（段階は 0〜3）。1・1 なら 8、13、18→2、23→7
    assert.equal(
      fillerSentences(1, 1),
      [FILLER_SENTENCES[8], FILLER_SENTENCES[13], FILLER_SENTENCES[2], FILLER_SENTENCES[7]].join(
        '',
      ),
    );
  });
});

describe('standardParagraph（ふつうの段落の中身）', () => {
  test('冒頭の文のあとに、4つの文が続く（1つの文字列）', () => {
    assert.deepEqual(standardParagraph(1, 2), [`第1章・第2段落。${fillerSentences(1, 2)}`]);
    assert.deepEqual(standardParagraph(3, 24), [`第3章・第24段落。${fillerSentences(3, 24)}`]);
  });
});

describe('buildChapterBody（章の文書の本文）', () => {
  const definition = {
    title: '題 & 題',
    paragraphCount: 3,
    sections: [{ title: '節', beforeParagraph: 2 }],
  };
  const inlines = (chapter: number, paragraph: number): string[] => [
    `本${String(chapter)}-${String(paragraph)}`,
  ];

  test('見出し（h1）、節の見出し（h2。段落の直前）、段落（p）を、決まった形で並べる', () => {
    const built = buildChapterBody({ number: 1, definition, inlines });
    assert.equal(
      built.body,
      [
        '<h1 id="ch-1">題 &amp; 題</h1>',
        '<p id="p-1-1">本1-1</p>',
        '<h2 id="sec-1-1">節</h2>',
        '<p id="p-1-2">本1-2</p>',
        '<p id="p-1-3">本1-3</p>',
      ].join('\n'),
    );
    assert.equal(built.headingId, 'ch-1');
    assert.deepEqual(built.paragraphs, [
      { id: 'p-1-1', text: '本1-1' },
      { id: 'p-1-2', text: '本1-2' },
      { id: 'p-1-3', text: '本1-3' },
    ]);
    assert.deepEqual(built.sections, [{ id: 'sec-1-1', title: '節', firstParagraphId: 'p-1-2' }]);
  });

  test('章の番号は、見出し・節・段落の id に入る。節は、章の中で1から数える', () => {
    const built = buildChapterBody({
      number: 3,
      definition: {
        title: '題',
        paragraphCount: 4,
        sections: [
          { title: 'A', beforeParagraph: 1 },
          { title: 'B', beforeParagraph: 3 },
        ],
      },
      inlines,
    });
    assert.deepEqual(
      built.sections.map((section) => [section.id, section.firstParagraphId]),
      [
        ['sec-3-1', 'p-3-1'],
        ['sec-3-2', 'p-3-3'],
      ],
    );
    assert.equal(built.headingId, 'ch-3');
    assert.ok(
      built.body.startsWith('<h1 id="ch-3">題</h1>\n<h2 id="sec-3-1">A</h2>\n<p id="p-3-1">'),
    );
  });

  test('節がなければ、h2 は書かない。段落の数だけ、p を書く', () => {
    const built = buildChapterBody({
      number: 2,
      definition: { title: '題', paragraphCount: 2, sections: [] },
      inlines,
    });
    assert.equal(
      built.body,
      '<h1 id="ch-2">題</h1>\n<p id="p-2-1">本2-1</p>\n<p id="p-2-2">本2-2</p>',
    );
    assert.deepEqual(built.sections, []);
  });

  test('節の見出しも、エスケープして書く。節の題の期待値には、エスケープする前の文字を入れる', () => {
    const built = buildChapterBody({
      number: 1,
      definition: {
        title: '題',
        paragraphCount: 1,
        sections: [{ title: '節 < 節', beforeParagraph: 1 }],
      },
      inlines,
    });
    assert.ok(built.body.includes('<h2 id="sec-1-1">節 &lt; 節</h2>'));
    assert.deepEqual(built.sections, [
      { id: 'sec-1-1', title: '節 < 節', firstParagraphId: 'p-1-1' },
    ]);
  });

  test('段落のすぐ後ろ（after）と、章の末尾（tail）に、要素を足せる。足しても、段落の番号は数え直さない', () => {
    const built = buildChapterBody({
      number: 1,
      definition,
      inlines,
      after: (paragraph) => (paragraph === 2 ? ['<figure id="f"/>'] : []),
      tail: ['<aside id="n"/>'],
    });
    assert.equal(
      built.body,
      [
        '<h1 id="ch-1">題 &amp; 題</h1>',
        '<p id="p-1-1">本1-1</p>',
        '<h2 id="sec-1-1">節</h2>',
        '<p id="p-1-2">本1-2</p>',
        '<figure id="f"/>',
        '<p id="p-1-3">本1-3</p>',
        '<aside id="n"/>',
      ].join('\n'),
    );
    assert.deepEqual(
      built.paragraphs.map((paragraph) => paragraph.id),
      ['p-1-1', 'p-1-2', 'p-1-3'],
    );
  });

  test('段落の中身は、エスケープして書く。本文テキストは、エスケープする前の文字', () => {
    const built = buildChapterBody({
      number: 1,
      definition: { title: '題', paragraphCount: 1, sections: [] },
      inlines: () => ['A & B', { base: '港', reading: 'みなと' }],
    });
    assert.ok(
      built.body.includes(
        '<p id="p-1-1">A &amp; B<ruby>港<rp>(</rp><rt>みなと</rt><rp>)</rp></ruby></p>',
      ),
    );
    assert.deepEqual(built.paragraphs, [{ id: 'p-1-1', text: 'A & B港' }]);
  });
});

describe('buildToc（目次の期待値）', () => {
  const chapters: ExpectedChapter[] = [
    {
      number: 1,
      href: 'text/ch1.xhtml',
      title: '一',
      headingId: 'ch-1',
      paragraphs: [{ id: 'p-1-1', text: 'a' }],
      sections: [],
    },
    {
      number: 2,
      href: 'text/ch2.xhtml',
      title: '二',
      headingId: 'ch-2',
      paragraphs: [
        { id: 'p-2-1', text: 'b' },
        { id: 'p-2-2', text: 'c' },
      ],
      sections: [{ id: 'sec-2-1', title: '2.1', firstParagraphId: 'p-2-2' }],
    },
  ];

  test('章ごとに1項目（移動先は、章の最初の段落）。節は、章の子で、移動先は、節の最初の段落', () => {
    assert.deepEqual(buildToc(chapters), [
      { title: '一', href: 'text/ch1.xhtml', paragraphId: 'p-1-1', children: [] },
      {
        title: '二',
        href: 'text/ch2.xhtml',
        paragraphId: 'p-2-1',
        children: [
          { title: '2.1', href: 'text/ch2.xhtml#sec-2-1', paragraphId: 'p-2-2', children: [] },
        ],
      },
    ]);
  });

  test('章がなければ、目次も空', () => {
    assert.deepEqual(buildToc([]), []);
  });
});

describe('navResource（目次の文書の資源）', () => {
  test('マニフェストの id・場所・種類・properties と、目次の文書（日本語・入れ子の ol）', () => {
    const resource = navResource([
      {
        title: '一',
        href: 'text/ch1.xhtml',
        paragraphId: 'p-1-1',
        children: [
          { title: '1.1', href: 'text/ch1.xhtml#sec-1-1', paragraphId: 'p-1-2', children: [] },
        ],
      },
    ]);
    assert.equal(resource.id, 'nav');
    assert.equal(resource.href, 'nav.xhtml');
    assert.equal(resource.mediaType, 'application/xhtml+xml');
    assert.deepEqual(resource.properties, ['nav']);
    assert.equal(typeof resource.data, 'string');
    const data = String(resource.data);
    assert.ok(data.includes('lang="ja" xml:lang="ja"'));
    assert.ok(data.includes('<nav epub:type="toc" id="toc">\n<h1>目次</h1>\n<ol>'));
    assert.ok(data.includes('<li><a href="text/ch1.xhtml">一</a>\n<ol>'));
    assert.ok(data.includes('<li><a href="text/ch1.xhtml#sec-1-1">1.1</a></li>'));
  });
});

describe('findOccurrences（語の出現を、読む順に、重ならないように数える）', () => {
  test('段落をまたいで、通し番号を付ける。位置は、段落の本文テキストの中の位置', () => {
    assert.deepEqual(
      findOccurrences('灯台', [
        { id: 'p-1-1', text: 'あ灯台い灯台う' },
        { id: 'p-1-2', text: 'なし' },
        { id: 'p-1-3', text: '灯台' },
      ]),
      [
        { ordinal: 1, paragraphId: 'p-1-1', start: 1, end: 3, text: '灯台' },
        { ordinal: 2, paragraphId: 'p-1-1', start: 4, end: 6, text: '灯台' },
        { ordinal: 3, paragraphId: 'p-1-3', start: 0, end: 2, text: '灯台' },
      ],
    );
  });

  test('重なる出現は、数えない（先に見つけた出現の終わりから、次を探す）', () => {
    assert.deepEqual(findOccurrences('aa', [{ id: 'p', text: 'aaa' }]), [
      { ordinal: 1, paragraphId: 'p', start: 0, end: 2, text: 'aa' },
    ]);
  });

  test('出現がなければ、空', () => {
    assert.deepEqual(findOccurrences('灯台', [{ id: 'p', text: '港' }]), []);
    assert.deepEqual(findOccurrences('灯台', []), []);
  });
});
