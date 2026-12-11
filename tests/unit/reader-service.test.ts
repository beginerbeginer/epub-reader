import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeEngine } from '../../src/renderer/adapters/fake-engine/fake-engine.ts';
import type {
  FakeEngineCall,
  FakeEngineOptions,
} from '../../src/renderer/adapters/fake-engine/fake-engine.ts';
import { createMemoryPorts } from '../../src/renderer/adapters/memory/memory-ports.ts';
import type { MemorySeed } from '../../src/renderer/adapters/memory/memory-seed.ts';
import type { Ports } from '../../src/renderer/application/ports/ports.ts';
import type {
  EngineOpened,
  Relocation,
  RenderSettings,
  SectionInfo,
  TocItem,
} from '../../src/renderer/application/ports/reader-engine.ts';
import { createReaderService } from '../../src/renderer/application/services/reader-service.ts';
import type { ReaderSink } from '../../src/renderer/application/services/reader-service.ts';
import {
  POSITION_DEBOUNCE_MS,
  POSITION_MAX_INTERVAL_MS,
  SCHEMA_VERSION,
} from '../../src/shared/constants.ts';
import { err, ok } from '../../src/shared/result.ts';
import type { Result } from '../../src/shared/result.ts';
import type { Book } from '../../src/shared/types/book.ts';
import type { AppError } from '../../src/shared/types/errors.ts';
import type { AnnotationId, BookId } from '../../src/shared/types/ids.ts';
import type { BookUserData, ReadingPosition } from '../../src/shared/types/user-data.ts';
import {
  bookIdOf,
  expectCode,
  isoOf,
  makeBook,
  makeBookmark,
  makeHighlight,
  makePosition,
  unwrap,
  unwrapError,
} from './support/memory-fixtures.ts';
import { makeRelocation, makeSection, makeSelection, makeToc } from './support/state-fixtures.ts';

// 読書の窓口（ReaderService。詳細設計§11.2。M3-07a）。エンジンは偽物、保存はメモリ用のポート。
// 画面の状態の書き込み先（ReaderSink）は、呼ばれたことを記録するだけの作り物にする。

const BOOK_A = makeBook(bookIdOf('a'), '吾輩は猫である');
const BOOK_B = makeBook(bookIdOf('b'), '坊っちゃん');
const MISSING = bookIdOf('f');

// Node には DOM がない。`element()` が返す値は、形だけ合わせた入れ物でよい。
const ELEMENT = {} as HTMLElement;

type SinkCall =
  | { name: 'opened'; book: Book; toc: TocItem[] }
  | { name: 'closed' }
  | { name: 'relocated'; position: Relocation }
  | { name: 'sectionChanged'; section: SectionInfo }
  | { name: 'failed'; error: AppError }
  | { name: 'restoreFailed' }
  | { name: 'saveFailed'; error: AppError }
  | { name: 'saved' };

/**
 * 呼ばれた書き込みを、順に記録する書き込み先。`log` を渡すと、`sink.<名前>` を、そこにも書く
 * （保存・エンジンなど、ほかの呼び出しと、前後を比べる試験のため）。
 */
function recordingSink(log?: string[]): { sink: ReaderSink; calls: SinkCall[] } {
  const calls: SinkCall[] = [];
  const record = (call: SinkCall): void => {
    calls.push(call);
    log?.push(`sink.${call.name}`);
  };
  const sink: ReaderSink = {
    opened: (book, toc) => {
      record({ name: 'opened', book, toc });
    },
    closed: () => {
      record({ name: 'closed' });
    },
    relocated: (position) => {
      record({ name: 'relocated', position });
    },
    sectionChanged: (section) => {
      record({ name: 'sectionChanged', section });
    },
    failed: (error) => {
      record({ name: 'failed', error });
    },
    restoreFailed: () => {
      record({ name: 'restoreFailed' });
    },
    saveFailed: (error) => {
      record({ name: 'saveFailed', error });
    },
    saved: () => {
      record({ name: 'saved' });
    },
  };
  return { sink, calls };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolveFn: ((value: T) => void) | undefined;
  const promise = new Promise<T>((resolve) => {
    resolveFn = resolve;
  });
  return {
    promise,
    resolve: (value) => {
      resolveFn?.(value);
    },
  };
}

/** エンジンへ渡す設定の見本。項目ごとに、ちがう値にする。 */
const RENDER_A: RenderSettings = {
  theme: 'light',
  fontFamily: 'book',
  fontScale: 1,
  lineHeight: 1.7,
  margin: 2,
  flow: 'paginated',
};
const RENDER_B: RenderSettings = {
  theme: 'dark',
  fontFamily: 'mincho',
  fontScale: 1.4,
  lineHeight: 2,
  margin: 4,
  flow: 'scrolled',
};

interface Setup {
  engine: FakeEngine;
  ports: Ports;
  service: ReturnType<typeof createReaderService>;
  sinkCalls: SinkCall[];
  /** `ports.createEngine` が呼ばれた回数。 */
  created: () => number;
  /** サービスが、エンジンへ渡す設定を読む先。書き換えると、次に読むときから変わる。 */
  render: { current: RenderSettings };
}

function setup(
  options: {
    engine?: FakeEngineOptions;
    seed?: MemorySeed;
    patch?: (ports: Ports) => Ports;
    /** 書き込み先の呼び出し（`sink.<名前>`）を、順に書く先。 */
    log?: string[];
  } = {},
): Setup {
  const engine = new FakeEngine({ element: ELEMENT, ...options.engine });
  let created = 0;
  const base = createMemoryPorts({
    books: [{ book: BOOK_A }, { book: BOOK_B }],
    ...options.seed,
    createEngine: () => {
      created += 1;
      return engine;
    },
  });
  const ports = options.patch === undefined ? base : options.patch(base);
  const { sink, calls } = recordingSink(options.log);
  const render = { current: RENDER_A };
  return {
    engine,
    ports,
    service: createReaderService({ ports, sink, renderSettings: () => render.current }),
    sinkCalls: calls,
    created: () => created,
    render,
  };
}

const names = (calls: readonly { name: string }[]): string[] => calls.map((call) => call.name);

/** 設定を渡す呼び出し（`applySettings`）を除いた、エンジンへの呼び出し。開く・閉じるの順序を見る試験が使う。 */
const withoutSettings = (engine: FakeEngine): FakeEngineCall[] =>
  engine.calls.filter((call) => call.name !== 'applySettings');
const operations = (engine: FakeEngine): string[] => names(withoutSettings(engine));

/**
 * 待っている処理が、すべて進むのを待つ。この試験の処理（メモリ用のポート、偽エンジン）は、Promise だけで動き、
 * タイマーを使わないので、タイマーを1つ挟めば、Promise の続きは、すべて終わっている。
 * 「まだ進んでいないこと」を確かめるために使う（状態が変わるのを待つときは、`vi.waitFor`）。
 */
const settled = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

