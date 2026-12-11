import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nodeAtomicFs } from '../../src/main/storage/atomic-write.ts';
import type { AtomicFs } from '../../src/main/storage/atomic-write.ts';
import { defaultGenerationId, openDataFolder } from '../../src/main/storage/data-folder.ts';
import { DEFAULT_SETTINGS, SCHEMA_VERSION } from '../../src/shared/constants.ts';
import { parseGenerationId } from '../../src/shared/types/ids.ts';
import type { GenerationId } from '../../src/shared/types/ids.ts';

// データフォルダを開く（詳細設計§8.1・§8.5 の 1・2）。一時フォルダに、実際のファイルを作って確かめる。
// 書き込みの失敗は、AtomicFs（詳細設計§8.2）を差し替えて起こす。読み取りの失敗は、実際の状態（ファイルの代わりにフォルダ、
// 壊れた JSON など）で起こす。回収の中身（M2-03b。tests/main/storage-recovery.test.ts）と、強制終了の地点（M2-03c）は、ここでは確かめない。
//
// あえてやらなかったこと：権限がない状態（chmod）で、PERMISSION_DENIED を起こすこと。root で動く環境では、権限の検査が
// 効かず、結果が環境で変わる。errno の対応は、M2-02 の試験（tests/main/storage-atomic-write.test.ts）が確かめている。

const ID_A = 'a'.repeat(64);
const ID_B = 'b'.repeat(64);
const AT = '2026-12-11T09:30:00.000Z';
const NOW = new Date(AT);
const APP_VERSION = '0.1.0';
const FIRST_GENERATION = '20261211T093000Z-00000001' as GenerationId;
const SECOND_GENERATION = '20261211T093000Z-00000002' as GenerationId;

let base: string;
let root: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'data-folder-'));
  root = join(base, 'ReaderData');
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

/** 世代 ID を、1 つずつ増やして返す（呼ばれた回数も数える） */
function sequence(): { next: () => GenerationId; calls: () => number } {
  let count = 0;
  const ids = [FIRST_GENERATION, SECOND_GENERATION, '20261211T093000Z-00000003' as GenerationId];
  return {
    next: () => {
      const id = ids[count];
      count += 1;
      if (id === undefined) throw new Error('世代 ID が足りない');
      return id;
    },
    calls: () => count,
  };
}

/** 作る（開く）。`ids` を渡すと、世代 ID を、決まった順で作る */
function open(
  overrides: { fs?: AtomicFs; ids?: ReturnType<typeof sequence> } = {},
): ReturnType<typeof openDataFolder> {
  const ids = overrides.ids ?? sequence();
  return openDataFolder({
    root,
    appVersion: APP_VERSION,
    now: () => NOW,
    newGenerationId: ids.next,
    ...(overrides.fs === undefined ? {} : { fs: overrides.fs }),
  });
}

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8')) as unknown;
const writeJson = (path: string, value: unknown): void => {
  writeFileSync(path, JSON.stringify(value));
};
const generationPath = (id: GenerationId): string => join(root, 'sets', id);

const book = (id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  title: '吾輩は猫である',
  authors: ['夏目漱石'],
  language: 'ja',
  pageProgressionDirection: 'rtl',
  coverPath: null,
  originalFileName: 'neko.epub',
  fileSize: 100,
  importedAt: AT,
  lastOpenedAt: null,
  ...overrides,
});

