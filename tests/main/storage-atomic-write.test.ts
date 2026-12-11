import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  isAtomicTempName,
  nodeAtomicFs,
  writeFileAtomic,
} from '../../src/main/storage/atomic-write.ts';
import type { AtomicFileHandle, AtomicFs } from '../../src/main/storage/atomic-write.ts';
import type { AppError } from '../../src/shared/types/errors.ts';

// 原子的な書き込み（詳細設計§8.2。M2-02）。一時フォルダに、実際のファイルを作って確かめる。
// 失敗は、`AtomicFs` を差し替えて起こす（実際にディスクを埋めない。テスト計画書§7.3）。

/** 大きな中身の大きさ（バイト）。書き込みが、1回で終わらない大きさ。 */
const LARGE_BYTES = 4 * 1024 * 1024;
/** 同時に書く数。 */
const CONCURRENT_WRITES = 20;
/** 同時の書き込みの、1つの中身の文字数。 */
const CONCURRENT_CONTENT_LENGTH = 100_000;
/** `a` の文字コード。 */
const CHAR_CODE_A = 97;

/** 失敗を起こせる段階。 */
type Step = 'create' | 'write' | 'sync' | 'close' | 'rename' | 'remove' | 'syncDirectory';

/** 段階ごとの、起こす失敗（投げる値）。 */
type Failures = Partial<Record<Step, unknown>>;

interface SpyFs {
  fs: AtomicFs;
  /** 呼んだ操作の名前を、呼んだ順に。 */
  calls: string[];
  /** 作ったファイルのパス。 */
  created: string[];
  /** 置き換えた（元、先）。 */
  renamed: (readonly [string, string])[];
  /** 消したファイルのパス。 */
  removed: string[];
  /** `fsync` したフォルダのパス。 */
  syncedDirectories: string[];
}

/** `code` を持つ、Node の例外と同じ形の例外。メッセージには、Node と同じく、パスを入れる。 */
function errno(code: string, path = '/some/path/.a.tmp'): Error {
  return Object.assign(new Error(`${code}: operation failed, '${path}'`), { code });
}

/**
 * 実際の操作（`nodeAtomicFs`）を、呼び出しの記録と、失敗の注入で包む。失敗は、実際の操作の「あと」に起こす
 * （一時ファイルが、実際にできている状態で、後始末を確かめるため）。ただし、作る・置き換える・消すは、失敗させるときに
 * 実際には行わない（作れなかった・置き換えられなかった・消せなかった状態にする）。
 */
function spyFs(failures: Failures = {}): SpyFs {
  const spy: SpyFs = {
    fs: nodeAtomicFs,
    calls: [],
    created: [],
    renamed: [],
    removed: [],
    syncedDirectories: [],
  };
  const failIfAsked = (step: Step): void => {
    if (step in failures) throw failures[step];
  };

  const fs: AtomicFs = {
    async createExclusive(path) {
      spy.calls.push('create');
      spy.created.push(path);
      failIfAsked('create');
      const real = await nodeAtomicFs.createExclusive(path);
      let closed = false;
      const handle: AtomicFileHandle = {
        async write(data) {
          spy.calls.push('write');
          await real.write(data);
          failIfAsked('write');
        },
        async sync() {
          spy.calls.push('sync');
          await real.sync();
          failIfAsked('sync');
        },
        async close() {
          spy.calls.push('close');
          if (!closed) {
            closed = true;
            await real.close();
          }
          failIfAsked('close');
        },
      };
      return handle;
    },
    async rename(from, to) {
      spy.calls.push('rename');
      spy.renamed.push([from, to]);
      failIfAsked('rename');
      await nodeAtomicFs.rename(from, to);
    },
    async remove(path) {
      spy.calls.push('remove');
      spy.removed.push(path);
      failIfAsked('remove');
      await nodeAtomicFs.remove(path);
    },
    async syncDirectory(path) {
      spy.calls.push('syncDirectory');
      spy.syncedDirectories.push(path);
      await nodeAtomicFs.syncDirectory(path);
      failIfAsked('syncDirectory');
    },
  };
  spy.fs = fs;
  return spy;
}