describe('ReaderService.open：成功', () => {
  it('蔵書にある本を開くと、本・目次・読書データ・位置の復元の結果を返す（位置不明の注釈は、まだ空）', async () => {
    const userData: BookUserData = {
      schemaVersion: SCHEMA_VERSION,
      bookId: BOOK_A.id,
      position: makePosition('/6/8!/4/2/1:0'),
      bookmarks: [makeBookmark('b1')],
      highlights: [makeHighlight('h1')],
    };
    const toc = makeToc();
    const { service } = setup({
      engine: { toc, positionRestore: 'restored' },
      seed: { books: [{ book: BOOK_A, userData }] },
    });

    const opened = unwrap(await service.open(BOOK_A.id));

    expect(opened.book).toStrictEqual(BOOK_A);
    expect(opened.toc).toBe(toc);
    expect(opened.userData).toStrictEqual(userData);
    expect(opened.unresolvedHighlightIds).toStrictEqual([]);
    expect(opened.positionRestore).toBe('restored');
  });

  it('エンジンには、蔵書の本の URL を渡す。保存した位置がなければ（初回）、位置は渡さない', async () => {
    const { service, engine, ports } = setup();

    unwrap(await service.open(BOOK_B.id));

    expect(withoutSettings(engine)).toStrictEqual([
      { name: 'open', bookUrl: ports.storage.bookUrl(BOOK_B.id), options: undefined },
    ]);
  });

  it('開けたら、書き込み先に、本と目次を渡す', async () => {
    const toc = makeToc();
    const { service, sinkCalls } = setup({ engine: { toc } });

    unwrap(await service.open(BOOK_A.id));

    expect(sinkCalls).toStrictEqual([{ name: 'opened', book: BOOK_A, toc }]);
  });

  it('開いている最中に届いた通知は、成功のあとに、届いた順に、書き込み先へ渡す', async () => {
    const opening = deferred<Result<EngineOpened, AppError>>();
    const { service, engine, sinkCalls } = setup({ engine: { onOpen: () => opening.promise } });
    const section = makeSection('vertical');
    const first = makeRelocation(0, 'restore');
    const second = makeRelocation(0.1, 'layout');

    const opened = service.open(BOOK_A.id);
    await vi.waitFor(() => {
      expect(operations(engine)).toStrictEqual(['open']);
    });
    engine.emit({ type: 'section-change', section });
    engine.emit({ type: 'relocate', relocation: first });
    engine.emit({ type: 'relocate', relocation: second });

    // 開き終わるまで、画面の状態は、閉じたまま（途中の通知で、本のない状態に、位置だけが入らない）
    expect(sinkCalls).toStrictEqual([]);

    opening.resolve(ok({ toc: [], positionRestore: 'start' }));
    unwrap(await opened);

    expect(sinkCalls).toStrictEqual([
      { name: 'opened', book: BOOK_A, toc: [] },
      { name: 'sectionChanged', section },
      { name: 'relocated', position: first },
      { name: 'relocated', position: second },
    ]);
  });

  it('開いたあとの通知は、すぐ書き込み先へ渡す（位置は、理由が何でも、届いたまま）', async () => {
    const { service, engine, sinkCalls } = setup();
    unwrap(await service.open(BOOK_A.id));
    sinkCalls.length = 0;
    const section = makeSection('horizontal');
    const relocations = [
      makeRelocation(0.2, 'user'),
      makeRelocation(0.3, 'jump'),
      makeRelocation(0.3, 'restore'),
      makeRelocation(0.3, 'layout'),
    ];

    engine.emit({ type: 'section-change', section });
    for (const relocation of relocations) engine.emit({ type: 'relocate', relocation });

    expect(sinkCalls).toStrictEqual([
      { name: 'sectionChanged', section },
      ...relocations.map((position) => ({ name: 'relocated' as const, position })),
    ]);
  });

  it('エンジンの error の通知は、書き込み先の failed へ渡す', async () => {
    const { service, engine, sinkCalls } = setup();
    unwrap(await service.open(BOOK_A.id));
    sinkCalls.length = 0;

    engine.emit({ type: 'error', error: { code: 'ENGINE', detail: '章の読み込みに失敗' } });

    expect(sinkCalls).toStrictEqual([
      { name: 'failed', error: { code: 'ENGINE', detail: '章の読み込みに失敗' } },
    ]);
  });

  it('まだ使うタスクがない通知（選択・注釈・リンク）は、書き込み先へ渡さない', async () => {
    const { service, engine, sinkCalls } = setup();
    unwrap(await service.open(BOOK_A.id));
    sinkCalls.length = 0;

    engine.emit({ type: 'selection', selection: makeSelection() });
    engine.emit({ type: 'selection', selection: null });
    engine.emit({
      type: 'annotation-click',
      id: 'h1' as AnnotationId,
      rect: makeSelection().rect,
    });
    engine.emit({ type: 'internal-link', href: 'ch2.xhtml#s1', isFootnote: false });
    engine.emit({ type: 'external-link', url: 'https://example.com/' });

    expect(sinkCalls).toStrictEqual([]);
  });
});

describe('ReaderService：エンジンと要素', () => {
  it('エンジンは、はじめて要るときに1つだけ作る。作る前は、作らない', async () => {
    const { service, created } = setup();
    expect(created()).toBe(0);

    service.element();
    expect(created()).toBe(1);

    unwrap(await service.open(BOOK_A.id));
    unwrap(await service.open(BOOK_B.id));
    expect(created()).toBe(1);
  });

  it('element は、エンジンの要素を、いつも同じものとして返す。open が先でも、同じエンジン', async () => {
    const { service, engine } = setup();

    unwrap(await service.open(BOOK_A.id));

    expect(service.element()).toBe(ELEMENT);
    expect(service.element()).toBe(engine.element());
  });
});

