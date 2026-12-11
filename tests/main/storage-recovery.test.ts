import type { Dirent } from 'node:fs';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseLibraryFile } from '../../src/main/storage/data-files.ts';
import { openDataFolder } from '../../src/main/storage/data-folder.ts';
import { recoverDataFolder } from '../../src/main/storage/recovery.ts';
import type { RecoveryTarget } from '../../src/main/storage/recovery.ts';
import { SCHEMA_VERSION } from '../../src/shared/constants.ts';
import type { GenerationId } from '../../src/shared/types/ids.ts';

// 起動時の回収（詳細設計§8.5 の 3・4）。一時フォルダに、`openDataFolder` で作ったデータフォルダへ、実際のファイル・フォルダで
// 「残りもの」を手で足してから、回収する。消す操作の失敗は、`removePath` を差し替えて起こす。
// 強制終了のあとに、残りものが消えること自体は、M2-08〜M2-10 の試験が確かめる。ここでは、残りものを、手で作る。
//
// あえてやらなかったこと：権限がない状態（chmod）で、消せない状況を作ること。root で動く環境では、権限の検査が効かず、
// 結果が環境で変わる。消せないときの扱いは、`removePath` の差し替えで確かめる。

const ID_A = 'a'.repeat(64); // 索引に載る
const ID_B = 'b'.repeat(64); // 索引に載る
const ID_C = 'c'.repeat(64); // 索引に載らない
const ID_D = 'd'.repeat(64); // 索引に載らない
const HEX = '0123456789abcdef'; // 一時ファイルの乱数（16桁）
const AT = '2026-12-11T09:30:00.000Z';
const APP_VERSION = '0.1.0';
const ACTIVE = '20261211T093000Z-00000001' as GenerationId;
const OTHER = '20261211T093000Z-00000002';
const HALF = '20261211T093000Z-00000003';

let base: string;
let root: string;
/** データフォルダの外。リンク先に使い、消されていないことを確かめる */
let outside: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'recovery-'));
  root = join(base, 'ReaderData');
  outside = join(base, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'keep.txt'), '外のファイル');
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

/** 有効世代の中のパス */
const gen = (...parts: string[]): string => join(root, 'sets', ACTIVE, ...parts);
const put = (path: string, content = 'x'): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};
/** 原子的な書き込みの一時ファイルの名前（`.<名前>.<16桁の16進>.tmp`） */
const tmpName = (name: string, hex = HEX): string => `.${name}.${hex}.tmp`;

const bookEntry = (id: string): Record<string, unknown> => ({
  id,
  title: '吾輩は猫である',
  authors: ['夏目漱石'],
  language: 'ja',
  pageProgressionDirection: 'rtl',
  coverPath: `books/${id}/cover.jpg`,
  originalFileName: 'neko.epub',
  fileSize: 100,
  importedAt: AT,
  lastOpenedAt: null,
});

/** データフォルダを初期化し、本を2冊（A・B）登録した状態にする。回収の対象は、この状態に足す */
async function setup(): Promise<RecoveryTarget> {
  const opened = await openDataFolder({
    root,
    appVersion: APP_VERSION,
    now: () => new Date(AT),
    newGenerationId: () => ACTIVE,
  });
  if (!opened.ok) throw new Error('初期化に失敗した');
  const libraryJson = { schemaVersion: SCHEMA_VERSION, books: [bookEntry(ID_A), bookEntry(ID_B)] };
  const library = parseLibraryFile(libraryJson);
  if (!library.ok) throw new Error('索引の作り物が、不正');
  writeFileSync(gen('library.json'), JSON.stringify(libraryJson));
  for (const id of [ID_A, ID_B]) {
    put(gen('books', id, 'book.epub'), `本 ${id}`);
    put(gen('books', id, 'cover.jpg'), `表紙 ${id}`);
    put(gen('userdata', `${id}.json`), `{"book":"${id}"}`);
  }
  return { root, generationId: ACTIVE, library: library.value };
}

