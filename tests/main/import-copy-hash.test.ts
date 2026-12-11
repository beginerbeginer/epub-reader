import { createHash } from 'node:crypto';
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
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { copyToWorkArea } from '../../src/main/import/copy-hash.ts';
import type { CopyFs, CopyInput } from '../../src/main/import/copy-hash.ts';
import type { AtomicFileHandle } from '../../src/main/storage/atomic-write.ts';
import { IMPORT_COPY_CHUNK_BYTES, IMPORT_MAX_FILE_BYTES } from '../../src/shared/constants.ts';
import { openFdCount } from './support/open-fds.ts';

// 作業領域へのコピーと SHA-256（詳細設計§9.4.1。M2-08a）。
// 実際のファイルで、コピーの結果と作業領域の中身を確かめる。失敗は、`CopyFs` の偽物で、場所（読む側・書く側）と段階ごとに起こす
// （実際に容量を埋めたり、権限を外したりしない。root で動く環境では、権限の検査が効かない。テスト計画書§7.3）。

/** 小さな読み出しの大きさ。境目（ちょうど・前後）を、小さなファイルで確かめるため。 */
const CHUNK = 4;
/** 小さな上限。 */
const LIMIT = 10;
/** 中身の模様の周期。読み出しの大きさと、互いに素にする（境目が、模様の切れ目と重ならない）。 */
const PATTERN_PERIOD = 251;
/** 名前の乱数のバイト数と、その 16 進の桁数。 */
const NAME_RANDOM_BYTES = 8;
const NAME_HEX_LENGTH = NAME_RANDOM_BYTES * 2;
/** 1 回の読み出しで、偽の入力が返す最大のバイト数（読み出しの大きさより小さくして、短い読み出しを起こす）。 */
const SHORT_READ = 3;
/** 記述子の漏れを調べる、繰り返しの回数と、許す差。 */
const FD_CYCLES = 20;
const FD_TOLERANCE = 3;

const NOT_EPUB = { ok: false, error: 'NOT_EPUB' } as const;
const CORRUPT = { ok: false, error: 'CORRUPT' } as const;
const TOO_LARGE = { ok: false, error: 'TOO_LARGE' } as const;
const DISK_FULL = { ok: false, error: 'DISK_FULL' } as const;
const PERMISSION_DENIED = { ok: false, error: 'PERMISSION_DENIED' } as const;

/** `code` を持つ、Node の例外と同じ形の例外。 */
function errno(code: string): Error {
  return Object.assign(new Error(`${code}: operation failed, '/some/path'`), { code });
}

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** 模様のある中身（読み出しの境目の取り違えが、中身の違いに出る）。 */
function patterned(length: number): Uint8Array {
  return Uint8Array.from({ length }, (_, index) => index % PATTERN_PERIOD);
}

let root = '';
let workDir = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'copy-hash-'));
  workDir = join(root, 'work');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function writeSource(bytes: Uint8Array, name = 'source.epub'): string {
  const path = join(root, name);
  writeFileSync(path, bytes);
  return path;
}

/** 作業領域の中のファイル名。作業領域がなければ、空。 */
function workFiles(): readonly string[] {
  return existsSync(workDir) ? readdirSync(workDir) : [];
}

