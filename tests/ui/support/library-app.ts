import { expect, type Locator, type Page } from '@playwright/test';
import type { FilePort } from '../../../src/renderer/application/ports/file-port.ts';
import type { Ports } from '../../../src/renderer/application/ports/ports.ts';
import type { ReaderEngine } from '../../../src/renderer/application/ports/reader-engine.ts';
import type { LibraryStatus } from '../../../src/renderer/state/library-store.ts';
import type { Screen } from '../../../src/renderer/state/ui-store.ts';
import type { MountedApp } from '../../../src/renderer/ui/app.tsx';
import { DEFAULT_SETTINGS, SCHEMA_VERSION } from '../../../src/shared/constants.ts';
import type { Book } from '../../../src/shared/types/book.ts';
import type { AppError, AppErrorCode } from '../../../src/shared/types/errors.ts';
import type { BookId, Cfi, IsoDateTime } from '../../../src/shared/types/ids.ts';
import type { ImportOutcome, ImportRejectReason } from '../../../src/shared/types/import.ts';
import type { Settings, Theme } from '../../../src/shared/types/settings.ts';
import { APP_UNDER_TEST } from './reader-app.ts';

// 蔵書の画面（S-01）の UI 試験の足場（テスト計画書§5.33・§5.34。M3-03b・M3-03c）。
// 読書の画面の足場（reader-app.ts）と同じく、Vite の開発サーバーが配るアプリ（`mountApp`）を、ページの中で import() して
// 動かす。本の中身は使わない（読み込みだけを見る）ので、合成EPUBは取らず、メモリ用の保存先に、書誌だけの本を入れる。
//
// あえてやらなかったこと：
// - `bootReaderApp`（reader-app.ts）に、複数冊の蔵書や読み込みの失敗を足すこと。あちらは、1冊の合成EPUBで本文を読む試験の
//   ための足場で、引数が増えるほど、読書の試験の読みにくさが増える。
// - メモリ用のポートの種（`MemorySeed`）に、読み込みの失敗を足すこと。製品のコードに、試験のためだけの設定が増える。
//   失敗は、この足場が、ページの中で `loadLibrary` を包んで作る。
// - 表紙の画像を、本物の EPUB から取り出すこと。表紙の見た目の試験に要るのは、「画像が出る」と「画像が壊れている」の
//   2 つだけ。色だけの SVG と、画像として読めないバイト列を、メモリ用の保存先の種（`cover`）に直接入れる。
//
// 取り込みの入口の試験（M3-04b1。テスト計画書§5.37）のために、足したもの：
// - ファイル選択（`pickEpubs`）の結果（取り消し・選ぶ本の番号）と保留、`importBooks` の 1 回ごとの保留と失敗を、ページの中で
//   決める仕掛け。メモリ用のポート（製品のコード）に、試験のためだけの仕組みを足さず、この足場が、ページの中で包む。
// - 取り込める本（`importable`）。蔵書の本の続きの番号で、`pickEpubs` が返す識別子（token）に結びつけ、メモリ用の保存先の
//   種（`imports`）に入れる。
//
// 取り込み結果（D-01）の試験（M3-04b2。テスト計画書§5.38）のために、足したもの：
// - 取り込める本のほかの結果（すでにある本、取り込めない本と理由。`importOutcomes`）。`importable` の続きの番号（添字）で、
//   同じ `imports` に入れる。`setPick` の番号は、`importable`、`importOutcomes` の順に、続けて数える。
// - D-01 の部品（`importResult*`）と、行の中の部品（`resultRowParts`）。
//
// 本を開く試験（M3-03d。テスト計画書§5.39）のために、足したもの：
// - 偽エンジン（`FakeEngine`。空の `<div>` を要素にする）を、メモリ用のポートに渡すこと（`createEngine`）。カードを押すと、
//   読書の窓口が、エンジンを作って、本を開く。本文は描かない（本の中身は空）。`open` の失敗（`openFailure`）は、偽エンジンの
//   `onOpen` で作る。
// - 時計（`Ports.clock`）の日時（`now`・`setNow`）。最終閲覧日時を、決めた日時で確かめる。
// - 保存先の `markOpened` の失敗（`failMarkOpened`）と、渡された本の ID・日時の記録（`markOpenedAsked`）。`bookUrl` を
//   問い合わせた本の ID の記録（`bookUrlAsked`。開いた本を確かめる）。偽エンジンの `open` が呼ばれた回数（`engineOpenCalls`）。
// あえてやらなかったこと：
// - 本物のエンジン（foliate-js）と合成EPUBで開くこと。本文の表示は、読書の画面の試験（reader-*.spec.ts）が確かめる。ここで
//   確かめるのは、蔵書のカードと、読書の画面の切り替え・並びの更新で、本文は要らない。

/** Vite の root（src/renderer）から見た、アプリの部品の場所。 */
const APP_URL = '/ui/app.tsx';
const THEME_URL = '/ui/theme.ts';
const MEMORY_URL = '/adapters/memory/memory-ports.ts';
const FAKE_ENGINE_URL = '/adapters/fake-engine/fake-engine.ts';

