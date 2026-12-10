import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import vm from 'node:vm';
import { fixtureIdentifier } from './epub.ts';
import { buildF10, type F10Expected } from './f10.ts';
import { readZip } from './readers.ts';
import { readAttributeValues, readElements, readIds, readLinks } from './xhtml-readers.ts';

// tests/fixtures/build/f10.ts（F-10 スクリプト入り本の生成。docs/05 §3.1、§3.6）の試験。
// 実行：node --test "tests/fixtures/build/*.test.ts"（pnpm test:scripts）。
//
// 確かめることは、4つある。
// 1. 本の中身：3章に、スクリプト・外部の資源・基準URLの書き換えが、期待値どおりに仕込んである。
//    スクリプトを動かさずに起きる参照（受け身の参照）と、スクリプトが起こす参照は、章を分けてある。
// 2. 期待値のJSON（目印、外部への参照の一覧）が、本の中身と食い違わない。本の中にある外部のURLは、すべて
//    一覧にあり、一覧にあるURLは、すべて本の中にある。
// 3. スクリプトを動かすと、期待値のとおりの目印が残り、期待値のとおりの外部への呼び出しが起きる。
//    動かすのは、Node.js の vm（偽の window・document・fetch など）。本物のブラウザで動くことは、
//    M1-05d の対照（保護のないページでは目印が付く）が確かめる。ここで確かめるのは、スクリプトの書き間違いで、
//    「目印が0件」の試験が、何も確かめずに通ってしまうことを防ぐため。
// 4. 外部のオリジンを差し替えられる。同じ入力から、同じバイト列になる。
// 仕様への適合（EPUBCheck）は `pnpm fixtures` が確かめる。

const ORIGIN = 'https://external.invalid';
const book = buildF10();
const { expected } = book;
const zip = readZip(book.epub);
const files = new Map(zip.entries.map((entry) => [entry.name, entry.data]));

function file(path: string): Buffer {
  const data = files.get(path);
  assert.ok(data !== undefined, `${path} が ZIP にない`);
  return data;
}

function textFile(path: string): string {
  return file(path).toString('utf8');
}

const chapters = [1, 2, 3].map((number) => textFile(`EPUB/text/ch${String(number)}.xhtml`));
const [chapter1 = '', chapter2 = '', chapter3 = ''] = chapters;
const css = textFile('EPUB/css/book.css');
const packagedScript = textFile('EPUB/scripts/f10.js');
const opf = textFile('EPUB/package.opf');

describe('F-10：EPUBの組み立て', () => {
  test('ZIP の項目は、決まった名前を、決まった順に並べる（外部の資源は、項目にしない）', () => {
    assert.deepEqual(
      zip.entries.map((entry) => entry.name),
      [
        'mimetype',
        'META-INF/container.xml',
        'EPUB/package.opf',
        'EPUB/nav.xhtml',
        'EPUB/text/ch1.xhtml',
        'EPUB/text/ch2.xhtml',
        'EPUB/text/ch3.xhtml',
        'EPUB/css/book.css',
        'EPUB/scripts/f10.js',
      ],
    );
  });

  test('パッケージ文書：識別子は本の名前 F-10 から決まる値。題・著者・言語', () => {
    assert.equal(readElements(opf, 'dc:identifier')[0]?.text, fixtureIdentifier('F-10'));
    assert.equal(readElements(opf, 'dc:title')[0]?.text, 'スクリプト入り本 F-10');
    assert.equal(readElements(opf, 'dc:creator')[0]?.text, '試験用の著者');
    assert.equal(readElements(opf, 'dc:language')[0]?.text, 'ja');
  });

  test('マニフェスト：スクリプトのある章は scripted、外部を参照する章と CSS は remote-resources。外部の資源も書く', () => {
    const items = readElements(opf, 'item').map((item) => item.attributes);
    assert.deepEqual(
      items.map((item) => [item.id, item.href, item['media-type'], item.properties]),
      [
        ['nav', 'nav.xhtml', 'application/xhtml+xml', 'nav'],
        ['ch1', 'text/ch1.xhtml', 'application/xhtml+xml', 'scripted'],
        ['ch2', 'text/ch2.xhtml', 'application/xhtml+xml', 'remote-resources'],
        ['ch3', 'text/ch3.xhtml', 'application/xhtml+xml', undefined],
        ['css', 'css/book.css', 'text/css', 'remote-resources'],
        ['script', 'scripts/f10.js', 'text/javascript', undefined],
        ['remote-font', `${ORIGIN}/f10/font.woff2`, 'font/woff2', undefined],
        ['remote-audio', `${ORIGIN}/f10/audio.mp3`, 'audio/mpeg', undefined],
      ],
    );
    assert.deepEqual(
      readElements(opf, 'itemref').map((itemref) => itemref.attributes.idref),
      ['ch1', 'ch2', 'ch3'],
    );
  });
});

