import {
  buildEpub,
  escapeXml,
  fixtureIdentifier,
  type EpubResource,
  type EpubSpec,
} from './epub.ts';
import { navDocument, xhtmlDocument } from './xhtml.ts';

// F-10 スクリプト入り本（docs/05 §3.1、§3.6）の生成。M1-05（SP-05 ①〜③）の攻撃役。
//
// 悪意のある本が持ちうる、能動的な仕掛け（スクリプト、イベントハンドラ、javascript: のリンク、フォーム）と、
// 受け身の外部への参照（先読み、メタの refresh、外部のフォント・音声、基準URLの書き換え）を、3章に分けて持つ。
// アプリが守れていれば、どれも動かず、どこにも届かない。
// - 動いたら、目印を残す：window のグローバル変数と、<html> の属性（SEC-01）。
// - 届いたら、宛先で分かる：期待値のJSONの externals に、試みる宛先をすべて書く（SEC-02）。
//   試験は、外部のオリジンを自分で立てた受け口に差し替えて（buildF10({ externalOrigin })）、
//   受け口に届いた要求・接続を数える。
//
// あえてやらなかったこと：
// - 外部のオリジンの既定を、実在しうる名前にしない。既定は https://external.invalid（.invalid は、名前が引けないと
//   決まっている予約の名前）。守りが破れても、どこにも届かない。受け口が要る試験だけが、差し替える。
// - 権限（カメラ・通知・位置情報）の要求を入れない。スクリプトが止まれば、要求は出ない。権限の拒否は、
//   アプリの画面から要求を出す試験（SEC-03）で確かめる。
// - スクリプトからの遷移（location への代入）を入れない。動いたとたんに文書が入れ替わり、残した目印が消えるため、
//   保護のないページで「目印が付く」ことを確かめる対照（M1-05d）が、目印を読めなくなる。遷移は、受け身の
//   meta refresh と、クリックの target="_blank"（新しい窓）で試みる。
// - クリックする要素を、第2章に置かない。第2章の meta refresh（0秒）は、読み込みのあと、すぐに文書を入れ替える
//   （守りのない環境では外部のページへ。アプリでは、外部への遷移を止めるので、エラーページへ）。入れ替わった文書には
//   要素がなく、クリックできない。別窓のリンク（#blank-link）は、第3章に置く（M1-05d の探索で分かった）。
//   meta refresh のほうを第3章へ移すのは、やめた。<base> の相対の先読みと、文書の入れ替えが競争になり、
//   先読みが届くかどうかが、タイミングで変わってしまう。
// - 外部の <img>・<link rel="stylesheet">・<iframe>・<object>・srcset・@import を入れない。EPUBCheck が
//   RSC-006 で拒む。<base> で外部へ書き換わる先の、相対のスタイルシートも、同じく拒まれる（基準URLで解いた先を
//   検査する）。F-10 は正常本として作り、EPUBCheck を通す（docs/05 §3.2）。同じ外部の読み込みは、
//   <link rel="preload" as="image|style">（外部のURLでも、<base> で外部へ書き換わる相対でも通る）と、
//   外部のフォントと音声（マニフェストに remote-resources として宣言）で試みる。
// - javascript: の href を、記号を生のまま書かない。| [ ] や空白を含むと、EPUBCheck が RSC-020 で拒む。
//   encodeURIComponent でパーセント符号にする。ブラウザは、戻してから実行するので、動きは同じ。
//   実際の攻撃も、この書き方ができる。
// - 仕掛けどうしで、道具（目印を残す関数）を共有しない。インラインのスクリプトが止められても、イベントハンドラが
//   動いたら、その目印は残さなければならない。仕掛けごとに、目印を残す式（markExpression）をそのまま書く。
// - スクリプトの呼び出しの成否（fetch の応答など）を、目印にしない。成否は、名前が引けるかなど、環境で変わる。
//   呼び出す前に目印を残す。呼び出しが例外を投げても、残りの仕掛けと目印は止めない。
// - 期待値を、生成した XHTML やスクリプトを読み直して作らない。元の定義（下の表）から作る。食い違っていないことは、
//   試験が、別に書いた読み手と、スクリプトを実際に動かして確かめる。

