import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { release, tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { TEST_USER_DATA_ENV } from '../../src/shared/constants.ts';
import {
  baseEnvironment,
  expect,
  PLATFORM_ARGS,
  TEST_BUILD_ENTRY,
  test,
  type ReaderApp,
} from './support/reader-app.ts';

// SP-07a：実Electronの自動起動（docs/06 §3 SP-07。結果は docs/spikes/SP-07a.md）。
// 試験用ビルド（pnpm build:e2e の out-e2e/）を、Playwright の `_electron.launch` で起動し、次の4つを確かめる。
// 試験の名前の ①〜④ は、スパイク計画書の番号。起動と置き換えは、tests/e2e/support/reader-app.ts の補助が行う。
//   ① ウインドウが開く
//   ② 試験用のデータフォルダ（READER_TEST_USER_DATA）が使われる
//   ③ ファイル選択ダイアログを置き換えて、取り込みの入口（選んだファイルが main に届く）ができる
//   ④ shell.openExternal を置き換えて、呼び出しを記録できる
//
// あえてやらなかったこと：
// - 取り込み本体を通す確認。取り込み（M2-08）も、ダイアログを開く画面（M3-04）も、まだ無い。③は、置き換えた
//   ダイアログの結果が、main のコードに届き、選んだファイルが EPUB として読めるところまで。ダイアログを呼ぶ
//   コードが入ったときに、同じ置き換えで通ることは、そのコードの E2E（M2-08、M3-04）が確かめる。
// - パッケージ済みの .app の起動。ヒューズで、Playwright から起動できない（docs/10 §4.3）。
// - CDP（connectOverCDP）への切り替え。`_electron` で足りたので、不合格のときの代替案は使わなかった。
// - 画面の見た目の確認。実Electronの描画は、E2E の画像比較（S-01・S-02。docs/05 §2）で確かめる。

/** ③で、置き換えたダイアログが返すファイル。Playwright の globalSetup が、試験の前に生成する（docs/05 §3.2）。 */
const F03_EPUB = resolve('tests/fixtures/generated/F-03.epub');

/** localStorage を、画面（renderer）の中で読み書きするための、型だけの宣言。このフォルダの型検査は DOM を持たない。 */
interface StorageHolder {
  readonly localStorage: {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
  };
}

/**
 * webContents.getLastWebPreferences() の型だけの宣言。この関数は Electron に実在するが、型定義（electron.d.ts）には
 * 載っていない。ウインドウを作ったときの webPreferences が、設計どおりに効いていることの確認に使う。
 */
interface LastWebPreferencesReader {
  getLastWebPreferences(): Record<string, unknown>;
}

function writeStorage(reader: ReaderApp, value: string): Promise<void> {
  return reader.window.evaluate((stored) => {
    (globalThis as unknown as StorageHolder).localStorage.setItem('sp07a', stored);
  }, value);
}

function readStorage(reader: ReaderApp): Promise<string | null> {
  return reader.window.evaluate(() =>
    (globalThis as unknown as StorageHolder).localStorage.getItem('sp07a'),
  );
}

/** 記録に残す、実行環境の様子（macOS の版は、CI のログから読む）。 */
function describeEnvironment(): string {
  const os =
    process.platform === 'darwin'
      ? `macOS ${execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim()} (${execFileSync('sw_vers', ['-buildVersion'], { encoding: 'utf8' }).trim()})`
      : `${process.platform} ${release()}`;
  return `${os}, ${process.arch}`;
}

interface ExitResult {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stderr: string;
}

/** 試験用ビルドを、補助を通さずに起動して、終了するまで待つ。起動できない場合（誤った使い方）の確認に使う。 */
function runUntilExit(environment: Record<string, string>): Promise<ExitResult> {
  const electronPath = createRequire(join(process.cwd(), 'package.json'))('electron') as string;
  const exitTimeoutMs = 20_000;
  return new Promise((settle, reject) => {
    const child = spawn(electronPath, [...PLATFORM_ARGS, TEST_BUILD_ENTRY], {
      env: environment,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`${String(exitTimeoutMs)}ms たっても終了しない。stderr：\n${stderr}`));
    }, exitTimeoutMs);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      settle({ code, signal, stderr });
    });
  });
}

