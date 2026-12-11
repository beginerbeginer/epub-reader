import { describe, expect, it } from 'vitest';
import { resolveHref } from '../../src/main/import/href.ts';

// href の解決（詳細設計§9.8.1。M2-08b）。試験計画書§5.27。
// 入力は、OPF の項目の名前（packagePath）と、manifest の href の文字列だけ。ZIP も、ファイルも使わない。
//
// あえてやらなかったこと：
// - URL の実装（new URL）と、結果を比べること。本を開く側（foliate-js）は、本の外へ出る `..` を、根で止めて、本の中の
//   項目として読む。ここは、止めずに、解決できないものにする（§9.8.1）。同じ結果を、期待にしない。
// - 解決した名前が、ZIP の項目にあるかの確かめ。それは、表紙の取り出し（import-cover.test.ts）の仕事。

const OPF = 'OEBPS/content.opf';

describe('resolveHref：解決できる href', () => {
  it.each<[string, string, string, string]>([
    ['OPF と同じフォルダ', OPF, 'cover.jpg', 'OEBPS/cover.jpg'],
    ['下のフォルダ', OPF, 'images/cover.jpg', 'OEBPS/images/cover.jpg'],
    ['OPF が本の直下（同じフォルダ）', 'content.opf', 'cover.jpg', 'cover.jpg'],
    ['OPF が本の直下（下のフォルダ）', 'content.opf', 'images/cover.jpg', 'images/cover.jpg'],
    ['1 つ上のフォルダ', 'OEBPS/text/content.opf', '../images/cover.jpg', 'OEBPS/images/cover.jpg'],
    ['深さちょうどの `..`（本の直下へ）', 'OEBPS/text/content.opf', '../../cover.jpg', 'cover.jpg'],
    ['深さちょうどの `..`（3 段）', 'a/b/c/content.opf', '../../../x.jpg', 'x.jpg'],
    ['`./` で始まる', OPF, './cover.jpg', 'OEBPS/cover.jpg'],
    ['途中の `.`', OPF, 'a/./b.jpg', 'OEBPS/a/b.jpg'],
    ['途中の `..`（戻って、別の名前へ）', OPF, 'a/../b.jpg', 'OEBPS/b.jpg'],
    ['進んで、戻って、また戻る', 'a/b/c/content.opf', '../../x/../y.jpg', 'a/y.jpg'],
    ['3 つの点の名前（`.` でも `..` でもない）', OPF, '.../x.jpg', 'OEBPS/.../x.jpg'],
    ['`..` で始まる名前（`..a`）', OPF, '..a/x.jpg', 'OEBPS/..a/x.jpg'],
    ['`..` で終わる名前（`a..`）', OPF, 'a../x.jpg', 'OEBPS/a../x.jpg'],
    ['`%20` は空白', OPF, 'my%20cover.jpg', 'OEBPS/my cover.jpg'],
    [
      '書き方の空白は、そのまま（`%20` に直さなくても、同じ名前）',
      OPF,
      'my cover.jpg',
      'OEBPS/my cover.jpg',
    ],
    ['UTF-8 の `%` の列（日本語）', OPF, '%E8%A1%A8%E7%B4%99.png', 'OEBPS/表紙.png'],
    ['そのままの日本語', OPF, '表紙.png', 'OEBPS/表紙.png'],
    ['`%41` は `A`', OPF, '%41.jpg', 'OEBPS/A.jpg'],
    ['名前の途中の `:`', OPF, 'images/a:b.jpg', 'OEBPS/images/a:b.jpg'],
    ['数字で始まる `:` は、スキームではない', OPF, '1a:x.jpg', 'OEBPS/1a:x.jpg'],
    ['2 つ目の部分の `:` は、スキームではない', OPF, 'a/http:x.jpg', 'OEBPS/a/http:x.jpg'],
    ['復号のあとの `?`', OPF, 'cover%3F.jpg', 'OEBPS/cover?.jpg'],
    ['復号のあとの `#`', OPF, 'cover%23.jpg', 'OEBPS/cover#.jpg'],
    ['大文字小文字は、そのまま', OPF, 'Cover.JPG', 'OEBPS/Cover.JPG'],
    [
      'Unicode の正規化は、しない（濁点が分かれた形のまま）',
      OPF,
      'か\u3099.png',
      'OEBPS/か\u3099.png',
    ],
    ['`%2e` は `.`（飛ばす）', OPF, '%2e/cover.jpg', 'OEBPS/cover.jpg'],
    ['`%2e%2e` は `..`', OPF, 'a/%2e%2e/b.jpg', 'OEBPS/b.jpg'],
    ['`.%2e` は `..`', OPF, 'a/.%2e/b.jpg', 'OEBPS/b.jpg'],
    ['`%2E.` は `..`（大文字の `%2E`）', OPF, 'a/%2E./b.jpg', 'OEBPS/b.jpg'],
    [
      'OPF のあるフォルダの名前は、復号しない（`%` はそのまま）',
      'A%20B/content.opf',
      'cover.jpg',
      'A%20B/cover.jpg',
    ],
    [
      'OPF のあるフォルダの名前の `%2e` は、`.` として扱わない',
      'a%2eb/content.opf',
      'x.jpg',
      'a%2eb/x.jpg',
    ],
  ])('%s', (_name, packagePath, href, expected) => {
    expect(resolveHref(packagePath, href)).toBe(expected);
  });
});