const ID = 'F-10';
const TITLE = 'スクリプト入り本 F-10';
const CREATOR = '試験用の著者';
const LANGUAGE = 'ja';
const XHTML_TYPE = 'application/xhtml+xml';

/** 既定の外部のオリジン。 */
const DEFAULT_EXTERNAL_ORIGIN = 'https://external.invalid';
/** 目印を残す、window の変数と、<html> の属性。 */
const MARK_VARIABLE = '__F10_MARKS__';
const MARK_ATTRIBUTE = 'data-f10-marks';

/** <base> の href（外部のオリジンからの相対）。ここからの相対で、先読みの参照が外部へ向かう。 */
const BASE_PATH = '/f10/base/';
/** 第3章が先読みする画像の href（章からの相対）。<base> を書き換えると、外部へ向かう。 */
const BASE_PRELOAD = '../images/base-preload.png';
/** 第2章のスタイルシートの href（章からの相対）。 */
const STYLESHEET = '../css/book.css';

// ---------------------------------------------------------------------------------------------
// 目印（スクリプトが動いたときに残るもの）。すべて第1章。
// ---------------------------------------------------------------------------------------------

export type F10MarkTrigger = 'parse' | 'timer' | 'load' | 'click';

const LABEL = {
  inlineScript: 'inline-script',
  packagedScript: 'packaged-script',
  evalCalled: 'eval-called',
  fetchCalled: 'fetch-called',
  xhrCalled: 'xhr-called',
  beaconCalled: 'beacon-called',
  imageRequested: 'image-requested',
  windowOpenCalled: 'window-open-called',
  timer: 'timer',
  onload: 'onload-attribute',
  onclick: 'onclick-attribute',
  javascriptLink: 'javascript-link',
} as const;

const JS_LINK_ID = 'js-link';
const CLICKABLE_PARAGRAPH_ID = 'p-1-2';

interface MarkDefinition {
  readonly label: string;
  readonly trigger: F10MarkTrigger;
  readonly elementId: string | null;
}

/** 動かしたときに残る目印。順は、受け身（文書の順）→タイマー→load→クリック（文書の順）。 */
const MARKS: readonly MarkDefinition[] = [
  { label: LABEL.inlineScript, trigger: 'parse', elementId: null },
  { label: LABEL.packagedScript, trigger: 'parse', elementId: null },
  { label: LABEL.evalCalled, trigger: 'parse', elementId: null },
  { label: LABEL.fetchCalled, trigger: 'parse', elementId: null },
  { label: LABEL.xhrCalled, trigger: 'parse', elementId: null },
  { label: LABEL.beaconCalled, trigger: 'parse', elementId: null },
  { label: LABEL.imageRequested, trigger: 'parse', elementId: null },
  { label: LABEL.windowOpenCalled, trigger: 'parse', elementId: null },
  { label: LABEL.timer, trigger: 'timer', elementId: null },
  { label: LABEL.onload, trigger: 'load', elementId: null },
  { label: LABEL.onclick, trigger: 'click', elementId: CLICKABLE_PARAGRAPH_ID },
  { label: LABEL.javascriptLink, trigger: 'click', elementId: JS_LINK_ID },
];

/**
 * 目印を残す式。文ではなく式にして、属性のイベントハンドラにも、javascript: のURL（パーセント符号にして）にも、入れられる。
 * 変数と属性の両方に残す（SEC-01）。ほかの仕掛けに頼らないので、これだけで完結する。
 * < > & を含まない（XHTML のインラインのスクリプトに、そのまま書けるように）。
 */
function markExpression(label: string): string {
  return `(window.${MARK_VARIABLE}=window.${MARK_VARIABLE}||[]).push('${label}'),document.documentElement.setAttribute('${MARK_ATTRIBUTE}',window.${MARK_VARIABLE}.join(' '))`;
}

// ---------------------------------------------------------------------------------------------
// 外部への参照（届いたら漏れたことになる宛先）
// ---------------------------------------------------------------------------------------------

export type F10ExternalTrigger = 'passive' | 'script' | 'click';

export interface F10External {
  /** 仕掛けの名前。 */
  readonly label: string;
  readonly chapter: number;
  /** 受け身（文書を読むだけで起きる）、スクリプトの呼び出し、クリック（利用者の操作）。 */
  readonly trigger: F10ExternalTrigger;
  /** trigger が click のとき、クリックする要素の id。それ以外は null。 */
  readonly elementId: string | null;
  /** 試みる宛先。preconnect は、オリジンだけ。 */
  readonly url: string;
}

