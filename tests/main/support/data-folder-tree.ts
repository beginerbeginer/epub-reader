import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

// 起動時のデータフォルダの試験（M2-04。data-folder-holder.test.ts・data-folder-protocol.test.ts）が、共有する補助。

/** 壊れたデータフォルダに置く、本の ID。 */
export const SEEDED_BOOK_ID = 'c'.repeat(64);

/** 壊れたデータフォルダに置く、世代の名前（世代 ID の規則に合う）。 */
export const SEEDED_GENERATION = '20261210T000000Z-0000abcd';

/**
 * フォルダの中身の全体：相対パス → フォルダは null、ファイルは中身の base64。
 * 「何も書かず、何も消さない」を、ファイルの名前だけでなく、バイト列まで含めて、まるごと比べるのに使う。
 */
export function snapshotTree(directory: string): Record<string, string | null> {
  const entries: Record<string, string | null> = {};
  const walk = (current: string): void => {
    for (const name of readdirSync(current).sort()) {
      const path = join(current, name);
      const key = relative(directory, path);
      if (statSync(path).isDirectory()) {
        entries[key] = null;
        walk(path);
      } else {
        entries[key] = readFileSync(path).toString('base64');
      }
    }
  };
  walk(directory);
  return entries;
}

/**
 * `active.json` が壊れた（JSON でない）データフォルダを、`root`（`ReaderData` に当たるフォルダ）に作る。
 * 起動時の回収が消すもの（索引にない本・userdata、作業領域の中身、一時ファイル）を、わざと置く：
 * 開けないまま、回収が走ってしまうと、これらが消えるので、「何も消さない」の見張りになる。
 * 置いた本は、`sets/<世代>/books/<SEEDED_BOOK_ID>/book.epub`（試験が、これを返してはならないことを確かめる）。
 */
export function seedBrokenDataFolder(root: string): void {
  const generation = join(root, 'sets', SEEDED_GENERATION);
  mkdirSync(join(generation, 'books', SEEDED_BOOK_ID), { recursive: true });
  mkdirSync(join(generation, 'userdata'), { recursive: true });
  mkdirSync(join(root, 'work'), { recursive: true });

  writeFileSync(join(root, 'active.json'), '{ not json');
  writeFileSync(join(generation, 'meta.json'), '{"schemaVersion":1}');
  writeFileSync(join(generation, 'library.json'), '{"schemaVersion":1,"books":[]}');
  writeFileSync(join(generation, 'settings.json'), '{}');
  writeFileSync(join(generation, 'books', SEEDED_BOOK_ID, 'book.epub'), 'EPUB-BYTES');
  writeFileSync(join(generation, 'books', SEEDED_BOOK_ID, 'cover.png'), 'PNG-BYTES');
  writeFileSync(join(generation, 'userdata', `${SEEDED_BOOK_ID}.json`), '{"position":null}');
  writeFileSync(join(root, 'work', 'leftover.epub'), 'WORK-BYTES');
  writeFileSync(join(root, '.active.json.0123456789abcdef.tmp'), 'TEMP-BYTES');
}