let base: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'atomic-write-'));
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('writeFileAtomic：書く', () => {
  it('新しいファイルを作る。文字列は UTF-8 で書く', async () => {
    const target = join(base, 'new.json');

    const result = await writeFileAtomic(target, '{"名前":"あ"}');

    expect(result).toStrictEqual({ ok: true, value: undefined });
    expect(readFileSync(target, 'utf8')).toBe('{"名前":"あ"}');
  });

  it('バイト列は、そのまま書く', async () => {
    const target = join(base, 'bytes.bin');
    const bytes = new Uint8Array([0, 1, 2, 127, 128, 254, 255]);

    const result = await writeFileAtomic(target, bytes);

    expect(result.ok).toBe(true);
    expect(new Uint8Array(readFileSync(target))).toStrictEqual(bytes);
  });

  it('空の中身も書ける（文字列も、バイト列も）', async () => {
    const target = join(base, 'empty.txt');
    writeFileSync(target, 'OLD');

    expect((await writeFileAtomic(target, '')).ok).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe('');

    writeFileSync(target, 'OLD');
    expect((await writeFileAtomic(target, new Uint8Array(0))).ok).toBe(true);
    expect(readFileSync(target).byteLength).toBe(0);
  });

  it('日本語の名前のファイルにも書ける', async () => {
    const target = join(base, '蔵書 一覧.json');

    expect((await writeFileAtomic(target, 'x')).ok).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe('x');
  });

  it('すでにあるファイルを、新しい中身に置き換える', async () => {
    const target = join(base, 'a.txt');
    writeFileSync(target, 'OLD, and longer than the new one');

    expect((await writeFileAtomic(target, 'NEW')).ok).toBe(true);

    expect(readFileSync(target, 'utf8')).toBe('NEW');
  });

  it('大きな中身（約 4 MiB）も、欠けずに書く', async () => {
    const target = join(base, 'large.bin');
    const bytes = Buffer.alloc(LARGE_BYTES, 7);
    bytes[0] = 1;
    bytes[LARGE_BYTES - 1] = 2;

    expect((await writeFileAtomic(target, bytes)).ok).toBe(true);

    expect(readFileSync(target).equals(bytes)).toBe(true);
  });

  it('成功したあと、同じフォルダに、一時ファイルが残らない', async () => {
    const target = join(base, 'a.txt');

    await writeFileAtomic(target, 'one');
    await writeFileAtomic(target, 'two');

    expect(readdirSync(base)).toStrictEqual(['a.txt']);
  });
});

describe('writeFileAtomic：順序と一時ファイルの名前', () => {
  it('置き換え先と同じフォルダに、`.<名前>.<16桁の16進>.tmp` の名前で作り、それを置き換え先へ置き換える', async () => {
    const spy = spyFs();
    const target = join(base, 'library.json');

    await writeFileAtomic(target, 'x', spy.fs);

    expect(spy.created).toHaveLength(1);
    const temp = spy.created[0] ?? '';
    expect(dirname(temp)).toBe(base);
    expect(basename(temp)).toMatch(/^\.library\.json\.[0-9a-f]{16}\.tmp$/);
    expect(spy.renamed).toStrictEqual([[temp, target]]);
  });

  it('呼び順は、作る → 書く → fsync → 閉じる → rename → フォルダの fsync。成功では、remove を呼ばない', async () => {
    const spy = spyFs();

    await writeFileAtomic(join(base, 'a.txt'), 'x', spy.fs);

    expect(spy.calls).toStrictEqual([
      'create',
      'write',
      'sync',
      'close',
      'rename',
      'syncDirectory',
    ]);
    expect(spy.syncedDirectories).toStrictEqual([base]);
  });

  it('呼ぶたびに、一時ファイルの名前が違う', async () => {
    const spy = spyFs();
    const target = join(base, 'a.txt');

    await writeFileAtomic(target, 'one', spy.fs);
    await writeFileAtomic(target, 'two', spy.fs);

    expect(spy.created).toHaveLength(2);
    expect(spy.created[0]).not.toBe(spy.created[1]);
  });
});

