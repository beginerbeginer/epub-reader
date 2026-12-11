// 信頼できない入力（IPC の引数、保存ファイルの中身）を検査する関数が、共通で使う小さな部品（詳細設計§4.1、§6.4）。
// 失敗は `ValidationError`。`detail` には、何が不正かの種類だけを書き、入力の値は入れない：長い入力や、書名・本文の一部を、
// ログに残さないため。
import { err, ok } from './result.ts';
import type { Result } from './result.ts';
import type { ValidationError } from './types/errors.ts';

export type JsonRecord = Record<string, unknown>;

/** ふつうのオブジェクトか（`null`・配列は違う）。 */
export const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const invalid = (detail: string): ValidationError => ({ code: 'VALIDATION', detail });

/** 値の検査の失敗を、どの項目かが分かる `detail` に包み直す（値は入っていない）。 */
export const inField = (place: string, error: ValidationError): ValidationError =>
  invalid(`${place}: ${error.detail}`);

/**
 * オブジェクト自身の項目を読む。継承した項目（プロトタイプの鎖の上）は、ないものとして扱う。
 * あえてやらなかったこと：`value.name` と直接読むこと。IPC の引数は、構造化複製を通るので、鎖の上の項目は届かないが、
 * 関数の単体では、鎖の上に置かれた値を、入力として受けてしまう。読み方を1か所に決めて、どの入力でも同じにする。
 */
export const fieldOf = (record: JsonRecord, name: string): unknown =>
  Object.hasOwn(record, name) ? record[name] : undefined;

export type FieldResult<T> = Result<T, ValidationError>;

/** 項目ごとの検証関数。型 `T` のすべての項目に、1 つずつ持つ（コンパイル時に、項目の抜けを止める）。 */
export type FieldParsers<T> = { readonly [K in keyof T]-?: (value: unknown) => FieldResult<T[K]> };

/**
 * オブジェクトを、項目ごとに検証する。項目は、`parsers` の並びの順に調べ、最初に不正な項目の名前つきの失敗を返す。
 * 通ったときは、`parsers` にある項目だけを写した、新しいオブジェクトを返す（知らない項目と `__proto__` は、写さない）。
 */
export function parseFields<T extends object>(
  value: unknown,
  typeName: string,
  parsers: FieldParsers<T>,
): FieldResult<T> {
  if (!isRecord(value)) return err(invalid(`${typeName} は、オブジェクトでなければならない`));
  const parsed: Partial<T> = {};
  for (const name of Object.keys(parsers) as (keyof T & string)[]) {
    const field = parsers[name](fieldOf(value, name));
    if (!field.ok) return err(inField(name, field.error));
    parsed[name] = field.value;
  }
  return ok(parsed as T);
}
