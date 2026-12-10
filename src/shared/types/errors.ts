// 失敗の型（詳細設計§5.1）。ポートと IPC の `Result` の、失敗の側に入れる。
import type { ImportRejectReason } from './import.ts';

/** 利用者に見せる失敗の種類。表示文言は UI設計書 §「メッセージ一覧」。 */
export type AppErrorCode =
  | 'VALIDATION' // 入力値が不正
  | 'NOT_FOUND' // 対象の本・注釈がない
  | 'DISK_FULL'
  | 'PERMISSION_DENIED'
  | 'IO' // その他の読み書き失敗
  | 'IMPORT_REJECTED' // §9 の判定で拒否
  | 'BACKUP_INVALID' // 復元するZIPが不正
  | 'SCHEMA_UNKNOWN' // 未知の保存形式の版
  | 'CANCELLED' // 利用者がダイアログで取消
  | 'BUSY' // 排他中（復元中など）
  | 'ENGINE'; // 描画エンジンの失敗

export interface AppError {
  code: AppErrorCode;
  /** ログ用。画面には出さない。 */
  detail?: string;
  rejectReason?: ImportRejectReason;
}

/**
 * 入力値の検証の失敗（詳細設計§4.1）。AppError の1つなので、そのまま AppError として返せる。
 * detail には、何が不正かの種類だけを書き、入力の値は入れない。長い入力や、書名・本文の一部を、ログに残さないため。
 */
export interface ValidationError extends AppError {
  code: 'VALIDATION';
  detail: string;
}