/** 表紙の種類。`image`：色だけの SVG（画像として読める）。`broken`：画像として読めない中身（表紙のパスはあるが、表示に失敗する）。 */
export type LibraryCoverKind = 'image' | 'broken';

/** 蔵書に入れる本（書誌と、読書位置の進捗）。 */
export interface LibraryBookSpec {
  title: string;
  authors: string[];
  /** 読書位置の進捗（0〜1）。`null` は、読書位置なし（まだ読み始めていない）。 */
  progress: number | null;
  /** 取り込んだ日時。省略すると、2026-01-01T00:00:00.000Z。 */
  importedAt?: string;
  /** 最後に開いた日時。省略すると `null`（未読）。 */
  lastOpenedAt?: string | null;
  /** 表紙。省略すると、表紙なし（`coverPath` が `null`）。 */
  cover?: LibraryCoverKind;
}

/** 取り込める本でない結果。`duplicate`：蔵書の本（`ofBook`。`books` の添字）と同じ本。`rejected`：取り込めない（理由つき）。 */
export type LibraryImportOutcomeSpec =
  | { status: 'duplicate'; fileName: string; ofBook: number }
  | { status: 'rejected'; fileName: string; reason: ImportRejectReason };

export interface LibraryBootOptions {
  /** 蔵書に入れる本（入れた順）。 */
  books: LibraryBookSpec[];
  /** 起動時の `loadLibrary` を、この失敗にする。省略すると、読み込める。 */
  libraryFailure?: AppError;
  /** 設定のテーマ。省略すると `light`。 */
  theme?: Theme;
  /** `true` なら、起動時の `loadLibrary` を、`releaseLibraryLoad` が呼ばれるまで、保留にする（読み込み中の画面を見るため）。 */
  holdLibraryLoad?: boolean;
  /**
   * ファイル選択で選べる本（取り込める本）。`setPick` の番号は、これの添字（0 から）。取り込むと、蔵書に入る。
   * 蔵書の本（`books`）の続きの番号が付く。表紙は付かない。
   */
  importable?: LibraryBookSpec[];
  /**
   * ファイル選択で選べる、取り込める本でない結果（M3-04b2）。`setPick` の番号は、`importable` の続き
   * （`importable.length` から）。取り込んでも、蔵書は変わらない。
   */
  importOutcomes?: LibraryImportOutcomeSpec[];
  /** 時計（`Ports.clock`）が返す日時（M3-03d）。省略すると、現在の日時。ページの中で、あとから変える `setNow` も。 */
  now?: string;
  /** 偽エンジンの `open` を、この失敗にする（M3-03d）。省略すると、開ける。ページの中で、あとから変える `setOpenFailure` も。 */
  openFailure?: AppError;
}

/** ファイル選択のダイアログ（`pickEpubs`）が返す結果。`cancel`：取り消し。`sources`：選んだ、取り込める本の番号（`importable` の添字）。 */
export type PickResult = { kind: 'cancel' } | { kind: 'sources'; indices: number[] };

/** `window` まで届いた、矢印キーと Home の keydown 1 回分（アプリの処理のあとの様子）。 */
export interface KeydownRecord {
  key: string;
  /** 押していた修飾キー（`Control`・`Alt`・`Shift`・`Meta`）。なければ空。 */
  modifiers: string[];
  /** アプリが、ブラウザの既定の動き（一覧のスクロール、`Cmd+O` の取り込みなど）を止めていたか。 */
  defaultPrevented: boolean;
}

