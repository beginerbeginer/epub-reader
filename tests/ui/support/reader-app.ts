import { expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import type { FoliateEngine } from '../../../src/renderer/adapters/foliate/foliate-engine.ts';
import type {
  SectionInfo,
  TocItem,
} from '../../../src/renderer/application/ports/reader-engine.ts';
import type { Ports } from '../../../src/renderer/application/ports/ports.ts';
import type { MountedApp } from '../../../src/renderer/ui/app.tsx';
import { DEFAULT_SETTINGS, SCHEMA_VERSION } from '../../../src/shared/constants.ts';
import type { Result } from '../../../src/shared/result.ts';
import type { Book } from '../../../src/shared/types/book.ts';
import type { AppError } from '../../../src/shared/types/errors.ts';
import type { BookId, Cfi, IsoDateTime } from '../../../src/shared/types/ids.ts';
import type {
  HorizontalFlow,
  Settings,
  ThemePreference,
} from '../../../src/shared/types/settings.ts';
import type { ReadingPosition } from '../../../src/shared/types/user-data.ts';
import { repositoryRoot } from '../../engine/support/sp02-common.ts';

// 読書の画面（S-02）の UI 試験の足場（テスト計画書§5.7）。
// Vite の開発サーバーが配るアプリ（`mountApp`）を、ページの中で import() して、実物のアダプタ（FoliateEngine）と、
// 合成EPUB（既定は横書きの F-03。`book` で、縦書きの F-04、縦横混在の F-05、右開きの横書きの F-06 も選べる）で動かす。
//
// あえてやらなかったこと：
// - 試験専用の HTML を、開発サーバーに足すこと。Vite の root（src/renderer）に、試験のためだけの入口が増え、
//   本番のビルドにも混ざりうる。エンジン契約試験（tests/engine/support/engine-harness.ts）と同じく、
//   `page.goto('/')` のあとで、ページの中から import() する。
// - 窓口（ReaderService）に、移動の操作を足すこと。移動は、目次のパネル（M3-11）が必要とするときに足す。
//   試験は、窓口が作ったエンジンを、`window.readerApp.engine()` で受け取って、直接動かす。

/** 読書の画面の試験が使う合成EPUB（テスト計画書§3.1）。 */
export type UiBookId = 'F-03' | 'F-04' | 'F-05' | 'F-06';

/** 既定の本。章名・進捗・配置・色の試験は、横書きの F-03 で足りる。 */
const DEFAULT_BOOK: UiBookId = 'F-03';

/** Vite の root（src/renderer）から見た、アプリの部品の場所。 */
const APP_URL = '/ui/app.tsx';
const THEME_URL = '/ui/theme.ts';
const MEMORY_URL = '/adapters/memory/memory-ports.ts';
const ADAPTER_URL = '/adapters/foliate/foliate-engine.ts';

/** 試験用のアプリを描く入れ物の `data-testid`。 */
export const APP_UNDER_TEST = 'app-under-test';

/** ページの中に置く、試験用のアプリ。 */
export interface ReaderAppHandle {
  mounted: MountedApp;
  /** 本の番号（中身の SHA-256）。 */
  bookId: BookId;
  /** 窓口が作ったエンジン。画面が一度も開かれていなければ、まだ無い（null）。 */
  engine: () => FoliateEngine | null;
  /** メモリ用のポート。試験が、保存先（`ports.storage`）に保存された値を読む。 */
  ports: Ports;
}

declare global {
  interface Window {
    readerApp: ReaderAppHandle;
  }
}

/** 期待値のJSON（F-03.expected.json など）のうち、この試験が使う部分。 */
export interface ExpectedBook {
  title: string;
  creators: string[];
  toc: ExpectedTocItem[];
  chapters: ExpectedChapter[];
  /** ルビ（`<ruby id>`）。F-04 だけにある。 */
  ruby?: ExpectedRuby[];
  /** 縦中横（`span.tcy`）の2桁の数字。F-04 だけにある。 */
  tcy?: ExpectedDigits[];
  /** 縦中横にしない2桁の数字（`span.plain`。縦中横の対照）。F-04 だけにある。 */
  plainDigits?: ExpectedDigits[];
}

/** ルビ。`id` は、本文の `<ruby>` の id。 */
export interface ExpectedRuby {
  id: string;
  paragraphId: string;
  base: string;
  reading: string;
}

/** 2桁の数字。`id` は、本文の `<span>` の id。 */
export interface ExpectedDigits {
  id: string;
  paragraphId: string;
  text: string;
}

/** 章（本文文書）。`writingMode` は、F-04・F-05 にだけある（F-03・F-06 の本文は、指定がなく、横書き）。 */
export interface ExpectedChapter {
  number: number;
  href: string;
  title: string;
  writingMode?: 'horizontal-tb' | 'vertical-rl';
  paragraphs: { id: string; text: string }[];
}

export interface ExpectedTocItem {
  title: string;
  href: string;
  /** 項目が指す先（章の先頭・節の先頭）の、最初の段落の id（`p-<章>-<段落>`）。移動したあと、画面に出ているはずの段落。 */
  paragraphId: string;
  children: ExpectedTocItem[];
}

function generatedUrl(testInfo: TestInfo, name: string): string {
  return `/@fs${repositoryRoot(testInfo)}/tests/fixtures/generated/${name}`;
}

/** 合成EPUBの期待値。本の書名と、目次、段落の並びは、ここから読む（試験の対象のコードに頼らない、独立した正解）。 */
export async function loadExpectedBook(
  page: Page,
  testInfo: TestInfo,
  id: UiBookId = DEFAULT_BOOK,
): Promise<ExpectedBook> {
  const response = await page.request.get(generatedUrl(testInfo, `${id}.expected.json`));
  expect(
    response.ok(),
    `${id}.expected.json が取れる（Playwright の globalSetup が生成する）`,
  ).toBe(true);
  return (await response.json()) as ExpectedBook;
}

interface InstallArguments {
  epubUrl: string;
  settings: Settings;
  book: { title: string; authors: string[]; originalFileName: string };
  /** 起動の前に、蔵書の読書データへ入れておく位置。なければ null（初回）。 */
  savedPosition: ReadingPosition | null;
  schemaVersion: number;
  appUrl: string;
  themeUrl: string;
  memoryUrl: string;
  adapterUrl: string;
  containerTestId: string;
}

/**
 * アプリを読み込み、画面いっぱいの入れ物に描く。`page.evaluate` に渡して、ブラウザの中で動かすので、外側の変数は
 * 使えない（引数だけ）。本の番号は、取り込みと同じく、中身の SHA-256（16進64文字）。
 */
async function installReaderApp(args: InstallArguments): Promise<string> {
  const app = (await import(args.appUrl)) as typeof import('../../../src/renderer/ui/app.tsx');
  const theme = (await import(args.themeUrl)) as typeof import('../../../src/renderer/ui/theme.ts');
  const memory = (await import(
    args.memoryUrl
  )) as typeof import('../../../src/renderer/adapters/memory/memory-ports.ts');
  const adapter = (await import(
    args.adapterUrl
  )) as typeof import('../../../src/renderer/adapters/foliate/foliate-engine.ts');

  const response = await fetch(args.epubUrl);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const id = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('') as BookId;
  const book: Book = {
    id,
    title: args.book.title,
    authors: args.book.authors,
    language: 'ja',
    pageProgressionDirection: 'default',
    coverPath: null,
    originalFileName: args.book.originalFileName,
    fileSize: bytes.length,
    importedAt: '2026-01-01T00:00:00.000Z' as IsoDateTime,
    lastOpenedAt: null,
  };

  let created: FoliateEngine | null = null;
  const ports = memory.createMemoryPorts({
    books: [
      {
        book,
        epub: bytes,
        ...(args.savedPosition === null
          ? {}
          : {
              userData: {
                schemaVersion: args.schemaVersion,
                bookId: id,
                position: args.savedPosition,
                bookmarks: [],
                highlights: [],
              },
            }),
      },
    ],
    createEngine: () => {
      created = new adapter.FoliateEngine();
      return created;
    },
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
  window.readerApp = { mounted, bookId: id, engine: () => created, ports };
  return id;
}

export interface BootOptions {
  /**
   * 設定のテーマ。「システム」は、OS の外観を試験が決めて（`page.emulateMedia`）、どちらのアプリも同じ値を書く試験だけで使う。
   * ほかの試験は、ライト・ダーク・セピアにする（main.tsx のアプリと、同じ属性を取り合わないため。テスト計画書§5.7）。
   */
  theme: ThemePreference;
  /** 設定の、テーマ以外の値の上書き。 */
  settings?: Partial<Settings>;
  /** 蔵書に入れる本。省略すると、横書きの F-03。 */
  book?: UiBookId;
  /** 起動の前に、蔵書の読書データへ入れておく位置（保存された位置を持った起動。省略すると、初回）。 */
  savedPosition?: SavedPosition;
}

/** 保存された位置（`ReadingPosition` のうち、試験が決める部分）。保存した日時は、足場が固定の値を入れる。 */
export type SavedPosition = Pick<ReadingPosition, 'cfi' | 'progress' | 'chapterTitle'>;

/** 起動の前に入れる位置の、保存した日時。 */
const SAVED_AT = '2026-01-02T00:00:00.000Z' as IsoDateTime;

/** ページを開き直し、1冊（既定は F-03）だけを蔵書に持つアプリを、入れ物に描く。本の番号を返す。 */
export async function bootReaderApp(
  page: Page,
  testInfo: TestInfo,
  options: BootOptions,
): Promise<BookId> {
  const file = options.book ?? DEFAULT_BOOK;
  const expected = await loadExpectedBook(page, testInfo, file);
  await page.goto('/');
  const id = await page.evaluate(installReaderApp, {
    epubUrl: generatedUrl(testInfo, `${file}.epub`),
    settings: { ...DEFAULT_SETTINGS, ...options.settings, theme: options.theme },
    book: {
      title: expected.title,
      authors: expected.creators,
      originalFileName: `${file}.epub`,
    },
    savedPosition:
      options.savedPosition === undefined
        ? null
        : { ...options.savedPosition, updatedAt: SAVED_AT },
    schemaVersion: SCHEMA_VERSION,
    appUrl: APP_URL,
    themeUrl: THEME_URL,
    memoryUrl: MEMORY_URL,
    adapterUrl: ADAPTER_URL,
    containerTestId: APP_UNDER_TEST,
  });
  // `createRoot().render()` は、すぐには描かない。最初の描画（蔵書の画面）を待ってから、試験を始める。
  // 待たないと、描画の前のストアの変更を、描画の順序の試験が、取り違える
  await readerLocators(page).library.waitFor();
  return id as BookId;
}

/** 試験用のアプリの中の、部品。ページには、main.tsx のアプリの仮の表示も残るので、入れ物の中から探す。 */
export interface ReaderLocators {
  root: Locator;
  screen: Locator;
  topBar: Locator;
  progressBar: Locator;
  back: Locator;
  title: Locator;
  /** ［目次］ボタン（M3-11a）。 */
  openToc: Locator;
  /** 開いているパネルの枠（M3-11a）。閉じているときは、見つからない。 */
  panel: Locator;
  /** 目次の項目（階層ごとの全部。M3-11a）。 */
  tocItems: Locator;
  /** 目次が空のときの案内（M3-11a）。 */
  tocEmpty: Locator;
  view: Locator;
  chapter: Locator;
  progress: Locator;
  /** 蔵書の画面（S-01）。アプリが描かれていることの目印にも使う。 */
  library: Locator;
}

export function readerLocators(page: Page): ReaderLocators {
  const root = page.getByTestId(APP_UNDER_TEST);
  return {
    root,
    screen: root.getByTestId('reader-screen'),
    topBar: root.getByTestId('reader-top-bar'),
    progressBar: root.getByTestId('reader-progress-bar'),
    back: root.getByTestId('back-to-library'),
    title: root.getByTestId('book-title'),
    openToc: root.getByTestId('open-toc'),
    panel: root.getByTestId('reader-panel'),
    tocItems: root.getByTestId('toc-item'),
    tocEmpty: root.getByTestId('toc-empty'),
    view: root.getByTestId('reader-view'),
    chapter: root.getByTestId('chapter-title'),
    progress: root.getByTestId('progress'),
    library: root.getByTestId('library-screen'),
  };
}

/** 画面をまたぐ操作 `openBook`（詳細設計§11.5）。蔵書の画面（M3-03）が呼ぶのと同じ道を通る。 */
export function openBook(page: Page): Promise<{ ok: boolean; error?: AppError }> {
  return page.evaluate(async () => {
    const result: Result<unknown, AppError> = await window.readerApp.mounted.actions.openBook(
      window.readerApp.bookId,
    );
    return result.ok ? { ok: true } : { ok: false, error: result.error };
  });
}

/**
 * 開いている本の目次（読書のストア）から、見出しが `label` の項目を探し、その href へ、窓口が作ったエンジンで
 * 移動する。href は、本が開いたときにエンジンが返したものを使う（本の中のパスは、foliate-js が `EPUB/` を付けた形で
 * 返す。期待値のJSONの href とは、前置きが違う）。見出しは、期待値のJSONから渡す。
 * `paragraphId` を渡すと、項目の文書の中の、その段落（`#<段落ID>`）へ移動する（項目の href の `#` 以降は、使わない）。
 */
export function goToTocItem(
  page: Page,
  label: string,
  paragraphId?: string,
): Promise<{ found: boolean; ok: boolean }> {
  return page.evaluate(
    async ({ target, fragment }) => {
      const engine = window.readerApp.engine();
      if (engine === null) throw new Error('エンジンが、まだ作られていない');
      const find = (items: TocItem[]): TocItem | undefined => {
        for (const item of items) {
          if (item.label === target) return item;
          const inner = find(item.children);
          if (inner !== undefined) return inner;
        }
        return undefined;
      };
      const item = find(window.readerApp.mounted.stores.reader.getState().toc);
      if (item === undefined) return { found: false, ok: false };
      const href =
        fragment === undefined ? item.href : `${item.href.split('#')[0] ?? ''}#${fragment}`;
      const result = await engine.goToHref(href);
      return { found: true, ok: result.ok };
    },
    { target: label, fragment: paragraphId },
  );
}

/** エンジンの、進む・戻る・章の移動の操作（`ReaderEngine`。詳細設計§5.4）。 */
export type ReaderMove = 'next' | 'prev' | 'nextSection' | 'prevSection';

/**
 * 窓口が作ったエンジンの、進む・戻る・章の移動を、ページの中から呼ぶ。操作が終わるまで待つ。
 * キー操作（M3-10）ができるまでの、進む操作の代わり。キーの向きは、ここでは決めない（M3-10 が、組み方向から決める）。
 */
export function moveReader(page: Page, move: ReaderMove): Promise<void> {
  return page.evaluate(async (name) => {
    const engine = window.readerApp.engine();
    if (engine === null) throw new Error('エンジンが、まだ作られていない');
    await engine[name]();
  }, move);
}

/** 読書のストアの、表示中の文書の組み方向とページ進行方向。文書が一度も表示されていなければ null。 */
export function readerSection(page: Page): Promise<SectionInfo | null> {
  return page.evaluate(() => window.readerApp.mounted.stores.reader.getState().section);
}

/** 設定のストアの、横書きの表示方式を書き換える（設定の画面〔M3-14〕が、同じストアに書く）。 */
export function setHorizontalFlow(page: Page, horizontalFlow: HorizontalFlow): Promise<void> {
  return page.evaluate((flow) => {
    const settings = window.readerApp.mounted.stores.settings;
    settings.getState().setSettings({ ...settings.getState().settings, horizontalFlow: flow });
  }, horizontalFlow);
}

/** 設定のストアの、横書きの表示方式。 */
export function horizontalFlowOf(page: Page): Promise<HorizontalFlow> {
  return page.evaluate(
    () => window.readerApp.mounted.stores.settings.getState().settings.horizontalFlow,
  );
}

/** 保存先（メモリ用のポート）に保存された、読書の位置。まだ保存されていなければ null。 */
export function savedPositionOf(page: Page): Promise<ReadingPosition | null> {
  return page.evaluate(async () => {
    const result = await window.readerApp.ports.storage.loadUserData(window.readerApp.bookId);
    if (!result.ok) throw new Error(`読書データが読めない：${result.error.code}`);
    return result.value.position;
  });
}

/** 保存された位置の `cfi`（文字列）。まだ保存されていなければ null。 */
export async function savedCfiOf(page: Page): Promise<Cfi | null> {
  return (await savedPositionOf(page))?.cfi ?? null;
}

/** 終了時の保存依頼（窓口の `flush`）。保留中の位置を保存してから返る。 */
export function flushPosition(page: Page): Promise<{ ok: boolean; error?: AppError }> {
  return page.evaluate(async () => {
    const result: Result<unknown, AppError> = await window.readerApp.mounted.readerService.flush();
    return result.ok ? { ok: true } : { ok: false, error: result.error };
  });
}

/** 進捗の表示（「42%」）の数値。表示が「N%」の形でなければ、失敗にする。 */
export async function progressPercent(progress: Locator): Promise<number> {
  const text = (await progress.textContent()) ?? '';
  const match = /^(\d+)%$/.exec(text);
  if (match?.[1] === undefined) throw new Error(`進捗の表示が「N%」の形でない：${text}`);
  return Number(match[1]);
}

/** 位置の通知が、続けて変わらなければ、静かになったと見なす、フレームの数。 */
const SETTLED_FRAMES = 30;
/** 待つフレームの上限（60fps で約10秒）。これを超えたら、静かにならないとして失敗にする。 */
const MAX_SETTLE_FRAMES = 600;

/**
 * 読書のストアの位置（最後に届いた位置の通知）が、しばらく変わらなくなるまで待つ。本を開いたあとの、組み直しの
 * 通知（anchor）は、数回、続けて届く（SP-02）。画像は、それが済んでから撮る。時間（ms）でなく、フレームの数で区切る。
 *
 * あえてやらなかったこと：一定の時間（`waitForTimeout`）を待つこと。遅い環境では足りず、速い環境では無駄になる。
 */
export function settlePosition(page: Page): Promise<void> {
  return page.evaluate(
    ({ settled, limit }) =>
      new Promise<void>((resolve, reject) => {
        const { reader } = window.readerApp.mounted.stores;
        let seen = reader.getState().position;
        let still = 0;
        let total = 0;
        const step = (): void => {
          const now = reader.getState().position;
          if (now !== null && now === seen) still += 1;
          else {
            seen = now;
            still = 0;
          }
          total += 1;
          if (still >= settled) resolve();
          else if (total >= limit) reject(new Error('位置の通知が、静かにならない'));
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    { settled: SETTLED_FRAMES, limit: MAX_SETTLE_FRAMES },
  );
}