describe('ReaderService.open：失敗', () => {
  it('蔵書にない本は NOT_FOUND。エンジンも書き込み先も、呼ばない', async () => {
    const { service, engine, sinkCalls } = setup();

    expectCode(await service.open(MISSING), 'NOT_FOUND');

    expect(engine.calls).toStrictEqual([]);
    expect(sinkCalls).toStrictEqual([]);
  });

  it('蔵書を読めなかったら、その失敗を、そのまま返す。エンジンを呼ばない', async () => {
    const failure: AppError = { code: 'IO', detail: '蔵書の読み込みに失敗' };
    const { service, engine } = setup({
      patch: (ports) => ({
        ...ports,
        storage: { ...ports.storage, loadLibrary: () => Promise.resolve(err(failure)) },
      }),
    });

    expect(unwrapError(await service.open(BOOK_A.id))).toStrictEqual(failure);
    expect(engine.calls).toStrictEqual([]);
  });

  it('読書データを読めなかったら、その失敗を、そのまま返す。エンジンを呼ばない', async () => {
    const failure: AppError = { code: 'SCHEMA_UNKNOWN' };
    const { service, engine, sinkCalls } = setup({
      patch: (ports) => ({
        ...ports,
        storage: { ...ports.storage, loadUserData: () => Promise.resolve(err(failure)) },
      }),
    });

    expect(unwrapError(await service.open(BOOK_A.id))).toStrictEqual(failure);
    expect(engine.calls).toStrictEqual([]);
    expect(sinkCalls).toStrictEqual([]);
  });

  it('エンジンが開けなかったら、その失敗を、そのまま返す。書き込み先は呼ばず、通知を聞くのをやめる', async () => {
    const failure: AppError = { code: 'ENGINE', detail: 'NotFoundError: 本がない' };
    const { service, engine, sinkCalls } = setup({
      engine: { onOpen: () => Promise.resolve(err(failure)) },
    });

    expect(unwrapError(await service.open(BOOK_A.id))).toStrictEqual(failure);

    expect(sinkCalls).toStrictEqual([]);
    expect(engine.subscriberCount).toBe(0);
  });

  it('エンジンが例外を出しても、ENGINE の失敗にする（例外の名前とメッセージが、detail に入る）。通知を聞くのをやめる', async () => {
    const { service, engine, sinkCalls } = setup({
      engine: { onOpen: () => Promise.reject(new TypeError('壊れた')) },
    });

    const error = unwrapError(await service.open(BOOK_A.id));

    expect(error.code).toBe('ENGINE');
    expect(error.detail).toContain('TypeError');
    expect(error.detail).toContain('壊れた');
    expect(sinkCalls).toStrictEqual([]);
    expect(engine.subscriberCount).toBe(0);
  });

  it('エンジンを呼ぶ前にわかる失敗（蔵書にない）は、開いている本を閉じる前に返す。前の本は、開いたまま', async () => {
    const { service, engine, sinkCalls } = setup();
    unwrap(await service.open(BOOK_A.id));
    sinkCalls.length = 0;

    expectCode(await service.open(MISSING), 'NOT_FOUND');

    expect(operations(engine)).toStrictEqual(['open']);
    expect(sinkCalls).toStrictEqual([]);
    expect(engine.subscriberCount).toBe(1);

    // 前の本は、そのまま読み続けられる
    engine.emit({ type: 'relocate', relocation: makeRelocation(0.7) });
    expect(names(sinkCalls)).toStrictEqual(['relocated']);
  });

  it('読書データを読めない失敗も、開いている本を閉じる前に返す。前の本は、開いたまま', async () => {
    let failing = false;
    const { service, engine, sinkCalls } = setup({
      patch: (ports) => ({
        ...ports,
        storage: {
          ...ports.storage,
          loadUserData: (bookId) =>
            failing
              ? Promise.resolve(err({ code: 'IO' as const }))
              : ports.storage.loadUserData(bookId),
        },
      }),
    });
    unwrap(await service.open(BOOK_A.id));
    sinkCalls.length = 0;
    failing = true;

    expectCode(await service.open(BOOK_B.id), 'IO');

    expect(operations(engine)).toStrictEqual(['open']);
    expect(sinkCalls).toStrictEqual([]);
    expect(engine.subscriberCount).toBe(1);
  });

  it('Error のインスタンスでない値が投げられても、ENGINE の失敗にする（detail に、その値の文字列が入る）', async () => {
    // Error のインスタンスではない値（型の検査をすり抜けて、まれに投げられる文字列やオブジェクトの代役）
    const thrown = { toString: () => '変な値' } as unknown as Error;
    const { service } = setup({ engine: { onOpen: () => Promise.reject(thrown) } });

    const error = unwrapError(await service.open(BOOK_A.id));

    expect(error.code).toBe('ENGINE');
    expect(error.detail).toContain('変な値');
  });

  it('失敗のあとも、次の open は動く', async () => {
    let attempt = 0;
    const { service, sinkCalls } = setup({
      engine: {
        onOpen: () => {
          attempt += 1;
          return Promise.resolve(
            attempt === 1
              ? err({ code: 'ENGINE' as const })
              : ok({ toc: [], positionRestore: 'start' as const }),
          );
        },
      },
    });

    expectCode(await service.open(BOOK_A.id), 'ENGINE');
    unwrap(await service.open(BOOK_A.id));

    expect(names(sinkCalls)).toStrictEqual(['opened']);
  });
});

describe('ReaderService.close', () => {
  it('閉じると、書き込み先の closed を呼び、エンジンを閉じ、通知を聞くのをやめる', async () => {
    const { service, engine, sinkCalls } = setup();
    unwrap(await service.open(BOOK_A.id));
    sinkCalls.length = 0;

    unwrap(await service.close());

    expect(sinkCalls).toStrictEqual([{ name: 'closed' }]);
    expect(operations(engine)).toStrictEqual(['open', 'close']);
    expect(engine.subscriberCount).toBe(0);

    // 閉じたあとに届く通知は、書き込み先へ渡さない
    engine.emit({ type: 'relocate', relocation: makeRelocation(0.5) });
    expect(sinkCalls).toStrictEqual([{ name: 'closed' }]);
  });

  it('一度もエンジンを作っていなければ、何もせず成功（エンジンを作らない）', async () => {
    const { service, sinkCalls, created } = setup();

    unwrap(await service.close());

    expect(created()).toBe(0);
    expect(sinkCalls).toStrictEqual([]);
  });

  it('エンジンが例外を出したら、ENGINE の失敗を返す。それでも、書き込み先の closed と、聞くのをやめることは済んでいる', async () => {
    const { service, engine, sinkCalls } = setup({
      engine: { onClose: () => Promise.reject(new Error('片付けに失敗')) },
    });
    unwrap(await service.open(BOOK_A.id));
    sinkCalls.length = 0;

    const error = unwrapError(await service.close());

    expect(error.code).toBe('ENGINE');
    expect(error.detail).toContain('片付けに失敗');
    expect(sinkCalls).toStrictEqual([{ name: 'closed' }]);
    expect(engine.subscriberCount).toBe(0);
  });

  it('閉じたあとにもう一度閉じても、成功する。書き込み先の closed は、1回だけ', async () => {
    const { service, sinkCalls } = setup();
    unwrap(await service.open(BOOK_A.id));

    unwrap(await service.close());
    unwrap(await service.close());

    expect(names(sinkCalls)).toStrictEqual(['opened', 'closed']);
  });
});

