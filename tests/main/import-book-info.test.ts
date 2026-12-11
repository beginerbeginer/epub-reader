import { describe, expect, it } from 'vitest';
import { UNTITLED_BOOK_TITLE, tidyBibliography } from '../../src/main/import/book-info.ts';
import type { BookInfo } from '../../src/main/import/book-info.ts';
import type { Bibliography } from '../../src/main/import/opf.ts';
import {
  BOOK_AUTHOR_MAX_CHARS,
  BOOK_LANGUAGE_MAX_CHARS,
  BOOK_MAX_AUTHORS,
  BOOK_TITLE_MAX_CHARS,
} from '../../src/shared/constants.ts';

// 書誌の整え方（詳細設計§9.8.3。M2-08b）。試験計画書§5.27。
// 書名・著者・言語は、同じ「文字列の整え方」を通る。整え方の規則は、書名（上限 200）を通して、
// 1 つずつ確かめる。著者は、順序・空・上限・人数、言語は、BCP 47 の形と、上限を確かめる。
//
// あえてやらなかったこと：
// - 書誌の読み出し（OPF の XML から、書名などを取ること）の試験。import-opf.test.ts が確かめる。ここは、
//   読んだあとの値を、保存できる形に整える部品だけ。
// - `Book`（`id`・`originalFileName`・日時）の組み立て。M2-08d の仕事で、この部品は、`BookInfo` の 4 項目だけを返す。
// - ICU のデータに依る正規の形（`jpn` → `ja` など）を、文字で固定すること。版で変わりうるので、
//   `Intl.getCanonicalLocales` の結果と同じであることを確かめる。

const TITLE_MAX = BOOK_TITLE_MAX_CHARS;
const AUTHOR_MAX = BOOK_AUTHOR_MAX_CHARS;
const AUTHORS_MAX = BOOK_MAX_AUTHORS;
const LANGUAGE_MAX = BOOK_LANGUAGE_MAX_CHARS;
const ELLIPSIS = '…';
/** 16 MiB の文字列の長さ（書名がこの長さでも、終わること）。 */
const HUGE_LENGTH = 16 * 1024 * 1024;
/** 空白の連続の長さ（二乗の時間にならないことを、確かめる）。 */
const LONG_RUN = 1_000_000;
/** 長い入力の試験の制限時間（ミリ秒）。線形なら、数十ミリ秒で終わる。 */
const LONG_INPUT_TIMEOUT_MS = 20_000;

function bibliography(overrides: Partial<Bibliography> = {}): Bibliography {
  return {
    title: '吾輩は猫である',
    authors: ['夏目漱石'],
    language: 'ja',
    pageProgressionDirection: 'rtl',
    cover: null,
    ...overrides,
  };
}

function tidy(overrides: Partial<Bibliography> = {}, fileName = 'book.epub'): BookInfo {
  return tidyBibliography(bibliography(overrides), fileName);
}

function titleOf(title: string | null, fileName = 'book.epub'): string {
  return tidy({ title }, fileName).title;
}

function authorsOf(authors: readonly string[]): readonly string[] {
  return tidy({ authors }).authors;
}

function languageOf(language: string | null): string | null {
  return tidy({ language }).language;
}

/**
 * 長い文字列の比べ方。長さと、一致の真偽で確かめる。
 *
 * あえてやらなかったこと：長い文字列そのものを、toBe で比べること。食い違ったとき、差分の表示が、
 * とても遅い（変異試験で、1 通りが 4 分の時間切れになった）。短い入力の試験が、中身の食い違いを、
 * 差分つきで示すので、ここは、長さと真偽だけでよい。
 */
function expectSameLongText(actual: string, expected: string): void {
  expect(actual.length).toBe(expected.length);
  expect(actual === expected).toBe(true);
}

/** コードポイントの数（サロゲートペアを 1 つと数える）。 */
function codePointCount(text: string): number {
  return Array.from(text).length;
}

