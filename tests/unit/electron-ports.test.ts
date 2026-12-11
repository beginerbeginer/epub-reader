import { describe, expect, it } from 'vitest';
import { createElectronPorts } from '../../src/renderer/adapters/electron/electron-ports.ts';
import type { Ports } from '../../src/renderer/application/ports/ports.ts';
import type { ReaderEngine } from '../../src/renderer/application/ports/reader-engine.ts';
import { DEFAULT_SETTINGS } from '../../src/shared/constants.ts';
import { err } from '../../src/shared/result.ts';
import type { ImportSource, OpenSource, SaveTarget } from '../../src/shared/types/import.ts';
import type { AnnotationId, BookmarkId } from '../../src/shared/types/ids.ts';
import { createFakeReaderApi } from './support/fake-reader-api.ts';
import type { ApiName, FakeResults } from './support/fake-reader-api.ts';
import {
  bookIdOf,
  isoOf,
  makeBookmark,
  makeHighlight,
  makePosition,
} from './support/memory-fixtures.ts';

// Electron 用の Ports（詳細設計§11.1「Electron 用のポートの振る舞い」）。窓口（`ReaderApi`）は、偽物（呼ばれた関数と引数の記録つき）。

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

const NO_ENGINE = {} as ReaderEngine;

const setUp = (overrides: Partial<FakeResults> = {}, createEngine = () => NO_ENGINE) => {
  const fake = createFakeReaderApi(overrides);
  const ports = createElectronPorts(fake.api, { createEngine });
  return { fake, ports };
};

const BOOK = bookIdOf('b');
const OPENED_AT = isoOf('2026-12-12T05:00:00+09:00');
const POSITION = makePosition('/6/4!/4/2', 0.5);
const BOOKMARK = makeBookmark('bm-1');
const HIGHLIGHT = makeHighlight('hl-1', '線を引いた');
const BOOKMARK_ID = 'bm-1' as BookmarkId;
const HIGHLIGHT_ID = 'hl-1' as AnnotationId;
const SOURCES: ImportSource[] = [
  { kind: 'token', token: 'first' },
  { kind: 'token', token: 'second' },
];
const OPEN_SOURCE: OpenSource = { kind: 'token', token: 'zip' };
const TARGET: SaveTarget = { kind: 'token', token: 'target' };
const DROPPED = [new File(['x'], 'a.epub'), new File(['y'], 'b.epub')];

/** ポートの関数 1 つが、窓口の関数 1 つを、引数そのままで呼ぶ、という対応の 1 行。 */
interface Case {
  /** `ポート.関数`。ポートの全関数が載っていることの突き合わせに使う。 */
  readonly covers: string;
  readonly call: (ports: Ports) => Promise<unknown>;
  readonly api: ApiName;
  readonly args: readonly unknown[];
}

