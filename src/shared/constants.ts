// 上限・時間などの数値はすべてここに置く（CLAUDE.md 9、詳細設計§13）。定数は、決まるタスクで足す。

/** 試験用ビルドで、データフォルダを指す環境変数の名前（詳細設計§7.1）。 */
export const TEST_USER_DATA_ENV = 'READER_TEST_USER_DATA';

/**
 * 試験用ビルドが、データフォルダの指定を受けられずに終了するときの終了コード（詳細設計§7.1）。
 * sysexits.h の EX_USAGE（コマンドの使い方の誤り）。
 */
export const EXIT_CODE_TEST_BUILD_MISUSE = 64;
