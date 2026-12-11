import type { EngineMove } from '../application/ports/reader-engine.ts';
import type { ReaderService } from '../application/services/reader-service.ts';
import { readerKeyAction } from '../domain/reader-keys.ts';
import type { KeyInput, KeyLayout, KeyTarget, ReaderKeyAction } from '../domain/reader-keys.ts';
import type { Stores } from '../state/stores.ts';

// 読書のキー操作の配線（詳細設計§11.5。M3-10b）。`document` の `keydown` を受け、規則（`domain/reader-keys.ts`）で
// 操作を決め、窓口の `move` につなぐ。
//
// あえてやらなかったこと：
// - `ReaderScreen` の要素（React の `onKeyDown`）で受けること。何も選んでいないとき、フォーカスは `body` にあり、
//   そこで押されたキーの `keydown` は、`ReaderScreen` の中の要素には届かない。
// - `KeyboardEvent` を、そのまま規則に渡すこと。規則（`domain`）が、DOM の型に依存する（D-01）。
// - 要素の種類を、`closest` で祖先まで調べること。フォーカスは、いつも、その要素自身にあり、キーのイベントの
//   `target` は、フォーカスのある要素になる。
// - つないでいない操作（少しずつ動く、目次以外のパネル、しおり、文字の大きさ、`Esc`、蔵書へ戻る）を、ここで受けて捨てること。
//   何もせず、`preventDefault()` も呼ばないので、キーは、ブラウザに残る。つなぐタスクが、`moveOf` に足す。
// - 受けたキーの、繰り返し（`repeat`）を、ここで間引くこと。間引きは、窓口の `move` が、動いている間に来た移動を
//   捨てることで、すでにしている（詳細設計§11.2）。
// - `Cmd+W`（蔵書へ戻る）を、ここでつなぐこと。Electron のメニューが、先にキーを受ける可能性があり、メニューの
//   設計を決めてからにする。

/** 要素から、種類を決めるのに要る項目。DOM の `Element` が、そのまま当てはまる（試験は、作り物を渡せる）。 */
export interface KeyTargetElement {
  tagName: string;
  isContentEditable?: boolean;
  getAttribute(name: string): string | null;
}

/** 受けるキーのイベントの、使う項目。DOM の `KeyboardEvent` が、そのまま当てはまる。 */
export interface ReaderKeyEvent {
  key: string;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  isComposing: boolean;
  defaultPrevented: boolean;
  target: unknown;
  preventDefault(): void;
}

/** `keydown` を受ける先。DOM の `document` が、そのまま当てはまる。 */
export interface KeyEventTarget {
  addEventListener(type: 'keydown', listener: (event: ReaderKeyEvent) => void): void;
  removeEventListener(type: 'keydown', listener: (event: ReaderKeyEvent) => void): void;
}

export interface ReaderKeysDeps {
  stores: Pick<Stores, 'reader' | 'settings'>;
  readerService: Pick<ReaderService, 'move'>;
}

/** 文字を入力する欄を表す `role`。 */
const TEXT_ROLES: ReadonlySet<string> = new Set(['textbox', 'searchbox', 'combobox']);
/** 矢印キー・Space などを、自分で使う部品を表す `role`。 */
const WIDGET_ROLES: ReadonlySet<string> = new Set([
  'radio',
  'checkbox',
  'tab',
  'slider',
  'option',
  'treeitem',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'listbox',
  'tree',
  'tablist',
  'spinbutton',
  'switch',
]);
/** Space・Enter で動かす部品を表す `role`。 */
const CONTROL_ROLES: ReadonlySet<string> = new Set(['button', 'link']);
/** 矢印キー・Space などを、自分で使う `input` の `type`。 */
const WIDGET_INPUT_TYPES: ReadonlySet<string> = new Set(['radio', 'checkbox', 'range']);
/** Space・Enter で動かす `input` の `type`。 */
const CONTROL_INPUT_TYPES: ReadonlySet<string> = new Set([
  'button',
  'submit',
  'reset',
  'image',
  'color',
  'file',
]);

function isKeyTargetElement(value: unknown): value is KeyTargetElement {
  return (
    typeof value === 'object' &&
    value !== null &&
    'tagName' in value &&
    typeof value.tagName === 'string' &&
    'getAttribute' in value &&
    typeof value.getAttribute === 'function'
  );
}

