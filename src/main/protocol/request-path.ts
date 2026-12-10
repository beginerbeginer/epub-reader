import {
  APP_HOST_BOOK,
  APP_HOST_COVER,
  APP_HOST_UI,
  APP_SCHEME,
  BOOK_ID_PATTERN,
} from '../../shared/constants.ts';

// app: の要求のURLから、何を返すかを決める判定（詳細設計§7.3 の 2〜5）。
// ファイルに触れず、Node にも依存しない。どんな文字列を渡しても、「外へ出る名前の並び」を返さないことは、
// PT（tests/unit/app-path.prop.test.ts）が確かめる。この部分が Node に依存すると、その試験を tests/unit に置けない。

export type AppRequestTarget =
  /** 画面のファイル。名前の並びは、`.`・`..`・空・斜線・円記号・NUL を含まない（appRoot の下の相対パスになる） */
  | { readonly kind: 'ui'; readonly segments: readonly string[] }
  /** 本・表紙。bookId は、BOOK_ID_PATTERN に合う */
  | { readonly kind: 'book'; readonly bookId: string }
  | { readonly kind: 'cover'; readonly bookId: string }
  | { readonly kind: 'bad-request' }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'not-found' };

const BAD_REQUEST = { kind: 'bad-request' } as const;
const FORBIDDEN = { kind: 'forbidden' } as const;
const NOT_FOUND = { kind: 'not-found' } as const;

/** app: の経路（ホスト名）。画面のファイル、本、表紙 */
export type AppRoute = typeof APP_HOST_UI | typeof APP_HOST_BOOK | typeof APP_HOST_COVER;

/** 経路（ホスト名）を決める。app: で、ポート・認証情報がなく、ホスト名が3つのどれかのときだけ。ホスト名の大文字小文字は区別する */
function routeOf(url: URL): AppRoute | null {
  if (
    url.protocol !== `${APP_SCHEME}:` ||
    url.port !== '' ||
    url.username !== '' ||
    url.password !== ''
  ) {
    return null;
  }
  switch (url.hostname) {
    case APP_HOST_UI:
      return APP_HOST_UI;
    case APP_HOST_BOOK:
      return APP_HOST_BOOK;
    case APP_HOST_COVER:
      return APP_HOST_COVER;
    default:
      return null;
  }
}

/**
 * パスを、デコードして、区切りの並びにする。デコードできない、NUL を含むときは null。
 * `decodeURIComponent` は1回だけ。2回デコードすると、`%252e` が `.` になる。
 */
function decodeSegments(pathname: string): string[] | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  // 経路のあるURL（`app://host…`）のパスは、空か、`/` で始まる。先頭の `/` を除いた残りを、`/` で分ける。ルート（`/`）は、区切りが0個
  const rest = decoded.slice(1);
  return rest === '' ? [] : rest.split('/');
}

export function parseAppRequestUrl(rawUrl: string): AppRequestTarget {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return BAD_REQUEST;
  }

  const route = routeOf(url);
  if (route === null) return NOT_FOUND;

  const segments = decodeSegments(url.pathname);
  if (segments === null) return BAD_REQUEST;
  // `.`・`..`：外へ出ようとする要求。URL の解析が消すので、画面は、この形では要求しない
  // （`%2e%2e%2f` のように、デコードして初めて現れる形を止める）。空の区切りと円記号の判定より先
  if (segments.some((segment) => segment === '.' || segment === '..')) return FORBIDDEN;
  if (segments.some((segment) => segment === '' || segment.includes('\\'))) return BAD_REQUEST;

  if (route === APP_HOST_UI) {
    // ルート自身（`app://ui/`）は、ファイルではない
    return segments.length === 0 ? NOT_FOUND : { kind: route, segments };
  }
  const [bookId, ...rest] = segments;
  if (bookId === undefined || rest.length > 0 || !BOOK_ID_PATTERN.test(bookId)) return BAD_REQUEST;
  return { kind: route, bookId };
}
