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
  goToHref,
  openBook,
  quiet,
  recordedRelocations,
  relocationsSince,
  turn,
  type EngineScreen,
} from './support/engine-harness.ts';
import { registerPageErrorGuard } from './support/sp02-common.ts';

// アダプタ（FoliateEngine。M3-06f）の、章名（`Relocation.chapterTitle`）。詳細設計§5.4「章名」、テスト計画書§5.6。
// 章名は、その通知の `cfi`（保存する位置）にある、目次の項目の名前になる。実物の foliate-js を、Chromium で、アダプタを
// 通して動かす。
//
// 規則の確かめかたは、2つある。①実物の本（F-03）：目次の項目へ移動して、項目の場所（`jump` の `cfi`）を集め、読み進めて
// 届く通知のすべてで、章名が「通知の `cfi` と同じか手前にある項目のうち、いちばん後ろの名前」になることを見る。規則は、
// `compareCfi` と、項目の場所だけで書く。②作り物の文書（このファイルの後半）：画面の大きさに依らず、決まった形を作れる。
//
// あえてやらなかったこと：
// - 頁の数や、頁ごとの章名の並びを、断定すること。フォントと画面の大きさで変わる。確かめるのは、「通知の位置と、章名が、
//   食い違わないこと」と、不具合（#152）が出た大きさ（1280×800）で、章の先頭の頁が、章の名前になること。
// - 目次の走査を、試験の中で作り直すこと。アダプタと同じ書き方になり、同じ間違いも、同じように通ってしまう。位置の
//   先後だけで書いた規則と照らす。
// - 画面の大きさを、タイトルに埋め込んだ1つの試験で回すこと。`pnpm check:trace` が、タイトルを、そのまま文字列として
//   読むため。大きさごとに、別の試験にする。

/** 目次の項目（F-03）。読む順。 */
const LABELS = [
  '第1章 港の朝',
  '第2章 海沿いの道',
  '2.1 砂浜',
  '2.2 岬へ',
  '2.3 帰りの船',
  '第3章 夜の窓',
] as const;

type Label = (typeof LABELS)[number];

/** 第2章の先頭の頁に、節（2.1）の見出しが入る大きさ（不具合 #152 が出た、UI の試験と同じ大きさ）。 */
const WIDE: EngineScreen = { width: 1280, height: 800 };
/** 既定の大きさ（SP-00〜SP-02 の試験と同じ）。 */
const MIDDLE: EngineScreen = { width: 800, height: 600 };
/** 小さい画面。頁が多く、節の見出しが、頁の途中に来る頁と、先頭に来る頁が、どちらも出る。 */
const SMALL: EngineScreen = { width: 480, height: 360 };

/** 頁を進める回数の上限。第3章へ入るまでに、これを超えたら、止まらない不具合として失敗にする。 */
const MAX_TURNS = 80;

/** 目次の見出しを、読む順に並べる。階層の中も、親のあとに続けて並べる。 */
function labelsOf(toc: TocItem[]): string[] {
  return toc.flatMap((item) => [item.label, ...labelsOf(item.children)]);
}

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
  lastLocation?: string,
): Promise<EngineOpened> {
  const result = await openBook(page, engineBookUrl(testInfo, 'F-03'), lastLocation);
  if (!result.ok) throw new Error(`開けなかった：${JSON.stringify(result.error)}`);
  await quiet(page);
  return result.value;
}

/** 目次の項目の場所（移動先の始点の位置）。 */
interface Anchor {
  label: Label;
  cfi: string;
}

/** 目次の項目へ、読む順に移動し、`jump` の章名と、場所（`jump` の位置）を集める。 */
async function visitEveryItem(
  page: Page,
  toc: TocItem[],
): Promise<{ anchors: Anchor[]; jumpTitles: Record<string, string | null> }> {
  expect(labelsOf(toc), 'F-03 の目次は、この試験が前提にしている項目と順').toStrictEqual([
    ...LABELS,
  ]);
  const anchors: Anchor[] = [];
  const jumpTitles: Record<string, string | null> = {};
  for (const label of LABELS) {
    const before = await eventCount(page);
    const moved = await goToHref(page, hrefOf(toc, label));
    await quiet(page);
    expect(moved.ok, `${label} へ移動できる`).toBe(true);
    const jumps = (await relocationsSince(page, before)).filter(
      (relocation) => relocation.cause === 'jump',
    );
    const [jump] = jumps;
    expect(jumps, `${label} へ移動した jump は1回`).toHaveLength(1);
    if (jump === undefined) throw new Error('jump が届かなかった');
    anchors.push({ label, cfi: jump.cfi });
    jumpTitles[label] = jump.chapterTitle;
  }
  return { anchors, jumpTitles };
}

