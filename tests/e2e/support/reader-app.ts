import {
  _electron as electron,
  expect,
  test as base,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SecurityEvent } from '../../../src/main/security/types.ts';
import {
  IPC_TEST_KEY,
  type IpcTestBehavior,
  type IpcTestCall,
  type IpcTestError,
  type IpcTestState,
} from '../../../src/main/test-hooks/ipc-handlers.ts';
import { SECURITY_LOG_KEY, type SecurityLog } from '../../../src/main/test-hooks/security-log.ts';
import { TEST_USER_DATA_ENV } from '../../../src/shared/constants.ts';
import type { IpcInvokeChannel } from '../../../src/shared/ipc/channels.ts';

// 実Electronの試験の、起動の補助（詳細設計§15、テスト計画書§2.1）。実Electronの試験は、必ずこれで起動する。
// `_electron.launch` を直接呼ぶと、次のどれかを忘れる。①試験用ビルドを指す、②データフォルダを一時フォルダにする
// （忘れると、試験用ビルドは起動しない）、③ダイアログと外部ブラウザを置き換える（忘れると、本物のダイアログが開いて、
// 試験が止まる）、④開発用サーバーへ向かう環境変数を外す。
//
// あえてやらなかったこと：
// - アプリの終了のあとで、一時フォルダを残して中身を調べる仕組み。失敗の調査には、試験の出力と Playwright の
//   トレースがあり、データフォルダの中身が要るときは、その試験の中で、終了の前に読む。残すと、一時フォルダが
//   溜まり、次の試験が前のデータを拾う原因になる。
// - ダイアログの置き換えを、`dialog` のモジュールごと差し替える方法。main のコードが取り出して持っている
//   `dialog` の参照と食い違う。持ち物（showOpenDialog など）だけを置き換えれば、同じ `dialog` を持つ全員に届く。
// - Playwright の `electronApp.evaluate` に渡す関数の外の変数を使うこと。関数は文字列にされて main に送られる
//   ので、外の変数は見えない。状態は main の globalThis に置き、引数は evaluate の第2引数で渡す。

/** 試験用ビルド（pnpm build:e2e）の入口。詳細設計§7.1。 */
export const TEST_BUILD_ENTRY = resolve('out-e2e/main/index.js');

/** Linux（開発用コンテナ）では、root で動かすときに Chromium のサンドボックスを切る必要がある。macOS では付けない（docs/10 §3.2）。 */
export const PLATFORM_ARGS: readonly string[] =
  process.platform === 'linux' ? ['--no-sandbox'] : [];

/**
 * 試験用ビルドを起動するときに、環境から外す変数。
 * ELECTRON_RENDERER_URL：あると、画面を、開発用のサーバーから読もうとする。
 * ELECTRON_RUN_AS_NODE：あると、Electron が Node.js として動き、アプリが始まらない（一部のエディタの端末が付ける）。
 */
const REMOVED_ENVIRONMENT = ['ELECTRON_RENDERER_URL', 'ELECTRON_RUN_AS_NODE'] as const;

/** 試験用ビルドを起動するときの環境変数。データフォルダの指定は、含めない（呼ぶ側が足す）。 */
export function baseEnvironment(): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (name === TEST_USER_DATA_ENV) continue;
    if ((REMOVED_ENVIRONMENT as readonly string[]).includes(name)) continue;
    environment[name] = value;
  }
  return environment;
}

/** 置き換えた showOpenDialog の、次の結果：選んだファイルのパス、または取消。 */
export type OpenAnswer = { readonly selected: readonly string[] } | 'cancel';
/** 置き換えた showSaveDialog の、次の結果：選んだ保存先のパス、または取消。 */
export type SaveAnswer = { readonly selected: string } | 'cancel';

/** 置き換えたダイアログが、呼ばれたときの記録。 */
export interface DialogCall {
  /** ウインドウを渡して（モーダルとして）呼ばれたか。 */
  readonly withWindow: boolean;
  /** 呼ぶときに渡された、properties・filters などのオプション。 */
  readonly options: unknown;
}

