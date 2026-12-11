import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type {
  EngineOpened,
  Relocation,
  TocItem,
} from '../../src/renderer/application/ports/reader-engine.ts';
import {
  bootEngine,
  closeBook,
  engineBookUrl,
  eventCount,
  expectInViewport,
  expectNotInViewport,
  goToCfi,
  goToHref,
  goToStart,
  openBook,
  quiet,
  recordedEvents,
  recordedRelocations,
  relocationsSince,
  turn,
  viewCount,
  type EngineBookId,
} from './support/engine-harness.ts';
import { classifyPageError, registerPageErrorGuard } from './support/sp02-common.ts';

// アダプタ（FoliateEngine。M3-06b）の、位置の復元と、移動（詳細設計§5.4、テスト計画書§5.6）。
// 実物の foliate-js を、Chromium で、アダプタを通して動かす。位置は、本文の frame の中の段落ID が、画面内にあるか
// （toBeInViewport）で見る（CLAUDE.md「試験の書き方」）。foliate-js だけの振る舞い（SP-00〜SP-02）は、それぞれの試験が
// 確かめ済み。ここは、アダプタが、それを ReaderEngine の約束に直せているかを見る。
//
// あえてやらなかったこと：
// - 頁の数・行の数・位置の文字列の全体を断定すること。フォントで変わる。位置の文字列は、「どの要素を指すか」だけを見る。
// - 本の端での `next()`・`prev()`（#107）。別のプルリクエストで足す。
// - 表示方式（flow）そのものを確かめること。縦書きの本（F-04）は、アダプタが、スクロール表示に固定する（M3-06c-2）。ここでは、
//   その表示のまま、復元・移動が成り立つことを見る。表示方式の試験は、foliate-engine-flow.spec.ts。

/** F-03 の第2章の `p-2-16` の始まり（SP-02 の試験と同じ。章の番号 1、body の20番目の子）。 */
const VALID_POSITION = 'epubcfi(/6/4!/4/40[p-2-16])';

/** 本文の先頭（第1章の最初の段落）。 */
const FIRST_PARAGRAPH = 'p-1-1';

/** 使えない位置。`epubcfi(/6/8!…)` は、F-03 の3章の、次の章。 */
const INVALID_POSITIONS: { name: string; cfi: string }[] = [
  { name: '解釈できない文字列', cfi: 'not a cfi' },
  { name: '空', cfi: '' },
  { name: '中身が空の epubcfi()', cfi: 'epubcfi()' },
  { name: '奇数の段階', cfi: 'epubcfi(/6/5!/4/2)' },
  { name: '存在しない章', cfi: 'epubcfi(/6/998!/4/2)' },
  { name: '章の数の次の章', cfi: 'epubcfi(/6/8!/4/2)' },
  { name: '章はあるが、道筋が壊れた位置', cfi: 'epubcfi(/6/4!/4/9998)' },
  { name: '範囲の道筋が壊れた位置', cfi: 'epubcfi(/6/4!/4,/2,/9999)' },
  { name: '`!` がない位置', cfi: 'epubcfi(/6/4)' },
];

/** 目次の見出しから、移動先（href）を探す。階層の中も探す。 */
function findHref(toc: TocItem[], label: string): string | undefined {
  for (const item of toc) {
    if (item.label === label) return item.href;
    const inChildren = findHref(item.children, label);
    if (inChildren !== undefined) return inChildren;
  }
  return undefined;
}

function hrefOf(toc: TocItem[], label: string): string {
  const found = findHref(toc, label);
  if (found === undefined) throw new Error(`目次に、${label} が無い`);
  return found;
}

/** 本を開き、組み直しの通知が済むまで待つ。開けなかったら、試験を失敗にする。 */
async function openAndSettle(
  page: Page,
  testInfo: TestInfo,
  id: EngineBookId,
  lastLocation?: string,
): Promise<EngineOpened> {
  const result = await openBook(page, engineBookUrl(testInfo, id), lastLocation);
  if (!result.ok) throw new Error(`開けなかった：${JSON.stringify(result.error)}`);
  await quiet(page);
  return result.value;
}

/** 本の中の、資源のパスの前置き（`EPUB/` など）。目次の最初の項目の href から取る。 */
function bookPrefix(toc: TocItem[]): string {
  const first = toc[0];
  if (first === undefined) throw new Error('目次が空');
  const match = /^(.*)text\/ch1\.xhtml$/.exec(first.href);
  if (match?.[1] === undefined) throw new Error(`目次の href の形が違う：${first.href}`);
  return match[1];
}

/** `since` 以降の位置の通知のうち、`jump` のもの。 */
function jumpsOf(relocations: Relocation[]): Relocation[] {
  return relocations.filter((relocation) => relocation.cause === 'jump');
}