/** 文字列が、対になっていないサロゲートを持たないこと（持つと、`encodeURIComponent` が例外を投げる）。 */
function isWellFormed(text: string): boolean {
  try {
    encodeURIComponent(text);
    return true;
  } catch {
    return false;
  }
}

describe('tidyBibliography：そのまま通るもの', () => {
  it('整った書誌は、書名・著者・言語・方向が、そのまま', () => {
    expect(tidy()).toEqual({
      title: '吾輩は猫である',
      authors: ['夏目漱石'],
      language: 'ja',
      pageProgressionDirection: 'rtl',
    });
  });

  it('返す項目は、4 つだけ（表紙・ファイル名・日時を、含めない）', () => {
    expect(Object.keys(tidy()).sort()).toEqual([
      'authors',
      'language',
      'pageProgressionDirection',
      'title',
    ]);
  });

  it.each(['ltr', 'rtl', 'default'] as const)('ページの進む向き %s は、そのまま', (direction) => {
    expect(tidy({ pageProgressionDirection: direction }).pageProgressionDirection).toBe(direction);
  });

  it('入力を書き換えない（凍結した入力でも、動く）', () => {
    const authors = Object.freeze(['  夏目 漱石  ', '']);
    const input = Object.freeze({
      ...bibliography({ title: '  a  b  ' }),
      authors,
      cover: Object.freeze({ id: 'c', href: 'c.png', mediaType: 'image/png', properties: [] }),
    });
    expect(tidyBibliography(input, 'x.epub')).toEqual({
      title: 'a b',
      authors: ['夏目 漱石'],
      language: 'ja',
      pageProgressionDirection: 'rtl',
    });
    expect(input.title).toBe('  a  b  ');
    expect(authors).toEqual(['  夏目 漱石  ', '']);
  });

  it('無題の書名は、UNTITLED_BOOK_TITLE（無題）', () => {
    expect(UNTITLED_BOOK_TITLE).toBe('無題');
  });
});

describe('tidyBibliography：書名', () => {
  it('書名があれば、整えたものを使う。ファイル名は、見ない', () => {
    expect(titleOf('  吾輩は猫である  ', '別の名前.epub')).toBe('吾輩は猫である');
  });

  it.each<[string, string | null]>([
    ['null', null],
    ['空', ''],
    ['半角の空白だけ', '   '],
    ['制御文字だけ', '\u0000\u0001\u007f'],
    ['改行とタブだけ', '\t\n\r'],
    ['双方向の制御だけ', '\u202e\u2066'],
  ])('書名が %s なら、ファイル名（末尾の .epub を除いたもの）にする', (_name, title) => {
    expect(titleOf(title, '吾輩は猫である.epub')).toBe('吾輩は猫である');
  });

  it.each<[string, string, string]>([
    ['小文字の .epub', 'a.epub', 'a'],
    ['大文字の .EPUB', 'A.EPUB', 'A'],
    ['混ざった .Epub', 'A.Epub', 'A'],
    ['.ePuB', 'A.ePuB', 'A'],
    ['.epub を 2 つ重ねた名前は、1 つだけ除く', 'a.epub.epub', 'a.epub'],
    ['.epub だけを 2 つ', '.epub.epub', '.epub'],
    ['ほかの拡張子は、除かない', 'x.txt', 'x.txt'],
    ['拡張子がない', 'noext', 'noext'],
    ['途中の .epub は、除かない', 'a.epub.zip', 'a.epub.zip'],
    ['ドットのない epub', 'aepub', 'aepub'],
    ['日本語の名前', '吾輩は猫である 完全版.epub', '吾輩は猫である 完全版'],
    ['除いたあとの前後の空白も、整える', 'my book .epub', 'my book'],
    ['濁点が分かれた名前（NFD）は、NFC にする', 'か\u3099.epub', '\u304c'],
    ['制御文字は、取り除く', 'a\u0000b.epub', 'ab'],
  ])('ファイル名から作る書名：%s', (_name, fileName, expected) => {
    expect(titleOf(null, fileName)).toBe(expected);
  });

  it.each<[string, string]>([
    ['.epub だけ', '.epub'],
    ['.EPUB だけ', '.EPUB'],
    ['空の名前', ''],
    ['空白だけの名前', '   '],
    ['空白と .epub', '  .epub'],
    ['制御文字だけの名前', '\u0000.epub'],
  ])('ファイル名からも作れなければ、無題：%s', (_name, fileName) => {
    expect(titleOf(null, fileName)).toBe(UNTITLED_BOOK_TITLE);
  });

  it('ファイル名から作った書名にも、上限がある', () => {
    const fileName = `${'あ'.repeat(TITLE_MAX + 50)}.epub`;
    expect(titleOf(null, fileName)).toBe(`${'あ'.repeat(TITLE_MAX - 1)}${ELLIPSIS}`);
  });
});