/** ページの中に置く、試験用のアプリ。 */
export interface LibraryAppHandle {
  mounted: MountedApp;
  /** これ以降の `loadLibrary` を、この失敗にする。`null` で、読み込めるようにする。 */
  setLibraryFailure: (failure: AppError | null) => void;
  /** ページを開いてから、`loadLibrary` が呼ばれた回数。 */
  loadLibraryCalls: () => number;
  /** 保留にした `loadLibrary` を、進める。保留にしていなければ、何もしない。 */
  releaseLibraryLoad: () => void;
  /** 保存先の `coverUrl` に、表紙の URL を問い合わせた本の番号（問い合わせた順。同じ本を何度も問い合わせることがある）。 */
  coverUrlAsked: () => string[];
  /** 矢印キーと Home の keydown の記録（押した順）。 */
  keydowns: KeydownRecord[];
  /** 以降の `pickEpubs`（ファイル選択のダイアログ）の結果を決める。初めは、取り消し。 */
  setPick: (result: PickResult) => void;
  /** `true` なら、以降の `pickEpubs` を、`releasePick` が呼ばれるまで保留にする（ダイアログを開いている間）。`false` で、保留の分も、すべて進める。 */
  holdPick: (hold: boolean) => void;
  /** 保留にした `pickEpubs` を、先頭から 1 つ進める。保留がまだなければ（呼ばれる前なら）、1 回分を取っておき、呼ばれたとき、止めずに通す。 */
  releasePick: () => void;
  /** `pickEpubs` が呼ばれた回数（保留の間も数える）。 */
  pickCalls: () => number;
  /** `true` なら、以降の `importBooks` を、1 回ごとに、`releaseImport` が呼ばれるまで保留にする。`false` で、保留の分も、すべて進める。 */
  holdImports: (hold: boolean) => void;
  /** 保留にした `importBooks` を、先頭から 1 つ進める。保留がまだなければ（呼ばれる前なら）、1 回分を取っておき、呼ばれたとき、止めずに通す。 */
  releaseImport: () => void;
  /** `importBooks` が呼ばれた回数（保留の間も数える）。 */
  importCalls: () => number;
  /** `call` 回目（1 から数える）の `importBooks` を、この失敗にする。`null` で、どれも失敗にしない。 */
  failImportAt: (call: number | null, error: AppError) => void;
  /**
   * 画面の［取り込む］・`Cmd+O` を通さずに、窓口（`LibraryService.import`）へ、取り込める本（`importable` の添字）を渡して、
   * 取り込みを始める。ドロップ（M3-04b3）で始まる取り込みと同じ入口。結果は待たない（状態は、ストアと進行表示で見る）。
   */
  importThroughService: (indices: number[]) => void;
  /** 以降の `Ports.clock` が返す日時を替える（M3-03d）。 */
  setNow: (at: string) => void;
  /** 以降の偽エンジンの `open` を、この失敗にする（M3-03d）。`null` で、開けるようにする。 */
  setOpenFailure: (failure: AppError | null) => void;
  /** 偽エンジンの `open` が呼ばれた回数（M3-03d）。 */
  engineOpenCalls: () => number;
  /** 以降の保存先の `markOpened` を、この失敗にする（M3-03d）。`null` で、記録できるようにする。 */
  failMarkOpened: (error: AppError | null) => void;
  /** 保存先の `markOpened` に渡された、本の ID と日時（呼ばれた順。M3-03d）。 */
  markOpenedAsked: () => { bookId: string; at: string }[];
  /** 保存先に `bookUrl` を問い合わせた、本の ID（問い合わせた順。本を開くたびに 1 回。M3-03d）。 */
  bookUrlAsked: () => string[];
}

declare global {
  interface Window {
    libraryApp: LibraryAppHandle;
  }
}

interface InstallArguments {
  books: LibraryBookSpec[];
  importable: LibraryBookSpec[];
  importOutcomes: LibraryImportOutcomeSpec[];
  failure: AppError | null;
  holdLoad: boolean;
  settings: Settings;
  schemaVersion: number;
  now: string | null;
  openFailure: AppError | null;
  appUrl: string;
  themeUrl: string;
  memoryUrl: string;
  fakeEngineUrl: string;
  containerTestId: string;
}

/**
 * アプリを読み込み、画面いっぱいの入れ物に描く。`page.evaluate` に渡して、ブラウザの中で動かすので、外側の変数は
 * 使えない（引数だけ）。本の番号は、通し番号を、16進 64 文字にそろえて作る（取り込みの本の番号と同じ形）。
 */
