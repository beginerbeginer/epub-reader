import { readFile } from 'node:fs/promises';
import { type CDPSession, expect, type Page, type TestInfo } from '@playwright/test';
import { repositoryRoot } from '../../engine/support/sp02-common.ts';

// 画像比較（`*.vrt.spec.ts`）が、試験用に同梱したフォントを強制するための足場（UI設計書§9.2、テスト計画書§5.8）。
// フォントは、`tests/fixtures/fonts/`（作り方は、そこの README.md）。
//
// あえてやらなかったこと：
// - フォント名を、試験専用の別名にすること。アプリの CSS と、エンジンへ渡す値（`tokens.css` の `--font-body-*`）を、
//   試験のために書き換えることになる。アプリが使う名前（`"Hiragino Sans"`・`"Hiragino Mincho ProN"`）の `FontFace` を、
//   同梱のフォントで作れば、アプリは、そのままで、同梱のフォントを使う。
// - フォントを URL から読み込む形（`page.route` で配る）にすること。本文の最初の組版が、読み込みと競争し、頁の
//   分け方（と、進捗の値）が、ぶれる。バイト列から作った `FontFace` は、作った時点で使える。
// - `page.goto` のあとで、差し込むこと。本文の iframe は、そのあとで作られるので、間に合わない。
//   `addInitScript` は、文書が作られる時点で、すべてのフレームに効く。
// - 画像が OS によって変わらないことを、画像の差分だけで見ること。同梱のフォントに無い字は、OS のフォントに落ちる
//   ので、基準画像が、OS の版に縛られる。描画に使った書体を Chromium に聞いて、画像の前に確かめる。

/** 同梱のフォント。`family` は、アプリが使う名前。`internal` は、フォント自身の書体名（描画に使った書体を確かめるときの名前）。 */
const FONTS = {
  gothic: {
    family: 'Hiragino Sans',
    file: 'NotoSansJP-Regular.subset.woff2',
    internal: 'Noto Sans JP',
  },
  mincho: {
    family: 'Hiragino Mincho ProN',
    file: 'NotoSerifJP-Regular.subset.woff2',
    internal: 'Noto Serif JP',
  },
} as const;

/**
 * ホストの UI の書体。`tokens.css` の `--font-ui` は、先頭に `-apple-system`（OS の UI フォント）を置く。
 * 同梱のフォントに置き換えられないので、変数ごと上書きする（`!important` で、`tokens.css` に勝つ）。
 */
const HOST_CSS = `:root { --font-ui: "${FONTS.gothic.family}", sans-serif !important; }`;

/**
 * 本文の iframe の書体。書籍が書体を指定しないとき（設定の「本の指定」）は、OS の既定の書体が出る。それを、
 * 明朝にする。書籍の CSS が `body` などに書体を指定していれば、そちらが勝つ（`html` に書くため）。
 */
const BOOK_CSS = `html { font-family: "${FONTS.mincho.family}", serif; }`;

interface InstallArguments {
  faces: { family: string; base64: string }[];
  hostCss: string;
  bookCss: string;
}

/**
 * ブラウザの中で、文書が作られた時点で動く（`page.addInitScript` に渡す。外側の変数は使えない。引数だけ）。
 * 空の文書（`about:blank`）には入れない。本文は、そのあと、`blob:` の文書として作り直される。
 */