export interface ReaderApp {
  readonly app: ElectronApplication;
  /** 最初のウインドウ（読み込みの開始まで待ってある）。 */
  readonly window: Page;
  /** この起動が使う、データフォルダ（READER_TEST_USER_DATA）。 */
  readonly userDataDir: string;
  readonly dialogs: {
    /** 次の showOpenDialog に返す結果を、呼ばれる順に積む。 */
    queueOpen(...answers: OpenAnswer[]): Promise<void>;
    /** 次の showSaveDialog に返す結果を、呼ばれる順に積む。 */
    queueSave(...answers: SaveAnswer[]): Promise<void>;
    openCalls(): Promise<DialogCall[]>;
    saveCalls(): Promise<DialogCall[]>;
  };
  readonly shell: {
    /** shell.openExternal に渡されたURLを、呼ばれた順に返す。本物のブラウザは開かない。 */
    openExternalCalls(): Promise<string[]>;
  };
  readonly security: {
    /**
     * main が止めた・断ったことの記録（詳細設計§7.2 の observer）を、古い順に返す。
     * 数えるのは、main に届いたものだけ。CSP や iframe の sandbox が、main に届く前に止めたものは、含まれない。
     */
    events(): Promise<SecurityEvent[]>;
    /** 記録を空にする。起動のときに付く記録（権限の確認など）を、試験の前に捨てるのに使う。 */
    clear(): Promise<void>;
  };
  readonly ipc: {
    /**
     * 経路の処理に、動きを差し込む（詳細設計§7.1「IPC の処理の差し替え」）。差し込んだ動きは、本番の処理より優先され、
     * この起動の間だけ効く。`ok`：値を返す、`fail`：失敗を返す、`throw`：例外を投げる（受け口が、`IO` の失敗にそろえる）。
     */
    setBehavior(channel: IpcInvokeChannel, behavior: IpcTestBehavior): Promise<void>;
    /**
     * 処理に届いた呼び出し（古い順）。送信元の検査・引数の数・入力の検証で止まった呼び出しは、処理に届かないので、入らない。
     * アプリが、起動のときに自分で呼ぶ経路（`STARTUP_IPC_CHANNELS`）の呼び出しは、起動の補助が取り除いてある（詳細設計§15）。
     */
    calls(): Promise<IpcTestCall[]>;
    /** main の `onUnexpectedError` が受けた例外（古い順）。画面に返った失敗には、元のメッセージが入らない。ここには、入る。 */
    errors(): Promise<IpcTestError[]>;
  };
  /** アプリを閉じる。二重に閉じてもよい。一時フォルダは、試験の終わりに、まとめて消える。 */
  close(): Promise<void>;
}

export interface LaunchOptions {
  /**
   * 使うデータフォルダ。省略すると、新しい一時フォルダを作る。同じフォルダで起動し直す試験（終了→再起動）は、
   * 前の起動の `userDataDir` を渡す。渡したフォルダは、補助が消さない（作った側が消す）。
   */
  readonly userDataDir?: string;
  /**
   * 起動するアプリに足す環境変数。補助が決める `READER_TEST_USER_DATA` より、あとに足すので、上書きできる。
   * 使い道：試験用ビルドに起動を断らせる（`READER_TEST_USER_DATA` を空にする）、のちの、クラッシュの試験が、
   * 仕掛けの環境変数（`READER_TEST_CRASH_AT` など）を渡す。
   */
  readonly environment?: Readonly<Record<string, string>>;
  /**
   * 起動するアプリに足す起動引数（Chromium の起動スイッチなど）。補助が決める引数（`PLATFORM_ARGS`）の、あとに足す。
   * 使い道：通信の記録を取る `--log-net-log=<ファイル>`（SP-05 の、ブラウザプロセスの通信の試験）。
   * 試験用ビルドの入口（`TEST_BUILD_ENTRY`）は、必ず、最後に置く（補助が決める。呼ぶ側は、入口を渡さない）。
   */
  readonly args?: readonly string[];
}