/** 項目ごとの、期待する章名。移動先は項目の見出しなので、章名は、その項目の名前になる。 */
const EXPECTED_JUMP_TITLES: Record<Label, Label> = {
  '第1章 港の朝': '第1章 港の朝',
  '第2章 海沿いの道': '第2章 海沿いの道',
  '2.1 砂浜': '2.1 砂浜',
  '2.2 岬へ': '2.2 岬へ',
  '2.3 帰りの船': '2.3 帰りの船',
  '第3章 夜の窓': '第3章 夜の窓',
};

/**
 * 通知の位置にある項目の名前（期待値）。項目の場所が、通知の位置と同じか手前のものの、いちばん後ろ。
 * 比べるのは `compareCfi`（文書の順）。目次の走査は、ここでは作らない。
 */
async function expectedTitles(
  page: Page,
  anchors: Anchor[],
  cfis: string[],
): Promise<(Label | null)[]> {
  const counts = await page.evaluate(
    ({ places, targets }) => {
      const { engine } = window.engineHarness;
      return targets.map(
        (target) =>
          places.filter((place) => engine.compareCfi(place as never, target as never) <= 0).length,
      );
    },
    { places: anchors.map((anchor) => anchor.cfi), targets: cfis },
  );
  return counts.map((count) => anchors[count - 1]?.label ?? null);
}

/** これまでに届いた位置の通知のすべてで、章名が、通知の位置にある項目の名前になっている。 */
async function expectTitlesFollowPositions(page: Page, anchors: Anchor[]): Promise<Relocation[]> {
  const relocations = await recordedRelocations(page);
  expect(relocations.length, '通知が届いている').toBeGreaterThan(0);
  const expected = await expectedTitles(
    page,
    anchors,
    relocations.map((relocation) => relocation.cfi),
  );
  expect(
    relocations.map((relocation) => relocation.chapterTitle),
    '章名は、通知の位置（cfi）にある項目の名前',
  ).toStrictEqual(expected);
  return relocations;
}

/** 第2章の先頭から、頁を1つずつ進めて、第3章へ入るまで読む。 */
async function readThroughChapterTwo(page: Page, toc: TocItem[]): Promise<number> {
  const moved = await goToHref(page, hrefOf(toc, '第2章 海沿いの道'));
  expect(moved.ok).toBe(true);
  await quiet(page);
  let turns = 0;
  let sectionIndex = 1;
  while (sectionIndex === 1 && turns < MAX_TURNS) {
    const before = await eventCount(page);
    await turn(page, 'next');
    turns += 1;
    await quiet(page);
    sectionIndex = (await relocationsSince(page, before)).at(-1)?.sectionIndex ?? 1;
  }
  expect(sectionIndex, `${String(MAX_TURNS)}回以内に、第3章へ入る`).toBe(2);
  return turns;
}

async function checkJumpTitles(
  page: Page,
  testInfo: TestInfo,
  screen: EngineScreen,
): Promise<void> {
  await bootEngine(page, screen);
  const opened = await openAndSettle(page, testInfo);

  const { jumpTitles } = await visitEveryItem(page, opened.toc);

  expect(jumpTitles, '目次の項目へ移動すると、章名は、その項目の名前').toStrictEqual(
    EXPECTED_JUMP_TITLES,
  );
}

