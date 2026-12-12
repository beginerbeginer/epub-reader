import { useEffect, useId, useRef } from 'react';
import type { ReactElement, RefObject } from 'react';
import type { ImportOutcome } from '../../shared/types/import.ts';
import { IMPORT_RESULT_MESSAGES, importOutcomeMessage } from './messages.ts';

// D-01 取り込み結果（UI設計書§3.5「D-01 取り込み結果の作り」・§6.4、詳細設計§11.8。M3-04b2）。取り込みの結果（ファイルごとの
// 取り込めた・すでにある・取り込めない）を、取り込んだ順に並べ、［閉じる］か `Esc` で閉じる。取り付けられた間、モーダルで開く。
// 開く前にフォーカスのあった要素を控え、取り外されるときに、そこへ戻す（戻れないときは `fallbackFocus`）。
//
// あえてやらなかったこと：
// - `<div role="dialog" aria-modal>` に、モーダルの動きを自分で作ること。後ろの画面を押せなくする、`Tab` を閉じ込める、
//   最前面に出す、`Esc` で閉じる、のどれも、自作すると、ブラウザとの食い違いが残る。`<dialog>` と `showModal()` が、すべて持っている。
// - `<dialog open>`（`open` 属性）で開くこと。非モーダルで開くので、後ろの画面が押せてしまう。
// - 閉じたことを、`close` イベントで受けること。`close` は、ブラウザが閉じたあとに届く。開いているかを、ブラウザと、蔵書の結果
//   （`lastImport`）の 2 か所で決めることになり、食い違うと、見えないダイアログが、取り込みを止め続ける。`Esc` は、その手前の
//   `cancel` で受け、ブラウザには閉じさせない（親が、結果を消して、この部品を取り外す）。
// - 取り外すときに、`close()` を呼ぶこと。取り外しの時点で、ダイアログはもう画面から外れていて、ブラウザが、最前面から外し、
//   後ろの画面を押せる状態に戻している。呼んでも、何も起きない。
// - ダイアログの外（覆い）を押して閉じること。結果を、見ないまま消してしまう（UI設計書§3.5）。
// - 戻り先を、ストア（`uiStore`）に持つこと。この部品が出ている間だけの、見た目の状態。取り付けから取り外しまでを 1 つの
//   エフェクトに収めれば、親（蔵書の画面）は、戻り先を知らなくてよい（渡すのは、戻れないときの行き先だけ）。
// - `showModal()` の最初のフォーカスに任せること。どの要素に当たるかが、ブラウザの実装しだいになる（並びがスクロールするときは、
//   スクロールする並びのほうに当たる）。UI設計書§6.4 の決まり（［閉じる］）を、`focus()` で、明示する。
// - 行のキーに、ファイル名を使うこと。同じ名前のファイルが、複数あり得る。並びは、結果の順のまま、並べ替えも途中への挿入もないので、
//   番号でよい。

export interface ImportResultDialogProps {
  /** 取り込みの結果（取り込んだ順）。 */
  outcomes: readonly ImportOutcome[];
  /** 閉じる操作（［閉じる］・`Esc`）。結果を消して、この部品を取り外す。 */
  onClose: () => void;
  /**
   * 戻り先がなくなっているとき（開く前のフォーカスが、`body` だった・画面からなくなった）の、フォーカスの行き先。
   * 親が、変わらない参照（`useRef`）を渡す：参照が変わると、エフェクトが、取り付け直しになる。
   */
  fallbackFocus: RefObject<HTMLElement | null>;
}

export function ImportResultDialog({
  outcomes,
  onClose,
  fallbackFocus,
}: ImportResultDialogProps): ReactElement {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  // 取り付けられたとき 1 回：戻り先を控え、モーダルで開き、［閉じる］にフォーカスを入れる。取り外されるとき：戻り先へフォーカスを返す。
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return undefined;
    const opener = document.activeElement;
    if (!dialog.open) dialog.showModal();
    closeRef.current?.focus();
    return () => {
      const target =
        opener instanceof HTMLElement && opener.isConnected && opener !== document.body
          ? opener
          : fallbackFocus.current;
      target?.focus();
    };
  }, [fallbackFocus]);

  return (
    <dialog
      ref={dialogRef}
      className="import-result"
      data-testid="import-result"
      aria-labelledby={titleId}
      onCancel={(event) => {
        // ブラウザには閉じさせない。結果を消して取り外すのは、親（`onClose`）
        event.preventDefault();
        onClose();
      }}
    >
      <h2 id={titleId} className="import-result-title" data-testid="import-result-title">
        {IMPORT_RESULT_MESSAGES.title}
      </h2>
      <ul className="import-result-list" data-testid="import-result-list">
        {outcomes.map((outcome, index) => (
          <li
            key={index}
            className="import-result-row"
            data-testid="import-result-row"
            data-status={outcome.status}
            data-reject-reason={outcome.status === 'rejected' ? outcome.reason : undefined}
          >
            <span className="import-result-name" data-testid="import-result-name">
              {outcome.fileName}
            </span>
            <span className="import-result-status" data-testid="import-result-status">
              {importOutcomeMessage(outcome)}
            </span>
          </li>
        ))}
      </ul>
      <button
        ref={closeRef}
        type="button"
        className="import-result-close"
        data-testid="import-result-close"
        onClick={() => {
          onClose();
        }}
      >
        {IMPORT_RESULT_MESSAGES.close}
      </button>
    </dialog>
  );
}