/** main の globalThis に置く、置き換えの状態。evaluate の関数の中だけで使う（型は、コンパイルのときだけ）。 */
interface ReplacementState {
  openAnswers: OpenAnswer[];
  saveAnswers: SaveAnswer[];
  openCalls: DialogCall[];
  saveCalls: DialogCall[];
  externalUrls: string[];
}
interface StateHolder {
  __readerE2E: ReplacementState;
}
/** main の globalThis に置いてある、止めた記録（src/main/test-hooks/security-log.ts）。evaluate の関数の中だけで使う。 */
type SecurityLogHolder = Record<string, SecurityLog | undefined>;
/** main の globalThis に置いてある、IPC の処理の差し替えの状態（src/main/test-hooks/ipc-handlers.ts）。evaluate の関数の中だけで使う。 */
type IpcTestHolder = Record<string, IpcTestState | undefined>;

/** ダイアログと外部ブラウザを置き換える。起動の直後に1回だけ呼ぶ。 */
async function installReplacements(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ dialog, shell }) => {
    const state: ReplacementState = {
      openAnswers: [],
      saveAnswers: [],
      openCalls: [],
      saveCalls: [],
      externalUrls: [],
    };
    (globalThis as unknown as StateHolder).__readerE2E = state;

    // dialog.showOpenDialog(window, options) と dialog.showOpenDialog(options) の、どちらの形でも呼べる。
    const record = (calls: DialogCall[], args: unknown[]): void => {
      const withWindow = args.length >= 2 && args[0] !== undefined && args[0] !== null;
      calls.push({ withWindow, options: args.length >= 2 ? args[1] : args[0] });
    };

    dialog.showOpenDialog = (...args: unknown[]) => {
      record(state.openCalls, args);
      const answer = state.openAnswers.shift();
      if (answer === undefined) {
        return Promise.reject(
          new Error(
            '置き換えた dialog.showOpenDialog に、返す結果が積まれていません（reader.dialogs.queueOpen で積む）',
          ),
        );
      }
      return Promise.resolve(
        answer === 'cancel'
          ? { canceled: true, filePaths: [] }
          : { canceled: false, filePaths: [...answer.selected] },
      );
    };

    dialog.showSaveDialog = (...args: unknown[]) => {
      record(state.saveCalls, args);
      const answer = state.saveAnswers.shift();
      if (answer === undefined) {
        return Promise.reject(
          new Error(
            '置き換えた dialog.showSaveDialog に、返す結果が積まれていません（reader.dialogs.queueSave で積む）',
          ),
        );
      }
      return Promise.resolve(
        answer === 'cancel'
          ? { canceled: true, filePath: '' }
          : { canceled: false, filePath: answer.selected },
      );
    };

    // 設計にあるダイアログは、ファイルを開く・保存するの2つだけ。ほかは、本物を開くと、人が閉じるまで試験が
    // 止まる（同期版は main ごと止まる）。止まるより、すぐに、理由つきで落ちるほうがよい。
    const unsupported = (name: string) => () => {
      throw new Error(
        `dialog.${name} は、設計にないダイアログです。本物を開かないよう、置き換えてあります`,
      );
    };
    dialog.showOpenDialogSync = unsupported('showOpenDialogSync');
    dialog.showSaveDialogSync = unsupported('showSaveDialogSync');
    dialog.showMessageBox = unsupported('showMessageBox');
    dialog.showMessageBoxSync = unsupported('showMessageBoxSync');
    dialog.showErrorBox = unsupported('showErrorBox');

    shell.openExternal = (url: string) => {
      state.externalUrls.push(url);
      return Promise.resolve();
    };
  });
}

