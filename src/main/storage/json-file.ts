// 保存する JSON ファイルの書き込みと読み取り（詳細設計§8.1）。書き込みは、インデント 2・末尾に改行（利用者が Finder で開いても
// 読める形）で、原子的に置き換える（§8.2）。データフォルダを開く処理（`data-folder.ts`）と、蔵書の索引（`library-store.ts`）と、
// 取り込みの初期の userdata（`import/register.ts`）と、読書データの書き手（`userdata-store.ts`）が、同じ書き方をそろえるために使う。
// 読み取りは、データフォルダを開く処理と、読書データの書き手が、同じ失敗の分け方をそろえるために使う。
import { readFile } from 'node:fs/promises';
import { err, ok } from '../../shared/result.ts';
import type { Result } from '../../shared/result.ts';
import type { AppError } from '../../shared/types/errors.ts';
import { appErrorOf, errnoCodeOf, writeFileAtomic } from './atomic-write.ts';
import type { AtomicFs } from './atomic-write.ts';

/** JSON のインデント。 */
const JSON_INDENT = 2;

export const writeJsonFile = (
  path: string,
  value: unknown,
  fs?: AtomicFs,
): Promise<Result<void, AppError>> =>
  writeFileAtomic(path, `${JSON.stringify(value, null, JSON_INDENT)}\n`, fs);

/**
 * JSON のファイルを読む。ないときは `NOT_FOUND`、JSON として読めないときは `VALIDATION`、
 * それ以外の失敗（フォルダだった、権限がないなど）は、§8.2 と同じ対応の AppError。
 */
export async function readJsonFile(path: string): Promise<Result<unknown, AppError>> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    return err(errnoCodeOf(error) === 'ENOENT' ? { code: 'NOT_FOUND' } : appErrorOf(error));
  }
  try {
    return ok(JSON.parse(text) as unknown);
  } catch {
    return err({ code: 'VALIDATION', detail: 'JSON が読めない' });
  }
}
