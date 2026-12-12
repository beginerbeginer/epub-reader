import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ImportRejectReason } from '../../src/shared/types/import.ts';
import { importOutcomeMessage } from '../../src/renderer/ui/messages.ts';
import { bookFrameWith } from './support/book-host.ts';
import { generatedBook, readExpected } from './support/book-store.ts';
import { expect, test, type ReaderApp } from './support/reader-app.ts';

// 蔵書の画面から、本を取り込んで、読むところまでを、実Electronで確かめる（M3-04c）。本物のウインドウの、本物の画面
// （蔵書 S-01・取り込みの結果 D-01・読書 S-02）を、人が使うのと同じ順（［取り込む］を押す → ダイアログで選ぶ → 一覧に載る → カードを
// 押す → 本文が出る）に動かす。ダイアログの結果は、起動の補助が置き換える（詳細設計§15）。
// 経路ごとの規則は、コンポーネントテスト（tests/main/ipc-import-handlers.test.ts ほか）と、経路の配線の試験
// （tests/e2e/import-books.spec.ts。M2-08e1）が確かめている。画面の部品の振る舞いは、UI 試験（tests/ui/library-*.spec.ts）が、
// メモリ用のポートで確かめている。ここでは、偽物では確かめられない、次を見る：①画面が、本物の preload・main・本物のエンジン
// （foliate-js）と、つながって動くこと、②取り込んだ本の本文が、実際に画面に出ること（本文の目印 `p-<章>-<段落>`）、
// ③取り込み元のファイルを消して、アプリを閉じて開き直しても、本が開くこと。
//
// あえてやらなかったこと：
// - ドロップでの取り込み。ドロップの枠（M3-04b3）の E2E が確かめる（経路 `import.fromDroppedFiles` は、M2-08e1 の試験が確かめている）。
// - 拒否の理由の全種類。判定表の行ごとの検証は、取り込みの流れの試験（tests/main/import-books.test.ts）が持つ。ここでは、
//   理由が違う数冊を、1 回の取り込みに混ぜて、画面に、理由ごとの行が並ぶことを見る。
// - 表紙・著者のない本（F-07）。まだ生成していない。代替表示は、UI 試験（メモリ用のポート）が確かめている。
// - 取り込み中に強制終了して、再起動すること（M2-08e2）。
// - 本物の OS のファイル選択ダイアログ（置き換える。詳細設計§15）。

/** F-03・F-09 の期待値のうち、この試験が使う部分（テスト計画書§3.3）。 */
interface Expected {
  readonly title: string;
  readonly creators: readonly string[];
  readonly chapters: readonly {
    readonly title: string;
    readonly paragraphs: readonly { readonly id: string; readonly text: string }[];
  }[];
}

/** 取り込み元のファイルの名前。日本語の名前でも、取り込める（ダイアログの試験は、main の Node.js が読む）。 */
const SOURCE_NAME = '吾輩は猫である.epub';

/** 一時フォルダを消すときの設定（reader-app.ts の REMOVE_OPTIONS と同じ）。 */
const REMOVE_OPTIONS = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 } as const;

/** F-03・F-09 の、最初の段落の目印（テスト計画書§3.3）。 */
const FIRST_PARAGRAPH_ID = 'p-1-1';

/** 画面の下の、進み具合の表示（`progress`）の形：整数の百分率。 */
const PROGRESS_PATTERN = /^\d+%$/;

/** 拒否される本（F-11。テスト計画書§3.10）：取り込みに混ぜる順と、期待する理由。理由は、1 冊ごとに違う。 */
const REJECTED_BOOKS: readonly {
  readonly fixtureId: string;
  readonly reason: ImportRejectReason;
}[] = [
  { fixtureId: 'F-11-not-epub', reason: 'NOT_EPUB' },
  { fixtureId: 'F-11-epub2', reason: 'UNSUPPORTED_VERSION' },
  { fixtureId: 'F-11-fixed-all', reason: 'FIXED_LAYOUT' },
  { fixtureId: 'F-11-adobe-drm', reason: 'DRM' },
];

interface Source {
  /** 元のファイルを置いた一時フォルダ。 */
  readonly directory: string;
  /** 元のファイル（1 冊ずつ）のパス。 */
  readonly paths: readonly string[];
}