function describeReaderApp(app: ElectronApplication, window: Page, userDataDir: string): ReaderApp {
  return {
    app,
    window,
    userDataDir,
    dialogs: {
      queueOpen: (...answers) =>
        app.evaluate((_electron, queued) => {
          (globalThis as unknown as StateHolder).__readerE2E.openAnswers.push(...queued);
        }, answers),
      queueSave: (...answers) =>
        app.evaluate((_electron, queued) => {
          (globalThis as unknown as StateHolder).__readerE2E.saveAnswers.push(...queued);
        }, answers),
      openCalls: () =>
        app.evaluate(() => (globalThis as unknown as StateHolder).__readerE2E.openCalls),
      saveCalls: () =>
        app.evaluate(() => (globalThis as unknown as StateHolder).__readerE2E.saveCalls),
    },
    shell: {
      openExternalCalls: () =>
        app.evaluate(() => (globalThis as unknown as StateHolder).__readerE2E.externalUrls),
    },
    security: {
      events: () =>
        app.evaluate((_electron, key) => {
          const log = (globalThis as unknown as SecurityLogHolder)[key];
          if (log === undefined) {
            throw new Error(
              '止めた記録が、main にありません。試験用ビルド（pnpm build:e2e）で起動していますか',
            );
          }
          return log.events();
        }, SECURITY_LOG_KEY),
      clear: () =>
        app.evaluate((_electron, key) => {
          const log = (globalThis as unknown as SecurityLogHolder)[key];
          if (log === undefined) {
            throw new Error(
              '止めた記録が、main にありません。試験用ビルド（pnpm build:e2e）で起動していますか',
            );
          }
          log.clear();
        }, SECURITY_LOG_KEY),
    },
    ipc: {
      setBehavior: (channel, behavior) =>
        app.evaluate(
          (_electron, { key, name, injected }) => {
            const state = (globalThis as unknown as IpcTestHolder)[key];
            if (state === undefined) {
              throw new Error(
                'IPC の処理の差し替えが、main にありません。試験用ビルド（pnpm build:e2e）で起動していますか',
              );
            }
            (state.behaviors as Record<string, IpcTestBehavior | undefined>)[name] = injected;
          },
          { key: IPC_TEST_KEY, name: channel, injected: behavior },
        ),
      calls: () =>
        app.evaluate((_electron, key) => {
          const state = (globalThis as unknown as IpcTestHolder)[key];
          if (state === undefined) {
            throw new Error(
              'IPC の処理の差し替えが、main にありません。試験用ビルド（pnpm build:e2e）で起動していますか',
            );
          }
          return state.calls;
        }, IPC_TEST_KEY),
      errors: () =>
        app.evaluate((_electron, key) => {
          const state = (globalThis as unknown as IpcTestHolder)[key];
          if (state === undefined) {
            throw new Error(
              'IPC の処理の差し替えが、main にありません。試験用ビルド（pnpm build:e2e）で起動していますか',
            );
          }
          return state.errors;
        }, IPC_TEST_KEY),
    },
    close: () => app.close(),
  };
}

/**
 * 起動したアプリ（後始末のために覚えておく）。
 * `child` は、起動の直後に取っておく。アプリを閉じたあとの `app.process()` は、Playwright が例外にする。
 */
interface Launched {
  readonly app: ElectronApplication;
  readonly child: ChildProcess;
}

/** アプリを閉じたあと、プロセスが終わるのを待つ最長の時間。Playwright の close が返った直後は、まだ終了を受け取っていないことがある。 */
const EXIT_GRACE_MS = 5_000;

/** 一時フォルダを消すときの設定。Node の rm は、フォルダがまだ使われているとき（EBUSY・ENOTEMPTY・EPERM など）、指定した回数だけ、やり直す。 */
const REMOVE_OPTIONS = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 } as const;

async function waitForExit(child: ChildProcess): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  return new Promise<boolean>((settle) => {
    const timer = setTimeout(() => {
      settle(false);
    }, EXIT_GRACE_MS);
    child.once('exit', () => {
      clearTimeout(timer);
      settle(true);
    });
  });
}

/**
 * アプリが、起動のときに、自分で呼ぶ経路（詳細設計§15「起動のときの呼び出し」）。
 * 画面の組み立て（`mountApp`。詳細設計§11.5）が、起動のとき、蔵書を 1 回読み込む（`library:load`）。
 * 起動のときに呼ぶ経路が増えたら、ここに足す（足し忘れると、`settleStartupCalls` が、記録の食い違いを示して落ちる）。
 */
const STARTUP_IPC_CHANNELS: readonly IpcInvokeChannel[] = ['library:load'];

/** 起動のときの呼び出しが、IPC の処理の記録に入るのを待つ最長の時間。macOS の CI の、起動の直後は遅いことがある。 */
const STARTUP_CALLS_TIMEOUT_MS = 30_000;

