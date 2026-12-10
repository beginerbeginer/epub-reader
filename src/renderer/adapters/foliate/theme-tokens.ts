import type { Theme } from '../../../shared/types/settings.ts';
import type { ThemeTokens } from './book-styles.ts';

// 本文の色と文字の変数を、`tokens.css` から、実行時に読む（詳細設計§5.4「applySettings」）。
// 本文は、別の文書（iframe）に表示され、ホストの変数を継げない。そこで、入れ物の中に、テーマを指定した要素を、
// 一時的に作り、その計算済みの変数を読む。画面全体の `<html data-theme>` とは、関係なく決まる。
//
// あえてやらなかったこと：
// - 色の値を、TypeScript の定数にも持つこと。`tokens.css` との2か所になり、食い違う。
// - 読めなかったときに、既定の色を返すこと（CLAUDE.md の必ず守ること10）。呼ぶ側が、色を足さずに続ける。
// - 画面全体の `<html>` の変数を、そのまま読むこと。エンジンへ渡すテーマと、`<html>` のテーマが、別々に決まるので、
//   渡す順序によって、本文の色が食い違う。

/**
 * `host` の中に、`theme` を指定した要素を作り、色と文字の変数を読んで、要素を取り除く。
 * 変数が1つでも読めない（空）ときと、`host` が画面に置かれていない（計算済みのスタイルが得られない）ときは、`null`。
 */
export function readThemeTokens(host: HTMLElement, theme: Theme): ThemeTokens | null {
  const probe = host.ownerDocument.createElement('div');
  probe.hidden = true;
  probe.dataset.theme = theme;
  host.append(probe);
  try {
    const view = host.ownerDocument.defaultView;
    if (view === null) return null;
    const style = view.getComputedStyle(probe);
    const read = (name: string): string => style.getPropertyValue(name).trim();
    const tokens: ThemeTokens = {
      background: read('--color-bg'),
      text: read('--color-text'),
      accent: read('--color-accent'),
      fontMincho: read('--font-body-mincho'),
      fontGothic: read('--font-body-gothic'),
    };
    return Object.values(tokens).every((value) => value !== '') ? tokens : null;
  } finally {
    probe.remove();
  }
}