async function installLibraryApp(args: InstallArguments): Promise<void> {
  const app = (await import(args.appUrl)) as typeof import('../../../src/renderer/ui/app.tsx');
  const theme = (await import(args.themeUrl)) as typeof import('../../../src/renderer/ui/theme.ts');
  const memory = (await import(
    args.memoryUrl
  )) as typeof import('../../../src/renderer/adapters/memory/memory-ports.ts');
  const fakeEngine = (await import(
    args.fakeEngineUrl
  )) as typeof import('../../../src/renderer/adapters/fake-engine/fake-engine.ts');

  // 色だけの SVG。本ごとに色を変える（番号の剰余）。文字は入れない（フォントに左右されない）
  const coverColors = ['#3465A4', '#C4A000', '#4E9A06', '#75507B', '#CC0000'];
  const coverOf = (
    kind: LibraryCoverKind,
    index: number,
  ): { bytes: Uint8Array<ArrayBuffer>; mediaType: string } => {
    if (kind === 'broken') return { bytes: new Uint8Array([1, 2, 3, 4]), mediaType: 'image/png' };
    const color = coverColors[index % coverColors.length] ?? '#3465A4';
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300" viewBox="0 0 200 300">' +
      `<rect width="200" height="300" fill="${color}"/>` +
      '<rect x="30" y="40" width="140" height="24" fill="#FFFFFF"/>' +
      '<rect x="30" y="76" width="90" height="12" fill="#FFFFFF"/>' +
      '</svg>';
    return { bytes: new TextEncoder().encode(svg), mediaType: 'image/svg+xml' };
  };

  const idOf = (index: number): BookId => index.toString(16).padStart(64, '0') as BookId;
  const bookOf = (spec: LibraryBookSpec, index: number): Book => ({
    id: idOf(index),
    title: spec.title,
    authors: spec.authors,
    language: 'ja',
    pageProgressionDirection: 'default',
    coverPath: spec.cover === undefined ? null : `cover-${String(index)}`,
    originalFileName: `${String(index)}.epub`,
    fileSize: 1,
    importedAt: (spec.importedAt ?? '2026-01-01T00:00:00.000Z') as IsoDateTime,
    lastOpenedAt: (spec.lastOpenedAt ?? null) as IsoDateTime | null,
  });

  // 取り込める本。番号は、蔵書の本の続き（蔵書の本の番号と重ならない）。識別子（token）は、取り込める本の添字を 16 進 32 文字にそろえる
  const tokenOf = (index: number): string => index.toString(16).padStart(32, '0');
  const imports: Record<string, ImportOutcome> = {};
  for (const [index, spec] of args.importable.entries()) {
    const book = bookOf(spec, args.books.length + index);
    imports[tokenOf(index)] = { status: 'imported', book, fileName: book.originalFileName };
  }
  for (const [offset, spec] of args.importOutcomes.entries()) {
    imports[tokenOf(args.importable.length + offset)] =
      spec.status === 'duplicate'
        ? { status: 'duplicate', bookId: idOf(spec.ofBook), fileName: spec.fileName }
        : { status: 'rejected', reason: spec.reason, fileName: spec.fileName };
  }

  // 偽エンジン。要素は、空の `<div>`（本文は描かない）。`open` は、1 回ごとに数え、`openFailure` のとき、その失敗にする
  type EngineOpenResult = Awaited<ReturnType<ReaderEngine['open']>>;
  let openFailure = args.openFailure;
  let engineOpenCalls = 0;
  const createEngine = (): ReaderEngine =>
    new fakeEngine.FakeEngine({
      element: document.createElement('div'),
      onOpen: () => {
        engineOpenCalls += 1;
        const result: EngineOpenResult =
          openFailure === null
            ? { ok: true, value: { toc: [], positionRestore: 'start' } }
            : { ok: false, error: openFailure };
        return Promise.resolve(result);
      },
    });

  const memoryPorts = memory.createMemoryPorts({
    createEngine,
    books: args.books.map((spec, index) => {
      const id = idOf(index);
      const book = bookOf(spec, index);
      const cover = spec.cover === undefined ? {} : { cover: coverOf(spec.cover, index) };
      return spec.progress === null
        ? { book, ...cover }
        : {
            book,
            ...cover,
            userData: {
              schemaVersion: args.schemaVersion,
              bookId: id,
              position: {
                cfi: 'epubcfi(/6/8!/4/2/1:0)' as Cfi,
                progress: spec.progress,
                chapterTitle: null,
                updatedAt: '2026-01-02T00:00:00.000Z' as IsoDateTime,
              },
              bookmarks: [],
              highlights: [],
            },
          };
    }),
    imports,
  });

  let failure = args.failure;
  let loadLibraryCalls = 0;
  let currentNow = args.now;
  let markOpenedFailure: AppError | null = null;
  const markOpenedAsked: { bookId: string; at: string }[] = [];
  const bookUrlAsked: string[] = [];
  const coverUrlAsked: string[] = [];
  const keydowns: KeydownRecord[] = [];
  // 保留の門。保留にしているあいだ、通ろうとする呼び出しは、`release` が呼ばれるまで待つ（`release` が、先頭から 1 つずつ進める）。
  // 通ろうとする前に `release` が呼ばれても、1 回分を取っておく：試験が、保留に入ったのを見るより先に進めても、取りこぼさない
  const createGate = (): {
    hold: (next: boolean) => void;
    pass: () => Promise<void>;
    release: () => void;
  } => {
    let held = false;
    let permits = 0;
    const waiters: (() => void)[] = [];
    return {
      hold: (next) => {
        held = next;
        if (!next) {
          permits = 0;
          for (const waiter of waiters.splice(0)) waiter();
        }
      },
      pass: async () => {
        if (!held) return;
        if (permits > 0) {
          permits -= 1;
          return;
        }
        await new Promise<void>((resolve) => {
          waiters.push(resolve);
        });
      },
      release: () => {
        const waiter = waiters.shift();
        if (waiter === undefined) permits += 1;
        else waiter();
      },
    };
  };
  // ファイル選択と、取り込みの、保留・結果・失敗
  let pickResult: PickResult = { kind: 'cancel' };
  const pickGate = createGate();
  let pickCalls = 0;
  const importGate = createGate();
  let importCalls = 0;
  let importFailure: { call: number; error: AppError } | null = null;
  let release: () => void = () => undefined;
  const hold = args.holdLoad
    ? new Promise<void>((resolve) => {
        release = resolve;
      })
    : null;
  const file: FilePort = {
    ...memoryPorts.file,
    pickEpubs: async () => {
      pickCalls += 1;
      await pickGate.pass();
      const result: Awaited<ReturnType<FilePort['pickEpubs']>> =
        pickResult.kind === 'cancel'
          ? { ok: false, error: { code: 'CANCELLED' } }
          : {
              ok: true,
              value: pickResult.indices.map((index) => ({
                kind: 'token' as const,
                token: tokenOf(index),
              })),
            };
      return result;
    },
  };
  const ports: Ports = {
    ...memoryPorts,
    clock: () => (currentNow === null ? memoryPorts.clock() : (currentNow as IsoDateTime)),
    file,
    storage: {
      ...memoryPorts.storage,
      markOpened: (bookId, at) => {
        markOpenedAsked.push({ bookId, at });
        if (markOpenedFailure === null) return memoryPorts.storage.markOpened(bookId, at);
        const failed: Awaited<ReturnType<typeof memoryPorts.storage.markOpened>> = {
          ok: false,
          error: markOpenedFailure,
        };
        return Promise.resolve(failed);
      },
      bookUrl: (bookId) => {
        bookUrlAsked.push(bookId);
        return memoryPorts.storage.bookUrl(bookId);
      },
      importBooks: async (sources) => {
        importCalls += 1;
        const call = importCalls;
        await importGate.pass();
        if (importFailure?.call === call) {
          const failed: Awaited<ReturnType<typeof memoryPorts.storage.importBooks>> = {
            ok: false,
            error: importFailure.error,
          };
          return failed;
        }
        return memoryPorts.storage.importBooks(sources);
      },
      loadLibrary: () => {
        loadLibraryCalls += 1;
        const result =
          failure === null
            ? memoryPorts.storage.loadLibrary()
            : Promise.resolve<Awaited<ReturnType<typeof memoryPorts.storage.loadLibrary>>>({
                ok: false,
                error: failure,
              });
        // 保留は、起動時の 1 回目だけ（再試行は、すぐ進める）
        return hold !== null && loadLibraryCalls === 1 ? hold.then(() => result) : result;
      },
      coverUrl: (bookId) => {
        coverUrlAsked.push(bookId);
        return memoryPorts.storage.coverUrl(bookId);
      },
    },
  };

  // 画面の一番外（window、バブリングの最後）で、矢印キーと Home が、アプリの処理のあと、どうなったかを記録する。
  // アプリの処理は、React が、入れ物（container）で受けるので、window は、それより後に呼ばれる
  window.addEventListener('keydown', (event) => {
    if (!event.key.startsWith('Arrow') && event.key !== 'Home') return;
    keydowns.push({
      key: event.key,
      modifiers: [
        ...(event.ctrlKey ? ['Control'] : []),
        ...(event.altKey ? ['Alt'] : []),
        ...(event.shiftKey ? ['Shift'] : []),
        ...(event.metaKey ? ['Meta'] : []),
      ],
      defaultPrevented: event.defaultPrevented,
    });
  });

  // main.tsx のアプリ（仮の表示）も、同じページにある。その上に、画面いっぱいに重ねる
  const container = document.createElement('div');
  container.dataset.testid = args.containerTestId;
  container.style.position = 'fixed';
  container.style.inset = '0';
  container.style.zIndex = '10';
  document.body.append(container);
  // 本体のアプリの蔵書の画面にも、操作できる部品（［取り込む］）がある。DOM の順では、そちらが先なので、`Tab` が、試験用のアプリに
  // 届かなくなる。重なっていて見えないその部分を、`inert`（フォーカスも、読み上げも受けない）にする（テスト計画書§5.37）
  document.getElementById('root')?.setAttribute('inert', '');

  const mounted = app.mountApp(container, {
    ports,
    settings: args.settings,
    root: document.documentElement,
    appearance: window.matchMedia(theme.DARK_APPEARANCE_QUERY),
  });
  window.libraryApp = {
    mounted,
    setLibraryFailure: (next) => {
      failure = next;
    },
    loadLibraryCalls: () => loadLibraryCalls,
    releaseLibraryLoad: () => {
      release();
    },
    coverUrlAsked: () => coverUrlAsked,
    keydowns,
    setPick: (result) => {
      pickResult = result;
    },
    holdPick: (hold) => {
      pickGate.hold(hold);
    },
    releasePick: () => {
      pickGate.release();
    },
    pickCalls: () => pickCalls,
    holdImports: (hold) => {
      importGate.hold(hold);
    },
    releaseImport: () => {
      importGate.release();
    },
    importCalls: () => importCalls,
    failImportAt: (call, error) => {
      importFailure = call === null ? null : { call, error };
    },
    importThroughService: (indices) => {
      // 結果は読まない：取り込みの状態と失敗は、`LibrarySink` が、ストアに入れる（画面と同じ）
      void mounted.libraryService.import(
        indices.map((index) => ({ kind: 'token' as const, token: tokenOf(index) })),
      );
    },
    setNow: (at) => {
      currentNow = at;
    },
    setOpenFailure: (next) => {
      openFailure = next;
    },
    engineOpenCalls: () => engineOpenCalls,
    failMarkOpened: (error) => {
      markOpenedFailure = error;
    },
    markOpenedAsked: () => markOpenedAsked,
    bookUrlAsked: () => bookUrlAsked,
  };
}