async function checkReadingThrough(
  page: Page,
  testInfo: TestInfo,
  screen: EngineScreen,
): Promise<void> {
  await bootEngine(page, screen);
  const opened = await openAndSettle(page, testInfo);
  const { anchors } = await visitEveryItem(page, opened.toc);

  const turns = await readThroughChapterTwo(page, opened.toc);

  const relocations = await expectTitlesFollowPositions(page, anchors);
  const titlesWhileReading = relocations
    .filter((relocation) => relocation.cause === 'user' && relocation.sectionIndex === 1)
    .map((relocation) => relocation.chapterTitle);
  expect(
    titlesWhileReading.length,
    `頁を ${String(turns)} 回めくって、第2章の通知が届く`,
  ).toBeGreaterThan(0);
  // 節の見出しを過ぎた頁の通知が、実際に届いている（読み進めた頁が、見出しの手前で終わっていない）。
  // 章の名前が、届いた通知の中に出る順は、断定しない。章をまたぐとき、foliate-js は、いったん、その章の先頭の位置を
  // 通知する（`user`。章の先頭なので、章の名前でよい）。順の正しさは、上の「位置にある項目」の規則が、すべての通知で見る
  expect(
    [...new Set(titlesWhileReading)],
    '第2章を読み進めて、節（2.1・2.2・2.3）の見出しを過ぎた頁の通知が、届く',
  ).toEqual(expect.arrayContaining(['2.1 砂浜', '2.2 岬へ', '2.3 帰りの船']));
}

test.describe('FoliateEngine：章名（目次の項目へ移動したとき）', () => {
  registerPageErrorGuard();

  test('800×600：目次の項目へ移動すると、jump の章名は、その項目の名前になる @AC-07', async ({
    page,
  }, testInfo) => {
    await checkJumpTitles(page, testInfo, MIDDLE);
  });

  test('1280×800：目次の項目へ移動すると、jump の章名は、その項目の名前になる。第2章の先頭の頁に節の見出しが入っても、第2章の名前 @AC-07', async ({
    page,
  }, testInfo) => {
    await checkJumpTitles(page, testInfo, WIDE);
  });

  test('480×360：目次の項目へ移動すると、jump の章名は、その項目の名前になる @AC-07', async ({
    page,
  }, testInfo) => {
    await checkJumpTitles(page, testInfo, SMALL);
  });
});

test.describe('FoliateEngine：章名（頁を進めて読むとき）', () => {
  registerPageErrorGuard();

  test('1280×800：第2章を頁ごとに読み進めても、届く通知のすべてで、章名は、通知の位置にある項目の名前になる @AC-07', async ({
    page,
  }, testInfo) => {
    await checkReadingThrough(page, testInfo, WIDE);
  });

  test('480×360：第2章を頁ごとに読み進めても、届く通知のすべてで、章名は、通知の位置にある項目の名前になる @AC-07', async ({
    page,
  }, testInfo) => {
    // 小さい画面は、頁が多い。頁を1つめくるたびに、通知が静かになるのを待つので（`quiet`）、Linux で約17秒、macOS の
    // CI で約31秒かかり、既定の30秒を超える（#154 の CI で、30秒を、わずかに超えて落ちた）。この試験だけ、制限を3倍にする。
    // あえてやらなかったこと：頁ごとの待ちを短くすること。章をまたぐときの一時的な通知や、組み直しの通知が遅れて届くのを
    // 取りこぼし、「届く通知のすべて」で見る、という、この試験の肝が崩れる。試験をやめることも、しない（節の見出しが、
    // 頁の途中に来る頁と、先頭に来る頁の、どちらも出るのは、この大きさだけ）。エンジンの試験すべての制限を伸ばすことも、
    // しない（止まった試験の失敗が、すべて遅くなる）。
    test.slow(true, '480×360 は頁が多く、macOS の CI で、既定の30秒を超える');
    await checkReadingThrough(page, testInfo, SMALL);
  });

  test('1280×800：保存した位置で開き直しても、最初の通知から、章名は、通知の位置にある項目の名前になる @AC-07 @AC-29', async ({
    page,
  }, testInfo) => {
    await bootEngine(page, WIDE);
    const opened = await openAndSettle(page, testInfo);
    const { anchors } = await visitEveryItem(page, opened.toc);
    const saved = anchors.find((anchor) => anchor.label === '2.2 岬へ');
    if (saved === undefined) throw new Error('2.2 の場所が集まらなかった');

    await closeBook(page);
    const reopened = await openAndSettle(page, testInfo, saved.cfi);

    expect(reopened.positionRestore).toBe('restored');
    const relocations = await expectTitlesFollowPositions(page, anchors);
    expect(
      relocations.at(-1)?.chapterTitle,
      '開き直して落ち着いた位置の章名は、2.2 の見出しの頁',
    ).toMatch(/^(2\.1 砂浜|2\.2 岬へ)$/);
  });
});