/** フォルダの中身（相対パスと、ファイルの内容）。変わっていないことの確認に使う */
function snapshot(dir: string): Record<string, string> {
  const result: Record<string, string> = {};
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      const key = relative(dir, full);
      if (entry.isDirectory()) {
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

/** `rename` の置き換え先の名前を記録し、決めた名前のとき、失敗させる AtomicFs */
function spyFs(failOn?: { file: string; code: string }): { fs: AtomicFs; renames: string[] } {
  const renames: string[] = [];
  const fs: AtomicFs = {
    ...nodeAtomicFs,
    rename: async (from, to) => {
      const name = basename(to);
      renames.push(name);
      if (failOn?.file === name) {
        throw Object.assign(new Error(`${failOn.code}: ${to}`), { code: failOn.code });
      }
      await nodeAtomicFs.rename(from, to);
    },
  };
  return { fs, renames };
}

describe('データフォルダの初期化（active.json がないとき）', () => {
  it('フォルダがなくても、世代と保存ファイルを作り、その世代を開く', async () => {
    const result = await open();

    expect(result).toStrictEqual({
      ok: true,
      value: {
        root,
        generationId: FIRST_GENERATION,
        generationRoot: generationPath(FIRST_GENERATION),
        library: { schemaVersion: SCHEMA_VERSION, books: [] },
        recovery: { removed: 0, failed: 0 },
      },
    });
    const generation = generationPath(FIRST_GENERATION);
    expect(readJson(join(root, 'active.json'))).toStrictEqual({
      schemaVersion: SCHEMA_VERSION,
      generationId: FIRST_GENERATION,
      switchedAt: AT,
    });
    expect(readJson(join(generation, 'meta.json'))).toStrictEqual({
      schemaVersion: SCHEMA_VERSION,
      createdAt: AT,
      appVersion: APP_VERSION,
    });
    expect(readJson(join(generation, 'library.json'))).toStrictEqual({
      schemaVersion: SCHEMA_VERSION,
      books: [],
    });
    expect(readJson(join(generation, 'settings.json'))).toStrictEqual(DEFAULT_SETTINGS);
    expect(readdirSync(join(generation, 'books'))).toStrictEqual([]);
    expect(readdirSync(join(generation, 'userdata'))).toStrictEqual([]);
    expect(readdirSync(join(root, 'sets'))).toStrictEqual([FIRST_GENERATION]);
  });

  it('JSON は、インデント 2 と末尾の改行で書く（利用者が Finder で見ても読める）', async () => {
    await open();

    const raw = readFileSync(join(generationPath(FIRST_GENERATION), 'library.json'), 'utf8');
    expect(raw).toBe(`${JSON.stringify({ schemaVersion: SCHEMA_VERSION, books: [] }, null, 2)}\n`);
    const active = readFileSync(join(root, 'active.json'), 'utf8');
    expect(active.endsWith('}\n')).toBe(true);
    expect(active).toContain('\n  "generationId"');
  });

  it('active.json は、最後に置く（それが確定点）', async () => {
    const spy = spyFs();

    await open({ fs: spy.fs });

    expect(spy.renames).toHaveLength(4);
    expect(spy.renames.at(-1)).toBe('active.json');
    expect([...spy.renames.slice(0, 3)].sort()).toStrictEqual([
      'library.json',
      'meta.json',
      'settings.json',
    ]);
  });

  it('世代 ID と日時を決める関数を渡さなければ、既定の作りかた（規則に合う ID、いまの時刻）を使う', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-11T23:59:59.900Z'));
      const result = await openDataFolder({ root, appVersion: APP_VERSION });

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(parseGenerationId(result.value.generationId).ok).toBe(true);
      expect(result.value.generationId.startsWith('20261211T235959Z-')).toBe(true);
      expect(readJson(join(root, 'active.json'))).toMatchObject({
        switchedAt: '2026-12-11T23:59:59.900Z',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('同じ名前の世代がすでにあれば、作り直さず、失敗にする（何も壊さない）', async () => {
    mkdirSync(generationPath(FIRST_GENERATION), { recursive: true });
    writeFileSync(join(generationPath(FIRST_GENERATION), 'marker.txt'), 'KEEP');

    const result = await open();

    expect(result.ok).toBe(false);
    expect(readFileSync(join(generationPath(FIRST_GENERATION), 'marker.txt'), 'utf8')).toBe('KEEP');
    expect(existsSync(join(root, 'active.json'))).toBe(false);
  });
});

describe('データフォルダの初期化が、途中で失敗したとき', () => {
  it('どのファイルの置き換えで失敗しても、失敗を返し、active.json も、世代のフォルダも残らない', async () => {
    for (const file of ['meta.json', 'library.json', 'settings.json', 'active.json']) {
      rmSync(root, { recursive: true, force: true });
      const spy = spyFs({ file, code: 'ENOSPC' });

      const result = await open({ fs: spy.fs });

      expect(result, file).toStrictEqual({
        ok: false,
        error: { code: 'DISK_FULL', detail: 'ENOSPC' },
      });
      expect(existsSync(join(root, 'active.json')), file).toBe(false);
      expect(readdirSync(join(root, 'sets')), file).toStrictEqual([]);
    }
  });

  it('失敗の種類は、M2-02 と同じ対応（EACCES は PERMISSION_DENIED、そのほかは IO）', async () => {
    const denied = await open({ fs: spyFs({ file: 'meta.json', code: 'EACCES' }).fs });
    expect(denied).toStrictEqual({
      ok: false,
      error: { code: 'PERMISSION_DENIED', detail: 'EACCES' },
    });
    const other = await open({ fs: spyFs({ file: 'meta.json', code: 'EIO' }).fs });
    expect(other).toStrictEqual({ ok: false, error: { code: 'IO', detail: 'EIO' } });
  });

  it('active.json の前で終わった世代（空）が残っていても、次の起動で、新しく初期化できる', async () => {
    await open();
    rmSync(join(root, 'active.json'));

    const ids = sequence();
    ids.next(); // 1つ目（すでにある世代）を使った
    const result = await open({ ids });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.generationId).toBe(SECOND_GENERATION);
    // 前の空の世代は、初期化のあとの回収が消す
    expect(existsSync(generationPath(FIRST_GENERATION))).toBe(false);
    expect(result.value.recovery).toStrictEqual({ removed: 1, failed: 0 });
  });

  it('世代のフォルダだけ（中身が何もない）、meta.json だけ、が残っていても、次の起動で、新しく初期化できる', async () => {
    mkdirSync(generationPath(FIRST_GENERATION), { recursive: true });
    const half = '20261211T093000Z-0000000a' as GenerationId;
    mkdirSync(join(generationPath(half), 'books'), { recursive: true });
    writeJson(join(generationPath(half), 'meta.json'), {
      schemaVersion: SCHEMA_VERSION,
      createdAt: AT,
      appVersion: APP_VERSION,
    });
    const ids = sequence();
    ids.next(); // 1つ目（すでにあるフォルダ）を使った

    const result = await open({ ids });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.generationId).toBe(SECOND_GENERATION);
    expect(existsSync(generationPath(half))).toBe(false);
    expect(existsSync(generationPath(FIRST_GENERATION))).toBe(false);
    expect(result.value.recovery).toStrictEqual({ removed: 2, failed: 0 });
  });

  it('データフォルダの場所が、ふつうのファイルなら、IO（何も壊さない）', async () => {
    writeFileSync(root, 'これはファイル');

    const result = await open();

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('IO');
    expect(readFileSync(root, 'utf8')).toBe('これはファイル');
  });
});

describe('active.json がなくても、初期化してはいけないとき', () => {
  /** 世代を1つ作って、active.json だけを消す（利用者が、うっかり消した状態） */
  async function withLostActive(): Promise<{ generation: string }> {
    await open();
    rmSync(join(root, 'active.json'));
    return { generation: generationPath(FIRST_GENERATION) };
  }

  async function expectRefused(): Promise<void> {
    const before = snapshot(root);
    const ids = sequence();
    ids.next();

    const result = await open({ ids });

    expect(result).toStrictEqual({ ok: false, error: { code: 'IO', detail: 'ACTIVE_MISSING' } });
    expect(snapshot(root)).toStrictEqual(before);
    expect(ids.calls()).toBe(1);
  }

  it('本が登録されている世代があるとき（何も作らず、何も消さない）', async () => {
    const { generation } = await withLostActive();
    writeJson(join(generation, 'library.json'), {
      schemaVersion: SCHEMA_VERSION,
      books: [book(ID_A)],
    });
    await expectRefused();
  });

  it('索引にない本のフォルダがある世代も、数える（索引が壊れる前の本かもしれない）', async () => {
    const { generation } = await withLostActive();
    mkdirSync(join(generation, 'books', ID_A));
    writeFileSync(join(generation, 'books', ID_A, 'book.epub'), 'EPUB');
    await expectRefused();
  });

  it('userdata がある世代も、数える', async () => {
    const { generation } = await withLostActive();
    writeFileSync(join(generation, 'userdata', `${ID_A}.json`), '{}');
    await expectRefused();
  });

  it('library.json が読めない世代は、空と見なさない', async () => {
    const { generation } = await withLostActive();
    writeFileSync(join(generation, 'library.json'), '{ 壊れた');
    await expectRefused();
  });

  it('library.json の形が違う世代も、空と見なさない', async () => {
    const { generation } = await withLostActive();
    writeJson(join(generation, 'library.json'), { schemaVersion: SCHEMA_VERSION, books: 'x' });
    await expectRefused();
  });

  it('世代の名前でないもの（.DS_Store・別のフォルダ・名前だけが世代のファイル）は、数えず、初期化できる', async () => {
    mkdirSync(join(root, 'sets'), { recursive: true });
    writeFileSync(join(root, 'sets', '.DS_Store'), 'x');
    mkdirSync(join(root, 'sets', 'e2e', 'books', ID_A), { recursive: true });
    writeFileSync(join(root, 'sets', 'e2e', 'books', ID_A, 'book.epub'), 'EPUB');
    writeFileSync(join(root, 'sets', '20261211T093000Z-aaaaaaaa'), 'ファイル');

    const result = await open();

    expect(result.ok).toBe(true);
    expect(readFileSync(join(root, 'sets', 'e2e', 'books', ID_A, 'book.epub'), 'utf8')).toBe(
      'EPUB',
    );
    expect(readFileSync(join(root, 'sets', '.DS_Store'), 'utf8')).toBe('x');
  });
});

describe('データフォルダを開く（active.json があるとき）', () => {
  it('2回目は、同じ世代を開き、何も変えず、新しい世代 ID を作らない', async () => {
    await open();
    const before = snapshot(root);
    const ids = sequence();

    const second = await open({ ids });

    expect(second).toStrictEqual({
      ok: true,
      value: {
        root,
        generationId: FIRST_GENERATION,
        generationRoot: generationPath(FIRST_GENERATION),
        library: { schemaVersion: SCHEMA_VERSION, books: [] },
        recovery: { removed: 0, failed: 0 },
      },
    });
    expect(ids.calls()).toBe(0);
    expect(snapshot(root)).toStrictEqual(before);
  });

  it('索引に登録された本を、検査した形で返す', async () => {
    await open();
    const generation = generationPath(FIRST_GENERATION);
    writeJson(join(generation, 'library.json'), {
      schemaVersion: SCHEMA_VERSION,
      books: [
        book(ID_A),
        book(ID_B, { title: '坊っちゃん', coverPath: `books/${ID_B}/cover.png` }),
      ],
    });

    const result = await open();

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.library.books.map((entry) => entry.id)).toStrictEqual([ID_A, ID_B]);
    expect(result.value.library.books[1]?.title).toBe('坊っちゃん');
  });

  it('active.json が指す世代を開く（ほかの世代があっても、指す世代を開き、ほかの世代は、回収が消す）', async () => {
    await open();
    const second = generationPath(SECOND_GENERATION);
    mkdirSync(join(second, 'books'), { recursive: true });
    mkdirSync(join(second, 'userdata'));
    writeJson(join(second, 'meta.json'), {
      schemaVersion: SCHEMA_VERSION,
      createdAt: AT,
      appVersion: '0.2.0',
    });
    writeJson(join(second, 'library.json'), { schemaVersion: SCHEMA_VERSION, books: [book(ID_A)] });
    writeJson(join(root, 'active.json'), {
      schemaVersion: SCHEMA_VERSION,
      generationId: SECOND_GENERATION,
      switchedAt: AT,
    });
    const before = snapshot(generationPath(SECOND_GENERATION));

    const result = await open();

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.generationId).toBe(SECOND_GENERATION);
    expect(result.value.library.books).toHaveLength(1);
    expect(result.value.recovery).toStrictEqual({ removed: 1, failed: 0 });
    expect(existsSync(generationPath(FIRST_GENERATION))).toBe(false);
    expect(snapshot(generationPath(SECOND_GENERATION))).toStrictEqual(before);
  });
});

describe('データフォルダの検査（壊れている・形が違う）', () => {
  /** 初期化して、その世代のフォルダを返す */
  async function initialized(): Promise<string> {
    await open();
    return generationPath(FIRST_GENERATION);
  }

  async function expectProblem(detail: string): Promise<void> {
    const before = snapshot(root);
    const result = await open();
    expect(result, detail).toStrictEqual({ ok: false, error: { code: 'IO', detail } });
    expect(snapshot(root), detail).toStrictEqual(before);
  }

  it('active.json が、壊れた JSON・空・形の違い・規則に合わない世代 ID のとき、ACTIVE_INVALID（何も変えない）', async () => {
    await initialized();
    const cases: Record<string, string> = {
      壊れたJSON: '{ 壊れた',
      空のファイル: '',
      配列: '[]',
      世代IDがない: JSON.stringify({ schemaVersion: SCHEMA_VERSION, switchedAt: AT }),
      親へたどる世代ID: JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        generationId: `../${FIRST_GENERATION}`,
        switchedAt: AT,
      }),
      日時が不正: JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        generationId: FIRST_GENERATION,
        switchedAt: '昨日',
      }),
      版が壊れている: JSON.stringify({
        schemaVersion: 'one',
        generationId: FIRST_GENERATION,
        switchedAt: AT,
      }),
    };
    for (const [label, raw] of Object.entries(cases)) {
      writeFileSync(join(root, 'active.json'), raw);
      const before = snapshot(root);
      const result = await open();
      expect(result, label).toStrictEqual({
        ok: false,
        error: { code: 'IO', detail: 'ACTIVE_INVALID' },
      });
      expect(snapshot(root), label).toStrictEqual(before);
    }
  });

  it('active.json が指す世代のフォルダがないとき、GENERATION_MISSING', async () => {
    await initialized();
    writeJson(join(root, 'active.json'), {
      schemaVersion: SCHEMA_VERSION,
      generationId: SECOND_GENERATION,
      switchedAt: AT,
    });
    await expectProblem('GENERATION_MISSING');
  });

  it('meta.json が、ない・壊れている・形が違うとき、META_INVALID', async () => {
    const generation = await initialized();
    const cases: Record<string, string | null> = {
      ない: null,
      壊れたJSON: '{ 壊れた',
      形が違う: JSON.stringify({ schemaVersion: SCHEMA_VERSION, createdAt: 'x', appVersion: '1' }),
    };
    for (const [label, raw] of Object.entries(cases)) {
      if (raw === null) rmSync(join(generation, 'meta.json'));
      else writeFileSync(join(generation, 'meta.json'), raw);
      const before = snapshot(root);
      const result = await open();
      expect(result, label).toStrictEqual({
        ok: false,
        error: { code: 'IO', detail: 'META_INVALID' },
      });
      expect(snapshot(root), label).toStrictEqual(before);
    }
  });

  it('library.json が、ない・壊れている・形が違う・同じ id が重複しているとき、LIBRARY_INVALID', async () => {
    const generation = await initialized();
    const cases: Record<string, string | null> = {
      ない: null,
      壊れたJSON: '{ 壊れた',
      本の形が違う: JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        books: [book(ID_A, { title: 1 })],
      }),
      idが重複: JSON.stringify({ schemaVersion: SCHEMA_VERSION, books: [book(ID_A), book(ID_A)] }),
    };
    for (const [label, raw] of Object.entries(cases)) {
      if (raw === null) rmSync(join(generation, 'library.json'));
      else writeFileSync(join(generation, 'library.json'), raw);
      const before = snapshot(root);
      const result = await open();
      expect(result, label).toStrictEqual({
        ok: false,
        error: { code: 'IO', detail: 'LIBRARY_INVALID' },
      });
      expect(snapshot(root), label).toStrictEqual(before);
    }
  });

  it('active.json が指す世代が、フォルダでなくファイルのとき、GENERATION_MISSING', async () => {
    await initialized();
    rmSync(generationPath(FIRST_GENERATION), { recursive: true });
    writeFileSync(generationPath(FIRST_GENERATION), 'これはファイル');
    await expectProblem('GENERATION_MISSING');
  });

  it('sets がファイルのとき（世代のフォルダを確かめられない）は、読み書きの失敗として IO（何も変えない）', async () => {
    await initialized();
    rmSync(join(root, 'sets'), { recursive: true });
    writeFileSync(join(root, 'sets'), 'これはファイル');
    await expectProblem('ENOTDIR');
  });

  it('active.json がファイルでなくフォルダのときは、読めない（IO。何も変えない）', async () => {
    mkdirSync(join(root, 'active.json'), { recursive: true });
    const before = snapshot(root);

    const result = await open();

    expect(result).toStrictEqual({ ok: false, error: { code: 'IO', detail: 'EISDIR' } });
    expect(snapshot(root)).toStrictEqual(before);
  });
});