describe('tidyBibliography：文字列の整え方（書名で確かめる）', () => {
  it.each<[string, string]>([
    ['NUL（U+0000）', '\u0000'],
    ['U+0001', '\u0001'],
    ['バックスペース（U+0008）', '\u0008'],
    ['U+000E', '\u000e'],
    ['ESC（U+001B）', '\u001b'],
    ['U+001F', '\u001f'],
    ['DEL（U+007F）', '\u007f'],
    ['U+0080', '\u0080'],
    ['U+0084', '\u0084'],
    ['U+0086', '\u0086'],
    ['U+009F', '\u009f'],
  ])('制御文字は、取り除く：%s', (_name, control) => {
    expect(titleOf(`a${control}b`)).toBe('ab');
  });

  it.each<[string, string]>([
    ['タブ（U+0009）', '\u0009'],
    ['改行（U+000A）', '\u000a'],
    ['垂直タブ（U+000B）', '\u000b'],
    ['改ページ（U+000C）', '\u000c'],
    ['復帰（U+000D）', '\u000d'],
    ['NEL（U+0085）', '\u0085'],
  ])('改行・タブなどは、半角の空白 1 つにする（単語がつながらない）：%s', (_name, control) => {
    expect(titleOf(`a${control}b`)).toBe('a b');
  });

  it.each<[string, string]>([
    ['U+202A', '\u202a'],
    ['U+202B', '\u202b'],
    ['U+202C', '\u202c'],
    ['U+202D', '\u202d'],
    ['U+202E', '\u202e'],
    ['U+2066', '\u2066'],
    ['U+2067', '\u2067'],
    ['U+2068', '\u2068'],
    ['U+2069', '\u2069'],
  ])('双方向の制御は、取り除く：%s', (_name, control) => {
    expect(titleOf(`a${control}b`)).toBe('ab');
  });

  it.each<[string, string]>([
    ['ゼロ幅の非接合子（U+200C）', '\u200c'],
    ['ゼロ幅の接合子（U+200D）', '\u200d'],
    ['ゼロ幅の空白（U+200B）', '\u200b'],
    ['BOM（U+FEFF）', '\ufeff'],
    ['改行しない空白（U+00A0）', '\u00a0'],
    ['全角の空白（U+3000）', '\u3000'],
    ['左から右への印（U+200E）', '\u200e'],
    ['右から左への印（U+200F）', '\u200f'],
    ['行区切り（U+2028）', '\u2028'],
    ['段落区切り（U+2029。双方向の制御の 1 つ手前）', '\u2029'],
    ['狭い改行しない空白（U+202F。双方向の制御の 1 つ先）', '\u202f'],
    ['U+2065（双方向の制御の 1 つ手前）', '\u2065'],
    ['U+206A（双方向の制御の 1 つ先）', '\u206a'],
  ])('残す：%s', (_name, character) => {
    expect(titleOf(`a${character}b`)).toBe(`a${character}b`);
  });

  it('ZWJ で続く絵文字の列は、そのまま', () => {
    const family = '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}';
    expect(titleOf(`家族${family}`)).toBe(`家族${family}`);
  });

  it.each<[string, string, string]>([
    ['空白の連続は 1 つ', 'a  b', 'a b'],
    ['長い連続も 1 つ', `a${' '.repeat(50)}b`, 'a b'],
    ['2 か所以上', 'a  b   c    d', 'a b c d'],
    ['前の空白は取る', '  a', 'a'],
    ['後ろの空白は取る', 'a  ', 'a'],
    ['前後とも取る', '   a b   ', 'a b'],
    ['空白 1 つは、そのまま', 'a b', 'a b'],
    ['全角の空白は、触らない', '\u3000a\u3000', '\u3000a\u3000'],
    ['U+00A0 は、触らない（前後）', '\u00a0a\u00a0', '\u00a0a\u00a0'],
    ['U+00A0 を挟んだ空白は、連続でない', 'a \u00a0 b', 'a \u00a0 b'],
    ['全角の空白と半角の空白', ' \u3000 a', '\u3000 a'],
  ])('空白の整え方：%s', (_name, input, expected) => {
    expect(titleOf(input)).toBe(expected);
  });

  it.each<[string, string, string]>([
    ['取り除いた制御文字の前後の空白は、連続する', 'a \u0000 b', 'a b'],
    ['改行の前後の空白も、連続する', 'a\n b', 'a b'],
    ['改行が続けば、1 つ', 'a\n\n\nb', 'a b'],
    ['取り除いたあとの先頭の空白は、取る', '\u0000 a', 'a'],
    ['取り除いたあとの末尾の空白は、取る', 'a \u0000', 'a'],
    ['改行が先頭・末尾にあれば、取る', '\na\n', 'a'],
    ['双方向の制御が、前後を飾っていても', '\u202ea b\u202c', 'a b'],
  ])('取り除く・空白にするのは、空白をまとめる前：%s', (_name, input, expected) => {
    expect(titleOf(input)).toBe(expected);
  });

  it.each<[string, string, string]>([
    ['濁点（か + U+3099）', 'か\u3099', '\u304c'],
    ['アキュート（e + U+0301）', 'e\u0301', '\u00e9'],
    ['半濁点（は + U+309A）', 'は\u309a', '\u3071'],
    ['すでに NFC なら、そのまま', '\u304c\u00e9', '\u304c\u00e9'],
  ])('NFC にそろえる：%s', (_name, input, expected) => {
    expect(titleOf(input)).toBe(expected);
  });

  it('NFC にするのは、制御文字を取り除いたあと', () => {
    expect(titleOf('か\u0000\u3099')).toBe('\u304c');
  });

  it('NFC は、互換文字（全角英数・半角カナ）を変えない', () => {
    expect(titleOf('ＡＢＣ１２３ｶﾀｶﾅ')).toBe('ＡＢＣ１２３ｶﾀｶﾅ');
  });
});

