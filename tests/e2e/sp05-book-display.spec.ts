import type { ConsoleMessage, Frame, Page, Response as PlaywrightResponse } from '@playwright/test';
import { APP_CSP, CSP_HEADER_NAME } from '../../src/main/security/csp.ts';
import {
  bookFrameWith,
  bookHostUrl,
  openBookInHost,
  waitForBookHost,
} from './support/book-host.ts';
import { generatedBook, readExpected } from './support/book-store.ts';
import { expect, test } from './support/reader-app.ts';

// SP-05（M1-05c）：本を、実Electronで表示して確かめる（docs/06 §3 SP-05 ④⑤、詳細設計§7.1・§7.2、テスト計画書§6）。
// 本は、データフォルダに置く（support/book-store.ts）。試験用ビルドだけにある確認用のページ（e2e-host）が、
// `app://book/<bookId>` から取り、foliate-js の <foliate-view> で開く（support/book-host.ts）。確かめるのは、次の4つ。
//   ① バイト列：`app://book/<bookId>` が返す本は、置いた本と、1バイトも違わない。
//   ② F-03 の表示（SP-05 ④）：第1章の最初の段落が出る。図が、読み込まれて、画面内にある。
//   ③ CSP のヘッダ（SEC-09）：画面（HTML・スクリプト）と本の、すべての応答に付く。`script-src` は `'self'` だけ。
//   ④ F-09 のフォント（SP-05 ⑤）：難読化を戻したフォントが、本の CSS を通して使われる。
//
// ④で見つかったこと：本文の文書（blob: の URL）は、アプリの CSP を引き継ぐ。本の CSS は、foliate-js が blob: の URL の
// <link> にするので、`style-src 'self' 'unsafe-inline'` に止められ、本の CSS が一切効かない（F-03 の `book.css` も同じ）。
// 止まるのは CSS だけで、難読化を戻したフォントの中身は、正しい（本の CSS を <style> に写すと、幅が期待どおりになる）。
// CSP は CLAUDE.md 6 の守る設定なので、緩めるかどうかは利用者が決める（M1-05f、#85）。それまで、この試験は、次の3つに分けてある。
//   - 現状の記録：本の CSS が、CSP に止められること。
//   - 切り分け：CSP と関係なく、難読化フォントが正しく戻ること。
//   - 期待する失敗（test.fail）：本の CSS が、そのまま効いて、難読化フォントで描かれること。
// #85 が通ったら、「現状の記録」を消し、「期待する失敗」の test.fail を外す（外し忘れても、通ってしまえば、Playwright が失敗にする）。
//
// あえてやらなかったこと：
// - ルビ（SP-05 ④の残り）。F-03 にルビはない。F-04 を使う M1-01（#68）が、同じ確認用のページで確かめる。
// - 本文のスクリプトが動かないことと、攻撃用の本（F-10）。M1-05d（#81）が行う。ここでは、③で、CSP の文字列が届くことだけを見る。
// - CSP を緩めて④を通すこと。緩めるかどうかは、利用者が決める（上のとおり）。切り分けの試験は、CSP が許す <style> の書き込みだけを使う。
// - 本の CSS が止められたかどうかを、<link> の `sheet` で見ること。止められた <link> にも、`sheet` は付き、読み出し（cssRules）が
//   SecurityError になるだけで、null にならない（試験で確かめた）。違反の報告（コンソールのエラー）と、描画の結果で見る。
// - 見た目の画像比較。確認用のページは、画面ではなく、実験の道具。見た目の試験は、アダプタ（M3-06）と、画面（M3）の仕事。

/** 画面（確認用のページ）の中で使う、ブラウザの機能の、型だけの宣言。このフォルダの型検査は DOM を持たない。 */
interface PageResponse {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
}
interface PageGlobals {
  readonly crypto: {
    readonly subtle: { digest(algorithm: string, data: ArrayBuffer): Promise<ArrayBuffer> };
  };
  readonly e2eHost?: { readonly view: { goTo(target: string): Promise<unknown> } };
  fetch(url: string): Promise<PageResponse>;
}

