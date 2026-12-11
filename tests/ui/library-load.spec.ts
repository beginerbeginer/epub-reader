import { expect, test } from '@playwright/test';
import {
  bootLibraryApp,
  libraryLoadCalls,
  librarySnapshot,
  reloadLibrary,
  setLibraryFailure,
} from './support/library-app.ts';
import type { LibraryBookSpec } from './support/library-app.ts';

// 起動時の蔵書の読み込み（M3-03b。詳細設計§11.2「LibraryService の作り」・§11.5、テスト計画書§5.33）。
// アプリの殻（`mountApp`）を、メモリ用の保存先（書誌だけの本を入れた蔵書）で動かし、起動の直後に、蔵書と各本の進捗が、
// libraryStore に入ることを確かめる。読み込みの規則（順序、失敗、重なった呼び出し）は、単体試験
// （tests/unit/library-service.test.ts）が済ませている。ここでは、それが、アプリの組み立てでつながっていることを見る。
//
// あえてやらなかったこと：
// - 蔵書の画面の見た目を確かめること。部品は M3-03c で作り、画像比較もそこで付ける。
// - 実 Electron で読み込むこと。保存の IPC（読書データの読み込み）が通るのは M2-10 のあと。通しの E2E は M3-04c。
// - 一定の時間（`waitForTimeout`）を待つこと。待つのは、ストアの状態が変わるまで（`expect.poll`）。
// - 試験の題名を、ループで作ること。題名が文字列の定数でないと、タグ（@AC-xx）を読めない（pnpm check:trace）。

const NATSUME: LibraryBookSpec[] = [
  { title: '吾輩は猫である', authors: ['夏目漱石'], progress: 0.35 },
  { title: '坊っちゃん', authors: ['夏目漱石'], progress: null },
  { title: 'こころ', authors: ['夏目漱石'], progress: 0 },
];

test('起動すると、蔵書の本と、読書位置のある本の進捗が、ストアに入る @AC-01', async ({ page }) => {
  await bootLibraryApp(page, { books: NATSUME });

  await expect
    .poll(() => librarySnapshot(page))
    .toStrictEqual({
      status: 'ready',
      errorCode: null,
      titles: ['吾輩は猫である', '坊っちゃん', 'こころ'],
      progress: [
        ['吾輩は猫である', 0.35],
        ['こころ', 0],
      ],
    });
});

test('蔵書が空でも、起動すると、読み込めた状態になる @AC-01', async ({ page }) => {
  await bootLibraryApp(page, { books: [] });

  await expect
    .poll(() => librarySnapshot(page))
    .toStrictEqual({ status: 'ready', errorCode: null, titles: [], progress: [] });
});

test('蔵書を読み込めないと、失敗の状態（種類つき）になり、読み込めるようにして呼び直すと、読み込める @AC-01', async ({
  page,
}) => {
  await bootLibraryApp(page, {
    books: NATSUME,
    libraryFailure: { code: 'SCHEMA_UNKNOWN', detail: '新しい版で保存された蔵書' },
  });

  await expect
    .poll(() => librarySnapshot(page))
    .toStrictEqual({ status: 'failed', errorCode: 'SCHEMA_UNKNOWN', titles: [], progress: [] });

  await setLibraryFailure(page, null);
  expect(await reloadLibrary(page)).toBe(true);

  await expect
    .poll(() => librarySnapshot(page))
    .toStrictEqual({
      status: 'ready',
      errorCode: null,
      titles: ['吾輩は猫である', '坊っちゃん', 'こころ'],
      progress: [
        ['吾輩は猫である', 0.35],
        ['こころ', 0],
      ],
    });
});

test('読み込めないまま呼び直しても、失敗の状態のまま（失敗の種類は、新しい失敗になる） @AC-01', async ({
  page,
}) => {
  await bootLibraryApp(page, {
    books: NATSUME,
    libraryFailure: { code: 'SCHEMA_UNKNOWN', detail: '新しい版で保存された蔵書' },
  });
  await expect.poll(() => librarySnapshot(page).then((s) => s.status)).toBe('failed');

  await setLibraryFailure(page, { code: 'IO', detail: '蔵書を読めない' });
  expect(await reloadLibrary(page)).toBe(false);

  await expect
    .poll(() => librarySnapshot(page))
    .toStrictEqual({ status: 'failed', errorCode: 'IO', titles: [], progress: [] });
});

test('起動のときの蔵書の読み込み（loadLibrary）は、1 回だけ呼ばれる。実 Electron の起動の補助が待つ数と同じ @AC-01', async ({
  page,
}) => {
  await bootLibraryApp(page, { books: NATSUME });
  await expect.poll(() => librarySnapshot(page).then((s) => s.status)).toBe('ready');

  expect(await libraryLoadCalls(page)).toBe(1);
});
