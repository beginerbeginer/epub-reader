import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';

// ビルドの種類：本番のバンドルから、試験用の仕掛けが消えること（詳細設計§7.1「試験用ビルド」、M1-07a）。
// 本番（pnpm build）と試験用（pnpm build:e2e の --mode e2e）の2つを、一時フォルダへ実際にビルドして、
// 出力の中身を調べる。設定（electron.vite.config.ts）が、ビルド時の定数を、モードごとに正しく置き換えるか、
// 置き換わったあとの分岐が、バンドルから本当に消えるかは、実際にビルドしないと分からない。
//
// 実行：node --test "scripts/*.test.ts"（pnpm test:scripts）。2回のビルドで数秒かかる。
//
// あえてやらなかったこと：
// - pnpm build の前の patches:apply は動かさない。パッチは foliate-js を読む renderer にだけ関わり、
//   この検査が見る main には関わらない。vendor/foliate-js を、試験が書き換えるのも避けたい。
//   renderer が foliate-js を読むようになったら（M3-06）、ビルドが失敗して気づける。
// - 出力の文字列を、1つずつ照合しない。READER_TEST_ という接頭辞（環境変数の名前の決まり）で見る。
//   試験用の仕掛けが増えても（READER_TEST_CRASH_AT など）、この検査を直さずに守れる。
// - 配布物（.app）の中身は見ない。それは PKG の仕事（M3-18）。ここで守るのは、ビルドの出力まで。
// - 出力を、リポジトリの out/・out-e2e/ に書かない。開発中の出力や、動いている E2E を壊さないため。

const root = resolve(import.meta.dirname, '..');
const electronVite = join(root, 'node_modules/electron-vite/bin/electron-vite.js');

/** 試験用の仕掛けの名前の決まり（環境変数）。 */
const TEST_ONLY_NAME = /READER_TEST_/;

function build(outDir: string, mode?: string): void {
  const args = [
    electronVite,
    'build',
    ...(mode === undefined ? [] : ['--mode', mode]),
    '--outDir',
    outDir,
    '--logLevel',
    'error',
  ];
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    encoding: 'utf8',
    timeout: 120_000,
  });
  assert.equal(
    result.status,
    0,
    `ビルドに失敗した（モード：${mode ?? '本番'}）\n${result.stdout}${result.stderr}`,
  );
}

/** フォルダの下のファイルを、すべて、フォルダからの相対パスで返す。 */
function filesUnder(directory: string): string[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)))
    .sort();
}

/** 正規表現に当たるファイルを、フォルダからの相対パスで返す。 */
function filesMatching(directory: string, pattern: RegExp, within = ''): string[] {
  return filesUnder(directory)
    .filter((file) => file.startsWith(within))
    .filter((file) => pattern.test(readFileSync(join(directory, file), 'utf8')));
}

