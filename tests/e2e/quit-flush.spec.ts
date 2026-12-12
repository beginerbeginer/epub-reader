import type { ChildProcess } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SETTINGS_FILE_NAME } from '../../src/main/storage/data-layout.ts';
import { FLUSH_TIMEOUT_MS, SCHEMA_VERSION } from '../../src/shared/constants.ts';
import { activeGenerationRoot } from './support/book-store.ts';
import { expect, test, type ReaderApp } from './support/reader-app.ts';

// 終了時の保存待ち（詳細設計§7.4「main の側」。M2-06b。テスト計画書§5.44）。実 Electron で、終了の要求とウインドウを閉じる
// 操作が、画面へ保存を頼み、応えを待ってから終わることを確かめる。画面の登録は、試験が `onFlushRequest` に直接足す
// （画面の組み立てが、位置の保存を登録することは、M2-06c が確かめる）。保存は、設定の書き込み（`settings:save`）：
// 本を取り込まずに、書き込みが、終了のあとのファイルに残るかを見られる。
//
// あえてやらなかったこと：
// - 書き込みの列（`queue.drain()`）の待ちの確認。列が空になる前に終了することを、実 Electron で起こすのは難しい。
//   tests/main/lifecycle-quit-flush.test.ts が、偽の列で確かめる。
// - 時間切れの秒数のぴったりの確認。マシンの速さで揺れるので、「FLUSH_TIMEOUT_MS を待ったあと、余裕の中で終わる」を見る。

/** 設定の書き込みに使う、既定と違う値。 */
const SAVED = {
  schemaVersion: SCHEMA_VERSION,
  theme: 'dark',
  fontFamily: 'gothic',
  fontScale: 1.25,
  lineHeight: 2,
  margin: 4,
  horizontalFlow: 'scrolled',
} as const;

/** 画面が、保存を終えるまでにかける時間。この間、アプリは、終わらない。 */
const SLOW_SAVE_MS = 800;
/** 終了の確認で、プロセスが終わるのを待つ最長の時間（時間切れの待ち ＋ 余裕）。 */
const EXIT_LIMIT_MS = FLUSH_TIMEOUT_MS + 10_000;

interface PageGlobals {
  readonly readerApi: {
    readonly lifecycle: { readonly onFlushRequest: (handler: () => Promise<void>) => () => void };
    readonly settings: { readonly save: (value: unknown) => Promise<unknown> };
  };
  readonly setTimeout: (callback: () => void, ms: number) => unknown;
}

/** 保存の依頼を受けたとき、`slowMs` かけて設定を書く登録を、画面に足す。`never` なら、永遠に終わらない登録。 */
async function registerFlush(
  reader: ReaderApp,
  how: { kind: 'save'; slowMs: number } | { kind: 'never' },
): Promise<void> {
  await reader.window.evaluate(
    ({ how: mode, saved }) => {
      const page = globalThis as unknown as PageGlobals;
      page.readerApi.lifecycle.onFlushRequest(async () => {
        if (mode.kind === 'never') {
          await new Promise<void>(() => undefined);
          return;
        }
        await new Promise<void>((resolve) => {
          page.setTimeout(resolve, mode.slowMs);
        });
        await page.readerApi.settings.save(saved);
      });
    },
    { how, saved: SAVED },
  );
}

/** プロセスが終わるのを待ち、かかった時間（ミリ秒）を返す。上限までに終わらなければ、試験を落とす。 */
function exitAfter(child: ChildProcess, trigger: () => void): Promise<number> {
  const started = Date.now();
  return new Promise<number>((settle, fail) => {
    const timer = setTimeout(() => {
      fail(new Error(`${String(EXIT_LIMIT_MS)}ms たっても、アプリが終了しない`));
    }, EXIT_LIMIT_MS);
    child.once('exit', () => {
      clearTimeout(timer);
      settle(Date.now() - started);
    });
    trigger();
  });
}

