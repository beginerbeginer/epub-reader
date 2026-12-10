import type { Page } from '@playwright/test';
import axeCore from 'axe-core';

// 本文（foliate-js が作る blob: の iframe の中の文書）を、axe-core で検査する補助（SP-05 ⑩。詳細設計§7.2、UI設計§9.3）。
// axe-core は、ホストの画面（親）の世界で動かす。本体（`axeCore.source`）を、`(function (window) { … })(本文の window)` で
// 包んで評価すると、axe-core は、本文の `window` と `document` を、自分の世界として使い、タイマーなどの道具は、ホストのものを
// 使う。そのため、本文の iframe の `sandbox` に `allow-scripts` があっても、無くても、同じように動く。
// 結果は、違反（violations）・要確認（incomplete）・合格（passes）の3つ。色の対照の規則は、前景・背景・比も返す。
// 呼ぶ側は、違反だけでなく、要確認も空であることを確かめる。本文の文書の背景が透明だと、白い文字は、違反にならず、
// 要確認（前景も背景も白で、比が 1）に回る。違反の数だけを見ると、白い文字が、見えないまま通ってしまう。
//
// あえてやらなかったこと：
// - axe-core を、本文のフレームの中で動かすこと。`allow-scripts` を外した本文では、フレームの中のタイマー
//   （`setTimeout`・`requestAnimationFrame`）が動かない。axe-core の `run` は、タイマーを使うので、いつまでも終わらない
//   （マイクロタスクは動く）。いまの `allow-scripts` 付きの本文では動くが、外す計画（M3-06）と両立しないので、採らない。
// - `@axe-core/playwright` の `AxeBuilder` で、本文を検査すること。既定の経路は、Electron では、検査用の新しいページを作る
//   段階（`Target.createTarget`）で、「Not supported」で落ちる。`setLegacyMode()` なら動くが、foliate-js は、本文の
//   描画を、閉じた Shadow DOM の中に入れているので、検査できるのは、ホストの画面の要素だけで、本文は見えない。
//   ただし、`AxeBuilder` は、ホストの画面（本文ではない部分）の検査には使える。
// - 本文の `document` を、ホストの世界へ普通に入れた axe-core の `run` へ、そのまま渡すこと。axe-core は、渡された値が、
//   自分の `window` の `Node` かを調べる。本文の文書は、別の世界の値として弾かれ、「axe.run arguments are invalid」になる。
//   だから、`window` を、本文のものにして包む。
// - axe-core の結果を、そのまま返すこと。結果の中には、要素の HTML や、説明の長い文章が入っていて、試験が読むのは、
//   規則のID・要素の位置・色の対照だけ。必要な部分だけを取り出して返す。
// - 入れたことを、覚えておくこと（モジュールの変数など）。章を移ると、本文の文書は作り直されるので、覚えた状態は古くなる。
//   呼ぶたびに、本文の `window` に `axe` があるかを確かめ、無ければ入れる。
// - 取り込んだ axe-core の名前を `axe` にすること。評価用の関数の中の `axe` が、取り込んだ束縛と取り違えられて、
//   ページの中で `_axe is not defined` になる。取り込みは `axeCore` とし、ページの中では、本文の `window` の `axe` として触る。
// - 確認用のページ（`e2eHost`）に頼らずに、本文の `window` へ届くこと。本文の iframe は、閉じた Shadow DOM の中にあり、
//   ホストの世界から、普通の DOM の経路では、取れない。アダプタ（M3-06）ができたら、アダプタが出す、試験用の入口に置き換える。

/** 検査の指定。 */
export interface AnalyzeOptions {
  /** 動かす規則のID。省略すると、axe-core の既定の規則すべて。 */
  readonly rules?: readonly string[];
}

/** 色の対照の規則（color-contrast）が、1つの要素について返した細目。 */
export interface ContrastDetail {
  /** 前景（文字）の色。`#rrggbb` の形。求められなかったときは null。 */
  readonly foreground: string | null;
  /** 背景の色。`#rrggbb` の形。求められなかったときは null。 */
  readonly background: string | null;
  /** 対照の比（1〜21）。求められなかったときは null。 */
  readonly contrastRatio: number | null;
  /** 要確認になった理由（例：`equalRatio`、`bgImage`）。理由がないときは null。 */
  readonly messageKey: string | null;
}

/** 規則に当てはまった、1つの要素。 */
export interface AxeNode {
  /** 要素の位置を表すセレクタ（入れ子のときは、空白で区切る）。 */
  readonly target: string;
  /** 色の対照の規則の細目。色の対照の規則以外のときは null。 */
  readonly contrast: ContrastDetail | null;
}

