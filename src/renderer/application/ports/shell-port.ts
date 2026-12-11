// OS の機能のポート（詳細設計§5.3）。
import type { Result } from '../../../shared/result.ts';
import type { AppError } from '../../../shared/types/errors.ts';

export interface ShellPort {
  /** 利用者が明示的に選んだ外部リンク。main で http/https を再検証してからOSへ渡す。 */
  openExternal(url: string): Promise<Result<void, AppError>>;
  showDataFolder(): Promise<Result<void, AppError>>;
}