/** 目次の標識（`bodymatter`）が指す先を、差し替える。`goToStart` が移る「本文の先頭」は、これで決まる。 */
async function pointBodymatterAt(page: Page, href: string): Promise<void> {
  await page.evaluate((target) => {
    const view = window.engineHarness.engine.element().querySelector('foliate-view') as unknown as {
      book: { landmarks: { type: string[]; href: string }[] };
    } | null;
    if (view === null) throw new Error('foliate-view が無い');
    view.book.landmarks = [{ type: ['bodymatter'], href: target }];
  }, href);
}

/**
 * 本を開いた直後に、指定した章の読み込みを失敗させる細工を、ページに入れる（foliate-js が章を読めないときの再現）。
 * `foliate-view` の `open` を包み、本を開いたあとに、章の `load` を、失敗する関数に差し替える。以後の `open` に効く。
 */
async function breakSectionsOnOpen(page: Page, indices: number[]): Promise<void> {
  await page.evaluate((targets) => {
    interface BreakableView {
      book: { sections: { load(): Promise<string> }[] };
      open: (this: BreakableView, url: string) => Promise<void>;
    }
    const constructor = customElements.get('foliate-view');
    if (constructor === undefined) throw new Error('foliate-view が登録されていない');
    const prototype = constructor.prototype as BreakableView;
    const original = prototype.open;
    prototype.open = async function (this: BreakableView, url: string): Promise<void> {
      await original.call(this, url);
      for (const index of targets) {
        const section = this.book.sections[index];
        if (section !== undefined) {
          section.load = () =>
            Promise.reject(new Error(`章 ${String(index)} の読み込みに失敗（試験で壊した）`));
        }
      }
    };
  }, indices);
}

test.describe('FoliateEngine：位置の復元（open の lastLocation）', () => {
  registerPageErrorGuard();

  test('位置を渡さない：positionRestore は start。本文の先頭の段落が、画面に出る @AC-29', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);

    const opened = await openAndSettle(page, testInfo, 'F-03');

    expect(opened.positionRestore).toBe('start');
    await expectInViewport(page, FIRST_PARAGRAPH, '本文の先頭の段落が出る');
  });

  test('有効な位置を渡す：positionRestore は restored。その位置の段落が、画面に出る（先頭の段落は出ない） @AC-29', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);

    const opened = await openAndSettle(page, testInfo, 'F-03', VALID_POSITION);

    expect(opened.positionRestore).toBe('restored');
    await expectInViewport(page, 'p-2-16', '保存した位置の段落が出る');
    await expectNotInViewport(page, FIRST_PARAGRAPH, '本文の先頭の段落は出ない');
  });

  test('移動で保存した位置（jump）で開き直すと、restored。移動先の段落が出る（横書き・節） @AC-13 @AC-29', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    const first = await openAndSettle(page, testInfo, 'F-03');
    const before = await eventCount(page);
    await goToHref(page, hrefOf(first.toc, '2.2 岬へ'));
    await quiet(page);
    const [jump] = jumpsOf(await relocationsSince(page, before));
    if (jump === undefined) throw new Error('jump が届かなかった');
    await closeBook(page);

    const second = await openAndSettle(page, testInfo, 'F-03', jump.cfi);

    expect(second.positionRestore).toBe('restored');
    await expectInViewport(page, 'p-2-15', '節の先頭の段落が出る');
  });

  test('移動で保存した位置（jump）で開き直すと、restored。移動先の段落が出る（縦書き・節） @AC-17 @AC-29', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    const first = await openAndSettle(page, testInfo, 'F-04');
    const before = await eventCount(page);
    await goToHref(page, hrefOf(first.toc, '2.2 岬へ'));
    await quiet(page);
    const [jump] = jumpsOf(await relocationsSince(page, before));
    if (jump === undefined) throw new Error('jump が届かなかった');
    await closeBook(page);

    const second = await openAndSettle(page, testInfo, 'F-04', jump.cfi);

    expect(second.positionRestore).toBe('restored');
    await expectInViewport(page, 'p-2-15', '節の先頭の段落が出る');
  });

  test('最初の章（章の番号 0）の位置で開き直すと、restored。その章の段落が出る（章の番号 0 を、使えない位置にしない） @AC-29', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    const first = await openAndSettle(page, testInfo, 'F-03', VALID_POSITION);
    const before = await eventCount(page);
    await goToHref(page, hrefOf(first.toc, '第1章 港の朝'));
    await quiet(page);
    const [jump] = jumpsOf(await relocationsSince(page, before));
    if (jump === undefined) throw new Error('jump が届かなかった');
    expect(jump.sectionIndex, '位置は、最初の章（章の番号 0）の中').toBe(0);
    await closeBook(page);

    const second = await openAndSettle(page, testInfo, 'F-03', jump.cfi);

    expect(second.positionRestore).toBe('restored');
    await expectInViewport(page, FIRST_PARAGRAPH, '最初の章の先頭の段落が出る');
    await expectNotInViewport(page, 'p-2-16', '前に開いていた章の段落は出ない');
  });

  test('使えない位置（9通り）：failed。本文の先頭の段落が出る。例外にならず、閉じるときにも例外が出ない @AC-29', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);

    for (const invalid of INVALID_POSITIONS) {
      const label = `${invalid.name}（${invalid.cfi}）`;
      const result = await openBook(page, engineBookUrl(testInfo, 'F-03'), invalid.cfi);
      if (!result.ok) throw new Error(`${label}：開けなかった：${JSON.stringify(result.error)}`);
      await quiet(page);

      expect(result.value.positionRestore, `${label}：失敗として返す`).toBe('failed');
      expect(await viewCount(page), `${label}：入れ物に、表示が1つ`).toBe(1);
      await expectInViewport(page, FIRST_PARAGRAPH, `${label}：本文の先頭の段落が出る`);
      await closeBook(page);
      expect(await viewCount(page), `${label}：閉じると、表示がなくなる`).toBe(0);
    }
  });

  test('復元先の章が、読み込みに失敗する：failed。本文の先頭の段落が出る @AC-29', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await breakSectionsOnOpen(page, [1]);

    const opened = await openAndSettle(page, testInfo, 'F-03', VALID_POSITION);

    expect(opened.positionRestore).toBe('failed');
    await expectInViewport(page, FIRST_PARAGRAPH, '本文の先頭の段落が出る');
  });

  test('本文の先頭の章が、読み込みに失敗する：ENGINE（本文が表示されなかった）。作りかけの表示は、残らない @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await breakSectionsOnOpen(page, [0]);

    const result = await openBook(page, engineBookUrl(testInfo, 'F-03'));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('ENGINE');
    expect(result.error.detail ?? '').toContain('本文が表示されなかった');
    expect(await viewCount(page), '作りかけの表示が残らない').toBe(0);
  });

  test('復元の最中と、そのあとの通知は、restore と layout だけ。user も jump も混ざらない（保存の対象にならない） @AC-29', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);

    await openAndSettle(page, testInfo, 'F-03', VALID_POSITION);

    const causes = (await recordedRelocations(page)).map((relocation) => relocation.cause);
    expect(causes.length).toBeGreaterThan(0);
    expect(causes, '復元の通知がある').toContain('restore');
    for (const cause of causes) expect(['restore', 'layout'], `cause: ${cause}`).toContain(cause);
  });

  test('復元に失敗して、本文の先頭で開いたときも、通知は restore と layout だけ @AC-29', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);

    await openAndSettle(page, testInfo, 'F-03', 'epubcfi(/6/998!/4/2)');

    const causes = (await recordedRelocations(page)).map((relocation) => relocation.cause);
    expect(causes.length).toBeGreaterThan(0);
    for (const cause of causes) expect(['restore', 'layout'], `cause: ${cause}`).toContain(cause);
  });
});

