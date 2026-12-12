import { useState } from 'react';
import type { ReactElement, Ref } from 'react';
import type { Book } from '../../shared/types/book.ts';
import {
  altCoverText,
  authorsLabel,
  progressLabel,
  progressPercent,
} from '../domain/book-label.ts';

// 蔵書の 1 冊のカード（詳細設計§11.8、UI設計書§3.1「S-01 の作り」。M3-03c）。表紙（なければ代替表紙）・書名・著者・進捗。
//
// あえてやらなかったこと：
// - 押したときの動き（本を開く。M3-03d）を、`onFocus`（選択）と一緒にすること。フォーカスが入っただけ（`Tab`・矢印キー）では、
//   開かない。開くのは、押したとき（`onClick`。クリック・`Enter`・`Space`。ボタンの標準の動き）だけ。
// - `onClick` に、キーボードの処理（`onKeyDown` で `Enter`・`Space` を見る）を足すこと。`<button>` は、`Enter`・`Space` でも
//   `click` を出す。足すと、1 回の押下で、2 回開く。
// - `<div>` を使うこと。カードは `<button>` で、ボタンの中に置けるのは、文字の要素（`<span>`）だけ。見た目の
//   ブロックは、CSS（`display: block`）で作る。
// - 書名の全文を、ホバーの案内（`title` 属性）に出すこと。ボタンの名前（読み上げ）に、書名が、もう入っている。
// - 代替表紙と進捗の棒を、読み上げの対象にすること。どちらも、同じ情報（書名・進捗の文字）の、見た目の繰り返し。
//   読み上げに入れると、書名が 2 度読まれる。`aria-hidden` にする。
// - 表紙の画像に、書名の代替テキスト（`alt`）を付けること。同じ理由で、空にする（装飾の画像）。
// - 表紙の読み込みの失敗を、ストアに置くこと。そのカードの見た目だけの状態で、カードの中（`useState`）に持つ。
//   失敗した URL を覚えるので、URL が変われば（本を入れ直せば）、もう一度、画像を試す。

export interface BookCardProps {
  book: Book;
  /** 読書位置の進捗（0〜1）。なければ（読書位置のない本）、「未読」。 */
  progress: number | undefined;
  /** 表紙の画像の URL。表紙のない本は `null`（代替表紙）。 */
  coverUrl: string | null;
  /** Tab の停止位置か（選んでいるカードだけ）。 */
  tabStop: boolean;
  /** フォーカスが入った（Tab・クリック・矢印キー）。 */
  onSelect: () => void;
  /** 押された（クリック・`Enter`・`Space`）。その本を開く（M3-03d）。 */
  onOpen: () => void;
  /** ボタン本体。矢印キーで、フォーカスを移すために、画面が持つ。 */
  buttonRef: Ref<HTMLButtonElement>;
}

export function BookCard({
  book,
  progress,
  coverUrl,
  tabStop,
  onSelect,
  onOpen,
  buttonRef,
}: BookCardProps): ReactElement {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showCover = coverUrl !== null && coverUrl !== failedUrl;

  return (
    <button
      ref={buttonRef}
      type="button"
      className="book-card"
      data-testid="book-card"
      data-book-id={book.id}
      tabIndex={tabStop ? 0 : -1}
      onFocus={onSelect}
      onClick={onOpen}
    >
      <span className="book-card-cover-box" data-testid="book-card-cover-box">
        {showCover ? (
          <img
            className="book-card-cover"
            data-testid="book-card-cover"
            src={coverUrl}
            alt=""
            loading="lazy"
            onError={() => {
              setFailedUrl(coverUrl);
            }}
          />
        ) : (
          <span
            className="book-card-alt-cover"
            data-testid="book-card-alt-cover"
            aria-hidden="true"
          >
            {altCoverText(book.title)}
          </span>
        )}
      </span>
      <span className="book-card-title" data-testid="book-card-title">
        {book.title}
      </span>
      <span className="book-card-authors" data-testid="book-card-authors">
        {authorsLabel(book.authors)}
      </span>
      <span className="book-card-progress" data-testid="book-card-progress">
        {progress === undefined ? null : (
          <span
            className="book-card-progress-bar"
            data-testid="book-card-progress-bar"
            aria-hidden="true"
          >
            <span
              className="book-card-progress-fill"
              data-testid="book-card-progress-fill"
              style={{ width: `${String(progressPercent(progress))}%` }}
            />
          </span>
        )}
        <span className="book-card-progress-label">{progressLabel(progress)}</span>
      </span>
    </button>
  );
}