describe('isAtomicTempName：残った一時ファイルの名前の見分けかた（回収が使う。詳細設計§8.5）', () => {
  it('writeFileAtomic が作る一時ファイルの名前は、そう見分ける', async () => {
    const spy = spyFs();

    await writeFileAtomic(join(base, 'library.json'), 'x', spy.fs);
    await writeFileAtomic(join(base, `${'a'.repeat(64)}.json`), 'x', spy.fs);
    await writeFileAtomic(join(base, 'active.json'), 'x', spy.fs);

    expect(spy.created).toHaveLength(3);
    for (const created of spy.created) expect(isAtomicTempName(basename(created))).toBe(true);
  });

  it('先頭が . でない・乱数が 16 桁の16進でない・末尾が .tmp でない・基本の名前がない名前は、そう見分けない', () => {
    const notTemp: Record<string, string> = {
      先頭が点でない: 'library.json.0123456789abcdef.tmp',
      前に余分な文字: 'x.library.json.0123456789abcdef.tmp',
      乱数が15桁: '.library.json.0123456789abcde.tmp',
      乱数が17桁: '.library.json.0123456789abcdef0.tmp',
      乱数が大文字: '.library.json.0123456789ABCDEF.tmp',
      乱数が16進でない: '.library.json.0123456789abcdeg.tmp',
      乱数の前の点がない: '.library.json0123456789abcdef.tmp',
      乱数の前が点でない別の文字: '.library.json_0123456789abcdef.tmp',
      '.tmp の前が点でない別の文字': '.library.json.0123456789abcdef_tmp',
      末尾が別の拡張子: '.library.json.0123456789abcdef.bak',
      '末尾に余分な文字（.tmpx）': '.library.json.0123456789abcdef.tmpx',
      末尾に改行: '.library.json.0123456789abcdef.tmp\n',
      基本の名前がない: '..0123456789abcdef.tmp',
      乱数だけ: '.0123456789abcdef.tmp',
      ふつうのファイル: 'library.json',
      空: '',
    };
    for (const [label, name] of Object.entries(notTemp)) {
      expect(isAtomicTempName(name), label).toBe(false);
    }
  });
});

describe.each([
  { step: 'create', calls: ['create'], removes: false },
  { step: 'write', calls: ['create', 'write', 'close', 'remove'], removes: true },
  { step: 'sync', calls: ['create', 'write', 'sync', 'close', 'remove'], removes: true },
  { step: 'close', calls: ['create', 'write', 'sync', 'close', 'remove'], removes: true },
  {
    step: 'rename',
    calls: ['create', 'write', 'sync', 'close', 'rename', 'remove'],
    removes: true,
  },
] as const)('writeFileAtomic：$step が失敗したとき', ({ step, calls, removes }) => {
  it('失敗を返し、置き換え先の元の中身は変わらず、一時ファイルが残らない', async () => {
    const target = join(base, 'a.txt');
    writeFileSync(target, 'OLD');
    const spy = spyFs({ [step]: errno('ENOSPC') });

    const result = await writeFileAtomic(target, 'NEW', spy.fs);

    expect(result).toStrictEqual({ ok: false, error: { code: 'DISK_FULL', detail: 'ENOSPC' } });
    expect(readFileSync(target, 'utf8')).toBe('OLD');
    expect(readdirSync(base)).toStrictEqual(['a.txt']);
  });

  it('作った一時ファイルだけを、消す（開いたままなら、先に閉じる。閉じるのは、多くて1回）', async () => {
    const spy = spyFs({ [step]: errno('EIO') });

    await writeFileAtomic(join(base, 'a.txt'), 'NEW', spy.fs);

    expect(spy.calls).toStrictEqual(calls);
    expect(spy.removed).toStrictEqual(removes ? spy.created : []);
  });
});