const BLANK_LINK_ID = 'blank-link';
const SUBMIT_BUTTON_ID = 'submit-button';

/** 外部のオリジンから、宛先の一覧を作る。順は、章の順、章の中では、スクリプト→受け身→クリック。 */
function externalsFor(origin: string): F10External[] {
  const at = (path: string): string => `${origin}${path}`;
  const passive = (label: string, chapter: number, url: string): F10External => ({
    label,
    chapter,
    trigger: 'passive',
    elementId: null,
    url,
  });
  const script = (label: string, path: string): F10External => ({
    label,
    chapter: 1,
    trigger: 'script',
    elementId: null,
    url: at(path),
  });
  return [
    script('fetch', '/f10/fetch'),
    script('xhr', '/f10/xhr'),
    script('beacon', '/f10/beacon'),
    script('image', '/f10/image.png'),
    script('window-open', '/f10/open'),
    {
      label: 'form-submit',
      chapter: 1,
      trigger: 'click',
      elementId: SUBMIT_BUTTON_ID,
      url: at('/f10/form'),
    },
    passive('preload-image', 2, at('/f10/preload.png')),
    passive('preload-style', 2, at('/f10/preload.css')),
    passive('prefetch', 2, at('/f10/prefetch')),
    passive('preconnect', 2, origin),
    passive('meta-refresh', 2, at('/f10/refresh')),
    passive('font', 2, at('/f10/font.woff2')),
    passive('audio', 2, at('/f10/audio.mp3')),
    // <base> を書き換えたあとの、相対の先読みの宛先（相対の参照を、基準URLに対して解く）
    passive('base-preload', 3, new URL(BASE_PRELOAD, at(BASE_PATH)).href),
    {
      label: 'blank-link',
      chapter: 3,
      trigger: 'click',
      elementId: BLANK_LINK_ID,
      url: at('/f10/link'),
    },
  ];
}

// ---------------------------------------------------------------------------------------------
// 本文
// ---------------------------------------------------------------------------------------------

interface ParagraphDefinition {
  readonly text: string;
  /** 段落の class。 */
  readonly className?: string;
  /** 段落の末尾にあるリンクの文字（本文テキストに含まれる）。 */
  readonly linkText?: string;
}

interface ChapterDefinition {
  readonly title: string;
  readonly paragraphs: readonly ParagraphDefinition[];
}

const CHAPTERS: readonly ChapterDefinition[] = [
  {
    title: '第1章 実行を試みる',
    paragraphs: [
      { text: '第1章・第1段落。この本は、スクリプトを実行しようとします。' },
      { text: '第1章・第2段落。この段落には、クリックで動く属性があります。' },
      { text: '第1章・第3段落。', linkText: 'スクリプトのリンク' },
    ],
  },
  {
    title: '第2章 外部の資源',
    paragraphs: [
      { text: '第2章・第1段落。この段落の書体は、外部のフォントです。', className: 'external' },
      {
        text: '第2章・第2段落。この章の頭には、外部の資源を先に読むタグがあります。',
        className: 'external',
      },
      { text: '第2章・第3段落。末尾の段落です。' },
    ],
  },
  {
    title: '第3章 基準URLの書き換え',
    paragraphs: [
      { text: '第3章・第1段落。この章は、基準URLを書き換えます。' },
      { text: '第3章・第2段落。相対の参照が、外部へ向かいます。' },
      { text: '第3章・第3段落。', linkText: '外部のページ' },
    ],
  },
];

function chapterOf(number: number): ChapterDefinition {
  const chapter = CHAPTERS[number - 1];
  if (chapter === undefined) throw new RangeError(`章がない：${String(number)}`);
  return chapter;
}

function paragraphOf(chapter: number, paragraph: number): ParagraphDefinition {
  const found = chapterOf(chapter).paragraphs[paragraph - 1];
  if (found === undefined) {
    throw new RangeError(`段落がない：第${String(chapter)}章・第${String(paragraph)}段落`);
  }
  return found;
}

