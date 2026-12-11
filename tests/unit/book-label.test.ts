import { describe, expect, it } from 'vitest';
import {
  altCoverText,
  authorsLabel,
  progressLabel,
  progressPercent,
} from '../../src/renderer/domain/book-label.ts';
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

describe('progressLabel（UI設計書§3.1の進捗）', () => {
  it('進捗がなければ（読書位置がない本）、「未読」', () => {
    expect(progressLabel(undefined)).toBe('未読');
  });

  it('進捗 0 は、「0%」（読書位置がある本。「未読」ではない）', () => {
    expect(progressLabel(0)).toBe('0%');
  });

  it('進捗があれば、四捨五入した整数の百分率に「%」', () => {
    expect(progressLabel(0.35)).toBe('35%');
    expect(progressLabel(0.5)).toBe('50%');
    expect(progressLabel(0.356)).toBe('36%');
    expect(progressLabel(0.354)).toBe('35%');
    expect(progressLabel(1)).toBe('100%');
  });

  it('端の近くも、四捨五入する（99.4% は「99%」、99.6% は「100%」）', () => {
    expect(progressLabel(0.994)).toBe('99%');
    expect(progressLabel(0.996)).toBe('100%');
  });

  it('壊れた値（範囲の外・NaN）でも、棒の長さと同じ規則で、0% 〜 100% に収める（「150%」「NaN%」を出さない）', () => {
    expect(progressLabel(1.5)).toBe('100%');
    expect(progressLabel(-0.1)).toBe('0%');
    expect(progressLabel(Number.NaN)).toBe('0%');
  });
});

describe('progressPercent（棒の長さにも使う）', () => {
  it('0〜1 を、0〜100 の整数にする（四捨五入）', () => {
    expect(progressPercent(0)).toBe(0);
    expect(progressPercent(0.35)).toBe(35);
    expect(progressPercent(0.356)).toBe(36);
    expect(progressPercent(0.354)).toBe(35);
    expect(progressPercent(1)).toBe(100);
  });

  it('範囲の外は、0 か 100 に丸める', () => {
    expect(progressPercent(-0.1)).toBe(0);
    expect(progressPercent(-5)).toBe(0);
    expect(progressPercent(1.5)).toBe(100);
    expect(progressPercent(Number.POSITIVE_INFINITY)).toBe(100);
    expect(progressPercent(Number.NEGATIVE_INFINITY)).toBe(0);
  });

  it('NaN は、0（棒の幅が、壊れた値にならない）', () => {
    expect(progressPercent(Number.NaN)).toBe(0);
  });
});
