import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AtomicFs } from '../../src/main/storage/atomic-write.ts';
import { parseSettingsFile } from '../../src/main/storage/data-files.ts';
import { SETTINGS_FILE_NAME } from '../../src/main/storage/data-layout.ts';
import { SETTINGS_QUEUE_KEY, createSettingsStore } from '../../src/main/storage/settings-store.ts';
import type { SettingsStore } from '../../src/main/storage/settings-store.ts';
import { createWriteQueue } from '../../src/main/storage/write-queue.ts';
import type { WriteQueue } from '../../src/main/storage/write-queue.ts';
import { DEFAULT_SETTINGS, SCHEMA_VERSION } from '../../src/shared/constants.ts';
import type { Result } from '../../src/shared/result.ts';
import type { AppError } from '../../src/shared/types/errors.ts';
import type { Settings } from '../../src/shared/types/settings.ts';
import { createFixture, errno, failingFs } from './support/library-fixture.ts';
import type { Fixture } from './support/library-fixture.ts';

// 設定の書き手（詳細設計§8.4.1。M2-10a）。実際の一時フォルダの `settings.json` で、中身を確かめる。失敗は、AtomicFs（§8.2）の
// 偽物で、一時ファイルを作る・置き換える段階ごとに起こす（tests/main/storage-userdata-store.test.ts と同じ）。
//
// あえてやらなかったこと：
// - 実際に容量を埋めたり、権限を外したりすること（root で動く環境では、権限の検査が効かない）。
// - 一時ファイルへの書き込み・fsync の失敗の注入。原子的な書き込みの試験（tests/main/storage-atomic-write.test.ts）が確かめる。
// - 強制終了の地点の試験。設定には、SP-08 の地点がない（§8.4.1）。
// - 画面から届く形の検査（送信元・引数）。`registerIpc` が、処理の前に行う（tests/main/ipc-register.test.ts）。

/** 既定とは、すべての項目が違う、有効な設定。 */
const CHANGED: Settings = {
  schemaVersion: SCHEMA_VERSION,
  theme: 'dark',
  fontFamily: 'gothic',
  fontScale: 1.25,
  lineHeight: 2,
  margin: 4,
  horizontalFlow: 'scrolled',
};
const OTHER: Settings = { ...CHANGED, theme: 'sepia', fontScale: 0.75, margin: 0 };

let fixture: Fixture;

beforeEach(async () => {
  fixture = await createFixture();
});

afterEach(() => {
  fixture.cleanup();
});

const fileOf = (): string => join(fixture.generationRoot, SETTINGS_FILE_NAME);
const readText = (): string => readFileSync(fileOf(), 'utf8');
const readData = (): unknown => JSON.parse(readText()) as unknown;
/** ファイルに書かれる形（インデント 2・末尾に改行）。 */
const textOf = (settings: unknown): string => `${JSON.stringify(settings, null, 2)}\n`;
/** 試験の準備：設定のファイルを、そのまま置く。 */
const seed = (value: unknown): void => {
  writeFileSync(fileOf(), textOf(value));
};
/** 世代のフォルダの直下の、名前（一時ファイルも含む）。 */
const generationFiles = (): string[] => readdirSync(fixture.generationRoot).sort();
const TEMP_NAME = /^\..+\.json\.[0-9a-f]{16}\.tmp$/;
const temporaryFiles = (): string[] => generationFiles().filter((name) => TEMP_NAME.test(name));

function makeStore(overrides: { queue?: WriteQueue; fs?: AtomicFs } = {}): SettingsStore {
  return createSettingsStore({ generationRoot: fixture.generationRoot, ...overrides });
}

/** 失敗なら、そのエラーを返す。成功なら、試験を落とす。 */
function failureOf<T>(result: Result<T, AppError>): AppError {
  if (result.ok) throw new Error('失敗のはず');
  return result.error;
}

/** 約束を、外から解決できるようにする。 */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** 待っている処理が、進めるだけ進む（ほかの処理が、割り込む余地を作る）。 */
const settle = (): Promise<void> => new Promise((done) => setImmediate(done));

