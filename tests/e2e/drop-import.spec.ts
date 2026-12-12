import type { ImportRejectReason } from '../../src/shared/types/import.ts';
import { importOutcomeMessage } from '../../src/renderer/ui/messages.ts';
import { readExpected } from './support/book-store.ts';
import { prepareDroppedFiles, sendDragEvent } from './support/file-drop.ts';
import { closeResult, withSources } from './support/library-flow.ts';
import { expect, test, type ReaderApp } from './support/reader-app.ts';

// 蔵書の画面へ、ファイルをドロップして、取り込むところまでを、実Electronで確かめる（M3-04b3）。ドロップの枠（覆いと、点線の枠と、
// 「ドロップして取り込む」）が、ドラッグの間だけ出ること、離すと、ファイルが、本物の preload（`webUtils.getPathForFile`）と
// main（`import.fromDroppedFiles` の識別子の発行、`import.books` の取り込み）を通って取り込まれ、結果（D-01）と一覧に出ることを見る。
// ドラッグは、`<input type="file">` に選ばせた本物の `File` を `DataTransfer` に入れて、イベントを送って作る（補助 file-drop.ts）。
// 画面の部品の振る舞い（出入り・取り込み中の拒否・見た目）は、UI 試験（tests/ui/library-drop.spec.ts）と画像比較
// （tests/ui/library-screen.vrt.spec.ts）が、メモリ用のポートで確かめている。経路の配線は、M2-08e1 の試験
// （tests/e2e/import-books.spec.ts）が、画面を通さずに確かめている。ここは、その 2 つを、画面から、つなげて見る。
//
// あえてやらなかったこと：
// - 本物の OS のドラッグ（Finder からのドラッグ）。アプリの外の機能で、試験から作れない。
// - ドロップで取り込んだ本を、開いて読むこと。取り込んだあとの本の扱いは、経路によらず同じ（import-and-read.spec.ts が確かめる）。
//   ここは、入口（ドロップ）から、結果（D-01）と一覧までを見る。
// - ドロップするファイルの名前に、日本語を使うこと（補助 file-drop.ts に、理由）。
// - 拒否の理由の全種類。判定表の行ごとの検証は、取り込みの流れの試験（tests/main/import-books.test.ts）が持つ。
// - 取り込み中・結果を開いている間のドロップの拒否。UI 試験が、メモリ用のポートで確かめている。

/** F-03・F-09 の期待値のうち、この試験が使う部分（テスト計画書§3.3）。 */
interface Expected {
  readonly title: string;
  readonly creators: readonly string[];
}

/** 取り込み結果（D-01）の、取り込めた行と、すでにある行の文言（UI設計書§8）。取り込めなかった行は、表（`importOutcomeMessage`）から。 */
const IMPORTED_MESSAGE = '追加しました';
const DUPLICATE_MESSAGE = 'すでに蔵書にあります';

/** ドロップの枠の中の文言（UI設計書§3.1）。 */
const DROP_MESSAGE = 'ドロップして取り込む';

/**
 * 用意したファイルを、画面にドラッグして、離す。ドラッグの間に、枠が出ていること、既定の動き（落としたファイルを開く）を、アプリが
 * 止めていること、離すと、枠が消えることを確かめる。結果（D-01）が出るところまでは、待たない。
 */
async function dragAndDrop(reader: ReaderApp): Promise<void> {
  const page = reader.window;
  await expect(page.getByTestId('drop-zone'), 'ドラッグの前は、枠がない').toHaveCount(0);

  expect(await sendDragEvent(reader, 'dragenter'), 'dragenter：既定の動きを止める').toBe(true);
  expect(await sendDragEvent(reader, 'dragover'), 'dragover：既定の動きを止める').toBe(true);
  await expect(page.getByTestId('drop-zone'), 'ドラッグの間は、枠が出る').toBeVisible();
  await expect(page.getByTestId('drop-zone-message')).toHaveText(DROP_MESSAGE);

  expect(await sendDragEvent(reader, 'drop'), 'drop：既定の動きを止める').toBe(true);
  await expect(page.getByTestId('drop-zone'), '離すと、枠が消える').toHaveCount(0);
}