/** 開く（`setup` と同じ設定）。回収は、この中から呼ばれる */
const open = (removePath?: (path: string) => Promise<void>): ReturnType<typeof openDataFolder> =>
  openDataFolder({
    root,
    appVersion: APP_VERSION,
    now: () => new Date(AT),
    newGenerationId: () => ACTIVE,
    ...(removePath === undefined ? {} : { removePath }),
  });

/** フォルダの中身（相対パスと、ファイルの内容。リンクは、たどらず、リンク先の名前）。変わっていないことの確認に使う */
function snapshot(dir: string): Record<string, string> {
  const result: Record<string, string> = {};
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      const key = relative(dir, full);
      if (entry.isSymbolicLink()) {
        result[key] = `-> ${readlinkSync(full)}`;
      } else if (entry.isDirectory()) {
        result[`${key}/`] = '';
        walk(full);
      } else {
        result[key] = readFileSync(full, 'utf8');
      }
    }
  };
  walk(dir);
  return result;
}

/** 消す操作に渡されたパスを記録し、本物を消す */
function recordingRemove(): { removePath: (path: string) => Promise<void>; paths: string[] } {
  const paths: string[] = [];
  return {
    paths,
    removePath: async (path) => {
      paths.push(path);
      await rm(path, { recursive: true, force: true });
    },
  };
}

describe('recoverDataFolder：索引に載らない本と userdata', () => {
  it('索引に載らない books/<id>/ を、中身ごと消し、載っている本のフォルダは、そのまま残す', async () => {
    const target = await setup();
    const clean = snapshot(root);
    put(gen('books', ID_C, 'book.epub'));
    put(gen('books', ID_C, 'cover.jpg'));
    put(gen('books', ID_D, 'book.epub'));

    const report = await recoverDataFolder(target);

    expect(report).toStrictEqual({ removed: 2, failed: 0 });
    expect(snapshot(root)).toStrictEqual(clean);
  });

  it('索引に載らない userdata/<id>.json を消し、載っている本の userdata は残す', async () => {
    const target = await setup();
    const clean = snapshot(root);
    put(gen('userdata', `${ID_C}.json`));
    put(gen('userdata', `${ID_D}.json`));

    const report = await recoverDataFolder(target);

    expect(report).toStrictEqual({ removed: 2, failed: 0 });
    expect(snapshot(root)).toStrictEqual(clean);
  });

  it('知らない名前・違う型のものは、消さない（books/・userdata/ の中、載っている本のフォルダの中）', async () => {
    const target = await setup();
    put(gen('books', 'notes.txt'));
    put(gen('books', '.DS_Store'));
    put(gen('books', ID_C)); // フォルダであるべき名前の、ファイル
    put(gen('books', 'C'.repeat(64), 'book.epub')); // 大文字は、本の ID の規則に合わない
    put(gen('books', 'c'.repeat(63), 'book.epub')); // 63 桁
    put(gen('books', `${ID_C}0`, 'book.epub')); // 65 桁
    put(gen('books', ID_A, 'extra.bin'));
    put(gen('books', ID_A, 'notes', 'memo.txt'));
    put(gen('userdata', 'readme.md'));
    put(gen('userdata', `${ID_C}.json`, 'inner.txt')); // ファイルであるべき名前の、フォルダ
    put(gen('userdata', `${ID_C}.JSON`));
    put(gen('userdata', `${ID_C}.json.bak`));
    put(gen('userdata', `${'c'.repeat(63)}.json`));
    put(gen('userdata', '.json'));
    const before = snapshot(root);

    const report = await recoverDataFolder(target);

    expect(report).toStrictEqual({ removed: 0, failed: 0 });
    expect(snapshot(root)).toStrictEqual(before);
  });
});