/** 1つの規則の結果。 */
export interface AxeRuleResult {
  readonly id: string;
  readonly nodes: readonly AxeNode[];
}

/** 本文の検査の結果。 */
export interface BookAnalysis {
  readonly violations: readonly AxeRuleResult[];
  readonly incomplete: readonly AxeRuleResult[];
  readonly passes: readonly AxeRuleResult[];
}

/** 本文の `window` の、使う部分。axe-core が入ると、`axe` が付く。 */
interface BookWindow {
  readonly axe?: {
    run(context: unknown, options: Record<string, unknown>): Promise<unknown>;
  };
}

/** 確認用のページ（ホスト）の `globalThis` の、使う部分（詳細設計§7.1）。 */
interface BookHostGlobals {
  readonly e2eHost?: {
    readonly view: {
      readonly renderer: {
        getContents(): readonly {
          readonly doc: object & { readonly defaultView: BookWindow | null };
        }[];
      };
    };
  };
}

/** ホストの世界で、本文の `window` を指す式（axe-core を、本文の `window` を世界にして評価するときに使う）。 */
const BOOK_WINDOW_EXPRESSION = 'globalThis.e2eHost.view.renderer.getContents()[0].doc.defaultView';

/** 本文の `window` に、axe-core が入っているか。 */
function hasAxe(window: Page): Promise<boolean> {
  return window.evaluate(() => {
    const host = (globalThis as unknown as BookHostGlobals).e2eHost;
    if (host === undefined) throw new Error('確認用のページが、開かれていない');
    return host.view.renderer.getContents()[0]?.doc.defaultView?.axe !== undefined;
  });
}

/**
 * 本文の文書を、axe-core で検査して、結果を返す。本文の `window` に、axe-core が無ければ入れる。
 * 本文の `sandbox` の `allow-scripts` の有無と、CSP は、関わらない（評価は、ホストの世界で、CDP 経由で行う）。
 */
export async function analyzeBook(
  window: Page,
  options: AnalyzeOptions = {},
): Promise<BookAnalysis> {
  if (!(await hasAxe(window))) {
    await window.evaluate(`(function (window) {\n${axeCore.source}\n})(${BOOK_WINDOW_EXPRESSION})`);
  }
  return window.evaluate(async (rules) => {
    // この関数は、そのままの形でページへ送られる。ここより外の名前（取り込みや定数）は、ページの中では見えない
    interface RawCheck {
      readonly id: string;
      readonly data?: Record<string, unknown> | null;
    }
    interface RawNode {
      readonly target: readonly unknown[];
      readonly any: readonly RawCheck[];
      readonly all: readonly RawCheck[];
      readonly none: readonly RawCheck[];
    }
    interface RawRule {
      readonly id: string;
      readonly nodes: readonly RawNode[];
    }
    interface RawResults {
      readonly violations: readonly RawRule[];
      readonly incomplete: readonly RawRule[];
      readonly passes: readonly RawRule[];
    }

    const host = (globalThis as unknown as BookHostGlobals).e2eHost;
    if (host === undefined) throw new Error('確認用のページが、開かれていない');
    const content = host.view.renderer.getContents()[0];
    if (content === undefined) throw new Error('本文が、まだ無い');
    const bookWindow = content.doc.defaultView;
    if (bookWindow?.axe === undefined) throw new Error('axe-core が、本文の window に無い');

    const runOptions = rules === null ? {} : { runOnly: { type: 'rule', values: [...rules] } };
    const raw = (await bookWindow.axe.run(content.doc, runOptions)) as RawResults;

    const toText = (value: unknown): string | null => (typeof value === 'string' ? value : null);
    const toNumber = (value: unknown): number | null => (typeof value === 'number' ? value : null);

    const convert = (rule: RawRule) => ({
      id: rule.id,
      nodes: rule.nodes.map((node) => {
        const check = [...node.any, ...node.all, ...node.none].find(
          (candidate) => candidate.id === 'color-contrast',
        );
        const data = check?.data ?? null;
        return {
          target: node.target
            .map((part) => (typeof part === 'string' ? part : JSON.stringify(part)))
            .join(' '),
          contrast:
            data === null
              ? null
              : {
                  foreground: toText(data.fgColor),
                  background: toText(data.bgColor),
                  contrastRatio: toNumber(data.contrastRatio),
                  messageKey: toText(data.messageKey),
                },
        };
      }),
    });

    return {
      violations: raw.violations.map(convert),
      incomplete: raw.incomplete.map(convert),
      passes: raw.passes.map(convert),
    };
  }, options.rules ?? null);
}
