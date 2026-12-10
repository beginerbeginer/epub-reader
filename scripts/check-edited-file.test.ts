import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import {
  CHECK_TIMEOUT_MS,
  type Environment,
  formatReport,
  loadTsconfigs,
  main,
  parseHookInput,
  parseOptions,
  planChecks,
  REAL_ENVIRONMENT,
  type RunOptions,
  type RunResult,
  summarizeTscOutput,
  toRelativePath,
  truncateLines,
  TSCONFIGS,
  type Tsconfig,
} from './check-edited-file.ts';

// scripts/check-edited-file.ts（Claude Code が、ファイルを編集するたびに動かす検査。docs/05 §9.1）の試験。
// 実行：node --test "scripts/*.test.ts"（pnpm test:scripts）。
//
// 検査の道具（Prettier、ESLint、tsc）は、偽の環境に置き換えて、何を、どの引数で動かすかと、結果の整え方を確かめる。
// 本物の道具を動かすのは、配線を確かめる、最後の数件だけ（遅い）。

const ROOT = '/repo';

/** 本物の道具を動かす試験の置き場。終わったら消す。 */
const scratch = mkdtempSync(join(tmpdir(), 'check-edited-file-'));
after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const TSCONFIG_LIST: readonly Tsconfig[] = [
  {
    name: 'tsconfig.node.json',
    include: ['src/shared', 'src/main', 'scripts', 'electron.vite.config.ts'],
  },
  { name: 'tsconfig.web.json', include: ['src/shared', 'src/renderer', 'tests/unit'] },
];

// ---------------------------------------------------------------------------------------------
// 偽の環境
// ---------------------------------------------------------------------------------------------

interface Call {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: RunOptions;
}

const OK: RunResult = { status: 0, output: '', timedOut: false };

/** 偽の node_modules。bin の書き方は、パッケージごとに違う（文字列、オブジェクト）。 */
function baseFiles(): Record<string, string> {
  return {
    [`${ROOT}/tsconfig.node.json`]: JSON.stringify({
      extends: './tsconfig.json',
      include: TSCONFIG_LIST[0]?.include,
    }),
    [`${ROOT}/tsconfig.web.json`]: JSON.stringify({
      extends: './tsconfig.json',
      include: TSCONFIG_LIST[1]?.include,
    }),
    // 編集されるファイル（存在しないファイルは、検査しない）
    [`${ROOT}/src/main/a.ts`]: '',
    [`${ROOT}/src/shared/a.ts`]: '',
    [`${ROOT}/docs/a.md`]: '',
    [`${ROOT}/node_modules/prettier/package.json`]: JSON.stringify({ bin: './bin/prettier.cjs' }),
    [`${ROOT}/node_modules/prettier/bin/prettier.cjs`]: '',
    [`${ROOT}/node_modules/eslint/package.json`]: JSON.stringify({
      bin: { eslint: 'bin/eslint.js' },
    }),
    [`${ROOT}/node_modules/eslint/bin/eslint.js`]: '',
    [`${ROOT}/node_modules/typescript/package.json`]: JSON.stringify({
      bin: { tsc: './bin/tsc', tsserver: './bin/tsserver' },
    }),
    [`${ROOT}/node_modules/typescript/bin/tsc`]: '',
  };
}

/** files から、1つのファイルを除いたもの（「ない」状態を作る）。 */
function without(files: Record<string, string>, path: string): Record<string, string> {
  return Object.fromEntries(Object.entries(files).filter(([name]) => name !== path));
}

const PRETTIER_BIN = `${ROOT}/node_modules/prettier/bin/prettier.cjs`;
const ESLINT_BIN = `${ROOT}/node_modules/eslint/bin/eslint.js`;

interface FakeOptions {
  /** 存在するファイル（絶対パス → 中身）。既定は baseFiles()。足したいものは、extraFiles へ。 */
  readonly files?: Record<string, string>;
  readonly extraFiles?: Record<string, string>;
  readonly stdin?: string;
  /** 標準入力を読むときの動き（例外を投げさせたいとき）。 */
  readonly readStdin?: () => string;
  /** シンボリックリンクの名前を、たどった先の名前にする（既定は、そのまま）。 */
  readonly realPath?: (path: string) => string;
  /** 道具ごとの結果。省略すれば、成功。 */
  readonly results?: {
    readonly prettier?: RunResult;
    readonly eslint?: RunResult;
    readonly tsc?: RunResult | ((tsconfig: string) => RunResult);
  };
  /** 結果を、自分で返す（並べて動かすことの確認用）。 */
  readonly run?: (call: Call) => Promise<RunResult>;
}

function fakeEnvironment(options: FakeOptions = {}) {
  const files = { ...(options.files ?? baseFiles()), ...options.extraFiles };
  const realPath = options.realPath ?? ((path: string) => path);
  const calls: Call[] = [];
  const errors: string[] = [];
  const stdinReads: number[] = [];
  const environment: Environment = {
    root: ROOT,
    nodePath: '/usr/bin/node',
    exists: (path) => realPath(path) in files,
    readText: (path) => files[realPath(path)],
    realPath,
    readStdin: () => {
      stdinReads.push(1);
      return options.readStdin === undefined ? (options.stdin ?? '') : options.readStdin();
    },
    error: (message) => {
      errors.push(message);
    },
    run: (command, args, runOptions) => {
      const call = { command, args, options: runOptions };
      calls.push(call);
      if (options.run !== undefined) {
        return options.run(call);
      }
      const bin = args[0];
      const results = options.results ?? {};
      if (bin === PRETTIER_BIN) return Promise.resolve(results.prettier ?? OK);
      if (bin === ESLINT_BIN) return Promise.resolve(results.eslint ?? OK);
      const tsc = results.tsc ?? OK;
      return Promise.resolve(typeof tsc === 'function' ? tsc(args[args.length - 1] ?? '') : tsc);
    },
  };
  return { environment, calls, errors, stdinReads };
}

/** どの道具を動かしたか（呼んだ順ではなく、道具の名前と引数で見る）。 */
function summarize(calls: readonly Call[]): string[] {
  return calls
    .map((call) => {
      const [bin, ...rest] = call.args;
      const tool = bin === PRETTIER_BIN ? 'prettier' : bin === ESLINT_BIN ? 'eslint' : 'tsc';
      return `${tool} ${rest.join(' ')}`;
    })
    .sort();
}

const failed = (output: string, status = 1): RunResult => ({ status, output, timedOut: false });

// ---------------------------------------------------------------------------------------------
// toRelativePath
// ---------------------------------------------------------------------------------------------