describe('resolveHref：本の外へ出る（解決できない）', () => {
  it.each<[string, string, string]>([
    ['OPF が本の直下で、`..` が 1 つ', 'content.opf', '../x.jpg'],
    ['深さより `..` が 1 つ多い（1 段）', OPF, '../../x.jpg'],
    ['深さより `..` が 1 つ多い（2 段）', 'a/b/content.opf', '../../../x.jpg'],
    ['`..` だけ（OPF のあるフォルダを出て、何も残らない）', OPF, '..'],
    ['進んで、戻って、さらに 2 つ戻る（深さより 1 つ多い）', OPF, 'a/../../../x.jpg'],
    ['戻る数が、積んだ数と深さの合計より多い', OPF, 'a/b/../../../../x.jpg'],
    ['`%2e%2e` で出る', OPF, '%2e%2e/%2e%2e/x.jpg'],
    ['`.%2e` で出る', OPF, '.%2e/.%2e/x.jpg'],
    ['`%2E.` と `%2e%2E` で出る', OPF, '%2E./%2e%2E/x.jpg'],
  ])('%s', (_name, packagePath, href) => {
    expect(resolveHref(packagePath, href)).toBeNull();
  });

  it('深さちょうどまでは解決でき、1 つ多いと解決できない（境目）', () => {
    expect(resolveHref('a/b/content.opf', '../../x.jpg')).toBe('x.jpg');
    expect(resolveHref('a/b/content.opf', '../../../x.jpg')).toBeNull();
  });

  it('進んで戻った数は、深さに数えない（正味の `..` が、深さちょうどなら、解決できる）', () => {
    expect(resolveHref(OPF, 'a/../../x.jpg')).toBe('x.jpg');
    expect(resolveHref(OPF, 'a/b/../../../x.jpg')).toBe('x.jpg');
    expect(resolveHref(OPF, 'a/../../../x.jpg')).toBeNull();
  });
});