describe('copyToWorkArea：実際のファイル', () => {
  it.each([
    ['0 バイト', 0],
    ['1 バイト', 1],
    ['読み出しの大きさより 1 小さい', CHUNK - 1],
    ['読み出しの大きさちょうど', CHUNK],
    ['読み出しの大きさより 1 大きい', CHUNK + 1],
    ['読み出しの 2 回ぶんちょうど', CHUNK * 2],
    ['読み出しの数回ぶんと端数', CHUNK * 3 + 2],
  ])('%s：中身と bookId と size が、元と一致する', async (_label, length) => {
    const bytes = patterned(length);

    const result = await copyToWorkArea(writeSource(bytes), workDir, { chunkBytes: CHUNK });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.bookId).toBe(sha256(bytes));
    expect(result.value.size).toBe(length);
    expect(new Uint8Array(readFileSync(result.value.workPath))).toEqual(bytes);
  });

  it('既定の読み出しの大きさをまたぐ大きさでも、一致する', async () => {
    const bytes = patterned(IMPORT_COPY_CHUNK_BYTES * 2 + NAME_RANDOM_BYTES);

    const result = await copyToWorkArea(writeSource(bytes), workDir);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.bookId).toBe(sha256(bytes));
    expect(result.value.size).toBe(bytes.length);
    expect(new Uint8Array(readFileSync(result.value.workPath))).toEqual(bytes);
  });

  it('作業コピーは、作業領域の直下の「16 桁の 16 進.epub」で、作業領域にはそれだけが残る。元のファイルは変わらない', async () => {
    const bytes = patterned(CHUNK * 2);
    const source = writeSource(bytes);

    const result = await copyToWorkArea(source, workDir, { chunkBytes: CHUNK });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.workPath).toMatch(
      new RegExp(`^${workDir}/[0-9a-f]{${String(NAME_HEX_LENGTH)}}\\.epub$`),
    );
    expect(workFiles()).toEqual([result.value.workPath.slice(workDir.length + 1)]);
    expect(new Uint8Array(readFileSync(source))).toEqual(bytes);
  });

  it('同じ元を 2 回コピーすると、作業コピーは別で、bookId は同じ', async () => {
    const source = writeSource(patterned(CHUNK));

    const first = await copyToWorkArea(source, workDir, { chunkBytes: CHUNK });
    const second = await copyToWorkArea(source, workDir, { chunkBytes: CHUNK });

    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.value.workPath).not.toBe(first.value.workPath);
    expect(second.value.bookId).toBe(first.value.bookId);
    expect(workFiles()).toHaveLength(2);
  });

  it('作業領域がなければ、入れ子でも作る', async () => {
    const nested = join(root, 'a', 'b', 'work');

    const result = await copyToWorkArea(writeSource(patterned(CHUNK)), nested);

    expect(result.ok).toBe(true);
    expect(readdirSync(nested)).toHaveLength(1);
  });

  it('元のファイルがなければ CORRUPT。作業領域は作らない', async () => {
    expect(await copyToWorkArea(join(root, 'missing.epub'), workDir)).toEqual(CORRUPT);
    expect(existsSync(workDir)).toBe(false);
  });

  it('元がフォルダなら NOT_EPUB。作業領域は作らない', async () => {
    const folder = join(root, 'dropped-folder');
    mkdirSync(folder);

    expect(await copyToWorkArea(folder, workDir)).toEqual(NOT_EPUB);
    expect(existsSync(workDir)).toBe(false);
  });

  it('大きさが上限ちょうどなら受け、1 バイト超えると TOO_LARGE（作業領域には何も残らない）', async () => {
    const atLimit = await copyToWorkArea(writeSource(patterned(LIMIT), 'at.epub'), workDir, {
      maxBytes: LIMIT,
      chunkBytes: CHUNK,
    });
    expect(atLimit.ok).toBe(true);
    rmSync(workDir, { recursive: true });

    const over = await copyToWorkArea(writeSource(patterned(LIMIT + 1), 'over.epub'), workDir, {
      maxBytes: LIMIT,
      chunkBytes: CHUNK,
    });

    expect(over).toEqual(TOO_LARGE);
    expect(workFiles()).toEqual([]);
    expect(existsSync(workDir)).toBe(false);
  });

  it('成功・失敗を繰り返しても、開いたままの記述子を残さない', async () => {
    const source = writeSource(patterned(CHUNK * 2));
    const before = openFdCount();

    for (let cycle = 0; cycle < FD_CYCLES; cycle += 1) {
      await copyToWorkArea(source, workDir, { chunkBytes: CHUNK });
      await copyToWorkArea(source, workDir, { chunkBytes: CHUNK, maxBytes: 1 });
      await copyToWorkArea(join(root, 'missing.epub'), workDir);
    }

    expect(openFdCount() - before).toBeLessThanOrEqual(FD_TOLERANCE);
  });
});