/** ページを開き直し、蔵書を入れたアプリを、入れ物に描く。最初の描画まで待つ。 */
export async function bootLibraryApp(page: Page, options: LibraryBootOptions): Promise<void> {
  await page.goto('/');
  const settings: Settings = { ...DEFAULT_SETTINGS, theme: options.theme ?? 'light' };
  await page.evaluate(installLibraryApp, {
    books: options.books,
    importable: options.importable ?? [],
    importOutcomes: options.importOutcomes ?? [],
    failure: options.libraryFailure ?? null,
    holdLoad: options.holdLibraryLoad ?? false,
    settings,
    schemaVersion: SCHEMA_VERSION,
    now: options.now ?? null,
    openFailure: options.openFailure ?? null,
    appUrl: APP_URL,
    themeUrl: THEME_URL,
    memoryUrl: MEMORY_URL,
    fakeEngineUrl: FAKE_ENGINE_URL,
    containerTestId: APP_UNDER_TEST,
  });
  // `createRoot().render()` は、すぐには描かない。最初の描画（蔵書の画面）を待ってから、試験を始める
  await page.getByTestId(APP_UNDER_TEST).getByTestId('library-screen').waitFor();
}

/** 本の番号（通し番号 → 16 進 64 文字）。画面のカードの `data-book-id`。 */
export function libraryBookId(index: number): string {
  return index.toString(16).padStart(64, '0');
}