/**
 * 本を開いた直後に、目次の項目が指す要素を引く道具（`getTOCFragment`）を、本から外す細工を、ページに入れる。以後の `open` に効く。
 * `foliate-view` の `open` を包み、foliate-js 自身の目次の準備が済んだあと（アダプタが、章名の道具を作る前）に外す。
 * foliate-js が作る本は、どの形式（EPUB・MOBI・FB2・CBZ・PDF）も、この道具を持つので、道具が足りない本は、こう作るしかない。
 */
async function removeTocFragmentToolOnOpen(page: Page): Promise<void> {
  await page.evaluate(() => {
    interface ToollessView {
      book: object;
      open: (this: ToollessView, url: string) => Promise<void>;
    }
    const constructor = customElements.get('foliate-view');
    if (constructor === undefined) throw new Error('foliate-view が登録されていない');
    const prototype = constructor.prototype as ToollessView;
    const original = prototype.open;
    prototype.open = async function (this: ToollessView, url: string): Promise<void> {
      await original.call(this, url);
      Object.defineProperty(this.book, 'getTOCFragment', { value: undefined });
    };
  });
}

test.describe('FoliateEngine：章名（目次を引く道具が足りない本）', () => {
  registerPageErrorGuard();

  test('目次の項目が指す要素を引く道具（getTOCFragment）が足りない本でも、開けて、届く通知の章名は、空の文字列でなく null になる @AC-07', async ({
    page,
  }, testInfo) => {
    await bootEngine(page);
    await removeTocFragmentToolOnOpen(page);
    const opened = await openAndSettle(page, testInfo);
    const before = await eventCount(page);

    const moved = await goToHref(page, hrefOf(opened.toc, '第2章 海沿いの道'));
    await quiet(page);

    expect(moved.ok, '道具が足りなくても、目次の項目へ移動できる').toBe(true);
    const jumps = (await relocationsSince(page, before)).filter(
      (relocation) => relocation.cause === 'jump',
    );
    expect(jumps, '移動した jump が届く').toHaveLength(1);
    const relocations = await recordedRelocations(page);
    expect(
      relocations.map((relocation) => relocation.chapterTitle),
      '開いたときの通知も、移動の通知も、章名は null',
    ).toStrictEqual(relocations.map(() => null));
  });
});

// ---------------------------------------------------------------------------------------------
// 作り物の文書：章名を決める部品（chapter-titles.ts）を、ページの中で、直接動かす。
// 画面の大きさに依らず、決まった形（見出しを包む要素、空白だけの文字列、空の目印）を作れる。
// ---------------------------------------------------------------------------------------------

/** 部品の置き場所。Vite の root は src/renderer。 */
const CHAPTER_TITLES_URL = '/adapters/foliate/chapter-titles.ts';

/** 作り物の目次の項目。 */
interface FakeTocItem {
  label: string;
  href: string;
  subitems?: FakeTocItem[];
}

/**
 * 位置の指定。`element` は、その要素の中の、`offset` 番目の子の手前（要素の頭は 0）。`text` は、その要素の最初の文字列の、
 * `offset` 文字目。範囲の終わりは、いつも本文の終わり（見えている範囲は、頁の終わりまで届く）。
 */
type FakePosition = { element: string; offset: number } | { text: string; offset: number };

interface FakeScenario {
  toc: FakeTocItem[];
  /** spine の章の id（目次の `href` のファイルの部分）。 */
  sections: string[];
  /** 表示している章の番号。 */
  index: number;
  /** 表示している章の `<body>` の中身。 */
  body: string;
  /** 位置。`null` は、位置が無い通知。 */
  position: FakePosition | null;
}

interface FakeResult {
  /** 決まった章名。部品が作れないときは、`'<道具なし>'`。 */
  title: string | null;
  /** 渡した範囲が、呼び出しのあとも、同じか（始点も終わりも）。範囲を渡さないときは `null`。 */
  rangeUnchanged: boolean | null;
}

