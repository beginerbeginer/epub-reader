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