test.describe('ドロップで取り込む（実Electron）', () => {
  test('ファイルを蔵書の画面へドロップすると、ドラッグの間は枠が出て、離すと消え、F-03 と F-09 が取り込まれて、書名と著者が一覧に載る @AC-01', async ({
    launchReaderApp,
  }) => {
    await withSources(
      [
        { fixtureId: 'F-03', fileName: 'F-03.epub' },
        { fixtureId: 'F-09', fileName: 'F-09.epub' },
      ],
      async (source) => {
        const expectedBooks = [
          await readExpected<Expected>('F-03'),
          await readExpected<Expected>('F-09'),
        ];
        const reader = await launchReaderApp();
        const page = reader.window;
        await expect(page.getByTestId('library-empty')).toBeVisible();

        await prepareDroppedFiles(reader, source.paths);
        await dragAndDrop(reader);

        // 結果（D-01）：落とした順に、2 行。どちらも、取り込めた
        await expect(page.getByTestId('import-result')).toBeVisible();
        const rows = page.getByTestId('import-result-row');
        await expect(rows).toHaveCount(2);
        for (const [index, fileName] of ['F-03.epub', 'F-09.epub'].entries()) {
          const row = rows.nth(index);
          await expect(row).toHaveAttribute('data-status', 'imported');
          await expect(row.getByTestId('import-result-name')).toHaveText(fileName);
          await expect(row.getByTestId('import-result-status')).toHaveText(IMPORTED_MESSAGE);
        }
        await closeResult(reader);

        // 一覧：2 冊。書名と著者が、本のとおり
        const cards = page.getByTestId('book-card');
        await expect(cards).toHaveCount(2);
        for (const expected of expectedBooks) {
          const card = cards.filter({ hasText: expected.title });
          await expect(card).toHaveCount(1);
          await expect(card.getByTestId('book-card-title')).toHaveText(expected.title);
          await expect(card.getByTestId('book-card-authors')).toHaveText(
            expected.creators.join('、'),
          );
        }
        // ドロップは、ダイアログを開かない
        expect(await reader.dialogs.openCalls()).toHaveLength(0);
      },
    );
  });

  test('ドロップで、すでにある本・取り込めない本（NOT_EPUB・DRM）・正常本を混ぜても、結果（D-01）に、落とした順に、理由つきで並び、増えるのは正常本だけ @AC-03', async ({
    launchReaderApp,
  }) => {
    const rejected: readonly {
      readonly fixtureId: string;
      readonly reason: ImportRejectReason;
    }[] = [
      { fixtureId: 'F-11-not-epub', reason: 'NOT_EPUB' },
      { fixtureId: 'F-11-adobe-drm', reason: 'DRM' },
    ];
    await withSources(
      [
        { fixtureId: 'F-03', fileName: 'F-03.epub' },
        // 同じ本（バイト列が同じ）の、別の名前のファイル：すでにある本として、見つかる
        { fixtureId: 'F-03', fileName: 'F-03-copy.epub' },
        ...rejected.map((book) => ({
          fixtureId: book.fixtureId,
          fileName: `${book.fixtureId}.epub`,
        })),
        { fixtureId: 'F-09', fileName: 'F-09.epub' },
      ],
      async (source) => {
        const [original, copy, ...rest] = source.paths;
        const mixed = rest.slice(0, rejected.length);
        const obfuscated = rest[rejected.length];
        if (original === undefined || copy === undefined || obfuscated === undefined) {
          throw new Error('元のファイルが足りない');
        }
        const reader = await launchReaderApp();
        const page = reader.window;
        const cards = page.getByTestId('book-card');
        const rows = page.getByTestId('import-result-row');

        // 1 回目：F-03 を 1 冊だけ取り込んで、結果を閉じる（結果を開いている間は、次のドロップを受けない）
        await prepareDroppedFiles(reader, [original]);
        await dragAndDrop(reader);
        await expect(rows).toHaveCount(1);
        await expect(rows.first()).toHaveAttribute('data-status', 'imported');
        await closeResult(reader);
        await expect(cards).toHaveCount(1);

        // 2 回目：同じ本・取り込めない本 2 冊・正常本を、いっしょに落とす
        await prepareDroppedFiles(reader, [copy, ...mixed, obfuscated]);
        await dragAndDrop(reader);
        await expect(page.getByTestId('import-result')).toBeVisible();
        await expect(rows).toHaveCount(2 + rejected.length);

        const duplicate = rows.nth(0);
        await expect(duplicate).toHaveAttribute('data-status', 'duplicate');
        await expect(duplicate).not.toHaveAttribute('data-reject-reason');
        await expect(duplicate.getByTestId('import-result-name')).toHaveText('F-03-copy.epub');
        await expect(duplicate.getByTestId('import-result-status')).toHaveText(DUPLICATE_MESSAGE);

        for (const [offset, book] of rejected.entries()) {
          const row = rows.nth(1 + offset);
          const fileName = `${book.fixtureId}.epub`;
          await expect(row).toHaveAttribute('data-status', 'rejected');
          await expect(row).toHaveAttribute('data-reject-reason', book.reason);
          await expect(row.getByTestId('import-result-name')).toHaveText(fileName);
          await expect(row.getByTestId('import-result-status')).toHaveText(
            importOutcomeMessage({ status: 'rejected', fileName, reason: book.reason }),
          );
        }

        const imported = rows.nth(1 + rejected.length);
        await expect(imported).toHaveAttribute('data-status', 'imported');
        await expect(imported.getByTestId('import-result-name')).toHaveText('F-09.epub');
        await expect(imported.getByTestId('import-result-status')).toHaveText(IMPORTED_MESSAGE);
        await closeResult(reader);

        // 増えたのは、正常本の 1 冊だけ（F-03 と F-09 の 2 冊）
        await expect(cards).toHaveCount(2);
        const expectedF09 = await readExpected<Expected>('F-09');
        await expect(cards.filter({ hasText: expectedF09.title })).toHaveCount(1);
      },
    );
  });
});