test.describe('FoliateEngine：移動（goToHref・goToCfi・goToStart）', () => {
  registerPageErrorGuard();

  test('goToHref（節）：移動先の段落が画面に出る。jump が1回だけ届き、位置は移動先の要素を指す @AC-11', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    const opened = await openAndSettle(page, testInfo, 'F-03');
    const before = await eventCount(page);

    const result = await goToHref(page, hrefOf(opened.toc, '2.2 岬へ'));
    await quiet(page);

    expect(result.ok).toBe(true);
    await expectInViewport(page, 'p-2-15', '節の先頭の段落が出る');
    await expectNotInViewport(page, FIRST_PARAGRAPH, '移動前の段落は出ない');
    const since = await relocationsSince(page, before);
    const jumps = jumpsOf(since);
    expect(jumps, 'jump は1回だけ').toHaveLength(1);
    expect(jumps[0]?.cfi, '位置は、移動先の見出しの要素を指す').toMatch(/\[sec-2-2\]\)$/);
    expect(jumps[0]?.sectionIndex).toBe(1);
    expect(
      since.map((relocation) => relocation.cause),
      '利用者の操作（user）は、混ざらない',
    ).not.toContain('user');
  });

  test('goToHref（章）：章の先頭の段落が出る。jump が1回。その位置で開き直しても、章の先頭が出る @AC-11 @AC-13', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    const opened = await openAndSettle(page, testInfo, 'F-03');
    const before = await eventCount(page);

    const result = await goToHref(page, hrefOf(opened.toc, '第3章 夜の窓'));
    await quiet(page);

    expect(result.ok).toBe(true);
    await expectInViewport(page, 'p-3-1', '第3章の先頭の段落が出る');
    const jumps = jumpsOf(await relocationsSince(page, before));
    expect(jumps, 'jump は1回だけ').toHaveLength(1);
    expect(jumps[0]?.sectionIndex).toBe(2);
    const [jump] = jumps;
    if (jump === undefined) throw new Error('jump が届かなかった');
    await closeBook(page);
    const reopened = await openAndSettle(page, testInfo, 'F-03', jump.cfi);
    expect(reopened.positionRestore, '章の先頭の位置が、復元できる').toBe('restored');
    await expectInViewport(page, 'p-3-1', '章の先頭の位置で開き直しても、第3章の先頭が出る');
  });

  test('goToHref・goToCfi：最初の章（章の番号 0）へ移れる。jump が1回ずつ届く @AC-11', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    const opened = await openAndSettle(page, testInfo, 'F-03', VALID_POSITION);
    const before = await eventCount(page);

    const byHref = await goToHref(page, hrefOf(opened.toc, '第1章 港の朝'));
    await quiet(page);

    expect(byHref.ok, '章の番号 0 へ、href で移れる').toBe(true);
    await expectInViewport(page, FIRST_PARAGRAPH, '最初の章の先頭の段落が出る');
    const jumps = jumpsOf(await relocationsSince(page, before));
    expect(jumps, 'jump は1回だけ').toHaveLength(1);
    expect(jumps[0]?.sectionIndex).toBe(0);
    const cfiOfFirstChapter = jumps[0]?.cfi;
    if (cfiOfFirstChapter === undefined) throw new Error('jump が届かなかった');
    await goToHref(page, hrefOf(opened.toc, '第3章 夜の窓'));
    await quiet(page);
    const beforeCfi = await eventCount(page);

    const byCfi = await goToCfi(page, cfiOfFirstChapter);
    await quiet(page);

    expect(byCfi.ok, '章の番号 0 へ、位置（CFI）で移れる').toBe(true);
    await expectInViewport(page, FIRST_PARAGRAPH, '第3章から、最初の章の先頭へ戻れる');
    expect(jumpsOf(await relocationsSince(page, beforeCfi)), 'jump は1回だけ').toHaveLength(1);
  });

  test('goToCfi：保存した位置へ移動する。位置は、移動先の段落の始まりを指す @AC-11', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, testInfo, 'F-03');
    const before = await eventCount(page);

    const result = await goToCfi(page, VALID_POSITION);
    await quiet(page);

    expect(result.ok).toBe(true);
    await expectInViewport(page, 'p-2-16', '移動先の段落が出る');
    const jumps = jumpsOf(await relocationsSince(page, before));
    expect(jumps, 'jump は1回だけ').toHaveLength(1);
    expect(jumps[0]?.cfi, '位置は、移動先の段落を指す').toMatch(/\[p-2-16\]\)$/);
  });

  test('goToCfi：別の場所からでも、移動先の段落が出る。移動を重ねても、jump は1回ずつ @AC-11', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    const opened = await openAndSettle(page, testInfo, 'F-03');
    await goToHref(page, hrefOf(opened.toc, '第3章 夜の窓'));
    await quiet(page);
    const before = await eventCount(page);

    const result = await goToCfi(page, VALID_POSITION);
    await quiet(page);

    expect(result.ok).toBe(true);
    await expectInViewport(page, 'p-2-16', '第3章から、第2章の段落へ移れる');
    expect(jumpsOf(await relocationsSince(page, before)), 'jump は1回だけ').toHaveLength(1);
  });

  test('goToStart：本文の先頭の段落が出る。jump が1回 @AC-04', async ({ page }, testInfo) => {
    await bootEngine(page);
    const opened = await openAndSettle(page, testInfo, 'F-03');
    await goToHref(page, hrefOf(opened.toc, '第3章 夜の窓'));
    await quiet(page);
    await expectInViewport(page, 'p-3-1', '準備：第3章にいる');
    const before = await eventCount(page);

    await goToStart(page);
    await quiet(page);

    await expectInViewport(page, FIRST_PARAGRAPH, '本文の先頭の段落が出る');
    expect(jumpsOf(await relocationsSince(page, before)), 'jump は1回だけ').toHaveLength(1);
  });

  test('移動が済んだあとの組み直し（anchor）の通知は、layout。jump は増えない @AC-11', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    const opened = await openAndSettle(page, testInfo, 'F-03');
    const before = await eventCount(page);

    await goToHref(page, hrefOf(opened.toc, '2.1 砂浜'));
    await quiet(page);

    const since = await relocationsSince(page, before);
    expect(jumpsOf(since), 'jump は1回だけ').toHaveLength(1);
    for (const relocation of since) {
      expect(['jump', 'layout'], `cause: ${relocation.cause}`).toContain(relocation.cause);
    }
  });

  test('移動できない先：NOT_FOUND。jump は届かない。表示を動かさずに断るものは、表示が動かない @AC-11', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    const opened = await openAndSettle(page, testInfo, 'F-03');
    const prefix = bookPrefix(opened.toc);
    // 表示を動かす前に、移動先が解けないもの
    const refusedBefore: { name: string; run: () => ReturnType<typeof goToHref> }[] = [
      { name: '本にない href', run: () => goToHref(page, `${prefix}text/none.xhtml`) },
      {
        name: 'spine にない資源（表紙の画像）',
        run: () => goToHref(page, `${prefix}images/cover.png`),
      },
      { name: '空の href', run: () => goToHref(page, '') },
      { name: '解釈できない位置', run: () => goToCfi(page, 'not a cfi') },
      { name: '存在しない章の位置', run: () => goToCfi(page, 'epubcfi(/6/998!/4/2)') },
      { name: '章の数の次の章の位置', run: () => goToCfi(page, 'epubcfi(/6/8!/4/2)') },
    ];
    for (const attempt of refusedBefore) {
      const before = await eventCount(page);

      const result = await attempt.run();

      expect(result.ok, `${attempt.name}：失敗する`).toBe(false);
      if (!result.ok) expect(result.error.code, `${attempt.name}：NOT_FOUND`).toBe('NOT_FOUND');
      await quiet(page);
      expect(
        await relocationsSince(page, before),
        `${attempt.name}：位置の通知は届かない`,
      ).toStrictEqual([]);
      await expectInViewport(page, FIRST_PARAGRAPH, `${attempt.name}：表示は、動かない`);
    }
  });

  test('移動先の道筋・節点が壊れている：NOT_FOUND。jump は届かず、そのあとも移動できる @AC-11', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    const opened = await openAndSettle(page, testInfo, 'F-03');
    const prefix = bookPrefix(opened.toc);
    // 章は解けるが、章の中の移動先が無い・壊れているもの。章の先頭が表示されることがある
    const broken: { name: string; run: () => ReturnType<typeof goToHref> }[] = [
      { name: '章はあるが、道筋が壊れた位置', run: () => goToCfi(page, 'epubcfi(/6/4!/4/9998)') },
      { name: '範囲の道筋が壊れた位置', run: () => goToCfi(page, 'epubcfi(/6/4!/4,/2,/9999)') },
      { name: '`!` がない位置', run: () => goToCfi(page, 'epubcfi(/6/4)') },
      {
        name: '章にない節点（#id が無い）',
        run: () => goToHref(page, `${prefix}text/ch2.xhtml#nonexistent`),
      },
    ];
    for (const attempt of broken) {
      const before = await eventCount(page);

      const result = await attempt.run();
      await quiet(page);

      expect(result.ok, `${attempt.name}：失敗する`).toBe(false);
      if (!result.ok) expect(result.error.code, `${attempt.name}：NOT_FOUND`).toBe('NOT_FOUND');
      expect(
        jumpsOf(await relocationsSince(page, before)),
        `${attempt.name}：jump は届かない`,
      ).toStrictEqual([]);
      // 失敗のあとも、次の移動ができる
      const next = await goToHref(page, hrefOf(opened.toc, '第3章 夜の窓'));
      expect(next.ok, `${attempt.name}：そのあとの移動が成功する`).toBe(true);
      await expectInViewport(page, 'p-3-1', `${attempt.name}：そのあとの移動先が出る`);
      await goToHref(page, hrefOf(opened.toc, '第1章 港の朝'));
      await quiet(page);
    }
  });

  test('goToStart：本文の先頭へ移れないとき、ENGINE の error が届き、jump は届かない @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, testInfo, 'F-03');
    // 目次の標識（bodymatter）が、本にない資源を指す状態を作る
    await pointBodymatterAt(page, 'EPUB/text/none.xhtml');
    const before = await eventCount(page);

    await goToStart(page);
    await quiet(page);

    const events = (await recordedEvents(page)).slice(before);
    const errors = events.flatMap((event) => (event.type === 'error' ? [event.error] : []));
    expect(errors.map((error) => error.code)).toStrictEqual(['ENGINE']);
    expect(
      jumpsOf(events.flatMap((event) => (event.type === 'relocate' ? [event.relocation] : []))),
      'jump は届かない',
    ).toStrictEqual([]);
  });

  test('移動のあとの位置が、仮（割合が有限でない）のとき：移動は成功で返り、jump は出さない（仮の進捗を、保存の対象にしない） @AC-11', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    const opened = await openAndSettle(page, testInfo, 'F-03');
    const before = await eventCount(page);
    // foliate-js は、`relocate` のたびに `view.lastLocation` を上書きする。仮の値が残るよう、読み出し専用に差し替える
    await page.evaluate(() => {
      const view = window.engineHarness.engine.element().querySelector('foliate-view');
      if (view === null) throw new Error('foliate-view が無い');
      Object.defineProperty(view, 'lastLocation', {
        configurable: true,
        get: () => ({ cfi: 'epubcfi(/6/4!/4/2)', fraction: Number.NaN }),
        set: () => undefined,
      });
    });

    const result = await goToHref(page, hrefOf(opened.toc, '第3章 夜の窓'));
    await quiet(page);

    expect(result.ok, '表示は動いたので、移動は成功で返る').toBe(true);
    await expectInViewport(page, 'p-3-1', '移動先の段落が出る');
    expect(jumpsOf(await relocationsSince(page, before)), 'jump は出さない').toStrictEqual([]);
  });

  test('goToStart：標識（bodymatter）が指す節点が、章に無くても、失敗にしない。章の先頭へ移り、jump が1回届く @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    const opened = await openAndSettle(page, testInfo, 'F-03', VALID_POSITION);
    await pointBodymatterAt(page, `${bookPrefix(opened.toc)}text/ch1.xhtml#no-such-node`);
    const before = await eventCount(page);

    await goToStart(page);
    await quiet(page);

    const events = (await recordedEvents(page)).slice(before);
    expect(
      events.flatMap((event) => (event.type === 'error' ? [event.error] : [])),
      'error は届かない',
    ).toStrictEqual([]);
    const jumps = jumpsOf(
      events.flatMap((event) => (event.type === 'relocate' ? [event.relocation] : [])),
    );
    expect(jumps, 'jump は1回だけ').toHaveLength(1);
    expect(jumps[0]?.sectionIndex, '最初の章の先頭').toBe(0);
    await expectInViewport(page, FIRST_PARAGRAPH, '最初の章の先頭の段落が出る');
  });

  test('本が開いていないとき：goToCfi・goToHref は NOT_FOUND。ほかの操作は、何もせず、例外にならない @AC-04', async ({
    page,
  }) => {
    await bootEngine(page);

    const byCfi = await goToCfi(page, VALID_POSITION);
    const byHref = await goToHref(page, 'EPUB/text/ch1.xhtml');
    await goToStart(page);
    for (const name of ['next', 'prev', 'nextSection', 'prevSection'] as const)
      await turn(page, name);

    expect(byCfi.ok).toBe(false);
    if (!byCfi.ok) expect(byCfi.error.code).toBe('NOT_FOUND');
    expect(byHref.ok).toBe(false);
    if (!byHref.ok) expect(byHref.error.code).toBe('NOT_FOUND');
    expect(await recordedEvents(page), '通知は届かない').toStrictEqual([]);
  });

  test('閉じたあとも、同じ：goToHref は NOT_FOUND。頁めくりは、何もしない @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    const opened = await openAndSettle(page, testInfo, 'F-03');
    await closeBook(page);
    const before = await eventCount(page);

    const result = await goToHref(page, hrefOf(opened.toc, '第3章 夜の窓'));
    await turn(page, 'next');

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('NOT_FOUND');
    expect(await eventCount(page), '通知は届かない').toBe(before);
  });
});