/** 本文のフレームの中で使う、ブラウザの機能の、型だけの宣言。 */
interface FrameImage {
  readonly complete: boolean;
  readonly naturalWidth: number;
  readonly naturalHeight: number;
  getAttribute(name: string): string | null;
}
interface FrameGlobals {
  readonly document: {
    getElementById(id: string): object | null;
    querySelector(selector: string): FrameImage | null;
    querySelectorAll(selector: string): ArrayLike<{ readonly href: string }>;
    createElement(tag: string): { textContent: string };
    createRange(): {
      selectNodeContents(node: object): void;
      getBoundingClientRect(): { readonly width: number };
    };
    readonly head: { append(element: object): void };
    readonly fonts: {
      readonly ready: Promise<unknown>;
      forEach(callback: (face: { readonly family: string; readonly status: string }) => void): void;
    };
  };
  getComputedStyle(element: object): { readonly fontFamily: string; readonly fontSize: string };
  fetch(url: string): Promise<{ text(): Promise<string> }>;
}

/** 試験データ F-03 の期待値のうち、この試験が使う部分（詳細設計と、テスト計画書§3.4）。 */
interface F03Expected {
  readonly chapters: readonly {
    readonly href: string;
    readonly paragraphs: readonly { readonly id: string; readonly text: string }[];
  }[];
  readonly figure: {
    readonly id: string;
    readonly alt: string;
    readonly width: number;
    readonly height: number;
    readonly afterParagraphId: string;
  };
}

/** 試験データ F-09 の期待値のうち、この試験が使う部分（テスト計画書§3.5）。 */
interface F09Expected {
  readonly font: { readonly family: string };
  readonly chapters: readonly {
    readonly paragraphs: readonly {
      readonly id: string;
      readonly fontFamily: string;
      readonly widthInEm: number | null;
    }[];
  }[];
}

async function readF03(): Promise<F03Expected> {
  return readExpected<F03Expected>('F-03');
}

async function readF09(): Promise<{ readonly font: string; readonly paragraphs: F09Paragraph[] }> {
  const expected = await readExpected<F09Expected>('F-09');
  const paragraphs = expected.chapters[0]?.paragraphs;
  if (paragraphs === undefined) throw new Error('F-09 の期待値に、第1章の段落がない');
  return { font: expected.font.family, paragraphs: [...paragraphs] };
}

type F09Paragraph = F09Expected['chapters'][number]['paragraphs'][number];

/**
 * 確認用のページの、foliate-js の view で、場所へ移る（`href` は、本の中のパス（zip の根から）と、`#` に続くID）。
 * 見つからない場所へ移ろうとしても、foliate-js は、例外にせず、コンソールにエラーを出して戻る。
 * 移れたことは、移った先の要素が出ることで、呼ぶ側が確かめる。
 */
async function goToInHost(window: Page, href: string): Promise<void> {
  await window.evaluate(async (target) => {
    const page = globalThis as unknown as PageGlobals;
    if (page.e2eHost === undefined) throw new Error('確認用のページが、開かれていない');
    await page.e2eHost.view.goTo(target);
  }, href);
}

/** 本文のフレームの中の、画像（`selector`）の状態。読み込みの終わりと、実際の大きさと、代替テキスト。 */
function readImage(
  frame: Frame,
  selector: string,
): Promise<{
  readonly complete: boolean;
  readonly naturalWidth: number;
  readonly naturalHeight: number;
  readonly alt: string | null;
} | null> {
  return frame.evaluate((target) => {
    const image = (globalThis as unknown as FrameGlobals).document.querySelector(target);
    if (image === null) return null;
    return {
      complete: image.complete,
      naturalWidth: image.naturalWidth,
      naturalHeight: image.naturalHeight,
      alt: image.getAttribute('alt'),
    };
  }, selector);
}

