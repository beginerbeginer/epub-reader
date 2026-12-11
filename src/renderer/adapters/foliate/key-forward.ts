// 本の文書（iframe）で押されたキーを、入れ物（ホストの文書の中の要素）へ転送する（M3-10e。詳細設計§5.4「本の中で押されたキー」）。
//
// 本の文書にフォーカスがあるとき（本文をクリック・選択したあと）、`keydown` は、本の文書の中で終わり、ホストの文書へは届かない。
// そのままでは、本文を読んでいる間、キー操作（M3-10b）が止まる。ここは、本の文書の `keydown` を、同じ内容のイベントとして、
// 入れ物へ送り直す。入れ物は、ホストの文書の中にあるので、イベントは、バブリングで、ホストの `document` まで届く。
//
// あえてやらなかったこと：
// - キーの意味を決めること。頁をめくるか・何もしないかは、規則（domain/reader-keys.ts）と、受ける側（ui/reader-keys.ts）が決める。
//   ここは、届けるだけ。
// - `keyup`・`keypress` の転送。受ける側は `keydown` だけを使う。
// - `keyCode`・`which` を写すこと。廃止の予定の項目で、受ける側は `key` を使う。
// - 転送先を、入れ物でなく `document` にすること。入れ物が画面に無いとき（蔵書の画面）に、キーが、画面の外へ漏れる。入れ物が
//   文書に入っていなければ、キーが届かないのが正しい。
// - 本の中のボタン・リンクで押されたキーを、止めること。本の中のボタンは、スクリプトが動かず（CSP。SP-05）、押しても何も
//   起きない。リンクの `Enter` は、規則が使わないキー。
// - 本の中の入力欄の判定を、`instanceof` で書くこと。本の文書の要素は、別の世界（iframe）で作られたもので、ホストの
//   `HTMLElement` の実体ではない。形（`tagName`・`isContentEditable`）で見る。

/** 文字を打つ場所になる、要素の名前（小文字）。`contenteditable` は、別に見る。 */
const TYPING_TAGS: ReadonlySet<string> = new Set(['input', 'textarea', 'select']);

/**
 * `target` が、本の文書の中の、文字を打つ場所（入力欄）か。UI設計書§6.3「入力欄にフォーカスがある間は、文字入力を優先する」を、
 * 本の中の入力欄にも当てる。転送すると、受け側から見える `target` が入れ物になり、入力欄だと分からなくなるので、送る前に見分ける。
 */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (target === null || !('tagName' in target) || typeof target.tagName !== 'string') return false;
  if (TYPING_TAGS.has(target.tagName.toLowerCase())) return true;
  return 'isContentEditable' in target && target.isContentEditable === true;
}

/**
 * 本の文書の `keydown`（`original`）を、`host` へ転送する。入力欄で押されたキーは、転送しない。
 * 転送先で `preventDefault()` されたときは、元のイベントにも `preventDefault()` を呼ぶ（`Space` で、本の文書が、自分で
 * スクロールしない）。止められなかったときは、元のイベントに触らない。
 * 変換中（`isComposing`）のキーも、そのまま転送する。捨てるかは、受ける側が決める。
 */
export function forwardKeydown(original: KeyboardEvent, host: EventTarget): void {
  if (isTypingTarget(original.target)) return;
  const copy = new KeyboardEvent('keydown', {
    key: original.key,
    code: original.code,
    location: original.location,
    repeat: original.repeat,
    isComposing: original.isComposing,
    shiftKey: original.shiftKey,
    ctrlKey: original.ctrlKey,
    altKey: original.altKey,
    metaKey: original.metaKey,
    bubbles: true,
    cancelable: true,
  });
  host.dispatchEvent(copy);
  if (copy.defaultPrevented) original.preventDefault();
}