describe('読む（load）', () => {
  it('キューのキーは settings', () => {
    expect(SETTINGS_QUEUE_KEY).toBe('settings');
  });

  it('データフォルダを作ったときの設定（既定）を返す', async () => {
    expect(readData()).toStrictEqual(DEFAULT_SETTINGS);

    expect(await makeStore().load()).toStrictEqual({ ok: true, value: DEFAULT_SETTINGS });
  });

  it('あれば、その中身を返す', async () => {
    seed(CHANGED);

    expect(await makeStore().load()).toStrictEqual({ ok: true, value: CHANGED });
  });

  it('ファイルがなければ、既定の設定を返し、ファイルは作らない', async () => {
    rmSync(fileOf());

    expect(await makeStore().load()).toStrictEqual({ ok: true, value: DEFAULT_SETTINGS });
    expect(existsSync(fileOf())).toBe(false);
    expect(generationFiles()).not.toContain(SETTINGS_FILE_NAME);
  });

  it('壊れた JSON は VALIDATION。ファイルは変わらない', async () => {
    writeFileSync(fileOf(), '{ここで途切れ');

    expect(failureOf(await makeStore().load()).code).toBe('VALIDATION');
    expect(readText()).toBe('{ここで途切れ');
  });

  it('形の違うもの・範囲の外・刻みでない値・版の壊れたものは VALIDATION、新しい版は SCHEMA_UNKNOWN', async () => {
    const store = makeStore();
    const broken: [string, unknown][] = [
      ['配列', []],
      ['null', null],
      ['theme が知らない値', { ...CHANGED, theme: 'neon' }],
      ['fontScale が範囲の外', { ...CHANGED, fontScale: 3 }],
      ['lineHeight が刻みでない', { ...CHANGED, lineHeight: 1.75 }],
      ['margin が小数', { ...CHANGED, margin: 1.5 }],
      ['項目が足りない', { schemaVersion: SCHEMA_VERSION, theme: 'dark' }],
      ['schemaVersion が 0', { ...CHANGED, schemaVersion: 0 }],
      ['schemaVersion が文字列', { ...CHANGED, schemaVersion: '1' }],
    ];
    for (const [label, value] of broken) {
      seed(value);
      expect(failureOf(await store.load()).code, label).toBe('VALIDATION');
    }

    seed({ ...CHANGED, schemaVersion: SCHEMA_VERSION + 1 });
    expect(failureOf(await store.load())).toStrictEqual({ code: 'SCHEMA_UNKNOWN' });
  });

  it('壊れた項目を、既定値で補って読まない（失敗の detail に、どの項目かが入る）', async () => {
    seed({ ...CHANGED, theme: 'neon' });

    const error = failureOf(await makeStore().load());

    expect(error.code).toBe('VALIDATION');
    expect(error.detail).toContain('settings.json');
    expect(error.detail).toContain('theme');
  });

  it('知らない項目は、捨てて読む', async () => {
    seed({ ...CHANGED, futureField: 'x' });

    expect(await makeStore().load()).toStrictEqual({ ok: true, value: CHANGED });
  });

  it('settings.json の場所がフォルダなら IO', async () => {
    rmSync(fileOf());
    mkdirSync(fileOf());

    expect(failureOf(await makeStore().load()).code).toBe('IO');
  });

  it('返した値を書き換えても、次の load・ファイル・既定は変わらない', async () => {
    rmSync(fileOf());
    const store = makeStore();

    const first = await store.load();
    if (!first.ok) throw new Error('成功のはず');
    first.value.theme = 'dark';
    first.value.margin = 0;

    expect(await store.load()).toStrictEqual({ ok: true, value: DEFAULT_SETTINGS });
    expect(DEFAULT_SETTINGS.theme).toBe('system');
    expect(DEFAULT_SETTINGS.margin).toBe(2);
  });
});

describe('parseSettingsFile', () => {
  it('同じ版の有効な設定を返す。知らない項目は捨てる', () => {
    expect(parseSettingsFile({ ...CHANGED, extra: 1 })).toStrictEqual({ ok: true, value: CHANGED });
  });

  it('入れ物が、オブジェクトでなければ VALIDATION', () => {
    for (const value of [undefined, null, 1, 'x', []]) {
      expect(failureOf(parseSettingsFile(value)).code, String(value)).toBe('VALIDATION');
    }
  });
});

