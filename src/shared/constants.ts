// 上限・時間などの数値はすべてここに置く（CLAUDE.md 9、詳細設計§13）。定数は、決まるタスクで足す。

/** 試験用ビルドで、データフォルダを指す環境変数の名前（詳細設計§7.1）。 */
export const TEST_USER_DATA_ENV = 'READER_TEST_USER_DATA';

/**
 * 試験用ビルドが、データフォルダの指定を受けられずに終了するときの終了コード（詳細設計§7.1）。
 * sysexits.h の EX_USAGE（コマンドの使い方の誤り）。
 */
export const EXIT_CODE_TEST_BUILD_MISUSE = 64;

/** アプリ専用のURLのスキーム（詳細設計§7.3）。 */
export const APP_SCHEME = 'app';

/** `app:` の経路のホスト名（詳細設計§7.3）。画面のファイル、本、表紙。 */
export const APP_HOST_UI = 'ui';
export const APP_HOST_BOOK = 'book';
export const APP_HOST_COVER = 'cover';

/** ウインドウが最初に表示するURL（詳細設計§7.1）。 */
export const APP_UI_ENTRY_URL = 'app://ui/index.html';

/** 開発サーバーのURLを指す環境変数の名前。`electron-vite dev` が設定する（詳細設計§7.1）。 */
export const DEV_SERVER_URL_ENV = 'ELECTRON_RENDERER_URL';

/** OSへ渡す外部リンクのURLの、最大の長さ（文字数。詳細設計§7.2）。 */
export const EXTERNAL_URL_MAX_LENGTH = 2048;

/**
 * BookId の規則（EPUBファイル内容の SHA-256 の、小文字の16進64文字。詳細設計§4.1）。
 * フラグを付けない：`g` や `y` を付けた正規表現は、`test()` が前回の位置を覚え、同じ入力でも結果が変わる。
 */
export const BOOK_ID_PATTERN = /^[0-9a-f]{64}$/;

/** 表紙の保存名（`cover.<拡張子>`）の拡張子。探す順（詳細設計§7.3）。 */
export const COVER_EXTENSIONS = ['jpg', 'jpeg', 'png', 'gif', 'webp'] as const;
