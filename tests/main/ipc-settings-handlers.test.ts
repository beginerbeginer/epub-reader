import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSettingsHandlers } from '../../src/main/ipc/settings-handlers.ts';
import { SETTINGS_FILE_NAME } from '../../src/main/storage/data-layout.ts';
import type { DataSession } from '../../src/main/storage/data-session.ts';
import { createSettingsStore } from '../../src/main/storage/settings-store.ts';
import type { SettingsStore } from '../../src/main/storage/settings-store.ts';
import { DEFAULT_SETTINGS, SCHEMA_VERSION } from '../../src/shared/constants.ts';
import { err, ok } from '../../src/shared/result.ts';
import type { Result } from '../../src/shared/result.ts';
import type { AppError } from '../../src/shared/types/errors.ts';
import type { Settings } from '../../src/shared/types/settings.ts';
import { createFixture, sessionFor } from './support/library-fixture.ts';
import type { Fixture } from './support/library-fixture.ts';

// 設定の 2 経路（`settings:load`・`settings:save`）の処理（詳細設計§6.5「設定の経路の処理」。M2-10a）。束（`DataSession`）は、試験が差し込む。
// 書き手は、呼ばれた引数を記録して結果を返す偽物（経路が、書き手に何を渡すかを見る）と、本物（つないだ流れ）の両方で確かめる。
//
// あえてやらなかったこと：
// - 入力の検証（送信元・引数の形）。`registerIpc` が、処理の前に行う（tests/main/ipc-register.test.ts、tests/main/ipc-sec07.test.ts）。
// - 実 Electron の呼び出し（画面 → preload → main）。M2-10d（#248）の実 Electron の試験が確かめる。

const CHANGED: Settings = {
  schemaVersion: SCHEMA_VERSION,
  theme: 'dark',
  fontFamily: 'gothic',
  fontScale: 1.25,
  lineHeight: 2,
  margin: 4,
  horizontalFlow: 'scrolled',
};
const NOT_OPEN: AppError = { code: 'IO', detail: 'DATA_FOLDER_NOT_OPEN' };

let fixture: Fixture;

beforeEach(async () => {
  fixture = await createFixture();
});

afterEach(() => {
  fixture.cleanup();
});

/** 呼ばれた操作を記録して、決めた結果を返す書き手。 */
function recordingStore(
  loaded: Result<Settings, AppError>,
  saved: Result<void, AppError>,
): { store: SettingsStore; calls: string[]; saves: Settings[] } {
  const calls: string[] = [];
  const saves: Settings[] = [];
  return {
    calls,
    saves,
    store: {
      load: () => {
        calls.push('load');
        return Promise.resolve(loaded);
      },
      save: (settings) => {
        calls.push('save');
        saves.push(settings);
        return Promise.resolve(saved);
      },
    },
  };
}

const sessionWith = (settings: SettingsStore): DataSession => ({
  ...sessionFor(fixture, {
    list: () => [],
  } as unknown as DataSession['store']),
  settings,
});

describe('settings:*（2 経路）', () => {
  it('束が使えないとき（データフォルダを開けていない）は、束の失敗を、そのまま返す（2 経路とも）', async () => {
    const handlers = createSettingsHandlers({ session: () => err(NOT_OPEN) });

    expect(await handlers['settings:load'](undefined)).toStrictEqual(err(NOT_OPEN));
    expect(await handlers['settings:save'](CHANGED)).toStrictEqual(err(NOT_OPEN));
  });

  it('settings:load は、書き手の load の結果を、そのまま返す（成功も、失敗も）', async () => {
    for (const loaded of [ok(CHANGED), err<AppError>({ code: 'SCHEMA_UNKNOWN' })]) {
      const recorder = recordingStore(loaded, ok(undefined));
      const handlers = createSettingsHandlers({ session: () => ok(sessionWith(recorder.store)) });

      expect(await handlers['settings:load'](undefined)).toStrictEqual(loaded);
      expect(recorder.calls).toEqual(['load']);
    }
  });

  it('settings:save は、受け取った設定を、書き手の save に渡し、成功は値のない成功にする。失敗は、そのまま返す', async () => {
    const recorder = recordingStore(ok(CHANGED), ok(undefined));
    const handlers = createSettingsHandlers({ session: () => ok(sessionWith(recorder.store)) });

    expect(await handlers['settings:save'](CHANGED)).toStrictEqual(ok(undefined));
    expect(recorder.saves).toStrictEqual([CHANGED]);
    expect(recorder.calls).toEqual(['save']);

    const failure: AppError = { code: 'DISK_FULL' };
    const failing = recordingStore(ok(CHANGED), err(failure));
    const failingHandlers = createSettingsHandlers({
      session: () => ok(sessionWith(failing.store)),
    });
    expect(await failingHandlers['settings:save'](CHANGED)).toStrictEqual(err(failure));
  });

  it('本物の書き手：save した設定を、load が返し、ファイルに書かれる。壊れたファイルは、load が VALIDATION', async () => {
    const store = createSettingsStore({ generationRoot: fixture.generationRoot });
    const handlers = createSettingsHandlers({ session: () => ok(sessionWith(store)) });
    const path = join(fixture.generationRoot, SETTINGS_FILE_NAME);

    expect(await handlers['settings:load'](undefined)).toStrictEqual(ok(DEFAULT_SETTINGS));
    expect(await handlers['settings:save'](CHANGED)).toStrictEqual(ok(undefined));
    expect(await handlers['settings:load'](undefined)).toStrictEqual(ok(CHANGED));
    expect(JSON.parse(readFileSync(path, 'utf8'))).toStrictEqual(CHANGED);

    writeFileSync(path, '{ここで途切れ');
    const broken = await handlers['settings:load'](undefined);
    expect(broken.ok ? 'ok' : broken.error.code).toBe('VALIDATION');
  });
});
