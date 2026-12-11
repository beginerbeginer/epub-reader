import type { Page } from '@playwright/test';
import type { Ports } from '../../../src/renderer/application/ports/ports.ts';
import type { LibraryStatus } from '../../../src/renderer/state/library-store.ts';
import type { MountedApp } from '../../../src/renderer/ui/app.tsx';
import { DEFAULT_SETTINGS, SCHEMA_VERSION } from '../../../src/shared/constants.ts';
import type { Book } from '../../../src/shared/types/book.ts';
import type { AppError, AppErrorCode } from '../../../src/shared/types/errors.ts';
import type { BookId, Cfi, IsoDateTime } from '../../../src/shared/types/ids.ts';
import type { Settings } from '../../../src/shared/types/settings.ts';
import { APP_UNDER_TEST } from './reader-app.ts';

// 蔵書の読み込み（S-01）の UI 試験の足場（テスト計画書§5.33。M3-03b）。
// 読書の画面の足場（reader-app.ts）と同じく、Vite の開発サーバーが配るアプリ（`mountApp`）を、ページの中で import() して
// 動かす。本の中身は使わない（読み込みだけを見る）ので、合成EPUBは取らず、メモリ用の保存先に、書誌だけの本を入れる。
//
// あえてやらなかったこと：
// - `bootReaderApp`（reader-app.ts）に、複数冊の蔵書や読み込みの失敗を足すこと。あちらは、1冊の合成EPUBで本文を読む試験の
//   ための足場で、引数が増えるほど、読書の試験の読みにくさが増える。
// - メモリ用のポートの種（`MemorySeed`）に、読み込みの失敗を足すこと。製品のコードに、試験のためだけの設定が増える。
//   失敗は、この足場が、ページの中で `loadLibrary` を包んで作る。
// - 画面の見た目を確かめること。蔵書の画面の部品は、M3-03c。ここでは、ストアに入った値だけを見る。

/** Vite の root（src/renderer）から見た、アプリの部品の場所。 */
const APP_URL = '/ui/app.tsx';
const THEME_URL = '/ui/theme.ts';
const MEMORY_URL = '/adapters/memory/memory-ports.ts';

/** 蔵書に入れる本（書誌と、読書位置の進捗）。 */
export interface LibraryBookSpec {
  title: string;
  authors: string[];
  /** 読書位置の進捗（0〜1）。`null` は、読書位置なし（まだ読み始めていない）。 */
  progress: number | null;
}

export interface LibraryBootOptions {
  /** 蔵書に入れる本（入れた順）。 */
  books: LibraryBookSpec[];
  /** 起動時の `loadLibrary` を、この失敗にする。省略すると、読み込める。 */
  libraryFailure?: AppError;
}

/** ページの中に置く、試験用のアプリ。 */
export interface LibraryAppHandle {
  mounted: MountedApp;
  /** これ以降の `loadLibrary` を、この失敗にする。`null` で、読み込めるようにする。 */
  setLibraryFailure: (failure: AppError | null) => void;
  /** ページを開いてから、`loadLibrary` が呼ばれた回数。 */
  loadLibraryCalls: () => number;
}

declare global {
  interface Window {
    libraryApp: LibraryAppHandle;
  }
}

interface InstallArguments {
  books: LibraryBookSpec[];
  failure: AppError | null;
  settings: Settings;
  schemaVersion: number;
  appUrl: string;
  themeUrl: string;
  memoryUrl: string;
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

  const memoryPorts = memory.createMemoryPorts({
    books: args.books.map((spec, index) => {
      const id = index.toString(16).padStart(64, '0') as BookId;
      const book: Book = {
        id,
        title: spec.title,
        authors: spec.authors,
        language: 'ja',
        pageProgressionDirection: 'default',
        coverPath: null,
        originalFileName: `${String(index)}.epub`,
        fileSize: 1,
        importedAt: '2026-01-01T00:00:00.000Z' as IsoDateTime,
        lastOpenedAt: null,
      };
      return spec.progress === null
        ? { book }
        : {
            book,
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
  });

  let failure = args.failure;
  let loadLibraryCalls = 0;
  const ports: Ports = {
    ...memoryPorts,
    storage: {
      ...memoryPorts.storage,
      loadLibrary: () => {
        loadLibraryCalls += 1;
        return failure === null
          ? memoryPorts.storage.loadLibrary()
          : Promise.resolve({ ok: false, error: failure });
      },
    },
  };

  // main.tsx のアプリ（仮の表示）も、同じページにある。その上に、画面いっぱいに重ねる
  const container = document.createElement('div');
  container.dataset.testid = args.containerTestId;
  container.style.position = 'fixed';
  container.style.inset = '0';
  container.style.zIndex = '10';
  document.body.append(container);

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
  };
}

/** ページを開き直し、蔵書を入れたアプリを、入れ物に描く。最初の描画まで待つ。 */
export async function bootLibraryApp(page: Page, options: LibraryBootOptions): Promise<void> {
  await page.goto('/');
  const settings: Settings = { ...DEFAULT_SETTINGS, theme: 'light' };
  await page.evaluate(installLibraryApp, {
    books: options.books,
    failure: options.libraryFailure ?? null,
    settings,
    schemaVersion: SCHEMA_VERSION,
    appUrl: APP_URL,
    themeUrl: THEME_URL,
    memoryUrl: MEMORY_URL,
    containerTestId: APP_UNDER_TEST,
  });
  // `createRoot().render()` は、すぐには描かない。最初の描画（蔵書の画面の仮の表示）を待ってから、試験を始める
  await page.getByTestId(APP_UNDER_TEST).getByTestId('hello').waitFor();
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