describe('toRelativePath（リポジトリの中の、根からの相対パス）', () => {
  test('根の中のファイルは、「/」区切りの相対パスにする', () => {
    assert.equal(toRelativePath(ROOT, `${ROOT}/src/main/index.ts`), 'src/main/index.ts');
    assert.equal(toRelativePath(ROOT, `${ROOT}/README.md`), 'README.md');
  });

  test('「..」を含む書き方は、たどった先で判定する', () => {
    assert.equal(
      toRelativePath(ROOT, `${ROOT}/src/../vendor/foliate-js/a.js`),
      'vendor/foliate-js/a.js',
    );
    assert.equal(toRelativePath(ROOT, `${ROOT}/src/../../etc/passwd`), undefined);
  });

  test('根の外のファイルと、根そのものは、undefined（名前が似た兄弟のフォルダも、外）', () => {
    assert.equal(toRelativePath(ROOT, '/other/src/a.ts'), undefined);
    assert.equal(toRelativePath(ROOT, '/repo2/src/a.ts'), undefined);
    assert.equal(toRelativePath(ROOT, ROOT), undefined);
    assert.equal(toRelativePath(ROOT, '/'), undefined);
  });

  test('名前が「..」で始まるだけのフォルダは、根の中（上の階層ではない）', () => {
    assert.equal(toRelativePath(ROOT, `${ROOT}/..hidden/a.ts`), '..hidden/a.ts');
  });
});

// ---------------------------------------------------------------------------------------------
// planChecks
// ---------------------------------------------------------------------------------------------

describe('planChecks（どのファイルに、どの検査をかけるか）', () => {
  const plan = (path: string) => planChecks(path, TSCONFIG_LIST);

  test('main・scripts の TypeScript：Prettier、ESLint、node 側の型検査', () => {
    assert.deepEqual(plan('src/main/index.ts'), {
      relativePath: 'src/main/index.ts',
      eslint: true,
      tsconfigs: ['tsconfig.node.json'],
    });
    assert.deepEqual(plan('scripts/a.test.ts')?.tsconfigs, ['tsconfig.node.json']);
    assert.deepEqual(plan('electron.vite.config.ts')?.tsconfigs, ['tsconfig.node.json']);
  });

  test('renderer の TypeScript（tsx も）：web 側の型検査', () => {
    assert.deepEqual(plan('src/renderer/ui/App.tsx')?.tsconfigs, ['tsconfig.web.json']);
    assert.deepEqual(plan('tests/unit/a.test.ts')?.tsconfigs, ['tsconfig.web.json']);
  });

  test('src/shared のように、両方の tsconfig に含まれるファイルは、両方で型検査する', () => {
    assert.deepEqual(plan('src/shared/constants.ts')?.tsconfigs, [
      'tsconfig.node.json',
      'tsconfig.web.json',
    ]);
  });

  test('ディレクトリの指定は、名前が前方一致するだけの別のフォルダを含めない（src/main2 は、src/main ではない）', () => {
    assert.deepEqual(plan('src/main2/a.ts')?.tsconfigs, []);
    assert.deepEqual(plan('scripts-old/a.ts')?.tsconfigs, []);
  });

  test('どの tsconfig にも入っていない TypeScript は、型検査をしない（ESLint と Prettier はかける）', () => {
    assert.deepEqual(plan('tests/local-only/a.ts'), {
      relativePath: 'tests/local-only/a.ts',
      eslint: true,
      tsconfigs: [],
    });
  });

  test('JavaScript：ESLint はかけるが、型検査はかけない', () => {
    for (const path of ['eslint.config.js', 'scripts/a.mjs', 'scripts/b.cjs']) {
      assert.deepEqual(plan(path), { relativePath: path, eslint: true, tsconfigs: [] }, path);
    }
  });

  test('ほかの種類（JSON、Markdown、CSS）：Prettier だけ（無視するかは、Prettier が決める）', () => {
    for (const path of [
      'package.json',
      '.claude/settings.json',
      'docs/05-test-plan.md',
      'src/renderer/styles/a.css',
    ]) {
      assert.deepEqual(plan(path), { relativePath: path, eslint: false, tsconfigs: [] }, path);
    }
  });

  test('拡張子の大小は見ない', () => {
    assert.equal(plan('scripts/A.TS')?.eslint, true);
  });

  test('TypeScript の拡張子（.ts・.tsx・.mts・.cts）は ESLint と型検査。JavaScript の拡張子（.js・.jsx・.mjs・.cjs）は ESLint だけ', () => {
    for (const extension of ['.ts', '.tsx', '.mts', '.cts']) {
      assert.deepEqual(
        plan(`src/main/a${extension}`),
        { relativePath: `src/main/a${extension}`, eslint: true, tsconfigs: ['tsconfig.node.json'] },
        extension,
      );
    }
    for (const extension of ['.js', '.jsx', '.mjs', '.cjs']) {
      assert.deepEqual(
        plan(`src/main/a${extension}`),
        { relativePath: `src/main/a${extension}`, eslint: true, tsconfigs: [] },
        extension,
      );
    }
  });

  test('生成物・取得物・依存のフォルダの中は、何もしない', () => {
    for (const path of [
      '.git/hooks/pre-commit',
      'node_modules/a/index.js',
      'out/main/index.js',
      'out-e2e/main/index.js',
      'dist/a.js',
      'vendor/foliate-js/view.js',
      'tools/epubcheck/a.js',
      'coverage/lcov.info',
      'test-results/a.json',
      'playwright-report/index.html',
      'tests/fixtures/generated/f03.epub',
    ]) {
      assert.equal(plan(path), undefined, path);
    }
  });

  test('名前が前方一致するだけのフォルダ・ファイルは、除外しない（outdated/、vendor.ts）', () => {
    assert.notEqual(plan('outdated/a.ts'), undefined);
    assert.notEqual(plan('out-e2e-notes/a.ts'), undefined);
    assert.notEqual(plan('vendor.ts'), undefined);
    assert.notEqual(plan('tests/fixtures/generated-keep/a.ts'), undefined);
  });

  test('除外するのは、根からのフォルダだけ。途中に出てくるだけのフォルダ名（src/main/out/、scripts/tools/）は、除外しない', () => {
    assert.deepEqual(plan('src/main/out/a.ts')?.tsconfigs, ['tsconfig.node.json']);
    assert.deepEqual(plan('scripts/tools/a.ts')?.tsconfigs, ['tsconfig.node.json']);
    assert.deepEqual(plan('src/main/vendor/a.ts')?.tsconfigs, ['tsconfig.node.json']);
  });

  test('tsconfig に入るのは、根からの名前が一致するものだけ。名前が途中に出てくるだけのファイル（tests/local-only/scripts/）は、入らない', () => {
    assert.deepEqual(plan('tests/local-only/scripts/a.ts')?.tsconfigs, []);
    assert.deepEqual(plan('docs/src/renderer/a.ts')?.tsconfigs, []);
  });
});

// ---------------------------------------------------------------------------------------------
// loadTsconfigs
// ---------------------------------------------------------------------------------------------

