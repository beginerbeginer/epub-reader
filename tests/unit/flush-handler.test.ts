import { describe, expect, it } from 'vitest';
import { createFlushHandler } from '../../src/renderer/application/services/flush-handler.ts';
import { err, ok } from '../../src/shared/result.ts';
import type { Result } from '../../src/shared/result.ts';
import type { AppError } from '../../src/shared/types/errors.ts';

// 終了時の保存依頼を受ける処理（詳細設計§7.4「画面の側」。M2-06c）。`ReaderService.flush` は偽物で、呼ばれた回数と結果を決める。
//
// あえてやらなかったこと：
// - 実際に、位置が書き切られること。tests/e2e/restore-position.spec.ts が、実 Electron で確かめる。
// - `lifecycle:flushDone` で応えること。preload の役目（tests/main/preload-reader-api.test.ts が確かめる）。

function fakeService(results: Result<void, AppError>[]): {
  service: { flush(): Promise<Result<void, AppError>> };
  calls: () => number;
} {
  let calls = 0;
  return {
    calls: () => calls,
    service: {
      flush: () => {
        const result = results[Math.min(calls, results.length - 1)] ?? ok(undefined);
        calls += 1;
        return Promise.resolve(result);
      },
    },
  };
}

describe('createFlushHandler', () => {
  it('flush が成功なら、flush を 1 回呼んで、何も返さずに終わる', async () => {
    const fake = fakeService([ok(undefined)]);

    await expect(createFlushHandler(fake.service)()).resolves.toBeUndefined();
    expect(fake.calls()).toBe(1);
  });

  it('flush が失敗なら、例外を投げる（失敗の種類が、文面に入る）', async () => {
    const fake = fakeService([err({ code: 'DISK_FULL' })]);

    await expect(createFlushHandler(fake.service)()).rejects.toThrow('DISK_FULL');
    expect(fake.calls()).toBe(1);
  });

  it('呼ぶたびに flush を呼ぶ（前の結果を使い回さない）', async () => {
    const fake = fakeService([err({ code: 'IO' }), ok(undefined)]);
    const handler = createFlushHandler(fake.service);

    await expect(handler()).rejects.toThrow('IO');
    await expect(handler()).resolves.toBeUndefined();
    expect(fake.calls()).toBe(2);
  });
});