/** 作り物の文書の、決めた位置にある項目の名前と、渡した範囲が動かなかったか。 */
async function runInFakeDocument(page: Page, scenario: FakeScenario): Promise<FakeResult> {
  await page.goto('/');
  return page.evaluate(
    async ({ url, target }) => {
      const { createChapterTitles } = (await import(
        url
      )) as typeof import('../../src/renderer/adapters/foliate/chapter-titles.ts');
      const doc = new DOMParser().parseFromString(
        `<!doctype html><html><body>${target.body}</body></html>`,
        'text/html',
      );
      const titles = await createChapterTitles({
        toc: target.toc,
        sections: target.sections.map((id) => ({ id })),
        splitTOCHref: (href) => href?.split('#') ?? [],
        getTOCFragment: (owner, id) => (id === undefined ? null : owner.getElementById(id)),
      });
      if (titles === null) return { title: '<道具なし>', rangeUnchanged: null };
      if (target.position === null) {
        return { title: titles.titleAt(target.index, undefined), rangeUnchanged: null };
      }

      const range = doc.createRange();
      const position = target.position;
      if ('element' in position) {
        const element = doc.querySelector(position.element);
        if (element === null) throw new Error(`${position.element} が無い`);
        range.setStart(element, position.offset);
      } else {
        const element = doc.querySelector(position.text);
        const node = element?.firstChild;
        if (node?.nodeType !== 3) throw new Error(`${position.text} の最初の子が、文字列ではない`);
        range.setStart(node, position.offset);
      }
      range.setEnd(doc.body, doc.body.childNodes.length);
      const before = [range.startContainer, range.startOffset, range.endContainer, range.endOffset];
      const title = titles.titleAt(target.index, range);
      const after = [range.startContainer, range.startOffset, range.endContainer, range.endOffset];
      return { title, rangeUnchanged: before.every((value, i) => value === after[i]) };
    },
    { url: CHAPTER_TITLES_URL, target: scenario },
  );
}

/** 作り物の文書の、決めた位置にある項目の名前。部品が作れないときは、`'<道具なし>'`。 */
async function titleInFakeDocument(page: Page, scenario: FakeScenario): Promise<string | null> {
  return (await runInFakeDocument(page, scenario)).title;
}

/** 章A（節A1・節A2を持つ）と、章B の目次。 */
const FAKE_TOC: FakeTocItem[] = [
  {
    label: '章A',
    href: 'a.xhtml',
    subitems: [
      { label: '節A1', href: 'a.xhtml#s1' },
      { label: '節A2', href: 'a.xhtml#s2' },
    ],
  },
  { label: '章B', href: 'b.xhtml#bs' },
];

const FAKE_SECTIONS = ['a.xhtml', 'b.xhtml'];

/** 平らな章（見出しと段落が、本文の直下に並ぶ）。 */
const FLAT_BODY = [
  '<h1 id="a">章A</h1>',
  '<p id="p1">一つ目の段落</p>',
  '<h2 id="s1">節A1</h2>',
  '<p id="p2">二つ目の段落</p>',
  '<h2 id="s2">節A2</h2>',
  '<p id="p3">三つ目の段落</p>',
].join('\n');

/**
 * 頁に描かれる要素（文字を持たない）。HTML の埋め込みコンテンツのうち、audio（操作の部品が無いと描かれない）と、
 * math（中に文字がある）を除いたもの。外側の要素の `id` は `pic`。picture は、中の img で止まる。
 */
const DRAWN_ELEMENTS: Record<string, string> = {
  img: '<img id="pic" alt="">',
  picture: '<picture id="pic"><img alt=""></picture>',
  svg: '<svg id="pic" width="10" height="10"></svg>',
  video: '<video id="pic"></video>',
  canvas: '<canvas id="pic"></canvas>',
  object: '<object id="pic"></object>',
  embed: '<embed id="pic">',
  iframe: '<iframe id="pic"></iframe>',
};

