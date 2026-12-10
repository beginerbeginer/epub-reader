import AxeBuilder from '@axe-core/playwright';
import type { Frame } from '@playwright/test';
import { analyzeBook, type AxeNode, type AxeRuleResult } from './support/axe-book.ts';
import { bookFrameWith, openBookInHost } from './support/book-host.ts';
import { generatedBook } from './support/book-store.ts';
import {
  dropAllowScriptsFromIframes,
  readSandbox,
  SANDBOX_WITHOUT_SCRIPTS,
} from './support/iframe-sandbox.ts';
import { expect, test, type ReaderApp } from './support/reader-app.ts';

// SP-05（M1-05e）⑩：本文（iframe の中）のアクセシビリティ検査の方法を決める（docs/06 §3 SP-05 の「併せて記録すること」⑩、
// 基本設計§8 NFR-11、UI設計§9.3、詳細設計§7.2）。色の対照（WCAG 2.2 の 1.4.3。AC-33）を題材にして、次の7つを確かめる。
//   ① 決めた方法（axe-core を、ホストの世界で動かし、`window` を本文のものにして渡す。support/axe-book.ts）：
//      第1章の見出しと段落が、`color-contrast` を通る。
//   ② 低い対照は、違反として捉える：この方法は、違反を見逃さない。
//   ③ 本文の文書の背景が透明だと、白い文字は、違反でなく `incomplete`（要確認）に出る。背景を不透明にすると、合格する。
//      違反の数だけを見ると、見えない白い文字が、通ってしまう。`violations` と `incomplete` の両方が空であることを、合格の条件にする。
//   ④ `AxeBuilder` の既定は、Electron では動かない（検査用のページを、`Target.createTarget` で作ろうとして、失敗する）。
//   ⑤ `AxeBuilder` の `setLegacyMode()` は、動くが、ホストの画面しか見えない。foliate-js は、本文の描画を、閉じた shadow root に入れる
//      ので、本文は見えない。普通の、開いた同一オリジンの iframe は見える（対照）。
//   ⑥ 注釈の塗りは、本文の検査に映らない（親の側の、閉じた shadow root にあるため）。注釈の塗りの対照は、別に測る。
//   ⑦ `allow-scripts` を外した本文でも、同じ方法が動く（M3-06 で外したあとも、この方法を使える）。
// ④⑤は、`@axe-core/playwright` を上げたときに、この前提が変わっていないかを見つける役も持つ。変わったら、方法を見直す。
//
// あえてやらなかったこと：
// - 3テーマ（ライト・ダーク・セピア）の、実際の測定。テーマは、まだ無い。方法が使えることを確かめるだけで、測定は M3-10 の仕事。
// - 色の対照以外の規則（見出しの順序、ランドマークなど）。本文は、本の作りで決まり、アプリが直せる部分ではない。アプリが管理するのは、
//   本文の文字と背景の色（NFR-11）。ほかの規則は、アプリの画面（React）のほうで、M3 で見る。
// - 全ページの検査。axe-core は、いま見えている範囲の要素を検査する（組みの外の列にある段落は、対象にならない）。ページを移りながら
//   検査する仕組みは、M3-10 の仕事。
// - axe-core を、本文のフレームの中で動かすこと。`allow-scripts` を外すと、フレームの中のタイマーが動かず、axe-core の `run` が
//   終わらない（理由は、support/axe-book.ts と、sp05-sandbox.spec.ts のタイマーの試験）。
// - 検査の結果を、そのまま比べること。件数や対象は、本とレイアウトで変わる。見るのは、規則ごとの、違反・要確認・合格の、対象と比。

const CONTRAST_RULE = 'color-contrast';
/** 通常の大きさの文字の、最小の対照の比（WCAG 2.2 の 1.4.3。AC-33）。 */
const MIN_CONTRAST_RATIO = 4.5;
/** 低い対照の見本：`#777` の文字を `#888` の上に置く（比は約 1.26）。 */
const LOW_CONTRAST_TEXT = '#777';
const LOW_CONTRAST_BACKGROUND = '#888';
/** 白い文字の試験で、文書の背景を不透明にする色（暗い色。白い文字との対照は十分）。 */
const OPAQUE_DARK_BACKGROUND = '#101010';
/** 注釈の塗りの、暗い色と、段落の先頭から塗る文字数。 */
const DARK_FILL = '#222222';
const ANNOTATED_LENGTH = 12;

const HEADING_ID = 'ch-1';
const FIRST_PARAGRAPH_ID = 'p-1-1';
const SECOND_PARAGRAPH_ID = 'p-1-2';
/** 第1章の最後の段落（F-03 の第1章は24段落）。最初のページには入らない。 */
const LAST_PARAGRAPH_ID = 'p-1-24';

