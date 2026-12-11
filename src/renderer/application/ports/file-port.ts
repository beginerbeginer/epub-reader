// ファイルの選択・保存のポート（詳細設計§5.3）。
// ファイルのパスを renderer に渡さない（基本設計§8.1）。ダイアログとドロップの結果は、main が発行する使い捨ての識別子（token）。
// token は、発行から一定時間（TOKEN_TTL_MS。§13）で無効になり、1回使うと無効になる。
import type { Result } from '../../../shared/result.ts';
import type { AppError } from '../../../shared/types/errors.ts';
import type { ImportSource, OpenSource, SaveTarget } from '../../../shared/types/import.ts';

export interface FilePort {
  /** 取消は CANCELLED。 */
  pickEpubs(): Promise<Result<ImportSource[], AppError>>;
  /** ドロップされた File を main が扱える識別子に変える（preload で webUtils.getPathForFile を使う）。 */
  fromDroppedFiles(files: File[]): Promise<Result<ImportSource[], AppError>>;
  pickBackupZip(): Promise<Result<OpenSource, AppError>>;
  pickSaveTarget(
    kind: 'markdown' | 'backup',
    suggestedName: string,
  ): Promise<Result<SaveTarget, AppError>>;
  writeText(target: SaveTarget, text: string): Promise<Result<void, AppError>>;
}
