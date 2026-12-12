import type { ReactElement } from 'react';
import { LIBRARY_MESSAGES } from './messages.ts';

// ［取り込む］ボタン（UI設計書§3.1「S-01 の取り込みの入口」、詳細設計§11.8。M3-04b1）。ツールバーと、0 冊の案内で、同じ部品を
// 使う（見た目・動き・押せない状態が、2 か所で食い違わない）。
//
// あえてやらなかったこと：
// - 押せない状態を、`disabled` 属性にすること。ボタンにフォーカスがあるとき、フォーカスが外れ（`body` に移る）、あとで D-01
//   （取り込みの結果の画面。M3-04b2）を閉じたときに戻る先（UI設計書§6.4）が、なくなる。`aria-disabled="true"` にして、
//   押されても何もしない。
// - 取り込み中かどうかを、ボタンが、ストアから読むこと。ボタンは、見た目と押された知らせだけを持つ（ストアも窓口も知らない）。
//   ツールバーと案内の 2 か所が、同じ値（`importing`）を、画面から受ける。

export interface ImportButtonProps {
  /** `data-testid`。ツールバーと、0 冊の案内で、別の値にする（UI設計書§7）。 */
  testId: string;
  /** 取り込み中か（押せない状態か）。 */
  busy: boolean;
  /** 押された。押せない状態のときは、呼ばない。 */
  onPress: () => void;
}

export function ImportButton({ testId, busy, onPress }: ImportButtonProps): ReactElement {
  return (
    <button
      type="button"
      className="library-import"
      data-testid={testId}
      aria-disabled={busy ? 'true' : undefined}
      onClick={() => {
        if (!busy) onPress();
      }}
    >
      {LIBRARY_MESSAGES.importButton}
    </button>
  );
}
