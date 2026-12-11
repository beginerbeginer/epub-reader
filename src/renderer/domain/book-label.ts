import { ALT_COVER_TITLE_CHARS } from '../../shared/constants.ts';

// 蔵書のカードの文字（詳細設計§11.7。UI設計書§3.1）。
//
// あえてやらなかったこと：
// - 著者の名前の整形（空白・全角半角）。取り込みの `tidyBibliography`（§9.8.3）の仕事で、画面に出す側で、もう一度整えると、
//   保存された値と、画面の値が食い違う。
// - コードポイントや UTF-16 の単位での切り出し。結合文字・異体字セレクタをつないだ漢字（葛・辻・吉など）・ZWJ の絵文字を割って、
//   代替表紙に、欠けた文字が出る。見た目の 1 文字（書記素クラスター）で数える。
// - 書記素の分け方の自作。規格（UAX #29）の定義を、実行環境の `Intl.Segmenter` が持っている。
// - 進捗を、小数点以下まで出すこと（35.6%）。カードの一覧で、1% 未満の差は、読み取れない。
// - 100% を「読了」と書くこと。100% は、読書位置が最後にあるだけで、読み終えたかは、別の話（FR にない）。
// - 99.5% 以上を、99% に切り捨てること。四捨五入で 100% に見える位置を、99% と書くと、棒の長さと文字が食い違う。

const AUTHORS_UNKNOWN_LABEL = '著者不明';
// 書き出しの「著者: …」（§12.2）と同じ区切り
const AUTHORS_SEPARATOR = '、';

// 書記素の分け方に、言語ごとの違いは（実質）ない。実行する環境の既定の言語に任せず、日本語に決めておく
const graphemeSegmenter = new Intl.Segmenter('ja', { granularity: 'grapheme' });

/** カードの著者の行。著者が 0 件なら「著者不明」（FR-LIB-02）。 */
export function authorsLabel(authors: readonly string[]): string {
  return authors.length === 0 ? AUTHORS_UNKNOWN_LABEL : authors.join(AUTHORS_SEPARATOR);
}

/** 代替表紙に描く文字。書名の先頭の、`ALT_COVER_TITLE_CHARS` 文字（見た目の 1 文字を数える）。 */
export function altCoverText(title: string): string {
  let text = '';
  let count = 0;
  for (const { segment } of graphemeSegmenter.segment(title)) {
    if (count === ALT_COVER_TITLE_CHARS) {
      break;
    }
    text += segment;
    count += 1;
  }
  return text;
}

/** 進捗（0〜1）を、百分率にする倍率。 */
const PERCENT = 100;
const UNREAD_LABEL = '未読';

/**
 * 進捗（0〜1）を、0〜100 の整数の百分率にする（四捨五入）。範囲の外は、0 か 100 に丸める。`NaN` は 0。
 * 棒の長さにも使うので、壊れた値が来ても、棒の幅が、0〜100 に収まるようにする。
 */
export function progressPercent(progress: number): number {
  if (Number.isNaN(progress)) {
    return 0;
  }
  return Math.min(Math.max(Math.round(progress * PERCENT), 0), PERCENT);
}

/** カードの進捗の文字。進捗がなければ（読書位置のない本）「未読」。あれば、整数の百分率に「%」（0 は「0%」）。 */
export function progressLabel(progress: number | undefined): string {
  return progress === undefined ? UNREAD_LABEL : `${String(progressPercent(progress))}%`;
}
