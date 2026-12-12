import { useRef, useState } from 'react';
import type { DragEvent, ReactElement } from 'react';
import { LIBRARY_MESSAGES } from './messages.ts';

// ファイルのドロップを受ける部品（詳細設計§11.8「ドロップの枠（M3-04b3）」、UI設計書§3.1「S-01 のドロップの枠」）。
// `useFileDrop` は、ファイルのドラッグが、受け口の要素の中にいる間だけ、`active` を真にして、ドロップされたファイルを `onFiles` へ渡す。
// `DropZone` は、`active` の間に描く、ウインドウ全体の覆いと、点線の枠と、「ドロップして取り込む」。
//
// あえてやらなかったこと：
// - `document`・`window` に、ドラッグのイベントを付けること。受け口を、蔵書の画面の一番外の要素に置けば、この画面が出ている間だけ
//   働き、外れれば、受け口もなくなる。`document` に付けると、外し忘れで、読書の画面（S-02）にも、枠が出る。画面の試験のページには、
//   試験用のアプリと、本体の起動処理（`main.tsx`）のアプリの、2 つの蔵書の画面が同居する（`document` に付くと、両方が反応する）。
// - 入った回数と出た回数を数えること。部品が、ドラッグの途中で画面から消える（一覧の入れ替え）と、その部品の `dragleave` が届かず、
//   数が合わなくなって、枠が消えなくなる。入っている要素の集合を持ち、出るたびに、画面から外れた要素を取り除く。
// - 枠自体を、ドラッグの相手にすること。枠は、マウスの相手にならない（CSS の `pointer-events: none`）ので、枠が出ても、後ろの部品へ
//   のドラッグの出入りが、そのまま届く。枠が相手になると、枠が出た途端に、後ろの部品から出たことになり、枠が消え、また入って、点滅する。
// - ドラッグの途中で、ファイルの拡張子や数を見ること。ドラッグの間は、ブラウザが、ファイルの中身も数も見せない（`files` は空）。
//   見えるのは、種類（`types` に `Files` があるか）だけ。取り込めるかどうかは、取り込みの流れが、ドロップのあとに決める（判定表）。
// - ファイル以外（文字列・リンク）のドラッグを、止めること。ブラウザの既定の動きに任せる（アプリは、「受ける」と答えない）。
// - 取り込めないとき（取り込み中・結果を開いている間など）の、「いまは取り込めません」の文言を、枠に出すこと。枠を出さず、
//   カーソルを「落とせない」にするだけにする。通知（`BUSY`）も、出さない。
// - ドロップされたフォルダを、ここで開いて、中の EPUB を探すこと。フォルダも、ほかのファイルと同じに、窓口へ渡す（main が、
//   `NOT_EPUB` にする）。

export interface FileDropOptions {
  /** いま、ドロップを受けられるか。ドラッグの間、そのつど読む（取り込み中などは、受けない）。 */
  canDrop: () => boolean;
  /** ドロップされたファイル（1 件以上。落とした順）。受けられるときだけ、呼ぶ。 */
  onFiles: (files: File[]) => void;
}

/** 受け口の要素に付ける、ドラッグのイベントの受け手。 */
export interface FileDropHandlers {
  onDragEnter: (event: DragEvent<HTMLElement>) => void;
  onDragOver: (event: DragEvent<HTMLElement>) => void;
  onDragLeave: (event: DragEvent<HTMLElement>) => void;
  onDrop: (event: DragEvent<HTMLElement>) => void;
}

/**
 * ドラッグが運ぶ中身に、ファイルがあるか。ドラッグの間は、ファイルの中身も数も、ブラウザが見せない（`files` は空）ので、
 * 種類（`types`）で見る。
 */
function carriesFiles(event: DragEvent<HTMLElement>): boolean {
  return Array.from(event.dataTransfer.types).includes('Files');
}

/** ファイルのドラッグを受ける。`active`：枠を出す間、真。`handlers`：受け口の要素に、そのまま付ける。 */
export function useFileDrop(options: FileDropOptions): {
  active: boolean;
  handlers: FileDropHandlers;
} {
  const { canDrop, onFiles } = options;
  const [active, setActive] = useState(false);
  // いま、ドラッグが入っている要素。ブラウザは、子の部品へ入るとき、先に子の `dragenter`、あとに親の `dragleave` を送る。
  // 空になったら、受け口の外へ出た
  const targets = useRef(new Set<EventTarget>());

  // ドラッグを受ける（ファイルのドラッグの、入ったとき・上にいる間）。ブラウザの既定の動き（落としたファイルを開く）を止め、
  // カーソルで、落とせるか（コピー）、落とせないか（なし）を伝える。取り込めないときも、既定の動きは止める
  const accept = (event: DragEvent<HTMLElement>): void => {
    event.preventDefault();
    const allowed = canDrop();
    event.dataTransfer.dropEffect = allowed ? 'copy' : 'none';
    setActive(allowed);
  };

  const handlers: FileDropHandlers = {
    onDragEnter: (event) => {
      if (!carriesFiles(event)) return;
      targets.current.add(event.target);
      accept(event);
    },
    onDragOver: (event) => {
      if (!carriesFiles(event)) return;
      accept(event);
    },
    onDragLeave: (event) => {
      // 出た要素を取り除く。画面から消えた要素の `dragleave` は届かないので、残っていれば、あわせて取り除く
      targets.current.delete(event.target);
      for (const target of targets.current) {
        if (target instanceof Node && !target.isConnected) targets.current.delete(target);
      }
      if (targets.current.size === 0) setActive(false);
    },
    onDrop: (event) => {
      if (!carriesFiles(event)) return;
      // 取り込めないときも、ブラウザの既定の動き（落としたファイルを開く）は止める
      event.preventDefault();
      // `files` は、イベントの間だけ読める。同期で、配列に取り出す
      const files = Array.from(event.dataTransfer.files);
      targets.current.clear();
      setActive(false);
      if (files.length === 0 || !canDrop()) return;
      onFiles(files);
    },
  };

  return { active, handlers };
}

/** ファイルをドラッグしている間の、覆いと、点線の枠と、「ドロップして取り込む」。読み上げには入れない（`aria-hidden`）。 */
export function DropZone(): ReactElement {
  return (
    <div className="library-drop-zone" data-testid="drop-zone" aria-hidden="true">
      <div className="library-drop-zone-frame" data-testid="drop-zone-frame">
        <p className="library-drop-zone-message" data-testid="drop-zone-message">
          {LIBRARY_MESSAGES.dropHere}
        </p>
      </div>
    </div>
  );
}
