import type { Frame } from '@playwright/test';

// 本文の iframe の `sandbox` から `allow-scripts` を外した状態を、試験が作るための補助（SP-05 ⑧⑩。詳細設計§7.2）。
// foliate-js は、本文の iframe の `sandbox` を、`allow-same-origin allow-scripts` と決め打ちで付ける（paginator.js と
// fixed-layout.js）。ベンダー（vendor/foliate-js）は書き換えない（CLAUDE.md 5）ので、確認用のページが開く前に、初期化スクリプトで
// `Element.prototype.setAttribute` を差し替え、iframe の `sandbox` の値から `allow-scripts` を除く。
// 使い方：`await window.addInitScript(dropAllowScriptsFromIframes)` を、確認用のページを開く（`goto`）前に呼ぶ。
//
// あえてやらなかったこと：
// - 製品のコードに、`allow-scripts` を外す仕組みを入れること。外す作業は、パッチ（patches/foliate-js/）として、アダプタ（M3-06）の仕事。
//   ここは、外した状態でも、必要な機能が動くかを、試験が確かめるための、試験だけの細工。
// - `allow-same-origin` も外すこと。外すと、本文の文書が、親から読めなくなる（opaque origin）。選択・CFI・注釈・検索は、
//   親が本文の DOM を直接読んで動くので、外せない（基本設計§8.1）。

/** foliate-js が付ける、本文の iframe の `sandbox`（現状）。 */
export const SANDBOX_WITH_SCRIPTS = 'allow-same-origin allow-scripts';
/** `allow-scripts` を外した、本文の iframe の `sandbox`。 */
export const SANDBOX_WITHOUT_SCRIPTS = 'allow-same-origin';

/** 初期化スクリプトが、`setAttribute` を差し替えるために使う、ページ側の型（このフォルダの型検査は DOM を持たない）。 */
interface ElementLike {
  readonly tagName: string;
}
interface InitGlobals {
  readonly Element: {
    readonly prototype: {
      setAttribute: (this: ElementLike, name: string, value: string) => void;
    };
  };
}

/**
 * 初期化スクリプト（ページの、どのスクリプトよりも先に動く）。iframe の `sandbox` に、`allow-scripts` が付くのを止める。
 * `setAttribute` を差し替えるので、foliate-js が、`sandbox` を決め打ちで付けても、外れた値になる。
 * この関数は、そのままの形でページへ送られる。外の名前（取り込みや定数）は、ページの中では見えない。
 */
export function dropAllowScriptsFromIframes(): void {
  const page = globalThis as unknown as InitGlobals;
  const original = page.Element.prototype.setAttribute;
  page.Element.prototype.setAttribute = function (
    this: ElementLike,
    name: string,
    value: string,
  ): void {
    const rewritten =
      this.tagName === 'IFRAME' && name === 'sandbox'
        ? value
            .split(/\s+/)
            .filter((token) => token !== 'allow-scripts')
            .join(' ')
        : value;
    original.call(this, name, rewritten);
  };
}

/** 本文のフレームの中の `globalThis`（使う部分だけ）。 */
interface FrameGlobals {
  readonly frameElement: { getAttribute(name: string): string | null } | null;
}

/** 本文のフレームの `sandbox` の値（フレーム自身の iframe 要素から読む。`allow-same-origin` があるので、読める）。 */
export function readSandbox(frame: Frame): Promise<string | null> {
  return frame.evaluate(
    () => (globalThis as unknown as FrameGlobals).frameElement?.getAttribute('sandbox') ?? null,
  );
}