describe('ビルドの種類：本番のバンドルから、試験用の仕掛けが消える', () => {
  let work = '';
  let production = '';
  let e2e = '';

  before(
    () => {
      work = mkdtempSync(join(tmpdir(), 'build-modes-'));
      production = join(work, 'out');
      e2e = join(work, 'out-e2e');
      build(production);
      build(e2e, 'e2e');
    },
    { timeout: 300_000 },
  );

  after(() => {
    rmSync(work, { recursive: true, force: true });
  });

  test('3つのプロセス（main・preload・renderer）が、どちらのビルドにも出力される', () => {
    for (const directory of [production, e2e]) {
      const files = filesUnder(directory);
      assert.ok(files.includes('main/index.js'), `main/index.js が無い：${files.join(', ')}`);
      assert.ok(
        files.includes('preload/index.cjs'),
        `preload/index.cjs が無い：${files.join(', ')}`,
      );
      assert.ok(
        files.includes('renderer/index.html'),
        `renderer/index.html が無い：${files.join(', ')}`,
      );
    }
  });

  // 検査の目が、見えていることの確認。これが無いと、「本番に無い」の検査は、何を探しても無いと答える
  // 検査（探す文字列が違っていても通る検査）になりうる。
  test('試験用ビルドの main には、データフォルダの環境変数の名前（READER_TEST_USER_DATA）がある', () => {
    assert.deepEqual(filesMatching(e2e, /READER_TEST_USER_DATA/), ['main/index.js']);
  });

  test('本番ビルドの出力には、READER_TEST_ で始まる名前が、どのファイルにも1つもない', () => {
    assert.deepEqual(filesMatching(production, TEST_ONLY_NAME), []);
  });

  test('本番ビルドの main に、試験用の仕掛けの関数名（prepareTestBuild）も、ビルド時の定数の名前も残っていない', () => {
    assert.deepEqual(filesMatching(production, /prepareTestBuild/), []);
    assert.deepEqual(filesMatching(production, /__READER_TEST_HOOKS__/), []);
  });

  test('試験用ビルドでも、ビルド時の定数の名前は残らない（定数は値に置き換わっている）', () => {
    assert.deepEqual(filesMatching(e2e, /__READER_TEST_HOOKS__/), []);
  });

  test('試験用ビルドでも、仕掛けが入るのは main だけ（preload と renderer には、READER_TEST_ が入らない）', () => {
    assert.deepEqual(filesMatching(e2e, TEST_ONLY_NAME, 'preload/'), []);
    assert.deepEqual(filesMatching(e2e, TEST_ONLY_NAME, 'renderer/'), []);
  });

  // M1-05c：本を表示する、確認用のページ（e2e-host）。試験用ビルドにだけ入る。
  // 本番に残ると、本番のアプリが、試験のための入り口を持つことになる。
  test('確認用のページ（e2e-host）は、試験用ビルドの renderer にだけ出力される', () => {
    assert.ok(
      filesUnder(e2e).includes('renderer/adapters/foliate/e2e-host.html'),
      `試験用ビルドに、確認用のページが無い：${filesUnder(e2e).join(', ')}`,
    );
    assert.deepEqual(
      filesUnder(production).filter((file) => file.includes('e2e-host')),
      [],
    );
    assert.deepEqual(filesMatching(production, /e2e-host/), []);
  });

  // M3-07b-2：本番の renderer にも、foliate-js が入る。`main.tsx` が、アダプタ（`FoliateEngine`）を作るため。
  // 試験用ビルドには、確認用のページ（e2e-host）と、アダプタの両方から入る。
  test('foliate-js（<foliate-view>）は、試験用ビルドにも、本番ビルドにも、renderer に入る', () => {
    // 検査の目が見えていることの確認：試験用ビルドの renderer に、foliate-js の要素の登録がある
    assert.ok(
      filesMatching(e2e, /foliate-view/, 'renderer/').length > 0,
      '試験用ビルドの renderer に、foliate-view が無い',
    );
    // 本番の renderer には、アダプタを通して入る。入っていないなら、本を表示する部品が、本番の画面に無い。
    // あえてやらなかったこと：本番に、確認用のページ（e2e-host）の取り込みが漏れていないかを、ここで見直すこと。
    // 上の試験が、本番に e2e-host を含む出力が無いことを見ている。foliate-js が入ることと、確認用のページが入ることは、
    // 別のこと。
    assert.ok(
      filesMatching(production, /foliate-view/, 'renderer/').length > 0,
      '本番の renderer に、foliate-view が無い（アダプタが、本番の画面から使われていない）',
    );
  });

  // M2-04：M1-05c が入れた、試験用ビルドだけの仮の本の置き場（testDataRoot）を、取り除いた。試験用ビルドも、本番と同じ、
  // 有効世代（active.json が指す世代）を使う。仮の置き場が、どちらのバンドルにも、戻ってきていないことを見張る。
  test('仮の本の置き場（testDataRoot）は、試験用ビルドにも、本番ビルドにも、残っていない', () => {
    assert.deepEqual(filesMatching(e2e, /testDataRoot/), []);
    assert.deepEqual(filesMatching(production, /testDataRoot/), []);
  });

  // M1-05d：止めた・断ったことの記録（observer の受け口）。試験用ビルドにだけ入る。
  // 本番に残ると、本番のアプリが、通信・遷移・権限の記録を、globalThis に溜め続ける。
  test('止めた記録の置き場所（__readerSecurityLog）と、記録の関数は、試験用ビルドの main にだけある', () => {
    // 試験用ビルドは、名前を、後ろまで一致させる（`\b`）。試験の補助が読む名前に、文字が足されたものが入っても、気づく。
    // 本番は、前方一致のまま（`__readerSecurityLog` で始まる名前は、何であっても、入ってはならない）。
    assert.deepEqual(filesMatching(e2e, /__readerSecurityLog\b/), ['main/index.js']);
    assert.deepEqual(filesMatching(e2e, /installSecurityLog/), ['main/index.js']);
    assert.deepEqual(filesMatching(production, /__readerSecurityLog/), []);
    assert.deepEqual(filesMatching(production, /installSecurityLog|createSecurityLog/), []);
  });

  // M2-05c2：IPC の処理の差し替え（試験が、経路ごとの処理の動きを差し込む仕掛け）。試験用ビルドにだけ入る。
  // 本番に残ると、本番のアプリに、画面から届いた入力を溜め続ける置き場所と、処理を差し替えられる口が残る。
  test('IPC の処理の差し替えの置き場所（__readerIpcTest）と、仕掛けの関数は、試験用ビルドの main にだけある', () => {
    // 試験用ビルドは、名前を、後ろまで一致させる（`\b`）。試験の補助が読む名前に、文字が足されたものが入っても、気づく。
    // 本番は、前方一致のまま（`__readerIpcTest` で始まる名前は、何であっても、入ってはならない）。
    assert.deepEqual(filesMatching(e2e, /__readerIpcTest\b/), ['main/index.js']);
    assert.deepEqual(filesMatching(e2e, /installIpcTest/), ['main/index.js']);
    assert.deepEqual(filesMatching(production, /__readerIpcTest/), []);
    assert.deepEqual(filesMatching(production, /installIpcTest/), []);
  });

  test('package.json の build:e2e は、試験用のモードで動かし、本番の build は、試験用のモードにも出力先にも触れない', () => {
    const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      readonly scripts: Readonly<Record<string, string>>;
    };
    assert.match(scripts['build:e2e'] ?? '', /--mode e2e/);
    assert.doesNotMatch(scripts.build ?? '', /--mode/);
    assert.doesNotMatch(scripts.build ?? '', /out-e2e/);
  });
});