describe('tidyBibliography：上限（書名）', () => {
  it('ちょうど上限の長さは、そのまま', () => {
    const title = 'あ'.repeat(TITLE_MAX);
    expect(titleOf(title)).toBe(title);
  });

  it('1 文字多いと、先頭の「上限 − 1」文字に … を付けて、上限の長さにする', () => {
    const title = titleOf('あ'.repeat(TITLE_MAX + 1));
    expect(title).toBe(`${'あ'.repeat(TITLE_MAX - 1)}${ELLIPSIS}`);
    expect(codePointCount(title)).toBe(TITLE_MAX);
  });

  it('大きく超えても、同じ形', () => {
    expect(titleOf('あ'.repeat(TITLE_MAX * 10))).toBe(`${'あ'.repeat(TITLE_MAX - 1)}${ELLIPSIS}`);
  });

  it('切る前の整え方は、先に済んでいる（先頭の空白・連続した空白）', () => {
    expect(titleOf(`  ${'あ'.repeat(TITLE_MAX)}  `)).toBe('あ'.repeat(TITLE_MAX));
    // 'あ あ …あ ' の 400 文字から、末尾の空白を取ると 399 文字。先頭の 199 文字は、「あ 」99 組と「あ」。
    const spaced = 'あ '.repeat(TITLE_MAX);
    expect(titleOf(spaced)).toBe(`${'あ '.repeat(99)}あ${ELLIPSIS}`);
  });

  it('文字数は、コードポイントで数える：ちょうど上限の絵文字は、そのまま', () => {
    const title = '\u{1f600}'.repeat(TITLE_MAX);
    expect(titleOf(title)).toBe(title);
  });

  it('文字数は、コードポイントで数える：1 つ多いと、絵文字を割らずに切る', () => {
    const title = titleOf('\u{1f600}'.repeat(TITLE_MAX + 1));
    expect(title).toBe(`${'\u{1f600}'.repeat(TITLE_MAX - 1)}${ELLIPSIS}`);
    expect(isWellFormed(title)).toBe(true);
    expect(codePointCount(title)).toBe(TITLE_MAX);
  });

  it('切る位置が、サロゲートペアの中でも、対を割らない', () => {
    const input = `${'a'.repeat(TITLE_MAX - 2)}\u{1f600}\u{1f600}\u{1f600}`;
    const title = titleOf(input);
    expect(title).toBe(`${'a'.repeat(TITLE_MAX - 2)}\u{1f600}${ELLIPSIS}`);
    expect(isWellFormed(title)).toBe(true);
  });

  it('数えるのは、NFC にそろえたあと（縮んで収まれば、切らない）', () => {
    const decomposed = `か\u3099${'あ'.repeat(TITLE_MAX - 1)}`;
    expect(codePointCount(decomposed)).toBe(TITLE_MAX + 1);
    expect(titleOf(decomposed)).toBe(`が${'あ'.repeat(TITLE_MAX - 1)}`);
  });

  it('NFD の長い書名は、縮んだあとの長さで切る', () => {
    const decomposed = 'か\u3099'.repeat(TITLE_MAX);
    expect(titleOf(decomposed)).toBe('\u304c'.repeat(TITLE_MAX));
    const over = 'か\u3099'.repeat(TITLE_MAX + 1);
    expect(titleOf(over)).toBe(`${'\u304c'.repeat(TITLE_MAX - 1)}${ELLIPSIS}`);
  });

  it(
    '16 MiB の書名でも、終わる',
    () => {
      expectSameLongText(
        titleOf('あ'.repeat(HUGE_LENGTH)),
        `${'あ'.repeat(TITLE_MAX - 1)}${ELLIPSIS}`,
      );
    },
    LONG_INPUT_TIMEOUT_MS,
  );

  it(
    '空白が百万続いても、終わる（二乗の時間にならない）',
    () => {
      const run = ' '.repeat(LONG_RUN);
      expectSameLongText(titleOf(`${run}a${run}b${run}`), 'a b');
      expectSameLongText(titleOf(run, 'file.epub'), 'file');
    },
    LONG_INPUT_TIMEOUT_MS,
  );

  it(
    '改行が百万続いても、終わる',
    () => {
      expectSameLongText(titleOf(`a${'\n'.repeat(LONG_RUN)}b`), 'a b');
    },
    LONG_INPUT_TIMEOUT_MS,
  );
});