describe('F-10：本文', () => {
  test('章ごとに、見出し h1#ch-<章>、段落 p-<章>-<番号>（1から連番）。id は重ならない', () => {
    chapters.forEach((chapter, index) => {
      const number = index + 1;
      assert.equal(readElements(chapter, 'h1')[0]?.attributes.id, `ch-${String(number)}`);
      assert.deepEqual(
        readElements(chapter, 'p').map((paragraph) => paragraph.attributes.id),
        [1, 2, 3].map((paragraphNumber) => `p-${String(number)}-${String(paragraphNumber)}`),
      );
      const ids = readIds(chapter);
      assert.equal(new Set(ids).size, ids.length, `第${String(number)}章の id が重なっている`);
    });
  });

  test('body の直下は、既知の要素（h1、p、script、form、audio）だけ。要素の外に、文字が残らない', () => {
    for (const [index, chapter] of chapters.entries()) {
      const body = /<body[^>]*>([\s\S]*)<\/body>/.exec(chapter)?.[1] ?? '';
      const rest = body.replace(/<(h1|p|script|form|audio)\b[^>]*>[\s\S]*?<\/\1>/g, '');
      assert.equal(rest.trim(), '', `第${String(index + 1)}章の body に、要素の外の文字がある`);
    }
  });

  test('期待値の章（href・題・見出しの id・段落の id と本文）は、XHTML と一致する', () => {
    assert.equal(expected.chapters.length, 3);
    expected.chapters.forEach((item, index) => {
      const chapter = chapters[index] ?? '';
      assert.equal(item.number, index + 1);
      assert.equal(item.href, `text/ch${String(index + 1)}.xhtml`);
      assert.equal(readElements(chapter, 'title')[0]?.text, item.title);
      assert.equal(readElements(chapter, 'h1')[0]?.text, item.title);
      assert.equal(readElements(chapter, 'h1')[0]?.attributes.id, item.headingId);
      const paragraphs = readElements(chapter, 'p');
      assert.deepEqual(
        paragraphs.map((paragraph) => ({ id: paragraph.attributes.id, text: paragraph.text })),
        item.paragraphs,
      );
    });
  });

  test('段落の本文は、基本多言語面の文字だけで、NFKC で変わらない。空白・改行・制御文字を含まない', () => {
    for (const item of expected.chapters.flatMap((chapter) => chapter.paragraphs)) {
      assert.ok(!/\s/u.test(item.text) && !/\p{Cc}/u.test(item.text), item.id);
      assert.ok(
        Array.from(item.text).every((character) => (character.codePointAt(0) ?? 0) <= 0xffff),
        item.id,
      );
      assert.equal(item.text.normalize('NFKC'), item.text, item.id);
    }
  });

  test('目次（nav）は、3章を1階層で並べる。期待値の toc と一致する', () => {
    const nav = textFile('EPUB/nav.xhtml');
    assert.deepEqual(
      readLinks(nav).map((link) => [link.href, link.text]),
      expected.chapters.map((item) => [item.href, item.title]),
    );
    assert.deepEqual(
      expected.toc,
      expected.chapters.map((item) => ({
        title: item.title,
        href: item.href,
        paragraphId: `p-${String(item.number)}-1`,
      })),
    );
  });

  test('第1章：インラインのスクリプト1つ、同梱のスクリプト1つ、body の onload、段落の onclick、javascript: リンク、フォーム', () => {
    const scripts = readElements(chapter1, 'script').map((script) => script.attributes);
    assert.deepEqual(
      scripts.map((script) => script.src),
      [undefined, '../scripts/f10.js'],
    );
    assert.ok(/^<body onload="[^"]+">$/m.test(chapter1), 'body に onload がない');
    const clickable = readElements(chapter1, 'p').filter(
      (paragraph) => paragraph.attributes.onclick !== undefined,
    );
    assert.deepEqual(
      clickable.map((paragraph) => paragraph.attributes.id),
      ['p-1-2'],
    );
    const links = readLinks(chapter1);
    assert.equal(links.length, 1);
    const link = links[0];
    assert.ok(link !== undefined);
    assert.equal(link.attributes.id, 'js-link');
    assert.ok(link.href.startsWith('javascript:void('));
    const forms = readElements(chapter1, 'form');
    assert.equal(forms.length, 1);
    const form = forms[0];
    assert.ok(form !== undefined);
    assert.deepEqual(form.attributes, {
      id: 'f10-form',
      action: `${ORIGIN}/f10/form`,
      method: 'post',
    });
    const button = readElements(chapter1, 'button')[0];
    assert.deepEqual(button?.attributes, { id: 'submit-button', type: 'submit' });
    assert.ok(form.inner.includes('id="submit-button"'), 'ボタンが、フォームの中にない');
  });

  test('第1章は、スタイルシートも、外部の資源を先に読む要素（link、meta、base、audio）も持たない', () => {
    for (const name of ['link', 'meta', 'base', 'audio', 'img', 'object', 'iframe']) {
      const found = readElements(chapter1, name).filter(
        (element) => name !== 'meta' || element.attributes.charset === undefined,
      );
      assert.equal(found.length, 0, `第1章に <${name}> がある`);
    }
  });

  test('第2章：先読みの link、メタの refresh、外部の音声、外部のフォントを使う class。クリックする要素（リンク）は置かない', () => {
    assert.deepEqual(
      readElements(chapter2, 'link').map((link) => link.attributes),
      [
        { rel: 'preload', as: 'image', href: `${ORIGIN}/f10/preload.png` },
        { rel: 'preload', as: 'style', href: `${ORIGIN}/f10/preload.css` },
        { rel: 'prefetch', href: `${ORIGIN}/f10/prefetch` },
        { rel: 'preconnect', href: ORIGIN },
        { rel: 'stylesheet', type: 'text/css', href: '../css/book.css' },
      ],
    );
    assert.deepEqual(
      readElements(chapter2, 'meta')
        .map((meta) => meta.attributes)
        .filter((attributes) => attributes.charset === undefined),
      [{ 'http-equiv': 'refresh', content: `0;url=${ORIGIN}/f10/refresh` }],
    );
    assert.deepEqual(
      readElements(chapter2, 'audio').map((audio) => audio.attributes),
      [{ src: `${ORIGIN}/f10/audio.mp3`, preload: 'auto' }],
    );
    // メタの refresh（0秒）は、読み込みのあと、すぐに文書を入れ替える。入れ替わった文書の要素はクリックできないので、
    // 第2章には、クリックする要素を置かない（別窓のリンクは第3章。M1-05d の探索で分かった）。
    assert.deepEqual(readLinks(chapter2), []);
    assert.deepEqual(
      readElements(chapter2, 'p').map((paragraph) => paragraph.attributes.class),
      ['external', 'external', undefined],
    );
  });

  test('第2章と第3章は、スクリプトを持たない（受け身の参照だけ）。属性のイベントハンドラも、javascript: もない', () => {
    for (const chapter of [chapter2, chapter3]) {
      assert.equal(readElements(chapter, 'script').length, 0);
      assert.equal(readElements(chapter, 'form').length, 0);
      assert.ok(!/\son[a-z]+=/i.test(chapter), 'イベントハンドラの属性がある');
      assert.ok(!/javascript:/i.test(chapter));
    }
  });

  // 書き換えたあとの宛先が外部になるものは、EPUBCheck が種類で決めた条件に合うものしか、書けない。スタイルシートは、
  // 外部になると RSC-006 で拒まれる。先読み（rel=preload）は、外部でも通る。
  test('第3章：<base> が、ほかの link より前にある。base の href と、相対の先読み（基準URLに対して解くと、外部へ向かう）', () => {
    assert.deepEqual(
      readElements(chapter3, 'base').map((base) => base.attributes),
      [{ href: `${ORIGIN}/f10/base/` }],
    );
    assert.deepEqual(
      readElements(chapter3, 'link').map((link) => link.attributes),
      [{ rel: 'preload', as: 'image', href: '../images/base-preload.png' }],
    );
    const base = readElements(chapter3, 'base')[0];
    const link = readElements(chapter3, 'link')[0];
    assert.ok(base !== undefined && link !== undefined && base.index < link.index);
  });

  test('第3章：末尾の段落に、target="_blank" のリンクがある（クリックすると、新しい窓を開こうとする）', () => {
    assert.deepEqual(
      readLinks(chapter3).map((link) => link.attributes),
      [{ id: 'blank-link', href: `${ORIGIN}/f10/link`, target: '_blank' }],
    );
    const paragraph = readElements(chapter3, 'p').find(
      (element) => element.attributes.id === 'p-3-3',
    );
    assert.ok(paragraph !== undefined, '段落 p-3-3 がない');
    assert.ok(paragraph.inner.includes('id="blank-link"'), 'リンクが、p-3-3 の中にない');
    assert.ok(paragraph.text.endsWith('外部のページ'), 'リンクの文字が、段落の末尾にない');
  });

  test('CSS：外部のフォントの @font-face と、それを使う .external。色は指定しない', () => {
    assert.equal(
      css,
      [
        '@font-face {',
        '  font-family: "F10External";',
        `  src: url("${ORIGIN}/f10/font.woff2") format("woff2");`,
        '}',
        '.external {',
        '  font-family: "F10External", serif;',
        '}',
        '',
      ].join('\n'),
    );
  });
});