const CASES: readonly Case[] = [
  {
    covers: 'storage.loadLibrary',
    call: (p) => p.storage.loadLibrary(),
    api: 'library.load',
    args: [],
  },
  {
    covers: 'storage.markOpened',
    call: (p) => p.storage.markOpened(BOOK, OPENED_AT),
    api: 'library.markOpened',
    args: [BOOK, OPENED_AT],
  },
  {
    covers: 'storage.deleteBook',
    call: (p) => p.storage.deleteBook(BOOK),
    api: 'library.delete',
    args: [BOOK],
  },
  {
    covers: 'storage.loadSettings',
    call: (p) => p.storage.loadSettings(),
    api: 'settings.load',
    args: [],
  },
  {
    covers: 'storage.saveSettings',
    call: (p) => p.storage.saveSettings(DEFAULT_SETTINGS),
    api: 'settings.save',
    args: [DEFAULT_SETTINGS],
  },
  {
    covers: 'storage.loadUserData',
    call: (p) => p.storage.loadUserData(BOOK),
    api: 'userdata.load',
    args: [BOOK],
  },
  {
    covers: 'storage.savePosition',
    call: (p) => p.storage.savePosition(BOOK, POSITION),
    api: 'userdata.savePosition',
    args: [BOOK, POSITION],
  },
  {
    covers: 'storage.upsertBookmark',
    call: (p) => p.storage.upsertBookmark(BOOK, BOOKMARK),
    api: 'userdata.upsertBookmark',
    args: [BOOK, BOOKMARK],
  },
  {
    covers: 'storage.deleteBookmark',
    call: (p) => p.storage.deleteBookmark(BOOK, BOOKMARK_ID),
    api: 'userdata.deleteBookmark',
    args: [BOOK, BOOKMARK_ID],
  },
  {
    covers: 'storage.upsertHighlight',
    call: (p) => p.storage.upsertHighlight(BOOK, HIGHLIGHT),
    api: 'userdata.upsertHighlight',
    args: [BOOK, HIGHLIGHT],
  },
  {
    covers: 'storage.deleteHighlight',
    call: (p) => p.storage.deleteHighlight(BOOK, HIGHLIGHT_ID),
    api: 'userdata.deleteHighlight',
    args: [BOOK, HIGHLIGHT_ID],
  },
  {
    covers: 'storage.importBooks',
    call: (p) => p.storage.importBooks(SOURCES),
    api: 'import.run',
    args: [SOURCES],
  },
  {
    covers: 'storage.exportBackup',
    call: (p) => p.storage.exportBackup(TARGET),
    api: 'backup.export',
    args: [TARGET],
  },
  {
    covers: 'storage.restoreBackup',
    call: (p) => p.storage.restoreBackup(OPEN_SOURCE),
    api: 'backup.restore',
    args: [OPEN_SOURCE],
  },
  {
    covers: 'storage.dataFolderPath',
    call: (p) => p.storage.dataFolderPath(),
    api: 'app.dataFolderPath',
    args: [],
  },
  { covers: 'file.pickEpubs', call: (p) => p.file.pickEpubs(), api: 'import.pick', args: [] },
  {
    covers: 'file.fromDroppedFiles',
    call: (p) => p.file.fromDroppedFiles(DROPPED),
    api: 'import.fromDroppedFiles',
    args: [DROPPED],
  },
  {
    covers: 'file.pickBackupZip',
    call: (p) => p.file.pickBackupZip(),
    api: 'backup.pickZip',
    args: [],
  },
  {
    covers: 'file.pickSaveTarget',
    call: (p) => p.file.pickSaveTarget('backup', 'reader-backup.zip'),
    api: 'backup.pickSave',
    args: ['reader-backup.zip'],
  },
  {
    covers: 'file.pickSaveTarget',
    call: (p) => p.file.pickSaveTarget('markdown', 'ハイライト.md'),
    api: 'file.pickSave',
    args: ['markdown', 'ハイライト.md'],
  },
  {
    covers: 'file.writeText',
    call: (p) => p.file.writeText(TARGET, '本文'),
    api: 'file.writeText',
    args: [TARGET, '本文'],
  },
  {
    covers: 'shell.openExternal',
    call: (p) => p.shell.openExternal('https://example.com/'),
    api: 'shell.openExternal',
    args: ['https://example.com/'],
  },
  {
    covers: 'shell.showDataFolder',
    call: (p) => p.shell.showDataFolder(),
    api: 'shell.showDataFolder',
    args: [],
  },
];