describe('tidyBibliography：著者', () => {
  it('順序を、そのまま保つ', () => {
    expect(authorsOf(['宮沢賢治', '芥川龍之介', '太宰治'])).toEqual([
      '宮沢賢治',
      '芥川龍之介',
      '太宰治',
    ]);
  });

  it('著者がなければ、空の配列', () => {
    expect(authorsOf([])).toEqual([]);
  });

  it('1 人ずつ、文字列の整え方を通す', () => {
    expect(authorsOf(['  夏目  漱石 ', 'か\u3099\u0000', 'a\nb'])).toEqual([
      '夏目 漱石',
      '\u304c',
      'a b',
    ]);
  });

  it('整えて空になる著者は、捨てる', () => {
    expect(authorsOf(['', 'A', '\u0000', '   ', '\u202e', 'B', '\n'])).toEqual(['A', 'B']);
  });

  it('全員が空なら、空の配列', () => {
    expect(authorsOf(['', ' ', '\u0000'])).toEqual([]);
  });

  it('重複は、消さない（大文字小文字違いも、別の著者）', () => {
    expect(authorsOf(['A', 'A', 'a'])).toEqual(['A', 'A', 'a']);
  });

  it('1 人の上限：ちょうどは、そのまま。1 文字多いと、切って … を付ける', () => {
    const exact = 'あ'.repeat(AUTHOR_MAX);
    expect(authorsOf([exact])).toEqual([exact]);
    const over = authorsOf(['あ'.repeat(AUTHOR_MAX + 1)]);
    expect(over).toEqual([`${'あ'.repeat(AUTHOR_MAX - 1)}${ELLIPSIS}`]);
  });

  it('1 人の上限も、コードポイントで数え、絵文字を割らない', () => {
    const exact = '\u{1f600}'.repeat(AUTHOR_MAX);
    expect(authorsOf([exact])).toEqual([exact]);
    const over = authorsOf(['\u{1f600}'.repeat(AUTHOR_MAX + 1)]);
    expect(over).toEqual([`${'\u{1f600}'.repeat(AUTHOR_MAX - 1)}${ELLIPSIS}`]);
  });

  it('書名の上限（200）と、著者の上限（100）は、別', () => {
    const middle = 'あ'.repeat(AUTHOR_MAX + 1);
    expect(titleOf(middle)).toBe(middle);
    expect(authorsOf([middle])).toEqual([`${'あ'.repeat(AUTHOR_MAX - 1)}${ELLIPSIS}`]);
  });

  it('人数の上限：ちょうどは、全員。1 人多いと、先頭から上限の人数', () => {
    const names = Array.from({ length: AUTHORS_MAX + 5 }, (_, index) => `著者${String(index)}`);
    expect(authorsOf(names.slice(0, AUTHORS_MAX))).toEqual(names.slice(0, AUTHORS_MAX));
    expect(authorsOf(names.slice(0, AUTHORS_MAX + 1))).toEqual(names.slice(0, AUTHORS_MAX));
    expect(authorsOf(names)).toEqual(names.slice(0, AUTHORS_MAX));
  });

  it('人数は、空でない著者で数える（間に、空が混じっていても）', () => {
    const interleaved = Array.from({ length: AUTHORS_MAX * 2 }, (_, index) =>
      index % 2 === 0 ? '' : `著者${String(index)}`,
    );
    expect(authorsOf(interleaved)).toHaveLength(AUTHORS_MAX);
    expect(authorsOf(['', '', ...interleaved, '著者最後'])).toEqual(authorsOf(interleaved));
    expect(authorsOf([...interleaved, '著者最後'])).not.toContain('著者最後');
  });

  it('上限の人数に達したら、あとの著者は、見ない', () => {
    const authors: string[] = Array.from(
      { length: AUTHORS_MAX },
      (_, index) => `著者${String(index)}`,
    );
    Object.defineProperty(authors, AUTHORS_MAX, {
      enumerable: true,
      get: () => {
        throw new Error('上限のあとの著者を、見てはいけない');
      },
    });
    expect(authorsOf(authors)).toHaveLength(AUTHORS_MAX);
  });

  it('上限のあとに、長い著者が続いても、上限までの著者だけを返す', () => {
    const names = Array.from({ length: AUTHORS_MAX }, (_, index) => `著者${String(index)}`);
    expect(authorsOf([...names, 'あ'.repeat(AUTHOR_MAX * 3)])).toEqual(names);
  });
});