/** 終了の要求（`app.quit()`）。終了で、評価の接続が切れるので、結果は待たない。 */
const requestQuit = (reader: ReaderApp) => (): void => {
  void reader.app
    .evaluate(({ app }) => {
      app.quit();
    })
    .catch(() => undefined);
};

/** ウインドウを閉じる操作（赤いボタンと同じ）。 */
const requestWindowClose = (reader: ReaderApp) => (): void => {
  void reader.app
    .evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.close();
    })
    .catch(() => undefined);
};

async function savedSettings(reader: ReaderApp): Promise<unknown> {
  const root = await activeGenerationRoot(reader.userDataDir);
  return JSON.parse(await readFile(join(root, SETTINGS_FILE_NAME), 'utf8')) as unknown;
}

type Request = (reader: ReaderApp) => () => void;

/** 画面が、保存に時間をかけるとき：終わるまで待ち、保存した設定が、終了のあとに残る。 */
async function expectWaitsForSave(reader: ReaderApp, request: Request): Promise<void> {
  const child = reader.app.process();
  await registerFlush(reader, { kind: 'save', slowMs: SLOW_SAVE_MS });

  const elapsed = await exitAfter(child, request(reader));

  // 保存にかけた時間は、待った（待たずに終わると、画面が壊れて、保存が届かない）
  expect(elapsed).toBeGreaterThanOrEqual(SLOW_SAVE_MS);
  expect(await savedSettings(reader)).toStrictEqual(SAVED);
}

/** 画面が応えないとき：時間切れまで待って、終わる。 */
async function expectEndsAfterTimeout(reader: ReaderApp, request: Request): Promise<void> {
  const child = reader.app.process();
  await registerFlush(reader, { kind: 'never' });

  const elapsed = await exitAfter(child, request(reader));

  // 応えない登録があるので、時間切れまで待つ（preload は、応えない）。早すぎる終了は、待っていないということ
  expect(elapsed).toBeGreaterThanOrEqual(FLUSH_TIMEOUT_MS - 500);
}

/** 画面に登録がないとき：待たずに終わる。 */
async function expectEndsWithoutWaiting(reader: ReaderApp, request: Request): Promise<void> {
  const child = reader.app.process();

  const elapsed = await exitAfter(child, request(reader));

  expect(elapsed).toBeLessThan(FLUSH_TIMEOUT_MS);
}

test.describe('終了時の保存待ち', () => {
  test('終了の要求（app.quit）は、画面の保存が終わるまで待ってから終わり、保存した設定が残る @env', async ({
    launchReaderApp,
  }) => {
    await expectWaitsForSave(await launchReaderApp(), requestQuit);
  });

  test('終了の要求（app.quit）は、画面が応えなくても、時間切れのあとに終わる @env', async ({
    launchReaderApp,
  }) => {
    await expectEndsAfterTimeout(await launchReaderApp(), requestQuit);
  });

  test('終了の要求（app.quit）は、画面に登録がなければ、待たずに終わる @env', async ({
    launchReaderApp,
  }) => {
    await expectEndsWithoutWaiting(await launchReaderApp(), requestQuit);
  });

  test('ウインドウを閉じる操作は、画面の保存が終わるまで待ってから終わり、保存した設定が残る @env', async ({
    launchReaderApp,
  }) => {
    await expectWaitsForSave(await launchReaderApp(), requestWindowClose);
  });

  test('ウインドウを閉じる操作は、画面が応えなくても、時間切れのあとに終わる @env', async ({
    launchReaderApp,
  }) => {
    await expectEndsAfterTimeout(await launchReaderApp(), requestWindowClose);
  });

  test('ウインドウを閉じる操作は、画面に登録がなければ、待たずに終わる @env', async ({
    launchReaderApp,
  }) => {
    await expectEndsWithoutWaiting(await launchReaderApp(), requestWindowClose);
  });
});
