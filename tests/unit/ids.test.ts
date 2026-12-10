import { describe, expect, expectTypeOf, it } from 'vitest';
import { CFI_MAX_LENGTH } from '../../src/shared/constants.ts';
import type { ValidationError } from '../../src/shared/types/errors.ts';
import { parseBookId, parseCfi } from '../../src/shared/types/ids.ts';
import type { BookId, Cfi } from '../../src/shared/types/ids.ts';

// 識別子の検証（詳細設計§4.1）。信頼できない入力（IPC の引数、保存ファイルの中身）を、型の付いた値に変える入口。
// 通った値は、そのまま返す（正規化も、切り詰めもしない）。不正は、入力の値を含まない ValidationError にする。

const VALID_BOOK_ID = 'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb';
const BOOK_ID_LENGTH = VALID_BOOK_ID.length;

/** 結果が失敗なら、そのエラーを返す。成功なら、試験を落とす */
const errorOf = (result: { ok: boolean; error?: ValidationError }): ValidationError => {
  expect(result.ok).toBe(false);
  if (result.error === undefined) throw new Error('エラーがない');
  return result.error;
};

describe('parseBookId', () => {
  it('小文字の16進64文字を、そのまま通す', () => {
    expect(VALID_BOOK_ID).toHaveLength(64);
    const result = parseBookId(VALID_BOOK_ID);
    expect(result).toStrictEqual({ ok: true, value: VALID_BOOK_ID });
    if (result.ok) expectTypeOf(result.value).toEqualTypeOf<BookId>();
  });

  it('大文字、63文字、65文字、空、16進でない文字は、不正', () => {
    const invalid: Record<string, string> = {
      大文字: VALID_BOOK_ID.toUpperCase(),
      一部だけ大文字: `A${VALID_BOOK_ID.slice(1)}`,
      '63文字': VALID_BOOK_ID.slice(0, BOOK_ID_LENGTH - 1),
      '65文字': `${VALID_BOOK_ID}0`,
      空: '',
      '16進でない文字（g）': `g${VALID_BOOK_ID.slice(1)}`,
    };
    for (const [label, value] of Object.entries(invalid)) {
      expect(parseBookId(value).ok, label).toBe(false);
    }
  });

  it('前後の空白・改行・NUL、全角の数字、斜線とドットは、不正（パスの組み立てに使うため）', () => {
    const invalid: Record<string, string> = {
      先頭の空白: ` ${VALID_BOOK_ID.slice(1)}`,
      末尾の空白: `${VALID_BOOK_ID} `,
      '末尾の改行（64文字＋改行）': `${VALID_BOOK_ID}\n`,
      先頭の改行: `\n${VALID_BOOK_ID}`,
      末尾のNUL: `${VALID_BOOK_ID}\u0000`,
      途中のNUL: `${VALID_BOOK_ID.slice(0, 32)}\u0000${VALID_BOOK_ID.slice(33)}`,
      '全角の数字（64文字）': '０'.repeat(BOOK_ID_LENGTH),
      末尾に斜線とドット: `${VALID_BOOK_ID}/..`,
      親へたどる形: `../${VALID_BOOK_ID.slice(3)}`,
      拡張子つき: `${VALID_BOOK_ID.slice(0, BOOK_ID_LENGTH - 5)}.epub`,
    };
    for (const [label, value] of Object.entries(invalid)) {
      expect(parseBookId(value).ok, label).toBe(false);
    }
  });

  it('文字列でない値は、文字列に直さずに、不正（例外も出さない）', () => {
    const invalid: Record<string, unknown> = {
      数値: 123,
      null: null,
      undefined,
      真偽値: true,
      '配列（有効な値が1つだけ入っている）': [VALID_BOOK_ID],
      'String オブジェクト': new String(VALID_BOOK_ID),
      'toString が有効な値を返すオブジェクト': { toString: () => VALID_BOOK_ID },
      Symbol: Symbol('book'),
      BigInt: 10n,
    };
    for (const [label, value] of Object.entries(invalid)) {
      expect(() => parseBookId(value), label).not.toThrow();
      expect(parseBookId(value).ok, label).toBe(false);
    }
  });

  it('不正のときは VALIDATION で、detail に入力の値を含めない', () => {
    const input = 'SECRET-書名-とても長い入力'.repeat(8);
    const error = errorOf(parseBookId(input));
    expect(error.code).toBe('VALIDATION');
    expect(error.detail.length).toBeGreaterThan(0);
    // 入力の値を、別の項目に入れていない
    expect(Object.keys(error).sort()).toStrictEqual(['code', 'detail']);
    expect(error.detail).not.toContain('SECRET');
    expect(error.detail).not.toContain('書名');
  });
});

