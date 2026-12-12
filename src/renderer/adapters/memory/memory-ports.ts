// メモリ用の Ports（詳細設計§11.1）。UI 試験（Vite 開発サーバー）と、開発用の `pnpm dev:web` が使う。
// 時刻と乱数は、`MemorySeed.now` で固定できる（詳細設計§15）。
import { err, ok } from '../../../shared/result.ts';
import type { Result } from '../../../shared/result.ts';
import type { AppError } from '../../../shared/types/errors.ts';
import type { IsoDateTime } from '../../../shared/types/ids.ts';
import type { ImportSource } from '../../../shared/types/import.ts';
import type { FilePort } from '../../application/ports/file-port.ts';
import type { Ports } from '../../application/ports/ports.ts';
import type { ShellPort } from '../../application/ports/shell-port.ts';
import type { MemorySeed } from './memory-seed.ts';
import { createMemoryStorage } from './memory-storage.ts';

// ダイアログの結果は、ここでは決めない。いつも、利用者が取り消した、ことにする。成功を返す既定にすると、選んだファイルが
// ないのに、あるように見えてしまう。結果を決めたい試験は、`Ports.file.pickEpubs` を差し替える
// （UI 試験の足場 `tests/ui/support/library-app.ts` の `setPick` が、その例。M3-04b1）。ここに、結果を決める仕組みを足さない
// （本番に近い経路で使う `pnpm dev:web` にも入り、使われない設定が残る）。
const cancelled = (): Promise<Result<never, AppError>> =>
  Promise.resolve(err({ code: 'CANCELLED' }));

const createMemoryFilePort = (): FilePort => ({
  pickEpubs: cancelled,
  fromDroppedFiles: (files) =>
    Promise.resolve(ok(files.map((file): ImportSource => ({ kind: 'token', token: file.name })))),
  pickBackupZip: cancelled,
  pickSaveTarget: cancelled,
  writeText: () => Promise.resolve(ok(undefined)),
});

const createMemoryShellPort = (): ShellPort => ({
  openExternal: () => Promise.resolve(ok(undefined)),
  showDataFolder: () => Promise.resolve(ok(undefined)),
});

export function createMemoryPorts(seed: MemorySeed = {}): Ports {
  return {
    storage: createMemoryStorage(seed),
    file: createMemoryFilePort(),
    shell: createMemoryShellPort(),
    createEngine: () => {
      if (seed.createEngine === undefined) {
        throw new Error(
          'メモリ用のポートに、エンジンの作り方が渡されていない（MemorySeed.createEngine）',
        );
      }
      return seed.createEngine();
    },
    clock: () => seed.now ?? (new Date().toISOString() as IsoDateTime),
    newId: () => crypto.randomUUID(),
  };
}
