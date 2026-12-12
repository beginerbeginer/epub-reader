import { isImportKey } from '../domain/library-keys.ts';
import { keyInputOf } from './reader-keys.ts';
import type { KeyEventTarget, ReaderKeyEvent } from './reader-keys.ts';

// 蔵書の画面のキー操作の配線（詳細設計§11.8。M3-04b1）。`document` の `keydown` を受け、規則（`domain/library-keys.ts`）が
// 取り込みのキー（`Cmd+O`）と決めたら、取り込みを始める。読書のキーの配線（`reader-keys.ts` の `installReaderKeys`）と同じ形で、
// 受け先（`KeyEventTarget`）とイベントの型も、そちらのものを使う（同じ DOM の型が当てはまる）。
//
// あえてやらなかったこと：
// - ほかが処理済み（`defaultPrevented`）のキーを、見送ること（読書のキーは、見送る）。`Cmd+O` を処理するほかの部品はなく、
//   見る理由がない。見ると、画面の試験のページ（試験用のアプリと、本体の起動処理〔`main.tsx`〕のアプリの、2 つの蔵書の画面が、
//   `document` に付く）で、先に受けた側が `preventDefault()` し、後ろの側が手を引いて、試験用のアプリに、キーが届かなくなる。
// - 取り込み中かどうかを、ここで見ること。取り込み中も、`preventDefault()` は呼ぶ（キーを、ブラウザに渡さない）。取り込みを
//   始めるかどうかは、呼ばれる側（`startPick`）が、そのときのストアを見て決める。ここで間引くと、取り込み中に、ブラウザの
//   既定の動きが、また働く。
// - 受けたキーの、繰り返し（`repeat`）を、ここで間引くこと。最初の押下でダイアログが開き、フォーカスがシートに移る。続けて届く分は、
//   呼ばれる側が、印で捨てる。
// - `Cmd+O` を、Electron のメニューの項目にすること。メニュー全体の設計が、まだない。決まったら、項目から、同じ操作を呼ぶ。

/** `keydown` を受け始める。返す関数で、受けるのをやめる。 */
export function installLibraryKeys(target: KeyEventTarget, onImport: () => void): () => void {
  const onKeyDown = (event: ReaderKeyEvent): void => {
    // 変換の途中のキーには、手を出さない
    if (event.isComposing) return;
    if (!isImportKey(keyInputOf(event))) return;
    // 受けたキーで、ブラウザが何かをする（ファイルを開くなど）のを止める
    event.preventDefault();
    onImport();
  };
  target.addEventListener('keydown', onKeyDown);
  return () => {
    target.removeEventListener('keydown', onKeyDown);
  };
}