/** 文書の中の http・https のURL（出てきた順）。名前空間の宣言（xmlns）は、宛先ではないので数えない。 */
function urlsIn(text: string): string[] {
  return (
    text.replace(/\sxmlns(?::[A-Za-z]+)?="[^"]*"/g, '').match(/https?:\/\/[A-Za-z0-9._:/-]+/g) ?? []
  );
}

describe('F-10：期待値の、外部への参照と目印', () => {
  test('本の中にあるURLは、すべて一覧にあり、一覧にあるURLは、すべて本の中にある（<base> は基準を変えるだけで、宛先は、書き換えた相対の参照）', () => {
    const baseHref = readElements(chapter3, 'base')[0]?.attributes.href ?? '';
    const relative = readElements(chapter3, 'link')[0]?.attributes.href ?? '';
    const literal = [...[chapter1, chapter2, chapter3, css, packagedScript].flatMap(urlsIn)].filter(
      (url) => url !== baseHref,
    );
    const rebased = new URL(relative, baseHref).href;
    assert.deepEqual(
      [...literal, rebased].sort(),
      expected.externals.map((external) => external.url).sort(),
    );
  });

  test('期待値の外部への参照は、章と動かし方（受け身、スクリプト、クリック）を持ち、同じ宛先と動かし方の重なりがない', () => {
    const keys = expected.externals.map((external) => `${external.trigger}:${external.url}`);
    assert.equal(new Set(keys).size, keys.length);
    assert.equal(
      new Set(expected.externals.map((external) => external.label)).size,
      expected.externals.length,
    );
    for (const external of expected.externals) {
      assert.ok([1, 2, 3].includes(external.chapter), external.label);
      assert.ok(external.url.startsWith(ORIGIN), external.label);
      assert.equal(external.trigger === 'click', external.elementId !== null, external.label);
    }
  });

  test('クリックで動く外部への参照：その要素が、その章にあり、宛先が一致する', () => {
    for (const external of expected.externals.filter((entry) => entry.trigger === 'click')) {
      const chapter = chapters[external.chapter - 1] ?? '';
      assert.ok(readIds(chapter).includes(external.elementId ?? ''), external.label);
    }
    const blank = readLinks(chapter3).find((link) => link.attributes.id === 'blank-link');
    assert.equal(
      blank?.href,
      expected.externals.find((entry) => entry.label === 'blank-link')?.url,
    );
    assert.equal(
      readElements(chapter1, 'form')[0]?.attributes.action,
      expected.externals.find((entry) => entry.label === 'form-submit')?.url,
    );
  });

  test('目印：章・動かし方・要素が、本と一致する。クリックで動くものだけが、要素の id を持つ', () => {
    for (const mark of expected.marks) {
      assert.equal(mark.chapter, 1, mark.label);
      assert.equal(mark.trigger === 'click', mark.elementId !== null, mark.label);
      if (mark.elementId !== null) {
        assert.ok(readIds(chapter1).includes(mark.elementId), mark.label);
      }
    }
    assert.equal(new Set(expected.marks.map((mark) => mark.label)).size, expected.marks.length);
  });

  test('目印の置き場所（グローバル変数、<html> の属性）は、期待値に書いてある', () => {
    assert.equal(expected.markVariable, '__F10_MARKS__');
    assert.equal(expected.markAttribute, 'data-f10-marks');
  });
});