test.describe('SP-07a 実Electronの自動起動 @spike', () => {
  test.describe('① ウインドウが開く', () => {
    test('試験用ビルドを起動すると、ウインドウが1つだけ開き、画面（renderer）に蔵書の画面が表示される', async ({
      launchReaderApp,
    }) => {
      const reader = await launchReaderApp();

      await expect(reader.window.getByTestId('library-screen')).toBeVisible();
      expect(reader.app.windows()).toHaveLength(1);
      const state = await reader.app.evaluate(({ BrowserWindow }) => ({
        windows: BrowserWindow.getAllWindows().length,
        visible: BrowserWindow.getAllWindows()[0]?.isVisible(),
        electron: process.versions.electron,
        chrome: process.versions.chrome,
      }));
      expect(state.windows).toBe(1);
      expect(state.visible).toBe(true);
      // 記録用。Electron と Chromium の版は、docs/spikes/SP-07a.md の先頭の表に書く
      console.log(
        `SP-07a 実行環境：${describeEnvironment()}、Electron ${state.electron}、Chromium ${state.chrome}`,
      );
    });

    test('ウインドウは、設計どおりの webPreferences（contextIsolation・sandbox・nodeIntegration）で開く', async ({
      launchReaderApp,
    }) => {
      const reader = await launchReaderApp();

      const preferences = await reader.app.evaluate(({ BrowserWindow }) =>
        (
          BrowserWindow.getAllWindows()[0]?.webContents as unknown as
            LastWebPreferencesReader | undefined
        )?.getLastWebPreferences(),
      );

      expect(preferences).toMatchObject({
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
      });
    });

    test('ウインドウを閉じると、アプリが終了する', async ({ launchReaderApp }) => {
      const reader = await launchReaderApp();

      const closed = reader.app.waitForEvent('close');
      // 閉じた瞬間にアプリが終わるので、この evaluate は、結果を返す前に切れることがある
      await reader.app
        .evaluate(({ BrowserWindow }) => {
          BrowserWindow.getAllWindows()[0]?.close();
        })
        .catch(() => undefined);
      await closed;
    });

    test('開発用サーバーを指す環境変数（ELECTRON_RENDERER_URL）が環境にあっても、画面は、ビルドした renderer から読む', async ({
      launchReaderApp,
    }) => {
      const before = process.env.ELECTRON_RENDERER_URL;
      process.env.ELECTRON_RENDERER_URL = 'http://127.0.0.1:1/';
      try {
        const reader = await launchReaderApp();

        await expect(reader.window.getByTestId('library-screen')).toBeVisible();
      } finally {
        if (before === undefined) delete process.env.ELECTRON_RENDERER_URL;
        else process.env.ELECTRON_RENDERER_URL = before;
      }
    });
  });

  test.describe('② 試験用のデータフォルダ（READER_TEST_USER_DATA）が使われる', () => {
    test('指定した一時フォルダが、アプリのデータの置き場所（userData・sessionData）になる', async ({
      launchReaderApp,
    }) => {
      const reader = await launchReaderApp();

      const paths = await reader.app.evaluate(({ app }) => ({
        userData: app.getPath('userData'),
        sessionData: app.getPath('sessionData'),
      }));

      expect(paths).toEqual({ userData: reader.userDataDir, sessionData: reader.userDataDir });
    });

    test('一時フォルダに、アプリのデータが書かれ、同じフォルダで起動し直すと残っている', async ({
      launchReaderApp,
    }) => {
      const first = await launchReaderApp();
      await writeStorage(first, 'kept');
      await first.close();

      const second = await launchReaderApp({ userDataDir: first.userDataDir });

      expect(second.userDataDir).toBe(first.userDataDir);
      expect(await readStorage(second)).toBe('kept');
    });

    test('別々の一時フォルダなら、2つのアプリを同時に起動でき、データは混ざらない', async ({
      launchReaderApp,
    }) => {
      const first = await launchReaderApp();
      const second = await launchReaderApp();
      expect(second.userDataDir).not.toBe(first.userDataDir);

      await writeStorage(first, 'first');
      await writeStorage(second, 'second');

      expect(await readStorage(first)).toBe('first');
      expect(await readStorage(second)).toBe('second');
    });

    test('単一インスタンスのロックは、データフォルダごとに取られる（ロックを持つ側は true、別のフォルダのアプリも true）', async ({
      launchReaderApp,
    }) => {
      // アプリが、起動のときにロックを取る（M2-06a）ので、同じフォルダの 2 つ目は、起動できない
      // （tests/e2e/single-instance.spec.ts が確かめる）。ここでは、ロックが、フォルダごとに独立していることだけを見る
      const lock = (reader: ReaderApp): Promise<boolean> =>
        reader.app.evaluate(({ app }) => app.requestSingleInstanceLock());
      const first = await launchReaderApp();
      const otherFolder = await launchReaderApp();

      expect(await lock(first)).toBe(true);
      expect(await lock(otherFolder)).toBe(true);
    });

    test('指定が無い・空・相対パスの試験用ビルドは、何も開かず、データフォルダに触れずに、終了コード 64 で終了する', async () => {
      // 製品や開発の既定のデータフォルダを使ってしまわないことを見るため、既定の置き場所（home の下）を
      // 一時フォルダに向ける。Linux では HOME の下の .config/Electron、macOS では Library/Application Support/Electron
      const home = await mkdtemp(join(tmpdir(), 'reader-e2e-home-'));
      try {
        const homeEnvironment = { HOME: home, XDG_CONFIG_HOME: join(home, '.config') };
        const cases: Record<string, string>[] = [
          {},
          { [TEST_USER_DATA_ENV]: '' },
          { [TEST_USER_DATA_ENV]: 'relative/dir' },
        ];

        for (const extra of cases) {
          const label = JSON.stringify(extra);
          const result = await runUntilExit({ ...baseEnvironment(), ...homeEnvironment, ...extra });

          // 終了コード 64 は、詳細設計§7.1 の約束（EXIT_CODE_TEST_BUILD_MISUSE）
          expect(result.code, `${label}：終了コード`).toBe(64);
          expect(result.stderr, `${label}：理由に、環境変数の名前がある`).toContain(
            TEST_USER_DATA_ENV,
          );
        }

        const entries = await readdir(home, { recursive: true });
        expect(
          entries.filter((entry) => entry.split(sep).includes('Electron')),
          '既定のデータフォルダ（…/Electron）を作らない',
        ).toEqual([]);
        expect(
          entries.filter((entry) => entry.split(sep).includes('relative')),
          '相対パスを、作業フォルダの下に作らない',
        ).toEqual([]);
      } finally {
        await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      }
    });
  });

  test.describe('③ ファイル選択ダイアログを置き換えて、選んだファイルが main に届く', () => {
    test('置き換えたダイアログは、積んだ結果（選択・取消）を、呼ばれた順に返し、渡された引数を記録する', async ({
      launchReaderApp,
    }) => {
      const reader = await launchReaderApp();
      await reader.dialogs.queueOpen({ selected: [F03_EPUB] }, 'cancel');

      const answers = await reader.app.evaluate(async ({ dialog, BrowserWindow }) => {
        const owner = BrowserWindow.getAllWindows()[0];
        if (owner === undefined) throw new Error('ウインドウが無い');
        const picked = await dialog.showOpenDialog(owner, {
          properties: ['openFile', 'multiSelections'],
          filters: [{ name: 'EPUB', extensions: ['epub'] }],
        });
        const cancelled = await dialog.showOpenDialog({ properties: ['openFile'] });
        return { picked, cancelled };
      });

      expect(answers.picked).toEqual({ canceled: false, filePaths: [F03_EPUB] });
      expect(answers.cancelled).toEqual({ canceled: true, filePaths: [] });
      expect(await reader.dialogs.openCalls()).toEqual([
        {
          withWindow: true,
          options: {
            properties: ['openFile', 'multiSelections'],
            filters: [{ name: 'EPUB', extensions: ['epub'] }],
          },
        },
        { withWindow: false, options: { properties: ['openFile'] } },
      ]);
    });

    test('選んだファイル（F-03）を、main が EPUB のコンテナ（先頭が mimetype の ZIP）として読める', async ({
      launchReaderApp,
    }) => {
      const reader = await launchReaderApp();
      await reader.dialogs.queueOpen({ selected: [F03_EPUB] });

      // main の中で、ダイアログの結果のパスを開く。パスは、main の外（renderer）へ出さない
      const container = await reader.app.evaluate(async ({ dialog }) => {
        const fs = process.getBuiltinModule('node:fs');
        const { canceled, filePaths } = await dialog.showOpenDialog({ properties: ['openFile'] });
        const [path] = filePaths;
        if (path === undefined)
          return { canceled, signature: '', firstEntry: '', compression: -1, mimetype: '' };
        const bytes = fs.readFileSync(path);
        const nameLength = bytes.readUInt16LE(26);
        const extraLength = bytes.readUInt16LE(28);
        const contentStart = 30 + nameLength + extraLength;
        return {
          canceled,
          signature: bytes.subarray(0, 4).toString('hex'),
          firstEntry: bytes.toString('latin1', 30, 30 + nameLength),
          compression: bytes.readUInt16LE(8),
          mimetype: bytes.toString('latin1', contentStart, contentStart + 20),
        };
      });

      expect(container).toEqual({
        canceled: false,
        signature: '504b0304',
        firstEntry: 'mimetype',
        compression: 0,
        mimetype: 'application/epub+zip',
      });
    });

    test('結果を積まずに呼ぶと、本物のダイアログを開かず、理由つきの例外になる', async ({
      launchReaderApp,
    }) => {
      const reader = await launchReaderApp();

      await expect(
        reader.app.evaluate(({ dialog }) => dialog.showOpenDialog({ properties: ['openFile'] })),
      ).rejects.toThrow('queueOpen');
      await expect(
        reader.app.evaluate(({ dialog }) => dialog.showSaveDialog({ defaultPath: 'backup.zip' })),
      ).rejects.toThrow('queueSave');
    });

    test('保存のダイアログ（showSaveDialog）も、選択・取消を返す', async ({ launchReaderApp }) => {
      const reader = await launchReaderApp();
      await reader.dialogs.queueSave({ selected: '/tmp/backup.zip' }, 'cancel');

      const answers = await reader.app.evaluate(async ({ dialog }) => ({
        saved: await dialog.showSaveDialog({ defaultPath: 'backup.zip' }),
        cancelled: await dialog.showSaveDialog({ defaultPath: 'notes.md' }),
      }));

      expect(answers.saved).toEqual({ canceled: false, filePath: '/tmp/backup.zip' });
      expect(answers.cancelled).toEqual({ canceled: true, filePath: '' });
      expect(await reader.dialogs.saveCalls()).toEqual([
        { withWindow: false, options: { defaultPath: 'backup.zip' } },
        { withWindow: false, options: { defaultPath: 'notes.md' } },
      ]);
    });

    test('設計にないダイアログ（同期版、メッセージボックス、エラーボックス）は、本物を開かず、例外になる', async ({
      launchReaderApp,
    }) => {
      const reader = await launchReaderApp();

      // 設計にあるのは、ファイルを開く・保存するの2つだけ（詳細設計§15）。ほかの5つは、本物が開くと、人が閉じるまで
      // 試験が止まる（同期版は main ごと止まる）。止まるより、どれが呼ばれたかの分かる例外で、すぐに落ちる。
      await expect(
        reader.app.evaluate(({ dialog }) =>
          dialog.showOpenDialogSync({ properties: ['openFile'] }),
        ),
      ).rejects.toThrow(/dialog\.showOpenDialogSync は、設計にないダイアログ/);
      await expect(
        reader.app.evaluate(({ dialog }) => dialog.showSaveDialogSync({ title: '保存' })),
      ).rejects.toThrow(/dialog\.showSaveDialogSync は、設計にないダイアログ/);
      await expect(
        reader.app.evaluate(({ dialog }) => dialog.showMessageBoxSync({ message: '確認' })),
      ).rejects.toThrow(/dialog\.showMessageBoxSync は、設計にないダイアログ/);
      await expect(
        reader.app.evaluate(({ dialog }) => dialog.showMessageBox({ message: '確認' })),
      ).rejects.toThrow(/dialog\.showMessageBox は、設計にないダイアログ/);
      await expect(
        reader.app.evaluate(({ dialog }) => {
          dialog.showErrorBox('エラー', '内容');
        }),
      ).rejects.toThrow(/dialog\.showErrorBox は、設計にないダイアログ/);
      expect(await reader.dialogs.openCalls()).toEqual([]);
      expect(await reader.dialogs.saveCalls()).toEqual([]);
    });
  });

  test.describe('④ shell.openExternal を置き換えて、呼び出しを記録できる', () => {
    test('渡されたURLを、呼ばれた順に記録する（本物のブラウザは開かない）', async ({
      launchReaderApp,
    }) => {
      const reader = await launchReaderApp();
      expect(await reader.shell.openExternalCalls()).toEqual([]);

      await reader.app.evaluate(async ({ shell }) => {
        await shell.openExternal('https://example.com/a?b=1');
        await shell.openExternal('https://example.org/');
        await shell.openExternal('https://example.com/a?b=1');
      });

      expect(await reader.shell.openExternalCalls()).toEqual([
        'https://example.com/a?b=1',
        'https://example.org/',
        'https://example.com/a?b=1',
      ]);
    });
  });

  // 起動の補助（tests/e2e/support/reader-app.ts）が、起動するアプリに渡す環境変数。①〜④のどれでもなく、
  // ①〜④の前提（開発用サーバーへ向かわない、アプリが始まる、データフォルダは呼ぶ側が決める）を守る。
  test.describe('補助：起動に渡す環境変数（baseEnvironment）', () => {
    test('開発用サーバーの指定・Node.js として動かす指定・データフォルダの指定を外し、ほかの変数は残す', () => {
      const removed = ['ELECTRON_RENDERER_URL', 'ELECTRON_RUN_AS_NODE', TEST_USER_DATA_ENV];
      const kept = 'SP07A_KEPT_VARIABLE';
      const names = [...removed, kept];
      const saved = names.map((name) => [name, process.env[name]] as const);
      for (const name of names) process.env[name] = `${name}-value`;
      try {
        const environment = baseEnvironment();

        for (const name of removed) expect(environment, name).not.toHaveProperty(name);
        expect(environment[kept]).toBe(`${kept}-value`);
      } finally {
        for (const [name, value] of saved) {
          if (value === undefined) Reflect.deleteProperty(process.env, name);
          else process.env[name] = value;
        }
      }
    });
  });

  // 起動の補助が、起動するアプリに渡す引数。実際に使うのは、SP-05 の net log（`--log-net-log`）。ここでは、害のない、
  // 名前だけの引数で、「足した引数が、補助が決めた引数のあと、入口の前に、渡した順で並ぶ」ことと、「Chromium が、
  // スイッチとして読む」ことを見る。並びは、main の `process.argv` で見る。`app.commandLine.hasSwitch('no-sandbox')` は、
  // 引数に無くても true になる（Electron が、別の経路で付ける）ので、補助が決めた引数が残るかを見分けられない。
  test.describe('補助：起動に渡す引数（launchReaderApp の args）', () => {
    const FIRST = 'reader-test-launch-first';
    const SECOND = 'reader-test-launch-second';
    const argvOf = (reader: ReaderApp): Promise<string[]> =>
      reader.app.evaluate(() => process.argv.slice(1));

    test('args で渡した引数は、補助が決めた引数のあと、入口の前に、渡した順で並ぶ', async ({
      launchReaderApp,
    }) => {
      const reader = await launchReaderApp({ args: [`--${FIRST}=1`, `--${SECOND}=2`] });

      expect(await argvOf(reader)).toEqual([
        ...PLATFORM_ARGS,
        `--${FIRST}=1`,
        `--${SECOND}=2`,
        TEST_BUILD_ENTRY,
      ]);
    });

    test('args を省くと、補助が決めた引数と、入口だけが並ぶ', async ({ launchReaderApp }) => {
      const reader = await launchReaderApp();

      expect(await argvOf(reader)).toEqual([...PLATFORM_ARGS, TEST_BUILD_ENTRY]);
    });

    test('args で渡した引数は、Chromium のスイッチとして読まれる（コマンドラインの値を引ける）', async ({
      launchReaderApp,
    }) => {
      const reader = await launchReaderApp({ args: [`--${FIRST}=1`, `--${SECOND}=2`] });

      const values = await reader.app.evaluate(
        ({ app }, names) => names.map((name) => app.commandLine.getSwitchValue(name)),
        [FIRST, SECOND],
      );

      expect(values).toEqual(['1', '2']);
    });
  });

  test.describe('補助：起動に失敗したとき（launchReaderApp）', () => {
    // 試験用ビルドに起動を断らせるため、データフォルダの指定を空にする（終了コード 64）。
    // Playwright が投げる例外には、アプリの標準エラー出力が入る。断った理由（環境変数の名前）が入っていれば、
    // 補助が、起動の失敗を、ほかの例外に取り替えていない。
    const REFUSED = { environment: { [TEST_USER_DATA_ENV]: '' } };

    /** 一時フォルダの置き場所（TMPDIR）を、この試験だけの空のフォルダに向けて、何が残るかを数えられるようにする。 */
    async function withPrivateTemporaryRoot(body: (root: string) => Promise<void>): Promise<void> {
      const root = await mkdtemp(join(tmpdir(), 'reader-e2e-root-'));
      const before = process.env.TMPDIR;
      process.env.TMPDIR = root;
      try {
        await body(root);
      } finally {
        if (before === undefined) delete process.env.TMPDIR;
        else process.env.TMPDIR = before;
        await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      }
    }

    test('起動に失敗しても、作りかけの一時フォルダを残さない', async ({ launchReaderApp }) => {
      await withPrivateTemporaryRoot(async (root) => {
        await expect(launchReaderApp(REFUSED)).rejects.toThrow(TEST_USER_DATA_ENV);

        expect(await readdir(root)).toEqual([]);
      });
    });

    test('起動に失敗しても、呼ぶ側が渡したデータフォルダは消さない', async ({
      launchReaderApp,
    }) => {
      await withPrivateTemporaryRoot(async (root) => {
        const mine = join(root, 'mine');
        await mkdir(mine);
        await writeFile(join(mine, 'marker.txt'), 'x');

        await expect(launchReaderApp({ ...REFUSED, userDataDir: mine })).rejects.toThrow(
          TEST_USER_DATA_ENV,
        );

        // 呼ぶ側のフォルダも、中の印も残り、補助が、ほかに一時フォルダを作ってもいない
        expect(await readFile(join(mine, 'marker.txt'), 'utf8')).toBe('x');
        expect(await readdir(root)).toEqual(['mine']);
      });
    });
  });
});