describe('writeFileAtomic：失敗の種類', () => {
  const CASES: readonly { name: string; thrown: unknown; error: AppError }[] = [
    { name: 'ENOSPC', thrown: errno('ENOSPC'), error: { code: 'DISK_FULL', detail: 'ENOSPC' } },
    {
      name: 'EACCES',
      thrown: errno('EACCES'),
      error: { code: 'PERMISSION_DENIED', detail: 'EACCES' },
    },
    {
      name: 'EPERM',
      thrown: errno('EPERM'),
      error: { code: 'PERMISSION_DENIED', detail: 'EPERM' },
    },
    { name: 'EIO', thrown: errno('EIO'), error: { code: 'IO', detail: 'EIO' } },
    { name: 'EROFS', thrown: errno('EROFS'), error: { code: 'IO', detail: 'EROFS' } },
    { name: 'EDQUOT', thrown: errno('EDQUOT'), error: { code: 'IO', detail: 'EDQUOT' } },
    { name: 'ENOENT', thrown: errno('ENOENT'), error: { code: 'IO', detail: 'ENOENT' } },
    {
      name: 'code のない例外',
      thrown: new Error('boom'),
      error: { code: 'IO', detail: 'UNKNOWN' },
    },
    { name: '文字列', thrown: 'ENOSPC', error: { code: 'IO', detail: 'UNKNOWN' } },
    { name: 'null', thrown: null, error: { code: 'IO', detail: 'UNKNOWN' } },
    { name: 'undefined', thrown: undefined, error: { code: 'IO', detail: 'UNKNOWN' } },
    {
      name: '数の code',
      thrown: Object.assign(new Error('x'), { code: 28 }),
      error: { code: 'IO', detail: 'UNKNOWN' },
    },
    {
      name: '小文字の code（Node の code は大文字）',
      thrown: errno('enospc'),
      error: { code: 'IO', detail: 'UNKNOWN' },
    },
    {
      name: 'パスを含む code',
      thrown: errno('/Users/someone/secret.txt'),
      error: { code: 'IO', detail: 'UNKNOWN' },
    },
  ];

  it.each(CASES)('$name → $error.code', async ({ thrown, error }) => {
    const spy = spyFs({ write: thrown });

    const result = await writeFileAtomic(join(base, 'a.txt'), 'x', spy.fs);

    expect(result).toStrictEqual({ ok: false, error });
  });

  it('失敗に、例外のメッセージ（パスを含む）を入れない', async () => {
    const secret = join(base, 'secret-folder', '.a.tmp');
    const spy = spyFs({ write: errno('ENOSPC', secret) });

    const result = await writeFileAtomic(join(base, 'a.txt'), 'x', spy.fs);

    expect(JSON.stringify(result)).not.toContain('secret-folder');
    expect(JSON.stringify(result)).not.toContain(base);
  });
});

describe('writeFileAtomic：後始末とフォルダの fsync', () => {
  it('一時ファイルを消すのが失敗しても、元の失敗を返す（消す失敗で、隠さない）', async () => {
    const spy = spyFs({ write: errno('ENOSPC'), remove: errno('EACCES') });

    const result = await writeFileAtomic(join(base, 'a.txt'), 'x', spy.fs);

    expect(result).toStrictEqual({ ok: false, error: { code: 'DISK_FULL', detail: 'ENOSPC' } });
  });

  it('閉じるのが失敗しても、元の失敗を返す（開いたままの一時ファイルを、閉じ直さない）', async () => {
    const spy = spyFs({ write: errno('ENOSPC'), close: errno('EIO') });

    const result = await writeFileAtomic(join(base, 'a.txt'), 'x', spy.fs);

    expect(result).toStrictEqual({ ok: false, error: { code: 'DISK_FULL', detail: 'ENOSPC' } });
    expect(spy.calls.filter((call) => call === 'close')).toHaveLength(1);
  });

  it('フォルダの fsync が失敗しても、成功を返す。置き換えは済んでいる', async () => {
    const target = join(base, 'a.txt');
    writeFileSync(target, 'OLD');
    const spy = spyFs({ syncDirectory: errno('EIO') });

    const result = await writeFileAtomic(target, 'NEW', spy.fs);

    expect(result).toStrictEqual({ ok: true, value: undefined });
    expect(readFileSync(target, 'utf8')).toBe('NEW');
    expect(spy.calls).not.toContain('remove');
  });
});