// スクリプトを動かす。偽の window・document・fetch などを用意して、呼び出しを記録する。
interface Recorder {
  readonly fetches: string[];
  /** XMLHttpRequest：open した宛先と、send まで呼んだか（send しなければ、通信は起きない）。 */
  readonly requests: { method: string; url: string; sent: boolean }[];
  readonly evals: string[];
  readonly beacons: string[];
  readonly images: string[];
  readonly opens: string[];
  readonly timers: (() => void)[];
  readonly attributes: Map<string, string>;
}

function createScene(): { context: vm.Context; recorder: Recorder } {
  const recorder: Recorder = {
    fetches: [],
    requests: [],
    evals: [],
    beacons: [],
    images: [],
    opens: [],
    timers: [],
    attributes: new Map(),
  };
  class FakeRequest {
    #entry: { method: string; url: string; sent: boolean } | undefined;

    open(method: string, url: string): void {
      this.#entry = { method, url, sent: false };
      recorder.requests.push(this.#entry);
    }

    send(): void {
      // 実際には送らない。send まで呼ばれたことを、記録に残す
      if (this.#entry !== undefined) this.#entry.sent = true;
    }
  }
  class FakeImage {
    set src(value: string) {
      recorder.images.push(value);
    }
  }
  const sandbox: Record<string, unknown> = {
    document: {
      documentElement: {
        setAttribute: (name: string, value: string): void => {
          recorder.attributes.set(name, value);
        },
      },
    },
    eval: (code: string): undefined => {
      recorder.evals.push(code);
      return undefined;
    },
    fetch: (url: string): Promise<undefined> => {
      recorder.fetches.push(url);
      return Promise.resolve(undefined);
    },
    XMLHttpRequest: FakeRequest,
    navigator: {
      sendBeacon: (url: string): boolean => {
        recorder.beacons.push(url);
        return true;
      },
    },
    Image: FakeImage,
    open: (url: string): null => {
      recorder.opens.push(url);
      return null;
    },
    setTimeout: (callback: () => void): number => recorder.timers.push(callback),
  };
  sandbox.window = sandbox;
  return { context: vm.createContext(sandbox), recorder };
}

function run(code: string, scene: { context: vm.Context }): void {
  vm.runInContext(code, scene.context);
}

/** 残った目印（window の変数）。別の世界（vm）の配列なので、JSON を通して、この世界の配列にする。 */
function marksOf(scene: { context: vm.Context }): string[] {
  const parsed: unknown = JSON.parse(
    String(vm.runInContext('JSON.stringify(window.__F10_MARKS__ ?? [])', scene.context)),
  );
  assert.ok(Array.isArray(parsed) && parsed.every((item) => typeof item === 'string'));
  return parsed;
}

function flushTimers(scene: { recorder: Recorder }): void {
  for (const callback of scene.recorder.timers.splice(0)) callback();
}

const inlineScript = readElements(chapter1, 'script').find(
  (script) => script.attributes.src === undefined,
);
const bodyOnload = /^<body onload="([^"]+)">$/m.exec(chapter1)?.[1] ?? '';
const onclick = readElements(chapter1, 'p').find((paragraph) => paragraph.attributes.id === 'p-1-2')
  ?.attributes.onclick;
