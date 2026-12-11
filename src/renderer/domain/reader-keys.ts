import type { PageProgressionDirection } from '../../shared/types/book.ts';

/**
 * 読書のキー割り当ての規則（詳細設計§11.6、UI設計書§6.3）。キーの入力と、本の表示と、キーを受けた
 * 要素の種類から、読書の操作を決める。DOM のイベントを写す仕事と、操作をつなぐ仕事は、UI層（M3-10b）。
 *
 * あえてやらなかったこと：
 * - foliate-js の `goLeft()`・`goRight()` を使うこと。向きを、ページ進行方向だけで決めるので、縦書きの
 *   文書でも、横書きの向きになる（M1-01c）。向きは、組み方向とページ進行方向から、ここで決める。
 * - キーの割り当てを、利用者が変えられるようにすること。利用者は1人で、UI設計書§6 の表で足りる。
 * - `KeyboardEvent.code`（物理キー）で割り当てること。配列（US・JIS）が違っても、`Cmd+[`・`Cmd+=` などは、
 *   刻印された文字で覚えるので、`key` で割り当てる。
 * - `Cmd+O`（取り込み）・`Cmd+Q`（終了）をここに入れること。画面を問わないアプリ全体のキーで、読書の
 *   規則ではない。
 * - `isComposing`（変換の途中）を、ここで見ること。変換の途中のキーは、UI層が、規則に渡す前に捨てる。
 *   規則を、DOM のイベントの事情から離しておく。
 */

/** 規則に要る項目だけを、`KeyboardEvent` から写したもの */
export interface KeyInput {
  /** `KeyboardEvent.key`（`' '`〔Space〕・`'ArrowRight'`・`'PageDown'`・`']'`・`'Escape'` など） */
  key: string;
  shiftKey: boolean;
  /** macOS の Cmd */
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}

/**
 * キーを受けた要素の種類。要素から調べる仕事（DOM）は、UI層。
 * - `text`：文字を入力する欄。文字の入力と、その中の移動を優先する
 * - `widget`：矢印キー・Space・PageUp・PageDown を、自分で使う部品（`select`、radio・checkbox・range、
 *   `role` が radio・tab・slider・option・treeitem などの要素）
 * - `control`：Space・Enter で動かす部品（ボタン、リンクなど）。Space は部品に任せる
 * - `other`：それ以外（本文、`body`）
 */
export type KeyTarget = 'text' | 'widget' | 'control' | 'other';

/**
 * 表示中の文書の組み方向と表示方式。値の並びは、ポートの `WritingAxis`・`EngineFlow`（§5.4）と同じ。
 * `domain` は、`application` を import できない（D-01）ので写している。食い違いは、試験の型検査が見つける。
 */
export interface KeyLayout {
  axis: 'horizontal' | 'vertical';
  pageProgression: PageProgressionDirection;
  /** 実効の表示方式。縦書きは、いつも `scrolled` */
  flow: 'paginated' | 'scrolled';
}

export type ReaderKeyAction =
  /** 進む（頁をめくる表示では1頁、スクロール表示では1画面） */
  | { type: 'next' }
  | { type: 'prev' }
  /** 横書きのスクロール表示で、少しずつ動く */
  | { type: 'scroll-down' }
  | { type: 'scroll-up' }
  /** 次の章・前の章（spine の順。向きに関係しない） */
  | { type: 'next-section' }
  | { type: 'prev-section' }
  /** パネルを開く・閉じる。値の並びは、ストアの `ReaderPanel` から `settings` を除いたもの（`open-settings` で開く） */
  | { type: 'toggle-panel'; panel: 'toc' | 'bookmarks' | 'annotations' | 'search' }
  /** 検索パネルを開いて、入力欄へ */
  | { type: 'open-search' }
  | { type: 'open-settings' }
  | { type: 'add-bookmark' }
  | { type: 'font-larger' }
  | { type: 'font-smaller' }
  | { type: 'font-reset' }
  | { type: 'back-to-library' }
  /** ポップアップ、パネルの順に閉じる */
  | { type: 'escape' };