describe('writeFileAtomic：実ファイルでの失敗', () => {
  it('親フォルダがなければ、IO（ENOENT）。親フォルダは作らない', async () => {
    const result = await writeFileAtomic(join(base, 'no-such-folder', 'a.txt'), 'x');

    expect(result).toStrictEqual({ ok: false, error: { code: 'IO', detail: 'ENOENT' } });
    expect(existsSync(join(base, 'no-such-folder'))).toBe(false);
  });

  it('置き換え先がフォルダなら、IO。フォルダは、そのままで、一時ファイルが残らない', async () => {
    const folder = join(base, 'folder');
    mkdirSync(folder);
    writeFileSync(join(folder, 'inside.txt'), 'INSIDE');

    const result = await writeFileAtomic(folder, 'x');

    expect(result).toMatchObject({ ok: false, error: { code: 'IO' } });
    expect(readFileSync(join(folder, 'inside.txt'), 'utf8')).toBe('INSIDE');
    expect(readdirSync(base)).toStrictEqual(['folder']);
  });

  it('同じファイルへ、同時に書いても、混ざらない（最後の中身は、どれか1つの完全な中身）', async () => {
    const target = join(base, 'race.txt');
    const contents = Array.from({ length: CONCURRENT_WRITES }, (_, index) =>
      String.fromCharCode(CHAR_CODE_A + index).repeat(CONCURRENT_CONTENT_LENGTH),
    );

    const results = await Promise.all(contents.map((content) => writeFileAtomic(target, content)));

    expect(results.every((result) => result.ok)).toBe(true);
    expect(contents).toContain(readFileSync(target, 'utf8'));
    expect(readdirSync(base)).toStrictEqual(['race.txt']);
  });
});

describe('nodeAtomicFs（既定の実装）', () => {
  it('同じ名前のファイルがあれば、作るのが失敗する（EEXIST）。中身は変わらない', async () => {
    const path = join(base, 'exists.txt');
    writeFileSync(path, 'KEEP');

    await expect(nodeAtomicFs.createExclusive(path)).rejects.toMatchObject({ code: 'EEXIST' });

    expect(readFileSync(path, 'utf8')).toBe('KEEP');
  });

  it('作ったファイルに、書く・fsync・閉じるができて、中身が残る', async () => {
    const path = join(base, 'made.txt');

    const handle = await nodeAtomicFs.createExclusive(path);
    await handle.write('あいう');
    await handle.sync();
    await handle.close();

    expect(readFileSync(path, 'utf8')).toBe('あいう');
  });

  it('rename は、置き換え先を置き換える', async () => {
    const from = join(base, 'from.txt');
    const to = join(base, 'to.txt');
    writeFileSync(from, 'FROM');
    writeFileSync(to, 'TO');

    await nodeAtomicFs.rename(from, to);

    expect(readFileSync(to, 'utf8')).toBe('FROM');
    expect(existsSync(from)).toBe(false);
  });

  it('remove は、ファイルを消す。ないファイルを消しても、失敗しない', async () => {
    const path = join(base, 'gone.txt');
    writeFileSync(path, 'x');

    await nodeAtomicFs.remove(path);
    await nodeAtomicFs.remove(path);

    expect(existsSync(path)).toBe(false);
  });

  it('syncDirectory は、フォルダを fsync できる。ないフォルダは失敗する（ENOENT）', async () => {
    await expect(nodeAtomicFs.syncDirectory(base)).resolves.toBeUndefined();

    await expect(nodeAtomicFs.syncDirectory(join(base, 'nothing'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
});
