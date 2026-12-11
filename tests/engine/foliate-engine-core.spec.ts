import { expect, test, type Page } from '@playwright/test';
import type {
  EngineEvent,
  RelocationCause,
  TocItem,
} from '../../src/renderer/application/ports/reader-engine.ts';
import {
  bodyFrameCount,
  bootEngine,
  closeBook,
  engineBookUrl,
  notEpubUrl,
  openBook,
  openBookCounting,
  quiet,
  recordedEvents,
  recordedRelocations,
  recordedSections,
  SCREEN,
  viewCount,
  waitFrames,
  type SyntheticView,
} from './support/engine-harness.ts';
import { registerPageErrorGuard, repositoryRoot } from './support/sp02-common.ts';

// アダプタ（FoliateEngine。M3-06a）の、開く・閉じる・目次・通知（詳細設計§5.4、テスト計画書§5.6）。
// 実物の foliate-js を、Chromium で、アダプタを通して動かす。foliate-js だけの振る舞い（SP-00〜SP-02）は、
// それぞれの試験が確かめ済み。ここは、アダプタが、それを ReaderEngine の約束に直せているかを見る。

/** F-03 の目次（期待値のJSON〔tests/fixtures/generated/F-03.expected.json〕と同じ。節つき）。 */
const F03_TOC = [
  { label: '第1章 港の朝', href: 'text/ch1.xhtml', children: [] },
  {
    label: '第2章 海沿いの道',
    href: 'text/ch2.xhtml',
    children: [
      { label: '2.1 砂浜', href: 'text/ch2.xhtml#sec-2-1', children: [] },
      { label: '2.2 岬へ', href: 'text/ch2.xhtml#sec-2-2', children: [] },
      { label: '2.3 帰りの船', href: 'text/ch2.xhtml#sec-2-3', children: [] },
    ],
  },
  { label: '第3章 夜の窓', href: 'text/ch3.xhtml', children: [] },
];

/** F-05（縦横混在）の目次（階層なし）。 */
const F05_LABELS = ['扉', '本文', '後書き'];

/** 本の中のパスは、foliate-js が `EPUB/` を付けた形で返す。ここでは、末尾が期待値と合うことを見る。 */
interface ExpectedToc {
  label: string;
  href: string;
  children: ExpectedToc[];
}

function expectTocMatches(actual: TocItem[], expected: ExpectedToc[], path = '目次'): void {
  expect(
    actual.map((item) => item.label),
    `${path}の見出し`,
  ).toStrictEqual(expected.map((item) => item.label));
  actual.forEach((item, index) => {
    const want = expected[index];
    if (want === undefined) throw new Error('期待値の数が合わない');
    expect(item.href.endsWith(want.href), `${path}：${item.label} の href（${item.href}）`).toBe(
      true,
    );
    expect(Object.keys(item).sort(), `${path}：${item.label} のプロパティ`).toStrictEqual([
      'children',
      'href',
      'label',
    ]);
    expectTocMatches(item.children, want.children, `${path} > ${item.label}`);
  });
}

/** `<foliate-view>` を、ページの中で、直接動かすための、最小の型。頁をめくる・章を移るのは、M3-06b まで、アダプタに無い。 */
interface ViewHandle extends SyntheticView {
  next(): Promise<void>;
  renderer: SyntheticView['renderer'] & { nextSection(): Promise<void> };
  book: { destroy(): void } | null;
}

/** 検査に通らない長さの位置を作るための、段の数。位置の長さの上限（4,096 文字）を、大きく超える。 */
const OVERLONG_CFI_STEPS = 2500;

/** 範囲の位置（親・始まり・終わり）。見えている範囲の始点を取り出すと、`COLLAPSED_CFI` になる。 */
const RANGE_CFI = 'epubcfi(/6/4!/4/2,/1:0,/1:5)';
const COLLAPSED_CFI = 'epubcfi(/6/4!/4/2/1:0)';

