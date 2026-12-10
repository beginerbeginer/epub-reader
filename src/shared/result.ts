// 失敗を、例外でなく値で返すための型（詳細設計§5.1）。ポートと IPC の戻り値は、すべてこれにそろえる。
//
// map や flatMap のような、つなげて書くための関数は足さない。呼ぶ側は、`if (!result.ok)` で分けて、早く返す書き方にそろえる。
// つなげて書く関数があると、同じ処理の書き方が2通りになり、読む人が両方を覚えることになる。
// 例外のクラス（Error を継承したもの）にもしない。IPC を通ると、クラスの情報は失われ、スタックトレースは renderer に渡さない決まり（§6.1）。
// 値なら、そのまま渡せる。
export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

/** 成功を作る。値のない成功は `ok(undefined)`（`Result<void, E>`）。 */
export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });

/** 失敗を作る。 */
export const err = <E>(error: E): Result<never, E> => ({ ok: false, error });