describe('ReaderService：前の本と、呼ぶ順序', () => {
  it('本が開いているときに別の本を開くと、先に閉じてから開く（書き込み先も、閉じる→開くの順）', async () => {
    const { service, engine, sinkCalls, ports } = setup();
    unwrap(await service.open(BOOK_A.id));

    unwrap(await service.open(BOOK_B.id));

    expect(withoutSettings(engine)).toStrictEqual([
      { name: 'open', bookUrl: ports.storage.bookUrl(BOOK_A.id), options: undefined },
      { name: 'close' },
      { name: 'open', bookUrl: ports.storage.bookUrl(BOOK_B.id), options: undefined },
    ]);
    expect(sinkCalls).toStrictEqual([
      { name: 'opened', book: BOOK_A, toc: [] },
      { name: 'closed' },
      { name: 'opened', book: BOOK_B, toc: [] },
    ]);
  });

  it('前の本の通知は、次の本を開いたあと、書き込み先へ渡さない', async () => {
    const { service, engine, sinkCalls } = setup();
    unwrap(await service.open(BOOK_A.id));
    unwrap(await service.open(BOOK_B.id));
    sinkCalls.length = 0;

    // エンジンは1つ。聞いているのは、いまの本の分だけ
    expect(engine.subscriberCount).toBe(1);
    engine.emit({ type: 'relocate', relocation: makeRelocation(0.4) });

    expect(names(sinkCalls)).toStrictEqual(['relocated']);
  });

  it('続けて呼んだ open は、呼んだ順に、1つずつ処理する（前の open が終わるまで、次はエンジンを呼ばない）', async () => {
    const opening = deferred<Result<EngineOpened, AppError>>();
    let attempt = 0;
    const { service, engine } = setup({
      engine: {
        onOpen: () => {
          attempt += 1;
          return attempt === 1
            ? opening.promise
            : Promise.resolve(ok({ toc: [], positionRestore: 'start' as const }));
        },
      },
    });

    const first = service.open(BOOK_A.id);
    const second = service.open(BOOK_B.id);
    await vi.waitFor(() => {
      expect(operations(engine)).toStrictEqual(['open']);
    });
    // 1つ目が終わっていないので、2つ目は、まだエンジンを呼んでいない
    await settled();
    expect(operations(engine)).toStrictEqual(['open']);

    opening.resolve(ok({ toc: [], positionRestore: 'start' }));
    unwrap(await first);
    unwrap(await second);

    expect(operations(engine)).toStrictEqual(['open', 'close', 'open']);
  });

  it('open の途中で close を呼ぶと、open が終わってから閉じる（open の結果は、成功のまま）', async () => {
    const opening = deferred<Result<EngineOpened, AppError>>();
    const { service, engine, sinkCalls } = setup({ engine: { onOpen: () => opening.promise } });

    const opened = service.open(BOOK_A.id);
    await vi.waitFor(() => {
      expect(operations(engine)).toStrictEqual(['open']);
    });
    const closed = service.close();
    await settled();
    expect(operations(engine)).toStrictEqual(['open']);

    opening.resolve(ok({ toc: [], positionRestore: 'start' }));
    unwrap(await opened);
    unwrap(await closed);

    expect(operations(engine)).toStrictEqual(['open', 'close']);
    expect(names(sinkCalls)).toStrictEqual(['opened', 'closed']);
  });

  it('別の本を開くとき、前の本の片付けが失敗しても、次の本は開く。失敗は、書き込み先の failed で知らせる', async () => {
    let closing = 0;
    const { service, sinkCalls } = setup({
      engine: {
        onClose: () => {
          closing += 1;
          return Promise.reject(new Error('片付けに失敗'));
        },
      },
    });
    unwrap(await service.open(BOOK_A.id));

    unwrap(await service.open(BOOK_B.id));

    expect(closing).toBe(1);
    expect(names(sinkCalls)).toStrictEqual(['opened', 'closed', 'failed', 'opened']);
    const failed = sinkCalls.find((call) => call.name === 'failed');
    expect(failed?.name === 'failed' && failed.error.code).toBe('ENGINE');
  });

  it('書き込み先が例外を出して、open が拒否されても、あとの呼び出しは動く（呼び出しの列が、止まらない）', async () => {
    const { ports, sinkCalls } = setup();
    const { sink } = recordingSink();
    let broken = true;
    const service = createReaderService({
      ports,
      renderSettings: () => RENDER_A,
      sink: {
        ...sink,
        opened: (book, toc) => {
          if (broken) throw new Error('書き込み先の不具合');
          sinkCalls.push({ name: 'opened', book, toc });
        },
      },
    });

    await expect(service.open(BOOK_A.id)).rejects.toThrow('書き込み先の不具合');
    broken = false;
    unwrap(await service.open(BOOK_B.id));

    expect(names(sinkCalls)).toStrictEqual(['opened']);
  });

  it('前の呼び出しが失敗しても、あとの呼び出しは動く', async () => {
    const { service, sinkCalls } = setup({
      engine: { onClose: () => Promise.reject(new Error('片付けに失敗')) },
    });
    unwrap(await service.open(BOOK_A.id));

    expectCode(await service.close(), 'ENGINE');
    unwrap(await service.open(BOOK_B.id));

    expect(names(sinkCalls)).toStrictEqual(['opened', 'closed', 'opened']);
  });
});