/** 蔵書の画面の部品（UI設計書§7）。試験のアプリの入れ物の中から探す（ページには、`main.tsx` のアプリも残る）。 */
export interface LibraryLocators {
  screen: Locator;
  /** 本の番号（`libraryBookId` の通し番号）で、カードを 1 枚選ぶ。 */
  cardOfBook: (index: number) => Locator;
  toolbar: Locator;
  /** ツールバーの［取り込む］。 */
  importButton: Locator;
  /** 取り込み中の進行表示（「3冊中2冊目」）。取り込み中でなければ、ない。 */
  importProgress: Locator;
  grid: Locator;
  cards: Locator;
  loading: Locator;
  /** 0 冊の案内の入れ物（案内の文と、［取り込む］が入る）。 */
  empty: Locator;
  /** 0 冊の案内の文。 */
  emptyMessage: Locator;
  /** 0 冊の案内の［取り込む］。 */
  emptyImportButton: Locator;
  error: Locator;
  errorGuidance: Locator;
  retry: Locator;
  /** D-01 取り込み結果のダイアログ（M3-04b2）。結果がないときは、ない。 */
  importResult: Locator;
  importResultTitle: Locator;
  /** 行の並び。 */
  importResultList: Locator;
  importResultRows: Locator;
  importResultClose: Locator;
}

export function libraryLocators(page: Page): LibraryLocators {
  const root = page.getByTestId(APP_UNDER_TEST);
  return {
    screen: root.getByTestId('library-screen'),
    toolbar: root.getByTestId('library-toolbar'),
    importButton: root.getByTestId('import-button'),
    importProgress: root.getByTestId('import-progress'),
    grid: root.getByTestId('library-grid'),
    cardOfBook: (index) =>
      root.locator(`[data-testid="book-card"][data-book-id="${libraryBookId(index)}"]`),
    cards: root.getByTestId('book-card'),
    loading: root.getByTestId('library-loading'),
    empty: root.getByTestId('library-empty'),
    emptyMessage: root.getByTestId('library-empty-message'),
    emptyImportButton: root.getByTestId('library-empty-import-button'),
    error: root.getByTestId('library-error'),
    errorGuidance: root.getByTestId('library-error-guidance'),
    retry: root.getByTestId('library-retry'),
    importResult: root.getByTestId('import-result'),
    importResultTitle: root.getByTestId('import-result-title'),
    importResultList: root.getByTestId('import-result-list'),
    importResultRows: root.getByTestId('import-result-row'),
    importResultClose: root.getByTestId('import-result-close'),
  };
}

/** D-01 の 1 行の中の部品（UI設計書§7）。 */
export interface ResultRowParts {
  /** ファイル名。 */
  name: Locator;
  /** 結果の文言（「追加しました」など）。 */
  status: Locator;
}

export function resultRowParts(row: Locator): ResultRowParts {
  return {
    name: row.getByTestId('import-result-name'),
    status: row.getByTestId('import-result-status'),
  };
}

/** カードの中の部品（UI設計書§7）。 */
export interface CardParts {
  /** 表紙の箱（表紙の画像か、代替表紙が入る）。 */
  box: Locator;
  cover: Locator;
  altCover: Locator;
  title: Locator;
  authors: Locator;
  progress: Locator;
  progressBar: Locator;
  progressFill: Locator;
}

export function cardParts(card: Locator): CardParts {
  return {
    box: card.getByTestId('book-card-cover-box'),
    cover: card.getByTestId('book-card-cover'),
    altCover: card.getByTestId('book-card-alt-cover'),
    title: card.getByTestId('book-card-title'),
    authors: card.getByTestId('book-card-authors'),
    progress: card.getByTestId('book-card-progress'),
    progressBar: card.getByTestId('book-card-progress-bar'),
    progressFill: card.getByTestId('book-card-progress-fill'),
  };
}