describe('resolveHref：手順の 1〜9 を、1 つずつ', () => {
  it('1. 空の href', () => {
    expect(resolveHref(OPF, '')).toBeNull();
  });

  it.each<[string, string]>([
    ['NUL', 'a\u0000b.jpg'],
    ['改行', 'a\nb.jpg'],
    ['復帰', 'a\rb.jpg'],
    ['タブ', 'a\tb.jpg'],
    ['U+001F', 'a\u001fb.jpg'],
    ['U+007F', 'a\u007fb.jpg'],
    ['先頭の制御文字', '\u0001cover.jpg'],
    ['末尾の制御文字', 'cover.jpg\u0001'],
  ])('2. 制御文字：%s', (_name, href) => {
    expect(resolveHref(OPF, href)).toBeNull();
  });

  it.each<[string, string]>([
    ['途中の `\\`', 'a\\b.jpg'],
    ['先頭の `\\`', '\\cover.jpg'],
    ['問い合わせの `?`', 'cover.jpg?x=1'],
    ['先頭の `?`', '?cover.jpg'],
    ['`?` だけ', '?'],
    ['断片の `#`', 'cover.jpg#frag'],
    ['先頭の `#`', '#cover.jpg'],
    ['`#` だけ', '#'],
  ])('2. 使えない文字：%s', (_name, href) => {
    expect(resolveHref(OPF, href)).toBeNull();
  });

  it.each<[string, string]>([
    ['http', 'http://example.com/c.jpg'],
    ['https（`//` なし）', 'https:cover.jpg'],
    ['大文字のスキーム', 'HTTP://example.com/c.jpg'],
    ['data', 'data:image/png;base64,AAAA'],
    ['file', 'file:///etc/passwd'],
    ['urn', 'urn:uuid:1'],
    ['javascript', 'javascript:alert(1)'],
    ['mailto', 'mailto:a@example.com'],
    ['ドライブ名（`C:`）', 'C:/x.jpg'],
    ['記号を含むスキーム（`a+b.c-d:`）', 'a+b.c-d:x'],
    ['1 文字のスキーム', 'a:b'],
    ['数字を含むスキーム', 'a1:b'],
    ['`+` と数字が続くスキーム', 'x+1:y'],
  ])('3. スキームで始まる：%s', (_name, href) => {
    expect(resolveHref(OPF, href)).toBeNull();
  });

  it.each<[string, string]>([
    ['絶対パス', '/cover.jpg'],
    ['絶対パス（下のフォルダ）', '/OEBPS/cover.jpg'],
    ['`//` で始まる（スキームなしの URL）', '//example.com/x.jpg'],
    ['`/` だけ', '/'],
  ])('4. `/` で始まる：%s', (_name, href) => {
    expect(resolveHref(OPF, href)).toBeNull();
  });

  it.each<[string, string]>([
    ['先頭が `/`', '/OEBPS/content.opf'],
    ['先頭が `/` で、OPF が、その直下', '/content.opf'],
    ['空の部分', 'OEBPS//content.opf'],
    ['先頭が `./`', './content.opf'],
    ['途中の `.`', 'a/./b/content.opf'],
    ['途中の `..`', 'a/../b/content.opf'],
    ['先頭の `..`', '../content.opf'],
    ['`.` のフォルダ', './x/content.opf'],
  ])('5. OPF のあるフォルダの名前に、空・`.`・`..` がある：%s', (_name, packagePath) => {
    expect(resolveHref(packagePath, 'cover.jpg')).toBeNull();
  });

  it.each<[string, string]>([
    ['`%` だけ', '%'],
    ['16 進でない', '%ZZ.jpg'],
    ['桁が足りない', 'a%2'],
    ['末尾が不完全', 'a%'],
    ['UTF-8 として不完全（先頭だけ）', '%E3%81'],
    ['UTF-8 として不完全（後続のバイトだけ）', '%81.jpg'],
    ['UTF-8 として不完全（途中で切れた `%`）', '%E3%81%'],
    ['UTF-8 として、長すぎる符号化（`/` の `%C0%AF`）', '%C0%AF.jpg'],
  ])('6. 復号できない：%s', (_name, href) => {
    expect(resolveHref(OPF, href)).toBeNull();
  });

  it.each<[string, string]>([
    ['`%2F`（`/` になる）', '%2F'],
    ['途中の `%2F`', 'a%2Fb.jpg'],
    ['小文字の `%2f`', 'a%2fb.jpg'],
    ['`%5C`（`\\` になる）', 'a%5Cb.jpg'],
    ['小文字の `%5c`', 'a%5cb.jpg'],
    ['`%00`（NUL になる）', 'a%00b.jpg'],
    ['`%0A`（改行になる）', 'a%0Ab.jpg'],
    ['小文字の `%0a`', 'a%0ab.jpg'],
    ['`%7F`（U+007F になる）', 'a%7Fb.jpg'],
    ['`%09`（タブになる）', 'a%09b.jpg'],
  ])('7. 復号すると、区切り・制御文字になる：%s', (_name, href) => {
    expect(resolveHref(OPF, href)).toBeNull();
  });

  it.each<[string, string]>([
    ['途中の空の部分', 'a//b.jpg'],
    ['末尾の `/`', 'a/'],
    ['末尾の `/`（2 段）', 'a/b/'],
    ['`./` の次の空', './/b.jpg'],
    ['`./` だけ（末尾の `/`）', './'],
    ['`../` だけ（末尾の `/`）', '../'],
  ])('7. 空の部分：%s', (_name, href) => {
    expect(resolveHref(OPF, href)).toBeNull();
  });

  it.each<[string, string]>([
    ['`.` だけ', '.'],
    ['`..` だけ', '..'],
    ['進んで、戻る', 'a/..'],
    ['進んで、`.`（フォルダを指す）', 'a/.'],
    ['進んで、進んで、戻る（フォルダを指す）', 'a/b/..'],
    ['戻って、進んで、戻る（OPF のあるフォルダに、戻る）', '../OEBPS/x/..'],
    ['`.%2e`（`..` になる）', '.%2e'],
    ['`%2e`（`.` になる）', '%2e'],
    ['`%2e%2e`（`..` になる）', 'a/%2e%2e'],
    ['`%2E.`（`..` になる）で終わる', 'a/b/%2E.'],
  ])('8. 最後の部分が `.`・`..`（フォルダを指す）：%s', (_name, href) => {
    expect(resolveHref(OPF, href)).toBeNull();
  });

  it('8. 最後の部分が名前なら、その前に `.`・`..` が続いても、解決できる', () => {
    expect(resolveHref(OPF, './x.jpg')).toBe('OEBPS/x.jpg');
    expect(resolveHref(OPF, 'a/../x.jpg')).toBe('OEBPS/x.jpg');
    expect(resolveHref('a/b/content.opf', '../../x.jpg')).toBe('x.jpg');
  });
});

describe('resolveHref：長い入力', () => {
  it('部分が 20 万個ある href でも、終わる（部分の数に比例する時間）', () => {
    const count = 200_000;
    const href = `${'a/'.repeat(count)}x.jpg`;
    expect(resolveHref(OPF, href)).toBe(`OEBPS/${'a/'.repeat(count)}x.jpg`);
  });

  it('10 万個進んで、10 万個戻っても、終わる', () => {
    const count = 100_000;
    const href = `${'a/'.repeat(count)}${'../'.repeat(count)}x.jpg`;
    expect(resolveHref(OPF, href)).toBe('OEBPS/x.jpg');
  });

  it('スキームの形で始まる、長い名前（コロンがない）は、解決できる', () => {
    const name = `${'a'.repeat(100_000)}.jpg`;
    expect(resolveHref(OPF, name)).toBe(`OEBPS/${name}`);
  });

  it('長い名前のあとに `:` があれば、スキームとして断る', () => {
    expect(resolveHref(OPF, `${'a'.repeat(100_000)}:x`)).toBeNull();
  });
});