describe('ReaderService：設定をエンジンへ渡す（M3-07b-1）', () => {
  it('open は、エンジンを開く前に、いまの設定を渡す（最初の表示から、設定どおりに出る）', async () => {
    const { service, engine } = setup();

    unwrap(await service.open(BOOK_A.id));

    expect(names(engine.calls)).toStrictEqual(['applySettings', 'open']);
    expect(engine.calls[0]).toStrictEqual({ name: 'applySettings', settings: RENDER_A });
  });

  it('open は、開く直前の設定を渡す（サービスを作ったときの値ではない）', async () => {
    const { service, engine, render } = setup();
    render.current = RENDER_B;

    unwrap(await service.open(BOOK_A.id));

    expect(engine.calls[0]).toStrictEqual({ name: 'applySettings', settings: RENDER_B });
  });

  it('本を開くたびに、そのときの設定を渡す', async () => {
    const { service, engine, render } = setup();
    unwrap(await service.open(BOOK_A.id));
    render.current = RENDER_B;

    unwrap(await service.open(BOOK_B.id));

    const settings = engine.calls.flatMap((call) =>
      call.name === 'applySettings' ? [call.settings] : [],
    );
    expect(settings).toStrictEqual([RENDER_A, RENDER_B]);
  });

  it('別の本を開くときは、前の本を閉じてから、設定を渡して、開く', async () => {
    const { service, engine } = setup();
    unwrap(await service.open(BOOK_A.id));

    unwrap(await service.open(BOOK_B.id));

    expect(names(engine.calls)).toStrictEqual([
      'applySettings',
      'open',
      'close',
      'applySettings',
      'open',
    ]);
  });

  it('エンジンを呼ぶ前にわかる失敗（蔵書にない）のときは、設定を渡さない', async () => {
    const { service, engine } = setup();

    expectCode(await service.open(MISSING), 'NOT_FOUND');

    expect(engine.calls).toStrictEqual([]);
  });

  it('設定を渡すのに失敗したら、ENGINE の失敗にする。エンジンは開かず、書き込み先は呼ばず、通知を聞くのをやめる', async () => {
    const { service, engine, sinkCalls } = setup({
      engine: { onApplySettings: () => Promise.reject(new TypeError('設定を当てられない')) },
    });

    const error = unwrapError(await service.open(BOOK_A.id));

    expect(error.code).toBe('ENGINE');
    expect(error.detail).toContain('TypeError');
    expect(error.detail).toContain('設定を当てられない');
    expect(names(engine.calls)).toStrictEqual(['applySettings']);
    expect(sinkCalls).toStrictEqual([]);
    expect(engine.subscriberCount).toBe(0);
  });

  it('applySettings は、エンジンがまだなければ、何もせず成功する（エンジンを作らない）', async () => {
    const { service, created } = setup();

    unwrap(await service.applySettings());

    expect(created()).toBe(0);
  });

  it('applySettings は、本を開いているとき、いまの設定を、エンジンへ渡す', async () => {
    const { service, engine, render } = setup();
    unwrap(await service.open(BOOK_A.id));
    render.current = RENDER_B;

    unwrap(await service.applySettings());

    expect(engine.calls.at(-1)).toStrictEqual({ name: 'applySettings', settings: RENDER_B });
  });

  it('applySettings は、エンジンがあれば、本が開いていなくても渡す（アダプタが、次に開く本のために覚える）', async () => {
    const { service, engine } = setup();
    service.element();

    unwrap(await service.applySettings());

    expect(engine.calls).toStrictEqual([{ name: 'applySettings', settings: RENDER_A }]);
  });

  it('applySettings は、open の最中でも、列に並べず、すぐエンジンへ渡す（並べるのは、アダプタの仕事）', async () => {
    const opening = deferred<Result<EngineOpened, AppError>>();
    const { service, engine, render } = setup({ engine: { onOpen: () => opening.promise } });

    const opened = service.open(BOOK_A.id);
    await vi.waitFor(() => {
      expect(names(engine.calls)).toStrictEqual(['applySettings', 'open']);
    });
    render.current = RENDER_B;
    // open がまだ終わっていないのに、この呼び出しは、先に終わる
    unwrap(await service.applySettings());

    expect(names(engine.calls)).toStrictEqual(['applySettings', 'open', 'applySettings']);
    expect(engine.calls.at(-1)).toStrictEqual({ name: 'applySettings', settings: RENDER_B });

    opening.resolve(ok({ toc: [], positionRestore: 'start' }));
    unwrap(await opened);
  });

  it('applySettings で、エンジンが例外を出したら、ENGINE の失敗を返す（detail：例外の名前とメッセージ）', async () => {
    const { service } = setup({
      engine: { onApplySettings: () => Promise.reject(new RangeError('範囲の外')) },
    });
    service.element();

    const error = unwrapError(await service.applySettings());

    expect(error.code).toBe('ENGINE');
    expect(error.detail).toContain('RangeError');
    expect(error.detail).toContain('範囲の外');
  });
});