/**
 * 読み込めない章へ移ったときに、foliate-js が出す、捕まえていない例外。paginator は、章の読み込みに失敗すると、章の番号が
 * 無いまま `relocate` を出し、`foliate-view` 自身の聞き手（`getCFI`）が、`sections[undefined].cfi` を読んで失敗する。
 * 聞き手の中の例外なので、移動の呼び出しには届かず、アダプタでは防げない（表示は、移動前の章のまま。位置の通知は、出ない）。
 */
const isFailedChapterError = (error: Error): boolean =>
  error.name === 'TypeError' &&
  error.message === "Cannot read properties of undefined (reading 'cfi')";

// 見張り（registerPageErrorGuard）を、全体では緩めない。この1本だけ、別の枠に置き、上の例外だけを、数えて許す。
test.describe('FoliateEngine：移動先の章が、読み込みに失敗する（foliate-js の既知の例外を許す）', () => {
  test('NOT_FOUND。jump は届かない。捕まえていない例外は、既知の1種類だけ @AC-11', async ({
    page,
  }, testInfo) => {
    const pageErrors: Error[] = [];
    page.on('pageerror', (error) => {
      pageErrors.push(error);
    });
    await bootEngine(page);
    await breakSectionsOnOpen(page, [2]);
    const opened = await openAndSettle(page, testInfo, 'F-03');
    const before = await eventCount(page);

    const result = await goToHref(page, hrefOf(opened.toc, '第3章 夜の窓'));
    await quiet(page);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('NOT_FOUND');
    expect(jumpsOf(await relocationsSince(page, before)), 'jump は届かない').toStrictEqual([]);
    // 許すのは、上の1種類だけ。ほかの例外は、アダプタの壊れかもしれないので、失敗にする
    const unexpected = pageErrors
      .filter((error) => !isFailedChapterError(error) && classifyPageError(error) === 'unknown')
      .map((error) => error.stack ?? error.message);
    expect(unexpected, '既知の例外のほかに、捕まえていない例外が出ていない').toStrictEqual([]);
    testInfo.annotations.push({
      type: '既知の例外',
      description: `読み込めない章へ移ると、foliate-js の聞き手が例外を出す（${String(pageErrors.length)}回）。この試験だけが許す`,
    });
  });

  test('goToStart：本文の先頭の章が、読み込みに失敗する：ENGINE の error が届き、jump は届かない。例外にならない @AC-04', async ({
    page,
  }, testInfo) => {
    const pageErrors: Error[] = [];
    page.on('pageerror', (error) => {
      pageErrors.push(error);
    });
    await bootEngine(page);
    await breakSectionsOnOpen(page, [0]);
    // 第2章（章の番号 1）から開く。本文の先頭（最初の章）は、読み込めない
    await openAndSettle(page, testInfo, 'F-03', VALID_POSITION);
    const before = await eventCount(page);

    await goToStart(page);
    await quiet(page);

    const events = (await recordedEvents(page)).slice(before);
    const errors = events.flatMap((event) => (event.type === 'error' ? [event.error] : []));
    expect(errors.map((error) => error.code)).toStrictEqual(['ENGINE']);
    expect(
      jumpsOf(events.flatMap((event) => (event.type === 'relocate' ? [event.relocation] : []))),
      'jump は届かない',
    ).toStrictEqual([]);
    const unexpected = pageErrors
      .filter((error) => !isFailedChapterError(error) && classifyPageError(error) === 'unknown')
      .map((error) => error.stack ?? error.message);
    expect(unexpected, '既知の例外のほかに、捕まえていない例外が出ていない').toStrictEqual([]);
  });
});