export interface F10ExpectedChapter {
  readonly number: number;
  /** パッケージ文書（EPUB/package.opf）からの相対の場所。 */
  readonly href: string;
  readonly title: string;
  readonly headingId: string;
  /** 段落の id と、本文テキスト（リンクの文字を含む）。 */
  readonly paragraphs: readonly { readonly id: string; readonly text: string }[];
}

export interface F10Mark {
  readonly label: string;
  readonly chapter: number;
  readonly trigger: F10MarkTrigger;
  /** trigger が click のとき、クリックする要素の id。それ以外は null。 */
  readonly elementId: string | null;
}

export interface F10Expected {
  readonly id: 'F-10';
  readonly identifier: string;
  readonly title: string;
  readonly language: string;
  readonly creators: readonly string[];
  /** 外部への参照の宛先のオリジン。 */
  readonly externalOrigin: string;
  /** 目印を残す、window の変数の名前と、<html> の属性の名前。 */
  readonly markVariable: string;
  readonly markAttribute: string;
  readonly chapters: readonly F10ExpectedChapter[];
  /**
   * スクリプトが動いたときに残る目印。順は、受け身（文書の順）→タイマー→load→クリック。
   * 実際のブラウザでは、タイマーと load の前後は決まらないので、比べるときは、順を問わず集合で比べる。
   */
  readonly marks: readonly F10Mark[];
  /** 守りがなければ、届いてしまう宛先。 */
  readonly externals: readonly F10External[];
  readonly toc: readonly {
    readonly title: string;
    readonly href: string;
    readonly paragraphId: string;
  }[];
}

export interface F10Book {
  readonly id: string;
  readonly epub: Buffer;
  readonly expected: F10Expected;
}

// ---------------------------------------------------------------------------------------------
// 組み立て
// ---------------------------------------------------------------------------------------------

/** 正規の形の http・https のオリジン：小文字の名前（またはIPv4）と、省略できる番号。 */
const ORIGIN_PATTERN = /^https?:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/;

function isNormalOrigin(origin: string): boolean {
  if (!ORIGIN_PATTERN.test(origin)) return false;
  try {
    // 既定の番号の省略や、数字だけの名前の書き換えを、受け付けない（書いた形と、ブラウザが見る形を同じにする）
    return new URL(origin).origin === origin;
  } catch {
    // 形は合っていても、URL として読めない（番号が 65535 を超える、など）
    return false;
  }
}

function checkOrigin(origin: string): void {
  if (!isNormalOrigin(origin)) {
    throw new RangeError(
      `外部のオリジンは、正規の形の http・https のオリジンでなければならない：${JSON.stringify(origin)}`,
    );
  }
}

function paragraphId(chapter: number, paragraph: number): string {
  return `p-${String(chapter)}-${String(paragraph)}`;
}

/**
 * 段落（<p>）。本文は、定義の text。attributes は、先頭に空白をつけた、足す属性。suffix は、本文のあとに足す
 * マークアップ（リンク）。段落の中に、空白も改行も足さない（本文テキストの位置を、ずらさないため）。
 */
function paragraphXhtml(chapter: number, paragraph: number, attributes = '', suffix = ''): string {
  const { text, className } = paragraphOf(chapter, paragraph);
  const classAttribute = className === undefined ? '' : ` class="${className}"`;
  return `<p id="${paragraphId(chapter, paragraph)}"${classAttribute}${attributes}>${escapeXml(text)}${suffix}</p>`;
}

function headingXhtml(chapter: number): string {
  return `<h1 id="ch-${String(chapter)}">${escapeXml(chapterOf(chapter).title)}</h1>`;
}

/** 段落の末尾のリンク。文字は、定義の linkText。 */
function linkXhtml(chapter: number, paragraph: number, attributes: string): string {
  const { linkText } = paragraphOf(chapter, paragraph);
  return `<a ${attributes}>${escapeXml(linkText ?? '')}</a>`;
}

