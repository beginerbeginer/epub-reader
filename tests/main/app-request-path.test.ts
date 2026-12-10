import { describe, expect, it } from 'vitest';
import { parseAppRequestUrl } from '../../src/main/protocol/request-path.ts';
import { APP_UI_ENTRY_URL } from '../../src/shared/constants.ts';

// app: の要求のURLから、何を返すかを決める判定（詳細設計§7.3 の 2〜5）。ファイルには触れない。
// ここは例で確かめる。「どんな文字列でも、外へ出る名前の並びにならない」は、PT（tests/unit/app-path.prop.test.ts）が確かめる。
//
// 期待値は、Node の new URL() の実際の動きに合わせてある：
//  - パスの `.`・`..`（`%2e` の形も）の区切りは、解析のときに消える（`app://ui/%2e%2e/x` は `/x` になる）。
//  - `%2f`（斜線）や `%5c`（円記号）は、解析では区切りにならず、そのまま残る。デコードして初めて区切りや `..` になる。

const BOOK_ID = 'a'.repeat(64);
const OTHER_BOOK_ID = '0123456789abcdef'.repeat(4);

describe('ui（アプリの画面のファイル）', () => {
  it.each([
    ['app://ui/index.html', ['index.html']],
    ['app://ui/assets/index-3f9a.js', ['assets', 'index-3f9a.js']],
    ['app://ui/a/b/c/d.css', ['a', 'b', 'c', 'd.css']],
  ])('%s → 区切りごとの名前の並び', (url, segments) => {
    expect(parseAppRequestUrl(url)).toStrictEqual({ kind: 'ui', segments });
  });

  it('ウインドウが最初に開く URL（APP_UI_ENTRY_URL）は、画面の index.html として受け付けられる', () => {
    expect(parseAppRequestUrl(APP_UI_ENTRY_URL)).toStrictEqual({
      kind: 'ui',
      segments: ['index.html'],
    });
  });

  it('クエリ文字列とフラグメントは見ない', () => {
    expect(parseAppRequestUrl('app://ui/index.html?v=1#top')).toStrictEqual({
      kind: 'ui',
      segments: ['index.html'],
    });
  });

  it('パーセントエンコードは、1回だけデコードする', () => {
    expect(parseAppRequestUrl('app://ui/a%20b.js')).toStrictEqual({
      kind: 'ui',
      segments: ['a b.js'],
    });
    expect(parseAppRequestUrl('app://ui/%E3%81%82.png')).toStrictEqual({
      kind: 'ui',
      segments: ['あ.png'],
    });
    // 2回デコードすると `..` になる形は、1回では、`%2e%2e` という名前のままになる（外へ出ない）
    expect(parseAppRequestUrl('app://ui/%252e%252e/x')).toStrictEqual({
      kind: 'ui',
      segments: ['%2e%2e', 'x'],
    });
  });

  it('デコードして現れた斜線は、区切りになる', () => {
    expect(parseAppRequestUrl('app://ui/a%2Fb.js')).toStrictEqual({
      kind: 'ui',
      segments: ['a', 'b.js'],
    });
  });

  it('URL の解析が消す `.`・`..` は、外へ出す要求にならない（ルートの上へは上がれない）', () => {
    expect(parseAppRequestUrl('app://ui/../x')).toStrictEqual({ kind: 'ui', segments: ['x'] });
    expect(parseAppRequestUrl('app://ui/%2e%2e/x')).toStrictEqual({ kind: 'ui', segments: ['x'] });
    expect(parseAppRequestUrl('app://ui/a/./b')).toStrictEqual({
      kind: 'ui',
      segments: ['a', 'b'],
    });
    expect(parseAppRequestUrl('app://ui/a/.%2e/b')).toStrictEqual({ kind: 'ui', segments: ['b'] });
  });

  it('ルート自身（区切りが0個）は、ファイルではないので 404', () => {
    expect(parseAppRequestUrl('app://ui/')).toStrictEqual({ kind: 'not-found' });
    expect(parseAppRequestUrl('app://ui')).toStrictEqual({ kind: 'not-found' });
    expect(parseAppRequestUrl('app://ui/?x=1')).toStrictEqual({ kind: 'not-found' });
  });
});

