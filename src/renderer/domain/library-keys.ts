import type { KeyInput } from './reader-keys.ts';

/**
 * 蔵書の画面のキー割り当ての規則（詳細設計§11.8、UI設計書§6.1。M3-04b1）。キーの入力から、取り込みのキーかを決める。
 * DOM のイベントを写す仕事と、取り込みを始める仕事は、UI層（`ui/library-keys.ts`）。
 *
 * あえてやらなかったこと：
 * - `KeyboardEvent.code`（物理キー）で決めること。配列（US・JIS・Dvorak など）が違っても、`Cmd+O` は、刻印された文字で
 *   覚えるので、`key` で決める（読書のキーの規則〔`reader-keys.ts`〕と同じ）。
 * - 大文字・小文字以外の見た目が近い字（ギリシャ文字のオミクロン、全角の `Ｏ`）を、`o` とみなすこと。`toLowerCase()` で
 *   ASCII の `o` になる字（`o` と `O`）だけを受ける。Caps Lock のときは、`key` が `O` で届く。
 * - `Cmd+O` 以外のキー。蔵書の画面の矢印キーは、カードの並びが受ける（`grid-navigation.ts`）。
 * - `isComposing`（変換の途中）を、ここで見ること。UI層が、規則に渡す前に捨てる（読書のキーと同じ）。
 */

/** 蔵書の画面の、取り込みのキー（`Cmd+O`）か。`Cmd` だけを押していて、`key` が `o`（大文字・小文字を問わない）のとき、真。 */
export function isImportKey(input: KeyInput): boolean {
  return (
    input.metaKey &&
    !input.shiftKey &&
    !input.ctrlKey &&
    !input.altKey &&
    input.key.toLowerCase() === 'o'
  );
}
