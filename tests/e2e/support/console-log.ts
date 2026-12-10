import type { ConsoleMessage, Page } from '@playwright/test';

// 画面のコンソールの報告を、試験のあいだ、集めておく補助。本文の iframe（blob: の URL）の報告も、親のページに集まる。
// CSP や iframe の sandbox が、本の攻撃を止めたとき、止めた側が、コンソールに理由を出す。試験は、これを「攻撃が試みられ、
// 止められた」印として待ち、そのあとで、何も起きていないことを確かめる（待ち時間で、何も起きないことを確かめない）。
//
// あえてやらなかったこと：
// - 報告の種類（error・warning）や、出どころ（URL・行）を、記録して、絞り込むこと。文言（URL を含む）で絞れば足りる。
// - 集めた報告を、試験の失敗のときに、まとめて出すこと。待ちが時間切れになったときの理由は、待つ側のメッセージに書く。

export interface ConsoleLog {
  /** これまでの報告の文字を、古い順に。返した配列を書き換えても、記録は変わらない。 */
  texts(): string[];
  /**
   * 文字が `pattern` に合う報告の数。`pattern` に `g`・`y` を付けない（付けると、`test` が前回の位置を覚えていて、数がずれる）。
   */
  count(pattern: RegExp): number;
}

/** ページのコンソールの報告を集め始める。報告を出す操作（本を開くなど）の前に呼ぶ。 */
export function collectConsole(page: Page): ConsoleLog {
  const texts: string[] = [];
  page.on('console', (message: ConsoleMessage) => {
    texts.push(message.text());
  });
  return {
    texts: () => [...texts],
    count: (pattern) => texts.filter((text) => pattern.test(text)).length,
  };
}