describe('recoverDataFolder：残った一時ファイル', () => {
  it('データフォルダの直下・有効世代の直下・userdata/・載っている本のフォルダの、一時ファイルを消す', async () => {
    const target = await setup();
    // 一時ファイルの名前に見えても、そうでないもの（同じフォルダに置いても、残る）
    put(join(root, '.hidden'));
    put(gen('.DS_Store'));
    put(gen('meta.json.' + HEX + '.tmp')); // 先頭が `.` でない
    put(gen('.x.json.0123456789abcde.tmp')); // 乱数が 15 桁
    put(gen('userdata', '.y.json.0123456789abcdef0.tmp')); // 乱数が 17 桁
    put(gen('.settings.json.0123456789ABCDEF.tmp')); // 大文字
    put(gen('books', ID_A, `${tmpName('cover.jpg')}.bak`)); // 末尾が `.tmp` でない
    put(gen('.dir.' + HEX + '.tmp', 'inner.txt')); // ふつうのファイルでなく、フォルダ
    const kept = snapshot(root);
    put(join(root, tmpName('active.json')));
    put(gen(tmpName('meta.json')));
    put(gen(tmpName('library.json')));
    put(gen('userdata', tmpName(`${ID_A}.json`)));
    put(gen('books', ID_A, tmpName('cover.jpg')));

    const report = await recoverDataFolder(target);

    expect(report).toStrictEqual({ removed: 5, failed: 0 });
    expect(snapshot(root)).toStrictEqual(kept);
  });
});

describe('recoverDataFolder：作業フォルダ（work/）', () => {
  it('work/ の中身（ファイル・フォルダ・リンク）を消し、work/ は残す。リンク先は、たどらない', async () => {
    const target = await setup();
    put(join(root, 'work', 'import-1', 'book.epub'));
    put(join(root, 'work', 'loose.tmp'));
    symlinkSync(outside, join(root, 'work', 'link'));

    const report = await recoverDataFolder(target);

    expect(report).toStrictEqual({ removed: 3, failed: 0 });
    expect(readdirSync(join(root, 'work'))).toStrictEqual([]);
    expect(readdirSync(outside)).toStrictEqual(['keep.txt']);
  });

  it('work がない・ファイル・リンクのときは、何もしない（リンク先を消さない）', async () => {
    const target = await setup();
    const clean = snapshot(root);
    expect(await recoverDataFolder(target)).toStrictEqual({ removed: 0, failed: 0 });
    expect(snapshot(root)).toStrictEqual(clean);

    writeFileSync(join(root, 'work'), 'これはファイル');
    expect(await recoverDataFolder(target)).toStrictEqual({ removed: 0, failed: 0 });
    expect(readFileSync(join(root, 'work'), 'utf8')).toBe('これはファイル');
    rmSync(join(root, 'work'));

    symlinkSync(outside, join(root, 'work'));
    expect(await recoverDataFolder(target)).toStrictEqual({ removed: 0, failed: 0 });
    expect(lstatSync(join(root, 'work')).isSymbolicLink()).toBe(true);
    expect(readdirSync(outside)).toStrictEqual(['keep.txt']);
  });
});

describe('recoverDataFolder：有効でない世代', () => {
  it('有効でない世代（世代の名前のフォルダ）を消し、有効世代と、世代の名前でないものは残す', async () => {
    const target = await setup();
    put(join(root, 'sets', '.DS_Store'));
    put(join(root, 'sets', 'e2e', 'data.txt'));
    put(join(root, 'sets', '20261211T093000Z-0000000g', 'data.txt')); // 16 進でない
    put(join(root, 'sets', '20261211T093000Z-00000009')); // 世代の名前の、ファイル
    const kept = snapshot(root);
    put(join(root, 'sets', OTHER, 'meta.json'));
    put(join(root, 'sets', OTHER, 'books', ID_C, 'book.epub'));
    mkdirSync(join(root, 'sets', HALF));

    const report = await recoverDataFolder(target);

    expect(report).toStrictEqual({ removed: 2, failed: 0 });
    expect(snapshot(root)).toStrictEqual(kept);
  });
});