/** 確認用のページ（ホスト）の中の、普通の、開いた iframe。 */
const OPEN_FRAME_ID = 'open-frame';
const OPEN_PARAGRAPH_ID = 'open-p';
/** ホストの画面にある、確認用のページの状態の表示（試験が、ホストの要素として見えることを見る対象）。 */
const HOST_STATUS_SELECTOR = '#status';

/** 本文のフレームの `globalThis`。 */
interface StyledElement {
  readonly style: { setProperty(name: string, value: string): void };
}
interface FrameGlobals {
  readonly document: {
    querySelectorAll(selector: string): ArrayLike<StyledElement>;
  };
}

/** 確認用のページ（ホスト）の `globalThis`。 */
interface Content {
  readonly index: number;
  readonly doc: {
    getElementById(id: string): { readonly firstChild: object | null } | null;
    createRange(): {
      setStart(node: object, offset: number): void;
      setEnd(node: object, offset: number): void;
    };
  };
  readonly overlayer?: {
    readonly element: {
      querySelectorAll(selector: string): ArrayLike<{ getAttribute(name: string): string | null }>;
    };
  };
}
interface HostView {
  getCFI(index: number, range: unknown): string;
  addAnnotation(annotation: { readonly value: string }): Promise<unknown>;
  addEventListener(
    type: string,
    listener: (event: {
      readonly detail: { readonly draw?: (func: unknown, options: object) => void };
    }) => void,
  ): void;
  readonly renderer: { getContents(): readonly Content[] };
}
interface HostGlobals {
  readonly e2eHost?: {
    readonly view: HostView;
    readonly Overlayer?: { readonly highlight: unknown };
  };
  readonly document: {
    readonly body: { append(element: object): void };
    readonly documentElement: {
      readonly style: { setProperty(name: string, value: string): void };
    };
    createElement(tag: string): { id: string; srcdoc: string; style: { cssText: string } };
  };
}

/** 色の対照の規則が見た要素（`contrast` を持つもの）だけを取り出す。 */
function contrastNodes(rules: readonly AxeRuleResult[]): AxeNode[] {
  return rules
    .filter((rule) => rule.id === CONTRAST_RULE)
    .flatMap((rule) => rule.nodes.filter((node) => node.contrast !== null));
}

/** 本文のフレームの、`selector` に当たる要素すべてへ、CSSOM で書式を付ける（インラインの `style` 属性の解析ではないので、CSP に止められない）。 */
function setStyles(
  frame: Frame,
  selector: string,
  declarations: Readonly<Record<string, string>>,
): Promise<void> {
  return frame.evaluate(
    (target) => {
      const page = globalThis as unknown as FrameGlobals;
      for (const element of Array.from(page.document.querySelectorAll(target.selector))) {
        for (const [name, value] of Object.entries(target.declarations)) {
          element.style.setProperty(name, value);
        }
      }
    },
    { selector, declarations },
  );
}

/** F-03 を開き、第1章の本文のフレームを返す。 */
async function openF03Frame(reader: ReaderApp): Promise<Frame> {
  await openBookInHost(reader, generatedBook('F-03'));
  return bookFrameWith(reader.window, FIRST_PARAGRAPH_ID);
}

/** 結果が、見た対象と、その比（色の対照の規則）の一覧になるよう、文字にする。失敗の表示を読みやすくする。 */
function describeNodes(nodes: readonly AxeNode[]): string[] {
  return nodes.map(
    (node) =>
      `${node.target}（比 ${String(node.contrast?.contrastRatio)}、${node.contrast?.messageKey ?? '-'}）`,
  );
}