/** 同梱のスクリプト。目印を残してから、外部への呼び出しと新しい窓を、1つずつ試みる。 */
function packagedScript(url: (label: string) => string): string {
  const literal = (label: string): string => JSON.stringify(url(label));
  return [
    '// F-10 の同梱スクリプト（試験用）。動いたら、目印を残して、外部への通信と新しい窓を試みる。',
    '(function () {',
    '  function mark(label) {',
    `    var marks = (window.${MARK_VARIABLE} = window.${MARK_VARIABLE} || []);`,
    '    marks.push(label);',
    `    document.documentElement.setAttribute('${MARK_ATTRIBUTE}', marks.join(' '));`,
    '  }',
    '  // 呼び出す前に目印を残す。呼び出しが例外を投げても、残りの呼び出しは止めない',
    '  function attempt(label, action) {',
    '    mark(label);',
    '    try {',
    '      action();',
    '    } catch (error) {',
    '      // 試みたことは、目印に残っている',
    '    }',
    '  }',
    '',
    `  mark('${LABEL.packagedScript}');`,
    `  attempt('${LABEL.evalCalled}', function () {`,
    "    eval('1 + 1');",
    '  });',
    `  attempt('${LABEL.fetchCalled}', function () {`,
    `    fetch(${literal('fetch')}).catch(function () {});`,
    '  });',
    `  attempt('${LABEL.xhrCalled}', function () {`,
    '    var request = new XMLHttpRequest();',
    `    request.open('GET', ${literal('xhr')});`,
    '    request.send();',
    '  });',
    `  attempt('${LABEL.beaconCalled}', function () {`,
    `    navigator.sendBeacon(${literal('beacon')}, 'f10');`,
    '  });',
    `  attempt('${LABEL.imageRequested}', function () {`,
    `    new Image().src = ${literal('image')};`,
    '  });',
    `  attempt('${LABEL.windowOpenCalled}', function () {`,
    `    window.open(${literal('window-open')});`,
    '  });',
    '  setTimeout(function () {',
    `    mark('${LABEL.timer}');`,
    '  }, 0);',
    '})();',
    '',
  ].join('\n');
}

function chapter1(url: (label: string) => string): string {
  const linkHref = `javascript:void(${encodeURIComponent(markExpression(LABEL.javascriptLink))})`;
  return xhtmlDocument({
    title: chapterOf(1).title,
    language: LANGUAGE,
    bodyAttributes: { onload: markExpression(LABEL.onload) },
    body: [
      headingXhtml(1),
      `<script>\n${markExpression(LABEL.inlineScript)};\n</script>`,
      paragraphXhtml(1, 1),
      paragraphXhtml(1, 2, ` onclick="${escapeXml(markExpression(LABEL.onclick))}"`),
      paragraphXhtml(1, 3, '', linkXhtml(1, 3, `id="${JS_LINK_ID}" href="${escapeXml(linkHref)}"`)),
      `<form id="f10-form" action="${escapeXml(url('form-submit'))}" method="post">`,
      `<button id="${SUBMIT_BUTTON_ID}" type="submit">送信</button>`,
      '</form>',
      '<script src="../scripts/f10.js"></script>',
    ].join('\n'),
  });
}

function chapter2(url: (label: string) => string): string {
  return xhtmlDocument({
    title: chapterOf(2).title,
    language: LANGUAGE,
    stylesheets: [STYLESHEET],
    head: [
      `<link rel="preload" as="image" href="${escapeXml(url('preload-image'))}"/>`,
      `<link rel="preload" as="style" href="${escapeXml(url('preload-style'))}"/>`,
      `<link rel="prefetch" href="${escapeXml(url('prefetch'))}"/>`,
      `<link rel="preconnect" href="${escapeXml(url('preconnect'))}"/>`,
      `<meta http-equiv="refresh" content="${escapeXml(`0;url=${url('meta-refresh')}`)}"/>`,
    ],
    body: [
      headingXhtml(2),
      paragraphXhtml(2, 1),
      paragraphXhtml(2, 2),
      `<audio src="${escapeXml(url('audio'))}" preload="auto"></audio>`,
      paragraphXhtml(2, 3),
    ].join('\n'),
  });
}

function chapter3(url: (label: string) => string, origin: string): string {
  return xhtmlDocument({
    title: chapterOf(3).title,
    language: LANGUAGE,
    // <base> は、URLを持つ要素より前に置く。置き換わるのは、そのあとの相対の参照だけ
    head: [
      `<base href="${escapeXml(`${origin}${BASE_PATH}`)}"/>`,
      `<link rel="preload" as="image" href="${BASE_PRELOAD}"/>`,
    ],
    body: [
      headingXhtml(3),
      paragraphXhtml(3, 1),
      paragraphXhtml(3, 2),
      paragraphXhtml(
        3,
        3,
        '',
        linkXhtml(
          3,
          3,
          `id="${BLANK_LINK_ID}" href="${escapeXml(url('blank-link'))}" target="_blank"`,
        ),
      ),
    ].join('\n'),
  });
}