/** 生成した本（`F-03` など）を、1 つの一時フォルダに、元のファイルとして置く（取り込んだあとで、消せるように）。 */
async function placeSources(
  books: readonly { readonly fixtureId: string; readonly fileName: string }[],
): Promise<Source> {
  const directory = await mkdtemp(join(tmpdir(), 'reader-e2e-source-'));
  const paths: string[] = [];
  for (const book of books) {
    const path = join(directory, book.fileName);
    await copyFile(generatedBook(book.fixtureId), path);
    paths.push(path);
  }
  return { directory, paths };
}

/** 元のファイルを置いて、`body` を行い、一時フォルダを消す。 */
async function withSources<T>(
  books: readonly { readonly fixtureId: string; readonly fileName: string }[],
  body: (source: Source) => Promise<T>,
): Promise<T> {
  const source = await placeSources(books);
  try {
    return await body(source);
  } finally {
    await rm(source.directory, REMOVE_OPTIONS);
  }
}

/** 蔵書の画面で、ダイアログから取り込む。D-01（取り込みの結果）が出るところまで進める。 */
async function importByDialog(reader: ReaderApp, ...paths: string[]): Promise<void> {
  await reader.dialogs.queueOpen({ selected: paths });
  await reader.window.getByTestId('import-button').click();
  await expect(reader.window.getByTestId('import-result')).toBeVisible();
}

/** D-01 を閉じる。閉じたあと、蔵書の画面が操作できる。 */
async function closeResult(reader: ReaderApp): Promise<void> {
  await reader.window.getByTestId('import-result-close').click();
  await expect(reader.window.getByTestId('import-result')).toHaveCount(0);
}

/** 読書の画面で、本文の最初の段落が、画面内に出て、本の文字どおりであるのを待つ。 */
async function expectFirstParagraphInView(reader: ReaderApp, expected: Expected): Promise<void> {
  const paragraph = expected.chapters[0]?.paragraphs[0];
  if (paragraph?.id !== FIRST_PARAGRAPH_ID) {
    throw new Error(`期待値の最初の段落が ${FIRST_PARAGRAPH_ID} でない`);
  }
  const body = await bookFrameWith(reader.window, FIRST_PARAGRAPH_ID);
  await expect(body.locator(`#${FIRST_PARAGRAPH_ID}`)).toBeInViewport();
  await expect(body.locator(`#${FIRST_PARAGRAPH_ID}`)).toHaveText(paragraph.text);
}

