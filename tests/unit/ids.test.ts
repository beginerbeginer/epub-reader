import { randomUUID } from 'node:crypto';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { CFI_MAX_LENGTH } from '../../src/shared/constants.ts';
import type { ValidationError } from '../../src/shared/types/errors.ts';
import {
  parseAnnotationId,
  parseBookId,
  parseBookmarkId,
  parseCfi,
  parseGenerationId,
  parseIsoDateTime,
} from '../../src/shared/types/ids.ts';
import type {
  AnnotationId,
  BookId,
  BookmarkId,
  Cfi,
  GenerationId,
  IsoDateTime,
} from '../../src/shared/types/ids.ts';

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

const VALID_GENERATION_ID = '20261211T093000Z-3fa9c2d1';

describe('parseGenerationId', () => {
  it('<UTC の日時>-<16進8桁> を、そのまま通す', () => {
    const result = parseGenerationId(VALID_GENERATION_ID);
    expect(result).toStrictEqual({ ok: true, value: VALID_GENERATION_ID });
    if (result.ok) expectTypeOf(result.value).toEqualTypeOf<GenerationId>();
    // 境界：すべて 0、すべて 9 と f
    expect(parseGenerationId('00000000T000000Z-00000000').ok).toBe(true);
    expect(parseGenerationId('99999999T999999Z-ffffffff').ok).toBe(true);
  });

  it('桁の違い、大文字、記号の欠け、16進でない文字は、不正', () => {
    const invalid: Record<string, string> = {
      空: '',
      日付が7桁: '2026121T093000Z-3fa9c2d1',
      日付が9桁: '202612111T093000Z-3fa9c2d1',
      時刻が5桁: '20261211T09300Z-3fa9c2d1',
      時刻が7桁: '20261211T0930000Z-3fa9c2d1',
      乱数が7桁: '20261211T093000Z-3fa9c2d',
      乱数が9桁: '20261211T093000Z-3fa9c2d1a',
      乱数が大文字の16進: '20261211T093000Z-3FA9C2D1',
      '乱数が16進でない（g）': '20261211T093000Z-3fa9c2dg',
      Tが小文字: '20261211t093000Z-3fa9c2d1',
      Zが小文字: '20261211T093000z-3fa9c2d1',
      Zがない: '20261211T093000-3fa9c2d1',
      Tがない: '20261211093000Z-3fa9c2d1',
      ハイフンがない: '20261211T093000Z3fa9c2d1',
      '全角の数字（日付）': '２０２６１２１１T093000Z-3fa9c2d1',
    };
    for (const [label, value] of Object.entries(invalid)) {
      expect(parseGenerationId(value).ok, label).toBe(false);
    }
  });

  it('前後の余分な文字・改行・NUL、斜線とドット（パスの組み立てに使うため）は、不正', () => {
    const invalid: Record<string, string> = {
      先頭の空白: ` ${VALID_GENERATION_ID}`,
      末尾の空白: `${VALID_GENERATION_ID} `,
      末尾の改行: `${VALID_GENERATION_ID}\n`,
      末尾のNUL: `${VALID_GENERATION_ID}\u0000`,
      末尾に斜線とドット: `${VALID_GENERATION_ID}/..`,
      親へたどる形: `../${VALID_GENERATION_ID}`,
      バックスラッシュ: `${VALID_GENERATION_ID}\\x`,
      別の世代を2つ: `${VALID_GENERATION_ID}${VALID_GENERATION_ID}`,
      ドット1つ: '.',
      ドット2つ: '..',
    };
    for (const [label, value] of Object.entries(invalid)) {
      expect(parseGenerationId(value).ok, label).toBe(false);
    }
  });

  it('文字列でない値は、文字列に直さずに、不正（例外も出さない）', () => {
    const invalid: Record<string, unknown> = {
      数値: 20261211,
      null: null,
      undefined,
      '配列（有効な値が1つだけ入っている）': [VALID_GENERATION_ID],
      'String オブジェクト': new String(VALID_GENERATION_ID),
      'toString が有効な値を返すオブジェクト': { toString: () => VALID_GENERATION_ID },
      Symbol: Symbol('generation'),
    };
    for (const [label, value] of Object.entries(invalid)) {
      expect(() => parseGenerationId(value), label).not.toThrow();
      expect(parseGenerationId(value).ok, label).toBe(false);
    }
  });

  it('不正のときは VALIDATION で、detail に入力の値を含めない', () => {
    const error = errorOf(parseGenerationId('SECRET-世代'.repeat(8)));
    expect(error.code).toBe('VALIDATION');
    expect(error.detail.length).toBeGreaterThan(0);
    expect(Object.keys(error).sort()).toStrictEqual(['code', 'detail']);
    expect(error.detail).not.toContain('SECRET');
    expect(error.detail).not.toContain('世代');
  });
});

