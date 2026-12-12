import type { Settings } from './types/settings.ts';

// 上限・時間などの数値はすべてここに置く（CLAUDE.md 9、詳細設計§13）。定数は、決まるタスクで足す。

/** 試験用ビルドで、データフォルダを指す環境変数の名前（詳細設計§7.1）。 */
export const TEST_USER_DATA_ENV = 'READER_TEST_USER_DATA';

/**
 * 試験用ビルドが、データフォルダの指定を受けられずに終了するときの終了コード（詳細設計§7.1）。
 * sysexits.h の EX_USAGE（コマンドの使い方の誤り）。
 */
export const EXIT_CODE_TEST_BUILD_MISUSE = 64;

/** 2 回目の起動を断って終えるときの終了コード（詳細設計§7.1「単一インスタンス」。失敗ではないので 0）。 */
export const EXIT_CODE_SECOND_INSTANCE = 0;

/** 試験用ビルドで、強制終了の地点を指す環境変数の名前（詳細設計§7.1、テスト計画書§7.1）。 */
export const TEST_CRASH_AT_ENV = 'READER_TEST_CRASH_AT';

/**
 * 強制終了の地点の名前（テスト計画書§7.1 の表。順も同じ）。保存の処理が、その地点に来たところで `crashPoint(name)` を呼ぶ
 * （詳細設計§7.1「強制終了の地点」）。
 */
export const CRASH_POINT_NAMES = [
  'import:after-copy',
  'import:after-place',
  'import:after-index',
  'delete:after-index',
  'userdata:before-rename',
  'restore:before-switch',
  'restore:after-switch',
] as const;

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

/**
 * GenerationId の規則（`<UTC の日時 yyyyMMddTHHmmssZ>-<小文字の16進8桁>`。詳細設計§4.1）。
 * フラグを付けない：`g` や `y` を付けた正規表現は、`test()` が前回の位置を覚え、同じ入力でも結果が変わる。
 */
export const GENERATION_ID_PATTERN = /^[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}$/;

/**
 * BookmarkId・AnnotationId の規則（UUID v4。小文字の16進、バージョン 4、バリアントが 8・9・a・b。`crypto.randomUUID()` が作る形。
 * 詳細設計§4.1）。フラグを付けない理由は、上と同じ。
 */
export const UUID_V4_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * ファイル選択の識別子（token）の形（乱数 16 バイトの、小文字の16進 32 文字。詳細設計§5.3）。
 * 検証（M2-05a）と、発行（M2-05b）が、同じものを使う。フラグを付けない理由は、上と同じ。
 */
export const TOKEN_PATTERN = /^[0-9a-f]{32}$/;

/** token を作る乱数のバイト数。`TOKEN_PATTERN` の長さ（16進 32 文字）と対になる（詳細設計§5.3、§13）。 */
export const TOKEN_BYTES = 16;

/** 保存ダイアログへ渡す、ファイル名の候補の、最大の長さ（UTF-16 の単位。macOS の `NAME_MAX` と同じ。詳細設計§6.4）。 */
export const FILE_NAME_MAX_LENGTH = 255;

/** 表紙の保存名（`cover.<拡張子>`）の拡張子。探す順（詳細設計§7.3）。 */
export const COVER_EXTENSIONS = ['jpg', 'jpeg', 'png', 'gif', 'webp'] as const;

// ここから下は、詳細設計§13 の、仮の値の定数（M2-01）。【Q7】は、SP-06 の実測のあとで決める（検索以外の分。M3-19）。
// 表の MB・GB は、2進の単位。
const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

/** 保存形式の版。初版は 1（詳細設計§4.5）。 */
export const SCHEMA_VERSION = 1;

/** 保存形式の、最初の版。これより小さい版は、ありえない（壊れている）。 */
export const MIN_SCHEMA_VERSION = 1;

/** 取り込める最大のファイルサイズ（バイト）。【Q7】 */
export const IMPORT_MAX_FILE_BYTES = 200 * MIB;

/** 作業領域へのコピーで、1 回に読み書きする大きさ（バイト）。詳細設計§9.4.1。 */
export const IMPORT_COPY_CHUNK_BYTES = MIB;

/** EPUB・バックアップ ZIP の、最大のエントリ数。【Q7】 */
export const ZIP_MAX_ENTRIES = 10_000;

/** ZIP の1エントリの、最大の展開サイズ（バイト）。【Q7】 */
export const ZIP_MAX_ENTRY_BYTES = 200 * MIB;

/** ZIP の合計の、最大の展開サイズ（バイト）。書籍とバックアップで分ける。【Q7】 */
export const ZIP_MAX_TOTAL_BYTES_BOOK = GIB;
export const ZIP_MAX_TOTAL_BYTES_BACKUP = 50 * GIB;

/** 取り込みで読む XML（container.xml・OPF・encryption.xml など）1 つの、最大の大きさ（バイト）。【Q7】 */
export const IMPORT_MAX_XML_BYTES = 16 * MIB;

