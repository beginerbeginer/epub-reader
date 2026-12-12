import type { ResponseHeaders } from './types.ts';

/** CSP のヘッダの名前。 */
export const CSP_HEADER_NAME = 'Content-Security-Policy';

/**
 * アプリの文書（画面と本文）に付ける CSP（詳細設計§7.2）。1つ緩めると、本文のスクリプトが動く道が増える（CLAUDE.md 6）。
 *
 * `style-src` の `'unsafe-inline'` は、foliate-js が差し込む `<style>` と、本のインラインのスタイルに要る（SP-05 ⑨で、
 * いまは外せないと確かめた）。`blob:` は、本の CSS を読み込む道。foliate-js が、本の CSS を `blob:` の URL の `<link>` にするので、
 * 無いと本の CSS が止まる（SP-05 ⑤。M1-05f、#85。利用者に確かめて足した）。
 *
 * あえてやらなかったこと：`blob:` を、`style-src` 以外（特に `script-src`）へ足すこと。本の CSS を `<style>` に埋め込んで、
 * `blob:` を足さずに済ませること（変換が大きい。`'unsafe-inline'` が元からあるので、`blob:` を足しても、本が使える書式の力は
 * 増えない）。
 */
export const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' blob:",
  "img-src 'self' blob: data: app:",
  "font-src 'self' blob: data: app:",
  "connect-src 'self' app: blob:",
  "media-src 'none'",
  "object-src 'none'",
  "frame-src 'self' blob:",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/**
 * 応答のヘッダに、アプリの CSP を付けた、新しい表を返す。
 * 応答がすでに持つ CSP は、名前の大文字小文字を問わず、取り除いてから付ける（2つ並ぶと、両方が守られ、厳しいほうが勝つが、
 * 緩いものが混じっていること自体を、残さない）。Report-Only は、強制しない別のヘッダなので、残す。
 *
 * あえてやらなかったこと：渡された表を、書き換えること。呼び出し元（Electron）の持つ表を、こちらで直接変えない。
 * 値の配列も、写して返す。
 */
export function withAppCsp(
  headers: Readonly<Record<string, readonly string[]>> | undefined,
): ResponseHeaders {
  const kept = Object.entries(headers ?? {})
    .filter(([name]) => name.toLowerCase() !== CSP_HEADER_NAME.toLowerCase())
    .map(([name, values]): [string, string[]] => [name, [...values]]);
  // Object.fromEntries は、`__proto__` という名前のヘッダがあっても、自分のプロパティとして作る（代入だと、原型が書き換わる）
  return Object.fromEntries([...kept, [CSP_HEADER_NAME, [APP_CSP]]]);
}