describe('book・cover（本・表紙）', () => {
  it.each([
    ['book', BOOK_ID],
    ['book', OTHER_BOOK_ID],
    ['cover', BOOK_ID],
    ['cover', OTHER_BOOK_ID],
  ] as const)('app://%s/<bookId> → bookId を取り出す', (host, bookId) => {
    expect(parseAppRequestUrl(`app://${host}/${bookId}`)).toStrictEqual({ kind: host, bookId });
  });

  it('クエリ文字列とフラグメントは見ない', () => {
    expect(parseAppRequestUrl(`app://book/${BOOK_ID}?t=1#x`)).toStrictEqual({
      kind: 'book',
      bookId: BOOK_ID,
    });
  });

  const invalidIds: readonly [string, string][] = [
    ['大文字の16進', 'A'.repeat(64)],
    ['63文字', 'a'.repeat(63)],
    ['65文字', 'a'.repeat(65)],
    ['16進でない文字', `${'a'.repeat(63)}g`],
    ['拡張子つき', `${BOOK_ID}.epub`],
    ['全角の数字', `${'a'.repeat(63)}０`],
    ['末尾の改行（$ は、末尾の改行の前には一致しない）', `${BOOK_ID}%0A`],
    ['先頭の空白', `%20${BOOK_ID}`],
    ['空', ''],
  ];

  it.each(invalidIds)('bookId の規則に合わない（%s）は 400', (_label, id) => {
    expect(parseAppRequestUrl(`app://book/${id}`)).toStrictEqual({ kind: 'bad-request' });
    expect(parseAppRequestUrl(`app://cover/${id}`)).toStrictEqual({ kind: 'bad-request' });
  });

  it('bookId がない（ホストだけ）は 400', () => {
    expect(parseAppRequestUrl('app://book')).toStrictEqual({ kind: 'bad-request' });
    expect(parseAppRequestUrl('app://cover')).toStrictEqual({ kind: 'bad-request' });
  });

  it('区切りが2つ以上（bookId の後ろに続く）、末尾の斜線は 400', () => {
    expect(parseAppRequestUrl(`app://book/${BOOK_ID}/x`)).toStrictEqual({ kind: 'bad-request' });
    expect(parseAppRequestUrl(`app://book/${BOOK_ID}/`)).toStrictEqual({ kind: 'bad-request' });
    expect(parseAppRequestUrl(`app://cover/x/${BOOK_ID}`)).toStrictEqual({ kind: 'bad-request' });
  });

  it('bookId の前後に `..` をつなぐ形は 403（bookId の規則より前に断る）', () => {
    expect(parseAppRequestUrl(`app://book/..%2f${BOOK_ID}`)).toStrictEqual({ kind: 'forbidden' });
    expect(parseAppRequestUrl(`app://cover/${BOOK_ID}%2f..`)).toStrictEqual({ kind: 'forbidden' });
  });
});

describe('ホスト名とスキーム：3つのどれでもなければ 404', () => {
  it.each([
    'app://other/x',
    'app://ui.example.com/x',
    'app://ui./x',
    'app://UI/x',
    'app://Book/x',
    'app://%75i/x',
    'app:///x',
    'app://',
    'app:x',
  ])('%s', (url) => {
    expect(parseAppRequestUrl(url)).toStrictEqual({ kind: 'not-found' });
  });

  it.each([
    'app://ui:8080/index.html',
    'app://ui:80/index.html',
    `app://book:1/${BOOK_ID}`,
    'app://user@ui/index.html',
    'app://user:password@ui/index.html',
    'app://ui@example.com/index.html',
  ])('ポートや認証情報がつくもの（%s）も 404', (url) => {
    expect(parseAppRequestUrl(url)).toStrictEqual({ kind: 'not-found' });
  });

  it.each([
    'https://ui/index.html',
    'http://book/x',
    'file:///etc/passwd',
    'ftp://ui/x',
    'blob:app://ui/x',
  ])('スキームが app: でない（%s）ものは 404（ホスト名が同じでも）', (url) => {
    expect(parseAppRequestUrl(url)).toStrictEqual({ kind: 'not-found' });
  });
});

