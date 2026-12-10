import { expect, type Frame, type Page, type TestInfo } from '@playwright/test';
import type { FoliateEngine } from '../../../src/renderer/adapters/foliate/foliate-engine.ts';
import type {
  EngineEvent,
  EngineOpened,
  Relocation,
  RenderSettings,
  SectionInfo,
} from '../../../src/renderer/application/ports/reader-engine.ts';
import type { Result } from '../../../src/shared/result.ts';
import type { AppError } from '../../../src/shared/types/errors.ts';
import type { Cfi } from '../../../src/shared/types/ids.ts';
import { repositoryRoot } from './sp02-common.ts';

// アダプタ（FoliateEngine。M3-06）のエンジン契約試験の足場（テスト計画書§5.6）。
// Vite の開発サーバーが配るアダプタを、ページの中で import() し、実物の foliate-js で本を開く。
//
// あえてやらなかったこと：
// - SP-00〜SP-02 の足場（sp02-harness.ts）と、道具を共有すること。あちらは、foliate-js を直接使い、アダプタの
//   外から、組みが落ち着くまで待つ・目印の段落を見るなどの道具を持つ。この足場は、アダプタが外へ見せるもの
//   （ReaderEngine の操作と、通知）だけを使う。同じ道具に混ぜると、アダプタが、foliate-js の中身に頼って
//   動いていても、試験が通ってしまう。
// - 通知の記録に、時刻を持たせること。順序だけを見る。時間で区切る試験は、状態（通知が届いたこと）を待つ。

/** 試験が使う合成EPUB（tests/fixtures/generated/）。 */
export type EngineBookId = 'F-03' | 'F-04' | 'F-05' | 'F-06';

/** アダプタの置き場所。Vite の root は src/renderer。 */
const ADAPTER_URL = '/adapters/foliate/foliate-engine.ts';

/** 本文を置く画面の大きさ（px）。SP-00〜SP-02 の試験と同じ。 */
export interface EngineScreen {
  width: number;
  height: number;
}

/** 作り物の通知のために、`view.lastLocation` に入れる値（foliate-js が入れる形のうち、アダプタが読むもの）。 */
export interface SyntheticLocation {
  fraction?: number;
  cfi: string;
  section?: { current: number; total: number };
  tocItem?: { label: string };
}

/** 作り物の通知を出す相手（`<foliate-view>`）の、最小の型。 */
export interface SyntheticView extends HTMLElement {
  renderer: HTMLElement & { getContents(): { index: number; doc: Document }[] };
  lastLocation: SyntheticLocation | null | undefined;
}

export interface SyntheticOptions {
  /** `relocate` の `reason`。既定は `page`。 */
  reason?: string;
  /** `relocate` の `index`。既定は、いま表示している章。 */
  index?: number;
}

/**
 * 作り物の通知（テスト計画書§5.6）。実物の foliate-js では、狙って起こしにくい場面（遅れて届く通知、仮の通知、
 * 検査に通らない位置）を、アダプタに向けて直接出す。出した結果として、アダプタが購読者へ届けた通知を返す。
 */
export interface SyntheticNotifier {
  /**
   * `view.renderer` に `relocate` を出す。foliate-js 自身の聞き手は、`relocate` のたびに `view.lastLocation` を
   * 上書きするので、与えた値が残るように、`lastLocation` を読み出し専用の値に差し替えてから出す。
   */
  relocateOn(
    view: SyntheticView,
    location: SyntheticLocation | null | undefined,
    options?: SyntheticOptions,
  ): EngineEvent[];
  /** `view` に `load`（本文の文書が表示された）を出す。文書は、このページの文書。 */
  loadOn(view: SyntheticView, index?: number): EngineEvent[];
}

/** 描画部の `flow` の属性を見るための仕掛け（M3-06c-2）。ページの中に置く。 */
export interface FlowProbe {
  /** 本の `load` が届いた時点の `flow` の属性（`load` ごと。属性が無ければ `null`）。 */
  atLoad: (string | null)[];
  /** `flow` の属性を書いた回数。同じ値を書いても、数える。 */
  writes: number;
  observer: MutationObserver | null;
}

