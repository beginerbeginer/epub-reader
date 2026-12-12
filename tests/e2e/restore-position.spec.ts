import { readFile } from 'node:fs/promises';
import { userdataFilePath } from '../../src/main/storage/data-layout.ts';
import { parseBookId, type BookId } from '../../src/shared/types/ids.ts';
import { bookFrameWith } from './support/book-host.ts';
import { activeGenerationRoot, readExpected } from './support/book-store.ts';
import { closeResult, importByDialog, withSources } from './support/library-flow.ts';
import { expect, test, type ReaderApp } from './support/reader-app.ts';

// 読書位置の保存と復元を、実Electronで確かめる（M3-12b）。本物のウインドウで、本を取り込んで開き、先へ読み進めると、位置が
// データフォルダ（`userdata/<bookId>.json`）に書かれる。アプリを閉じて開き直して、同じ本を開くと、同じ章・同じ進み具合・同じ
// 段落から読める。読んでいない本は、最初から読める。
// 保存の規則（待ち時間、`user`・`jump` だけを保存し `restore`・`layout` は保存しないこと、書き込みの順序、失敗の扱い）は、
// 単体試験（tests/unit/position-saver.test.ts・reader-service.test.ts）と、画面の試験（tests/ui/reader-position.spec.ts。メモリ用の
// 保存先）が確かめている。ここでは、偽物では確かめられない、次を見る：①本物のエンジン（foliate-js）の位置の通知が、本物の
// 保存先（preload・main・ファイル）まで届くこと、②ファイルに書かれた位置が、開き直したあとの、本物のエンジンの復元に使われる
// こと、③復元したことが、保存された位置を書き換えないこと。
//
// 動かし方は、人と同じ：キー操作（`Cmd+]` で次の章、`PageDown` で次の頁。UI設計書§6.2）で進める。エンジンの操作を、試験が
// 直接呼ばない。目印は、段落 ID が画面内にあるかで見る（テスト計画書§3.3）。どの段落が見えるかは、画面の大きさやフォントで
// 変わるので、期待する段落を決め打ちせず、進めたあとに見えている段落を、先に測る。
//
// あえてやらなかったこと：
// - 最初の 2 つの試験は、アプリを閉じる操作の途中で、待ち時間の中にある位置を書き切ること（終了時の保存待ち。M2-06）を
//   見ない。保存がファイルに現れるのを待ってから閉じる。終了の要求の途中で書き切ることは、最後の試験が見る（M2-06c）。
// - 強制終了からの復元（AC-25。R2）、復元できなかったこと・保存に失敗したことの通知（M3-15）。
// - 文字の大きさ・画面の幅を変えたあとの目印の保持（AC-13 の後半）。画面の試験とエンジン契約試験が、確かめている。
// - 縦書きの本の復元。エンジン契約試験が、SP-02 の条件で確かめている。実アプリの縦書きは、M3-08 と M3-17。
// - 位置の座標（`cfi` の文字列）の中身の確認。形は、エンジンが決める。ここでは、進み具合と章の題と、画面に見える段落で見る。

/** F-03・F-09 の期待値のうち、この試験が使う部分（テスト計画書§3.3）。 */
interface Expected {
  readonly title: string;
  readonly chapters: readonly {
    readonly title: string;
    readonly paragraphs: readonly { readonly id: string }[];
  }[];
}

/** 保存された位置（`userdata/<bookId>.json` の `position`）。 */
interface SavedPosition {
  readonly cfi: string;
  readonly progress: number;
  readonly chapterTitle: string | null;
  readonly updatedAt: string;
}

/** 保存が、ファイルに現れるのを待つ最長の時間（ミリ秒）。保存の待ち時間（1 秒。最長 5 秒）と、書き込みの時間に、余裕を足す。 */
const SAVE_WAIT_MS = 15_000;

/** 1 回のキー操作で、進み具合の表示が変わるのを待つ最長の時間（ミリ秒）。押し直しを含む。 */
const MOVE_WAIT_MS = 10_000;