describe('知らない（新しい）保存形式の版', () => {
  const NEWER = SCHEMA_VERSION + 1;

  async function expectUnknown(): Promise<void> {
    const before = snapshot(root);
    const ids = sequence();
    const result = await open({ ids });
    expect(result).toStrictEqual({ ok: false, error: { code: 'SCHEMA_UNKNOWN' } });
    expect(snapshot(root)).toStrictEqual(before);
    expect(ids.calls()).toBe(0);
  }

  it('active.json の版が新しいとき、SCHEMA_UNKNOWN（ほかの項目が壊れていても。何も読み書きしない）', async () => {
    await open();
    writeJson(join(root, 'active.json'), { schemaVersion: NEWER, generationId: 42 });
    await expectUnknown();
  });

  it('meta.json の版が新しいとき、SCHEMA_UNKNOWN', async () => {
    await open();
    writeJson(join(generationPath(FIRST_GENERATION), 'meta.json'), {
      schemaVersion: NEWER,
      anything: true,
    });
    await expectUnknown();
  });

  it('library.json の版が新しいとき、SCHEMA_UNKNOWN（本の形が、いまの形でなくても）', async () => {
    await open();
    writeJson(join(generationPath(FIRST_GENERATION), 'library.json'), {
      schemaVersion: NEWER,
      books: [{ new: 'shape' }],
    });
    await expectUnknown();
  });
});