describe('parseIsoDateTime', () => {
  it('Z・±hh:mm・小数の秒つきを、そのまま通す', () => {
    for (const value of [
      '2026-12-11T09:30:00Z',
      '2026-12-11T18:30:00+09:00',
      '2026-12-11T09:30:00-05:30',
      '2026-12-11T09:30:00.123Z',
      '2026-12-11T09:30:00.123456+09:00',
      '1970-01-01T00:00:00Z',
    ]) {
      expect(parseIsoDateTime(value), value).toStrictEqual({ ok: true, value });
    }
    const result = parseIsoDateTime('2026-12-11T09:30:00Z');
    if (result.ok) expectTypeOf(result.value).toEqualTypeOf<IsoDateTime>();
  });

  it('タイムゾーンなし、日付だけ、区切りが空白、桁の違い、前後の余分な文字は、不正', () => {
    const invalid: Record<string, string> = {
      空: '',
      タイムゾーンなし: '2026-12-11T09:30:00',
      日付だけ: '2026-12-11',
      区切りが空白: '2026-12-11 09:30:00Z',
      秒がない: '2026-12-11T09:30Z',
      月が1桁: '2026-1-11T09:30:00Z',
      年が2桁: '26-12-11T09:30:00Z',
      小数の秒に数字がない: '2026-12-11T09:30:00.Z',
      オフセットに分がない: '2026-12-11T09:30:00+09',
      オフセットのコロンがない: '2026-12-11T09:30:00+0900',
      先頭の空白: ' 2026-12-11T09:30:00Z',
      末尾の空白: '2026-12-11T09:30:00Z ',
      末尾の改行: '2026-12-11T09:30:00Z\n',
      末尾に文字: '2026-12-11T09:30:00Zx',
      Tが小文字: '2026-12-11t09:30:00Z',
      zが小文字: '2026-12-11T09:30:00z',
      全角の数字: '２０２６-12-11T09:30:00Z',
    };
    for (const [label, value] of Object.entries(invalid)) {
      expect(parseIsoDateTime(value).ok, label).toBe(false);
    }
  });

  it('13月・25時・60分など、日時として読めないものは、不正。2月30日は通す（暦の検査はしない。詳細設計§4.1）', () => {
    expect(parseIsoDateTime('2026-13-01T00:00:00Z').ok).toBe(false);
    expect(parseIsoDateTime('2026-12-11T25:00:00Z').ok).toBe(false);
    expect(parseIsoDateTime('2026-12-11T09:60:00Z').ok).toBe(false);
    expect(parseIsoDateTime('2026-00-11T09:30:00Z').ok).toBe(false);
    expect(parseIsoDateTime('2026-02-30T00:00:00Z').ok).toBe(true);
  });

  it('文字列でない値は、文字列に直さずに、不正（例外も出さない）', () => {
    const invalid: Record<string, unknown> = {
      数値: 1796981400000,
      null: null,
      undefined,
      Date: new Date(0),
      'String オブジェクト': new String('2026-12-11T09:30:00Z'),
      'toString が有効な値を返すオブジェクト': { toString: () => '2026-12-11T09:30:00Z' },
    };
    for (const [label, value] of Object.entries(invalid)) {
      expect(() => parseIsoDateTime(value), label).not.toThrow();
      expect(parseIsoDateTime(value).ok, label).toBe(false);
    }
  });

  it('不正のときは VALIDATION で、detail に入力の値を含めない', () => {
    const error = errorOf(parseIsoDateTime('SECRET-機密'.repeat(8)));
    expect(error.code).toBe('VALIDATION');
    expect(error.detail.length).toBeGreaterThan(0);
    expect(Object.keys(error).sort()).toStrictEqual(['code', 'detail']);
    expect(error.detail).not.toContain('SECRET');
    expect(error.detail).not.toContain('機密');
  });
});