// ---- 偽の入出力 ----

type Step =
  | 'openInput'
  | 'read'
  | 'makeDirectory'
  | 'create'
  | 'write'
  | 'sync'
  | 'closeOutput'
  | 'closeInput'
  | 'remove';

interface Failure {
  readonly step: Step;
  readonly error: unknown;
  /** その段階の何回目で失敗するか（1 始まり。既定は 1 回目）。 */
  readonly nth?: number;
}

interface FakeOptions {
  /** 入力が返す中身（既定は空）。 */
  readonly content?: Uint8Array;
  /** 入力が申告する大きさ（既定は中身の長さ）。 */
  readonly declaredSize?: number;
  readonly isFile?: boolean;
  /** 1 回の読み出しで返す最大のバイト数。 */
  readonly maxPerRead?: number;
  readonly failures?: readonly Failure[];
}

interface Fake {
  readonly fs: CopyFs;
  /** 呼んだ操作の名前を、呼んだ順に（`create` と `remove` は、パスつき）。 */
  readonly calls: string[];
  /** 書き込みが受け取った中身を、つないだもの。 */
  written(): Uint8Array;
  count(step: Step): number;
  /** `buffer.length` を、読み出しのたびに記録。 */
  readonly bufferLengths: number[];
}

/** 同期の処理を、投げた例外が、拒否になる Promise にする（本物のファイル操作と同じ。投げる代わりに、拒否する）。 */
function attempt<T>(action: () => T): Promise<T> {
  return new Promise((resolve) => {
    resolve(action());
  });
}

function fake(options: FakeOptions = {}): Fake {
  const content = options.content ?? new Uint8Array(0);
  const counters = new Map<Step, number>();
  const calls: string[] = [];
  const chunks: Uint8Array[] = [];
  const bufferLengths: number[] = [];
  let position = 0;

  const count = (step: Step): number => counters.get(step) ?? 0;
  /** 呼んだ回数を数え、失敗の指定に当たれば投げる。 */
  const enter = (step: Step, label: string = step): void => {
    const nth = count(step) + 1;
    counters.set(step, nth);
    calls.push(label);
    const failure = options.failures?.find((f) => f.step === step && (f.nth ?? 1) === nth);
    if (failure !== undefined) throw failure.error;
  };

  const fs: CopyFs = {
    openInput: () =>
      attempt(() => {
        enter('openInput');
        const input: CopyInput = {
          isFile: options.isFile ?? true,
          size: options.declaredSize ?? content.length,
          read: (buffer) =>
            attempt(() => {
              bufferLengths.push(buffer.length);
              enter('read');
              const wanted = Math.min(buffer.length, options.maxPerRead ?? buffer.length);
              const part = content.subarray(position, position + wanted);
              buffer.set(part);
              position += part.length;
              return part.length;
            }),
          close: () =>
            attempt(() => {
              enter('closeInput');
            }),
        };
        return input;
      }),
    makeDirectory: () =>
      attempt(() => {
        enter('makeDirectory');
      }),
    createExclusive: (path) =>
      attempt(() => {
        enter('create', `create:${path}`);
        const handle: AtomicFileHandle = {
          write: (data) =>
            attempt(() => {
              enter('write');
              const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
              chunks.push(bytes.slice());
            }),
          sync: () =>
            attempt(() => {
              enter('sync');
            }),
          close: () =>
            attempt(() => {
              enter('closeOutput');
            }),
        };
        return handle;
      }),
    remove: (path) =>
      attempt(() => {
        enter('remove', `remove:${path}`);
      }),
  };

  return {
    fs,
    calls,
    count,
    bufferLengths,
    written: () => {
      const all = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
      let offset = 0;
      for (const chunk of chunks) {
        all.set(chunk, offset);
        offset += chunk.length;
      }
      return all;
    },
  };
}