/** 本文のフレームの中の、段落（`id`）の書体（計算済みの font-family）と、本文テキストの幅（font-size に対する、em）。 */
interface Measured {
  readonly fontFamily: string;
  readonly widthInEm: number;
}

function measureParagraph(frame: Frame, id: string): Promise<Measured> {
  return frame.evaluate((target) => {
    const page = globalThis as unknown as FrameGlobals;
    const element = page.document.getElementById(target);
    if (element === null) throw new Error(`#${target} が、本文の中にない`);
    const style = page.getComputedStyle(element);
    const range = page.document.createRange();
    range.selectNodeContents(element);
    return {
      fontFamily: style.fontFamily,
      widthInEm: range.getBoundingClientRect().width / parseFloat(style.fontSize),
    };
  }, id);
}

/**
 * 本の CSS（blob: の URL の <link>）の中身を、同じ文書の <style> に写す。返すのは、写した数。
 * CSP が、`style-src 'unsafe-inline'` を許すので、<style> の書き込みは止まらない。CSP を変えずに、本の CSS が効いたときの
 * 描画を調べるための切り分けで、アプリの動きを変えるものではない。
 */
function copyBookStylesheets(frame: Frame): Promise<number> {
  return frame.evaluate(async () => {
    const page = globalThis as unknown as FrameGlobals;
    const links = Array.from(page.document.querySelectorAll('link[rel="stylesheet"]'));
    for (const link of links) {
      const style = page.document.createElement('style');
      style.textContent = await (await page.fetch(link.href)).text();
      page.document.head.append(style);
    }
    return links.length;
  });
}

/**
 * F-09 の難読化フォントが、段落の描画に使われている。幅（em）が、期待値の `widthInEm` と一致し、書体が `fontFamily` を含む。
 * 対照の段落（`widthInEm` が null）は、同じ文字列を、埋め込みでない書体で描くので、埋め込みの段落の幅から離れている。
 * フォントの読み込みは非同期なので、幅は、合うまで待つ。
 */
async function expectEmbeddedFontApplied(
  frame: Frame,
  expected: { readonly font: string; readonly paragraphs: readonly F09Paragraph[] },
): Promise<void> {
  const embedded = expected.paragraphs.filter((paragraph) => paragraph.widthInEm !== null);
  expect(embedded.length, '期待値に、埋め込みフォントの段落がある').toBeGreaterThan(0);
  for (const paragraph of embedded) {
    const widthInEm = paragraph.widthInEm ?? Number.NaN;
    await expect
      .poll(async () => (await measureParagraph(frame, paragraph.id)).widthInEm, {
        message: `#${paragraph.id} の幅が、埋め込みフォントの ${String(widthInEm)}em になる`,
      })
      .toBeCloseTo(widthInEm, 1);
    expect((await measureParagraph(frame, paragraph.id)).fontFamily).toContain(expected.font);
  }
  const widest = Math.max(...embedded.map((paragraph) => paragraph.widthInEm ?? 0));
  for (const control of expected.paragraphs.filter((paragraph) => paragraph.widthInEm === null)) {
    const measured = await measureParagraph(frame, control.id);
    expect(measured.fontFamily, `#${control.id}（対照）の書体`).toBe(control.fontFamily);
    // 対照は、埋め込みの段落（A=2em・B=1em）と同じ文字列を、普通の書体で描く。普通の書体の A・B は、1em より細い
    expect(Math.abs(measured.widthInEm - widest), `#${control.id}（対照）の幅`).toBeGreaterThan(1);
  }
}

/** 画面が出した、CSP の違反の報告（コンソールのエラー）を集める。本を開く前に呼ぶ。 */
function collectCspViolations(window: Page): string[] {
  const violations: string[] = [];
  window.on('console', (message: ConsoleMessage) => {
    if (message.type() === 'error' && /Content Security Policy/i.test(message.text())) {
      violations.push(message.text());
    }
  });
  return violations;
}

