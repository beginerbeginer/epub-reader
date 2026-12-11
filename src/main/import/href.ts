// OPF からの相対の `href` を、ZIP の項目の名前にする（詳細設計§9.8.1。M2-08b）。
//
// 返す名前は、ZIP の項目と完全一致で探す（§9.5）。ファイルの道には、使わない。
// 解決できない書き方（本の外へ出る・URL・絶対パス・制御文字・フォルダを指す書き方など）は、すべて `null`。
// 呼ぶ側（表紙の取り出し）は、`null` を「表紙なし」として扱い、取り込みは続ける。
//
// あえてやらなかったこと：
// - 本の外へ出る `..` を、根で止めて、本の中として扱うこと（`new URL` の動き）。本を開く側（foliate-js）は、そうして
//   本の中の別の項目を読む。取り込みの表紙は、本の外を指す書き方を、本の中の項目に読み替えず、「表紙なし」に倒す。
// - `/` で始まる `href`（絶対パス）を、本の根からの道として解決すること。EPUB の `href` ではない。
// - `?`・`#` を取り除いて解決すること。manifest の項目の `href` に、問い合わせも断片も、書かない。
// - 前後の空白を取る、`\` を `/` に読み替える、不正な `%` の並びをそのまま使うこと。ある書き方を別の書き方に直すと、
//   解決した名前が、人が読む名前と食い違う余地ができる。
// - 大文字小文字を無視する、Unicode を正規化（NFC・NFD）すること。ZIP の項目は、完全一致で探す。
// - `path.posix.normalize`・`path.resolve`・`new URL` に任せること。ZIP の項目の名前は、ファイルの道でも URL でもない。
//   `path` は `..` を根で止め、`URL` は `%2e%2e` や `\` の読み方が、ここの決まりと食い違う。

/** 英字で始まり、英数字・`+`・`-`・`.` が続いて、`:` がある（`http:`・`data:`・`C:`。RFC 3986 §3.1）。 */
const URL_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
/** 名前に書けない文字（`?` は問い合わせ、`#` は断片、`\` は区切りの別の書き方）。復号のあとの `?`・`#` は、許す。 */
const FORBIDDEN_CHARACTERS = /[\\?#]/;
/** 制御文字は U+0000〜U+001F と U+007F（`\p{Cc}` は、U+0080〜U+009F も含み、決まりより広い）。 */
const LAST_C0_CONTROL = 0x1f;
const DELETE_CONTROL = 0x7f;

function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code <= LAST_C0_CONTROL || code === DELETE_CONTROL) {
      return true;
    }
  }
  return false;
}

/** OPF のあるフォルダの部分。本の直下なら空。空・`.`・`..` の部分があれば（決められないので）`null`。 */
function folderPartsOf(packagePath: string): string[] | null {
  const slash = packagePath.lastIndexOf('/');
  if (slash < 0) {
    return [];
  }
  const parts = packagePath.slice(0, slash).split('/');
  return parts.some((part) => part === '' || part === '.' || part === '..') ? null : parts;
}

/** `%` の列を復号する。復号できなければ（`%` のあとが 16 進 2 桁でない、UTF-8 として正しくない）`null`。 */
function decodePart(part: string): string | null {
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
}

/** OPF からの相対の `href` を、ZIP の項目の名前にする。解決できなければ `null`。 */
export function resolveHref(packagePath: string, href: string): string | null {
  if (href === '' || hasControlCharacter(href) || FORBIDDEN_CHARACTERS.test(href)) {
    return null;
  }
  if (URL_SCHEME.test(href) || href.startsWith('/')) {
    return null;
  }
  const stack = folderPartsOf(packagePath);
  if (stack === null) {
    return null;
  }

  let lastIsName = false;
  for (const encoded of href.split('/')) {
    const part = decodePart(encoded);
    // 復号のあとの `/`・`\`・制御文字（`%2F`・`%5C`・`%00`）は、区切りや制御として、働かせない
    if (part === null || part === '' || part.includes('/') || part.includes('\\')) {
      return null;
    }
    if (hasControlCharacter(part)) {
      return null;
    }
    lastIsName = part !== '.' && part !== '..';
    if (part === '..') {
      // 外すものがなければ、OPF のあるフォルダを越えて、本の外へ出る
      if (stack.pop() === undefined) {
        return null;
      }
    } else if (part !== '.') {
      stack.push(part);
    }
  }
  // 最後の部分が `.`・`..` なら、フォルダを指す書き方で、ファイルの名前にならない。名前なら、積んだ最後は、その名前
  return lastIsName ? stack.join('/') : null;
}