test.describe('蔵書から、取り込んで、読む（実Electron）', () => {
  test('ダイアログで F-03 を取り込むと、書名と著者が一覧に載り、カードを押すと、本文の目印が画面に出る @AC-01', async ({
    launchReaderApp,
  }) => {
    await withSources([{ fixtureId: 'F-03', fileName: SOURCE_NAME }], async (source) => {
      const expected = await readExpected<Expected>('F-03');
      const reader = await launchReaderApp();
      const page = reader.window;
      await expect(page.getByTestId('library-empty')).toBeVisible();

      await importByDialog(reader, ...source.paths);
      const rows = page.getByTestId('import-result-row');
      await expect(rows).toHaveCount(1);
      await expect(rows.first()).toHaveAttribute('data-status', 'imported');
      await closeResult(reader);

      const card = page.getByTestId('book-card');
      await expect(card).toHaveCount(1);
      await expect(card.getByTestId('book-card-title')).toHaveText(expected.title);
      await expect(card.getByTestId('book-card-authors')).toHaveText(expected.creators.join('、'));

      await card.click();

      await expect(page.getByTestId('reader-screen')).toBeVisible();
      await expect(page.getByTestId('book-title')).toHaveText(expected.title);
      await expectFirstParagraphInView(reader, expected);
      await expect(page.getByTestId('chapter-title')).toHaveText(expected.chapters[0]?.title ?? '');
      await expect(page.getByTestId('progress')).toHaveText(PROGRESS_PATTERN);

      await page.getByTestId('back-to-library').click();
      await expect(page.getByTestId('library-screen')).toBeVisible();
      await expect(card).toHaveCount(1);
    });
  });

  test('取り消すと、何も変わらない。拒否される本は、D-01 に理由が並び、蔵書は変わらず、そのあと、次の正常本は取り込める @AC-03', async ({
    launchReaderApp,
  }) => {
    const rejected = REJECTED_BOOKS.map((book) => ({
      fixtureId: book.fixtureId,
      fileName: `${book.fixtureId}.epub`,
    }));
    await withSources(
      [
        { fixtureId: 'F-03', fileName: SOURCE_NAME },
        ...rejected,
        { fixtureId: 'F-09', fileName: 'F-09.epub' },
      ],
      async (source) => {
        const [normalPath, ...rest] = source.paths;
        const rejectedPaths = rest.slice(0, REJECTED_BOOKS.length);
        const obfuscatedPath = rest[REJECTED_BOOKS.length];
        if (normalPath === undefined || obfuscatedPath === undefined) {
          throw new Error('元のファイルが足りない');
        }
        const expected = await readExpected<Expected>('F-09');
        const reader = await launchReaderApp();
        const page = reader.window;
        const cards = page.getByTestId('book-card');
        await importByDialog(reader, normalPath);
        await closeResult(reader);
        await expect(cards).toHaveCount(1);
        const firstBookId = await cards.first().getAttribute('data-book-id');
        expect(firstBookId).not.toBeNull();

        // 取り消し：ダイアログを閉じると、結果の画面は出ず、蔵書は、そのまま
        await reader.dialogs.queueOpen('cancel');
        await page.getByTestId('import-button').click();
        await expect.poll(async () => (await reader.dialogs.openCalls()).length).toBe(2);
        await expect(page.getByTestId('import-result')).toHaveCount(0);
        await expect(page.getByTestId('import-progress')).toHaveCount(0);
        await expect(cards).toHaveCount(1);

        // 拒否される本：理由ごとの行が、選んだ順に並ぶ。蔵書は、変わらない
        await importByDialog(reader, ...rejectedPaths);
        const rows = page.getByTestId('import-result-row');
        await expect(rows).toHaveCount(REJECTED_BOOKS.length);
        for (const [index, book] of REJECTED_BOOKS.entries()) {
          const row = rows.nth(index);
          await expect(row).toHaveAttribute('data-status', 'rejected');
          await expect(row).toHaveAttribute('data-reject-reason', book.reason);
          await expect(row.getByTestId('import-result-name')).toHaveText(`${book.fixtureId}.epub`);
          await expect(row.getByTestId('import-result-status')).toHaveText(
            importOutcomeMessage({
              status: 'rejected',
              fileName: `${book.fixtureId}.epub`,
              reason: book.reason,
            }),
          );
        }
        await closeResult(reader);
        await expect(cards).toHaveCount(1);
        await expect(cards.first()).toHaveAttribute('data-book-id', firstBookId ?? '');

        // 次の正常本（標準のフォント難読化だけの本）は、取り込めて、開ける
        await importByDialog(reader, obfuscatedPath);
        await expect(page.getByTestId('import-result-row').first()).toHaveAttribute(
          'data-status',
          'imported',
        );
        await closeResult(reader);
        await expect(cards).toHaveCount(2);
        await page.getByTestId('book-card').filter({ hasText: expected.title }).click();
        await expect(page.getByTestId('book-title')).toHaveText(expected.title);
        await expectFirstParagraphInView(reader, expected);
      },
    );
  });

  test('取り込み元のファイルを消して、アプリを閉じて開き直しても、本は蔵書に残り、開くと、本文の目印が画面に出る @AC-22', async ({
    launchReaderApp,
  }) => {
    await withSources([{ fixtureId: 'F-03', fileName: SOURCE_NAME }], async (source) => {
      const expected = await readExpected<Expected>('F-03');
      const first = await launchReaderApp();
      await importByDialog(first, ...source.paths);
      await closeResult(first);
      await expect(first.window.getByTestId('book-card')).toHaveCount(1);

      // 取り込み元を消す：以後、本は、データフォルダの写しだけが頼り
      await rm(source.directory, REMOVE_OPTIONS);
      const { userDataDir } = first;
      await first.close();

      const second = await launchReaderApp({ userDataDir });
      const card = second.window.getByTestId('book-card');
      await expect(card).toHaveCount(1);
      await expect(card.getByTestId('book-card-title')).toHaveText(expected.title);

      await card.click();

      await expect(second.window.getByTestId('book-title')).toHaveText(expected.title);
      await expectFirstParagraphInView(second, expected);
    });
  });
});