/** 本を開き、組み直しの通知が済むまで待つ。 */
async function openAndSettle(
  page: Page,
  url: string,
): Promise<Awaited<ReturnType<typeof openBook>>> {
  const result = await openBook(page, url);
  await quiet(page);
  return result;
}

test.describe('FoliateEngine：開く・閉じる・目次・位置の通知', () => {
  registerPageErrorGuard();

  test('open は、目次を、階層のまま TocItem に直して返す（F-03） @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);

    const result = await openBook(page, engineBookUrl(testInfo, 'F-03'));

    if (!result.ok) throw new Error(`開けなかった：${JSON.stringify(result.error)}`);
    expectTocMatches(result.value.toc, F03_TOC);
  });

  test('open のあと、入れ物の中に <foliate-view> が1つ、本文の iframe が1つある @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);

    await openAndSettle(page, engineBookUrl(testInfo, 'F-03'));

    expect(await viewCount(page)).toBe(1);
    await expect.poll(() => bodyFrameCount(page)).toBe(1);
  });

  test('relocate：有限の進捗（0〜1）、整数の章番号、epubcfi( で始まる位置、章名が届く。仮の通知（進捗が NaN）は、届かない @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, engineBookUrl(testInfo, 'F-03'));

    const relocations = await recordedRelocations(page);

    expect(relocations.length).toBeGreaterThan(0);
    for (const relocation of relocations) {
      expect(Number.isFinite(relocation.progress), '進捗が有限').toBe(true);
      expect(relocation.progress).toBeGreaterThanOrEqual(0);
      expect(relocation.progress).toBeLessThanOrEqual(1);
      expect(Number.isInteger(relocation.sectionIndex), '章の番号が整数').toBe(true);
      expect(relocation.cfi.startsWith('epubcfi(/'), '位置の形').toBe(true);
    }
    const last = relocations[relocations.length - 1];
    expect(last?.chapterTitle).toBe('第1章 港の朝');
  });

  test('open の最中に届く位置の通知は、すべて restore（本を開くことも、位置の復元の一部）。そのあとの組み直しは、layout で、user も jump も混ざらない @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);

    const { eventCountWhenResolved } = await openBookCounting(
      page,
      engineBookUrl(testInfo, 'F-03'),
    );
    await quiet(page);
    const causes = (events: EngineEvent[]): RelocationCause[] =>
      events.flatMap((event) => (event.type === 'relocate' ? [event.relocation.cause] : []));
    const all = await recordedEvents(page);
    const duringOpen = causes(all.slice(0, eventCountWhenResolved));
    const afterOpen = causes(all.slice(eventCountWhenResolved));

    expect(duringOpen.length, 'open が終わるまでに、位置の通知が届いている').toBeGreaterThan(0);
    expect(new Set(duringOpen)).toStrictEqual(new Set(['restore']));
    for (const cause of afterOpen) expect(cause).toBe('layout');
  });

  test('頁をめくる（foliate-js の next）と、cause は user。位置は、見えている範囲の始点（範囲CFIの始まりに折りたたんだもの）で、進捗は増える @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, engineBookUrl(testInfo, 'F-03'));
    const before = await recordedRelocations(page);
    const beforeProgress = before[before.length - 1]?.progress ?? -1;

    await page.evaluate(async () => {
      const view = window.engineHarness.engine.element().querySelector<ViewHandle>('foliate-view');
      if (!view) throw new Error('foliate-view がない');
      await view.next();
    });
    await expect
      .poll(async () =>
        (await recordedRelocations(page))
          .slice(before.length)
          .map((relocation) => relocation.cause),
      )
      .toContain('user');
    await quiet(page);

    const added = (await recordedRelocations(page)).slice(before.length);
    const user = added.find((relocation) => relocation.cause === 'user');
    if (!user) throw new Error('user の通知がない');
    expect(user.progress).toBeGreaterThan(beforeProgress);
    const expectedStart = await page.evaluate(async (root) => {
      const cfi = (await import(`/@fs${root}/vendor/foliate-js/epubcfi.js`)) as {
        collapse(value: string): string;
      };
      const view = window.engineHarness.engine.element().querySelector<ViewHandle>('foliate-view');
      if (!view?.lastLocation) throw new Error('lastLocation がない');
      return cfi.collapse(view.lastLocation.cfi);
    }, repositoryRoot(testInfo));
    expect(user.cfi).toBe(expectedStart);
  });

  test('表示方式の変更（組み直し）の通知は、layout（保存しない） @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, engineBookUrl(testInfo, 'F-03'));
    const before = (await recordedRelocations(page)).length;

    await page.evaluate(() => {
      const view = window.engineHarness.engine.element().querySelector<ViewHandle>('foliate-view');
      if (!view) throw new Error('foliate-view がない');
      view.renderer.setAttribute('flow', 'scrolled');
    });
    await expect.poll(async () => (await recordedRelocations(page)).length).toBeGreaterThan(before);
    await quiet(page);

    const added = (await recordedRelocations(page))
      .slice(before)
      .map((relocation) => relocation.cause);
    expect(new Set(added)).toStrictEqual(new Set(['layout']));
  });

  test('close：入れ物の中の <foliate-view> と本文の iframe がなくなり、以後、通知は届かない。二度呼んでも、例外にならない @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, engineBookUrl(testInfo, 'F-03'));

    await closeBook(page);
    const countAtClose = (await recordedEvents(page)).length;
    await waitFrames(page, 60);
    await closeBook(page);

    expect(await viewCount(page)).toBe(0);
    await expect.poll(() => bodyFrameCount(page)).toBe(0);
    expect((await recordedEvents(page)).length, '閉じたあとに、通知が届いていない').toBe(
      countAtClose,
    );
  });

  test('close：何も開いていないときに呼んでも、例外にならない @AC-04', async ({ page }) => {
    await bootEngine(page);

    await closeBook(page);

    expect(await viewCount(page)).toBe(0);
  });

  test('close のあと、同じアダプタで、別の本を開ける @AC-04', async ({ page }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, engineBookUrl(testInfo, 'F-03'));
    await closeBook(page);

    const result = await openAndSettle(page, engineBookUrl(testInfo, 'F-05'));

    if (!result.ok) throw new Error(`開けなかった：${JSON.stringify(result.error)}`);
    expect(result.value.toc.map((item) => item.label)).toStrictEqual(F05_LABELS);
    expect(await viewCount(page)).toBe(1);
  });

  test('前の本を閉じずに、別の本を開くと、前の本の表示は残らない（入れ物の中は、新しい <foliate-view> 1つ、iframe 1つ） @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, engineBookUrl(testInfo, 'F-03'));

    const result = await openAndSettle(page, engineBookUrl(testInfo, 'F-05'));

    if (!result.ok) throw new Error(`開けなかった：${JSON.stringify(result.error)}`);
    expect(result.value.toc.map((item) => item.label)).toStrictEqual(F05_LABELS);
    expect(await viewCount(page)).toBe(1);
    await expect.poll(() => bodyFrameCount(page)).toBe(1);
  });

  test('open を待たずに続けて2回呼んでも、入れ物には、あとの本だけが残る。どちらの open も、成功で返る @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    const urls = {
      first: engineBookUrl(testInfo, 'F-03'),
      second: engineBookUrl(testInfo, 'F-05'),
    };

    const results = await page.evaluate(({ first, second }) => {
      const { engine } = window.engineHarness;
      return Promise.all([engine.open(first), engine.open(second)]);
    }, urls);
    await quiet(page);

    expect(results.map((result) => result.ok)).toStrictEqual([true, true]);
    const latest = results[1];
    if (!latest.ok) throw new Error('2つめの open が成功のはず');
    expect(latest.value.toc.map((item) => item.label)).toStrictEqual(F05_LABELS);
    expect(await viewCount(page)).toBe(1);
    await expect.poll(() => bodyFrameCount(page)).toBe(1);
  });

  test('open の途中で close を呼ぶと、close は open が終わってから動き、入れ物は空になる @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);

    const order = await page.evaluate(
      async (url) => {
        const { engine } = window.engineHarness;
        const finished: string[] = [];
        const opening = engine.open(url).then(() => {
          finished.push('open が終わった');
        });
        const closing = engine.close().then(() => {
          finished.push('close が終わった');
        });
        await Promise.all([opening, closing]);
        return finished;
      },
      engineBookUrl(testInfo, 'F-03'),
    );

    expect(order).toStrictEqual(['open が終わった', 'close が終わった']);
    expect(await viewCount(page)).toBe(0);
    await expect.poll(() => bodyFrameCount(page)).toBe(0);
  });

  test('片付けが途中で失敗しても、失敗した view は取り除かれ、あとの open は動く（呼び出しの列が止まらない） @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    const urls = {
      first: engineBookUrl(testInfo, 'F-03'),
      second: engineBookUrl(testInfo, 'F-05'),
    };

    const outcome = await page.evaluate(async ({ first, second }) => {
      const { engine } = window.engineHarness;
      await engine.open(first);
      const view = engine.element().querySelector<ViewHandle>('foliate-view');
      if (!view?.book) throw new Error('book がない');
      view.book.destroy = (): void => {
        throw new Error('book.destroy の失敗（試験が作った）');
      };
      const closing = await engine.close().then(
        () => 'close は成功した',
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
      const reopened = await engine.open(second);
      return { closing, reopened: reopened.ok };
    }, urls);
    await quiet(page);

    expect(outcome).toStrictEqual({
      closing: 'book.destroy の失敗（試験が作った）',
      reopened: true,
    });
    expect(await viewCount(page)).toBe(1);
    await expect.poll(() => bodyFrameCount(page)).toBe(1);
  });

  test('open の失敗は、ENGINE の Result（取得に失敗する URL）。作りかけの表示は、残らない @AC-04', async ({
    page,
  }) => {
    await bootEngine(page);
    // 開発サーバーは、ない道にも、入り口のページ（200）を返す。本物の 404 にするため、通信を差し替える
    await page.route('**/no-such-book.epub', (route) =>
      route.fulfill({ status: 404, body: 'Not Found' }),
    );

    const result = await openBook(page, '/no-such-book.epub');

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('ENGINE');
    expect(result.error.detail, 'detail に、失敗の種類と理由が入っている').toMatch(
      /^ResponseError: .+/,
    );
    expect(await viewCount(page)).toBe(0);
  });

  test('open の失敗は、ENGINE の Result（EPUB でないファイル）。失敗のあとも、次の本が開ける @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);

    const failed = await openBook(page, notEpubUrl(testInfo));
    const opened = await openAndSettle(page, engineBookUrl(testInfo, 'F-03'));

    expect(failed.ok).toBe(false);
    if (failed.ok) return;
    expect(failed.error.code).toBe('ENGINE');
    expect(failed.error.detail, 'detail に、失敗の種類と理由が入っている').toMatch(
      /^UnsupportedTypeError: .+/,
    );
    expect(await viewCount(page)).toBe(1);
    expect(opened.ok).toBe(true);
  });

  test('subscribe の解除関数を呼ぶと、そのあとの通知は届かない @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await page.evaluate(() => {
      window.engineHarness.unsubscribe();
    });

    await openBook(page, engineBookUrl(testInfo, 'F-03'));
    await waitFrames(page, 30);

    expect(await recordedEvents(page)).toStrictEqual([]);
  });
});

