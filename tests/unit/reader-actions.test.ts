import { describe, expect, it } from 'vitest';
import type {
  OpenedBook,
  ReaderService,
} from '../../src/renderer/application/services/reader-service.ts';
import { createStores } from '../../src/renderer/state/stores.ts';
import { createReaderActions } from '../../src/renderer/ui/reader-actions.ts';
import { err, ok } from '../../src/shared/result.ts';
import type { Result } from '../../src/shared/result.ts';
import type { Book } from '../../src/shared/types/book.ts';
import type { AppError } from '../../src/shared/types/errors.ts';
import type { BookId, IsoDateTime } from '../../src/shared/types/ids.ts';

// 画面をまたぐ操作（詳細設計§11.5。M3-07b-2）：本を開く（画面を切り替え、描画が終わってから開く）と、蔵書へ戻る
// （閉じ終わってから切り替える）。順序と失敗の扱いを確かめる。React も DOM も使わない（単体試験は Node 環境）。
// 描画が終わるのを待つ `flush` は、作り物を渡し、「更新の前後」を記録する。実物の `flushSync` で、読書の窓口が
// 置いた入れ物が、本を開く前に画面にあることは、UI試験（tests/ui/reader-screen.spec.ts）が確かめる。

const BOOK_ID = 'a'.repeat(64) as BookId;

const BOOK: Book = {
  id: BOOK_ID,
  title: '試験の本',
  authors: [],
  language: 'ja',
  pageProgressionDirection: 'default',
  coverPath: null,
  originalFileName: 'book.epub',
  fileSize: 1,
  importedAt: '2026-01-01T00:00:00.000Z' as IsoDateTime,
  lastOpenedAt: null,
};

const OPENED: OpenedBook = {
  book: BOOK,
  toc: [],
  userData: { position: null, bookmarks: [], annotations: [] } as unknown as OpenedBook['userData'],
  unresolvedHighlightIds: [],
  positionRestore: { status: 'start' } as unknown as OpenedBook['positionRestore'],
};

const OPEN_FAILURE: AppError = { code: 'NOT_FOUND', detail: '蔵書にない本' };
const CLOSE_FAILURE: AppError = { code: 'ENGINE', detail: 'Error: 閉じられない' };

/** 約束と、それを、試験が好きなときに解決する関数。 */
function gate(): { promise: Promise<void>; release: () => void } {
  let release: (() => void) | undefined;
  const promise = new Promise<void>((done) => {
    release = done;
  });
  if (release === undefined) throw new Error('約束の解決の関数が作られていない');
  return { promise, release };
}

function setup() {
  const stores = createStores();
  /** 起きたことを、起きた順に。画面が変わったことは、ストアの購読で、記録する。 */
  const log: string[] = [];
  stores.ui.subscribe((state, previous) => {
    if (state.screen !== previous.screen) log.push(`画面:${state.screen}`);
  });
  const failures: AppError[] = [];
  let openResult: Result<OpenedBook, AppError> = ok(OPENED);
  let closeResult: Result<void, AppError> = ok(undefined);
  let closeGate: Promise<void> = Promise.resolve();
  const readerService: Pick<ReaderService, 'open' | 'close'> = {
    open: (bookId) => {
      log.push(`open:${bookId.slice(0, 1)}`);
      return Promise.resolve(openResult);
    },
    close: async () => {
      log.push('close');
      await closeGate;
      return closeResult;
    },
  };
  const actions = createReaderActions({
    stores,
    readerService,
    sink: {
      failed: (error) => {
        failures.push(error);
        log.push('failed');
      },
    },
    flush: (update) => {
      log.push('flush:start');
      update();
      log.push('flush:end');
    },
  });
  return {
    stores,
    actions,
    log,
    failures,
    screen: () => stores.ui.getState().screen,
    failOpen: () => {
      openResult = err(OPEN_FAILURE);
    },
    failClose: () => {
      closeResult = err(CLOSE_FAILURE);
    },
    holdClose: () => {
      const held = gate();
      closeGate = held.promise;
      return held.release;
    },
  };
}

describe('openBook', () => {
  it('flush の中で画面を reader にし、flush が終わってから、窓口の open を呼ぶ', async () => {
    const { actions, log } = setup();

    await actions.openBook(BOOK_ID);

    expect(log).toStrictEqual(['flush:start', '画面:reader', 'flush:end', 'open:a']);
  });

  it('開けたら、窓口の結果をそのまま返す。画面は reader のまま。失敗の通知は出さない', async () => {
    const { actions, failures, screen } = setup();

    const result = await actions.openBook(BOOK_ID);

    expect(result).toStrictEqual(ok(OPENED));
    expect(screen()).toBe('reader');
    expect(failures).toStrictEqual([]);
  });

  it('開けなかったら、失敗をそのまま返し、画面を library に戻し、失敗を通知にする（通知は、戻したあと）', async () => {
    const { actions, failOpen, failures, log, screen } = setup();
    failOpen();

    const result = await actions.openBook(BOOK_ID);

    expect(result).toStrictEqual(err(OPEN_FAILURE));
    expect(screen()).toBe('library');
    expect(failures).toStrictEqual([OPEN_FAILURE]);
    expect(log).toStrictEqual([
      'flush:start',
      '画面:reader',
      'flush:end',
      'open:a',
      '画面:library',
      'failed',
    ]);
  });

  it('すでに reader の画面でも、flush の中で切り替え直す（同じ画面への切り替えは、変化を起こさない）', async () => {
    const { actions, log, stores } = setup();
    stores.ui.getState().showScreen('reader');
    log.length = 0;

    await actions.openBook(BOOK_ID);

    expect(log).toStrictEqual(['flush:start', 'flush:end', 'open:a']);
  });
});

describe('backToLibrary', () => {
  it('窓口の close が終わってから、画面を library にする（閉じている間は、reader のまま）', async () => {
    const { actions, holdClose, log, screen, stores } = setup();
    stores.ui.getState().showScreen('reader');
    log.length = 0;
    const release = holdClose();

    const done = actions.backToLibrary();
    await Promise.resolve();

    expect(log).toStrictEqual(['close']);
    expect(screen()).toBe('reader');

    release();
    await done;

    expect(log).toStrictEqual(['close', '画面:library']);
    expect(screen()).toBe('library');
  });

  it('閉じるのに失敗しても、失敗を通知にして、画面を library にする（通知は、戻す前）', async () => {
    const { actions, failClose, failures, log, screen, stores } = setup();
    stores.ui.getState().showScreen('reader');
    log.length = 0;
    failClose();

    await actions.backToLibrary();

    expect(failures).toStrictEqual([CLOSE_FAILURE]);
    expect(screen()).toBe('library');
    expect(log).toStrictEqual(['close', 'failed', '画面:library']);
  });

  it('閉じるのに成功したら、失敗の通知は出さない', async () => {
    const { actions, failures, stores } = setup();
    stores.ui.getState().showScreen('reader');

    await actions.backToLibrary();

    expect(failures).toStrictEqual([]);
  });
});