/** 呼んだ `create:<path>` の、パス。 */
function createdPaths(calls: readonly string[]): readonly string[] {
  return calls
    .filter((call) => call.startsWith('create:'))
    .map((call) => call.slice('create:'.length));
}
function removedPaths(calls: readonly string[]): readonly string[] {
  return calls
    .filter((call) => call.startsWith('remove:'))
    .map((call) => call.slice('remove:'.length));
}

const run = (f: Fake, extra: { maxBytes?: number; chunkBytes?: number } = {}) =>
  copyToWorkArea('/source/book.epub', '/work', { fs: f.fs, chunkBytes: CHUNK, ...extra });

describe('copyToWorkArea：成功の動き（偽の入出力）', () => {
  it('読んだ中身を、そのまま書き、同じ中身の SHA-256 を返す。短い読み出しでも崩れない', async () => {
    const content = patterned(CHUNK * 3 + 1);
    const f = fake({ content, maxPerRead: SHORT_READ });

    const result = await run(f);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(f.written()).toEqual(content);
    expect(result.value.bookId).toBe(sha256(content));
    expect(result.value.size).toBe(content.length);
  });

  it('作る → 書く → fsync → 出力を閉じる、の順で、入力も出力も 1 回ずつ閉じる', async () => {
    const f = fake({ content: patterned(CHUNK * 2) });

    await run(f);

    const names = f.calls.map((call) => call.split(':')[0]);
    expect(names.indexOf('makeDirectory')).toBeLessThan(names.indexOf('create'));
    expect(names.indexOf('create')).toBeLessThan(names.indexOf('write'));
    expect(names.lastIndexOf('write')).toBeLessThan(names.indexOf('sync'));
    expect(names.indexOf('sync')).toBeLessThan(names.indexOf('closeOutput'));
    expect(f.count('closeInput')).toBe(1);
    expect(f.count('closeOutput')).toBe(1);
    expect(f.count('remove')).toBe(0);
  });

  it('既定の読み出しの大きさは IMPORT_COPY_CHUNK_BYTES', async () => {
    const f = fake({ content: patterned(1) });

    await copyToWorkArea('/source/book.epub', '/work', { fs: f.fs });

    expect(new Set(f.bufferLengths)).toEqual(new Set([IMPORT_COPY_CHUNK_BYTES]));
  });

  it('既定の上限は IMPORT_MAX_FILE_BYTES（申告がちょうどなら進み、1 超えると断る）', async () => {
    const atLimit = fake({ declaredSize: IMPORT_MAX_FILE_BYTES });
    const over = fake({ declaredSize: IMPORT_MAX_FILE_BYTES + 1 });

    expect((await copyToWorkArea('/s.epub', '/work', { fs: atLimit.fs })).ok).toBe(true);
    expect(await copyToWorkArea('/s.epub', '/work', { fs: over.fs })).toEqual(TOO_LARGE);
  });

  it('名前は、渡した乱数の 16 進 16 桁に .epub を付けたもの（乱数は 8 バイト）', async () => {
    const asked: number[] = [];
    const f = fake();

    const result = await copyToWorkArea('/s.epub', '/work', {
      fs: f.fs,
      randomBytes: (size) => {
        asked.push(size);
        return Uint8Array.from({ length: size }, (_, index) => index + 1);
      },
    });

    expect(asked).toEqual([NAME_RANDOM_BYTES]);
    expect(result.ok && result.value.workPath).toBe('/work/0102030405060708.epub');
  });

  it('入力を閉じる失敗は、結果を変えない', async () => {
    const f = fake({
      content: patterned(1),
      failures: [{ step: 'closeInput', error: errno('EIO') }],
    });

    expect((await run(f)).ok).toBe(true);
  });
});