describe('ReaderService：読書位置の保存と復元（M3-12a-1）', () => {
  // 保存の待ち時間（POSITION_*）は、偽のタイマーで進める。保存先は、メモリ用のポート（読み戻して確かめる）。
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** エンジンの `lastLocation` を確かめるときに、見分けやすいよう、通知の見本（`makeRelocation`）と違う位置にする。 */
  const SAVED = makePosition('/6/2!/4/2/1:5', 0.25);

  const userDataWith = (bookId: BookId, position: ReadingPosition | null): BookUserData => ({
    schemaVersion: SCHEMA_VERSION,
    bookId,
    position,
    bookmarks: [],
    highlights: [],
  });
  /** BOOK_A が、保存した位置を持っている蔵書。 */
  const savedSeed = (): MemorySeed => ({
    books: [{ book: BOOK_A, userData: userDataWith(BOOK_A.id, SAVED) }, { book: BOOK_B }],
  });
  const savedPosition = async (ports: Ports, bookId: BookId): Promise<ReadingPosition | null> =>
    unwrap(await ports.storage.loadUserData(bookId)).position;
  /** 保存が失敗する保存先に差し替える。 */
  const failingSave =
    (error: AppError) =>
    (ports: Ports): Ports => ({
      ...ports,
      storage: { ...ports.storage, savePosition: () => Promise.resolve(err(error)) },
    });

  describe('復元', () => {
    it('保存した位置があれば、その CFI を、エンジンの open に、前回の位置として渡す', async () => {
      const { service, engine, ports } = setup({ seed: savedSeed() });

      unwrap(await service.open(BOOK_A.id));

      expect(withoutSettings(engine)).toStrictEqual([
        {
          name: 'open',
          bookUrl: ports.storage.bookUrl(BOOK_A.id),
          options: { lastLocation: SAVED.cfi },
        },
      ]);
    });

    it('位置の復元ができなかったとき（failed）だけ、本が開いたあとで、書き込み先の restoreFailed を呼ぶ', async () => {
      const failed = setup({ engine: { positionRestore: 'failed' }, seed: savedSeed() });
      unwrap(await failed.service.open(BOOK_A.id));
      expect(names(failed.sinkCalls)).toStrictEqual(['opened', 'restoreFailed']);

      for (const positionRestore of ['restored', 'start'] as const) {
        const other = setup({ engine: { positionRestore }, seed: savedSeed() });
        unwrap(await other.service.open(BOOK_A.id));
        expect(names(other.sinkCalls), positionRestore).toStrictEqual(['opened']);
      }
    });

    it('復元できなかった本でも、復元の通知（restore）は保存しない。利用者が動かす（user）まで、保存した位置を保つ', async () => {
      const { service, engine, ports } = setup({
        engine: { positionRestore: 'failed' },
        seed: savedSeed(),
      });
      unwrap(await service.open(BOOK_A.id));

      engine.emit({ type: 'relocate', relocation: makeRelocation(0, 'restore') }); // 本の先頭で開いた
      await vi.advanceTimersByTimeAsync(POSITION_MAX_INTERVAL_MS * 2);
      expect(await savedPosition(ports, BOOK_A.id)).toStrictEqual(SAVED);

      const moved = makeRelocation(0.4, 'user');
      engine.emit({ type: 'relocate', relocation: moved });
      await vi.advanceTimersByTimeAsync(POSITION_DEBOUNCE_MS);
      expect(await savedPosition(ports, BOOK_A.id)).toMatchObject({
        cfi: moved.cfi,
        progress: 0.4,
      });
    });

    it('開いている最中に届いた user の通知は、復元中なので保存しない。開いたあとの user の通知は、保存する', async () => {
      const opening = deferred<Result<EngineOpened, AppError>>();
      const { service, engine, ports } = setup({ engine: { onOpen: () => opening.promise } });

      const opened = service.open(BOOK_A.id);
      await vi.waitFor(() => {
        expect(operations(engine)).toStrictEqual(['open']);
      });
      engine.emit({ type: 'relocate', relocation: makeRelocation(0.7, 'user') });
      opening.resolve(ok({ toc: [], positionRestore: 'start' }));
      unwrap(await opened);
      await vi.advanceTimersByTimeAsync(POSITION_MAX_INTERVAL_MS * 2);
      expect(await savedPosition(ports, BOOK_A.id)).toBeNull();

      engine.emit({ type: 'relocate', relocation: makeRelocation(0.8, 'user') });
      await vi.advanceTimersByTimeAsync(POSITION_DEBOUNCE_MS);
      expect(await savedPosition(ports, BOOK_A.id)).toMatchObject({ progress: 0.8 });
    });
  });

  describe('保存', () => {
    it('位置の通知（user）は、書き込み先へ渡すとともに、待ち時間のあとで、読書データの位置として保存する', async () => {
      const now = isoOf('2026-12-11T10:00:00+09:00');
      const { service, engine, ports, sinkCalls } = setup({ seed: { now } });
      unwrap(await service.open(BOOK_A.id));
      const relocation = makeRelocation(0.6, 'user');

      engine.emit({ type: 'relocate', relocation });
      await vi.advanceTimersByTimeAsync(POSITION_DEBOUNCE_MS - 1);
      expect(await savedPosition(ports, BOOK_A.id)).toBeNull();
      await vi.advanceTimersByTimeAsync(1);

      expect(await savedPosition(ports, BOOK_A.id)).toMatchObject({
        cfi: relocation.cfi,
        progress: 0.6,
        chapterTitle: '第三章',
        updatedAt: now,
      });
      expect(names(sinkCalls)).toStrictEqual(['opened', 'relocated', 'saved']);
    });

    it('jump の通知も保存する。restore・layout の通知は、書き込み先へは渡すが、保存しない', async () => {
      const { service, engine, ports } = setup();
      unwrap(await service.open(BOOK_A.id));

      engine.emit({ type: 'relocate', relocation: makeRelocation(0.2, 'restore') });
      engine.emit({ type: 'relocate', relocation: makeRelocation(0.3, 'layout') });
      await vi.advanceTimersByTimeAsync(POSITION_MAX_INTERVAL_MS * 2);
      expect(await savedPosition(ports, BOOK_A.id)).toBeNull();

      engine.emit({ type: 'relocate', relocation: makeRelocation(0.5, 'jump') });
      await vi.advanceTimersByTimeAsync(POSITION_DEBOUNCE_MS);
      expect(await savedPosition(ports, BOOK_A.id)).toMatchObject({ progress: 0.5 });
    });

    it('保存に失敗したら、書き込み先の saveFailed に、その失敗を渡す（成功の saved は呼ばない）', async () => {
      const error: AppError = { code: 'DISK_FULL' };
      const { service, engine, sinkCalls } = setup({ patch: failingSave(error) });
      unwrap(await service.open(BOOK_A.id));
      sinkCalls.length = 0;

      engine.emit({ type: 'relocate', relocation: makeRelocation(0.6, 'user') });
      await vi.advanceTimersByTimeAsync(POSITION_DEBOUNCE_MS);

      expect(sinkCalls).toStrictEqual([
        { name: 'relocated', position: makeRelocation(0.6, 'user') },
        { name: 'saveFailed', error },
      ]);
    });

    it('本ごとに、別の保存として扱う。別の本を開くとき、前の本の位置は、前の本のものとして保存する', async () => {
      const { service, engine, ports } = setup();
      unwrap(await service.open(BOOK_A.id));
      engine.emit({ type: 'relocate', relocation: makeRelocation(0.3, 'user') });

      unwrap(await service.open(BOOK_B.id)); // 待ち時間の前に、本が切り替わる
      expect(await savedPosition(ports, BOOK_A.id)).toMatchObject({ progress: 0.3 });
      expect(await savedPosition(ports, BOOK_B.id)).toBeNull();

      engine.emit({ type: 'relocate', relocation: makeRelocation(0.9, 'user') });
      await vi.advanceTimersByTimeAsync(POSITION_DEBOUNCE_MS);
      expect(await savedPosition(ports, BOOK_B.id)).toMatchObject({ progress: 0.9 });
      expect(await savedPosition(ports, BOOK_A.id)).toMatchObject({ progress: 0.3 });
    });
  });

  describe('close と flush', () => {
    it('close は、保留中の位置を保存してから、書き込み先の closed と、エンジンの close を行う', async () => {
      const log: string[] = [];
      const { service, engine, ports } = setup({
        log,
        engine: {
          onClose: () => {
            log.push('engine.close');
            return Promise.resolve();
          },
        },
        patch: (base) => ({
          ...base,
          storage: {
            ...base.storage,
            savePosition: (bookId, position) => {
              log.push('storage.savePosition');
              return base.storage.savePosition(bookId, position);
            },
          },
        }),
      });
      unwrap(await service.open(BOOK_A.id));
      engine.emit({ type: 'relocate', relocation: makeRelocation(0.5, 'user') });
      log.length = 0;

      unwrap(await service.close()); // 待ち時間は、まだ来ていない

      expect(log).toStrictEqual([
        'storage.savePosition',
        'sink.saved',
        'sink.closed',
        'engine.close',
      ]);
      expect(await savedPosition(ports, BOOK_A.id)).toMatchObject({ progress: 0.5 });
    });

    it('close は、位置の保存に失敗しても、閉じる。結果は成功で、失敗は saveFailed で知らせる', async () => {
      const error: AppError = { code: 'PERMISSION_DENIED' };
      const { service, engine, sinkCalls } = setup({ patch: failingSave(error) });
      unwrap(await service.open(BOOK_A.id));
      engine.emit({ type: 'relocate', relocation: makeRelocation(0.5, 'user') });
      sinkCalls.length = 0;

      unwrap(await service.close());

      expect(names(sinkCalls)).toStrictEqual(['saveFailed', 'closed']);
      expect(operations(engine)).toStrictEqual(['open', 'close']);
    });

    it('閉じたあとは、待ち時間が来ても、書かない（閉じるときに、保存済み）', async () => {
      const { service, engine, ports } = setup();
      unwrap(await service.open(BOOK_A.id));
      engine.emit({ type: 'relocate', relocation: makeRelocation(0.5, 'user') });
      unwrap(await service.close());
      const afterClose = await savedPosition(ports, BOOK_A.id);

      await vi.advanceTimersByTimeAsync(POSITION_MAX_INTERVAL_MS * 2);

      expect(await savedPosition(ports, BOOK_A.id)).toStrictEqual(afterClose);
    });

    it('flush は、待ち時間を待たずに、保留中の位置を保存して、成功を返す（本は開いたまま）', async () => {
      const { service, engine, ports } = setup();
      unwrap(await service.open(BOOK_A.id));
      engine.emit({ type: 'relocate', relocation: makeRelocation(0.5, 'user') });

      unwrap(await service.flush());

      expect(await savedPosition(ports, BOOK_A.id)).toMatchObject({ progress: 0.5 });
      expect(operations(engine)).toStrictEqual(['open']);
    });

    it('flush は、保存に失敗したら、その失敗を返す（saveFailed でも知らせる）', async () => {
      const error: AppError = { code: 'DISK_FULL' };
      const { service, engine, sinkCalls } = setup({ patch: failingSave(error) });
      unwrap(await service.open(BOOK_A.id));
      engine.emit({ type: 'relocate', relocation: makeRelocation(0.5, 'user') });
      sinkCalls.length = 0;

      expect(unwrapError(await service.flush())).toStrictEqual(error);
      expect(sinkCalls).toStrictEqual([{ name: 'saveFailed', error }]);
    });

    it('flush は、本が開いていなければ（一度も開いていない・閉じたあと）、何もせず成功する', async () => {
      const { service, created } = setup();
      unwrap(await service.flush());
      expect(created()).toBe(0);

      unwrap(await service.open(BOOK_A.id));
      unwrap(await service.close());
      unwrap(await service.flush());
    });

    it('flush は、open の最中なら、open が終わってから動く（open・close と同じ列に並ぶ）', async () => {
      const opening = deferred<Result<EngineOpened, AppError>>();
      const { service, engine } = setup({ engine: { onOpen: () => opening.promise } });
      const opened = service.open(BOOK_A.id);
      await vi.waitFor(() => {
        expect(operations(engine)).toStrictEqual(['open']);
      });

      let flushed = false;
      const flushing = service.flush().then((result) => {
        flushed = true;
        return result;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(flushed).toBe(false);

      opening.resolve(ok({ toc: [], positionRestore: 'start' }));
      unwrap(await opened);
      unwrap(await flushing);
      expect(flushed).toBe(true);
    });
  });
});

describe('ReaderService.move（M3-10b）', () => {
  const MOVES = ['next', 'prev', 'nextSection', 'prevSection'] as const;

  /** `move` が、呼んだ側へ、すぐ戻ってくること（列に並んで、前の仕事を待たないこと）を確かめる。 */
  const returnsPromptly = async (pending: Promise<void>): Promise<boolean> =>
    (await Promise.race([pending.then(() => 'returned'), settled().then(() => 'waiting')])) ===
    'returned';

  it.each(MOVES)('本が開いていれば、%s を、エンジンの同名の操作として1回呼ぶ', async (move) => {
    const { service, engine } = setup();
    unwrap(await service.open(BOOK_A.id));

    await service.move(move);

    expect(operations(engine)).toStrictEqual(['open', move]);
  });

  it('本を一度も開いていなければ、何もしない（エンジンも作らない）', async () => {
    const { service, engine, sinkCalls, created } = setup();

    await service.move('next');

    expect(created()).toBe(0);
    expect(engine.calls).toStrictEqual([]);
    expect(sinkCalls).toStrictEqual([]);
  });

  it('本を開いている最中の移動は、待たずに捨てる（開き終わったあとにも、動かさない）', async () => {
    const opening = deferred<Result<EngineOpened, AppError>>();
    const { service, engine } = setup({ engine: { onOpen: () => opening.promise } });
    const open = service.open(BOOK_A.id);
    await vi.waitFor(() => {
      expect(operations(engine)).toContain('open');
    });

    expect(await returnsPromptly(service.move('next'))).toBe(true);
    opening.resolve(ok({ toc: [], positionRestore: 'start' }));
    unwrap(await open);
    await settled();

    expect(operations(engine)).toStrictEqual(['open']);
  });

  it('本を閉じたあとの移動は、捨てる', async () => {
    const { service, engine } = setup();
    unwrap(await service.open(BOOK_A.id));
    unwrap(await service.close());

    await service.move('next');

    expect(operations(engine)).toStrictEqual(['open', 'close']);
  });

  it('閉じ始めたら、閉じ終わるのを待たずに、移動を捨てる', async () => {
    const closing = deferred<undefined>();
    const { service, engine } = setup({ engine: { onClose: () => closing.promise } });
    unwrap(await service.open(BOOK_A.id));
    const close = service.close();
    await vi.waitFor(() => {
      expect(operations(engine)).toContain('close');
    });

    expect(await returnsPromptly(service.move('next'))).toBe(true);
    closing.resolve(undefined);
    unwrap(await close);

    expect(operations(engine)).toStrictEqual(['open', 'close']);
  });

  it('前の移動が終わっていない間の移動は、種類を問わず、待たずに捨てる。終わったあとは、また動く', async () => {
    const { service, engine } = setup();
    unwrap(await service.open(BOOK_A.id));
    const turning = deferred<undefined>();
    const next = vi.spyOn(engine, 'next').mockImplementationOnce(() => turning.promise);
    const prev = vi.spyOn(engine, 'prev');
    const nextSection = vi.spyOn(engine, 'nextSection');
    const first = service.move('next');

    expect(await returnsPromptly(service.move('next'))).toBe(true);
    expect(await returnsPromptly(service.move('prev'))).toBe(true);
    expect(await returnsPromptly(service.move('nextSection'))).toBe(true);
    expect(next).toHaveBeenCalledTimes(1);
    expect(prev).not.toHaveBeenCalled();
    expect(nextSection).not.toHaveBeenCalled();

    turning.resolve(undefined);
    await first;
    await service.move('prev');

    expect(prev).toHaveBeenCalledTimes(1);
  });

  it('エンジンの操作が失敗したら、ENGINE の失敗を書き込み先に知らせる。呼んだ側へは、例外を返さない', async () => {
    const { service, engine, sinkCalls } = setup();
    unwrap(await service.open(BOOK_A.id));
    sinkCalls.length = 0;
    vi.spyOn(engine, 'next').mockImplementationOnce(() => Promise.reject(new Error('めくれない')));

    await expect(service.move('next')).resolves.toBeUndefined();

    expect(sinkCalls).toStrictEqual([
      { name: 'failed', error: { code: 'ENGINE', detail: 'Error: めくれない' } },
    ]);
  });

  it('エンジンの操作が、結果を返さずに、その場で例外を出しても、同じく失敗の知らせにする', async () => {
    const { service, engine, sinkCalls } = setup();
    unwrap(await service.open(BOOK_A.id));
    sinkCalls.length = 0;
    vi.spyOn(engine, 'nextSection').mockImplementationOnce(() => {
      throw new TypeError('その場で失敗');
    });

    await expect(service.move('nextSection')).resolves.toBeUndefined();

    expect(sinkCalls).toStrictEqual([
      { name: 'failed', error: { code: 'ENGINE', detail: 'TypeError: その場で失敗' } },
    ]);
  });

  it('失敗したあとも、次の移動は動く（動いている印が残らない）', async () => {
    const { service, engine } = setup();
    unwrap(await service.open(BOOK_A.id));
    const next = vi
      .spyOn(engine, 'next')
      .mockImplementationOnce(() => Promise.reject(new Error('x')));

    await service.move('next');
    await service.move('next');

    expect(next).toHaveBeenCalledTimes(2);
  });

  it('別の本を開き直したあとの移動は、動く', async () => {
    const { service, engine } = setup();
    unwrap(await service.open(BOOK_A.id));
    unwrap(await service.open(BOOK_B.id));

    await service.move('prev');

    expect(operations(engine)).toStrictEqual(['open', 'close', 'open', 'prev']);
  });
});

describe('ReaderService.goToHref（M3-11b）', () => {
  const HREF = 'text/ch2.xhtml#sec-2-2';
  const NOT_IN_BOOK: AppError = { code: 'NOT_FOUND', detail: '移動先が、本にない' };

  /** エンジンの `goToHref` へ渡された href を、呼ばれた順に。 */
  const hrefsOf = (engine: FakeEngine): string[] =>
    engine.calls.flatMap((call) => (call.name === 'goToHref' ? [call.href] : []));

  /** 呼んだ側へ、すぐ戻ってくること（前の仕事を待たないこと）を確かめる。 */
  const returnsPromptly = async (pending: Promise<void>): Promise<boolean> =>
    (await Promise.race([pending.then(() => 'returned'), settled().then(() => 'waiting')])) ===
    'returned';

  it('本が開いていれば、渡した href を、エンジンの goToHref へ、そのまま1回渡す', async () => {
    const { service, engine } = setup();
    unwrap(await service.open(BOOK_A.id));

    await service.goToHref(HREF);

    expect(operations(engine)).toStrictEqual(['open', 'goToHref']);
    expect(hrefsOf(engine)).toStrictEqual([HREF]);
  });

  it('本を一度も開いていなければ、何もしない（エンジンも作らない）', async () => {
    const { service, engine, sinkCalls, created } = setup();

    await service.goToHref(HREF);

    expect(created()).toBe(0);
    expect(engine.calls).toStrictEqual([]);
    expect(sinkCalls).toStrictEqual([]);
  });

  it('本を開いている最中の呼び出しは、待たずに捨てる（開き終わったあとにも、動かさない）', async () => {
    const opening = deferred<Result<EngineOpened, AppError>>();
    const { service, engine } = setup({ engine: { onOpen: () => opening.promise } });
    const open = service.open(BOOK_A.id);
    await vi.waitFor(() => {
      expect(operations(engine)).toContain('open');
    });

    expect(await returnsPromptly(service.goToHref(HREF))).toBe(true);
    opening.resolve(ok({ toc: [], positionRestore: 'start' }));
    unwrap(await open);
    await settled();

    expect(hrefsOf(engine)).toStrictEqual([]);
  });

  it('本を閉じたあとは、捨てる', async () => {
    const { service, engine } = setup();
    unwrap(await service.open(BOOK_A.id));
    unwrap(await service.close());

    await service.goToHref(HREF);

    expect(hrefsOf(engine)).toStrictEqual([]);
  });

  it('閉じ始めたら、閉じ終わるのを待たずに、捨てる', async () => {
    const closing = deferred<undefined>();
    const { service, engine } = setup({ engine: { onClose: () => closing.promise } });
    unwrap(await service.open(BOOK_A.id));
    const close = service.close();
    await vi.waitFor(() => {
      expect(operations(engine)).toContain('close');
    });

    expect(await returnsPromptly(service.goToHref(HREF))).toBe(true);
    closing.resolve(undefined);
    unwrap(await close);

    expect(hrefsOf(engine)).toStrictEqual([]);
  });

  it('エンジンが、移動できなかったと返したら、その失敗を、そのまま書き込み先に知らせる。呼んだ側へは、例外を返さない', async () => {
    const { service, engine, sinkCalls } = setup();
    unwrap(await service.open(BOOK_A.id));
    sinkCalls.length = 0;
    vi.spyOn(engine, 'goToHref').mockImplementationOnce(() => Promise.resolve(err(NOT_IN_BOOK)));

    await expect(service.goToHref(HREF)).resolves.toBeUndefined();

    expect(sinkCalls).toStrictEqual([{ name: 'failed', error: NOT_IN_BOOK }]);
  });

  it('エンジンが例外を出したら（拒否も、その場で投げるのも）、ENGINE の失敗にして、書き込み先に知らせる', async () => {
    const { service, engine, sinkCalls } = setup();
    unwrap(await service.open(BOOK_A.id));
    sinkCalls.length = 0;
    vi.spyOn(engine, 'goToHref')
      .mockImplementationOnce(() => Promise.reject(new Error('動かない')))
      .mockImplementationOnce(() => {
        throw new TypeError('その場で失敗');
      });

    await expect(service.goToHref(HREF)).resolves.toBeUndefined();
    await expect(service.goToHref(HREF)).resolves.toBeUndefined();

    expect(sinkCalls).toStrictEqual([
      { name: 'failed', error: { code: 'ENGINE', detail: 'Error: 動かない' } },
      { name: 'failed', error: { code: 'ENGINE', detail: 'TypeError: その場で失敗' } },
    ]);
  });

  it('成功したときは、書き込み先へ何も知らせない', async () => {
    const { service, sinkCalls } = setup();
    unwrap(await service.open(BOOK_A.id));
    sinkCalls.length = 0;

    await service.goToHref(HREF);

    expect(sinkCalls).toStrictEqual([]);
  });

  it('前の goToHref が終わっていなくても、捨てずに、呼んだ順に、エンジンへ渡す（順序は、アダプタの列が守る）', async () => {
    const { service, engine } = setup();
    unwrap(await service.open(BOOK_A.id));
    const arriving = deferred<Result<void, AppError>>();
    vi.spyOn(engine, 'goToHref').mockImplementationOnce((href) => {
      engine.calls.push({ name: 'goToHref', href });
      return arriving.promise;
    });

    const first = service.goToHref('text/ch2.xhtml#sec-2-1');
    const second = service.goToHref(HREF);
    arriving.resolve(ok(undefined));
    await Promise.all([first, second]);

    expect(hrefsOf(engine)).toStrictEqual(['text/ch2.xhtml#sec-2-1', HREF]);
  });

  it('頁めくり（move）が動いている間でも、捨てない（move の動いている印は、使わない）', async () => {
    const { service, engine } = setup();
    unwrap(await service.open(BOOK_A.id));
    const turning = deferred<undefined>();
    vi.spyOn(engine, 'next').mockImplementationOnce(() => turning.promise);
    const move = service.move('next');

    await service.goToHref(HREF);
    turning.resolve(undefined);
    await move;

    expect(hrefsOf(engine)).toStrictEqual([HREF]);
  });

  it('失敗のあとも、次の goToHref は動く', async () => {
    const { service, engine } = setup();
    unwrap(await service.open(BOOK_A.id));
    vi.spyOn(engine, 'goToHref').mockImplementationOnce(() => Promise.reject(new Error('x')));

    await service.goToHref('a');
    await service.goToHref('b');

    expect(hrefsOf(engine)).toStrictEqual(['b']);
  });

  it('別の本を開き直したあとは、動く', async () => {
    const { service, engine } = setup();
    unwrap(await service.open(BOOK_A.id));
    unwrap(await service.open(BOOK_B.id));

    await service.goToHref(HREF);

    expect(operations(engine)).toStrictEqual(['open', 'close', 'open', 'goToHref']);
  });
});