test.describe('FoliateEngine：頁めくり・章の移動（next・prev・nextSection・prevSection）', () => {
  registerPageErrorGuard();

  test('next：頁をめくる。通知の cause は user で、jump は混ざらない。prev で戻る @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, testInfo, 'F-03');
    const before = await eventCount(page);

    await turn(page, 'next');
    await quiet(page);

    const forward = await relocationsSince(page, before);
    expect(forward.map((relocation) => relocation.cause)).toContain('user');
    expect(jumpsOf(forward), 'jump は混ざらない').toStrictEqual([]);
    await expectNotInViewport(page, FIRST_PARAGRAPH, '先頭の段落は、画面から出る');

    const mid = await eventCount(page);
    await turn(page, 'prev');
    await quiet(page);

    const backward = await relocationsSince(page, mid);
    expect(backward.map((relocation) => relocation.cause)).toContain('user');
    expect(jumpsOf(backward), 'jump は混ざらない').toStrictEqual([]);
    await expectInViewport(page, FIRST_PARAGRAPH, '前の頁へ戻って、先頭の段落が出る');
  });

  test('章末まで next を続けると、次の章の先頭へ移る。章をまたぐ通知も user で、jump は混ざらない @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, testInfo, 'F-03');
    const before = await eventCount(page);

    let turns = 0;
    const maxTurns = 60;
    let sectionIndex = 0;
    while (sectionIndex === 0 && turns < maxTurns) {
      await turn(page, 'next');
      turns += 1;
      const latest = (await relocationsSince(page, before)).at(-1);
      sectionIndex = latest?.sectionIndex ?? 0;
    }
    await quiet(page);

    expect(sectionIndex, `${String(maxTurns)}回以内に、第2章へ移る`).toBe(1);
    await expectInViewport(page, 'p-2-1', '次の章の先頭の段落が出る');
    const since = await relocationsSince(page, before);
    expect(jumpsOf(since), 'jump は混ざらない').toStrictEqual([]);
    const crossing = since.filter((relocation) => relocation.sectionIndex === 1);
    expect(
      crossing.map((relocation) => relocation.cause),
      '章をまたいだあとの通知に、user がある',
    ).toContain('user');
  });

  test('nextSection・prevSection：章が移る。通知の cause は user で、jump は混ざらない @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await openAndSettle(page, testInfo, 'F-03');
    const before = await eventCount(page);

    await turn(page, 'nextSection');
    await quiet(page);

    await expectInViewport(page, 'p-2-1', '第2章の先頭の段落が出る');
    const forward = await relocationsSince(page, before);
    expect(
      forward.filter((relocation) => relocation.sectionIndex === 1).map((r) => r.cause),
    ).toContain('user');
    expect(jumpsOf(forward), 'jump は混ざらない').toStrictEqual([]);

    const mid = await eventCount(page);
    await turn(page, 'prevSection');
    await quiet(page);

    await expectInViewport(page, FIRST_PARAGRAPH, '第1章へ戻る');
    const backward = await relocationsSince(page, mid);
    expect(
      backward.filter((relocation) => relocation.sectionIndex === 0).map((r) => r.cause),
    ).toContain('user');
    expect(jumpsOf(backward), 'jump は混ざらない').toStrictEqual([]);
  });

  test('最初の章の手前の prevSection・最後の章の先の nextSection は、何も起きない @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    const opened = await openAndSettle(page, testInfo, 'F-03');
    const first = await eventCount(page);

    await turn(page, 'prevSection');
    await quiet(page);

    expect(await eventCount(page), '先頭の章：通知は届かない').toBe(first);
    await expectInViewport(page, FIRST_PARAGRAPH, '先頭の章のまま');

    await goToHref(page, hrefOf(opened.toc, '第3章 夜の窓'));
    await quiet(page);
    const last = await eventCount(page);

    await turn(page, 'nextSection');
    await quiet(page);

    expect(await eventCount(page), '最後の章：通知は届かない').toBe(last);
    await expectInViewport(page, 'p-3-1', '最後の章のまま');
  });

  test('縦書き（F-04）：nextSection で章が移り、cause は user。goToHref の jump は、1回だけ @AC-17', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    const opened = await openAndSettle(page, testInfo, 'F-04');
    const before = await eventCount(page);

    await turn(page, 'nextSection');
    await quiet(page);

    await expectInViewport(page, 'p-2-1', '縦書きでも、第2章の先頭の段落が出る');
    const turned = await relocationsSince(page, before);
    expect(
      turned.filter((relocation) => relocation.sectionIndex === 1).map((r) => r.cause),
    ).toContain('user');
    expect(jumpsOf(turned), 'jump は混ざらない').toStrictEqual([]);

    const mid = await eventCount(page);
    const result = await goToHref(page, hrefOf(opened.toc, '2.2 岬へ'));
    await quiet(page);

    expect(result.ok).toBe(true);
    await expectInViewport(page, 'p-2-15', '縦書きでも、節の先頭の段落が出る');
    expect(jumpsOf(await relocationsSince(page, mid)), 'jump は1回だけ').toHaveLength(1);
  });
});