/** キーを 1 回押して、進み具合の表示が変わるのを待つ時間（ミリ秒）。過ぎたら、押し直す。 */
const PRESS_WAIT_MS = 2_500;

/** 進み具合（0〜1）を、表示の百分率にする倍率。 */
const PERCENT = 100;

/** 次の章へ（UI設計書§6.2）。 */
const NEXT_SECTION_KEY = 'Meta+]';

/** 次の頁へ（UI設計書§6.2）。 */
const NEXT_PAGE_KEY = 'PageDown';

function isSavedPosition(value: unknown): value is SavedPosition {
  return (
    typeof value === 'object' &&
    value !== null &&
    'cfi' in value &&
    typeof value.cfi === 'string' &&
    'progress' in value &&
    typeof value.progress === 'number' &&
    'chapterTitle' in value &&
    (typeof value.chapterTitle === 'string' || value.chapterTitle === null) &&
    'updatedAt' in value &&
    typeof value.updatedAt === 'string'
  );
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

/** データフォルダの、その本の読書データから、保存された位置を読む。ファイルがない・位置がまだないときは `null`。 */
async function savedPosition(reader: ReaderApp, bookId: BookId): Promise<SavedPosition | null> {
  const generation = await activeGenerationRoot(reader.userDataDir);
  let text: string;
  try {
    text = await readFile(userdataFilePath(generation, bookId), 'utf8');
  } catch (error) {
    if (isMissingFile(error)) return null;
    throw error;
  }
  const stored: unknown = JSON.parse(text);
  if (typeof stored !== 'object' || stored === null || !('position' in stored)) return null;
  return isSavedPosition(stored.position) ? stored.position : null;
}

/** 蔵書のカード（書名で選ぶ）の、本の ID。 */
async function bookIdOf(reader: ReaderApp, title: string): Promise<BookId> {
  const card = reader.window.getByTestId('book-card').filter({ hasText: title });
  const parsed = parseBookId(await card.getAttribute('data-book-id'));
  if (!parsed.ok) throw new Error(`カードの本の ID が読めない：${title}`);
  return parsed.value;
}

/** 蔵書のカードを押して、読書の画面が出るまで待つ。 */
async function openBook(reader: ReaderApp, title: string): Promise<void> {
  await reader.window.getByTestId('book-card').filter({ hasText: title }).click();
  await expect(reader.window.getByTestId('reader-screen')).toBeVisible();
  await expect(reader.window.getByTestId('book-title')).toHaveText(title);
}

/**
 * キーを押して、進み具合の表示が変わる（動いた）のを待つ。窓口は、動いている間に来た移動を捨てるので（詳細設計§11.2）、
 * 表示が変わらないときは、押し直す。
 */
async function pressAndWait(reader: ReaderApp, key: string): Promise<void> {
  const progress = reader.window.getByTestId('progress');
  const before = (await progress.textContent()) ?? '';
  await expect(async () => {
    await reader.window.keyboard.press(key);
    await expect(progress).not.toHaveText(before, { timeout: PRESS_WAIT_MS });
  }).toPass({ timeout: MOVE_WAIT_MS });
}

/** 章の段落のうち、いま本文の領域（`reader-view`）に見えているものの ID（章の先頭から順）。 */
async function paragraphsInView(
  reader: ReaderApp,
  chapter: Expected['chapters'][number],
): Promise<string[]> {
  const first = chapter.paragraphs[0];
  if (first === undefined) throw new Error('章に段落がない');
  const view = await reader.window.getByTestId('reader-view').boundingBox();
  if (view === null) throw new Error('本文の領域が見つからない');
  const body = await bookFrameWith(reader.window, first.id);
  const visible: string[] = [];
  for (const paragraph of chapter.paragraphs) {
    const box = await body.locator(`#${paragraph.id}`).boundingBox();
    if (box === null) continue;
    const overlaps =
      box.x < view.x + view.width &&
      box.x + box.width > view.x &&
      box.y < view.y + view.height &&
      box.y + box.height > view.y;
    if (overlaps) visible.push(paragraph.id);
  }
  return visible;
}

/** 読書の画面の、章の題と進み具合の表示。 */
async function shownPlace(
  reader: ReaderApp,
): Promise<{ readonly chapterTitle: string; readonly progress: string }> {
  return {
    chapterTitle: (await reader.window.getByTestId('chapter-title').textContent()) ?? '',
    progress: (await reader.window.getByTestId('progress').textContent()) ?? '',
  };
}

/** 進み具合の表示（`48%`）の、百分率の数。 */
function percentOf(progress: string): number {
  return Number.parseInt(progress, 10);
}

/** 本を開いて、第 2 章へ進み、さらに 2 頁めくる。第 2 章の、先頭ではない場所に着く。着いた場所（表示と、見えている段落）を返す。 */
async function readIntoSecondChapter(
  reader: ReaderApp,
  expected: Expected,
): Promise<{
  readonly place: { readonly chapterTitle: string; readonly progress: string };
  readonly landmark: string;
}> {
  const chapter = expected.chapters[1];
  if (chapter === undefined) throw new Error('期待値に第 2 章がない');
  await pressAndWait(reader, NEXT_SECTION_KEY);
  await expect(reader.window.getByTestId('chapter-title')).toHaveText(chapter.title);
  await pressAndWait(reader, NEXT_PAGE_KEY);
  await pressAndWait(reader, NEXT_PAGE_KEY);
  const place = await shownPlace(reader);
  const visible = await paragraphsInView(reader, chapter);
  const landmark = visible[0];
  // 章の先頭の段落が見えていない = 先頭へ戻るだけの復元を、見逃さない目印になる
  if (landmark === undefined || landmark === chapter.paragraphs[0]?.id) {
    throw new Error(`第 2 章の先頭ではない場所に着いていない：${visible.join('、')}`);
  }
  return { place, landmark };
}

/** 読書の画面が、その場所（章の題・進み具合・目印の段落が見える・章の先頭の段落が見えない）になるのを待つ。 */
async function expectPlace(
  reader: ReaderApp,
  expected: Expected,
  place: { readonly chapterTitle: string; readonly progress: string },
  landmark: string,
): Promise<void> {
  const first = expected.chapters[1]?.paragraphs[0];
  if (first === undefined) throw new Error('期待値に第 2 章の段落がない');
  await expect(reader.window.getByTestId('chapter-title')).toHaveText(place.chapterTitle);
  await expect(reader.window.getByTestId('progress')).toHaveText(place.progress);
  const body = await bookFrameWith(reader.window, landmark);
  await expect(body.locator(`#${landmark}`)).toBeInViewport();
  await expect(body.locator(`#${first.id}`)).not.toBeInViewport();
}

test.describe('読書位置の保存と復元（実Electron）', () => {
  test('読み進めた位置が保存され、アプリを閉じて開き直すと、同じ場所から読め、読んでいない本は、最初から読める @AC-13', async ({
    launchReaderApp,
  }) => {
    await withSources(
      [
        { fixtureId: 'F-03', fileName: 'F-03.epub' },
        { fixtureId: 'F-09', fileName: 'F-09.epub' },
      ],
      async (source) => {
        const read = await readExpected<Expected>('F-03');
        const unread = await readExpected<Expected>('F-09');
        const first = await launchReaderApp();
        await importByDialog(first, ...source.paths);
        await closeResult(first);
        const readId = await bookIdOf(first, read.title);
        const unreadId = await bookIdOf(first, unread.title);

        // 1 回め：F-03 を開き、第 2 章の、先頭ではない場所まで読み進める。保存が、ファイルに現れるのを待つ
        await openBook(first, read.title);
        const { place, landmark } = await readIntoSecondChapter(first, read);
        await expect
          .poll(async () => (await savedPosition(first, readId))?.progress, {
            timeout: SAVE_WAIT_MS,
          })
          .toBeCloseTo(percentOf(place.progress) / PERCENT, 2);
        const saved = await savedPosition(first, readId);
        expect(saved?.chapterTitle).toBe(place.chapterTitle);
        expect(await savedPosition(first, unreadId), '読んでいない本は、保存されない').toBeNull();

        const { userDataDir } = first;
        await first.close();

        // 2 回め：開き直して、F-03 を開くと、同じ場所に出る。復元したことは、保存された位置を書き換えない
        const second = await launchReaderApp({ userDataDir });
        await expect(second.window.getByTestId('book-card')).toHaveCount(2);
        await openBook(second, read.title);
        await expectPlace(second, read, place, landmark);
        await second.window.getByTestId('back-to-library').click();
        await expect(second.window.getByTestId('library-screen')).toBeVisible();
        expect(
          await savedPosition(second, readId),
          '復元で、保存された位置が変わらない',
        ).toStrictEqual(saved);

        // 読んでいない本（F-09）は、最初から読める。開いただけでは、何も保存しない
        await openBook(second, unread.title);
        const body = await bookFrameWith(second.window, 'p-1-1');
        await expect(body.locator('#p-1-1')).toBeInViewport();
        await expect(second.window.getByTestId('chapter-title')).toHaveText(
          unread.chapters[0]?.title ?? '',
        );
        await second.window.getByTestId('back-to-library').click();
        await expect(second.window.getByTestId('library-screen')).toBeVisible();
        expect(await savedPosition(second, unreadId)).toBeNull();
      },
    );
  });

  test('蔵書へ戻って、同じ本をもう一度開いても、同じ場所から読める @AC-13', async ({
    launchReaderApp,
  }) => {
    await withSources([{ fixtureId: 'F-03', fileName: 'F-03.epub' }], async (source) => {
      const read = await readExpected<Expected>('F-03');
      const reader = await launchReaderApp();
      await importByDialog(reader, ...source.paths);
      await closeResult(reader);
      const readId = await bookIdOf(reader, read.title);

      await openBook(reader, read.title);
      const { place, landmark } = await readIntoSecondChapter(reader, read);

      // 蔵書へ戻る：戻る操作は、保存が終わってから、蔵書の画面を出す（待ち時間を待たない）
      await reader.window.getByTestId('back-to-library').click();
      await expect(reader.window.getByTestId('library-screen')).toBeVisible();
      const saved = await savedPosition(reader, readId);
      expect(saved?.chapterTitle).toBe(place.chapterTitle);
      expect(Math.round((saved?.progress ?? Number.NaN) * PERCENT)).toBe(percentOf(place.progress));

      await openBook(reader, read.title);
      await expectPlace(reader, read, place, landmark);
    });
  });

  test('読み進めた直後に、アプリの終了を頼んでも、最新の位置が書き切られ、開き直すと、同じ場所から読める @AC-13', async ({
    launchReaderApp,
  }) => {
    await withSources([{ fixtureId: 'F-03', fileName: 'F-03.epub' }], async (source) => {
      const read = await readExpected<Expected>('F-03');
      const first = await launchReaderApp();
      await importByDialog(first, ...source.paths);
      await closeResult(first);
      const readId = await bookIdOf(first, read.title);
      await openBook(first, read.title);
      const { place, landmark } = await readIntoSecondChapter(first, read);
      const { userDataDir } = first;
      const child = first.app.process();

      // 保存が、ファイルに現れるのを、待たない：位置は、保存の待ち時間（1 秒。最長 5 秒）の中にある。終了の要求が、書き切らせる
      const exited = new Promise<void>((settle) => {
        child.once('exit', () => {
          settle();
        });
      });
      void first.app
        .evaluate(({ app }) => {
          app.quit();
        })
        .catch(() => undefined);
      await exited;

      const second = await launchReaderApp({ userDataDir });
      const saved = await savedPosition(second, readId);
      expect(saved?.chapterTitle, '終了のあとに、位置がファイルにある').toBe(place.chapterTitle);
      await openBook(second, read.title);
      await expectPlace(second, read, place, landmark);
    });
  });
});
