// メモリ用のポートに渡す、初期データ（詳細設計§11.1）。UI 試験と開発サーバーが使う。
import type { ReaderEngine } from '../../application/ports/reader-engine.ts';
import type { Book } from '../../../shared/types/book.ts';
import type { IsoDateTime } from '../../../shared/types/ids.ts';
import type { ImportOutcome } from '../../../shared/types/import.ts';
import type { Settings } from '../../../shared/types/settings.ts';
import type { BookUserData } from '../../../shared/types/user-data.ts';

export interface MemorySeedBook {
  book: Book;
  /** 本の中身。`bookUrl` が `blob:` の URL にする。なければ、中身が空。 */
  epub?: Uint8Array<ArrayBuffer>;
  /** 表紙の画像。`coverUrl` が `blob:` の URL にする。なければ、`coverUrl` は `null`（M3-03c）。 */
  cover?: { bytes: Uint8Array<ArrayBuffer>; mediaType: string };
  /** なければ、空（位置なし・しおりなし・注釈なし）。 */
  userData?: BookUserData;
}

export interface MemorySeed {
  /** 蔵書（入れた順）。 */
  books?: MemorySeedBook[];
  /** なければ `DEFAULT_SETTINGS`。 */
  settings?: Settings;
  /** token ごとの、`importBooks` の結果。使った token は、1回で無効になる。 */
  imports?: Record<string, ImportOutcome>;
  /** `clock` が返す日時。なければ、現在の日時。 */
  now?: IsoDateTime;
  /** なければ、`createEngine` を呼ぶと例外（組み立ての誤りなので、Result にしない）。 */
  createEngine?: () => ReaderEngine;
}