/**
 * 起動のときの呼び出し（`STARTUP_IPC_CHANNELS`）が、IPC の処理の記録に入るのを待ち、記録から外す。
 * 起動の直後の画面は、読み込みが終わる前に、補助が返ってくることがあるので、記録の中身を見て待つ（固定の時間は待たない）。
 * 外すのは、記録の先頭の、起動のときの分だけ。そのあとに入った呼び出し（想定外の呼び出しや、試験が起こした呼び出し）は、残す。
 * 例外の記録（`errors`）は、触らない。起動のときに処理が投げた例外を、隠さないため。
 */
async function settleStartupCalls(reader: ReaderApp): Promise<void> {
  await expect
    .poll(
      async () =>
        (await reader.ipc.calls())
          .slice(0, STARTUP_IPC_CHANNELS.length)
          .map((call) => call.channel),
      {
        message: `起動のとき、画面が呼ぶ経路（${STARTUP_IPC_CHANNELS.join('、')}）の呼び出しが、IPC の処理の記録に入りませんでした。起動のときに呼ぶ経路を増やしたなら、STARTUP_IPC_CHANNELS に足してください（詳細設計§15）`,
        timeout: STARTUP_CALLS_TIMEOUT_MS,
      },
    )
    .toStrictEqual([...STARTUP_IPC_CHANNELS]);
  await reader.app.evaluate(
    (_electron, { key, count }) => {
      const state = (globalThis as unknown as IpcTestHolder)[key];
      if (state === undefined) {
        throw new Error(
          'IPC の処理の差し替えが、main にありません。試験用ビルド（pnpm build:e2e）で起動していますか',
        );
      }
      state.calls.splice(0, count);
    },
    { key: IPC_TEST_KEY, count: STARTUP_IPC_CHANNELS.length },
  );
}

/** 2 つ目の起動が、断られて終わるのを待つ最長の時間。 */
const SECOND_INSTANCE_EXIT_TIMEOUT_MS = 30_000;

/** 断られた 2 つ目の起動の結果。 */
export interface RefusedLaunch {
  /** プロセスの終了コード（シグナルで終わったときは `null`）。 */
  readonly exitCode: number | null;
}

/** electron パッケージが、実行ファイルのパスとして返す文字列（型の宣言は、Electron の API になっている）。 */
function electronExecutable(): string {
  const executable: unknown = createRequire(import.meta.url)('electron');
  if (typeof executable !== 'string') throw new Error('electron の実行ファイルのパスが取れません');
  return executable;
}

/**
 * 同じデータフォルダで、2 つ目を起動し、断られて（ウインドウを開かずに）終わるのを待つ（詳細設計§7.1「単一インスタンス」）。
 * `launchReaderApp` は、ウインドウが開く前提なので、使えない。ここは、起動の環境（試験用ビルド・データフォルダ・環境変数）
 * だけは、補助と同じにそろえる。30 秒で終わらなければ、止めて、失敗にする。
 */
async function launchRefused(userDataDir: string): Promise<RefusedLaunch> {
  if (!existsSync(TEST_BUILD_ENTRY)) {
    throw new Error(
      `試験用ビルドがありません（${TEST_BUILD_ENTRY}）。先に pnpm build:e2e を動かしてください`,
    );
  }
  const child = spawn(electronExecutable(), [...PLATFORM_ARGS, TEST_BUILD_ENTRY], {
    env: { ...baseEnvironment(), [TEST_USER_DATA_ENV]: userDataDir },
    stdio: 'ignore',
  });
  return new Promise<RefusedLaunch>((settle, fail) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      fail(new Error('2 つ目の起動が、断られずに、動き続けた（ロックが取られていない）'));
    }, SECOND_INSTANCE_EXIT_TIMEOUT_MS);
    child.once('error', (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.once('exit', (exitCode) => {
      clearTimeout(timer);
      settle({ exitCode });
    });
  });
}