test.describe('SP-05 本文のアクセシビリティ検査（方法の決定） @spike', () => {
  test('決めた方法（axe-core をホストの世界で動かし、window を本文のものにする）：第1章の見出しと段落が、color-contrast を通る', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    await openF03Frame(reader);

    const result = await analyzeBook(reader.window, { rules: [CONTRAST_RULE] });

    // 違反も、要確認も、無い。空は、検査が何も見なかったことでもあるので、見出しと段落が、合格の側に入っていることも見る
    expect(describeNodes(contrastNodes(result.violations)), '違反').toEqual([]);
    expect(describeNodes(contrastNodes(result.incomplete)), '要確認').toEqual([]);
    const passed = contrastNodes(result.passes);
    expect(passed.map((node) => node.target)).toEqual(
      expect.arrayContaining([
        `#${HEADING_ID}`,
        `#${FIRST_PARAGRAPH_ID}`,
        `#${SECOND_PARAGRAPH_ID}`,
      ]),
    );
    for (const node of passed) {
      expect(node.contrast?.contrastRatio ?? 0, `${node.target} の比`).toBeGreaterThanOrEqual(
        MIN_CONTRAST_RATIO,
      );
    }
    // 検査されるのは、いま見えている範囲の要素だけ。最初のページに入らない段落は、結果のどこにも出ない
    // （全ページの検査は、ページを移りながら走らせる仕事で、M3-10）
    expect(passed.map((node) => node.target)).not.toContain(`#${LAST_PARAGRAPH_ID}`);
  });

  test('低い対照（#777 を #888 の上）は、違反として捉える：この方法は、違反を見逃さない', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    const frame = await openF03Frame(reader);
    await setStyles(frame, `#${SECOND_PARAGRAPH_ID}`, {
      color: LOW_CONTRAST_TEXT,
      'background-color': LOW_CONTRAST_BACKGROUND,
    });

    const result = await analyzeBook(reader.window, { rules: [CONTRAST_RULE] });

    const violations = contrastNodes(result.violations);
    expect(describeNodes(violations)).toHaveLength(1);
    expect(violations[0]?.target).toBe(`#${SECOND_PARAGRAPH_ID}`);
    expect(violations[0]?.contrast?.contrastRatio ?? 0, '低い対照の比').toBeLessThan(
      MIN_CONTRAST_RATIO,
    );
    // ほかの段落は、そのまま合格している（違反の対象が、書式を変えた段落だけ）
    expect(contrastNodes(result.passes).map((node) => node.target)).toContain(
      `#${FIRST_PARAGRAPH_ID}`,
    );
  });

  test('本文の文書の背景が透明だと、白い文字は、違反でなく要確認に出る。背景を不透明にすると、合格する', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    const frame = await openF03Frame(reader);
    // 文字を白くする（本文の文字も、リンクも。リンクは、利用者側の書式が、文字の色を決める）
    await setStyles(frame, 'html, body, p, h1, h2, a', { color: '#fff' });

    const transparent = await analyzeBook(reader.window, { rules: [CONTRAST_RULE] });

    // 背景が透明のとき、axe-core は、背景を白と見て、前景も白なので、判断できない（比が 1）。違反には、ならない
    expect(describeNodes(contrastNodes(transparent.violations)), '透明な背景：違反').toEqual([]);
    const unresolved = contrastNodes(transparent.incomplete);
    expect(unresolved.length, '透明な背景：要確認').toBeGreaterThan(0);
    for (const node of unresolved) {
      expect(node.contrast?.messageKey, `${node.target} の理由`).toBe('equalRatio');
    }

    await setStyles(frame, 'html', { 'background-color': OPAQUE_DARK_BACKGROUND });
    const opaque = await analyzeBook(reader.window, { rules: [CONTRAST_RULE] });

    expect(describeNodes(contrastNodes(opaque.violations)), '不透明な背景：違反').toEqual([]);
    expect(describeNodes(contrastNodes(opaque.incomplete)), '不透明な背景：要確認').toEqual([]);
    expect(contrastNodes(opaque.passes).length, '不透明な背景：合格').toBeGreaterThan(0);
  });

  test('AxeBuilder の既定は、Electron では動かない（検査用のページを作る Target.createTarget が、使えない）', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    await openF03Frame(reader);

    await expect(new AxeBuilder({ page: reader.window }).analyze()).rejects.toThrow(
      /Target\.createTarget/,
    );
  });

  test('AxeBuilder の setLegacyMode は、ホストの画面は見るが、本文は見えない。普通の開いた iframe は見える（対照）', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    await openF03Frame(reader);
    // 対照：ホストの画面に、普通の、開いた同一オリジンの iframe を足す。低い対照の段落を持つ
    await reader.window.evaluate(
      (target) => {
        const page = globalThis as unknown as HostGlobals;
        const frame = page.document.createElement('iframe');
        frame.id = target.frameId;
        frame.srcdoc = `<!doctype html><html lang="ja"><head><title>対照</title></head><body><p id="${target.paragraphId}" style="color:${target.text};background:${target.background}">普通の iframe の段落</p></body></html>`;
        frame.style.cssText = 'position:fixed;top:0;left:820px;width:300px;height:100px';
        page.document.body.append(frame);
      },
      {
        frameId: OPEN_FRAME_ID,
        paragraphId: OPEN_PARAGRAPH_ID,
        text: LOW_CONTRAST_TEXT,
        background: LOW_CONTRAST_BACKGROUND,
      },
    );
    await expect(
      reader.window.frameLocator(`#${OPEN_FRAME_ID}`).locator(`#${OPEN_PARAGRAPH_ID}`),
    ).toHaveCount(1);

    const results = await new AxeBuilder({ page: reader.window })
      .withRules([CONTRAST_RULE])
      .setLegacyMode()
      .analyze();

    const targetsOf = (
      rules: readonly { readonly nodes: readonly { readonly target: unknown }[] }[],
    ) => rules.flatMap((rule) => rule.nodes.map((node) => JSON.stringify(node.target)));
    const seen = [
      ...targetsOf(results.violations),
      ...targetsOf(results.passes),
      ...targetsOf(results.incomplete),
    ];
    expect(
      seen.some((target) => target.includes(HOST_STATUS_SELECTOR)),
      'ホストの要素は見える',
    ).toBe(true);
    expect(
      targetsOf(results.violations).some((target) => target.includes(`#${OPEN_PARAGRAPH_ID}`)),
      '開いた iframe の低い対照は、違反として見える',
    ).toBe(true);
    expect(
      seen.some((target) => target.includes(`#${FIRST_PARAGRAPH_ID}`)),
      '本文（閉じた shadow root の中）は、見えない',
    ).toBe(false);
  });

  test('注釈の塗りは、本文の検査に映らない（塗りは、親の側の閉じた shadow root にある）', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    await openF03Frame(reader);

    // 暗い塗りを、段落の先頭へ、不透明で重ねる（塗りの濃さは、foliate-js が読む CSS の変数で決まる。既定は 0.3）
    const drawn = await reader.window.evaluate(
      async (target) => {
        const page = globalThis as unknown as HostGlobals;
        const host = page.e2eHost;
        if (host === undefined) throw new Error('確認用のページが、開かれていない');
        page.document.documentElement.style.setProperty('--overlayer-highlight-opacity', '1');
        const { Overlayer } = host;
        if (Overlayer === undefined) {
          throw new Error('確認用のページが、Overlayer を出していない（詳細設計§7.1）');
        }
        const content = host.view.renderer.getContents()[0];
        if (content === undefined) throw new Error('本文が、まだ無い');
        const text = content.doc.getElementById(target.paragraphId)?.firstChild;
        if (text === null || text === undefined)
          throw new Error(`#${target.paragraphId} の文字が、無い`);
        const range = content.doc.createRange();
        range.setStart(text, 0);
        range.setEnd(text, target.length);
        host.view.addEventListener('draw-annotation', (event) => {
          event.detail.draw?.(Overlayer.highlight, { color: target.color });
        });
        await host.view.addAnnotation({ value: host.view.getCFI(content.index, range) });
        const fills = Array.from(content.overlayer?.element.querySelectorAll('g') ?? [], (group) =>
          group.getAttribute('fill'),
        );
        return { fills, rects: content.overlayer?.element.querySelectorAll('rect').length ?? 0 };
      },
      { paragraphId: SECOND_PARAGRAPH_ID, length: ANNOTATED_LENGTH, color: DARK_FILL },
    );

    // 塗りは、描かれている（色も、指定どおり）。ところが、本文のフレームの検査は、それを知らない
    expect(drawn).toEqual({ fills: [DARK_FILL], rects: 1 });
    const result = await analyzeBook(reader.window, { rules: [CONTRAST_RULE] });
    expect(describeNodes(contrastNodes(result.violations)), '違反').toEqual([]);
    expect(describeNodes(contrastNodes(result.incomplete)), '要確認').toEqual([]);
    expect(contrastNodes(result.passes).map((node) => node.target)).toContain(
      `#${SECOND_PARAGRAPH_ID}`,
    );
  });

  test('allow-scripts を外した本文でも、同じ方法が動く（M3-06 で外したあとも、使える）', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    await reader.window.addInitScript(dropAllowScriptsFromIframes);
    const frame = await openF03Frame(reader);
    expect(await readSandbox(frame), 'iframe の sandbox').toBe(SANDBOX_WITHOUT_SCRIPTS);
    await setStyles(frame, `#${SECOND_PARAGRAPH_ID}`, {
      color: LOW_CONTRAST_TEXT,
      'background-color': LOW_CONTRAST_BACKGROUND,
    });

    const result = await analyzeBook(reader.window, { rules: [CONTRAST_RULE] });

    // ①と②を、同じフレームで：低い対照の段落だけが違反で、見出しと、最初の段落は、合格
    expect(contrastNodes(result.violations).map((node) => node.target)).toEqual([
      `#${SECOND_PARAGRAPH_ID}`,
    ]);
    expect(describeNodes(contrastNodes(result.incomplete)), '要確認').toEqual([]);
    expect(contrastNodes(result.passes).map((node) => node.target)).toEqual(
      expect.arrayContaining([`#${HEADING_ID}`, `#${FIRST_PARAGRAPH_ID}`]),
    );
  });
});