/** XML の要素の入れ子の、最大の深さ。【Q7】 */
export const IMPORT_MAX_XML_DEPTH = 64;

/** XML の要素と属性（名前空間の宣言も数える）の、合計の最大数。【Q7】 */
export const IMPORT_MAX_XML_NODES = 200_000;

/** 取り込みで取り出す表紙の画像 1 つの、最大の大きさ（バイト）。超える表紙は、表紙なしにする（詳細設計§9.8.2）。 */
export const IMPORT_MAX_COVER_BYTES = 16 * MIB;

/** 書名の、最大の文字数（Unicode のコードポイントの数。詳細設計§9.8.3）。 */
export const BOOK_TITLE_MAX_CHARS = 200;

/** 著者 1 人の名前の、最大の文字数（Unicode のコードポイントの数）。 */
export const BOOK_AUTHOR_MAX_CHARS = 100;

/** 保存する著者の、最大の人数。 */
export const BOOK_MAX_AUTHORS = 20;

/**
 * 言語の指定（BCP 47）の、最大の文字数。RFC 5646 の §4.4.1 が、長さに上限を置く実装に、少なくとも扱うよう求める長さ。
 */
export const BOOK_LANGUAGE_MAX_CHARS = 35;

/** 位置の保存を、まとめる待ち時間（ミリ秒）。 */
export const POSITION_DEBOUNCE_MS = 1000;

/** 連続して移動している間の、位置を保存する間隔の上限（ミリ秒。要件Q9）。 */
export const POSITION_MAX_INTERVAL_MS = 5000;

/** 終了時の保存待ちの上限（ミリ秒）。 */
export const FLUSH_TIMEOUT_MS = 3000;

/** 検索語の入力が止まってから、検索を始めるまでの時間（ミリ秒）。 */
export const SEARCH_DEBOUNCE_MS = 250;

/** 検索結果の、前後の文脈の文字数。 */
export const SEARCH_CONTEXT_CHARS = 30;

/** ファイル選択の識別子（token）の有効期間（ミリ秒）。 */
export const TOKEN_TTL_MS = 60_000;

/** 書き出すファイル名の、書名の部分の最大の文字数。 */
export const EXPORT_TITLE_MAX_CHARS = 80;

/**
 * 代替表紙に描く、書名の先頭の文字数。数える 1 文字は、見た目の 1 文字（書記素クラスター。詳細設計§11.7）。
 * UI設計書§3.1 の「先頭8文字程度」。値は仮（M3-03c の画像比較で、カードに収まる長さを確かめる）。
 */
export const ALT_COVER_TITLE_CHARS = 8;

/**
 * CFI の最大の長さ（UTF-16 の単位。詳細設計§4.1）。保存ファイルと IPC に、巨大な文字列を入れさせない。
 * foliate-js が作る CFI は、数十〜数百文字の見込み【推測】。
 */
export const CFI_MAX_LENGTH = 4096;

// 範囲を持つ設定は、`{ min, max, step }` の形で持つ。
// 行間の刻み 0.1 は、2進の小数で正確に表せない。値が刻みに合うかの判定は、誤差を許す（設定の検証。M2-05）。

/** 文字サイズ（倍率）。 */
export const FONT_SCALE_RANGE = { min: 0.75, max: 2, step: 0.125 } as const;

/** 行間（倍率）。 */
export const LINE_HEIGHT_RANGE = { min: 1.2, max: 2.4, step: 0.1 } as const;

/** 余白（段階値）。 */
export const MARGIN_RANGE = { min: 0, max: 5, step: 1 } as const;

/** 本文の文字の基準の大きさ（px）。文字サイズの倍率を掛けて、本文の `font-size` にする（UI設計書§5）。 */
export const BODY_BASE_FONT_SIZE_PX = 18;

/** 余白の1段階の大きさ（px）。段階を掛けて、本文の左右（縦書きでは上下）に足す（UI設計書§5）。 */
export const MARGIN_STEP_PX = 16;

/**
 * スクロール表示で、章の終わりまでの残りが、これ以下なら、終わりに着いていると見なす距離（px）。foliate-js の paginator が、
 * 「進む」で次の章へ移るかを決める式（固定したコミットの `viewSize - end > 2`）と、同じ値。アダプタが、本の端での頁めくりを
 * foliate-js へ渡すかを決めるために使う（詳細設計§5.4「本の端での頁めくり」）。foliate-js を更新するときは、合わせて見直す。
 */
export const SCROLL_END_TOLERANCE_PX = 2;

/**
 * 設定ファイルがないときの、設定の初期値（詳細設計§4.4、§13）。
 * 読み取り専用にする。共有している値を、どこかが書き換えて、別の場所の初期値まで変わることを防ぐ（複製して使う）。
 */
export const DEFAULT_SETTINGS: Readonly<Settings> = {
  schemaVersion: SCHEMA_VERSION,
  theme: 'system',
  fontFamily: 'book',
  fontScale: 1,
  lineHeight: 1.7,
  margin: 2,
  horizontalFlow: 'paginated',
};