/** キーの入力から、読書の操作を決める。割り当てがなければ `null`（そのキーは、ブラウザ・OS に任せる） */
export function readerKeyAction(
  input: KeyInput,
  layout: KeyLayout | null,
  target: KeyTarget,
): ReaderKeyAction | null {
  // OS・ブラウザのキー（Ctrl＋矢印、Option＋矢印など）には、手を出さない
  if (input.altKey || input.ctrlKey) {
    return null;
  }
  // Cmd のキーは、本の状態にも、キーを受けた要素にも関わらず使う（検索欄の中からでも、パネルを動かせる）
  if (input.metaKey) {
    return commandKeyAction(input);
  }
  // Esc は、入力欄の中でも使う（検索欄から、パネルを閉じられる）
  if (input.key === 'Escape') {
    return input.shiftKey ? null : { type: 'escape' };
  }
  // 本が表示されていないときと、文字入力・部品の操作を優先するときは、本文の操作にしない
  if (layout === null || target === 'text' || target === 'widget') {
    return null;
  }
  return navigationKeyAction(input, layout, target);
}

function commandKeyAction(input: KeyInput): ReaderKeyAction | null {
  // 英字は、大文字小文字を区別しない（Caps Lock）
  const key = input.key.toLowerCase();
  // 文字を大きくするキーは、Shift の有無を問わない（US 配列は `=`、JIS 配列は Shift つきの `=`・`+`）
  if (key === '=' || key === '+') {
    return { type: 'font-larger' };
  }
  if (input.shiftKey) {
    return null;
  }
  switch (key) {
    case ']':
      return { type: 'next-section' };
    case '[':
      return { type: 'prev-section' };
    case '1':
      return { type: 'toggle-panel', panel: 'toc' };
    case '2':
      return { type: 'toggle-panel', panel: 'bookmarks' };
    case '3':
      return { type: 'toggle-panel', panel: 'annotations' };
    case '4':
      return { type: 'toggle-panel', panel: 'search' };
    case 'f':
      return { type: 'open-search' };
    case 'd':
      return { type: 'add-bookmark' };
    case ',':
      return { type: 'open-settings' };
    case '-':
      return { type: 'font-smaller' };
    case '0':
      return { type: 'font-reset' };
    case 'w':
      return { type: 'back-to-library' };
    default:
      return null;
  }
}

function navigationKeyAction(
  input: KeyInput,
  layout: KeyLayout,
  target: 'control' | 'other',
): ReaderKeyAction | null {
  if (input.key === ' ') {
    // Space は、ボタン・リンクなどが自分で使う。本文を動かすのは、本文や body にフォーカスがあるときだけ
    if (target !== 'other') {
      return null;
    }
    return input.shiftKey ? { type: 'prev' } : { type: 'next' };
  }
  // 矢印・PageDown・PageUp に Shift を足したものは、本文の選択を広げる操作なので、手を出さない
  if (input.shiftKey) {
    return null;
  }
  switch (input.key) {
    case 'PageDown':
      return { type: 'next' };
    case 'PageUp':
      return { type: 'prev' };
    case 'ArrowLeft':
      return readsTowardLeft(layout) ? { type: 'next' } : { type: 'prev' };
    case 'ArrowRight':
      return readsTowardLeft(layout) ? { type: 'prev' } : { type: 'next' };
    case 'ArrowDown':
      return scrollsVertically(layout) ? { type: 'scroll-down' } : null;
    case 'ArrowUp':
      return scrollsVertically(layout) ? { type: 'scroll-up' } : null;
    default:
      return null;
  }
}

/**
 * 進む向きが左か。縦書きは、ページ進行方向に関係なく、右から左へ読む（縦書きは、右から左の横スクロールに
 * 固定している。基本設計§5.3）。横書きは、右開き（`rtl`）だけが左へ進む。進行方向の明示がない（`default`）
 * 横書きは、エンジンの有効方向に従い、左開きと同じ（基本設計§5.3）。
 */
function readsTowardLeft(layout: KeyLayout): boolean {
  return layout.axis === 'vertical' || layout.pageProgression === 'rtl';
}

/** 縦に少しずつ動けるか。横書きのスクロール表示だけ。頁をめくる表示と、縦書き（横にスクロールする）は、動かさない */
function scrollsVertically(layout: KeyLayout): boolean {
  return layout.axis === 'horizontal' && layout.flow === 'scrolled';
}