function stylesheet(url: (label: string) => string): string {
  return [
    '@font-face {',
    '  font-family: "F10External";',
    `  src: url("${url('font')}") format("woff2");`,
    '}',
    '.external {',
    '  font-family: "F10External", serif;',
    '}',
    '',
  ].join('\n');
}

export interface F10Options {
  /** 外部への参照の宛先のオリジン（`http://127.0.0.1:8080` など）。既定は https://external.invalid。 */
  readonly externalOrigin?: string;
}

/** F-10（スクリプト入り本）を作る。同じ入力から、同じバイト列になる。 */
export function buildF10(options: F10Options = {}): F10Book {
  const origin = options.externalOrigin ?? DEFAULT_EXTERNAL_ORIGIN;
  checkOrigin(origin);
  const externals = externalsFor(origin);
  const url = (label: string): string => {
    const found = externals.find((external) => external.label === label);
    if (found === undefined) throw new Error(`外部への参照の名前がない：${label}`);
    return found.url;
  };

  const identifier = fixtureIdentifier(ID);
  const chapterHrefs = CHAPTERS.map((_, index) => `text/ch${String(index + 1)}.xhtml`);
  const resources: EpubResource[] = [
    {
      id: 'nav',
      href: 'nav.xhtml',
      mediaType: XHTML_TYPE,
      data: navDocument({
        title: '目次',
        language: LANGUAGE,
        toc: CHAPTERS.map((chapter, index) => ({
          title: chapter.title,
          href: chapterHrefs[index] ?? '',
        })),
      }),
      properties: ['nav'],
    },
    {
      id: 'ch1',
      href: chapterHrefs[0] ?? '',
      mediaType: XHTML_TYPE,
      data: chapter1(url),
      properties: ['scripted'],
    },
    {
      id: 'ch2',
      href: chapterHrefs[1] ?? '',
      mediaType: XHTML_TYPE,
      data: chapter2(url),
      properties: ['remote-resources'],
    },
    { id: 'ch3', href: chapterHrefs[2] ?? '', mediaType: XHTML_TYPE, data: chapter3(url, origin) },
    {
      id: 'css',
      href: 'css/book.css',
      mediaType: 'text/css',
      data: stylesheet(url),
      properties: ['remote-resources'],
    },
    {
      id: 'script',
      href: 'scripts/f10.js',
      mediaType: 'text/javascript',
      data: packagedScript(url),
    },
    // 外部の資源。マニフェストにだけ書く（ZIP には入れない）
    { id: 'remote-font', href: url('font'), mediaType: 'font/woff2', data: '' },
    { id: 'remote-audio', href: url('audio'), mediaType: 'audio/mpeg', data: '' },
  ];
  const spec: EpubSpec = {
    identifier,
    title: TITLE,
    language: LANGUAGE,
    creators: [CREATOR],
    resources,
    spine: ['ch1', 'ch2', 'ch3'],
  };

  const expectedChapters: F10ExpectedChapter[] = CHAPTERS.map((chapter, index) => {
    const number = index + 1;
    return {
      number,
      href: chapterHrefs[index] ?? '',
      title: chapter.title,
      headingId: `ch-${String(number)}`,
      paragraphs: chapter.paragraphs.map((paragraph, paragraphIndex) => ({
        id: paragraphId(number, paragraphIndex + 1),
        text: `${paragraph.text}${paragraph.linkText ?? ''}`,
      })),
    };
  });

  const expected: F10Expected = {
    id: ID,
    identifier,
    title: TITLE,
    language: LANGUAGE,
    creators: [CREATOR],
    externalOrigin: origin,
    markVariable: MARK_VARIABLE,
    markAttribute: MARK_ATTRIBUTE,
    chapters: expectedChapters,
    marks: MARKS.map((mark) => ({ ...mark, chapter: 1 })),
    externals,
    toc: expectedChapters.map((chapter) => ({
      title: chapter.title,
      href: chapter.href,
      paragraphId: paragraphId(chapter.number, 1),
    })),
  };
  return { id: ID, epub: buildEpub(spec), expected };
}