describe('Electron 用の Ports：窓口へのつなぎ', () => {
  it('ポートの関数は、窓口の関数を 1 つだけ、1 回だけ呼び、引数と結果を、そのまま通す', async () => {
    for (const { covers, call, api, args } of CASES) {
      const { fake, ports } = setUp();
      const label = `${covers} → ${api}`;

      const returned = await call(ports);

      expect(fake.calls, label).toStrictEqual([{ name: api, args }]);
      // 同じ値のまま渡る（複製しない）
      args.forEach((arg, index) => {
        expect(fake.calls[0]?.args[index], `${label} の引数 ${String(index)}`).toBe(arg);
      });
      // 返ってきた Result が、そのまま返る（作り直さない）
      expect(returned, label).toBe(fake.results[api]);
    }
  });

  it('ポートの全部の関数（URL を返す 2 つを除く）が、表に載っている（足し忘れを防ぐ）', () => {
    const { ports } = setUp();
    const urlFunctions = new Set(['storage.bookUrl', 'storage.coverUrl']);
    const actual = (['storage', 'file', 'shell'] as const)
      .flatMap((group) => Object.keys(ports[group]).map((name) => `${group}.${name}`))
      .filter((key) => !urlFunctions.has(key))
      .sort();
    const listed = [...new Set(CASES.map((entry) => entry.covers))].sort();
    expect(listed).toStrictEqual(actual);
  });

  it('Ports の持ち物は、決められた 6 つだけ', () => {
    const { ports } = setUp();
    expect(Object.keys(ports).sort()).toStrictEqual(
      ['clock', 'createEngine', 'file', 'newId', 'shell', 'storage'].sort(),
    );
  });

  it('窓口が返す失敗は、code・detail も含めて、そのまま返る（作り直さない）', async () => {
    const notOpen = err({ code: 'IO' as const, detail: 'DATA_FOLDER_NOT_OPEN' });
    const rejected = err({ code: 'VALIDATION' as const });
    const cancelled = err({ code: 'CANCELLED' as const });
    const { ports } = setUp({
      'library.load': notOpen,
      'import.run': rejected,
      'import.pick': cancelled,
    });

    const library = await ports.storage.loadLibrary();
    const imported = await ports.storage.importBooks(SOURCES);
    const picked = await ports.file.pickEpubs();

    expect(library).toBe(notOpen);
    expect(imported).toBe(rejected);
    expect(picked).toBe(cancelled);
    expect(library).toStrictEqual({
      ok: false,
      error: { code: 'IO', detail: 'DATA_FOLDER_NOT_OPEN' },
    });
  });

  it('ドロップされたファイルの配列は、複製せずに窓口へ渡り、取り込みの sources は、順のまま渡る', async () => {
    const { fake, ports } = setUp();

    await ports.file.fromDroppedFiles(DROPPED);
    await ports.storage.importBooks(SOURCES);

    expect(fake.calls[0]?.args[0]).toBe(DROPPED);
    expect(fake.calls[1]?.args[0]).toBe(SOURCES);
    expect(fake.calls[1]?.args[0]).toStrictEqual([
      { kind: 'token', token: 'first' },
      { kind: 'token', token: 'second' },
    ]);
  });
});

describe('Electron 用の Ports：URL', () => {
  it('bookUrl は app://book/<bookId>、coverUrl は app://cover/<bookId>。窓口は呼ばない', () => {
    const { fake, ports } = setUp();
    const id = bookIdOf('f');

    expect(ports.storage.bookUrl(id)).toBe(`app://book/${'f'.repeat(64)}`);
    expect(ports.storage.coverUrl(id)).toBe(`app://cover/${'f'.repeat(64)}`);
    expect(fake.calls).toStrictEqual([]);
  });

  it('本によって、URL は違う', () => {
    const { ports } = setUp();
    expect(ports.storage.bookUrl(bookIdOf('1'))).not.toBe(ports.storage.bookUrl(bookIdOf('2')));
    expect(ports.storage.coverUrl(bookIdOf('1'))).not.toBe(ports.storage.coverUrl(bookIdOf('2')));
  });
});

describe('Electron 用の Ports：時計・識別子・エンジン', () => {
  it('clock は、タイムゾーン付きの、現在の日時', () => {
    const { ports } = setUp();
    const before = Date.now();
    const at = ports.clock();
    const after = Date.now();

    expect(at).toMatch(ISO_WITH_ZONE);
    expect(Date.parse(at)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(at)).toBeLessThanOrEqual(after);
  });

  it('newId は、UUID v4 の形で、呼ぶたびに違う', () => {
    const { ports } = setUp();
    const ids = new Set([ports.newId(), ports.newId(), ports.newId()]);

    expect(ids.size).toBe(3);
    for (const id of ids) expect(id).toMatch(UUID_V4);
  });

  it('createEngine は、渡された作り方を、呼ぶたびに呼んで、その値を返す', () => {
    const first = {} as ReaderEngine;
    const second = {} as ReaderEngine;
    const made = [first, second];
    let calls = 0;
    const { ports } = setUp({}, () => {
      calls += 1;
      return made[calls - 1] ?? NO_ENGINE;
    });

    expect(ports.createEngine()).toBe(first);
    expect(ports.createEngine()).toBe(second);
    expect(calls).toBe(2);
  });

  it('ポートを作っただけでは、窓口も、エンジンの作り方も、呼ばない', () => {
    let engines = 0;
    const { fake } = setUp({}, () => {
      engines += 1;
      return NO_ENGINE;
    });

    expect(fake.calls).toStrictEqual([]);
    expect(engines).toBe(0);
  });
});