describe('recoverDataFolder：リンクと、有効世代のフォルダ', () => {
  it('シンボリックリンクは、たどらず、消さない（本のフォルダ・世代・userdata・一時ファイルの名前のリンク）', async () => {
    const target = await setup();
    symlinkSync(outside, gen('books', ID_C));
    symlinkSync(outside, join(root, 'sets', OTHER));
    symlinkSync(join(outside, 'keep.txt'), gen('userdata', `${ID_C}.json`));
    symlinkSync(join(outside, 'keep.txt'), gen(tmpName('library.json')));
    symlinkSync(outside, join(root, tmpName('active.json')));
    const before = snapshot(root);

    const report = await recoverDataFolder(target);

    expect(report).toStrictEqual({ removed: 0, failed: 0 });
    expect(snapshot(root)).toStrictEqual(before);
    expect(readdirSync(outside)).toStrictEqual(['keep.txt']);
  });

  it('有効世代のフォルダが、リンク・ないときは、何も消さない（ほかの残りものも）', async () => {
    const target = await setup();
    const real = join(base, 'real');
    mkdirSync(real);
    renameSync(gen(), join(real, ACTIVE));
    symlinkSync(join(real, ACTIVE), gen());
    put(join(real, ACTIVE, 'books', ID_C, 'book.epub'));
    put(join(root, 'sets', OTHER, 'meta.json'));
    put(join(root, 'work', 'import-1', 'book.epub'));
    put(join(root, tmpName('active.json')));
    const before = snapshot(base);

    expect(await recoverDataFolder(target)).toStrictEqual({ removed: 0, failed: 0 });
    expect(snapshot(base)).toStrictEqual(before);

    const missing = '20261211T093000Z-0000000f' as GenerationId;
    expect(await recoverDataFolder({ ...target, generationId: missing })).toStrictEqual({
      removed: 0,
      failed: 0,
    });
    expect(snapshot(base)).toStrictEqual(before);
  });

  it('有効世代の books/・userdata/ が、外のフォルダへのリンクのときは、先を読まず、外を消さない。失敗に数えて、ほかを続ける', async () => {
    const target = await setup();
    // 外の books/・userdata/：索引に載らない名前と、一時ファイルの名前が入っている
    const outsideBooks = join(base, 'outside-books');
    put(join(outsideBooks, ID_C, 'book.epub'));
    const outsideUserdata = join(base, 'outside-userdata');
    put(join(outsideUserdata, `${ID_C}.json`));
    put(join(outsideUserdata, tmpName('x.json')));
    rmSync(gen('books'), { recursive: true });
    symlinkSync(outsideBooks, gen('books'));
    rmSync(gen('userdata'), { recursive: true });
    symlinkSync(outsideUserdata, gen('userdata'));
    put(join(root, 'sets', OTHER, 'meta.json')); // ほかの残りものは、消す
    const before = { books: snapshot(outsideBooks), userdata: snapshot(outsideUserdata) };

    const report = await recoverDataFolder(target);

    expect(report).toStrictEqual({ removed: 1, failed: 2 });
    expect(snapshot(outsideBooks)).toStrictEqual(before.books);
    expect(snapshot(outsideUserdata)).toStrictEqual(before.userdata);
    expect(lstatSync(gen('books')).isSymbolicLink()).toBe(true);
    expect(lstatSync(gen('userdata')).isSymbolicLink()).toBe(true);
    expect(existsSync(join(root, 'sets', OTHER))).toBe(false);
  });

  it('sets/ が、リンクのときは、何も消さない（リンク先に、有効世代と、残りものがあっても）', async () => {
    const target = await setup();
    const realSets = join(base, 'real-sets');
    renameSync(join(root, 'sets'), realSets);
    symlinkSync(realSets, join(root, 'sets'));
    put(join(realSets, ACTIVE, 'books', ID_C, 'book.epub'));
    put(join(realSets, OTHER, 'meta.json'));
    put(join(root, 'work', 'import-1', 'book.epub'));
    put(join(root, tmpName('active.json')));
    const before = snapshot(base);

    expect(await recoverDataFolder(target)).toStrictEqual({ removed: 0, failed: 0 });
    expect(snapshot(base)).toStrictEqual(before);
  });

  it('データフォルダそのものが、リンクのときは、回収する（保存先を、別の場所へ移した使いかた）', async () => {
    const target = await setup();
    const moved = join(base, 'moved');
    renameSync(root, moved);
    symlinkSync(moved, root);
    put(join(moved, tmpName('active.json')));
    put(gen('books', ID_C, 'book.epub'));
    put(join(moved, 'work', 'import-1', 'book.epub'));
    put(join(moved, 'sets', OTHER, 'meta.json'));

    const report = await recoverDataFolder(target);

    expect(report).toStrictEqual({ removed: 4, failed: 0 });
    expect(existsSync(join(moved, tmpName('active.json')))).toBe(false);
    expect(existsSync(gen('books', ID_C))).toBe(false);
    expect(existsSync(join(moved, 'work', 'import-1'))).toBe(false);
    expect(existsSync(join(moved, 'sets', OTHER))).toBe(false);
    for (const id of [ID_A, ID_B]) {
      expect(readFileSync(gen('books', id, 'book.epub'), 'utf8')).toBe(`本 ${id}`);
    }
  });
});