/** ストアに入った、蔵書の読み込みの結果。ページの外へ渡せるように、値だけにしてある。 */
export interface LibrarySnapshot {
  status: LibraryStatus;
  /** 失敗のとき、その種類。 */
  errorCode: AppErrorCode | null;
  /** ストアの `books` の順。 */
  titles: string[];
  /** 進捗のある本の、題名と進捗（`books` の順）。 */
  progress: [string, number][];
}

export function librarySnapshot(page: Page): Promise<LibrarySnapshot> {
  return page.evaluate(() => {
    const state = window.libraryApp.mounted.stores.library.getState();
    return {
      status: state.status,
      errorCode: state.error?.code ?? null,
      titles: state.books.map((book) => book.title),
      progress: state.books.flatMap((book): [string, number][] => {
        const value = state.progress.get(book.id);
        return value === undefined ? [] : [[book.title, value]];
      }),
    };
  });
}

/** 保留にしていた、起動時の `loadLibrary` を進める（`holdLibraryLoad` で起動したとき）。 */
export function releaseLibraryLoad(page: Page): Promise<void> {
  return page.evaluate(() => {
    window.libraryApp.releaseLibraryLoad();
  });
}

/** 以降の `loadLibrary` を、この失敗にする（`null` で、読み込めるようにする）。 */
export function setLibraryFailure(page: Page, failure: AppError | null): Promise<void> {
  return page.evaluate((next) => {
    window.libraryApp.setLibraryFailure(next);
  }, failure);
}

/** 窓口の `load()` を、もう一度呼ぶ（［再試行］の操作が呼ぶもの）。読み込めたか（成功か）を返す。 */
export function reloadLibrary(page: Page): Promise<boolean> {
  return page.evaluate(async () => (await window.libraryApp.mounted.libraryService.load()).ok);
}

/** ページを開いてから、`loadLibrary` が呼ばれた回数。 */
export function libraryLoadCalls(page: Page): Promise<number> {
  return page.evaluate(() => window.libraryApp.loadLibraryCalls());
}

/** 保存先に、表紙の URL を問い合わせた本の番号（`data-book-id` と同じ形。同じ本は 1 回にまとめ、並べ替えてある）。 */
export function coverUrlAskedBookIds(page: Page): Promise<string[]> {
  return page.evaluate(() => [...new Set(window.libraryApp.coverUrlAsked())].sort());
}

/** 矢印キーと Home の keydown の記録（押した順）。 */
export function recordedKeydowns(page: Page): Promise<KeydownRecord[]> {
  return page.evaluate(() => window.libraryApp.keydowns);
}

/** 以降の `pickEpubs`（ファイル選択のダイアログ）の結果を決める。 */
export function setPick(page: Page, result: PickResult): Promise<void> {
  return page.evaluate((next) => {
    window.libraryApp.setPick(next);
  }, result);
}

/** `true` なら、以降の `pickEpubs` を保留にする（ダイアログを開いている間を作る）。 */
export function holdPick(page: Page, hold: boolean): Promise<void> {
  return page.evaluate((next) => {
    window.libraryApp.holdPick(next);
  }, hold);
}

/** 保留にした `pickEpubs` を、1 つ進める（ダイアログを閉じる）。呼ばれる前でも、1 回分を取っておく。 */
export function releasePick(page: Page): Promise<void> {
  return page.evaluate(() => {
    window.libraryApp.releasePick();
  });
}

/** ページを開いてから、ファイル選択のダイアログを開いた（`pickEpubs` が呼ばれた）回数。 */
export function pickCalls(page: Page): Promise<number> {
  return page.evaluate(() => window.libraryApp.pickCalls());
}

/** 画面の中の、要素の位置と大きさ（CSS の px）。 */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 要素の位置と大きさ。画面にない（表示されていない）要素は、位置が取れないので、失敗にする。 */
export async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('要素が、画面にない（位置が取れない）');
  return box;
}

export const centerX = (box: Box): number => box.x + box.width / 2;
export const centerY = (box: Box): number => box.y + box.height / 2;

/**
 * ボタンを押して、ファイル選択を開いた回数が `expected` になるまで、押し直す。前の操作（ダイアログを開いている間）が
 * 終わるまで、押しても、開かない（続けての押下は、1 回にまとめる）ので、「また開ける」を、状態で待つ。
 */
export async function pressUntilPicked(
  page: Page,
  button: Locator,
  expected: number,
): Promise<void> {
  await expect
    .poll(
      async () => {
        await button.click();
        return pickCalls(page);
      },
      { message: `［取り込む］を押して、ファイル選択を開いた回数が ${String(expected)} になる` },
    )
    .toBe(expected);
}

/** `true` なら、以降の `importBooks` を、1 回ごとに保留にする。 */
export function holdImports(page: Page, hold: boolean): Promise<void> {
  return page.evaluate((next) => {
    window.libraryApp.holdImports(next);
  }, hold);
}

/** 保留にした `importBooks` を、1 つ進める。 */
export function releaseImport(page: Page): Promise<void> {
  return page.evaluate(() => {
    window.libraryApp.releaseImport();
  });
}