// 出力先は、ビルドの種類（モード）で決まる。設定（electron.vite.config.ts）を読んで、実際にビルドせずに調べる。
// 上のビルドの検査は、`--outDir` で出力先を一時フォルダへ逸らしているので、既定の出力先は見ていない。
//
// あえてやらなかったこと：
// - build:e2e に `--outDir out-e2e`（相対パス）を渡す作り。electron-vite 6.0.0 は、相対パスの outDir を、
//   renderer の root（src/renderer）から解決する。main・preload は out-e2e/ に出るのに、renderer だけ
//   src/renderer/out-e2e/ に出て、画面が出ないアプリになる（SP-07a の試験①が、これで落ちて分かった）。
//   絶対パスで渡せば直るが、package.json に、シェルの書き方（$PWD）が入る。出力先は、設定のほうに置いた。
// - 既定の出力先へ実際にビルドする検査。開発中の out/・out-e2e/ を、試験が書き換えてしまう。
//   出力が、実際に、アプリから読める位置に出ることは、実Electronの試験（SP-07a ①）が確かめる。
describe('ビルドの出力先：本番は out/、試験用は out-e2e/', () => {
  interface ProcessConfig {
    readonly build?: { readonly outDir?: string };
  }
  interface UserConfig {
    readonly main: ProcessConfig;
    readonly preload: ProcessConfig;
    readonly renderer: ProcessConfig;
  }
  type ConfigFunction = (environment: { mode: string; command: 'build' }) => UserConfig;

  async function resolveConfig(mode: string): Promise<UserConfig> {
    const module = (await import(pathToFileURL(join(root, 'electron.vite.config.ts')).href)) as {
      readonly default: unknown;
    };
    assert.equal(
      typeof module.default,
      'function',
      '設定は、モードを受け取る関数でなければならない',
    );
    return (module.default as ConfigFunction)({ mode, command: 'build' });
  }

  for (const [mode, directory] of [
    ['production', 'out'],
    ['e2e', 'out-e2e'],
  ] as const) {
    test(`${mode} のモードでは、3つのプロセスの出力先が、どれも ${directory}/ の下の、絶対パスになる`, async () => {
      const config = await resolveConfig(mode);

      for (const name of ['main', 'preload', 'renderer'] as const) {
        assert.equal(config[name].build?.outDir, resolve(root, directory, name), name);
      }
    });
  }

  test('build:e2e は、出力先を、コマンドラインの --outDir で渡さない', () => {
    const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      readonly scripts: Readonly<Record<string, string>>;
    };
    assert.doesNotMatch(scripts['build:e2e'] ?? '', /--outDir/);
  });
});
