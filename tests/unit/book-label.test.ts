import { describe, expect, it } from 'vitest';
import { altCoverText, authorsLabel } from '../../src/renderer/domain/book-label.ts';
import { ALT_COVER_TITLE_CHARS } from '../../src/shared/constants.ts';

// 蔵書のカードの文字（詳細設計§11.7。UI設計書§3.1）。

// 見た目の 1 文字が、複数のコードポイントでできている例。リテラルに書くと、見えない文字が混ざるので、コードポイントから作る
const COMBINING_ACUTE = String.fromCodePoint(0x301);
const VARIATION_SELECTOR_17 = String.fromCodePoint(0xe0100);
const FAMILY_EMOJI = String.fromCodePoint(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467);

/** 見た目の 1 文字の、ふつうの文字（1 コードポイント）。書名の「埋め草」に使う。 */
const FILLER = 'あ';

describe('authorsLabel（FR-LIB-02）', () => {
  it('著者が 0 件なら、「著者不明」', () => {
    expect(authorsLabel([])).toBe('著者不明');
  });

  it('著者が 1 人なら、その名前', () => {
    expect(authorsLabel(['夏目漱石'])).toBe('夏目漱石');
  });

  it('著者が 2 人以上なら、「、」でつなぐ（書き出しの「著者:」と同じ区切り）', () => {
    expect(authorsLabel(['夏目漱石', '芥川龍之介'])).toBe('夏目漱石、芥川龍之介');
    expect(authorsLabel(['A', 'B', 'C'])).toBe('A、B、C');
  });
});

describe('altCoverText（UI設計書§3.1の代替表紙）', () => {
  it('定数が 2 以上であること（この試験が、短い書名・長い書名を作る前提）', () => {
    expect(ALT_COVER_TITLE_CHARS).toBeGreaterThanOrEqual(2);
  });

  it('書名が、文字数の上限より短ければ、そのまま', () => {
    const title = FILLER.repeat(ALT_COVER_TITLE_CHARS - 1);
    expect(altCoverText(title)).toBe(title);
  });

  it('書名が、文字数の上限と同じなら、そのまま', () => {
    const title = FILLER.repeat(ALT_COVER_TITLE_CHARS);
    expect(altCoverText(title)).toBe(title);
  });

  it('書名が、文字数の上限より長ければ、先頭から上限の文字数だけ', () => {
    const title = 'いろはにほへとちりぬるをわかよたれそつねならむ';
    expect(altCoverText(title)).toBe(title.slice(0, ALT_COVER_TITLE_CHARS));
  });

  it('空の書名は、空の文字列', () => {
    expect(altCoverText('')).toBe('');
  });

  it('サロゲートペアの漢字（𠮷）を、割らない', () => {
    const title = '𠮷'.repeat(ALT_COVER_TITLE_CHARS + 2);
    expect(altCoverText(title)).toBe('𠮷'.repeat(ALT_COVER_TITLE_CHARS));
  });

  it('結合文字を、基本の文字から離さない', () => {
    const title = `${FILLER.repeat(ALT_COVER_TITLE_CHARS - 1)}e${COMBINING_ACUTE}い`;
    expect(altCoverText(title)).toBe(
      `${FILLER.repeat(ALT_COVER_TITLE_CHARS - 1)}e${COMBINING_ACUTE}`,
    );
  });

  it('異体字セレクタをつないだ漢字を、割らない', () => {
    const title = `${FILLER.repeat(ALT_COVER_TITLE_CHARS - 1)}葛${VARIATION_SELECTOR_17}い`;
    expect(altCoverText(title)).toBe(
      `${FILLER.repeat(ALT_COVER_TITLE_CHARS - 1)}葛${VARIATION_SELECTOR_17}`,
    );
  });

  it('ZWJ でつないだ絵文字の列（1 文字の見た目）を、割らない', () => {
    const title = `${FILLER.repeat(ALT_COVER_TITLE_CHARS - 1)}${FAMILY_EMOJI}い`;
    expect(altCoverText(title)).toBe(`${FILLER.repeat(ALT_COVER_TITLE_CHARS - 1)}${FAMILY_EMOJI}`);
  });

  it('コードポイントが多くても、見た目の文字数が上限以下なら、そのまま', () => {
    expect(altCoverText(FAMILY_EMOJI)).toBe(FAMILY_EMOJI);
  });
});
