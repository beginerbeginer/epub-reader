import { describe, expect, it } from 'vitest';
import type { ReaderService } from '../../src/renderer/application/services/reader-service.ts';
import { createStores } from '../../src/renderer/state/stores.ts';
import { startSettingsEffects } from '../../src/renderer/ui/settings-effects.ts';
import { DEFAULT_SETTINGS } from '../../src/shared/constants.ts';
import { err, ok } from '../../src/shared/result.ts';
import type { Result } from '../../src/shared/result.ts';
import type { AppError } from '../../src/shared/types/errors.ts';
import type { Settings } from '../../src/shared/types/settings.ts';
import { FakeAppearance } from './support/fake-appearance.ts';

// 設定の反映（詳細設計§11.2「設定のつなぎ」。M3-07b-1）：OS の外観を settingsStore に入れ、設定が変わるたびに、
// `<html data-theme>` をつけ直し、エンジンへ設定を渡す。DOM は使わない（単体試験は Node 環境）。

/** ReaderService の作り物。`applySettings` が呼ばれた回数と、返す結果を、試験が決める。 */
class FakeReaderService implements Pick<ReaderService, 'applySettings'> {
  calls = 0;
  result: Result<void, AppError> = ok(undefined);
  /** 返した約束。 */
  readonly #returned: Promise<Result<void, AppError>>[] = [];

  applySettings(): Promise<Result<void, AppError>> {
    this.calls += 1;
    const returned = Promise.resolve(this.result);
    this.#returned.push(returned);
    return returned;
  }

