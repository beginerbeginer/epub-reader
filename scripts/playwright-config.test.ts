import type { PlaywrightTestConfig } from '@playwright/test';
import assert from 'node:assert/strict';
import { posix, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { SNAPSHOT_DIR } from './snapshots-pr.ts';

// playwright.config.ts のうち、CI かどうか（環境変数 CI）で変わる設定を確かめる（docs/10 §5）。
// 実行：node --test "scripts/*.test.ts"（pnpm test:scripts）。
//
// 設定ファイルは、読み込まれた時点の環境変数 CI で値が決まる。同じファイルを2回 import しても、
// モジュールのキャッシュで2回目は評価されないので、?query を付けて別のモジュールとして読む。
async function loadConfig(ci: boolean): Promise<PlaywrightTestConfig> {
  const saved = process.env.CI;
  if (ci) process.env.CI = 'true';
  else delete process.env.CI;
  try {
    const loaded: unknown = await import(`../playwright.config.ts?ci=${String(ci)}`);
    assert.ok(typeof loaded === 'object' && loaded !== null && 'default' in loaded);
    return loaded.default as PlaywrightTestConfig;
  } finally {
    if (saved === undefined) delete process.env.CI;
    else process.env.CI = saved;
  }
}

describe('CI（CI=true）のとき', () => {
  test('HTMLレポートを出す（成果物として保存し、リポジトリにはコミットしない）', async () => {
    const { reporter } = await loadConfig(true);
    assert.ok(Array.isArray(reporter));
    assert.deepEqual(
      reporter.map(([name]) => name),
      ['list', 'html'],
    );
  });

  test('test.only の置き忘れで失敗し、開発サーバーは毎回まっさらに起動する', async () => {
    const config = await loadConfig(true);
    assert.equal(config.forbidOnly, true);
    const webServer = config.webServer;
    assert.ok(webServer && !Array.isArray(webServer));
    assert.equal(webServer.reuseExistingServer, false);
  });
});

describe('手元（CI が無い）のとき', () => {
  test('HTMLレポートは出さず、起動済みの開発サーバーを使い回す', async () => {
    const config = await loadConfig(false);
    assert.deepEqual(config.reporter, [['list']]);
    assert.equal(config.forbidOnly, false);
    const webServer = config.webServer;
    assert.ok(webServer && !Array.isArray(webServer));
    assert.equal(webServer.reuseExistingServer, true);
  });
});

describe('基準画像の置き場所', () => {
  // scripts/snapshots-pr.ts は、この場所の変更だけをコミットする。設定を変えたのにスクリプトを直し忘れると、
  // 基準画像が更新されても「変更はありません」で正常終了してしまい、気づけない
  test('vrt プロジェクトが基準画像を書く場所は、scripts/snapshots-pr.ts が集める場所（SNAPSHOT_DIR）と同じ', async () => {
    const config = await loadConfig(false);
    const vrt = config.projects?.find((project) => project.name === 'vrt');
    assert.ok(
      vrt?.testDir && vrt.snapshotPathTemplate,
      'vrt に testDir か snapshotPathTemplate が無い',
    );
    const template = vrt.snapshotPathTemplate.replace('{testDir}', vrt.testDir);
    assert.equal(posix.dirname(posix.normalize(template)), SNAPSHOT_DIR);
  });
});

describe('試験の前の準備（globalSetup）', () => {
  // macOS のCIのジョブは pnpm fixtures を動かさない（EPUBCheck に Java が要るため）。試験が使う合成EPUBは、
  // Playwright が試験の前に1回動かす準備が書く（docs/05 §3.2）。設定からの参照が壊れると、本が無いまま
  // 試験が動き、前回の生成物が残る手元でだけ通って、CIで落ちる。CIかどうかで参照が変わらないことも確かめる
  for (const ci of [true, false]) {
    test(`合成EPUBを書くモジュール（tests/fixtures/build/global-setup.ts）を指し、その default export は関数（CI=${String(ci)}）`, async () => {
      const { globalSetup } = await loadConfig(ci);
      assert.equal(typeof globalSetup, 'string', 'globalSetup が文字列で指定されていない');
      // Playwright は、globalSetup の相対パスを、設定ファイルのあるフォルダ（リポジトリの根）から解く
      const root = resolve(import.meta.dirname, '..');
      const modulePath = resolve(root, globalSetup as string);
      assert.equal(modulePath, resolve(root, 'tests', 'fixtures', 'build', 'global-setup.ts'));
      const loaded: unknown = await import(modulePath);
      assert.ok(typeof loaded === 'object' && loaded !== null && 'default' in loaded);
      assert.equal(typeof loaded.default, 'function');
    });
  }
});