describe('書く（save）', () => {
  it('置き換える。成功は、値のない成功。ファイルは、インデント 2・末尾に改行で、parseSettingsFile で読める', async () => {
    seed(DEFAULT_SETTINGS);
    const store = makeStore();

    expect(await store.save(CHANGED)).toStrictEqual({ ok: true, value: undefined });

    expect(readText()).toBe(textOf(CHANGED));
    expect(parseSettingsFile(readData())).toStrictEqual({ ok: true, value: CHANGED });
    expect(await store.load()).toStrictEqual({ ok: true, value: CHANGED });
    expect(temporaryFiles()).toEqual([]);
  });

  it('ファイルがなければ、作る。2 回目は、置き換える', async () => {
    rmSync(fileOf());
    const store = makeStore();

    await store.save(CHANGED);
    expect(readData()).toStrictEqual(CHANGED);
    await store.save(OTHER);

    expect(readData()).toStrictEqual(OTHER);
  });

  it('同じ設定を 2 回送っても、ファイルの中身が同じ（冪等）', async () => {
    const store = makeStore();

    await store.save(CHANGED);
    const first = readText();
    await store.save(CHANGED);

    expect(readText()).toBe(first);
  });

  it('世代のフォルダの、ほかのファイル（library.json・meta.json・userdata）は、変えない', async () => {
    const before = generationFiles();
    const library = readFileSync(join(fixture.generationRoot, 'library.json'), 'utf8');
    const meta = readFileSync(join(fixture.generationRoot, 'meta.json'), 'utf8');

    await makeStore().save(CHANGED);

    expect(generationFiles()).toEqual(before);
    expect(readFileSync(join(fixture.generationRoot, 'library.json'), 'utf8')).toBe(library);
    expect(readFileSync(join(fixture.generationRoot, 'meta.json'), 'utf8')).toBe(meta);
  });

  it('形の違う値を渡すと、VALIDATION で、何も書かない（ファイルも、一時ファイルも、変わらない）', async () => {
    seed(CHANGED);
    const before = readText();
    const fs = failingFs([]);
    const store = makeStore({ fs });
    const bad: [string, unknown][] = [
      ['theme', { ...CHANGED, theme: 'neon' }],
      ['範囲の外', { ...CHANGED, fontScale: 9 }],
      ['null', null],
    ];

    for (const [label, value] of bad) {
      expect(failureOf(await store.save(value as Settings)).code, label).toBe('VALIDATION');
    }

    // 新しい版は、読むときと同じに、SCHEMA_UNKNOWN（この版のアプリが、書いてよい形ではない）
    expect(
      failureOf(await store.save({ ...CHANGED, schemaVersion: SCHEMA_VERSION + 1 })),
    ).toStrictEqual({ code: 'SCHEMA_UNKNOWN' });

    expect(readText()).toBe(before);
    expect(temporaryFiles()).toEqual([]);
    expect(fs.calls, '検査に通らなければ、ファイル操作を始めない').toEqual([]);
  });

  it('ファイルに書くのは、検査が返した値：知らない項目を持つ設定を渡しても、ファイルには、知っている項目だけが入る', async () => {
    await makeStore().save({ ...CHANGED, futureField: 'x' } as Settings);

    expect(readData()).toStrictEqual(CHANGED);
  });

  it('壊れた設定ファイルは、読まずに置き換える（設定は、全体を送る）', async () => {
    writeFileSync(fileOf(), '{ここで途切れ');

    expect(await makeStore().save(CHANGED)).toStrictEqual({ ok: true, value: undefined });

    expect(readData()).toStrictEqual(CHANGED);
  });
});