test.describe('SP-05 本の表示（確認用のページ） @spike', () => {
  test.describe('確認用のページ（足場）', () => {
    test('本が置かれていないと、error になり、理由（本の取得の失敗）を文字で示す', async ({
      launchReaderApp,
    }) => {
      const reader = await launchReaderApp();

      await reader.window.goto(bookHostUrl('0'.repeat(64)));

      // 補助は、error になったとき、ページが示した理由を添えて、例外にする。本が無いときの応答の状態（404）が、理由に入る
      await expect(waitForBookHost(reader.window)).rejects.toThrow('本の取得に失敗した（404）');
    });
  });

  test.describe('本のバイト列', () => {
    test('app://book/<bookId> が返す本は、置いた本と、バイト列が一致する', async ({
      launchReaderApp,
    }) => {
      const reader = await launchReaderApp();
      const placed = await openBookInHost(reader, generatedBook('F-03'));

      const received = await reader.window.evaluate(async (bookId) => {
        const page = globalThis as unknown as PageGlobals;
        const response = await page.fetch(`app://book/${bookId}`);
        const bytes = await response.arrayBuffer();
        const digest = new Uint8Array(await page.crypto.subtle.digest('SHA-256', bytes));
        return {
          status: response.status,
          contentType: response.headers.get('content-type'),
          length: bytes.byteLength,
          sha256: Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join(''),
        };
      }, placed.bookId);

      // bookId は、置いた本のバイト列の SHA-256。画面で受け取った本から計算した値と一致すれば、1バイトも欠けず、変わらずに届いている
      expect(received).toEqual({
        status: 200,
        contentType: 'application/epub+zip',
        length: placed.size,
        sha256: placed.bookId,
      });
    });
  });

  test.describe('F-03 の表示（SP-05 ④）', () => {
    test('第1章の最初の段落が、画面内に出る', async ({ launchReaderApp }) => {
      const expected = await readF03();
      const first = expected.chapters[0]?.paragraphs[0];
      if (first === undefined) throw new Error('F-03 の期待値に、第1章の最初の段落がない');
      const reader = await launchReaderApp();
      await openBookInHost(reader, generatedBook('F-03'));

      const frame = await bookFrameWith(reader.window, first.id);

      await expect(frame.locator(`#${first.id}`)).toBeInViewport();
      await expect(frame.locator(`#${first.id}`)).toHaveText(first.text);
    });

    test('図（#fig-1）が、読み込まれて、期待する大きさで、画面内に出る', async ({
      launchReaderApp,
    }) => {
      const expected = await readF03();
      const { figure } = expected;
      const chapter = expected.chapters.find((candidate) =>
        candidate.paragraphs.some((paragraph) => paragraph.id === figure.afterParagraphId),
      );
      if (chapter === undefined) throw new Error('F-03 の期待値に、図を含む章がない');
      const reader = await launchReaderApp();
      await openBookInHost(reader, generatedBook('F-03'));

      // goTo に渡す href は、本の中のパス（zip の根から）。期待値の href は、OPF のある EPUB/ からの相対
      await goToInHost(reader.window, `EPUB/${chapter.href}#${figure.id}`);
      const frame = await bookFrameWith(reader.window, figure.id);
      const selector = `#${figure.id} img`;

      await expect(frame.locator(selector)).toBeInViewport();
      // 画像は、blob: の URL で読み込まれる（CSP の img-src が許す）。読み込みの終わりと、実際の大きさで、表示できていることを見る
      await expect
        .poll(() => readImage(frame, selector), {
          message: '図が、読み込まれて、期待する大きさになる',
        })
        .toEqual({
          complete: true,
          naturalWidth: figure.width,
          naturalHeight: figure.height,
          alt: figure.alt,
        });
    });
  });

  test.describe('CSP のヘッダ（SEC-09）', () => {
    test("画面（HTML・スクリプト）と本の、すべての応答に付く。script-src は 'self' だけ", async ({
      launchReaderApp,
    }) => {
      const reader = await launchReaderApp();
      const responses: PlaywrightResponse[] = [];
      reader.window.on('response', (response) => {
        responses.push(response);
      });

      const placed = await openBookInHost(reader, generatedBook('F-03'));

      const appResponses = responses.filter((response) => response.url().startsWith('app://'));
      const pathOf = (response: PlaywrightResponse): string => new URL(response.url()).pathname;
      // 確かめる応答が、実際にあること（応答が1つも無いのに、「すべてに付く」が成り立つのを避ける）
      expect(
        appResponses.filter((response) => pathOf(response).endsWith('.html')).length,
        'HTML の応答',
      ).toBeGreaterThan(0);
      expect(
        appResponses.filter((response) => pathOf(response).endsWith('.js')).length,
        'スクリプトの応答',
      ).toBeGreaterThan(0);
      expect(
        appResponses.filter((response) => response.url() === `app://book/${placed.bookId}`).length,
        '本の応答',
      ).toBeGreaterThan(0);

      const headerName = CSP_HEADER_NAME.toLowerCase();
      const found: Record<string, string | undefined> = {};
      for (const response of appResponses) {
        found[response.url()] = (await response.allHeaders())[headerName];
      }
      // 付いていない（または、違う）応答を、URL つきで見せる
      const wrong = Object.entries(found).filter(([, value]) => value !== APP_CSP);
      expect(wrong, 'CSP が付いていない、または、決めた値と違う応答').toEqual([]);

      // 「決めた値」と同じであることとは別に、スクリプトを自分のオリジンのファイルに限る指示が、そのまま入っていること（CLAUDE.md 6）
      const directives = APP_CSP.split(';').map((directive) => directive.trim());
      expect(directives).toContain("script-src 'self'");
    });
  });

  test.describe('F-09 の難読化フォント（SP-05 ⑤）', () => {
    test('現状の記録：本の CSS（blob: の <link>）は、CSP の style-src に止められる', async ({
      launchReaderApp,
    }) => {
      const reader = await launchReaderApp();
      const violations = collectCspViolations(reader.window);
      await openBookInHost(reader, generatedBook('F-09'));
      await bookFrameWith(reader.window, 'p-1-1');

      await expect
        .poll(() => violations.length, { message: 'CSP の違反の報告が、コンソールに出る' })
        .toBeGreaterThan(0);
      // 止まったのは、本の CSS の1つだけ。ほかの読み込み（フォント・画像・スクリプト）は、止まっていない
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain('blob:');
      expect(violations[0]).toContain('style-src');
    });

    test('切り分け：本の CSS を <style> に写すと、難読化を戻したフォントで描かれる', async ({
      launchReaderApp,
    }) => {
      const expected = await readF09();
      const reader = await launchReaderApp();
      await openBookInHost(reader, generatedBook('F-09'));
      const frame = await bookFrameWith(reader.window, 'p-1-1');

      // F-09 は、CSS を1つだけ読み込む
      expect(await copyBookStylesheets(frame), '写した CSS の数').toBe(1);

      await expectEmbeddedFontApplied(frame, expected);
    });

    test('期待する失敗：本の CSS が、そのまま効いて、難読化を戻したフォントで描かれる（M1-05f、#85 が通す）', async ({
      launchReaderApp,
    }) => {
      test.fail(
        true,
        '本の CSS が CSP の style-src に止められる。利用者の判断のあと、M1-05f（#85）が通す',
      );
      const expected = await readF09();
      const reader = await launchReaderApp();
      await openBookInHost(reader, generatedBook('F-09'));
      const frame = await bookFrameWith(reader.window, 'p-1-1');

      await expectEmbeddedFontApplied(frame, expected);
    });
  });
});