describe('copyToWorkArea：読む側の失敗（偽の入出力）', () => {
  it.each([
    ['EACCES', PERMISSION_DENIED],
    ['EPERM', PERMISSION_DENIED],
    ['ENOENT', CORRUPT],
    ['EIO', CORRUPT],
    ['EISDIR', CORRUPT],
  ] as const)('開くときの %s → %j。作業領域には触らない', async (code, expected) => {
    const f = fake({ failures: [{ step: 'openInput', error: errno(code) }] });

    expect(await run(f)).toEqual(expected);
    expect(f.calls).toEqual(['openInput']);
  });

  it('開くときの、コードのない例外 → CORRUPT', async () => {
    const f = fake({ failures: [{ step: 'openInput', error: new Error('unknown') }] });

    expect(await run(f)).toEqual(CORRUPT);
  });

  it.each([
    ['EACCES', 1, PERMISSION_DENIED],
    ['EPERM', 2, PERMISSION_DENIED],
    ['ENOENT', 1, CORRUPT],
    ['EIO', 2, CORRUPT],
  ] as const)(
    '読むときの %s（%d 回目）→ %j。途中のコピーを消し、入出力を 1 回ずつ閉じる',
    async (code, nth, expected) => {
      const f = fake({
        content: patterned(CHUNK * 3),
        failures: [{ step: 'read', error: errno(code), nth }],
      });

      expect(await run(f)).toEqual(expected);
      expect(removedPaths(f.calls)).toEqual(createdPaths(f.calls));
      expect(createdPaths(f.calls)).toHaveLength(1);
      expect(f.count('closeInput')).toBe(1);
      expect(f.count('closeOutput')).toBe(1);
    },
  );

  it('通常のファイルでなければ NOT_EPUB。入力を閉じ、何も作らない', async () => {
    const f = fake({ isFile: false });

    expect(await run(f)).toEqual(NOT_EPUB);
    expect(f.calls).toEqual(['openInput', 'closeInput']);
  });

  it('申告の大きさが上限ちょうどなら進み、1 超えると TOO_LARGE（入力を閉じ、何も作らない）', async () => {
    const ok = await run(fake({ declaredSize: LIMIT }), { maxBytes: LIMIT });
    const f = fake({ declaredSize: LIMIT + 1 });

    expect(ok.ok).toBe(true);
    expect(await run(f, { maxBytes: LIMIT })).toEqual(TOO_LARGE);
    expect(f.calls).toEqual(['openInput', 'closeInput']);
  });

  it('申告より多く読めたとき（開いたあとに大きくなった）、上限を超えた時点で TOO_LARGE。途中のコピーを消す', async () => {
    const f = fake({ content: patterned(LIMIT + 1), declaredSize: CHUNK });

    expect(await run(f, { maxBytes: LIMIT })).toEqual(TOO_LARGE);
    expect(removedPaths(f.calls)).toEqual(createdPaths(f.calls));
    expect(f.count('closeInput')).toBe(1);
    expect(f.count('closeOutput')).toBe(1);
  });

  it('申告より多く読めても、合計が上限ちょうどなら受ける', async () => {
    const f = fake({ content: patterned(LIMIT), declaredSize: CHUNK });

    const result = await run(f, { maxBytes: LIMIT });

    expect(result.ok && result.value.size).toBe(LIMIT);
  });
});