describe('loadTsconfigs（型検査の対象の読み取り）', () => {
  const read = (files: Record<string, string>) => (path: string) => files[path];

  test('typecheck が使う2つの tsconfig の、include を読む', () => {
    assert.deepEqual(loadTsconfigs(read(baseFiles()), ROOT), TSCONFIG_LIST);
    assert.deepEqual(TSCONFIGS, ['tsconfig.node.json', 'tsconfig.web.json']);
  });

  test('include の先頭の「./」と、末尾の「/」は、読み取るときに取る', () => {
    const files = {
      ...baseFiles(),
      [`${ROOT}/tsconfig.node.json`]: JSON.stringify({ include: ['./src/main/', 'a.ts'] }),
    };
    assert.deepEqual(loadTsconfigs(read(files), ROOT)[0]?.include, ['src/main', 'a.ts']);
  });

  test('ファイルがなければ、どのファイルかを示して、例外にする', () => {
    const files = without(baseFiles(), `${ROOT}/tsconfig.web.json`);
    assert.throws(
      () => loadTsconfigs(read(files), ROOT),
      /tsconfig\.web\.json を読めません（ファイルがありません）/,
    );
  });

  test('JSON として読めない、include がない、文字列でない項目がある、のどれも、例外にする', () => {
    for (const text of [
      '{',
      '{}',
      '{"include": "src"}',
      '{"include": [1]}',
      '{"include": ["src", 1]}',
      '[]',
      'null',
      '3',
      '"x"',
    ]) {
      const files = { ...baseFiles(), [`${ROOT}/tsconfig.node.json`]: text };
      assert.throws(() => loadTsconfigs(read(files), ROOT), /tsconfig\.node\.json/, text);
    }
  });

  test('読み違えるおそれのある書き方（glob、exclude、files）は、黙って読まず、例外にして、対応を促す', () => {
    for (const text of [
      '{"include": ["src/**/*.ts"]}',
      '{"include": ["src/*"]}',
      '{"include": ["src/?.ts"]}',
      '{"include": ["src"], "exclude": ["src/old"]}',
      '{"include": ["src"], "files": ["a.ts"]}',
    ]) {
      const files = { ...baseFiles(), [`${ROOT}/tsconfig.node.json`]: text };
      assert.throws(
        () => loadTsconfigs(read(files), ROOT),
        /tsconfig\.node\.json.*(glob|exclude|files).*scripts\/check-edited-file\.ts/s,
        text,
      );
    }
  });

  test('include の末尾の「/」は、何本でも取る', () => {
    const files = {
      ...baseFiles(),
      [`${ROOT}/tsconfig.node.json`]: JSON.stringify({ include: ['src//', 'a/b///'] }),
    };
    assert.deepEqual(loadTsconfigs(read(files), ROOT)[0]?.include, ['src', 'a/b']);
  });

  test('根全体（「.」「./」「/」と空）、上の階層（「..」「../x」）、絶対パスの書き方も、黙って読まず、例外にする', () => {
    for (const entry of ['.', './', '/', '', '..', '../x', '/abs/path']) {
      const files = {
        ...baseFiles(),
        [`${ROOT}/tsconfig.node.json`]: JSON.stringify({ include: ['src', entry] }),
      };
      assert.throws(
        () => loadTsconfigs(read(files), ROOT),
        /tsconfig\.node\.json.*scripts\/check-edited-file\.ts/s,
        JSON.stringify(entry),
      );
    }
  });

  test('JSON のオブジェクトでない（null、数、文字列）ときは、そう示す', () => {
    for (const text of ['null', '3', '"x"']) {
      const files = { ...baseFiles(), [`${ROOT}/tsconfig.node.json`]: text };
      assert.throws(
        () => loadTsconfigs(read(files), ROOT),
        /tsconfig\.node\.json が、JSON のオブジェクトではありません/,
        text,
      );
    }
  });

  test('「.」や「..」で始まるだけの名前（.storybook、..hidden、a/.b）は、読める', () => {
    const files = {
      ...baseFiles(),
      [`${ROOT}/tsconfig.node.json`]: JSON.stringify({
        include: ['.storybook', '..hidden/x', 'a/.b'],
      }),
    };
    assert.deepEqual(loadTsconfigs(read(files), ROOT)[0]?.include, [
      '.storybook',
      '..hidden/x',
      'a/.b',
    ]);
  });
});

describe('このリポジトリの tsconfig（typecheck が使う2つ）', () => {
  const tsconfigs = loadTsconfigs(REAL_ENVIRONMENT.readText, REAL_ENVIRONMENT.root);

  test('読めて、どちらにも、include の項目がある', () => {
    assert.deepEqual(
      tsconfigs.map((tsconfig) => tsconfig.name),
      [...TSCONFIGS],
    );
    for (const tsconfig of tsconfigs) {
      assert.notEqual(tsconfig.include.length, 0, tsconfig.name);
    }
  });

  test('どのファイルが、どちらの型検査に入るか（main・scripts・テストは node、renderer は web、shared は両方）', () => {
    const projectsOf = (path: string) => planChecks(path, tsconfigs)?.tsconfigs;
    assert.deepEqual(projectsOf('src/shared/constants.ts'), [
      'tsconfig.node.json',
      'tsconfig.web.json',
    ]);
    assert.deepEqual(projectsOf('src/main/index.ts'), ['tsconfig.node.json']);
    assert.deepEqual(projectsOf('src/preload/index.ts'), ['tsconfig.node.json']);
    assert.deepEqual(projectsOf('scripts/check-edited-file.ts'), ['tsconfig.node.json']);
    assert.deepEqual(projectsOf('playwright.config.ts'), ['tsconfig.node.json']);
    assert.deepEqual(projectsOf('tests/main/a.test.ts'), ['tsconfig.node.json']);
    assert.deepEqual(projectsOf('tests/e2e/a.spec.ts'), ['tsconfig.node.json']);
    assert.deepEqual(projectsOf('src/renderer/ui/App.tsx'), ['tsconfig.web.json']);
    assert.deepEqual(projectsOf('tests/unit/a.test.ts'), ['tsconfig.web.json']);
    assert.deepEqual(projectsOf('tests/ui/a.spec.ts'), ['tsconfig.web.json']);
    assert.deepEqual(projectsOf('tests/engine/a.spec.ts'), ['tsconfig.web.json']);
  });
});

// ---------------------------------------------------------------------------------------------
// parseHookInput
// ---------------------------------------------------------------------------------------------