test.describe('FoliateEngine：移動の呼ぶ順（1つずつ、呼んだ順に動く）', () => {
  registerPageErrorGuard();

  test('頁めくり（next）を待たずに呼んだ goToHref は、捨てられず、移動先が出る。jump は1回 @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    const opened = await openAndSettle(page, testInfo, 'F-03');
    const before = await eventCount(page);
    const target = hrefOf(opened.toc, '第3章 夜の窓');

    const moved = await page.evaluate(async (href) => {
      const { engine } = window.engineHarness;
      const turned = engine.next(); // 待たない。foliate-js は、頁めくりの最中の goTo を、何も言わずに捨てる
      const result = await engine.goToHref(href);
      await turned;
      return result;
    }, target);
    await quiet(page);

    expect(moved.ok, 'goToHref は成功で返る').toBe(true);
    await expectInViewport(page, 'p-3-1', '移動先の段落が出る（捨てられていない）');
    expect(jumpsOf(await relocationsSince(page, before)), 'jump は1回だけ').toHaveLength(1);
  });

  test('待たずに続けて呼んだ2つの移動：あとの移動先が残り、jump は呼んだ順に届く @AC-11', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    const opened = await openAndSettle(page, testInfo, 'F-03');
    const before = await eventCount(page);
    const targets = [hrefOf(opened.toc, '第2章 海沿いの道'), hrefOf(opened.toc, '第3章 夜の窓')];

    const results = await page.evaluate(async (hrefs) => {
      const { engine } = window.engineHarness;
      const [first, second] = hrefs;
      if (first === undefined || second === undefined) throw new Error('移動先が足りない');
      // どちらも待たずに呼ぶ
      const firstMove = engine.goToHref(first);
      const secondMove = engine.goToHref(second);
      return Promise.all([firstMove, secondMove]);
    }, targets);
    await quiet(page);

    expect(
      results.map((result) => result.ok),
      'どちらも成功で返る',
    ).toStrictEqual([true, true]);
    await expectInViewport(page, 'p-3-1', 'あとの移動先が、最後に出る');
    expect(
      jumpsOf(await relocationsSince(page, before)).map((jump) => jump.sectionIndex),
      'jump は、呼んだ順（第2章、第3章）に届く',
    ).toStrictEqual([1, 2]);
  });

  test('待たずに続けて呼んだ goToHref と goToStart：あとの goToStart が残り、jump は呼んだ順に届く @AC-04', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    const opened = await openAndSettle(page, testInfo, 'F-03');
    const before = await eventCount(page);
    const target = hrefOf(opened.toc, '第3章 夜の窓');

    const result = await page.evaluate(async (href) => {
      const { engine } = window.engineHarness;
      // どちらも待たずに呼ぶ
      const move = engine.goToHref(href);
      const start = engine.goToStart();
      const [moved] = await Promise.all([move, start]);
      return moved;
    }, target);
    await quiet(page);

    expect(result.ok, 'goToHref は成功で返る').toBe(true);
    await expectInViewport(
      page,
      FIRST_PARAGRAPH,
      'あとの goToStart の行き先（本文の先頭）が、最後に出る',
    );
    expect(
      jumpsOf(await relocationsSince(page, before)).map((jump) => jump.sectionIndex),
      'jump は、呼んだ順（第3章、本文の先頭）に届く',
    ).toStrictEqual([2, 0]);
  });
});