/** `role` の、先頭の語（`role="button menuitem"` なら `button`）。なければ `null`。 */
function roleOf(element: KeyTargetElement): string | null {
  const first = element.getAttribute('role')?.trim().split(/\s+/)[0]?.toLowerCase();
  return first === undefined || first === '' ? null : first;
}

/**
 * キーを受けた要素の種類（詳細設計§11.5の表）。`role` を、タグより先に見る。要素でないもの（`document`・`window`・
 * `null`）は、`other`。
 */
export function keyTargetOf(target: unknown): KeyTarget {
  if (!isKeyTargetElement(target)) return 'other';
  const role = roleOf(target);
  if (role !== null) {
    if (TEXT_ROLES.has(role)) return 'text';
    if (WIDGET_ROLES.has(role)) return 'widget';
    if (CONTROL_ROLES.has(role)) return 'control';
  }
  const tag = target.tagName.toLowerCase();
  if (tag === 'textarea' || target.isContentEditable === true) return 'text';
  if (tag === 'select') return 'widget';
  if (tag === 'input') {
    const type = target.getAttribute('type')?.toLowerCase() ?? 'text';
    if (WIDGET_INPUT_TYPES.has(type)) return 'widget';
    if (CONTROL_INPUT_TYPES.has(type)) return 'control';
    return 'text';
  }
  if (tag === 'button' || tag === 'summary') return 'control';
  if (tag === 'a' && target.getAttribute('href') !== null) return 'control';
  return 'other';
}

/** イベントから、規則への入力を作る。 */
export function keyInputOf(event: ReaderKeyEvent): KeyInput {
  return {
    key: event.key,
    shiftKey: event.shiftKey,
    metaKey: event.metaKey,
    ctrlKey: event.ctrlKey,
    altKey: event.altKey,
  };
}

/**
 * いまの本の表示（規則の `KeyLayout`）を、ストアから作る。本の文書がまだ表示されていなければ `null`。
 * 縦書きは、設定に関わらず、スクロール表示（アダプタが、縦書きを `scrolled` に固定するのと同じ）。
 */
export function keyLayoutOf(stores: Pick<Stores, 'reader' | 'settings'>): KeyLayout | null {
  const { section } = stores.reader.getState();
  if (section === null) return null;
  const { horizontalFlow } = stores.settings.getState().settings;
  return {
    axis: section.axis,
    pageProgression: section.pageProgression,
    flow: section.axis === 'vertical' ? 'scrolled' : horizontalFlow,
  };
}

/**
 * 規則の操作のうち、窓口の `move` につないだものの、エンジンの操作の名前。つないでいない操作は `null`。
 * つなぐ操作を増やすときは、詳細設計§11.5 の記述も直す。
 */
function moveOf(action: ReaderKeyAction | null): EngineMove | null {
  switch (action?.type) {
    case 'next':
      return 'next';
    case 'prev':
      return 'prev';
    case 'next-section':
      return 'nextSection';
    case 'prev-section':
      return 'prevSection';
    default:
      return null;
  }
}

/** `keydown` を受け始める。返す関数で、受けるのをやめる。 */
export function installReaderKeys(
  target: KeyEventTarget,
  { stores, readerService }: ReaderKeysDeps,
): () => void {
  const onKeyDown = (event: ReaderKeyEvent): void => {
    // 変換の途中のキーと、ほかが処理したキーには、手を出さない
    if (event.isComposing || event.defaultPrevented) return;
    const action = readerKeyAction(
      keyInputOf(event),
      keyLayoutOf(stores),
      keyTargetOf(event.target),
    );
    const move = moveOf(action);
    if (move !== null) {
      // 受けたキーで、ブラウザが何かをする（頁の送りのスクロールなど）のを止める
      event.preventDefault();
      void readerService.move(move);
      return;
    }
    // パネルの開閉。つないであるのは、目次だけ（M3-11a）。ほかのパネルは、作るタスクがつなぐ
    if (action?.type === 'toggle-panel' && action.panel === 'toc') {
      event.preventDefault();
      stores.reader.getState().togglePanel('toc');
    }
  };
  target.addEventListener('keydown', onKeyDown);
  return () => {
    target.removeEventListener('keydown', onKeyDown);
  };
}
