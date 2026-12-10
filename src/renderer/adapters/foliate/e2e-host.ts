import '../../../../vendor/foliate-js/view.js';
import { Overlayer } from '../../../../vendor/foliate-js/overlayer.js';

// 試験用ビルドだけの、確認用のページ（詳細設計§7.1「試験用ビルド」の「確認用のページ」の行）。
// `app://ui/adapters/foliate/e2e-host.html?book=<bookId>` を開くと、`app://book/<bookId>` から本を取り、foliate-js の
// <foliate-view> で開く。実Electronの試験が、実際のアプリと同じ app プロトコル・CSP・本文の iframe（blob: の URL）で、
// 本が表示されることを確かめるための足場。アダプタ（M3-06）ができたら、実際の画面を使う試験に置き換えて、このページは消す。
//
// 状態は、`#status` の `data-state`（loading → ready か error）に出す。試験は、これを待つ。失敗の理由は、`#status` の文字に出す。
// 開いた view は、`globalThis.e2eHost.view` に置く。試験は、これで本の中を移動する。注釈の描画の関数の入れ物（`Overlayer`）も、
// 同じ `e2eHost` に置く。試験が、`draw-annotation` の受け手の中で、`Overlayer.highlight` を使う。
//
// URL に `csp=<方針>` があれば、本を開く前に、その方針を、`<meta http-equiv="Content-Security-Policy">` として足す。
// 製品の CSP（応答のヘッダ）に、さらに厳しい方針を重ねるための、試験だけの口。方針は、重ねるほど狭まる（すべてを満たす
// ものだけが許される）ので、ゆるめることはできない。`unsafe-inline` を外すと何が起きるか（SP-05 ⑨）を、製品の設定に触れずに調べる。
//
// あえてやらなかったこと：
// - 製品の CSP（src/main/security/csp.ts）を、試験のたびに差し替えること。製品の設定に触れ、CLAUDE.md 6 に反する。
//   ここで足すのは、狭める方針だけで、製品の応答のヘッダは、そのまま。
// - `csp=` の値の検査。試験が渡す、狭める方針だけが入る。使えない値は、ブラウザが、コンソールに報告する。
//   ゆるめる向きの値を断る意味もない（重ねても、広がらない）。
// - 実際の画面（React）と、ポート（ReaderEngine）を通すこと。それは M3-06 の仕事。ここは、foliate-js を直接使う、最小の足場。
// - 本番のビルドに入れること。入力に足すのは、試験用ビルドのときだけ（electron.vite.config.ts）。
// - 開く前の本の検査（EPUB かどうか、大きさ）。試験が置く本は、試験データだけ。取り込みの検査は、M2-08 の仕事。
// - 本文の先頭への移動（`init` の `showTextStart`）と、前回の位置（`lastLocation`）。F-03・F-09 は、最初の章の先頭が本文の
//   先頭なので、渡しても表示が変わらず、試験で見分けられない（ミューテーション解析で確かめた）。必要な本が出たら足す。
// - `File` の種類（`type`）を渡すこと。foliate-js は、ZIP かどうかを先頭のバイトで見分け、EPUB の判定に種類を使わない。
//   名前（`book.epub`）は、名前で漫画の本（.cbz）や FictionBook（.fb2.zip）に振り分ける判定に当たらないために付ける。

/** foliate-js の <foliate-view> のうち、このページが使う部分。foliate-js は、型を持たない。 */
interface FoliateViewElement extends HTMLElement {
  open(book: File): Promise<void>;
  init(options: Record<string, never>): Promise<void>;
}

function requiredElement(id: string): HTMLElement {
  const element = document.getElementById(id);
  if (element === null) throw new Error(`#${id} が、ページにない`);
  return element;
}

const status = requiredElement('status');

function showState(state: 'ready' | 'error', text: string): void {
  status.dataset.state = state;
  status.textContent = text;
}

/** `csp=` に指定された方針を、`<meta http-equiv="Content-Security-Policy">` として足す。指定がなければ、何もしない。 */
function addNarrowingPolicy(parameters: URLSearchParams): void {
  const policy = parameters.get('csp');
  if (policy === null) return;
  const meta = document.createElement('meta');
  meta.httpEquiv = 'Content-Security-Policy';
  meta.content = policy;
  document.head.append(meta);
}

async function openBook(): Promise<void> {
  const parameters = new URLSearchParams(location.search);
  const bookId = parameters.get('book');
  if (bookId === null) throw new Error('URL に book=<bookId> がない');
  // 本を取り、開くより前に足す（本文の iframe は、開くときに作られ、そのときの方針を引き継ぐ）
  addNarrowingPolicy(parameters);
  const response = await fetch(`app://book/${bookId}`);
  if (!response.ok) throw new Error(`本の取得に失敗した（${String(response.status)}）`);
  const book = new File([await response.blob()], 'book.epub');

  const view = document.createElement('foliate-view') as FoliateViewElement;
  requiredElement('book').append(view);
  // 本を開いている途中でも、試験が view を取れるように、開く前に置く
  Object.assign(globalThis, { e2eHost: { view, Overlayer } });
  await view.open(book);
  await view.init({});
}

openBook().then(
  () => {
    showState('ready', '読み込み済み');
  },
  (error: unknown) => {
    showState('error', error instanceof Error ? error.message : String(error));
  },
);