export const test = base.extend<{
  /** 試験用ビルドを起動する。試験の終わりに、起動したアプリを閉じ、作った一時フォルダを消す（試験が失敗しても）。 */
  launchReaderApp: (options?: LaunchOptions) => Promise<ReaderApp>;
  /** 動いているアプリと同じデータフォルダで、2 つ目を起動し、断られて終わるのを待つ（単一インスタンス。M2-06a）。 */
  launchRefusedSecondInstance: (userDataDir: string) => Promise<RefusedLaunch>;
}>({
  // eslint-disable-next-line no-empty-pattern -- Playwright は、フィクスチャの第1引数が、分割代入であることを求める
  launchRefusedSecondInstance: async ({}, use) => {
    await use(launchRefused);
  },

  // eslint-disable-next-line no-empty-pattern -- Playwright は、フィクスチャの第1引数が、分割代入であることを求める
  launchReaderApp: async ({}, use) => {
    const launched: Launched[] = [];
    // 補助が作った一時フォルダ。`launched` には、起動できたアプリしか入らないので、別に覚える。
    // 起動に失敗したときも、作ったフォルダを、後始末の対象から落とさない。
    const createdDirectories: string[] = [];

    await use(async (options = {}) => {
      if (!existsSync(TEST_BUILD_ENTRY)) {
        throw new Error(
          `試験用ビルドがありません（${TEST_BUILD_ENTRY}）。先に pnpm build:e2e を動かしてください（docs/10 §3）`,
        );
      }
      let userDataDir = options.userDataDir;
      let createdDirectory: string | undefined;
      if (userDataDir === undefined) {
        createdDirectory = await mkdtemp(join(tmpdir(), 'reader-e2e-'));
        createdDirectories.push(createdDirectory);
        userDataDir = createdDirectory;
      }
      let app: ElectronApplication;
      try {
        app = await electron.launch({
          args: [...PLATFORM_ARGS, ...(options.args ?? []), TEST_BUILD_ENTRY],
          env: { ...baseEnvironment(), [TEST_USER_DATA_ENV]: userDataDir, ...options.environment },
          // macOS の CI で、Electron の初回の起動は、数秒かかることがある
          timeout: 60_000,
        });
      } catch (error) {
        // 起動できなかったときは、その場でフォルダを消す。Playwright は、起動に失敗すると、プロセスを止めてから
        // 例外を投げるので、消したあとに、アプリが書き込むことはない。
        // 消すのは、補助が作ったフォルダだけ。`userDataDir` を呼ぶ側が渡したときは、呼ぶ側のものなので、触らない。
        // ここで消せなくても、元の起動の失敗を、後始末の失敗で隠さない。残ったフォルダは、試験の終わりの後始末が、
        // もう一度消そうとして、それでも残れば、試験を失敗にする。
        if (createdDirectory !== undefined) {
          await rm(createdDirectory, REMOVE_OPTIONS).catch(() => undefined);
        }
        throw error;
      }
      // 起動できたら、すぐに覚える。最初のウインドウを待つ間に失敗しても、あとで閉じられるように
      launched.push({ app, child: app.process() });
      const reader = describeReaderApp(app, await app.firstWindow(), userDataDir);
      // 置き換えの前に、画面の読み込みを待つ必要はない。起動から置き換えまでの間にダイアログが開くことは、
      // いまの設計にない（ダイアログは、画面の操作から開く）
      await installReplacements(app);
      await reader.window.waitForLoadState('domcontentloaded');
      await settleStartupCalls(reader);
      return reader;
    });

    // 後始末。試験が途中で落ちても、起動したアプリが残らず、一時フォルダが溜まらない。
    // 閉じる前にアプリが終わっていてもよい（試験が、終了そのものを確かめるとき）。
    // 後始末が終わらなかったときは、黙って流さず、試験を失敗にする。アプリが残ったまま一時フォルダを消すと、
    // アプリが、消えたあとのフォルダへ書き込んで、フォルダが残る。
    const problems: string[] = [];
    for (const { app, child } of [...launched].reverse()) {
      await app.close().catch(() => undefined);
      if (!(await waitForExit(child))) {
        problems.push(`起動したアプリ（pid ${String(child.pid)}）が、終了していない`);
      }
    }
    for (const directory of createdDirectories) {
      await rm(directory, REMOVE_OPTIONS);
      if (existsSync(directory)) problems.push(`一時フォルダが、消えていない：${directory}`);
    }
    if (problems.length > 0) {
      throw new Error(`試験の後始末が終わらなかった：\n${problems.join('\n')}`);
    }
  },
});

export { expect };
