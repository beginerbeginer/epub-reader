// 保存する JSON ファイルの書き込み（詳細設計§8.1）：インデント 2・末尾に改行（利用者が Finder で開いても読める形）で、
// 原子的に置き換える（§8.2）。データフォルダを開く処理（`data-folder.ts`）と、蔵書の索引（`library-store.ts`）と、
// 取り込みの初期の userdata（`import/register.ts`）が、同じ書き方をそろえるために使う。
import type { Result } from '../../shared/result.ts';
import type { AppError } from '../../shared/types/errors.ts';
import { writeFileAtomic } from './atomic-write.ts';
import type { AtomicFs } from './atomic-write.ts';

/** JSON のインデント。 */
const JSON_INDENT = 2;

export const writeJsonFile = (
  path: string,
  value: unknown,
  fs?: AtomicFs,
): Promise<Result<void, AppError>> =>
  writeFileAtomic(path, `${JSON.stringify(value, null, JSON_INDENT)}\n`, fs);