describe('解析・デコードできないもの、不正な形は 400', () => {
  it.each(['', 'not a url', '://ui/x', '//ui/x', '/ui/x', 'ui/x'])(
    'URL として解析できない（%j）',
    (url) => {
      expect(parseAppRequestUrl(url)).toStrictEqual({ kind: 'bad-request' });
    },
  );

  it.each(['app://ui/%', 'app://ui/%E0%A4%A', 'app://ui/%ff', 'app://ui/a%zz', `app://book/%`])(
    'デコードできない（%s）',
    (url) => {
      expect(parseAppRequestUrl(url)).toStrictEqual({ kind: 'bad-request' });
    },
  );

  it.each(['app://ui/a%00b', 'app://ui/%00', `app://book/${BOOK_ID}%00`, 'app://cover/%00'])(
    'NUL を含む（%s）',
    (url) => {
      expect(parseAppRequestUrl(url)).toStrictEqual({ kind: 'bad-request' });
    },
  );

  it.each([
    ['絶対パスの形（斜線が2つ続く）', 'app://ui//etc/passwd'],
    ['エンコードした斜線で始まる絶対パス', 'app://ui/%2Fetc%2Fpasswd'],
    ['途中の空の区切り', 'app://ui/a//b'],
    ['末尾の斜線', 'app://ui/a/'],
    ['末尾の、エンコードした斜線', 'app://ui/a%2F'],
  ])('空の区切りがある（%s）', (_label, url) => {
    expect(parseAppRequestUrl(url)).toStrictEqual({ kind: 'bad-request' });
  });

  it.each([
    ['円記号', 'app://ui/a%5Cb'],
    ['円記号で書いた、上の階層', 'app://ui/..%5C..%5Csecret'],
    ['エンコードしない円記号', 'app://ui/a\\b'],
  ])('円記号を含む区切りがある（%s）', (_label, url) => {
    expect(parseAppRequestUrl(url)).toStrictEqual({ kind: 'bad-request' });
  });
});

describe('外へ出ようとする要求は 403', () => {
  it.each([
    ['エンコードした斜線でつないだ `..`', 'app://ui/..%2fsecret'],
    ['`..` もエンコードした形', 'app://ui/%2e%2e%2fsecret'],
    ['大文字のエンコード', 'app://ui/%2E%2E%2Fsecret'],
    ['何段も上がる', 'app://ui/%2e%2e%2f%2e%2e%2f%2e%2e%2fetc%2fpasswd'],
    ['途中から上がる', 'app://ui/assets/..%2f..%2fsecret'],
    ['途中の `..`（中に戻っても断る）', 'app://ui/a%2f..%2fb'],
    ['`.` の区切り', 'app://ui/a%2f.%2fb'],
    ['`.` だけ（エンコードした斜線のあと）', 'app://ui/%2e%2f'],
    ['`..` だけ', 'app://ui/a%2f..'],
  ])('%s', (_label, url) => {
    expect(parseAppRequestUrl(url)).toStrictEqual({ kind: 'forbidden' });
  });

  it('`.`・`..` を断る判定は、空の区切り・円記号の判定より先（どちらも含むとき、403）', () => {
    expect(parseAppRequestUrl('app://ui/%2e%2e%2f%2f')).toStrictEqual({ kind: 'forbidden' });
    expect(parseAppRequestUrl('app://ui/%2e%2e%2fa%5Cb')).toStrictEqual({ kind: 'forbidden' });
  });

  it('デコードできない・NUL を含むときは、`..` があっても 400（先に形を見る）', () => {
    expect(parseAppRequestUrl('app://ui/%2e%2e%2f%00')).toStrictEqual({ kind: 'bad-request' });
    expect(parseAppRequestUrl('app://ui/%2e%2e%2f%')).toStrictEqual({ kind: 'bad-request' });
  });

  it('ホスト名が違うときは、パスを見ずに 404（ホスト名の判定が先）', () => {
    expect(parseAppRequestUrl('app://other/%2e%2e%2fsecret')).toStrictEqual({ kind: 'not-found' });
    expect(parseAppRequestUrl('app://other/%')).toStrictEqual({ kind: 'not-found' });
  });
});