/** ページを開いてから、`importBooks` が呼ばれた回数（1 冊ずつ呼ぶので、取り込んだ冊数と同じ）。 */
export function importCalls(page: Page): Promise<number> {
  return page.evaluate(() => window.libraryApp.importCalls());
}

/** `call` 回目（1 から数える）の `importBooks` を、この失敗にする。 */
export function failImportAt(page: Page, call: number, error: AppError): Promise<void> {
  return page.evaluate(
    ([at, failure]) => {
      window.libraryApp.failImportAt(at, failure);
    },
    [call, error] as const,
  );
}

/** 画面の［取り込む］を通さずに、取り込める本（`importable` の添字）の取り込みを始める。結果は待たない。 */
export function importOutsideScreen(page: Page, ...indices: number[]): Promise<void> {
  return page.evaluate((next) => {
    window.libraryApp.importThroughService(next);
  }, indices);
}

/**
 * 蔵書から、本を 1 冊、取り除く（番号は、`libraryBookId` の番号）。蔵書の状態（`libraryStore`）を、読み直した結果と同じ形で入れ替える：
 * 画面の外から蔵書が変わったときの、画面の動きを確かめるため。製品のコードは、通さない。
 */
export function removeBookFromStore(page: Page, bookIndex: number): Promise<void> {
  return page.evaluate((id) => {
    const state = window.libraryApp.mounted.stores.library.getState();
    state.finishLoading(
      state.books.filter((book) => book.id !== id),
      state.progress,
    );
  }, libraryBookId(bookIndex));
}

/** `stubDismissImportResult` が返す、差し替えの操作盤。 */
export interface DismissStub {
  /** 差し替えてから、結果を消す操作（`dismissImportResult`）が呼ばれた回数。 */
  calls(): Promise<number>;
  /** もとの操作に戻す。 */
  restore(): Promise<void>;
}

/**
 * 結果（D-01）を消す操作（`libraryStore.dismissImportResult`）を、何もしない（呼ばれた回数を数えるだけの）ものに差し替える。
 * 画面が、閉じる操作を、この操作だけに任せていること（ブラウザが勝手に閉じないこと）を確かめるため。製品のコードは、通さない。
 */
export async function stubDismissImportResult(page: Page): Promise<DismissStub> {
  const handle = await page.evaluateHandle(() => {
    const store = window.libraryApp.mounted.stores.library;
    const original = store.getState().dismissImportResult;
    const stub = {
      calls: 0,
      restore: () => {
        store.setState({ dismissImportResult: original });
      },
    };
    store.setState({
      dismissImportResult: () => {
        stub.calls += 1;
      },
    });
    return stub;
  });
  return {
    calls: () => handle.evaluate((stub) => stub.calls),
    restore: () =>
      handle.evaluate((stub) => {
        stub.restore();
      }),
  };
}

/** 通知帯に入っている通知の種類（入った順）。通知帯の描画は M3-15 なので、ストアの中身を見る。 */
export function noticeCodes(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    window.libraryApp.mounted.stores.ui.getState().notices.map((notice) => notice.code),
  );
}

/** 画面を切り替える（蔵書の画面でなくなると、蔵書の画面の部品が外れる）。 */
export function showScreen(page: Page, screen: Screen): Promise<void> {
  return page.evaluate((next) => {
    window.libraryApp.mounted.stores.ui.getState().showScreen(next);
  }, screen);
}

/** 以降の時計（`Ports.clock`）が返す日時を替える（本を続けて開くとき、日時を進める）。 */
export function setNow(page: Page, at: string): Promise<void> {
  return page.evaluate((next) => {
    window.libraryApp.setNow(next);
  }, at);
}

/** 以降の偽エンジンの `open` を、この失敗にする（`null` で、開けるようにする）。 */
export function setOpenFailure(page: Page, failure: AppError | null): Promise<void> {
  return page.evaluate((next) => {
    window.libraryApp.setOpenFailure(next);
  }, failure);
}

/** 偽エンジンの `open` が呼ばれた回数。 */
export function engineOpenCalls(page: Page): Promise<number> {
  return page.evaluate(() => window.libraryApp.engineOpenCalls());
}

/** 以降の保存先の `markOpened` を、この失敗にする（`null` で、記録できるようにする）。 */
export function failMarkOpened(page: Page, error: AppError | null): Promise<void> {
  return page.evaluate((next) => {
    window.libraryApp.failMarkOpened(next);
  }, error);
}

/** 保存先の `markOpened` に渡された、本の ID と日時（呼ばれた順）。 */
export function markOpenedAsked(page: Page): Promise<{ bookId: string; at: string }[]> {
  return page.evaluate(() => window.libraryApp.markOpenedAsked());
}

/** 保存先に `bookUrl` を問い合わせた本の ID（問い合わせた順。本を開くたびに 1 回）。 */
export function bookUrlAskedBookIds(page: Page): Promise<string[]> {
  return page.evaluate(() => window.libraryApp.bookUrlAsked());
}