describe('tidyBibliography：言語', () => {
  it.each<[string, string]>([
    ['ja', 'ja'],
    ['en', 'en'],
    ['ja-JP', 'ja-JP'],
    ['en-US', 'en-US'],
    ['zh-Hant-TW', 'zh-Hant-TW'],
    ['de-CH-1996', 'de-CH-1996'],
    ['ja-JP-u-ca-japanese', 'ja-JP-u-ca-japanese'],
    ['und', 'und'],
  ])('正しい BCP 47 は、そのまま：%s', (language, expected) => {
    expect(languageOf(language)).toBe(expected);
  });

  it.each<[string, string]>([
    ['EN-us', 'en-US'],
    ['JA', 'ja'],
    ['ja-jp', 'ja-JP'],
    ['Zh-hANT-tw', 'zh-Hant-TW'],
    ['EN', 'en'],
  ])('大文字小文字は、正規の形にする：%s', (language, expected) => {
    expect(languageOf(language)).toBe(expected);
  });

  it('正規の形は、Intl.getCanonicalLocales に任せる（ICU の別名の置き換えも、その結果のまま）', () => {
    for (const language of ['jpn', 'eng', 'zh-hans-cn', 'ja-JP-u-CA-Japanese']) {
      expect(languageOf(language)).toBe(Intl.getCanonicalLocales(language)[0]);
    }
  });

  it.each<[string, string]>([
    ['ja_JP', 'ja-JP'],
    ['en_US', 'en-US'],
    ['zh_Hant_TW', 'zh-Hant-TW'],
    ['EN_us', 'en-US'],
  ])('_ は、- にする（すべての _ を）：%s', (language, expected) => {
    expect(languageOf(language)).toBe(expected);
  });

  it.each<[string, string]>([
    ['前後の空白', '  ja  '],
    ['前後の改行', '\nja\n'],
    ['中の制御文字', 'j\u0000a'],
    ['後ろの制御文字', 'ja\u0000'],
    ['双方向の制御', '\u202eja\u202c'],
  ])('整えてから確かめる：%s', (_name, language) => {
    expect(languageOf(language)).toBe('ja');
  });

  it.each<[string, string | null]>([
    ['null', null],
    ['空', ''],
    ['空白だけ', '   '],
    ['制御文字だけ', '\u0000'],
    ['空白を含む（ja JP）', 'ja JP'],
    ['- が続く（ja--JP）', 'ja--JP'],
    ['- で始まる（-ja）', '-ja'],
    ['- で終わる（ja-）', 'ja-'],
    ['数字だけ（123）', '123'],
    ['1 文字（j）', 'j'],
    ['記号（*）', '*'],
    ['全角の英字（ｊａ）', 'ｊａ'],
    ['U+00A0 つき（ja + U+00A0）', 'ja\u00a0'],
    ['私用だけ（x-private）', 'x-private'],
    ['日本語の文字', '日本語'],
    ['ja,en（複数）', 'ja,en'],
  ])('正しくなければ、null：%s', (_name, language) => {
    expect(languageOf(language)).toBeNull();
  });

  it('長さの上限：ちょうど（形の正しい指定）は、そのまま', () => {
    const exact = 'en-aaaaaaaa-bbbbbbbb-cccccccc-ddddd';
    expect(exact).toHaveLength(LANGUAGE_MAX);
    expect(languageOf(exact)).toBe(exact);
  });

  it('長さの上限：1 文字多いと（形は正しい）、null', () => {
    const over = 'en-aaaaaaaa-bbbbbbbb-cccccccc-dddddd';
    expect(over).toHaveLength(LANGUAGE_MAX + 1);
    expect(() => Intl.getCanonicalLocales(over)).not.toThrow();
    expect(languageOf(over)).toBeNull();
  });

  it('長さの上限：形が正しい長い指定（38 文字）も、null', () => {
    const long = 'en-aaaaaaaa-bbbbbbbb-cccccccc-dddddddd';
    expect(() => Intl.getCanonicalLocales(long)).not.toThrow();
    expect(languageOf(long)).toBeNull();
  });

  it('長さは、整えたあとで測る（前後の空白は、数えない）', () => {
    const exact = 'en-aaaaaaaa-bbbbbbbb-cccccccc-ddddd';
    expect(languageOf(`   ${exact}   `)).toBe(exact);
  });

  it(
    '16 MiB の言語でも、終わる（null）',
    () => {
      // 値そのものを出さないよう、null かどうかの真偽で確かめる（長い文字列の比べ方は、上の補助関数と同じ理由）。
      expect(languageOf('a'.repeat(HUGE_LENGTH)) === null).toBe(true);
    },
    LONG_INPUT_TIMEOUT_MS,
  );
});