describe('copyToWorkArea：書く側の失敗（偽の入出力）', () => {
  const CODES = [
    ['ENOSPC', DISK_FULL],
    ['EACCES', PERMISSION_DENIED],
    ['EPERM', PERMISSION_DENIED],
  ] as const;

  it.each(CODES)(
    'フォルダを作るときの %s → %j。何も作らず、入力を閉じる',
    async (code, expected) => {
      const f = fake({ failures: [{ step: 'makeDirectory', error: errno(code) }] });

      expect(await run(f)).toEqual(expected);
      expect(f.calls).toEqual(['openInput', 'makeDirectory', 'closeInput']);
    },
  );

  it('フォルダを作るときの、そのほかの例外は、そのまま投げる', async () => {
    const error = errno('EIO');
    const f = fake({ failures: [{ step: 'makeDirectory', error }] });

    await expect(run(f)).rejects.toBe(error);
    expect(f.count('closeInput')).toBe(1);
  });

  it.each(CODES)(
    '出力を作るときの %s → %j。消す操作は呼ばない（自分のものではない）',
    async (code, expected) => {
      const f = fake({ failures: [{ step: 'create', error: errno(code) }] });

      expect(await run(f)).toEqual(expected);
      expect(f.count('remove')).toBe(0);
      expect(f.count('closeInput')).toBe(1);
    },
  );

  it('出力を作るときの、そのほかの例外（同じ名前がある EEXIST など）は、そのまま投げる。消さない', async () => {
    const error = errno('EEXIST');
    const f = fake({ failures: [{ step: 'create', error }] });

    await expect(run(f)).rejects.toBe(error);
    expect(f.count('remove')).toBe(0);
    expect(f.count('closeInput')).toBe(1);
  });

  describe.each([
    ['書く（1 回目）', { step: 'write', nth: 1 }],
    ['書く（2 回目）', { step: 'write', nth: 2 }],
    ['fsync', { step: 'sync', nth: 1 }],
  ] as const)('%s の失敗', (_label, where) => {
    it.each(CODES)(
      '%s → %j。途中のコピーを消し、入出力を 1 回ずつ閉じる',
      async (code, expected) => {
        const f = fake({
          content: patterned(CHUNK * 3),
          failures: [{ ...where, error: errno(code) }],
        });

        expect(await run(f)).toEqual(expected);
        expect(removedPaths(f.calls)).toEqual(createdPaths(f.calls));
        expect(f.count('closeInput')).toBe(1);
        expect(f.count('closeOutput')).toBe(1);
      },
    );

    it('そのほかの例外は、そのまま投げる。後始末は同じ', async () => {
      const error = errno('EIO');
      const f = fake({ content: patterned(CHUNK * 3), failures: [{ ...where, error }] });

      await expect(run(f)).rejects.toBe(error);
      expect(removedPaths(f.calls)).toEqual(createdPaths(f.calls));
      expect(f.count('closeInput')).toBe(1);
      expect(f.count('closeOutput')).toBe(1);
    });
  });

  it.each(CODES)(
    '出力を閉じるときの %s → %j。閉じ直さず、途中のコピーを消す',
    async (code, expected) => {
      const f = fake({
        content: patterned(CHUNK),
        failures: [{ step: 'closeOutput', error: errno(code) }],
      });

      expect(await run(f)).toEqual(expected);
      expect(f.count('closeOutput')).toBe(1);
      expect(removedPaths(f.calls)).toEqual(createdPaths(f.calls));
      expect(f.count('closeInput')).toBe(1);
    },
  );

  it('出力を閉じるときの、そのほかの例外は、そのまま投げる', async () => {
    const error = errno('EIO');
    const f = fake({ content: patterned(CHUNK), failures: [{ step: 'closeOutput', error }] });

    await expect(run(f)).rejects.toBe(error);
    expect(f.count('closeOutput')).toBe(1);
    expect(removedPaths(f.calls)).toEqual(createdPaths(f.calls));
  });

  it('後始末の失敗（消す・出力を閉じる・入力を閉じる）は、元の失敗を隠さない', async () => {
    const original = fake({
      content: patterned(CHUNK * 2),
      failures: [
        { step: 'write', error: errno('ENOSPC') },
        { step: 'remove', error: errno('EIO') },
        { step: 'closeOutput', error: errno('EIO') },
        { step: 'closeInput', error: errno('EIO') },
      ],
    });
    const thrown = errno('EROFS');
    const throwing = fake({
      content: patterned(CHUNK * 2),
      failures: [
        { step: 'write', error: thrown },
        { step: 'remove', error: errno('EIO') },
        { step: 'closeOutput', error: errno('EIO') },
        { step: 'closeInput', error: errno('EIO') },
      ],
    });

    expect(await run(original)).toEqual(DISK_FULL);
    await expect(run(throwing)).rejects.toBe(thrown);
  });
});