describe('defaultGenerationId', () => {
  it('UTC の日時と、乱数の16進から作る（規則に合う）', () => {
    const id = defaultGenerationId(
      new Date('2026-12-11T09:30:05.123Z'),
      Uint8Array.from([0x3f, 0xa9, 0xc2, 0xd1]),
    );

    expect(id).toBe('20261211T093005Z-3fa9c2d1');
    expect(parseGenerationId(id).ok).toBe(true);
  });

  it('時刻は UTC で数える（日本時間の午前でも、前の日の UTC になる）', () => {
    const id = defaultGenerationId(
      new Date('2026-12-12T08:00:00+09:00'),
      Uint8Array.from([0, 0, 0, 1]),
    );

    expect(id).toBe('20261211T230000Z-00000001');
  });

  it('乱数が違えば、同じ時刻でも違う ID になる。先頭が 0 のバイトも、2 桁で書く', () => {
    const at = new Date('2026-01-02T03:04:05Z');
    const a = defaultGenerationId(at, Uint8Array.from([0x00, 0x0a, 0x00, 0xff]));
    const b = defaultGenerationId(at, Uint8Array.from([0x00, 0x0a, 0x00, 0xfe]));

    expect(a).toBe('20260102T030405Z-000a00ff');
    expect(b).not.toBe(a);
  });
});