export interface EngineHarness {
  readonly engine: FoliateEngine;
  /** 購読して溜めた通知（届いた順）。 */
  readonly events: EngineEvent[];
  /** 入れ物（`engine.element()`）を置いた親。画面の大きさを決める。 */
  readonly host: HTMLElement;
  /** 最初の購読を解除する。 */
  readonly unsubscribe: () => void;
  readonly synthetic: SyntheticNotifier;
  /** `recordFlowAtLoad`・`flowWritesDuring` が置く。 */
  flowProbe?: FlowProbe;
}

declare global {
  interface Window {
    engineHarness: EngineHarness;
  }
}

/**
 * アダプタを読み込み、道具（window.engineHarness）を置く。page.evaluate に渡して、ブラウザの中で動かすので、
 * 外側の変数は使えない（引数だけ）。
 */
export async function installEngineHarness(args: {
  adapterUrl: string;
  screen: EngineScreen;
}): Promise<void> {
  const adapter = (await import(
    args.adapterUrl
  )) as typeof import('../../../src/renderer/adapters/foliate/foliate-engine.ts');
  const engine = new adapter.FoliateEngine();
  const host = document.createElement('div');
  host.style.position = 'fixed';
  host.style.top = '0';
  host.style.left = '0';
  host.style.width = `${String(args.screen.width)}px`;
  host.style.height = `${String(args.screen.height)}px`;
  document.body.append(host);
  host.append(engine.element());
  const events: EngineEvent[] = [];
  const unsubscribe = engine.subscribe((event) => {
    events.push(event);
  });
  const synthetic: SyntheticNotifier = {
    relocateOn(view, location, options = {}) {
      Object.defineProperty(view, 'lastLocation', {
        configurable: true,
        get: () => location,
        set: () => undefined,
      });
      const [content] = view.renderer.getContents();
      // foliate-js 自身の聞き手が、位置の計算に使う値（範囲）。表示している文書があれば、その本文全体を渡す
      const range = content ? content.doc.createRange() : undefined;
      if (range && content) range.selectNodeContents(content.doc.body);
      const detail = {
        reason: options.reason ?? 'page',
        index: options.index ?? content?.index ?? 0,
        range,
        fraction: 0.5,
        size: 0.1,
      };
      const before = events.length;
      view.renderer.dispatchEvent(new CustomEvent('relocate', { detail }));
      return events.slice(before);
    },
    loadOn(view, index = 0) {
      const before = events.length;
      view.dispatchEvent(new CustomEvent('load', { detail: { doc: document, index } }));
      return events.slice(before);
    },
  };
  window.engineHarness = { engine, events, host, unsubscribe, synthetic };
}

/** 既定の画面の大きさ。 */
export const SCREEN: EngineScreen = { width: 800, height: 600 };

/** ページを開き直し、アダプタを置く。呼ぶたびに、画面ごと作り直す（本物の再読み込み）。 */
export async function bootEngine(page: Page, screen: EngineScreen = SCREEN): Promise<void> {
  await page.goto('/');
  await page.evaluate(installEngineHarness, { adapterUrl: ADAPTER_URL, screen });
}

export function engineBookUrl(testInfo: TestInfo, id: EngineBookId): string {
  return `/@fs${repositoryRoot(testInfo)}/tests/fixtures/generated/${id}.epub`;
}

/** EPUB でないファイル（リポジトリの package.json）の URL。 */
export function notEpubUrl(testInfo: TestInfo): string {
  return `/@fs${repositoryRoot(testInfo)}/package.json`;
}

export type OpenResult = Result<EngineOpened, AppError>;

/** 前回の位置は、文字列で渡す（ページの中で、`Cfi` として使う。使えない文字列も、そのまま渡して確かめる）。 */
export function openBook(page: Page, url: string, lastLocation?: string): Promise<OpenResult> {
  return page.evaluate(
    ({ target, location }) =>
      window.engineHarness.engine.open(
        target,
        location === undefined ? undefined : { lastLocation: location as Cfi },
      ),
    { target: url, location: lastLocation },
  );
}