  /**
   * 返した約束が、すべて済み、受け取る側の処理が走り終わるのを待つ。受け取る側の `then` は、先に登録されているので、
   * ここで待てば、その後に走る（時間には頼らない）。
   */
  async settled(): Promise<void> {
    await Promise.all(this.#returned);
  }
}

function setup(options: { settings?: Partial<Settings>; dark?: boolean } = {}) {
  const stores = createStores({ settings: { ...DEFAULT_SETTINGS, ...options.settings } });
  const appearance = new FakeAppearance(options.dark ?? false);
  const root: { dataset: DOMStringMap } = { dataset: {} };
  const readerService = new FakeReaderService();
  const failures: AppError[] = [];
  const stop = startSettingsEffects({
    stores,
    readerService,
    root,
    appearance,
    onFailure: (error) => {
      failures.push(error);
    },
  });
  const settings = () => stores.settings.getState().settings;
  const change = (patch: Partial<Settings>): void => {
    stores.settings.getState().setSettings({ ...settings(), ...patch });
  };
  return { stores, appearance, root, readerService, failures, stop, settings, change };
}

describe('startSettingsEffects：はじめ', () => {
  it('OS の外観を settingsStore に入れ、設定のテーマ（システム）を data-theme に当てる', () => {
    const { stores, root } = setup({ dark: true });

    expect(stores.settings.getState().appearance).toBe('dark');
    expect(root.dataset.theme).toBe('dark');
  });

  it('OS の外観がダークでなければ、light', () => {
    const { stores, root } = setup({ dark: false });

    expect(stores.settings.getState().appearance).toBe('light');
    expect(root.dataset.theme).toBe('light');
  });

  it('設定のテーマがシステム以外なら、OS の外観に関わらず、そのテーマ。外観は、ストアに入る', () => {
    const { stores, root } = setup({ settings: { theme: 'sepia' }, dark: true });

    expect(root.dataset.theme).toBe('sepia');
    expect(stores.settings.getState().appearance).toBe('dark');
  });

  it.each([false, true])(
    'はじめには、エンジンへ設定を渡さない（本を開くときに、サービスが渡す）。OS の外観がダークか：%s',
    (dark) => {
      const { readerService } = setup({ dark });

      expect(readerService.calls).toBe(0);
    },
  );
});

describe('startSettingsEffects：OS の外観が変わったとき', () => {
  it('ストアの外観を入れ直す。テーマがシステムなら、data-theme も変え、エンジンへ設定を渡す（1回）', () => {
    const { stores, root, appearance, readerService } = setup({ dark: false });

    appearance.change(true);

    expect(stores.settings.getState().appearance).toBe('dark');
    expect(root.dataset.theme).toBe('dark');
    expect(readerService.calls).toBe(1);
  });

  it('テーマがシステム以外なら、data-theme は変わらない。ストアの外観は変わり、エンジンへは、渡す値が同じでも渡す（比べない）', () => {
    const { stores, root, appearance, readerService } = setup({ settings: { theme: 'light' } });

    appearance.change(true);

    expect(stores.settings.getState().appearance).toBe('dark');
    expect(root.dataset.theme).toBe('light');
    expect(readerService.calls).toBe(1);
  });
});

describe('startSettingsEffects：設定が変わったとき', () => {
  it('テーマを変えると、data-theme をつけ直し、エンジンへ設定を渡す（1回）', () => {
    const { root, readerService, change } = setup();

    change({ theme: 'dark' });

    expect(root.dataset.theme).toBe('dark');
    expect(readerService.calls).toBe(1);
  });

  it('システムから別のテーマに変えると、OS の外観の変化に追従しなくなる（前の聞き手を解く）', () => {
    const { root, appearance, change } = setup({ dark: false });
    // 聞き手は2つ：テーマの適用と、この組み立て自身
    expect(appearance.listenerCount).toBe(2);

    change({ theme: 'light' });
    expect(appearance.listenerCount).toBe(1);
    appearance.change(true);

    expect(root.dataset.theme).toBe('light');
  });

  it('別のテーマからシステムに変えると、OS の外観に追従する。いまの外観で、すぐ決める', () => {
    const { root, appearance, change } = setup({ settings: { theme: 'sepia' }, dark: true });
    expect(appearance.listenerCount).toBe(1);

    change({ theme: 'system' });
    expect(root.dataset.theme).toBe('dark');
    expect(appearance.listenerCount).toBe(2);
    appearance.change(false);

    expect(root.dataset.theme).toBe('light');
  });

  it('テーマ以外（文字の大きさなど）を変えると、エンジンへ設定を渡す。data-theme のつけ直しはしない（聞き手が増えない）', () => {
    const { root, appearance, readerService, change } = setup({ dark: true });

    change({ fontScale: 1.4 });

    expect(readerService.calls).toBe(1);
    expect(root.dataset.theme).toBe('dark');
    expect(appearance.listenerCount).toBe(2);
  });

  it('続けて変えると、変えた回数だけ、エンジンへ渡す（まとめない）', () => {
    const { readerService, change } = setup();

    change({ fontScale: 1.2 });
    change({ fontScale: 1.4 });
    change({ lineHeight: 2 });

    expect(readerService.calls).toBe(3);
  });

  it('同じ設定のオブジェクトを入れ直しても、エンジンへ渡さない', () => {
    const { stores, readerService, settings } = setup();

    stores.settings.getState().setSettings(settings());

    expect(readerService.calls).toBe(0);
  });

  it('同じ外観を入れ直しても、エンジンへ渡さない', () => {
    const { stores, readerService } = setup({ dark: false });

    stores.settings.getState().setAppearance('light');

    expect(readerService.calls).toBe(0);
  });
});

describe('startSettingsEffects：エンジンへ渡すのに失敗したとき', () => {
  it('失敗は、onFailure に、そのまま渡す（1回）', async () => {
    const { readerService, failures, change } = setup();
    const failure: AppError = { code: 'ENGINE', detail: '設定を当てられない' };
    readerService.result = err(failure);

    change({ fontScale: 1.4 });
    await readerService.settled();

    expect(failures).toStrictEqual([failure]);
  });

  it('成功のときは、onFailure を呼ばない', async () => {
    const { readerService, failures, change } = setup();

    change({ fontScale: 1.4 });
    await readerService.settled();

    expect(readerService.calls).toBe(1);
    expect(failures).toStrictEqual([]);
  });
});

describe('startSettingsEffects：やめる', () => {
  it('返す関数を呼ぶと、聞き手をすべて解き、以後は、設定や外観が変わっても、何も起きない', () => {
    const { stores, root, appearance, readerService, stop, change } = setup({ dark: false });
    expect(appearance.listenerCount).toBe(2);

    stop();
    change({ theme: 'sepia', fontScale: 1.4 });
    appearance.change(true);
    stores.settings.getState().setAppearance('light');

    expect(appearance.listenerCount).toBe(0);
    expect(readerService.calls).toBe(0);
    expect(root.dataset.theme).toBe('light');
  });

  it('data-theme は、消さずに残す', () => {
    const { root, stop } = setup({ dark: true });

    stop();

    expect(root.dataset.theme).toBe('dark');
  });

  it('設定のテーマを変えたあとでも、すべての聞き手を解く（最後に当てたテーマの聞き手も）', () => {
    const { appearance, stop, change } = setup();
    change({ theme: 'sepia' });
    change({ theme: 'system' });

    stop();

    expect(appearance.listenerCount).toBe(0);
  });
});