test.describe('FoliateEngine：作り物の通知で確かめる守り（片付け・仮の通知・検査に通らない位置・購読）', () => {
  registerPageErrorGuard();

  test('close は、本の資源（book.destroy）を1回だけ解放する。二度閉じても、増えない @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, engineBookUrl(testInfo, 'F-03'));

    const destroyCalls = await page.evaluate(async () => {
      const { engine } = window.engineHarness;
      const view = engine.element().querySelector<ViewHandle>('foliate-view');
      if (!view?.book) throw new Error('book がない');
      const book = view.book;
      let calls = 0;
      const original = book.destroy.bind(book);
      book.destroy = (): void => {
        calls += 1;
        original();
      };
      await engine.close();
      await engine.close();
      return calls;
    });

    expect(destroyCalls).toBe(1);
  });

  test('open の失敗（view.init が失敗）は、ENGINE の Result。作りかけの表示は残らず、その view から遅れて届く通知は、無視する @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);

    const outcome = await page.evaluate(
      async ({ url, rangeCfi }) => {
        const { engine, synthetic } = window.engineHarness;
        const viewClass = customElements.get('foliate-view') as unknown as {
          prototype: { init: () => Promise<void> };
        };
        const original = viewClass.prototype.init;
        const captured: { view: ViewHandle | null } = { view: null };
        // 本は開けたが、最初の表示で失敗した場面を作る（このとき、表示はなく、view.close() を呼ぶと TypeError になる）
        viewClass.prototype.init = (): Promise<void> => {
          captured.view = engine.element().querySelector<ViewHandle>('foliate-view');
          return Promise.reject(new Error('init の失敗（試験が作った）'));
        };
        let result;
        try {
          result = await engine.open(url);
        } finally {
          viewClass.prototype.init = original;
        }
        const failed = captured.view;
        if (!failed) throw new Error('失敗した view を、控えていない');
        return {
          result,
          views: engine.element().querySelectorAll('foliate-view').length,
          lateEvents: synthetic.relocateOn(failed, { fraction: 0.5, cfi: rangeCfi }),
        };
      },
      { url: engineBookUrl(testInfo, 'F-03'), rangeCfi: RANGE_CFI },
    );

    expect(outcome.result.ok).toBe(false);
    if (outcome.result.ok) return;
    expect(outcome.result.error.code).toBe('ENGINE');
    expect(outcome.result.error.detail).toContain('init の失敗（試験が作った）');
    expect(outcome.views, '作りかけの view が、入れ物に残っていない').toBe(0);
    expect(outcome.lateEvents, '失敗した view の通知は、届かない').toStrictEqual([]);
  });

  test('閉じたあとに、古い view から遅れて届く位置の通知と章の通知は、無視する @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, engineBookUrl(testInfo, 'F-03'));

    const delivered = await page.evaluate(async (rangeCfi) => {
      const { engine, synthetic } = window.engineHarness;
      const view = engine.element().querySelector<ViewHandle>('foliate-view');
      if (!view) throw new Error('foliate-view がない');
      await engine.close();
      // 閉じたあとに、遅れて動く処理が通知を出した場面を、作り物で再現する
      return [
        ...synthetic.relocateOn(view, { fraction: 0.5, cfi: rangeCfi }),
        ...synthetic.loadOn(view),
      ];
    }, RANGE_CFI);

    expect(delivered).toStrictEqual([]);
  });

  test('relocate の項目は、view.lastLocation と renderer の通知から作る（位置は範囲の始点、章の番号は section.current、章名は目次の項目。tocItem は使わない）。section が無いときは、renderer の index になる @AC-04 @AC-07', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, engineBookUrl(testInfo, 'F-03'));

    const delivered = await page.evaluate(
      ({ rangeCfi, collapsedCfi }) => {
        const { engine, synthetic } = window.engineHarness;
        const view = engine.element().querySelector<ViewHandle>('foliate-view');
        if (!view) throw new Error('foliate-view がない');
        return [
          ...synthetic.relocateOn(
            view,
            {
              fraction: 0.5,
              cfi: rangeCfi,
              section: { current: 2, total: 3 },
            },
            { reason: 'scroll', index: 0 },
          ),
          // 章の番号（section）が分からない通知
          ...synthetic.relocateOn(
            view,
            { fraction: 0.25, cfi: collapsedCfi },
            { reason: 'page', index: 0 },
          ),
        ];
      },
      { rangeCfi: RANGE_CFI, collapsedCfi: COLLAPSED_CFI },
    );

    expect(delivered).toStrictEqual([
      {
        type: 'relocate',
        relocation: {
          cfi: COLLAPSED_CFI,
          cause: 'user',
          progress: 0.5,
          chapterTitle: '第1章 港の朝',
          sectionIndex: 2,
        },
      },
      {
        type: 'relocate',
        relocation: {
          cfi: COLLAPSED_CFI,
          cause: 'user',
          progress: 0.25,
          chapterTitle: '第1章 港の朝',
          sectionIndex: 0,
        },
      },
    ]);
  });

  test('仮の通知（進捗が有限でない・ない）と、lastLocation がない通知は、捨てる。本物の通知は、届く @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, engineBookUrl(testInfo, 'F-03'));

    const counts = await page.evaluate((collapsedCfi) => {
      const { engine, synthetic } = window.engineHarness;
      const view = engine.element().querySelector<ViewHandle>('foliate-view');
      if (!view) throw new Error('foliate-view がない');
      return {
        nan: synthetic.relocateOn(view, { cfi: collapsedCfi, fraction: Number.NaN }).length,
        infinite: synthetic.relocateOn(view, {
          cfi: collapsedCfi,
          fraction: Number.POSITIVE_INFINITY,
        }).length,
        missingFraction: synthetic.relocateOn(view, { cfi: collapsedCfi }).length,
        missingLocation: synthetic.relocateOn(view, undefined).length,
        real: synthetic.relocateOn(view, { cfi: collapsedCfi, fraction: 0.5 }).length,
      };
    }, COLLAPSED_CFI);

    expect(counts).toStrictEqual({
      nan: 0,
      infinite: 0,
      missingFraction: 0,
      missingLocation: 0,
      real: 1,
    });
  });

  test('位置が検査に通らない（長すぎる）とき、relocate は届かず、ENGINE の error が届く @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, engineBookUrl(testInfo, 'F-03'));

    const delivered = await page.evaluate((steps) => {
      const { engine, synthetic } = window.engineHarness;
      const view = engine.element().querySelector<ViewHandle>('foliate-view');
      if (!view) throw new Error('foliate-view がない');
      return synthetic.relocateOn(view, {
        fraction: 0.5,
        cfi: `epubcfi(/6/4!${'/2'.repeat(steps)}/1:0)`,
      });
    }, OVERLONG_CFI_STEPS);

    expect(delivered.map((event) => event.type)).toStrictEqual(['error']);
    const [event] = delivered;
    if (event?.type !== 'error') throw new Error('error の通知のはず');
    expect(event.error.code).toBe('ENGINE');
    expect(event.error.detail?.length ?? 0, 'detail に、理由が入っている').toBeGreaterThan(0);
  });

  test('subscribe：同じ関数を2回購読しても、別々に数え、片方の解除は、もう片方に影響しない @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, engineBookUrl(testInfo, 'F-03'));

    const counts = await page.evaluate((collapsedCfi) => {
      const { engine, synthetic } = window.engineHarness;
      const view = engine.element().querySelector<ViewHandle>('foliate-view');
      if (!view) throw new Error('foliate-view がない');
      const fire = (): void => {
        synthetic.relocateOn(view, { fraction: 0.5, cfi: collapsedCfi });
      };
      let received = 0;
      const listener = (): void => {
        received += 1;
      };
      const offFirst = engine.subscribe(listener);
      const offSecond = engine.subscribe(listener);
      fire();
      const both = received;
      offFirst();
      received = 0;
      fire();
      const onlySecond = received;
      offSecond();
      received = 0;
      fire();
      return { both, onlySecond, none: received };
    }, COLLAPSED_CFI);

    expect(counts).toStrictEqual({ both: 2, onlySecond: 1, none: 0 });
  });

  test('subscribe：通知の中で足した購読は、いま届けている通知には届かず、次の通知から届く @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, engineBookUrl(testInfo, 'F-03'));

    const counts = await page.evaluate((collapsedCfi) => {
      const { engine, synthetic } = window.engineHarness;
      const view = engine.element().querySelector<ViewHandle>('foliate-view');
      if (!view) throw new Error('foliate-view がない');
      const fire = (): void => {
        synthetic.relocateOn(view, { fraction: 0.5, cfi: collapsedCfi });
      };
      let added = 0;
      const offAdder = engine.subscribe(() => {
        offAdder();
        engine.subscribe(() => {
          added += 1;
        });
      });
      fire();
      const duringFirst = added;
      fire();
      return { duringFirst, afterSecond: added };
    }, COLLAPSED_CFI);

    expect(counts).toStrictEqual({ duringFirst: 0, afterSecond: 1 });
  });

  test('入れ物と <foliate-view> は、置かれた場所いっぱいに広がる @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, engineBookUrl(testInfo, 'F-03'));

    const sizes = await page.evaluate(() => {
      const { engine } = window.engineHarness;
      const view = engine.element().querySelector('foliate-view');
      if (!view) throw new Error('foliate-view がない');
      const sizeOf = (element: Element): { width: number; height: number } => {
        const { width, height } = element.getBoundingClientRect();
        return { width, height };
      };
      return { host: sizeOf(engine.element()), view: sizeOf(view) };
    });

    expect(sizes).toStrictEqual({ host: SCREEN, view: SCREEN });
  });
});