/** `open` の結果と、`open` が終わった瞬間までに届いていた通知の数。 */
export interface CountedOpen {
  result: OpenResult;
  eventCountWhenResolved: number;
}

/**
 * `open` を呼び、終わった瞬間に、届いている通知の数を数える。`open` が終わったあとに届く通知（組み直しの `anchor`）と、
 * 終わるまでに届く通知を分けるには、ページの中で、同じ続きの中で数える。Playwright の呼び出しを分けると、
 * 間に届いた通知が混ざる。
 */
export function openBookCounting(page: Page, url: string): Promise<CountedOpen> {
  return page.evaluate(async (target) => {
    const result = await window.engineHarness.engine.open(target);
    return { result, eventCountWhenResolved: window.engineHarness.events.length };
  }, url);
}

export function closeBook(page: Page): Promise<void> {
  return page.evaluate(() => window.engineHarness.engine.close());
}

/** これまでに届いた通知の写し。 */
export function recordedEvents(page: Page): Promise<EngineEvent[]> {
  return page.evaluate(() => [...window.engineHarness.events]);
}

/** これまでに届いた、位置の通知。 */
export async function recordedRelocations(page: Page): Promise<Relocation[]> {
  const events = await recordedEvents(page);
  return events.flatMap((event) => (event.type === 'relocate' ? [event.relocation] : []));
}

/** これまでに届いた、章の通知。 */
export async function recordedSections(page: Page): Promise<SectionInfo[]> {
  const events = await recordedEvents(page);
  return events.flatMap((event) => (event.type === 'section-change' ? [event.section] : []));
}

/** 入れ物の中の `<foliate-view>` の数。 */
export function viewCount(page: Page): Promise<number> {
  return page.evaluate(
    () => window.engineHarness.engine.element().querySelectorAll('foliate-view').length,
  );
}

/**
 * 本文の iframe（`blob:` の URL）の数。本文の iframe は、閉じた shadow root の中にあり、ページの中からは
 * 数えられない（SP-00）。Playwright のフレームの一覧で数える。
 */
export function bodyFrameCount(page: Page): number {
  return page.frames().filter((frame) => frame.url().startsWith('blob:')).length;
}

/** 描画のフレームを、`frames` 回、待つ。何も届かないこと（しばらく静かなこと）を見るために区切る。 */
export function waitFrames(page: Page, frames: number): Promise<void> {
  return page.evaluate(
    (count) =>
      new Promise<void>((resolve) => {
        const step = (remaining: number): void => {
          if (remaining <= 0) {
            resolve();
            return;
          }
          requestAnimationFrame(() => {
            step(remaining - 1);
          });
        };
        step(count);
      }),
    frames,
  );
}

/** 静かな状態と見なすために、通知が増えないまま続けて待つフレームの数。 */
const QUIET_FRAMES = 30;
/** 待つフレームの上限（60fps で約10秒）。これを超えたら、静かにならないとして失敗にする。 */
const MAX_QUIET_FRAMES = 600;

/**
 * 通知が、しばらく増えなくなるまで待つ。本を開いたあとの、組み直しの通知（anchor）は、数回、続けて届く（SP-02）。
 * それが済むのを待ってから、次の操作をするために使う。時間（ms）でなく、フレームの数で区切る。
 */