describe('parseHookInput（フックの標準入力）', () => {
  test('tool_input.file_path を、絶対パスで返す', () => {
    const input = JSON.stringify({
      hook_event_name: 'PostToolUse',
      tool_name: 'Write',
      tool_input: { file_path: '/repo/src/a.ts', content: 'x' },
      cwd: '/repo',
    });
    assert.equal(parseHookInput(input, ROOT), '/repo/src/a.ts');
  });

  test('相対パスは、入力の cwd から、cwd がなければ、根から、絶対パスにする', () => {
    const relative = (cwd?: string) =>
      parseHookInput(
        JSON.stringify({
          tool_input: { file_path: 'src/a.ts' },
          ...(cwd === undefined ? {} : { cwd }),
        }),
        ROOT,
      );
    assert.equal(relative('/repo/sub'), '/repo/sub/src/a.ts');
    assert.equal(relative('sub'), '/repo/sub/src/a.ts');
    assert.equal(relative(), '/repo/src/a.ts');
  });

  test('ファイルのパスがなければ（ほかの道具や、空の入力）、undefined', () => {
    for (const input of [
      '{}',
      '{"tool_input": {}}',
      '{"tool_input": {"file_path": ""}}',
      '{"tool_input": {"file_path": 3}}',
      '{"tool_input": null}',
      '{"tool_input": "x"}',
    ]) {
      assert.equal(parseHookInput(input, ROOT), undefined, input);
    }
  });

  test('JSON として読めない入力と、オブジェクトでない入力は、例外にする', () => {
    for (const input of ['', 'not json', '[1]', 'null', '"x"', '3']) {
      assert.throws(() => parseHookInput(input, ROOT), /標準入力/, input);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// 結果の整え方
// ---------------------------------------------------------------------------------------------

describe('truncateLines', () => {
  test('行数が上限以内なら、そのまま（末尾の空白と改行は取る）', () => {
    assert.equal(truncateLines('a\nb\n\n', 2), 'a\nb');
    assert.equal(truncateLines('', 2), '');
  });

  test('上限を超えたら、上限までと、残りの行数を示す', () => {
    assert.equal(truncateLines('1\n2\n3\n4\n5', 3), '1\n2\n3\n…（あと 2 行）');
  });

  test('改行が CRLF でも、同じ（行の終わりの CR は、残さない）', () => {
    assert.equal(truncateLines('1\r\n2\r\n3\r\n', 2), '1\n2\n…（あと 1 行）');
  });

  test('行頭の空白（字下げ）は、取らない', () => {
    assert.equal(truncateLines('  字下げ\n    続き\n', 5), '  字下げ\n    続き');
  });
});

describe('summarizeTscOutput', () => {
  const own = 'scripts/a.ts';
  const line = (file: string, n: number) =>
    `${file}(${String(n)},1): error TS2322: Type 'string' is not assignable to type 'number'.`;

  test('編集したファイルの診断を先に、ほかのファイルの診断を、見出しをつけて後に示す', () => {
    const output = [
      line('scripts/b.ts', 1),
      line(own, 3),
      `${own}(9,1): error TS2304: Cannot find name 'x'.`,
      '  Did you mean y?',
    ].join('\n');
    assert.equal(
      summarizeTscOutput(output, own),
      [
        line(own, 3),
        `${own}(9,1): error TS2304: Cannot find name 'x'.`,
        '  Did you mean y?',
        'ほかのファイルの診断：',
        line('scripts/b.ts', 1),
      ].join('\n'),
    );
  });

  test('ファイルのない診断（設定の誤り）は、編集したファイルの診断と同じ扱いで、先に示す', () => {
    const output = [
      line('scripts/b.ts', 1),
      "error TS5083: Cannot read file '/repo/tsconfig.json'.",
    ].join('\n');
    assert.equal(
      summarizeTscOutput(output, own),
      [
        "error TS5083: Cannot read file '/repo/tsconfig.json'.",
        'ほかのファイルの診断：',
        line('scripts/b.ts', 1),
      ].join('\n'),
    );
  });

  test('編集したファイルの診断は20件まで、ほかのファイルの診断は5件まで。残りは件数で示す', () => {
    const many = (file: string, count: number) =>
      Array.from({ length: count }, (_, index) => line(file, index + 1));
    const output = [...many('scripts/b.ts', 7), ...many(own, 22)].join('\n');
    assert.equal(
      summarizeTscOutput(output, own),
      [
        ...many(own, 20),
        '…ほか 2 件',
        'ほかのファイルの診断：',
        ...many('scripts/b.ts', 5),
        '…ほか 2 件',
      ].join('\n'),
    );
  });

  test('診断として読めない出力は、そのまま（行数を絞って）示す', () => {
    const output = Array.from({ length: 60 }, (_, index) => `行${String(index + 1)}`).join('\n');
    assert.equal(summarizeTscOutput(output, own), truncateLines(output, 40));
    assert.equal(summarizeTscOutput('', own), '');
  });

  test('診断の前の行（読めない行）は、診断に混ぜない', () => {
    const output = ['何かの前置き', line(own, 1)].join('\n');
    assert.equal(summarizeTscOutput(output, own), line(own, 1));
  });

  test('編集したファイルの診断がなく、ほかのファイルの診断だけのとき（呼ぶ側が壊れたとき）も、見出しをつけて示す', () => {
    assert.equal(
      summarizeTscOutput(line('scripts/b.ts', 1), own),
      ['ほかのファイルの診断：', line('scripts/b.ts', 1)].join('\n'),
    );
  });

  test('件数が上限ちょうどのときは、「ほか N 件」を付けない', () => {
    const many = (file: string, count: number) =>
      Array.from({ length: count }, (_, index) => line(file, index + 1));
    const output = [...many(own, 20), ...many('scripts/b.ts', 5)].join('\n');
    assert.equal(
      summarizeTscOutput(output, own),
      [...many(own, 20), 'ほかのファイルの診断：', ...many('scripts/b.ts', 5)].join('\n'),
    );
  });

  test('字下げした続きの行に、「error TS…:」という文字があっても、新しい診断にしない', () => {
    const output = [line('scripts/b.ts', 1), '  関連：error TS2345: 参照', line(own, 2)].join('\n');
    assert.equal(
      summarizeTscOutput(output, own),
      [
        line(own, 2),
        'ほかのファイルの診断：',
        line('scripts/b.ts', 1),
        '  関連：error TS2345: 参照',
      ].join('\n'),
    );
  });

  test('警告（warning TS…）も、診断として読む', () => {
    const warning = `${own}(4,2): warning TS6385: 'x' is deprecated.`;
    assert.equal(
      summarizeTscOutput([warning, line('scripts/b.ts', 1)].join('\n'), own),
      [warning, 'ほかのファイルの診断：', line('scripts/b.ts', 1)].join('\n'),
    );
  });

  test('行・列の番号が2桁以上でも、診断として読む', () => {
    const diagnostic = `${own}(120,45): error TS2322: Type 'string' is not assignable to type 'number'.`;
    assert.equal(
      summarizeTscOutput([line('scripts/b.ts', 1), diagnostic].join('\n'), own),
      [diagnostic, 'ほかのファイルの診断：', line('scripts/b.ts', 1)].join('\n'),
    );
  });

  test('本物の tsc の出力は、末尾に改行がある。CRLF でも、同じ（行末の CR と、末尾の空行は、残さない）', () => {
    const expected = `${line(own, 1)}\n  詳細`;
    assert.equal(summarizeTscOutput(`${line(own, 1)}\n  詳細\n`, own), expected);
    assert.equal(summarizeTscOutput(`${line(own, 1)}\r\n  詳細\r\n`, own), expected);
  });
});

describe('formatReport', () => {
  test('どのファイルの、どの検査が、何を言ったかを、検査ごとに、見出しをつけて示す', () => {
    assert.equal(
      formatReport('scripts/a.ts', [
        { title: 'Prettier', detail: '整形が違います' },
        { title: '型検査（tsconfig.node.json）', detail: '診断' },
      ]),
      [
        'scripts/a.ts の検査で、問題が見つかりました。直してください（コミットの前の pnpm typecheck・pnpm lint と同じ検査です）。',
        '',
        '■ Prettier',
        '整形が違います',
        '',
        '■ 型検査（tsconfig.node.json）',
        '診断',
      ].join('\n'),
    );
  });
});

// ---------------------------------------------------------------------------------------------
// parseOptions
// ---------------------------------------------------------------------------------------------

describe('parseOptions', () => {
  test('引数がなければ、根は既定の場所、ファイルは指定なし（標準入力から読む）', () => {
    assert.deepEqual(parseOptions([], '/default'), { root: '/default' });
  });

  test('--root は絶対のパスにする。--file は、そのまま持つ', () => {
    assert.deepEqual(parseOptions(['--root', 'a/b', '--file', 'src/x.ts'], '/default'), {
      root: resolve('a/b'),
      file: 'src/x.ts',
    });
  });

  test('知らない引数と、余分な引数は、例外にする', () => {
    assert.throws(() => parseOptions(['--nope'], '/default'));
    assert.throws(() => parseOptions(['src/x.ts'], '/default'), /余分な引数.*src\/x\.ts/);
  });

  test('値のない --root と --file は、例外にする', () => {
    assert.throws(() => parseOptions(['--root'], '/default'), /--root.*パス/);
    assert.throws(() => parseOptions(['--file'], '/default'), /--file.*パス/);
  });
});

// ---------------------------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------------------------

describe('main：検査の選び方と、動かし方', () => {
  test('問題がなければ、何も出さず、終了コード0。道具は、node で、根から、決まった引数で動かす', async () => {
    const { environment, calls, errors } = fakeEnvironment();
    assert.equal(await main(['--file', `${ROOT}/src/main/a.ts`], environment), 0);
    assert.deepEqual(errors, []);
    assert.deepEqual(summarize(calls), [
      'eslint --max-warnings 0 --no-warn-ignored src/main/a.ts',
      'prettier --check --ignore-unknown src/main/a.ts',
      'tsc --noEmit --pretty false -p tsconfig.node.json',
    ]);
    assert.equal(CHECK_TIMEOUT_MS, 100_000);
    for (const call of calls) {
      assert.equal(call.command, '/usr/bin/node');
      assert.equal(call.options.cwd, ROOT);
      assert.equal(call.options.timeoutMs, 100_000);
    }
  });

  test('src/shared は、両方の tsconfig で型検査する', async () => {
    const { environment, calls } = fakeEnvironment();
    assert.equal(await main(['--file', `${ROOT}/src/shared/a.ts`], environment), 0);
    assert.deepEqual(summarize(calls), [
      'eslint --max-warnings 0 --no-warn-ignored src/shared/a.ts',
      'prettier --check --ignore-unknown src/shared/a.ts',
      'tsc --noEmit --pretty false -p tsconfig.node.json',
      'tsc --noEmit --pretty false -p tsconfig.web.json',
    ]);
  });

  test('JSON や Markdown は、Prettier だけ。パスは、根からの相対パスで渡す', async () => {
    const { environment, calls } = fakeEnvironment();
    assert.equal(await main(['--file', `${ROOT}/docs/a.md`], environment), 0);
    assert.deepEqual(summarize(calls), ['prettier --check --ignore-unknown docs/a.md']);
  });

  test('--file の相対パスは、根から数える', async () => {
    const { environment, calls } = fakeEnvironment();
    assert.equal(await main(['--file', 'docs/a.md'], environment), 0);
    assert.deepEqual(summarize(calls), ['prettier --check --ignore-unknown docs/a.md']);
  });

  test('検査の対象外（vendor、根の外、消したファイル）は、何も動かさず、終了コード0', async () => {
    const { environment, calls, errors } = fakeEnvironment({
      extraFiles: { [`${ROOT}/vendor/foliate-js/view.js`]: '', '/other/a.ts': '' },
    });
    for (const file of [
      `${ROOT}/vendor/foliate-js/view.js`,
      '/other/a.ts',
      `${ROOT}/src/main/deleted.ts`,
    ]) {
      assert.equal(await main(['--file', file], environment), 0, file);
    }
    assert.deepEqual(calls, []);
    assert.deepEqual(errors, []);
  });

  test('根が、シンボリックリンクの名前で渡されても、たどった先の名前でそろえて、検査する', async () => {
    const realPath = (path: string) => path.replace('/link', ROOT);
    const { environment, calls } = fakeEnvironment({ realPath });
    assert.equal(
      await main(['--root', '/link', '--file', `${ROOT}/src/main/a.ts`], environment),
      0,
    );
    assert.equal(calls.length, 3);
    assert.ok(calls.every((call) => call.options.cwd === '/link'));
    assert.ok(calls.some((call) => call.args.includes('src/main/a.ts')));
  });

  test('編集したファイルが、シンボリックリンクの名前で渡されても、同じ', async () => {
    const realPath = (path: string) => path.replace('/link', ROOT);
    const { environment, calls } = fakeEnvironment({ realPath });
    assert.equal(await main(['--file', '/link/src/main/a.ts'], environment), 0);
    assert.equal(calls.length, 3);
    assert.ok(calls.some((call) => call.args.includes('src/main/a.ts')));
  });

  test('TypeScript でないファイルの検査には、typescript が要らない（なくても、動く）', async () => {
    const { environment, calls } = fakeEnvironment({
      files: without(baseFiles(), `${ROOT}/node_modules/typescript/package.json`),
    });
    assert.equal(await main(['--file', `${ROOT}/docs/a.md`], environment), 0);
    assert.deepEqual(summarize(calls), ['prettier --check --ignore-unknown docs/a.md']);
  });

  test('3つの検査は、並べて動かす（1つの終わりを待たずに、残りを始める）', async () => {
    const waiting: ((result: RunResult) => void)[] = [];
    const { environment, calls } = fakeEnvironment({
      run: () => new Promise<RunResult>((resolveRun) => waiting.push(resolveRun)),
    });
    const done = main(['--file', `${ROOT}/src/main/a.ts`], environment);
    await new Promise((resolveTimer) => setImmediate(resolveTimer));
    assert.equal(calls.length, 3);
    for (const finish of waiting) {
      finish(OK);
    }
    assert.equal(await done, 0);
  });
});

describe('main：問題の報告', () => {
  const file = `${ROOT}/src/main/a.ts`;

  test('Prettier の違反は、直し方を添えて、終了コード2。残りの検査も動かす', async () => {
    const { environment, calls, errors } = fakeEnvironment({
      results: {
        prettier: failed('[warn] src/main/a.ts\n[warn] Code style issues found in the above file.'),
      },
    });
    assert.equal(await main(['--file', file], environment), 2);
    assert.equal(calls.length, 3);
    assert.deepEqual(errors, [
      [
        'src/main/a.ts の検査で、問題が見つかりました。直してください（コミットの前の pnpm typecheck・pnpm lint と同じ検査です）。',
        '',
        '■ Prettier',
        '整形が、Prettier の決まりと違います。`pnpm exec prettier --write src/main/a.ts` で直せます。',
      ].join('\n'),
    ]);
  });

  test('Prettier が、整形の違反以外で失敗したとき（構文の誤りなど）は、その出力を示す', async () => {
    const { environment, errors } = fakeEnvironment({
      results: { prettier: failed("[error] src/main/a.ts: SyntaxError: ';' expected.", 2) },
    });
    assert.equal(await main(['--file', file], environment), 2);
    assert.match(errors.join('\n'), /■ Prettier\n\[error\] src\/main\/a\.ts: SyntaxError/);
    assert.doesNotMatch(errors.join('\n'), /--write/);
  });

  test('Prettier の出力も、行数を絞って示す', async () => {
    const lines = Array.from({ length: 45 }, (_, index) => `[error] 行${String(index + 1)}`);
    const { environment, errors } = fakeEnvironment({
      results: { prettier: failed(lines.join('\n'), 2) },
    });
    assert.equal(await main(['--file', file], environment), 2);
    const report = errors.join('\n');
    assert.match(report, /\[error\] 行40\n…（あと 5 行）/);
    assert.doesNotMatch(report, /行41/);
  });

  test('ESLint の出力を、行数を絞って示す', async () => {
    const lines = Array.from(
      { length: 50 },
      (_, index) => `  ${String(index + 1)}:1  error  規則  rule-${String(index)}`,
    );
    const { environment, errors } = fakeEnvironment({
      results: { eslint: failed(['/repo/src/main/a.ts', ...lines].join('\n')) },
    });
    assert.equal(await main(['--file', file], environment), 2);
    const report = errors.join('\n');
    assert.match(report, /■ ESLint\n\/repo\/src\/main\/a\.ts\n {2}1:1 {2}error/);
    assert.match(report, /…（あと 11 行）/);
  });

  test('型検査は、tsconfig ごとに、編集したファイルの診断を先にして示す', async () => {
    const diagnostic =
      "src/main/a.ts(1,1): error TS2322: Type 'string' is not assignable to type 'number'.";
    const { environment, errors } = fakeEnvironment({
      results: {
        tsc: (tsconfig) => (tsconfig === 'tsconfig.node.json' ? failed(diagnostic, 2) : OK),
      },
    });
    assert.equal(await main(['--file', file], environment), 2);
    assert.equal(
      errors.join('\n'),
      [
        'src/main/a.ts の検査で、問題が見つかりました。直してください（コミットの前の pnpm typecheck・pnpm lint と同じ検査です）。',
        '',
        '■ 型検査（tsconfig.node.json）',
        diagnostic,
      ].join('\n'),
    );
  });

  test('型検査は、ほかのファイルの診断（呼ぶ側が壊れたとき）も、見出しをつけて、後に示す', async () => {
    const own =
      "src/main/a.ts(1,1): error TS2322: Type 'string' is not assignable to type 'number'.";
    const other =
      "src/main/b.ts(3,5): error TS2345: Argument of type 'number' is not assignable to parameter of type 'string'.";
    const { environment, errors } = fakeEnvironment({
      results: {
        tsc: (tsconfig) =>
          tsconfig === 'tsconfig.node.json' ? failed([other, own].join('\n'), 2) : OK,
      },
    });
    assert.equal(await main(['--file', file], environment), 2);
    assert.ok(
      errors
        .join('\n')
        .endsWith(
          ['■ 型検査（tsconfig.node.json）', own, 'ほかのファイルの診断：', other].join('\n'),
        ),
    );
  });

  test('問題が複数あるときは、Prettier、ESLint、型検査の順に、1つの報告にまとめる（動いた順ではない）', async () => {
    const { environment, errors } = fakeEnvironment({
      results: {
        prettier: failed('x'),
        eslint: failed('lint'),
        tsc: failed('src/main/a.ts(1,1): error TS1: m', 2),
      },
    });
    assert.equal(await main(['--file', file], environment), 2);
    assert.equal(errors.length, 1);
    const report = errors[0] ?? '';
    assert.ok(report.indexOf('■ Prettier') < report.indexOf('■ ESLint'));
    assert.ok(report.indexOf('■ ESLint') < report.indexOf('■ 型検査（tsconfig.node.json）'));
  });

  test('出力のない失敗は、終了コードだけを示す。起動できなかったときは、そう示す', async () => {
    const { environment, errors } = fakeEnvironment({
      results: { eslint: failed('', 3), prettier: { status: null, output: '', timedOut: false } },
    });
    assert.equal(await main(['--file', file], environment), 2);
    const report = errors.join('\n');
    assert.match(report, /■ Prettier\n起動に失敗しました（出力はありませんでした）/);
    assert.match(report, /■ ESLint\n終了コード 3（出力はありませんでした）/);
  });

  test('時間切れは、どの検査かを示して、問題にする', async () => {
    const { environment, errors } = fakeEnvironment({
      results: { eslint: { status: null, output: '途中の出力', timedOut: true } },
    });
    assert.equal(await main(['--file', file], environment), 2);
    assert.match(errors.join('\n'), /■ ESLint\n100 秒で終わらなかったので、止めました。/);
  });

  test('道具が起動できなかった（status が null で、時間切れでもない）ときも、その出力を示して、問題にする', async () => {
    const { environment, errors } = fakeEnvironment({
      results: { prettier: { status: null, output: 'spawn ENOENT', timedOut: false } },
    });
    assert.equal(await main(['--file', file], environment), 2);
    assert.match(errors.join('\n'), /■ Prettier\nspawn ENOENT/);
  });
});

describe('main：入力と、フックそのものの失敗', () => {
  test('--file がなければ、標準入力の JSON から、ファイルを読む', async () => {
    const { environment, calls, stdinReads } = fakeEnvironment({
      stdin: JSON.stringify({
        tool_name: 'Edit',
        tool_input: { file_path: `${ROOT}/src/main/a.ts` },
      }),
    });
    assert.equal(await main([], environment), 0);
    assert.equal(stdinReads.length, 1);
    assert.equal(calls.length, 3);
  });

  test('--file があれば、標準入力は読まない（端末で、待ち続けない）', async () => {
    const { environment, stdinReads } = fakeEnvironment({ stdin: 'not json' });
    assert.equal(await main(['--file', `${ROOT}/src/main/a.ts`], environment), 0);
    assert.deepEqual(stdinReads, []);
  });

  test('標準入力の相対パスは、cwd がなければ、--root（なければ既定の根）から数える', async () => {
    const { environment, calls } = fakeEnvironment({
      stdin: JSON.stringify({ tool_input: { file_path: 'src/main/a.ts' } }),
    });
    assert.equal(await main([], environment), 0);
    assert.equal(calls.length, 3);
  });

  test('標準入力に、ファイルのパスがなければ、何もせず、終了コード0', async () => {
    const { environment, calls } = fakeEnvironment({
      stdin: '{"tool_name":"Bash","tool_input":{"command":"ls"}}',
    });
    assert.equal(await main([], environment), 0);
    assert.deepEqual(calls, []);
  });

  test('標準入力が読めなければ、理由を出して、終了コード1（Claude には返さない）', async () => {
    const { environment, calls, errors } = fakeEnvironment({ stdin: 'not json' });
    assert.equal(await main([], environment), 1);
    assert.deepEqual(calls, []);
    assert.equal(errors.length, 1);
    assert.match(errors[0] ?? '', /^check-edited-file：.*標準入力/);
  });

  test('知らない引数は、終了コード1', async () => {
    const { environment, errors } = fakeEnvironment();
    assert.equal(await main(['--nope'], environment), 1);
    assert.match(errors.join('\n'), /^check-edited-file：/);
  });

  test('道具の実行ファイルが見つからなければ（pnpm install をしていない）、それを示して、終了コード1', async () => {
    const files = without(baseFiles(), `${ROOT}/node_modules/eslint/bin/eslint.js`);
    const { environment, calls, errors } = fakeEnvironment({ files });
    assert.equal(await main(['--file', `${ROOT}/src/main/a.ts`], environment), 1);
    assert.deepEqual(calls, []);
    assert.match(errors.join('\n'), /eslint.*pnpm install/s);
  });

  test('パッケージの package.json がなくても、同じ', async () => {
    const files = without(baseFiles(), `${ROOT}/node_modules/typescript/package.json`);
    const { environment, errors } = fakeEnvironment({ files });
    assert.equal(await main(['--file', `${ROOT}/src/main/a.ts`], environment), 1);
    assert.match(errors.join('\n'), /typescript.*pnpm install/s);
  });

  test('bin の書き方が読めない package.json は、例外にして、終了コード1', async () => {
    for (const bin of ['{"bin": 3}', '{"bin": {"other": "x"}}', '{}']) {
      const { environment, errors } = fakeEnvironment({
        extraFiles: { [`${ROOT}/node_modules/prettier/package.json`]: bin },
      });
      assert.equal(await main(['--file', `${ROOT}/docs/a.md`], environment), 1, bin);
      assert.match(errors.join('\n'), /prettier.*bin/s, bin);
    }
  });

  test('package.json が JSON として読めなくても、同じ', async () => {
    const { environment, errors } = fakeEnvironment({
      extraFiles: { [`${ROOT}/node_modules/prettier/package.json`]: '{' },
    });
    assert.equal(await main(['--file', `${ROOT}/docs/a.md`], environment), 1);
    assert.match(errors.join('\n'), /prettier.*bin/s);
  });

  test('標準入力が JSON でなければ、理由を、そのまま示す（利用者の画面に出る）', async () => {
    const { environment, errors } = fakeEnvironment({ stdin: 'not json' });
    assert.equal(await main([], environment), 1);
    assert.deepEqual(errors, [
      'check-edited-file：標準入力を、JSON として読めません（フックの JSON を、標準入力に渡してください）。',
    ]);
  });

  test('Error でないものが投げられても、文字にして示す', async () => {
    const thrown: unknown = '壊れた';
    const { environment, errors } = fakeEnvironment({
      readStdin: () => {
        throw thrown;
      },
    });
    assert.equal(await main([], environment), 1);
    assert.deepEqual(errors, ['check-edited-file：壊れた']);
  });

  test('tsconfig が読めなければ、終了コード1（読み違えたまま、検査を通さない）', async () => {
    const files = without(baseFiles(), `${ROOT}/tsconfig.node.json`);
    const { environment, errors } = fakeEnvironment({ files });
    assert.equal(await main(['--file', `${ROOT}/docs/a.md`], environment), 1);
    assert.match(errors.join('\n'), /tsconfig\.node\.json/);
  });
});

// ---------------------------------------------------------------------------------------------
// 本物の環境
// ---------------------------------------------------------------------------------------------

describe('REAL_ENVIRONMENT（本物の接点）', () => {
  test('根は、このリポジトリの根。node は、いま動いている node', () => {
    assert.equal(REAL_ENVIRONMENT.root, resolve(import.meta.dirname, '..'));
    assert.equal(REAL_ENVIRONMENT.nodePath, process.execPath);
  });

  test('run：標準出力と標準エラーを合わせて集め、終了コードを返す', async () => {
    const result = await REAL_ENVIRONMENT.run(
      process.execPath,
      ['-e', 'console.log("out"); console.error("err"); process.exit(3)'],
      { cwd: tmpdir(), timeoutMs: 20_000 },
    );
    assert.equal(result.status, 3);
    assert.equal(result.timedOut, false);
    assert.match(result.output, /out/);
    assert.match(result.output, /err/);
  });

  test('run：時間内に終わらなければ、止めて、時間切れにする', async () => {
    const result = await REAL_ENVIRONMENT.run(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 60000)'],
      { cwd: tmpdir(), timeoutMs: 300 },
    );
    assert.equal(result.timedOut, true);
    assert.notEqual(result.status, 0);
  });

  test('run：起動できない命令は、例外にせず、理由を出力に入れて、status を null にする', async () => {
    const result = await REAL_ENVIRONMENT.run('/nonexistent/command', [], {
      cwd: tmpdir(),
      timeoutMs: 20_000,
    });
    assert.equal(result.status, null);
    assert.equal(result.timedOut, false);
    assert.match(result.output, /ENOENT/);
  });

  test('run：色を付けない設定で動かす（NO_COLOR を付け、FORCE_COLOR は外す。同時に付けると、node が警告を出す）', async () => {
    const previous = process.env.FORCE_COLOR;
    process.env.FORCE_COLOR = '1';
    try {
      const result = await REAL_ENVIRONMENT.run(
        process.execPath,
        [
          '-e',
          'console.log(JSON.stringify([process.env.NO_COLOR, process.env.FORCE_COLOR ?? null]))',
        ],
        { cwd: tmpdir(), timeoutMs: 20_000 },
      );
      assert.equal(result.output.trim(), '["1",null]');
    } finally {
      if (previous === undefined) {
        delete process.env.FORCE_COLOR;
      } else {
        process.env.FORCE_COLOR = previous;
      }
    }
  });

  test('run：終わったら、時間切れのタイマーを残さない（残すと、フックが、時間切れまで終わらない）', async () => {
    const timers = () =>
      process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;
    const before = timers();
    await REAL_ENVIRONMENT.run(process.execPath, ['-e', ''], { cwd: tmpdir(), timeoutMs: 60_000 });
    assert.equal(timers(), before);
    await REAL_ENVIRONMENT.run('/nonexistent/command', [], { cwd: tmpdir(), timeoutMs: 60_000 });
    assert.equal(timers(), before);
  });

  test('run：親の環境変数を、子に渡す（PATH や HOME がないと、道具が動かない）', async () => {
    process.env.CHECK_EDITED_FILE_PROBE = 'probe-value';
    try {
      const result = await REAL_ENVIRONMENT.run(
        process.execPath,
        ['-e', 'process.stdout.write(process.env.CHECK_EDITED_FILE_PROBE ?? "なし")'],
        { cwd: tmpdir(), timeoutMs: 20_000 },
      );
      assert.equal(result.output, 'probe-value');
    } finally {
      delete process.env.CHECK_EDITED_FILE_PROBE;
    }
  });

  test('run：子の標準入力は、閉じておく（標準入力を読む道具が、待ち続けない）', async () => {
    const result = await REAL_ENVIRONMENT.run(
      process.execPath,
      ['-e', "process.stdin.resume(); process.stdin.on('end', () => process.stdout.write('eof'));"],
      { cwd: tmpdir(), timeoutMs: 10_000 },
    );
    assert.equal(result.timedOut, false);
    assert.equal(result.output, 'eof');
  });

  test('run：出力が大きくても（既定の上限の 1 MiB を超えても）、終わりまで集める', async () => {
    const size = 3_000_000;
    const result = await REAL_ENVIRONMENT.run(
      process.execPath,
      ['-e', `process.stdout.write('x'.repeat(${String(size)}))`],
      { cwd: tmpdir(), timeoutMs: 20_000 },
    );
    assert.equal(result.status, 0);
    assert.equal(result.output.length, size);
  });

  test('run：子のプロセスが終わっても、出力が閉じるまで待つ（子が残した孫の出力も、取りこぼさない）', async () => {
    const grandchild = "setTimeout(() => process.stdout.write('late'), 300)";
    const child = [
      "const { spawn } = process.getBuiltinModule('node:child_process');",
      `spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], { stdio: ['ignore', 'inherit', 'inherit'] }).unref();`,
      "process.stdout.write('early,');",
    ].join('\n');
    const result = await REAL_ENVIRONMENT.run(process.execPath, ['-e', child], {
      cwd: tmpdir(),
      timeoutMs: 20_000,
    });
    assert.equal(result.status, 0);
    assert.equal(result.output, 'early,late');
  });

  test('exists・readText・realPath：読めないものは、undefined か、そのままの名前', () => {
    assert.equal(
      REAL_ENVIRONMENT.exists(resolve(import.meta.dirname, 'check-edited-file.ts')),
      true,
    );
    assert.equal(REAL_ENVIRONMENT.exists('/nonexistent/file'), false);
    assert.equal(REAL_ENVIRONMENT.readText('/nonexistent/file'), undefined);
    assert.match(
      REAL_ENVIRONMENT.readText(resolve(import.meta.dirname, 'check-edited-file.ts')) ?? '',
      /check-edited-file/,
    );
    assert.equal(REAL_ENVIRONMENT.realPath('/nonexistent/file'), '/nonexistent/file');
  });

  test('realPath：シンボリックリンクは、たどった先の名前にする（根と、編集したファイルの名前を、そろえるため）', () => {
    const target = join(scratch, 'real-dir');
    mkdirSync(target);
    symlinkSync(target, join(scratch, 'link-dir'));
    assert.equal(REAL_ENVIRONMENT.realPath(join(scratch, 'link-dir')), realpathSync(target));
  });
});

// ---------------------------------------------------------------------------------------------
// コマンドとして動かす（本物の Prettier・ESLint・tsc を、小さな根で動かす。遅い）
// ---------------------------------------------------------------------------------------------

describe('コマンドとして動かす（node scripts/check-edited-file.ts）', () => {
  const script = resolve(import.meta.dirname, 'check-edited-file.ts');
  const repoRoot = resolve(import.meta.dirname, '..');

  const ESLINT_CONFIG = [
    "import tseslint from 'typescript-eslint';",
    'export default [',
    "  { files: ['**/*.ts'], languageOptions: { parser: tseslint.parser } },",
    "  { rules: { 'no-unused-vars': 'error' } },",
    '];',
    '',
  ].join('\n');

  const TSCONFIG_NODE = (include: string[]): string =>
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        target: 'ES2023',
        module: 'esnext',
        moduleResolution: 'bundler',
        types: [],
        skipLibCheck: true,
      },
      include,
    });

  let counter = 0;

  /** 試験用の、小さな根。道具は、このリポジトリの node_modules を借りる（pnpm の配置のまま、たどる）。 */
  function makeRoot(
    files: Record<string, string>,
    options: { withNodeModules?: boolean } = {},
  ): string {
    counter += 1;
    const root = join(scratch, `root-${String(counter)}`);
    mkdirSync(root);
    if (options.withNodeModules !== false) {
      symlinkSync(join(repoRoot, 'node_modules'), join(root, 'node_modules'));
    }
    const tsFiles = Object.keys(files).filter((name) => name.endsWith('.ts'));
    writeFileSync(join(root, 'tsconfig.node.json'), TSCONFIG_NODE(tsFiles));
    writeFileSync(join(root, 'tsconfig.web.json'), '{"include": []}\n');
    writeFileSync(join(root, 'eslint.config.mjs'), ESLINT_CONFIG);
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(root, name), text);
    }
    return root;
  }

  const run = (args: string[], input?: string) =>
    spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', input, timeout: 120_000 });

  const hookInput = (root: string, name: string): string =>
    JSON.stringify({
      hook_event_name: 'PostToolUse',
      tool_name: 'Write',
      tool_input: { file_path: join(root, name) },
      cwd: root,
    });

  test('整形の違うファイルは、フックの形（標準入力）でも、終了コード2と、直し方を標準エラーに出す', () => {
    const root = makeRoot({ 'bad.json': '{"a":1,"b":[1,2]}\n' });
    const result = run(['--root', root], hookInput(root, 'bad.json'));
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, '');
    assert.ok(result.stderr.endsWith('\n'), '報告の終わりに、改行がない');
    assert.match(result.stderr, /bad\.json の検査で、問題が見つかりました/);
    assert.match(
      result.stderr,
      /■ Prettier\n整形が、Prettier の決まりと違います。`pnpm exec prettier --write bad\.json`/,
    );
  });

  test('--root がなければ、根は、スクリプトの1つ上のフォルダ（どのフォルダから動かしても、同じ）', () => {
    const root = makeRoot({ 'bad.json': '{"a":1,"b":[1,2]}\n' });
    mkdirSync(join(root, 'scripts'));
    copyFileSync(script, join(root, 'scripts', 'check-edited-file.ts'));
    const result = spawnSync(
      process.execPath,
      [join(root, 'scripts', 'check-edited-file.ts'), '--file', 'bad.json'],
      { encoding: 'utf8', cwd: tmpdir(), timeout: 120_000 },
    );
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /bad\.json の検査で、問題が見つかりました/);
  });

  test('整形の合っているファイルは、何も出さず、終了コード0', () => {
    const root = makeRoot({ 'good.json': '{ "a": 1, "b": [1, 2] }\n' });
    const result = run(['--root', root, '--file', 'good.json']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
  });

  test('ESLint の違反は、ESLint の項だけに出る（JavaScript）', () => {
    const root = makeRoot({ 'lint.js': 'const unused = 1;\n' });
    const result = run(['--root', root, '--file', 'lint.js']);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /■ ESLint\n[^]*no-unused-vars/);
    assert.doesNotMatch(result.stderr, /■ Prettier|■ 型検査/);
  });

  test('型の誤りは、型検査の項だけに出る。診断は、そのファイルの名前と位置つき（TypeScript）', () => {
    const root = makeRoot({ 'bad-types.ts': 'export const answer: string = 42;\n' });
    const result = run(['--root', root, '--file', 'bad-types.ts']);
    assert.equal(result.status, 2, result.stderr);
    assert.match(
      result.stderr,
      /■ 型検査（tsconfig\.node\.json）\nbad-types\.ts\(1,14\): error TS2322: Type 'number' is not assignable to type 'string'\./,
    );
    assert.doesNotMatch(result.stderr, /■ Prettier|■ ESLint/);
  });

  test('問題のない TypeScript は、3つの検査をすべて通って、何も出さない', () => {
    const root = makeRoot({ 'ok.ts': 'export const answer: number = 42;\n' });
    const result = run(['--root', root, '--file', 'ok.ts']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
  });

  test('node_modules がなければ、終了コード1と、pnpm install を促す文を出す（Claude には返さない）', () => {
    const root = makeRoot({ 'good.json': '{ "a": 1 }\n' }, { withNodeModules: false });
    const result = run(['--root', root, '--file', 'good.json']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^check-edited-file：.*prettier.*pnpm install/s);
  });

  test('標準入力が読めなければ、終了コード1', () => {
    const result = run([], 'not json');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /check-edited-file：.*標準入力/);
  });
});