describe('recoverDataFolder：消す対象と、渡すパス', () => {
  it('5 種類を、すべて消し、消す操作へ渡すパスは、すべてデータフォルダの中の、決まったパスだけ', async () => {
    const target = await setup();
    const clean = snapshot(root);
    put(join(root, tmpName('active.json')));
    put(gen(tmpName('meta.json')));
    put(gen('userdata', tmpName(`${ID_B}.json`)));
    put(gen('books', ID_A, tmpName('book.epub')));
    put(join(root, 'work', 'import-1', 'book.epub'));
    put(gen('books', ID_C, 'book.epub'));
    put(gen('userdata', `${ID_C}.json`));
    put(join(root, 'sets', OTHER, 'meta.json'));
    const recorder = recordingRemove();

    const report = await recoverDataFolder(target, { removePath: recorder.removePath });

    expect(report).toStrictEqual({ removed: 8, failed: 0 });
    for (const path of recorder.paths) expect(path.startsWith(`${root}${sep}`)).toBe(true);
    expect(recorder.paths.map((path) => relative(root, path)).sort()).toStrictEqual(
      [
        tmpName('active.json'),
        join('sets', ACTIVE, tmpName('meta.json')),
        join('sets', ACTIVE, 'userdata', tmpName(`${ID_B}.json`)),
        join('sets', ACTIVE, 'books', ID_A, tmpName('book.epub')),
        join('work', 'import-1'),
        join('sets', ACTIVE, 'books', ID_C),
        join('sets', ACTIVE, 'userdata', `${ID_C}.json`),
        join('sets', OTHER),
      ].sort(),
    );
    // work/ 自体は残る
    expect(snapshot(root)).toStrictEqual({ ...clean, 'work/': '' });
  });

  it('何も消すものがないときは、0 件を返し、何度呼んでも、同じ結果になる', async () => {
    const target = await setup();
    const clean = snapshot(root);
    put(gen('books', ID_C, 'book.epub'));

    expect(await recoverDataFolder(target)).toStrictEqual({ removed: 1, failed: 0 });
    expect(await recoverDataFolder(target)).toStrictEqual({ removed: 0, failed: 0 });
    expect(await recoverDataFolder(target)).toStrictEqual({ removed: 0, failed: 0 });
    expect(snapshot(root)).toStrictEqual(clean);
  });
});