describe('直列', () => {
  it('待たずに 20 回 save を呼ぶと、呼んだ順に書かれ、最後の設定が残る', async () => {
    const store = makeStore();
    const steps = Array.from({ length: 20 }, (_, index) => ({
      ...CHANGED,
      margin: index % 6,
      fontScale: 0.75 + (index % 10) * 0.125,
    }));

    const results = await Promise.all(steps.map((settings) => store.save(settings)));

    expect(results.every((result) => result.ok)).toBe(true);
    expect(readData()).toStrictEqual(steps.at(-1));
  });

  it('load は、それまでに呼んだ save の結果を見る', async () => {
    const store = makeStore();

    const saving = store.save(CHANGED);
    const loading = store.load();
    const saving2 = store.save(OTHER);
    const loading2 = store.load();
    await Promise.all([saving, saving2]);

    expect(await loading).toStrictEqual({ ok: true, value: CHANGED });
    expect(await loading2).toStrictEqual({ ok: true, value: OTHER });
  });

  it('キー settings の処理が終わるまで、save も load も待つ。ほかのキーは、待たない', async () => {
    const queue = createWriteQueue();
    const store = makeStore({ queue });
    const gate = deferred();
    void queue.run(SETTINGS_QUEUE_KEY, () => gate.promise);

    const blockedSave = store.save(CHANGED);
    const blockedLoad = store.load();
    const other = await queue.run('library', () => Promise.resolve('done'));
    await settle();

    expect(other).toBe('done');
    expect(readData()).toStrictEqual(DEFAULT_SETTINGS);

    gate.resolve();
    expect(await blockedSave).toStrictEqual({ ok: true, value: undefined });
    expect(await blockedLoad).toStrictEqual({ ok: true, value: CHANGED });
  });

  it('失敗した save のあとの操作は、動く', async () => {
    const fs = failingFs([{ operation: 'createExclusive', error: errno('ENOSPC') }]);
    const store = makeStore({ fs });

    const first = store.save(CHANGED);
    const second = store.save(OTHER);

    expect(failureOf(await first).code).toBe('DISK_FULL');
    expect(await second).toStrictEqual({ ok: true, value: undefined });
    expect(readData()).toStrictEqual(OTHER);
  });
});

describe('差し替えた fs（AtomicFs）', () => {
  it('書くとき、一時ファイルを作る・置き換える・フォルダを fsync する、の 3 つが、差し替えた fs を通る。成功のときは、消す操作は呼ばれない', async () => {
    const fs = failingFs([]);

    expect(await makeStore({ fs }).save(CHANGED)).toStrictEqual({ ok: true, value: undefined });

    const operations = fs.calls.map((call) => call.slice(0, call.indexOf(':')));
    expect(operations).toEqual(['createExclusive', 'rename', 'syncDirectory']);
    expect(fs.calls.find((call) => call.startsWith('rename:'))).toBe(`rename:${fileOf()}`);
    expect(fs.calls.find((call) => call.startsWith('syncDirectory:'))).toBe(
      `syncDirectory:${fixture.generationRoot}`,
    );
  });

  it('置き換えに失敗すると、残った一時ファイルを消す操作も、差し替えた fs を通る', async () => {
    const fs = failingFs([{ operation: 'rename', error: errno('EIO') }]);

    failureOf(await makeStore({ fs }).save(CHANGED));

    const removed = fs.calls.filter((call) => call.startsWith('remove:'));
    expect(removed).toHaveLength(1);
    const tempPath = (removed[0] ?? '').slice('remove:'.length);
    expect(dirname(tempPath)).toBe(fixture.generationRoot);
    expect(basename(tempPath)).toMatch(TEMP_NAME);
  });
});

describe('失敗', () => {
  const FAILURES: [string, string][] = [
    ['ENOSPC', 'DISK_FULL'],
    ['EACCES', 'PERMISSION_DENIED'],
    ['EPERM', 'PERMISSION_DENIED'],
    ['EIO', 'IO'],
  ];

  it('一時ファイルを作る・置き換える（rename）のそれぞれで失敗すると、種類に対応した失敗を返し、中身は変わらず、一時ファイルは残らない', async () => {
    for (const operation of ['createExclusive', 'rename'] as const) {
      for (const [errnoCode, code] of FAILURES) {
        const label = `${operation}:${errnoCode}`;
        seed(CHANGED);
        const before = readText();
        const fs = failingFs([{ operation, error: errno(errnoCode) }]);
        const store = makeStore({ fs });

        const error = failureOf(await store.save(OTHER));

        expect(error.code, label).toBe(code);
        expect(readText(), label).toBe(before);
        expect(temporaryFiles(), label).toEqual([]);
        expect(await store.load(), label).toStrictEqual({ ok: true, value: CHANGED });

        // 失敗のあとの操作は、成功する（注入は、1 回だけ）
        expect(await store.save(OTHER), label).toStrictEqual({ ok: true, value: undefined });
        expect(readData(), label).toStrictEqual(OTHER);
      }
    }
  });
});
