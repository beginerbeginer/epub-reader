import type { ImportOutcome, ImportRejectReason } from '../../shared/types/import.ts';
import type { ImportProgress } from '../state/library-store.ts';

// 画面に出す文言（UI設計書§3.1・§8）。いまは、蔵書の画面（M3-03c・M3-04b1）が使う分だけ。
//
// あえてやらなかったこと：
// - UI設計書§8 の表の全部（失敗の種類ごとの文言）を、ここに入れること。表にない種類（`VALIDATION`・`NOT_FOUND`・
//   `CANCELLED`・`IMPORT_REJECTED`）の文言は、決まっていない。通知帯（M3-15）が、表の全体と、表にない種類の扱いを
//   決めるときに、まとめて作る。ここで一部だけ作ると、あとで、2 か所に分かれる。
// - 文言の多言語化。日本語の個人用アプリで、言語は 1 つ（要件にない）。

/** 蔵書の画面の文言（UI設計書§3.1）。 */
export const LIBRARY_MESSAGES = {
  loading: '読み込み中…',
  empty: 'EPUBファイルをここにドロップするか、［取り込む］を選んでください',
  loadFailed: '蔵書を読み込めませんでした',
  retry: '再試行',
  importButton: '取り込む',
  dropHere: 'ドロップして取り込む',
} as const;

/** 保存形式の版が新しいとき（`SCHEMA_UNKNOWN`）の案内（UI設計書§8）。 */
export const SCHEMA_UNKNOWN_MESSAGE =
  'このデータは新しい版のアプリで作られています。アプリを更新してください。データは変更していません';

/**
 * 取り込み中の進行表示の文言（UI設計書§3.1「S-01 の取り込みの入口」）。「全部の冊数、冊中、いま何冊目か、冊目」をつなげる。
 * 例：「3冊中2冊目」。1 冊だけでも「1冊中1冊目」。数字は、半角で、区切りなし。
 */
export function importProgressMessage(progress: ImportProgress): string {
  return `${String(progress.total)}冊中${String(progress.current)}冊目`;
}

/** D-01 取り込み結果の、見出しと［閉じる］の文言（UI設計書§3.5）。 */
export const IMPORT_RESULT_MESSAGES = {
  title: '取り込み結果',
  close: '閉じる',
} as const;

/** 取り込めなかった理由ごとの文言（UI設計書§8）。理由の 10 種類のすべてに、文言がある（型が、過不足を許さない）。 */
export const IMPORT_REJECT_MESSAGES: Readonly<Record<ImportRejectReason, string>> = {
  NOT_EPUB: 'EPUBファイルではありません',
  CORRUPT: 'EPUBが壊れているか、構造を読み取れません',
  UNSUPPORTED_VERSION: '対応していない版のEPUBです（EPUB 3だけに対応しています）',
  INVALID_VERSION: 'EPUBの版の指定が正しくありません',
  FIXED_LAYOUT: '固定レイアウトのEPUBには対応していません',
  DRM: 'DRMで保護されたEPUBは開けません',
  UNKNOWN_PROTECTION: '対応していない方法で保護されたEPUBです',
  TOO_LARGE: 'ファイルが大きすぎます',
  DISK_FULL: 'ディスクの空き容量が足りません',
  PERMISSION_DENIED: 'ファイルを読み書きする権限がありません',
};

/**
 * D-01 の 1 行の結果の文言（UI設計書§3.5）。取り込めた（`imported`）：「追加しました」。すでにある（`duplicate`）：
 * 「すでに蔵書にあります」。取り込めなかった（`rejected`）：「取り込めません：」に、理由の文言を続ける。
 */
export function importOutcomeMessage(outcome: ImportOutcome): string {
  switch (outcome.status) {
    case 'imported':
      return '追加しました';
    case 'duplicate':
      return 'すでに蔵書にあります';
    case 'rejected':
      return `取り込めません：${IMPORT_REJECT_MESSAGES[outcome.reason]}`;
  }
}
