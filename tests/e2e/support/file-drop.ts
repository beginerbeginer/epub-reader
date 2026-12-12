import { expect, type ReaderApp } from './reader-app.ts';

// 実Electronの蔵書の画面（S-01）に、ファイルのドラッグ・ドロップを送る補助（M3-04b3）。
// 本物の OS のドラッグは、試験から作れない。その代わりに、①ページに `<input type="file">` を足して、Playwright の
// `setInputFiles` で、一時フォルダのファイルを選ばせる（パスを持つ、本物の `File` になる）、②その `File` を `DataTransfer` に入れて、
// ドラッグのイベント（`dragenter`・`dragover`・`dragleave`・`drop`）を、蔵書の画面へ送る。ドロップされた `File` から、パスを取り出して
// 識別子に変えるのは、本物の preload（`webUtils.getPathForFile`）と main（`import.fromDroppedFiles`）。
//
// あえてやらなかったこと：
// - 本物の OS のドラッグ（Finder からのドラッグ）。アプリの外の機能で、試験から作れない。
// - ドロップするファイルの名前に、日本語を使うこと。LANG のない Linux（この試験を手元で動かす環境）の Chromium は、日本語の名前の
//   ファイルを、`setInputFiles` で `File` にできない（0 件になる）。macOS は通る。呼ぶ側は、ASCII の名前で置く。日本語の名前は、
//   ダイアログの試験（import-and-read.spec.ts）と、コンポーネントテスト（tests/main/ipc-import-handlers.test.ts）が確かめる。
// - ドラッグの途中の動き（子の部品への出入りなど）を、ここで作ること。UI 試験（tests/ui/library-drop.spec.ts）が確かめる。
//   ここは、入ってから、離すまでの、いちばん単純な 1 回分。

/** ページの中の、必要な部分だけの型（tests/e2e には、DOM の型がない）。 */
interface PageElement {
  dispatchEvent: (event: unknown) => boolean;
  remove: () => void;
}
interface PageInput extends PageElement {
  type: string;
  multiple: boolean;
  id: string;
  readonly files: ArrayLike<unknown> | null;
}
interface PageDataTransfer {
  readonly items: { add: (file: unknown) => unknown };
}
interface PageGlobals {
  readonly document: {
    readonly body: { append: (node: unknown) => void };
    createElement: (name: 'input') => PageInput;
    querySelector: (selector: string) => (PageElement & Partial<PageInput>) | null;
  };
  readonly DataTransfer: new () => PageDataTransfer;
  readonly DragEvent: new (
    type: string,
    init: { bubbles: boolean; cancelable: boolean; dataTransfer: PageDataTransfer },
  ) => { readonly defaultPrevented: boolean };
}

/** 送れるドラッグのイベント。 */
export type DragEventType = 'dragenter' | 'dragover' | 'dragleave' | 'drop';

/** ファイルを選ばせる入力欄の `id`。 */
const PROBE_ID = 'drop-probe';

/** ドラッグを受ける、蔵書の画面の部品。 */
const SCREEN_SELECTOR = '[data-testid="library-screen"]';

/**
 * ドロップするファイル（`paths`）を、ページの中の、本物の `File` として用意する。前に用意したものは、置き換える。
 * 蔵書の画面が出てから足す（読み込みの途中だと、文書が替わって、足した入力欄が消える）。
 */
export async function prepareDroppedFiles(
  reader: ReaderApp,
  paths: readonly string[],
): Promise<void> {
  await expect(reader.window.getByTestId('library-screen')).toBeVisible();
  await reader.window.evaluate((id) => {
    const page = globalThis as unknown as PageGlobals;
    page.document.querySelector(`#${id}`)?.remove();
    const input = page.document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.id = id;
    page.document.body.append(input);
  }, PROBE_ID);
  await reader.window.locator(`#${PROBE_ID}`).setInputFiles([...paths]);
}

/**
 * ドラッグのイベント 1 回分を、蔵書の画面へ送る。用意したファイルを運ぶドラッグになる。
 * アプリが、ブラウザの既定の動き（落としたファイルを開く）を止めたか（`defaultPrevented`）を返す。
 */
export function sendDragEvent(reader: ReaderApp, type: DragEventType): Promise<boolean> {
  return reader.window.evaluate(
    ([eventType, probeId, screenSelector]) => {
      const page = globalThis as unknown as PageGlobals;
      const input = page.document.querySelector(`#${probeId}`);
      const screen = page.document.querySelector(screenSelector);
      if (input?.files === null || input?.files === undefined || screen === null) {
        throw new Error('ドロップするファイルか、蔵書の画面が、ない（prepareDroppedFiles が先）');
      }
      const transfer = new page.DataTransfer();
      for (const file of Array.from(input.files)) transfer.items.add(file);
      const event = new page.DragEvent(eventType, {
        bubbles: true,
        cancelable: true,
        dataTransfer: transfer,
      });
      screen.dispatchEvent(event);
      return event.defaultPrevented;
    },
    [type, PROBE_ID, SCREEN_SELECTOR] as const,
  );
}
