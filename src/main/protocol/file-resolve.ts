import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, sep } from 'node:path';

// ルートの下のファイルを探す（詳細設計§7.3 の 6〜7）。シンボリックリンクを解決したあとが、ルートの下にあるかを見る。

export type FileLookup =
  | { readonly kind: 'file'; readonly path: string; readonly size: number }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'not-found' };

const FORBIDDEN = { kind: 'forbidden' } as const;
const NOT_FOUND = { kind: 'not-found' } as const;

// 「ない」とみなすエラー：ない、途中がフォルダでない、リンクが輪になっている、名前が長すぎる。
// リンクが切れているときも、ENOENT で、ここに入る。それ以外（権限、引数の不正など）は、握りつぶさず、呼び出し元へ返す
const NOT_FOUND_CODES: ReadonlySet<string> = new Set([
  'ENOENT',
  'ENOTDIR',
  'ELOOP',
  'ENAMETOOLONG',
]);

function isNotFoundError(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    NOT_FOUND_CODES.has(error.code)
  );
}

async function orNull<T>(operation: Promise<T>): Promise<T | null> {
  try {
    return await operation;
  } catch (error) {
    if (isNotFoundError(error)) return null;
    throw error;
  }
}

/**
 * `root` の下の、`segments` が指す通常のファイルを探す。
 *
 * ルートも、シンボリックリンクを解決して比べる。ルートがリンクの下にあるとき、解決していないルートと比べると、
 * 正しい要求を断ってしまう（macOS では `/var` が `/private/var` への別名で、`os.tmpdir()` もそこを通る）。
 * 返すパスは、解決したあとのもの。確かめたものを、そのまま読む。
 *
 * あえてやらなかったこと：確かめたあとの、リンクの差し替え（確認と読み込みの時間差）の防止。
 * データフォルダは利用者だけが書ける。
 */
export async function findFileUnderRoot(
  root: string,
  segments: readonly string[],
): Promise<FileLookup> {
  // 相対パスは、カレントフォルダからの解決に、すり替わる。呼び出し側の誤りなので、「ない」ではなく、エラーにする
  if (!isAbsolute(root)) throw new Error('root must be an absolute path');
  // 名前の並びが空なのは、ルート自身。ファイルではない
  if (segments.length === 0) return NOT_FOUND;

  const realRoot = await orNull(realpath(root));
  if (realRoot === null) return NOT_FOUND;
  const target = await orNull(realpath(join(root, ...segments)));
  if (target === null) return NOT_FOUND;

  // 区切りを足して比べる（`/data/root` の前方一致だと、兄弟の `/data/root-evil` が通る）
  const prefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`;
  if (!target.startsWith(prefix)) return FORBIDDEN;

  const info = await orNull(stat(target));
  return info?.isFile() === true ? { kind: 'file', path: target, size: info.size } : NOT_FOUND;
}