export function quiet(page: Page): Promise<void> {
  return page.evaluate(
    ({ needed, limit }) =>
      new Promise<void>((resolve, reject) => {
        let seen = window.engineHarness.events.length;
        let still = 0;
        let total = 0;
        const step = (): void => {
          const now = window.engineHarness.events.length;
          if (now === seen) still += 1;
          else {
            seen = now;
            still = 0;
          }
          total += 1;
          if (still >= needed) resolve();
          else if (total >= limit) reject(new Error('通知が、静かにならない'));
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    { needed: QUIET_FRAMES, limit: MAX_QUIET_FRAMES },
  );
}

// ---------------------------------------------------------------------------------------------
// 移動・頁めくり（M3-06b）
// ---------------------------------------------------------------------------------------------

export type MoveResult = Result<void, AppError>;

export function goToHref(page: Page, href: string): Promise<MoveResult> {
  return page.evaluate((target) => window.engineHarness.engine.goToHref(target), href);
}

/** 位置は、文字列で渡す（使えない文字列も、そのまま渡して確かめる）。 */
export function goToCfi(page: Page, cfi: string): Promise<MoveResult> {
  return page.evaluate((target) => window.engineHarness.engine.goToCfi(target as Cfi), cfi);
}

export function goToStart(page: Page): Promise<void> {
  return page.evaluate(() => window.engineHarness.engine.goToStart());
}

export type TurnName = 'next' | 'prev' | 'nextSection' | 'prevSection';

/** 頁めくり・章の移動。 */
export function turn(page: Page, name: TurnName): Promise<void> {
  return page.evaluate((operation) => window.engineHarness.engine[operation](), name);
}

/** これまでに届いた通知の数。「ここから先に届いたもの」を切り出す目印にする。 */
export function eventCount(page: Page): Promise<number> {
  return page.evaluate(() => window.engineHarness.events.length);
}

/** `count` 件目より後に届いた、位置の通知。 */
export async function relocationsSince(page: Page, count: number): Promise<Relocation[]> {
  const events = await recordedEvents(page);
  return events
    .slice(count)
    .flatMap((event) => (event.type === 'relocate' ? [event.relocation] : []));
}

/** 本文を表示している iframe（`blob:` の URL）。章が変わると作り直されるので、そのつど取り直す。 */
export async function bodyFrame(page: Page): Promise<Frame> {
  await expect.poll(() => bodyFrameCount(page), { message: '本文のフレームが1つだけある' }).toBe(1);
  const [frame] = page.frames().filter((candidate) => candidate.url().startsWith('blob:'));
  if (!frame) throw new Error('本文のフレームが見つからない');
  return frame;
}

/** 段落のIDが、画面の中にある（CLAUDE.md「本文の位置は、段落IDが画面内にあるかで判定する」）。 */
export async function expectInViewport(page: Page, id: string, message?: string): Promise<void> {
  const frame = await bodyFrame(page);
  await expect(frame.locator(`#${id}`), message).toBeInViewport();
}

/** 段落のIDが、画面の中にない。 */
export async function expectNotInViewport(page: Page, id: string, message?: string): Promise<void> {
  const frame = await bodyFrame(page);
  await expect(frame.locator(`#${id}`), message).not.toBeInViewport();
}

// ---------------------------------------------------------------------------------------------
// 本文の見た目（M3-06c）
// ---------------------------------------------------------------------------------------------

/** 本文の見た目の設定を渡す（`ReaderEngine.applySettings`）。 */
export function applySettings(page: Page, settings: RenderSettings): Promise<void> {
  return page.evaluate((target) => window.engineHarness.engine.applySettings(target), settings);
}

/**
 * 本文の iframe の中で、`selector` に当たる最初の要素の、計算済みスタイル。`properties` の値を、ブラウザが返す
 * 書き方のまま（`rgb(…)`、`18px`）、プロパティ名をキーにして返す。
 */
export async function bodyComputed<Name extends string>(
  page: Page,
  selector: string,
  properties: readonly Name[],
): Promise<Record<Name, string>> {
  const frame = await bodyFrame(page);
  return frame
    .locator(selector)
    .first()
    .evaluate(
      (element, names) => {
        const style = element.ownerDocument.defaultView?.getComputedStyle(element);
        if (style === undefined) throw new Error('本文の window が無い');
        return Object.fromEntries(names.map((name) => [name, style.getPropertyValue(name)]));
      },
      [...properties],
    ) as Promise<Record<Name, string>>;
}

// ---------------------------------------------------------------------------------------------
// 段落の位置（M3-06c-2。表示方式で、本文が、どちらへ動くかを見る）
// ---------------------------------------------------------------------------------------------

/** 画面（ページ）の座標での矩形。 */
export interface ScreenBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** 段落の位置。`first` は、最初の1行（最初の断片）。`all` は、すべての断片を含む外接の矩形。 */
export interface ParagraphBoxes {
  first: ScreenBox;
  all: ScreenBox;
}

/**
 * 段落（`id`）の、画面の座標での位置。本文の iframe の位置を足す（頁をめくる表示でも、スクロール表示でも、
 * 外側の入れ物が動くので、iframe の中の座標だけでは、動いたことが分からない）。段落が列に割れるときも、
 * `first` は、最初の1行を指す。
 */
export async function paragraphBoxes(page: Page, id: string): Promise<ParagraphBoxes> {
  const frame = await bodyFrame(page);
  return frame.evaluate((paragraphId) => {
    const element = document.getElementById(paragraphId);
    if (element === null) throw new Error(`段落 ${paragraphId} が、本文に無い`);
    const frameElement = window.frameElement;
    if (frameElement === null) throw new Error('本文の iframe が、window から取れない');
    const origin = frameElement.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(element);
    const [firstRect] = Array.from(range.getClientRects());
    if (firstRect === undefined) throw new Error(`段落 ${paragraphId} に、矩形が無い`);
    const toBox = (rect: DOMRect): ScreenBox => ({
      left: rect.left + origin.left,
      top: rect.top + origin.top,
      right: rect.right + origin.left,
      bottom: rect.bottom + origin.top,
    });
    return { first: toBox(firstRect), all: toBox(range.getBoundingClientRect()) };
  }, id);
}

// ---------------------------------------------------------------------------------------------
// 描画部の `flow` の属性（M3-06c-2。属性そのものを見る試験だけが使う）
// ---------------------------------------------------------------------------------------------

/**
 * 本の `load` が届いた時点の、描画部（foliate-js の paginator）の `flow` の属性を、記録し始める。本を開く前に呼ぶ。
 * `load` は、`<foliate-view>` から `document` まで届く（`window` へは届かない）ので、`document` で、捕捉の段階で聞く。
 * アダプタの聞き手（`<foliate-view>` 自身）より先に動くので、アダプタが何かを書く前の値が取れる。
 */
export function recordFlowAtLoad(page: Page): Promise<void> {
  return page.evaluate(() => {
    const probe = (window.engineHarness.flowProbe ??= { atLoad: [], writes: 0, observer: null });
    document.addEventListener(
      'load',
      (event) => {
        const target = event.target;
        if (!(target instanceof HTMLElement) || target.localName !== 'foliate-view') return;
        probe.atLoad.push((target as SyntheticView).renderer.getAttribute('flow'));
      },
      true,
    );
  });
}

/** `recordFlowAtLoad` が溜めた値（`load` が届いた順）。 */
export function flowsAtLoad(page: Page): Promise<(string | null)[]> {
  return page.evaluate(() => window.engineHarness.flowProbe?.atLoad ?? []);
}

/**
 * `action` を動かしているあいだに、描画部の `flow` の属性を書いた回数。同じ値を書いても数える（属性を書くと、値が同じでも、
 * 描画部は、組み直すため）。本を開いたあとに呼ぶ。
 */
export async function flowWritesDuring(page: Page, action: () => Promise<void>): Promise<number> {
  await page.evaluate(() => {
    const view = window.engineHarness.engine.element().querySelector<SyntheticView>('foliate-view');
    if (view === null) throw new Error('foliate-view がない');
    const probe = (window.engineHarness.flowProbe ??= { atLoad: [], writes: 0, observer: null });
    probe.observer?.disconnect();
    probe.writes = 0;
    const observer = new MutationObserver((records) => {
      probe.writes += records.length;
    });
    observer.observe(view.renderer, { attributes: true, attributeFilter: ['flow'] });
    probe.observer = observer;
  });
  await action();
  return page.evaluate(() => {
    const probe = window.engineHarness.flowProbe;
    if (probe === undefined || probe.observer === null)
      throw new Error('flowWritesDuring が、始まっていない');
    probe.writes += probe.observer.takeRecords().length;
    probe.observer.disconnect();
    probe.observer = null;
    return probe.writes;
  });
}