// foliate-js が作る形（位置と範囲）と、ID の補足つきの形
const CFI_POSITION = 'epubcfi(/6/8!/4/2/14/1:0)';
const CFI_RANGE = 'epubcfi(/6/8!/4/2,/14/1:0,/16/1:5)';
const CFI_WITH_ID = 'epubcfi(/6/4[chap01ref]!/4[body01]/10[para05]/3:10)';
const CFI_WITH_JAPANESE = 'epubcfi(/6/4!/4/2/1[吾輩は猫である]:3)';
// 濁点を、別の文字（U+3099）で書いた形。NFC にそろえると、「が」1文字に変わってしまう
const CFI_WITH_DECOMPOSED_KANA = 'epubcfi(/6/4!/4/2/1[か\u3099]:3)';

describe('parseCfi', () => {
  it('位置・範囲・ID の補足・日本語の補足を、そのまま通す（正規化しない）', () => {
    for (const value of [
      CFI_POSITION,
      CFI_RANGE,
      CFI_WITH_ID,
      CFI_WITH_JAPANESE,
      CFI_WITH_DECOMPOSED_KANA,
    ]) {
      const result = parseCfi(value);
      expect(result, value).toStrictEqual({ ok: true, value });
    }
    const result = parseCfi(CFI_POSITION);
    if (result.ok) expectTypeOf(result.value).toEqualTypeOf<Cfi>();
  });

  it('epubcfi(/ で始まり ) で終わらないものは、不正', () => {
    const invalid: Record<string, string> = {
      空: '',
      本体がない: 'epubcfi()',
      閉じていない: 'epubcfi(/6/8!/4',
      接頭辞がない: '/6/8!/4/2',
      先頭の空白: ` ${CFI_POSITION}`,
      末尾の空白: `${CFI_POSITION} `,
      大文字: 'EPUBCFI(/6/8)',
      斜線で始まらない: 'epubcfi(6/8)',
      接頭辞の後ろに文字: 'xepubcfi(/6/8)',
      '）のあとに文字': `${CFI_POSITION}x`,
    };
    for (const [label, value] of Object.entries(invalid)) {
      expect(parseCfi(value).ok, label).toBe(false);
    }
  });

  it('制御文字（C0・DEL・C1）を含むものは、不正', () => {
    const controls: Record<string, string> = {
      NUL: '\u0000',
      タブ: '\t',
      改行: '\n',
      復帰: '\r',
      ESC: '\u001b',
      DEL: '\u007f',
      'C1（NEL）': '\u0085',
    };
    for (const [label, control] of Object.entries(controls)) {
      expect(parseCfi(`epubcfi(/6/8${control}/4)`).ok, `途中の${label}`).toBe(false);
      expect(parseCfi(`${CFI_POSITION}${control}`).ok, `末尾の${label}`).toBe(false);
      expect(parseCfi(`${control}${CFI_POSITION}`).ok, `先頭の${label}`).toBe(false);
    }
  });

  it('長さが CFI_MAX_LENGTH ちょうどなら通り、1つ超えると不正', () => {
    const frameLength = 'epubcfi(/)'.length;
    const atLimit = `epubcfi(/${'1'.repeat(CFI_MAX_LENGTH - frameLength)})`;
    expect(atLimit).toHaveLength(CFI_MAX_LENGTH);
    expect(parseCfi(atLimit)).toStrictEqual({ ok: true, value: atLimit });

    const overLimit = `epubcfi(/${'1'.repeat(CFI_MAX_LENGTH - frameLength + 1)})`;
    expect(overLimit).toHaveLength(CFI_MAX_LENGTH + 1);
    expect(parseCfi(overLimit).ok).toBe(false);
  });

  it('文字列でない値は、文字列に直さずに、不正（例外も出さない）', () => {
    const invalid: Record<string, unknown> = {
      数値: 123,
      null: null,
      undefined,
      '配列（有効な値が1つだけ入っている）': [CFI_POSITION],
      'String オブジェクト': new String(CFI_POSITION),
      'toString が有効な値を返すオブジェクト': { toString: () => CFI_POSITION },
      Symbol: Symbol('cfi'),
      BigInt: 10n,
    };
    for (const [label, value] of Object.entries(invalid)) {
      expect(() => parseCfi(value), label).not.toThrow();
      expect(parseCfi(value).ok, label).toBe(false);
    }
  });

  it('構文の入り口だけを見る：角括弧が閉じていなくても、段が何段でも、通す（位置が解けるかは、エンジンが決める）', () => {
    // 詳細設計§4.1。ここで段や括弧まで調べると、エンジンと規則が二重になり、食い違ったときに、読めるはずの位置を捨ててしまう
    expect(parseCfi('epubcfi(/6/8[)').ok).toBe(true);
    expect(parseCfi(`epubcfi(/6${'/2'.repeat(200)})`).ok).toBe(true);
  });

  it('不正のときは VALIDATION で、detail に入力の値を含めない', () => {
    const input = 'SECRET-書名-とても長い入力'.repeat(8);
    const error = errorOf(parseCfi(input));
    expect(error.code).toBe('VALIDATION');
    expect(error.detail.length).toBeGreaterThan(0);
    // 入力の値を、別の項目に入れていない
    expect(Object.keys(error).sort()).toStrictEqual(['code', 'detail']);
    expect(error.detail).not.toContain('SECRET');
    expect(error.detail).not.toContain('書名');
  });
});
