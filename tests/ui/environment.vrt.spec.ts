import { expect, test } from '@playwright/test';

// 画像比較（VRT）の雛形。基準画像（toHaveScreenshot の期待画像）は、ローカルの --update-snapshots では作らない。
// CIの専用ジョブで作る（テスト計画書§5.2）。そのため、この雛形は画像を比べず、画像比較の前提になる
// 描画の条件（ウインドウ 1280×800、描画倍率2。テスト計画書§5.1）が効いていることだけを確かめる。
// アニメーション・カーソル・しきい値は playwright.config.ts の expect に定義してあり、
// 基準画像ができたあとは、画像比較そのものが確かめる。
test('画像比較の描画条件（1280×800、描画倍率2）が効いている @env', async ({ page }) => {
  await page.goto('/');
  const viewport = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
    deviceScaleFactor: window.devicePixelRatio,
  }));
  expect(viewport).toEqual({ width: 1280, height: 800, deviceScaleFactor: 2 });
});
