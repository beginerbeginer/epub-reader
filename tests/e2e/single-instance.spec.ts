import { readdir } from 'node:fs/promises';
import { expect, test } from './support/reader-app.ts';

// 単一インスタンス（詳細設計§7.1「単一インスタンス」。M2-06a。テスト計画書§5.43）。実 Electron で、同じデータフォルダの
// 2 つ目の起動が、ウインドウを開かずに終わることを確かめる。
//
// あえてやらなかったこと：
// - 先の側のウインドウが前面に出たこと。仮想画面（Linux の Xvfb）には、ウィンドウマネージャがなく、最小化・前面の状態が
//   当てにならない。受けたときの操作は、tests/main/lifecycle-single-instance.test.ts が確かめる。
// - 本番のビルドでの確認。本番のビルドには、データフォルダを切り替える仕掛けがなく、製品のデータフォルダを使ってしまう。

test.describe('単一インスタンス', () => {
  test('同じデータフォルダの 2 つ目の起動は、ウインドウを開かずに終わり、1 つ目は、ウインドウ 1 つのまま動き続ける @env', async ({
    launchReaderApp,
    launchRefusedSecondInstance,
  }) => {
    const first = await launchReaderApp();
    const before = await readdir(first.userDataDir);

    const second = await launchRefusedSecondInstance(first.userDataDir);

    expect(second.exitCode).toBe(0);
    expect(
      await first.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
    ).toBe(1);
    await expect(first.window.getByTestId('library-screen')).toBeVisible();
    // 2 つ目が、データフォルダを作り替えていない（ロックのファイルなど、Chromium が作るものは、増えてもよい：増えるのは先の側が作った名前だけ）
    for (const name of before) expect(await readdir(first.userDataDir)).toContain(name);
  });

  test('別のデータフォルダなら、同時に 2 つ起動でき、どちらも、ウインドウが開く @env', async ({
    launchReaderApp,
  }) => {
    const first = await launchReaderApp();
    const other = await launchReaderApp();

    expect(other.userDataDir).not.toBe(first.userDataDir);
    await expect(first.window.getByTestId('library-screen')).toBeVisible();
    await expect(other.window.getByTestId('library-screen')).toBeVisible();
  });

  test('1 つ目を閉じたあとは、同じデータフォルダで、また起動できる（ロックが残らない） @env', async ({
    launchReaderApp,
  }) => {
    const first = await launchReaderApp();
    await first.close();

    const again = await launchReaderApp({ userDataDir: first.userDataDir });

    await expect(again.window.getByTestId('library-screen')).toBeVisible();
  });
});
