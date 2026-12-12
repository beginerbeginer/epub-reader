import { ok } from '../../shared/result.ts';
import type { Result } from '../../shared/result.ts';
import type { AppError } from '../../shared/types/errors.ts';
import type { DataSessionSource } from '../storage/data-session.ts';
import type { IpcHandlers } from './register.ts';

// 設定の 2 経路（`settings:load`・`settings:save`）の処理（詳細設計§6.5「設定の経路の処理」。M2-10a）。Electron に依存しない。
// どちらも、データフォルダの束（`DataSession`）を尋ね、書き手（`SettingsStore`。§8.4.1）に渡す。
//
// あえてやらなかったこと：
// - `settings:save` で、保存した設定を返すこと。経路の出力は `undefined`（§6.2）。画面は、送った設定を持っている。
// - 書き込みの成功を、画面に先に返して、あとで書くこと。成功は、置き換えが済んだことを表す（NFR-09）。
// - 入力の検証（送信元・引数の形）。`registerIpc` が、処理の前に行う（§6.4）。書き手も、書く前に同じ検査をする。

export type SettingsChannel = 'settings:load' | 'settings:save';

export interface SettingsHandlerDeps {
  /** データフォルダの束。使えないときは、その失敗を、そのまま画面に返す。 */
  readonly session: DataSessionSource;
}

/** 値のない成功の型を、経路の出力（`undefined`）にそろえる。失敗は、そのまま。 */
const done = (result: Result<void, AppError>): Result<undefined, AppError> =>
  result.ok ? ok(undefined) : result;

export function createSettingsHandlers(
  deps: SettingsHandlerDeps,
): Pick<IpcHandlers, SettingsChannel> {
  return {
    'settings:load': () => {
      const session = deps.session();
      if (!session.ok) return Promise.resolve(session);
      return session.value.settings.load();
    },

    'settings:save': async (settings) => {
      const session = deps.session();
      if (!session.ok) return session;
      return done(await session.value.settings.save(settings));
    },
  };
}
