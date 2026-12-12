import { DEFAULT_SETTINGS } from '../../shared/constants.ts';
import { err, ok } from '../../shared/result.ts';
import type { Result } from '../../shared/result.ts';
import type { AppError } from '../../shared/types/errors.ts';
import type { Settings } from '../../shared/types/settings.ts';
import { nodeAtomicFs } from './atomic-write.ts';
import type { AtomicFs } from './atomic-write.ts';
import { parseSettingsFile } from './data-files.ts';
import { SETTINGS_FILE_NAME } from './data-layout.ts';
import { readJsonFile, writeJsonFile } from './json-file.ts';
import { createWriteQueue } from './write-queue.ts';
import type { WriteQueue } from './write-queue.ts';
import { join } from 'node:path';

// 設定（`settings.json`）の書き手（詳細設計§8.4.1。M2-10a）。有効世代に 1 つのファイルを、全体で読み、全体で置き換える。
// 本ごとの読書データの書き手（`userdata-store.ts`）と同じ作りで、キュー `settings`（§8.3）で直列にする。
//
// あえてやらなかったこと：
// - 読んだ値を、メモリに持つこと。書くのは、設定を変えたときだけで、読むのは、起動のときと画面を開くときだけ。食い違いを抱えるほうが、
//   高くつく。
// - 壊れた設定を、既定値で補って読むこと。利用者の設定を、黙って捨てる（§8.1 の方針）。`load` は失敗を返し、画面が通知にする。
// - 項目ごとの部分更新。`Settings` は 7 項目で、画面が全体を持つ（§11.4）。全体を送らせれば、読んで・変えて・書く、の間の割り込みがない。
// - 強制終了の地点を足すこと。SP-08 の地点は、取り込み・削除・読書データ。設定は、置き換えの前後のどちらかで、確定状態が決まる。
// - `save` が、保存した設定を返すこと。経路の出力は `undefined`（§6.2）。

/** 設定の書き込みの列のキー（詳細設計§8.3）。`load` と `save` は、このキーで、呼んだ順に 1 つずつ動く。 */
export const SETTINGS_QUEUE_KEY = 'settings';

export interface SettingsStore {
  /** 設定を読む。ファイルがなければ、既定の設定の写し（ファイルは作らない）。壊れていれば、失敗。 */
  load(): Promise<Result<Settings, AppError>>;
  /** 検査して、置き換える。成功は、置き換え（`rename`）が済んだこと。 */
  save(settings: Settings): Promise<Result<void, AppError>>;
}

export interface SettingsStoreOptions {
  /** 有効世代のフォルダ（`settings.json` を置く）。 */
  generationRoot: string;
  /** 既定は新しいキュー。アプリは、蔵書の索引・読書データと、1 つを共有する（終了時の待ち。§7.4）。 */
  queue?: WriteQueue;
  /** 試験が、失敗を起こすために差し替える（§8.2）。 */
  fs?: AtomicFs;
}

export function createSettingsStore(options: SettingsStoreOptions): SettingsStore {
  const queue = options.queue ?? createWriteQueue();
  const fs = options.fs ?? nodeAtomicFs;
  const path = join(options.generationRoot, SETTINGS_FILE_NAME);

  return {
    load: () =>
      queue.run(SETTINGS_QUEUE_KEY, async () => {
        const file = await readJsonFile(path);
        if (!file.ok) {
          // 写しを返す：呼ぶ側が書き換えても、既定は変わらない
          return file.error.code === 'NOT_FOUND' ? ok({ ...DEFAULT_SETTINGS }) : err(file.error);
        }
        return parseSettingsFile(file.value);
      }),

    save: (settings) =>
      queue.run(SETTINGS_QUEUE_KEY, async () => {
        // 書く値も、読むときと同じ検査を通る（知らない項目は、ここで落ちる）
        const checked = parseSettingsFile(settings);
        if (!checked.ok) return err(checked.error);
        return writeJsonFile(path, checked.value, fs);
      }),
  };
}
