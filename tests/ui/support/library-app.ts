import type { Locator, Page } from '@playwright/test';
import type { Ports } from '../../../src/renderer/application/ports/ports.ts';
import type { LibraryStatus } from '../../../src/renderer/state/library-store.ts';
import type { MountedApp } from '../../../src/renderer/ui/app.tsx';
import { DEFAULT_SETTINGS, SCHEMA_VERSION } from '../../../src/shared/constants.ts';
import type { Book } from '../../../src/shared/types/book.ts';
import type { AppError, AppErrorCode } from '../../../src/shared/types/errors.ts';
import type { BookId, Cfi, IsoDateTime } from '../../../src/shared/types/ids.ts';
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

/** Vite の root（src/renderer）から見た、アプリの部品の場所。 */
const APP_URL = '/ui/app.tsx';
const THEME_URL = '/ui/theme.ts';
const MEMORY_URL = '/adapters/memory/memory-ports.ts';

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

export interface LibraryBootOptions {
  /** 蔵書に入れる本（入れた順）。 */
  books: LibraryBookSpec[];
  /** 起動時の `loadLibrary` を、この失敗にする。省略すると、読み込める。 */
  libraryFailure?: AppError;
  /** 設定のテーマ。省略すると `light`。 */
  theme?: Theme;
  /** `true` なら、起動時の `loadLibrary` を、`releaseLibraryLoad` が呼ばれるまで、保留にする（読み込み中の画面を見るため）。 */
  holdLibraryLoad?: boolean;
}

/** `window` まで届いた、矢印キーと Home の keydown 1 回分（アプリの処理のあとの様子）。 */
export interface KeydownRecord {
  key: string;
  /** 押していた修飾キー（`Control`・`Alt`・`Shift`・`Meta`）。なければ空。 */
  modifiers: string[];
  /** アプリが、ブラウザの既定の動き（一覧のスクロールなど）を止めていたか。 */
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
}

declare global {
  interface Window {
    libraryApp: LibraryAppHandle;
  }
}

interface InstallArguments {
  books: LibraryBookSpec[];
  failure: AppError | null;
  holdLoad: boolean;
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

  const memoryPorts = memory.createMemoryPorts({
    books: args.books.map((spec, index) => {
      const id = index.toString(16).padStart(64, '0') as BookId;
      const book: Book = {
        id,
        title: spec.title,
        authors: spec.authors,
        language: 'ja',
        pageProgressionDirection: 'default',
        coverPath: spec.cover === undefined ? null : `cover-${String(index)}`,
        originalFileName: `${String(index)}.epub`,
        fileSize: 1,
        importedAt: (spec.importedAt ?? '2026-01-01T00:00:00.000Z') as IsoDateTime,
        lastOpenedAt: (spec.lastOpenedAt ?? null) as IsoDateTime | null,
      };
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
  });

  let failure = args.failure;
  let loadLibraryCalls = 0;
  const coverUrlAsked: string[] = [];
  const keydowns: KeydownRecord[] = [];
  let release: () => void = () => undefined;
  const hold = args.holdLoad
    ? new Promise<void>((resolve) => {
        release = resolve;
      })
    : null;
  const ports: Ports = {
    ...memoryPorts,
    storage: {
      ...memoryPorts.storage,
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
  };
}

/** ページを開き直し、蔵書を入れたアプリを、入れ物に描く。最初の描画まで待つ。 */
export async function bootLibraryApp(page: Page, options: LibraryBootOptions): Promise<void> {
  await page.goto('/');
  const settings: Settings = { ...DEFAULT_SETTINGS, theme: options.theme ?? 'light' };
  await page.evaluate(installLibraryApp, {
    books: options.books,
    failure: options.libraryFailure ?? null,
    holdLoad: options.holdLibraryLoad ?? false,
    settings,
    schemaVersion: SCHEMA_VERSION,
    appUrl: APP_URL,
    themeUrl: THEME_URL,
    memoryUrl: MEMORY_URL,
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
  grid: Locator;
  cards: Locator;
  loading: Locator;
  empty: Locator;
  error: Locator;
  errorGuidance: Locator;
  retry: Locator;
}

export function libraryLocators(page: Page): LibraryLocators {
  const root = page.getByTestId(APP_UNDER_TEST);
  return {
    screen: root.getByTestId('library-screen'),
    toolbar: root.getByTestId('library-toolbar'),
    grid: root.getByTestId('library-grid'),
    cardOfBook: (index) =>
      root.locator(`[data-testid="book-card"][data-book-id="${libraryBookId(index)}"]`),
    cards: root.getByTestId('book-card'),
    loading: root.getByTestId('library-loading'),
    empty: root.getByTestId('library-empty'),
    error: root.getByTestId('library-error'),
    errorGuidance: root.getByTestId('library-error-guidance'),
    retry: root.getByTestId('library-retry'),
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
