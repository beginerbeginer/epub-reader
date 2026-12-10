import { join } from 'node:path';

// 試験用ビルドだけの、本の置き場（仮）。詳細設計§7.1「試験用ビルド」の「本の置き場（仮）」の行。
// 実Electronの試験が、本をデータフォルダに置き（tests/e2e/support/book-store.ts）、`app://book/<bookId>` で取れるようにする。
// データフォルダの検証と有効世代（M2-03・M2-04）ができたら、この仮実装は消して、本物の置き場を使う。
//
// あえてやらなかったこと：
// - 有効世代（active.json が指す世代）を読むこと。それは M2-03 の仕事。ここは、決まった名前（sets/e2e）の世代を1つ、そのまま使う。
// - 本番のビルドで使えるようにすること。呼ぶ側（src/main/index.ts）が、`__READER_TEST_HOOKS__` が真のときだけ呼ぶ。
//   本番のバンドルからは、この関数ごと消える（scripts/build-modes.test.ts が確かめる）。
// - userData の外を指せるようにすること。試験の一時フォルダの外へ、本を置いたり読んだりしないため。

/** 試験用ビルドの、本の置き場（世代のフォルダ）：`<userData>/ReaderData/sets/e2e`。本は、この下の `books/<bookId>/book.epub`。 */
export function testDataRoot(userData: string): string {
  return join(userData, 'ReaderData', 'sets', 'e2e');
}