test.describe('FoliateEngine：章の組み方向と、ページ進行方向（section-change）', () => {
  registerPageErrorGuard();

  test('横書きの本（F-03）：axis は horizontal、pageProgression は default（spine に指定がない） @AC-08', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);

    await openAndSettle(page, engineBookUrl(testInfo, 'F-03'));

    const sections = await recordedSections(page);
    expect(sections.length).toBeGreaterThan(0);
    for (const section of sections) {
      expect(section.axis).toBe('horizontal');
      expect(section.pageProgression).toBe('default');
    }
  });

  test('縦書きの本（F-04）：axis は vertical、pageProgression は rtl @AC-08', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);

    await openAndSettle(page, engineBookUrl(testInfo, 'F-04'));

    const sections = await recordedSections(page);
    expect(sections.length).toBeGreaterThan(0);
    for (const section of sections) {
      expect(section.axis).toBe('vertical');
      expect(section.pageProgression).toBe('rtl');
    }
  });

  test('右開きの横書きの本（F-06）：axis は horizontal、pageProgression は rtl @AC-08', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);

    await openAndSettle(page, engineBookUrl(testInfo, 'F-06'));

    const sections = await recordedSections(page);
    expect(sections.length).toBeGreaterThan(0);
    for (const section of sections) {
      expect(section.axis).toBe('horizontal');
      expect(section.pageProgression).toBe('rtl');
    }
  });

  test('縦横混在の本（F-05）：文書が変わるたびに、横書き → 縦書き → 横書き と届き、章の番号が付く。ページ進行方向は変わらない @AC-08', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, engineBookUrl(testInfo, 'F-05'));
    const opened = await recordedSections(page);
    expect(opened.map((section) => section.axis)).toStrictEqual(['horizontal']);

    for (const expectedCount of [2, 3]) {
      await page.evaluate(async () => {
        const view = window.engineHarness.engine
          .element()
          .querySelector<ViewHandle>('foliate-view');
        if (!view) throw new Error('foliate-view がない');
        await view.renderer.nextSection();
      });
      await expect.poll(async () => (await recordedSections(page)).length).toBe(expectedCount);
      await quiet(page);
    }

    const sections = await recordedSections(page);
    expect(sections.map((section) => section.axis)).toStrictEqual([
      'horizontal',
      'vertical',
      'horizontal',
    ]);
    expect(sections.map((section) => section.sectionIndex)).toStrictEqual(
      [...sections.map((section) => section.sectionIndex)].sort((a, b) => a - b),
    );
    expect(new Set(sections.map((section) => section.sectionIndex)).size).toBe(3);
    for (const section of sections) expect(section.pageProgression).toBe('default');
  });
});
