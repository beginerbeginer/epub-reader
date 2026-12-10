// 取り込みと、ファイルの選択・保存先の型（詳細設計§5.3、§9.1）。main と renderer の両方が使う。
import type { Book } from './book.ts';
import type { BookId } from './ids.ts';

/** 取り込みを拒否する理由。判定の順序は §9.2。 */
export type ImportRejectReason =
  | 'NOT_EPUB' // ZIPでない、mimetype が違う
  | 'CORRUPT' // ZIPが壊れている、container.xml・OPF・spine が読めない
  | 'UNSUPPORTED_VERSION' // EPUB 2 など
  | 'INVALID_VERSION' // 版値が不正
  | 'FIXED_LAYOUT' // 1項目でも固定レイアウト
  | 'DRM' // 識別できたDRM
  | 'UNKNOWN_PROTECTION' // 未知の暗号化
  | 'TOO_LARGE' // §13 の上限を超えた
  | 'DISK_FULL'
  | 'PERMISSION_DENIED';

/** 1冊ぶんの取り込みの結果。 */
export type ImportOutcome =
  | { status: 'imported'; book: Book; fileName: string }
  | { status: 'duplicate'; bookId: BookId; fileName: string }
  | { status: 'rejected'; reason: ImportRejectReason; fileName: string };

// ファイルの選択・ドロップ・保存先は、パスでなく、main が発行する使い捨ての識別子（token）で渡す（CLAUDE.md 7）。
// 3つとも形は同じ（token だけ）。用途ごとに別の名前にしたのは、ポートの引数を読むだけで、何のための token かが分かるようにするため。
// 構造が同じなので、取り込み元を保存先に渡すような取り違えは、型では止まらない。用途の照合は、main が token を消費するときに行う（§6.1。M2-05）。
export interface ImportSource {
  kind: 'token';
  token: string;
}
export interface OpenSource {
  kind: 'token';
  token: string;
}
export interface SaveTarget {
  kind: 'token';
  token: string;
}