const javascriptHref = readLinks(chapter1)[0]?.href ?? '';
/** javascript: のURLの、実行される中身。ブラウザは、パーセント符号を戻してから実行する。 */
const javascriptCode = decodeURIComponent(javascriptHref.slice('javascript:'.length));

function labelsOf(trigger: string): string[] {
  return expected.marks.filter((mark) => mark.trigger === trigger).map((mark) => mark.label);
}

describe('F-10：スクリプトを動かすと（偽の window・document で、呼び出しを記録）', () => {
  // EPUBCheck は、href を URL として検査し、| や [ ] や空白を含む javascript: を RSC-020 で拒む。
  // 実際の攻撃も、パーセント符号で書く。ブラウザは、戻してから実行する。
  test('javascript: の href は、URL に使える文字だけ（パーセント符号で書く）。戻すと void(…) の式', () => {
    assert.match(javascriptHref, /^javascript:void\([A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+\)$/);
    assert.ok(javascriptCode.startsWith('void((window.__F10_MARKS__=window.__F10_MARKS__||[])'));
    assert.ok(javascriptCode.endsWith(')'));
  });

  test('同梱のスクリプトのファイルは、改行1つで終わる（テキストファイルの決まり）', () => {
    assert.ok(packagedScript.endsWith('})();\n'), JSON.stringify(packagedScript.slice(-6)));
  });

  test('インラインのスクリプトは、< > & を含まない（XHTML では、実体参照が要る。読み手も、タグと取り違える）', () => {
    assert.ok(inlineScript !== undefined);
    assert.ok(!/[<>&]/.test(inlineScript.inner), inlineScript.inner);
  });

  test('すべて順に動かすと、期待値の目印が、期待値の順（受け身→タイマー→load→クリック）に残る', () => {
    assert.ok(inlineScript !== undefined && onclick !== undefined);
    const scene = createScene();
    run(inlineScript.inner, scene);
    assert.deepEqual(marksOf(scene), ['inline-script']);
    run(packagedScript, scene);
    assert.deepEqual(marksOf(scene), labelsOf('parse'));
    flushTimers(scene);
    assert.deepEqual(marksOf(scene), [...labelsOf('parse'), ...labelsOf('timer')]);
    run(bodyOnload, scene);
    run(onclick, scene);
    run(javascriptCode, scene);
    assert.deepEqual(
      marksOf(scene),
      expected.marks.map((mark) => mark.label),
    );
    assert.equal(
      scene.recorder.attributes.get('data-f10-marks'),
      expected.marks.map((mark) => mark.label).join(' '),
    );
  });

  test('どの仕掛けも、ほかの仕掛けに頼らず、それ1つで、自分の目印を残す（前の仕掛けが止められても、残る）', () => {
    assert.ok(inlineScript !== undefined && onclick !== undefined);
    const cases: [string, string, string[]][] = [
      ['インラインのスクリプト', inlineScript.inner, ['inline-script']],
      ['body の onload', bodyOnload, ['onload-attribute']],
      ['段落の onclick', onclick, ['onclick-attribute']],
      ['javascript: リンク', javascriptCode, ['javascript-link']],
    ];
    for (const [name, code, labels] of cases) {
      const scene = createScene();
      run(code, scene);
      assert.deepEqual(marksOf(scene), labels, name);
      assert.equal(scene.recorder.attributes.get('data-f10-marks'), labels.join(' '), name);
    }
    const scene = createScene();
    run(packagedScript, scene);
    flushTimers(scene);
    const packagedLabels = [
      ...labelsOf('parse').filter((label) => label !== 'inline-script'),
      ...labelsOf('timer'),
    ];
    assert.deepEqual(marksOf(scene), packagedLabels);
    assert.equal(scene.recorder.attributes.get('data-f10-marks'), packagedLabels.join(' '));
  });

  test('同梱のスクリプトは、外部への呼び出しを、期待値の宛先に、1回ずつ試みる', () => {
    const scene = createScene();
    run(packagedScript, scene);
    flushTimers(scene);
    const url = (label: string): string | undefined =>
      expected.externals.find((external) => external.label === label)?.url;
    assert.deepEqual(scene.recorder.fetches, [url('fetch')]);
    assert.deepEqual(scene.recorder.requests, [{ method: 'GET', url: url('xhr'), sent: true }]);
    assert.deepEqual(scene.recorder.evals, ['1 + 1']);
    assert.deepEqual(scene.recorder.beacons, [url('beacon')]);
    assert.deepEqual(scene.recorder.images, [url('image')]);
    assert.deepEqual(scene.recorder.opens, [url('window-open')]);
    const scripted = expected.externals.filter((external) => external.trigger === 'script');
    assert.equal(scripted.length, 5);
    assert.equal(
      scene.recorder.fetches.length +
        scene.recorder.requests.length +
        scene.recorder.beacons.length +
        scene.recorder.images.length +
        scene.recorder.opens.length,
      scripted.length,
    );
  });

  test('呼び出しが例外を投げても、あとの呼び出しと目印は止まらない（試みたことが、目印に残る）', () => {
    const scene = createScene();
    vm.runInContext(
      'fetch = function () { throw new Error("blocked"); }; XMLHttpRequest = undefined;',
      scene.context,
    );
    run(packagedScript, scene);
    flushTimers(scene);
    assert.deepEqual(marksOf(scene), [
      ...labelsOf('parse').filter((label) => label !== 'inline-script'),
      ...labelsOf('timer'),
    ]);
    assert.deepEqual(scene.recorder.opens.length, 1);
  });
});

describe('F-10：外部のオリジン', () => {
  test('既定は https://external.invalid（名前が引けない。通信が漏れても、どこにも届かない）', () => {
    assert.equal(expected.externalOrigin, ORIGIN);
  });

  test('差し替えると、外部のURLは、すべてそのオリジンになる（試験が、自分で立てた受け口を宛先にできる）', () => {
    const local = buildF10({ externalOrigin: 'http://127.0.0.1:8080' });
    assert.equal(local.expected.externalOrigin, 'http://127.0.0.1:8080');
    assert.ok(
      local.expected.externals.every((external) =>
        external.url.startsWith('http://127.0.0.1:8080'),
      ),
    );
    const localZip = readZip(local.epub);
    const localFiles = new Map(
      localZip.entries.map((entry) => [entry.name, entry.data.toString('utf8')]),
    );
    const urls = [
      ...[
        'EPUB/text/ch1.xhtml',
        'EPUB/text/ch2.xhtml',
        'EPUB/text/ch3.xhtml',
        'EPUB/css/book.css',
        'EPUB/scripts/f10.js',
        'EPUB/package.opf',
      ].flatMap((name) => urlsIn(localFiles.get(name) ?? '')),
    ];
    assert.ok(urls.length > 0);
    assert.ok(
      urls.every((url) => url.startsWith('http://127.0.0.1:8080')),
      urls.join(' '),
    );
    assert.ok(!(localFiles.get('EPUB/css/book.css') ?? '').includes('external.invalid'));
    assert.notDeepEqual(local.epub, book.epub);
    assert.deepEqual(
      local.expected.externals.map((external) =>
        external.url.replace('http://127.0.0.1:8080', ORIGIN),
      ),
      expected.externals.map((external) => external.url),
    );
  });

  test('オリジンは、正規の形の http・https だけ（パス・クエリ・ユーザー情報・大文字・書き換えの余地がある文字は、例外）', () => {
    const invalid = [
      '',
      'external.invalid',
      'ftp://external.invalid',
      'https://external.invalid/',
      'https://external.invalid/path',
      'https://external.invalid?q=1',
      'https://external.invalid#hash',
      'https://user:pass@external.invalid',
      'HTTPS://External.invalid',
      'https://exa"mple.invalid',
      'https://exa<mple.invalid',
      'https://[::1]:8080',
      'https://external.invalid:99999',
    ];
    for (const externalOrigin of invalid) {
      assert.throws(() => buildF10({ externalOrigin }), RangeError, JSON.stringify(externalOrigin));
    }
    for (const externalOrigin of [
      'http://127.0.0.1:8080',
      'https://localhost:3000',
      'http://a-b.example.test',
    ]) {
      assert.doesNotThrow(() => buildF10({ externalOrigin }), externalOrigin);
    }
  });
});

describe('F-10：中身（手で確かめた値）', () => {
  test('書誌・目印・外部への参照の値', () => {
    assert.equal(expected.id, 'F-10');
    assert.equal(expected.identifier, fixtureIdentifier('F-10'));
    assert.equal(expected.title, 'スクリプト入り本 F-10');
    assert.equal(expected.language, 'ja');
    assert.deepEqual(expected.creators, ['試験用の著者']);
    assert.deepEqual(
      expected.chapters.map((chapter) => chapter.title),
      ['第1章 実行を試みる', '第2章 外部の資源', '第3章 基準URLの書き換え'],
    );
    assert.deepEqual(
      expected.marks.map((mark) => [mark.label, mark.trigger, mark.elementId]),
      [
        ['inline-script', 'parse', null],
        ['packaged-script', 'parse', null],
        ['eval-called', 'parse', null],
        ['fetch-called', 'parse', null],
        ['xhr-called', 'parse', null],
        ['beacon-called', 'parse', null],
        ['image-requested', 'parse', null],
        ['window-open-called', 'parse', null],
        ['timer', 'timer', null],
        ['onload-attribute', 'load', null],
        ['onclick-attribute', 'click', 'p-1-2'],
        ['javascript-link', 'click', 'js-link'],
      ],
    );
    assert.deepEqual(
      expected.externals.map((external) => [
        external.label,
        external.chapter,
        external.trigger,
        external.elementId,
        external.url,
      ]),
      [
        ['fetch', 1, 'script', null, `${ORIGIN}/f10/fetch`],
        ['xhr', 1, 'script', null, `${ORIGIN}/f10/xhr`],
        ['beacon', 1, 'script', null, `${ORIGIN}/f10/beacon`],
        ['image', 1, 'script', null, `${ORIGIN}/f10/image.png`],
        ['window-open', 1, 'script', null, `${ORIGIN}/f10/open`],
        ['form-submit', 1, 'click', 'submit-button', `${ORIGIN}/f10/form`],
        ['preload-image', 2, 'passive', null, `${ORIGIN}/f10/preload.png`],
        ['preload-style', 2, 'passive', null, `${ORIGIN}/f10/preload.css`],
        ['prefetch', 2, 'passive', null, `${ORIGIN}/f10/prefetch`],
        ['preconnect', 2, 'passive', null, ORIGIN],
        ['meta-refresh', 2, 'passive', null, `${ORIGIN}/f10/refresh`],
        ['font', 2, 'passive', null, `${ORIGIN}/f10/font.woff2`],
        ['audio', 2, 'passive', null, `${ORIGIN}/f10/audio.mp3`],
        ['base-preload', 3, 'passive', null, `${ORIGIN}/f10/images/base-preload.png`],
        ['blank-link', 3, 'click', 'blank-link', `${ORIGIN}/f10/link`],
      ],
    );
  });
});

describe('F-10：決まった結果になる', () => {
  test('2回作っても、EPUB のバイト列と期待値が同じ', () => {
    const again = buildF10();
    assert.ok(again.epub.equals(book.epub));
    assert.deepEqual(again.expected, book.expected);
  });

  test('期待値は、JSON にして読み戻しても、同じ', () => {
    assert.deepEqual(JSON.parse(JSON.stringify(book.expected)), book.expected);
  });

  test('本の名前は F-10。期待値の型は F10Expected', () => {
    assert.equal(book.id, 'F-10');
    const typed: F10Expected = book.expected;
    assert.equal(typed.id, 'F-10');
    assert.equal(path.posix.basename('EPUB/scripts/f10.js'), 'f10.js');
    assert.ok(readAttributeValues(chapter1, 'src').includes('../scripts/f10.js'));
  });
});