describe('parseBookmarkId・parseAnnotationId（M2-05a）', () => {
  const VALID_UUID = '3b241101-e2bb-4255-8caf-4136c566a962';
  const RANDOM_UUID_COUNT = 50;

  it('crypto.randomUUID() が作る形（小文字、バージョン 4）を、そのまま通す', () => {
    for (let count = 0; count < RANDOM_UUID_COUNT; count += 1) {
      const id = randomUUID();
      expect(parseBookmarkId(id)).toStrictEqual({ ok: true, value: id });
      expect(parseAnnotationId(id)).toStrictEqual({ ok: true, value: id });
    }
    const bookmark = parseBookmarkId(VALID_UUID);
    const annotation = parseAnnotationId(VALID_UUID);
    if (bookmark.ok) expectTypeOf(bookmark.value).toEqualTypeOf<BookmarkId>();
    if (annotation.ok) expectTypeOf(annotation.value).toEqualTypeOf<AnnotationId>();
  });

  it('大文字、バージョンが4でない、バリアントが違う、ハイフンの位置・長さの違い、前後の空白・改行、空は、不正', () => {
    const invalid: Record<string, string> = {
      大文字: VALID_UUID.toUpperCase(),
      一部だけ大文字: `3B${VALID_UUID.slice(2)}`,
      'バージョンが 1': '3b241101-e2bb-1255-8caf-4136c566a962',
      'バージョンが 5': '3b241101-e2bb-5255-8caf-4136c566a962',
      'バリアントが c': '3b241101-e2bb-4255-ccaf-4136c566a962',
      'バリアントが 7': '3b241101-e2bb-4255-7caf-4136c566a962',
      ハイフンなし: VALID_UUID.replaceAll('-', ''),
      ハイフンの位置が違う: '3b2411-01e2bb-4255-8caf-4136c566a962',
      '35文字': VALID_UUID.slice(1),
      '37文字': `${VALID_UUID}0`,
      '16進でない文字': `g${VALID_UUID.slice(1)}`,
      前に空白: ` ${VALID_UUID}`,
      後ろに改行: `${VALID_UUID}\n`,
      波括弧つき: `{${VALID_UUID}}`,
      空: '',
    };
    // 5 つのグループのうち、1 つだけを大文字にした形（正規表現の、グループごとの文字の集合を、1 つずつ確かめる）
    const groups = VALID_UUID.split('-');
    for (const [index, group] of groups.entries()) {
      if (group.toUpperCase() === group) continue; // 数字だけのグループは、大文字にしても、同じ
      const upper = groups.map((each, position) =>
        position === index ? group.toUpperCase() : each,
      );
      invalid[`${String(index + 1)} 番目のグループだけ大文字`] = upper.join('-');
    }
    for (const [name, value] of Object.entries(invalid)) {
      for (const parse of [parseBookmarkId, parseAnnotationId]) {
        const error = errorOf(parse(value));
        expect(error.code, name).toBe('VALIDATION');
        if (value !== '') expect(error.detail, name).not.toContain(value);
      }
    }
  });

  it('文字列でない値は、文字列に直さずに、不正（toString を持つオブジェクト、配列、数値、null）', () => {
    const toStringCalls: string[] = [];
    const sneaky = {
      toString: () => {
        toStringCalls.push('呼ばれた');
        return VALID_UUID;
      },
    };
    for (const value of [sneaky, [VALID_UUID], 42, null, undefined, true, {}]) {
      expect(parseBookmarkId(value).ok).toBe(false);
      expect(parseAnnotationId(value).ok).toBe(false);
    }
    expect(toStringCalls).toStrictEqual([]);
  });

  it('不正の detail は、種類だけで、入力の値を含まない', () => {
    const marker = 'SECRET-MARKER-5d1e';
    expect(errorOf(parseBookmarkId(marker)).detail).not.toContain(marker);
    expect(errorOf(parseAnnotationId(marker)).detail).not.toContain(marker);
    expect(errorOf(parseBookmarkId(marker)).detail).toContain('BookmarkId');
    expect(errorOf(parseAnnotationId(marker)).detail).toContain('AnnotationId');
  });
});