describe('recoverDataFolder：消せないとき', () => {
  it('消せないものがあっても、ほかを消して続け、失敗を数える。次に呼ぶと、消せるようになったものが消える', async () => {
    const target = await setup();
    const clean = snapshot(root);
    put(gen('books', ID_C, 'book.epub'));
    put(gen('books', ID_D, 'book.epub'));
    put(gen('userdata', `${ID_C}.json`));
    put(join(root, 'sets', OTHER, 'meta.json'));
    const denied = (path: string): Promise<void> =>
      path.endsWith(ID_C)
        ? Promise.reject(Object.assign(new Error(`EACCES: ${path}`), { code: 'EACCES' }))
        : rm(path, { recursive: true, force: true });

    const first = await recoverDataFolder(target, { removePath: denied });

    expect(first).toStrictEqual({ removed: 3, failed: 1 });
    expect(existsSync(gen('books', ID_C))).toBe(true);
    expect(existsSync(gen('books', ID_D))).toBe(false);
    expect(existsSync(gen('userdata', `${ID_C}.json`))).toBe(false);

    expect(await recoverDataFolder(target)).toStrictEqual({ removed: 1, failed: 0 });
    expect(snapshot(root)).toStrictEqual(clean);
  });

  it('一覧を読めない失敗（権限・入出力）は、失敗に数えて、ほかを続ける。フォルダが消えていた失敗（ENOENT）は、数えない', async () => {
    const target = await setup();
    put(gen('books', ID_C, 'book.epub'));
    put(gen('userdata', `${ID_C}.json`));
    put(join(root, 'sets', OTHER, 'meta.json'));
    // userdata/ の一覧だけが失敗する（ほかは、本物の一覧）
    const failing =
      (code: string) =>
      (path: string): Promise<Dirent[]> =>
        path === gen('userdata')
          ? Promise.reject(Object.assign(new Error(`${code}: ${path}`), { code }))
          : readdir(path, { withFileTypes: true });

    expect(await recoverDataFolder(target, { listDirectory: failing('EACCES') })).toStrictEqual({
      removed: 2,
      failed: 1,
    });
    expect(existsSync(gen('userdata', `${ID_C}.json`))).toBe(true);
    expect(existsSync(gen('books', ID_C))).toBe(false);
    expect(existsSync(join(root, 'sets', OTHER))).toBe(false);

    expect(await recoverDataFolder(target, { listDirectory: failing('ENOENT') })).toStrictEqual({
      removed: 0,
      failed: 0,
    });
    expect(existsSync(gen('userdata', `${ID_C}.json`))).toBe(true);

    expect(await recoverDataFolder(target)).toStrictEqual({ removed: 1, failed: 0 });
    expect(existsSync(gen('userdata', `${ID_C}.json`))).toBe(false);
  });

  it('一覧を読めないフォルダ（フォルダの代わりにファイル）は、失敗に数えて、ほかを続ける。フォルダがないときは、数えない', async () => {
    const target = await setup();
    rmSync(gen('books'), { recursive: true });
    writeFileSync(gen('books'), 'これはファイル');
    put(gen('userdata', `${ID_C}.json`));

    expect(await recoverDataFolder(target)).toStrictEqual({ removed: 1, failed: 1 });
    expect(readFileSync(gen('books'), 'utf8')).toBe('これはファイル');

    rmSync(gen('books'));
    put(gen('userdata', `${ID_D}.json`));
    expect(await recoverDataFolder(target)).toStrictEqual({ removed: 1, failed: 0 });
  });
});