function installTestFonts(args: InstallArguments): void {
  if (location.href === 'about:blank') return;
  for (const { family, base64 } of args.faces) {
    const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
    document.fonts.add(new FontFace(family, bytes, { weight: '400', style: 'normal' }));
  }
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(window === window.top ? args.hostCss : args.bookCss);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

/**
 * 試験用フォントを、すべてのフレームに差し込む。`page.goto`（`bootReaderApp` など）の前に呼ぶ。
 * 同梱のフォントを読むので、`testInfo` から、リポジトリの場所を求める。
 */
export async function forceTestFonts(page: Page, testInfo: TestInfo): Promise<void> {
  const directory = `${repositoryRoot(testInfo)}/tests/fixtures/fonts`;
  const faces = await Promise.all(
    Object.values(FONTS).map(async (font) => ({
      family: font.family,
      base64: (await readFile(`${directory}/${font.file}`)).toString('base64'),
    })),
  );
  await page.addInitScript(installTestFonts, {
    faces,
    hostCss: HOST_CSS,
    bookCss: BOOK_CSS,
  });
}

/** CDP の DOM のノード（この部品が使う分だけ）。 */
interface DomNode {
  nodeId: number;
  documentURL?: string | undefined;
  children?: DomNode[] | undefined;
  shadowRoots?: DomNode[] | undefined;
  contentDocument?: DomNode | undefined;
}

/** 木の中から、本文の iframe の文書（`blob:` の URL）を探す。シャドウルートの中も探す。 */
function findBookDocument(node: DomNode): DomNode | undefined {
  const own = node.contentDocument;
  if (own?.documentURL?.startsWith('blob:') === true) return own;
  const next = [
    ...(node.children ?? []),
    ...(node.shadowRoots ?? []),
    ...(own === undefined ? [] : [own]),
  ];
  for (const child of next) {
    const found = findBookDocument(child);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * `scope`（文書）の中の `selector` に当たる要素と、その中のすべての要素について、字を描くのに使った書体を聞いて、書体の
 * 名前を集める。OS のフォント（同梱でないもの）には、「（OS）」を付ける。
 *
 * あえてやらなかったこと：入れ物の要素を1つ聞くこと。Chromium は、聞いた要素から2段下までの字しか答えず、画面の入れ物
 * （深い入れ子）を聞くと、空で返る。字を持つ要素を、すべて聞く（空で返る＝字が無い、と見分けるため、集めた結果が
 * 空のときは、呼ぶ側の比較が落ちる）。
 */
async function renderedFamilies(
  cdp: CDPSession,
  scope: number,
  selector: string,
): Promise<string[]> {
  const { nodeId: rootId } = await cdp.send('DOM.querySelector', { nodeId: scope, selector });
  if (rootId === 0) throw new Error(`${selector} が見つからない`);
  const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: rootId, selector: '*' });
  const families = new Set<string>();
  for (const nodeId of [rootId, ...nodeIds]) {
    const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
    for (const font of fonts) {
      families.add(font.isCustomFont ? font.familyName : `${font.familyName}（OS）`);
    }
  }
  return [...families].sort();
}

/** DOM と CSS の CDP のセッションを開き、文書の根を渡して、`use` を動かす。終わったら（失敗しても）セッションを閉じる。 */
async function withDocument<T>(
  page: Page,
  use: (cdp: CDPSession, root: DomNode) => Promise<T>,
): Promise<T> {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    return await use(cdp, root);
  } finally {
    await cdp.detach();
  }
}

/**
 * 画面の字が、同梱のフォントだけで描かれていることを、Chromium に聞いて確かめる（`CSS.getPlatformFontsForNode`）。
 * 見るのは、アプリの画面（`appTestId` の入れ物）の字がすべて同梱のゴシックで、本文の字がすべて同梱の明朝であること。
 * 同梱に無い字が OS のフォントに落ちたり、強制が効いていなかったりすると、書体の名前を添えて、落ちる。
 * 本が開いていて、本文の iframe があるときに呼ぶ。本が開いていない画面（蔵書の画面）は、
 * `expectOnlyTestHostFonts` を呼ぶ。
 */
export async function expectOnlyTestFonts(page: Page, appTestId: string): Promise<void> {
  await withDocument(page, async (cdp, root) => {
    const book = findBookDocument(root);
    if (book === undefined) throw new Error('本文の iframe の文書が見つからない');

    expect(
      await renderedFamilies(cdp, root.nodeId, `[data-testid="${appTestId}"]`),
      'アプリの画面の字を描いた書体',
    ).toStrictEqual([FONTS.gothic.internal]);
    expect(await renderedFamilies(cdp, book.nodeId, 'html'), '本文の字を描いた書体').toStrictEqual([
      FONTS.mincho.internal,
    ]);
  });
}

/**
 * 本が開いていない画面（蔵書の画面）の字が、同梱のゴシックだけで描かれていることを、Chromium に聞いて確かめる。
 * 本文の iframe を探さない（無い）ほかは、`expectOnlyTestFonts` と同じ。
 *
 * あえてやらなかったこと：`expectOnlyTestFonts` に、「本文の iframe が無ければ、本文は確かめない」という分岐を足すこと。
 * 本が開いているはずの試験で、本文が出ていなくても、通ってしまう。呼ぶ側が、どちらを確かめるつもりかを、関数の名前で
 * 選ぶ。
 */
export async function expectOnlyTestHostFonts(page: Page, appTestId: string): Promise<void> {
  await withDocument(page, async (cdp, root) => {
    expect(
      await renderedFamilies(cdp, root.nodeId, `[data-testid="${appTestId}"]`),
      'アプリの画面の字を描いた書体',
    ).toStrictEqual([FONTS.gothic.internal]);
  });
}