test.describe('章名を決める部品（作り物の文書）', () => {
  registerPageErrorGuard();

  test('節の見出しが、見えている範囲の始点より後ろにあるあいだは、手前の項目の名前（範囲の終わりまでに、節が2つ入っていても） @AC-07', async ({
    page,
  }) => {
    const title = await titleInFakeDocument(page, {
      toc: FAKE_TOC,
      sections: FAKE_SECTIONS,
      index: 0,
      body: FLAT_BODY,
      position: { text: '#p1', offset: 0 },
    });

    expect(title).toBe('章A');
  });

  test('始点が、節の見出しの文字の先頭・途中・要素の頭にあるとき、その節の名前 @AC-07', async ({
    page,
  }) => {
    const at = async (position: FakePosition): Promise<string | null> =>
      titleInFakeDocument(page, {
        toc: FAKE_TOC,
        sections: FAKE_SECTIONS,
        index: 0,
        body: FLAT_BODY,
        position,
      });

    expect(await at({ text: '#s1', offset: 0 }), '見出しの文字の先頭').toBe('節A1');
    expect(await at({ text: '#s1', offset: 2 }), '見出しの文字の途中').toBe('節A1');
    expect(await at({ element: '#s2', offset: 0 }), '見出しの要素の頭').toBe('節A2');
    expect(await at({ text: '#p2', offset: 0 }), '見出しのすぐ後ろの段落').toBe('節A1');
  });

  test('見出しを包む要素の頭が、始点のとき、その見出しの名前（包む要素の頭と、見出しの頭を、別の点として数えない） @AC-07', async ({
    page,
  }) => {
    const title = await titleInFakeDocument(page, {
      toc: FAKE_TOC,
      sections: FAKE_SECTIONS,
      index: 0,
      body: [
        '<h1 id="a">章A</h1>',
        '<section id="w1"><h2 id="s1">節A1</h2><p>段落</p></section>',
        '<section id="w2"><h2 id="s2">節A2</h2><p>段落</p></section>',
      ].join('\n'),
      position: { element: '#w2', offset: 0 },
    });

    expect(title).toBe('節A2');
  });

  test('見出しの前に、空白だけの文字列（改行・インデント）があっても、その見出しの名前 @AC-07', async ({
    page,
  }) => {
    const title = await titleInFakeDocument(page, {
      toc: FAKE_TOC,
      sections: FAKE_SECTIONS,
      index: 0,
      body: [
        '<h1 id="a">章A</h1>',
        '<section id="w1">\n    <h2 id="s1">節A1</h2>\n    <p>段落</p>\n</section>',
        '<h2 id="s2">節A2</h2>',
      ].join('\n'),
      position: { element: '#w1', offset: 0 },
    });

    expect(title).toBe('節A1');
  });

  test('目次の項目が指す要素が空（目印だけ）でも、目印を含む要素の頭からは、その項目の名前。目印より前の段落は、手前の項目の名前 @AC-07', async ({
    page,
  }) => {
    const at = async (position: FakePosition): Promise<string | null> =>
      titleInFakeDocument(page, {
        toc: FAKE_TOC,
        sections: FAKE_SECTIONS,
        index: 0,
        body: [
          '<h1 id="a">章A</h1>',
          '<p id="p1">一つ目の段落</p>',
          '<section id="w1"><a id="s1"></a><p id="p2">二つ目の段落</p></section>',
          '<h2 id="s2">節A2</h2>',
        ].join('\n'),
        position,
      });

    expect(await at({ element: '#w1', offset: 0 }), '目印を含む要素の頭').toBe('節A1');
    expect(await at({ text: '#p1', offset: 0 }), '目印より前の段落').toBe('章A');
  });

  test('本文の中の script・style の文字を、最初の文字として数えない @AC-07', async ({ page }) => {
    const title = await titleInFakeDocument(page, {
      toc: FAKE_TOC,
      sections: FAKE_SECTIONS,
      index: 0,
      body: [
        '<h1 id="a">章A</h1>',
        '<section id="w1"><style>p { color: red; }</style><script>var x = 1;</script><h2 id="s1">節A1</h2></section>',
        '<h2 id="s2">節A2</h2>',
      ].join('\n'),
      position: { element: '#w1', offset: 0 },
    });

    expect(title).toBe('節A1');
  });

  test('始点の頁が、絵（img・svg など、描かれる要素）から始まるとき、そのあとに節の見出しが続いても、始点にある項目の名前（あとの見出しの名前にしない） @AC-07', async ({
    page,
  }) => {
    // 始点は、絵の手前（絵を包む要素の頭）と、絵の中（絵の要素の頭）の、2通り。どちらも、見出しは、始点より後ろ
    const at = async (markup: string, element: string): Promise<string | null> =>
      titleInFakeDocument(page, {
        toc: FAKE_TOC,
        sections: FAKE_SECTIONS,
        index: 0,
        body: [
          '<h1 id="a">章A</h1>',
          `<div id="illustration">\n  ${markup}\n</div>`,
          '<h2 id="s1">節A1</h2>',
          '<p id="p2">二つ目の段落</p>',
          '<h2 id="s2">節A2</h2>',
        ].join('\n'),
        position: { element, offset: 0 },
      });

    for (const [name, markup] of Object.entries(DRAWN_ELEMENTS)) {
      expect(await at(markup, '#illustration'), `${name}：絵を包む要素の頭`).toBe('章A');
      expect(await at(markup, '#pic'), `${name}：絵の要素の頭`).toBe('章A');
    }
  });

  test('絵から始まる節は、目次の項目が、絵を含む要素を指すときも、絵の要素そのもの（picture の中の img も）を指すときも、始点が、その手前の点なら、その節の名前 @AC-07', async ({
    page,
  }) => {
    // 本文の直下の、2番目の子（改行）のあと = 節（絵）の手前
    const at = async (section: string): Promise<string | null> =>
      titleInFakeDocument(page, {
        toc: FAKE_TOC,
        sections: FAKE_SECTIONS,
        index: 0,
        body: ['<h1 id="a">章A</h1>', section, '<h2 id="s2">節A2</h2>'].join('\n'),
        position: { element: 'body', offset: 2 },
      });

    expect(
      await at('<section id="s1"><img alt=""><h2>節A1</h2></section>'),
      '項目が、絵を含む要素を指す',
    ).toBe('節A1');
    expect(await at('<img id="s1" alt=""><h2>節A1</h2>'), '項目が、絵の要素そのものを指す').toBe(
      '節A1',
    );
    expect(
      await at('<picture><source><img id="s1" alt=""></picture><h2>節A1</h2>'),
      '項目が、picture の中の img を指す',
    ).toBe('節A1');
  });

  test('線（hr）・改行（br）・音声（audio。操作の部品が無いと描かれない）は、描かれる要素として数えず、そのあとの見出しの名前 @AC-07', async ({
    page,
  }) => {
    const markups: Record<string, string> = {
      hr: '<hr>',
      br: '<br>',
      audio: '<audio></audio>',
    };

    for (const [name, markup] of Object.entries(markups)) {
      const title = await titleInFakeDocument(page, {
        toc: FAKE_TOC,
        sections: FAKE_SECTIONS,
        index: 0,
        body: [
          '<h1 id="a">章A</h1>',
          `<div id="gap">${markup}</div>`,
          '<h2 id="s1">節A1</h2>',
          '<p id="p2">二つ目の段落</p>',
          '<h2 id="s2">節A2</h2>',
        ].join('\n'),
        position: { element: '#gap', offset: 0 },
      });

      expect(title, name).toBe('節A1');
    }
  });

  test('始点が、要素の子と子のあいだにあるとき、その点より手前の内容（絵も、文字列も）は数えず、点より後ろの最初の内容から数える @AC-07', async ({
    page,
  }) => {
    // 本文の直下の、4番目の子（絵・改行・章の見出し・改行）のあと = 節A1 の見出しの手前。手前に、絵と文字列がある
    const title = await titleInFakeDocument(page, {
      toc: FAKE_TOC,
      sections: FAKE_SECTIONS,
      index: 0,
      body: [
        '<img id="cover" alt="">',
        '<h1 id="a">章A</h1>',
        '<h2 id="s1">節A1</h2>',
        '<p id="p2">二つ目の段落</p>',
        '<h2 id="s2">節A2</h2>',
      ].join('\n'),
      position: { element: 'body', offset: 4 },
    });

    expect(title).toBe('節A1');
  });

  test('始点より後ろに、文字が1つも無いとき（画像だけの頁・本文の終わり）も、例外にならず、始点にある項目の名前 @AC-07', async ({
    page,
  }) => {
    const imageOnly = await titleInFakeDocument(page, {
      toc: [{ label: '表紙', href: 'cover.xhtml' }],
      sections: ['cover.xhtml'],
      index: 0,
      body: '<img id="pic" alt="">',
      position: { element: '#pic', offset: 0 },
    });
    const atEnd = await titleInFakeDocument(page, {
      toc: FAKE_TOC,
      sections: FAKE_SECTIONS,
      index: 0,
      body: FLAT_BODY,
      position: { element: '#p3', offset: 1 },
    });

    expect(imageOnly, '画像だけの章').toBe('表紙');
    expect(atEnd, '最後の文字列を過ぎた始点').toBe('節A2');
  });

  test('渡された範囲を、動かさない（始点が、最初の文字の場所より手前でも、始点も終わりも、そのまま） @AC-07', async ({
    page,
  }) => {
    const result = await runInFakeDocument(page, {
      toc: FAKE_TOC,
      sections: FAKE_SECTIONS,
      index: 0,
      body: [
        '<h1 id="a">章A</h1>',
        '<section id="w1">\n    <h2 id="s1">節A1</h2>\n    <p>段落</p>\n</section>',
        '<h2 id="s2">節A2</h2>',
      ].join('\n'),
      position: { element: '#w1', offset: 0 },
    });

    expect(result.title, '始点は、見出しの文字の頭にそろえて判定する').toBe('節A1');
    expect(result.rangeUnchanged, '渡した範囲は、paginator が持ち続ける範囲。動かさない').toBe(
      true,
    );
  });

  test('章の中に、位置より前の項目が無いとき、手前の章の最後の項目を引き継ぐ。見出しに届いたら、その章の名前 @AC-07', async ({
    page,
  }) => {
    const at = async (position: FakePosition): Promise<string | null> =>
      titleInFakeDocument(page, {
        toc: FAKE_TOC,
        sections: FAKE_SECTIONS,
        index: 1,
        body: '<p id="intro">導入</p>\n<h1 id="bs">章B</h1>\n<p id="p1">段落</p>',
        position,
      });

    expect(await at({ text: '#intro', offset: 0 }), '見出しより前').toBe('節A2');
    expect(await at({ text: '#bs', offset: 0 }), '見出しの頭').toBe('章B');
    expect(await at({ text: '#p1', offset: 0 }), '見出しより後').toBe('章B');
  });

  test('目次の最初の項目より前の章（項目も、引き継ぐ項目も無い）と、位置が無い通知は、null @AC-07', async ({
    page,
  }) => {
    const beforeToc = await titleInFakeDocument(page, {
      toc: [{ label: '章A', href: 'a.xhtml' }],
      sections: ['cover.xhtml', 'a.xhtml'],
      index: 0,
      body: '<p id="p1">表紙</p>',
      position: { text: '#p1', offset: 0 },
    });
    const noPosition = await titleInFakeDocument(page, {
      toc: FAKE_TOC,
      sections: FAKE_SECTIONS,
      index: 0,
      body: FLAT_BODY,
      position: null,
    });

    expect(beforeToc, '目次の最初の項目より前の章').toBeNull();
    expect(noPosition, '位置が無い').toBeNull();
  });

  test('目次を引く道具が足りない本（splitTOCHref・getTOCFragment・sections が無い）は、道具を作らない（章名は null になる） @AC-07', async ({
    page,
  }) => {
    await page.goto('/');

    const created = await page.evaluate(async (url) => {
      const { createChapterTitles } = (await import(
        url
      )) as typeof import('../../src/renderer/adapters/foliate/chapter-titles.ts');
      const toc = [{ label: '章A', href: 'a.xhtml' }];
      return {
        withoutSections: await createChapterTitles({
          toc,
          splitTOCHref: (href) => href?.split('#') ?? [],
          getTOCFragment: () => null,
        }),
        withoutSplit: await createChapterTitles({
          toc,
          sections: [{ id: 'a.xhtml' }],
          getTOCFragment: () => null,
        }),
        withoutFragment: await createChapterTitles({
          toc,
          sections: [{ id: 'a.xhtml' }],
          splitTOCHref: (href) => href?.split('#') ?? [],
        }),
        noBook: await createChapterTitles(undefined),
      };
    }, CHAPTER_TITLES_URL);

    expect(created).toStrictEqual({
      withoutSections: null,
      withoutSplit: null,
      withoutFragment: null,
      noBook: null,
    });
  });
});