describe('openDataFolder：回収を呼ぶ', () => {
  /** 残りものを、一通り足す */
  function addLeftovers(): void {
    put(gen('books', ID_C, 'book.epub'));
    put(gen('userdata', `${ID_C}.json`));
    put(join(root, 'sets', OTHER, 'meta.json'));
    put(join(root, 'work', 'import-1', 'book.epub'));
    put(gen(tmpName('library.json')));
  }

  it('開くとき、検証が通ったあとで回収し、件数を返す。有効世代の保存ファイルと、載っている本は、変わらない', async () => {
    await setup();
    const clean = snapshot(root);
    addLeftovers();

    const result = await open();

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.recovery).toStrictEqual({ removed: 5, failed: 0 });
    expect(result.value.library.books.map((entry) => entry.id)).toStrictEqual([ID_A, ID_B]);
    // work/ 自体は残る
    expect(snapshot(root)).toStrictEqual({ ...clean, 'work/': '' });
  });

  it('初期化のあとも回収する（途中で終わった世代が消える）', async () => {
    mkdirSync(join(root, 'sets', HALF), { recursive: true });
    mkdirSync(join(root, 'sets', OTHER, 'books'), { recursive: true });
    put(join(root, 'sets', OTHER, 'meta.json'));

    const result = await open();

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.recovery).toStrictEqual({ removed: 2, failed: 0 });
    expect(readdirSync(join(root, 'sets'))).toStrictEqual([ACTIVE]);
  });

  it('検証できない状態では、何も消さない（索引にない本・別の世代・work の中身・一時ファイルがあっても）', async () => {
    const cases: [string, () => void, Record<string, string>][] = [
      [
        'active.json が壊れている',
        () => {
          writeFileSync(join(root, 'active.json'), '{');
        },
        { code: 'IO', detail: 'ACTIVE_INVALID' },
      ],
      [
        '指す世代がない',
        () => {
          rmSync(gen(), { recursive: true });
        },
        { code: 'IO', detail: 'GENERATION_MISSING' },
      ],
      [
        'meta.json が壊れている',
        () => {
          writeFileSync(gen('meta.json'), '{');
        },
        { code: 'IO', detail: 'META_INVALID' },
      ],
      [
        'library.json が壊れている',
        () => {
          writeFileSync(gen('library.json'), '{');
        },
        { code: 'IO', detail: 'LIBRARY_INVALID' },
      ],
      [
        'library.json が新しい版',
        () => {
          writeFileSync(
            gen('library.json'),
            JSON.stringify({ schemaVersion: SCHEMA_VERSION + 1, books: 'いまと違う形' }),
          );
        },
        { code: 'SCHEMA_UNKNOWN' },
      ],
      [
        'active.json がなく、本のある世代が残っている',
        () => {
          rmSync(join(root, 'active.json'));
        },
        { code: 'IO', detail: 'ACTIVE_MISSING' },
      ],
    ];
    for (const [label, breakIt, expected] of cases) {
      rmSync(root, { recursive: true, force: true });
      await setup();
      addLeftovers();
      breakIt();
      const before = snapshot(root);

      const result = await open();

      expect(result, label).toStrictEqual({ ok: false, error: expected });
      expect(snapshot(root), label).toStrictEqual(before);
    }
  });

  it('消す操作が、すべて失敗しても、開くのは成功し、失敗の数を返す', async () => {
    await setup();
    put(gen('books', ID_C, 'book.epub'));
    put(gen('userdata', `${ID_C}.json`));
    put(join(root, 'sets', OTHER, 'meta.json'));
    const denied = (path: string): Promise<void> =>
      Promise.reject(Object.assign(new Error(`EACCES: ${path}`), { code: 'EACCES' }));

    const result = await open(denied);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.recovery).toStrictEqual({ removed: 0, failed: 3 });
    expect(result.value.library.books).toHaveLength(2);
    expect(existsSync(gen('books', ID_C))).toBe(true);
    expect(existsSync(gen('userdata', `${ID_C}.json`))).toBe(true);
    expect(existsSync(join(root, 'sets', OTHER))).toBe(true);
  });
});
