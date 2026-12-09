import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';

// 編集したファイル1つを、Prettier・ESLint・型検査にかける（M0-09。Claude Code のフックから動く）。
//
//   フックとして：  node scripts/check-edited-file.ts    標準入力に、フックの JSON（tool_input.file_path が、編集したファイル）
//   手で試す：      pnpm check:file <パス>                node scripts/check-edited-file.ts --file <パス>
//
// 終了コード：0 = 問題なし、または検査の対象外。
//             2 = 問題あり（標準エラーに書く。Claude Code が、その内容を Claude に返す）。
//             1 = このスクリプト自体の失敗（標準入力が読めない、node_modules がない、など。利用者にだけ見える）。
//
// 検査の中身は、コミットの前の pnpm typecheck・pnpm lint と同じ。設計は、テスト計画書§9.1、環境構築・ビルド手順書§3.3。
// 型検査だけは、ファイルではなく、そのファイルを含む tsconfig の全体にかける（tsc は、ファイルを渡すと tsconfig を無視する）。
// 型を変えて、呼ぶ側が壊れたときに、その場で気づけるよう、ほかのファイルの診断も、数を絞って返す。
//
// 次のことは、あえてやらなかった。
//
// Prettier の違反を、--write で自動では直さなかった。Claude が読んだあとで、ファイルが書き換わると、
// 次の Edit の old_string が、ファイルの中身と合わなくなる。直し方を示すだけにした。
//
// pnpm exec や pnpm run を経由しなかった。pnpm の起動に時間がかかり、フックを動かすシェルの PATH に、pnpm も要る。
// node で、node_modules の実行ファイルを、直接動かす。
//
// tsc を常駐させる（--watch、tsserver）ことは、しなかった。フックは、毎回、新しいプロセスで動く。
// 常駐させると、起動と停止、古い結果の管理が要る。1人用の開発なので、数秒の遅さより、単純さをとった。
//
// tsconfig の解釈（include の glob、exclude、files）を、作り込まなかった。TypeScript 本体の API
// （ts.parseJsonConfigFileContent）に任せると、読み込みに数百ミリ秒かかり、フックのたびに払うことになる。
// 今の2つの tsconfig が使う、フォルダとファイルの名前だけを読み、それ以外の書き方が現れたら、
// 黙って読み違えずに、例外にして、このスクリプトを直すよう促す。
//
// 終了コード2で、編集を止められるとは、期待しなかった。PostToolUse は、道具が動いたあとに呼ばれる。取り消せない。
// 標準エラーを Claude に返すだけ。
//
// 問題を1つ見つけた時点で、残りの検査をやめることは、しなかった。3種類の検査は、並べて動かし、
// 問題を1つの報告にまとめる。直すたびに、次の問題が出る、という往復を避ける。

// ---------------------------------------------------------------------------------------------
// 定数
// ---------------------------------------------------------------------------------------------

/**
 * 型検査が使う tsconfig。package.json の typecheck と、同じ顔ぶれ、同じ順。
 * 食い違わないことは、claude-settings.test.ts が確かめる。
 */
export const TSCONFIGS = ['tsconfig.node.json', 'tsconfig.web.json'] as const;

/**
 * 検査1つの時間切れ（ミリ秒）。フックの時間切れ（.claude/settings.json の timeout。120秒）より短くして、
 * Claude Code に止められる前に、どの検査が終わらなかったかを、報告できるようにする。
 */
export const CHECK_TIMEOUT_MS = 100_000;

/** 検査の対象にしない、リポジトリの根からのフォルダ（生成物、取得物、依存、パッチを当てる外部のソース）。 */
const SKIPPED_DIRECTORIES: readonly string[] = [
  '.git',
  'node_modules',
  'out',
  'out-e2e',
  'dist',
  'vendor',
  'tools',
  'coverage',
  'test-results',
  'playwright-report',
  'tests/fixtures/generated',
];

const TYPESCRIPT_EXTENSIONS: ReadonlySet<string> = new Set(['.ts', '.tsx', '.mts', '.cts']);
const JAVASCRIPT_EXTENSIONS: ReadonlySet<string> = new Set(['.js', '.jsx', '.mjs', '.cjs']);

/** 型検査の診断を返す件数。編集したファイルのものは多く、ほかのファイルのものは少なく。 */
const MAX_OWN_DIAGNOSTICS = 20;
const MAX_OTHER_DIAGNOSTICS = 5;

/** ESLint の出力と、診断として読めなかった出力を、返す行数。 */
const MAX_OUTPUT_LINES = 40;

// ---------------------------------------------------------------------------------------------
// 型
// ---------------------------------------------------------------------------------------------

export interface RunOptions {
  readonly cwd: string;
  readonly timeoutMs: number;
}

export interface RunResult {
  /** 終了コード。起動できなかったとき、時間切れで止めたときは、null。 */
  readonly status: number | null;
  /** 標準出力と標準エラーを、出てきた順に合わせたもの。 */
  readonly output: string;
  readonly timedOut: boolean;
}

/** 外の世界との接点。試験では、偽物に置き換える。 */
export interface Environment {
  /** リポジトリの根。 */
  readonly root: string;
  /** 道具（Prettier、ESLint、tsc）を動かす node。 */
  readonly nodePath: string;
  readonly exists: (path: string) => boolean;
  /** 読めなければ、undefined。 */
  readonly readText: (path: string) => string | undefined;
  /** シンボリックリンクをたどった名前。たどれなければ、そのままの名前。 */
  readonly realPath: (path: string) => string;
  readonly readStdin: () => string;
  /** 標準エラーへ、1つの報告を書く。 */
  readonly error: (message: string) => void;
  readonly run: (
    command: string,
    args: readonly string[],
    options: RunOptions,
  ) => Promise<RunResult>;
}

export interface Tsconfig {
  readonly name: string;
  /** 根からの、フォルダかファイルの名前（先頭の「./」と末尾の「/」は取ってある）。 */
  readonly include: readonly string[];
}

export interface CheckPlan {
  readonly relativePath: string;
  readonly eslint: boolean;
  /** 型検査にかける tsconfig の名前。 */
  readonly tsconfigs: readonly string[];
}

export interface Finding {
  readonly title: string;
  readonly detail: string;
}

export interface Options {
  readonly root: string;
  readonly file?: string;
}

// ---------------------------------------------------------------------------------------------
// どのファイルに、どの検査をかけるか
// ---------------------------------------------------------------------------------------------

/** 根からの相対パス。根の外のファイルと、根そのものは、undefined。macOS 専用なので、区切りは「/」だけを考える。 */
export function toRelativePath(root: string, absolutePath: string): string | undefined {
  const relativePath = relative(root, absolutePath);
  if (relativePath === '' || relativePath === '..' || relativePath.startsWith('../')) {
    return undefined;
  }
  return relativePath;
}

/** 検査の対象外なら、undefined。 */
export function planChecks(
  relativePath: string,
  tsconfigs: readonly Tsconfig[],
): CheckPlan | undefined {
  if (SKIPPED_DIRECTORIES.some((directory) => relativePath.startsWith(`${directory}/`))) {
    return undefined;
  }
  const extension = extname(relativePath).toLowerCase();
  const isTypeScript = TYPESCRIPT_EXTENSIONS.has(extension);
  const containing = (tsconfig: Tsconfig): boolean =>
    tsconfig.include.some(
      (entry) => relativePath === entry || relativePath.startsWith(`${entry}/`),
    );
  return {
    relativePath,
    eslint: isTypeScript || JAVASCRIPT_EXTENSIONS.has(extension),
    tsconfigs: isTypeScript ? tsconfigs.filter(containing).map((tsconfig) => tsconfig.name) : [],
  };
}

/**
 * 型検査が使う tsconfig の、include を読む。
 * 読み違えるおそれのある書き方は、黙って読まずに、例外にする（読み違えると、型検査が、黙って抜ける）。
 */
export function loadTsconfigs(
  readText: (path: string) => string | undefined,
  root: string,
): Tsconfig[] {
  return TSCONFIGS.map((name) => {
    const text = readText(join(root, name));
    if (text === undefined) {
      throw new Error(`${name} を読めません（ファイルがありません）。`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(
        `${name} を、JSON として読めません（コメントと、末尾のカンマは、読めません。scripts/check-edited-file.ts を直してください）。`,
      );
    }
    if (typeof parsed !== 'object' || parsed === null) {
      throw new Error(`${name} が、JSON のオブジェクトではありません。`);
    }
    const record = parsed as Record<string, unknown>;
    const include = record.include;
    if (!Array.isArray(include) || !include.every((entry) => typeof entry === 'string')) {
      throw new Error(`${name} の include が、文字列の配列ではありません。`);
    }
    for (const key of ['exclude', 'files']) {
      if (key in record) {
        throw new Error(
          `${name} に、${key} があります。scripts/check-edited-file.ts は、include のフォルダとファイルの名前だけを読みます。${key} も読めるように、scripts/check-edited-file.ts を直してください。`,
        );
      }
    }
    return { name, include: include.map((entry) => readIncludeEntry(name, entry)) };
  });
}

function readIncludeEntry(name: string, entry: string): string {
  const normalized = entry.replace(/^\.\//, '').replace(/\/+$/, '');
  if (
    /[*?]/.test(normalized) ||
    normalized === '' ||
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    isAbsolute(normalized)
  ) {
    throw new Error(
      `${name} の include に、読めない書き方があります：${entry}（glob の * と ?、根全体を指す「.」、上の階層を指す「..」、絶対パスは、読めません）。scripts/check-edited-file.ts は、フォルダとファイルの名前だけを読みます。その書き方も読めるように、scripts/check-edited-file.ts を直してください。`,
    );
  }
  return normalized;
}

// ---------------------------------------------------------------------------------------------
// 入力
// ---------------------------------------------------------------------------------------------

/**
 * フックの標準入力の JSON から、編集したファイルの絶対パスを取り出す。
 * ファイルのパスがない入力（ほかの道具）は、undefined。JSON として読めない入力は、例外。
 */
export function parseHookInput(input: string, root: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    throw new Error(
      '標準入力を、JSON として読めません（フックの JSON を、標準入力に渡してください）。',
    );
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('標準入力が、JSON のオブジェクトではありません。');
  }
  const { tool_input: toolInput, cwd } = parsed as { tool_input?: unknown; cwd?: unknown };
  if (typeof toolInput !== 'object' || toolInput === null) {
    return undefined;
  }
  const filePath = (toolInput as { file_path?: unknown }).file_path;
  if (typeof filePath !== 'string' || filePath === '') {
    return undefined;
  }
  return resolve(root, typeof cwd === 'string' ? cwd : '', filePath);
}

export function parseOptions(args: readonly string[], defaultRoot: string): Options {
  let root = defaultRoot;
  let file: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument !== '--root' && argument !== '--file') {
      throw new Error(`余分な引数です：${String(argument)}`);
    }
    const value = args[index + 1];
    if (value === undefined) {
      throw new Error(`${argument} には、パスが要ります。`);
    }
    index += 1;
    if (argument === '--root') {
      root = resolve(value);
    } else {
      file = value;
    }
  }
  return file === undefined ? { root } : { root, file };
}

// ---------------------------------------------------------------------------------------------
// 結果の整え方
// ---------------------------------------------------------------------------------------------

/** 行数が上限を超えたら、上限までと、残りの行数にする。末尾の空白と改行は取る。 */
export function truncateLines(text: string, maxLines: number): string {
  const lines = text.trimEnd().split(/\r?\n/);
  if (lines.length <= maxLines) {
    return lines.join('\n');
  }
  return [...lines.slice(0, maxLines), `…（あと ${String(lines.length - maxLines)} 行）`].join(
    '\n',
  );
}

/** tsc --pretty false の診断の、1件の先頭の行。ファイルのない診断（設定の誤りなど）もある。 */
const DIAGNOSTIC_START = /^(?:(?<file>.+?)\(\d+,\d+\): )?(?:error|warning) TS\d+: /;

/**
 * tsc の出力を、編集したファイルの診断を先に、ほかのファイルの診断を後に、それぞれ件数を絞って示す。
 * ファイルのない診断は、編集したファイルの診断として、先に示す。
 * 診断として読めない出力は、そのまま（行数を絞って）示す。
 */
export function summarizeTscOutput(output: string, ownRelativePath: string): string {
  const own: string[][] = [];
  const others: string[][] = [];
  let current: string[] | undefined;
  for (const line of output.trimEnd().split(/\r?\n/)) {
    const start = DIAGNOSTIC_START.exec(line);
    if (start !== null) {
      current = [line];
      const file = start.groups?.file;
      (file === undefined || file === ownRelativePath ? own : others).push(current);
    } else {
      // 診断の2行目からは、字下げした続き。最初の診断より前の行は、診断に混ぜない
      current?.push(line);
    }
  }
  if (own.length + others.length === 0) {
    return truncateLines(output, MAX_OUTPUT_LINES);
  }
  const lines = limitDiagnostics(own, MAX_OWN_DIAGNOSTICS);
  if (others.length > 0) {
    lines.push('ほかのファイルの診断：', ...limitDiagnostics(others, MAX_OTHER_DIAGNOSTICS));
  }
  return lines.join('\n');
}

function limitDiagnostics(diagnostics: readonly string[][], limit: number): string[] {
  const lines = diagnostics.slice(0, limit).flat();
  if (diagnostics.length > limit) {
    lines.push(`…ほか ${String(diagnostics.length - limit)} 件`);
  }
  return lines;
}

export function formatReport(relativePath: string, findings: readonly Finding[]): string {
  return [
    `${relativePath} の検査で、問題が見つかりました。直してください（コミットの前の pnpm typecheck・pnpm lint と同じ検査です）。`,
    ...findings.flatMap((finding) => ['', `■ ${finding.title}`, finding.detail]),
  ].join('\n');
}

// ---------------------------------------------------------------------------------------------
// 検査の実行
// ---------------------------------------------------------------------------------------------

interface Check {
  readonly title: string;
  /** node に渡す引数（先頭が、道具の実行ファイル）。 */
  readonly args: readonly string[];
  /** 失敗したときの、詳細。 */
  readonly explain: (result: RunResult) => string;
}

/** package.json の bin の欄（文字列か、名前ごとのオブジェクト）。JSON として読めなければ、undefined。 */
function readBinField(packageJson: string): unknown {
  try {
    return (JSON.parse(packageJson) as { bin?: unknown }).bin;
  } catch {
    return undefined;
  }
}

/** node_modules の中の、道具の実行ファイルの絶対パス。見つからなければ、pnpm install を促す例外。 */
function resolveBinary(environment: Environment, packageName: string, binName: string): string {
  const packageDirectory = join(environment.root, 'node_modules', packageName);
  const text = environment.readText(join(packageDirectory, 'package.json'));
  if (text === undefined) {
    throw new Error(
      `${packageName} が、node_modules にありません。pnpm install を実行してください。`,
    );
  }
  const bin = readBinField(text);
  const relativeBin =
    typeof bin === 'string' ? bin : (bin as Record<string, unknown> | null | undefined)?.[binName];
  if (typeof relativeBin !== 'string') {
    throw new Error(
      `${packageName} の package.json の bin から、${binName} の実行ファイルを読み取れません。`,
    );
  }
  const binary = join(packageDirectory, relativeBin);
  if (!environment.exists(binary)) {
    throw new Error(
      `${packageName} の実行ファイル（${binary}）が、ありません。pnpm install を実行してください。`,
    );
  }
  return binary;
}

function buildChecks(environment: Environment, plan: CheckPlan): Check[] {
  const { relativePath } = plan;
  const prettier = resolveBinary(environment, 'prettier', 'prettier');
  const checks: Check[] = [
    {
      title: 'Prettier',
      args: [prettier, '--check', '--ignore-unknown', relativePath],
      // 終了コード1は、整形の違い。2は、構文の誤りなど、整形できなかったとき
      explain: (result) =>
        result.status === 1
          ? `整形が、Prettier の決まりと違います。\`pnpm exec prettier --write ${relativePath}\` で直せます。`
          : truncateLines(result.output, MAX_OUTPUT_LINES),
    },
  ];
  if (plan.eslint) {
    const eslint = resolveBinary(environment, 'eslint', 'eslint');
    checks.push({
      title: 'ESLint',
      args: [eslint, '--max-warnings', '0', '--no-warn-ignored', relativePath],
      explain: (result) => truncateLines(result.output, MAX_OUTPUT_LINES),
    });
  }
  if (plan.tsconfigs.length > 0) {
    const tsc = resolveBinary(environment, 'typescript', 'tsc');
    for (const name of plan.tsconfigs) {
      checks.push({
        title: `型検査（${name}）`,
        args: [tsc, '--noEmit', '--pretty', 'false', '-p', name],
        explain: (result) => summarizeTscOutput(result.output, relativePath),
      });
    }
  }
  return checks;
}

/** 検査を並べて動かし、問題を、検査の並びの順に返す。 */
async function runChecks(environment: Environment, plan: CheckPlan): Promise<Finding[]> {
  const checks = buildChecks(environment, plan);
  const results = await Promise.all(
    checks.map(async (check) => ({
      check,
      result: await environment.run(environment.nodePath, check.args, {
        cwd: environment.root,
        timeoutMs: CHECK_TIMEOUT_MS,
      }),
    })),
  );
  return results.flatMap(({ check, result }) => {
    if (result.timedOut) {
      return [
        {
          title: check.title,
          detail: `${String(CHECK_TIMEOUT_MS / 1000)} 秒で終わらなかったので、止めました。`,
        },
      ];
    }
    if (result.status === 0) {
      return [];
    }
    const detail = check.explain(result);
    return [{ title: check.title, detail: detail === '' ? describeSilentFailure(result) : detail }];
  });
}

function describeSilentFailure(result: RunResult): string {
  const status =
    result.status === null ? '起動に失敗しました' : `終了コード ${String(result.status)}`;
  return `${status}（出力はありませんでした）`;
}

async function check(args: readonly string[], base: Environment): Promise<number> {
  const options = parseOptions(args, base.root);
  const environment: Environment = { ...base, root: options.root };
  const absolutePath =
    options.file === undefined
      ? parseHookInput(environment.readStdin(), environment.root)
      : resolve(environment.root, options.file);
  if (absolutePath === undefined) {
    return 0;
  }
  // 根とファイルの名前は、シンボリックリンクをたどってから比べる（開いた場所の名前と、node が見る名前が、違うことがある）
  const relativePath = toRelativePath(
    environment.realPath(environment.root),
    environment.realPath(absolutePath),
  );
  if (relativePath === undefined || !environment.exists(absolutePath)) {
    return 0;
  }
  const plan = planChecks(relativePath, loadTsconfigs(environment.readText, environment.root));
  if (plan === undefined) {
    return 0;
  }
  const findings = await runChecks(environment, plan);
  if (findings.length === 0) {
    return 0;
  }
  environment.error(formatReport(relativePath, findings));
  return 2;
}

export async function main(args: readonly string[], environment: Environment): Promise<number> {
  try {
    return await check(args, environment);
  } catch (error) {
    environment.error(
      `check-edited-file：${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
}

// ---------------------------------------------------------------------------------------------
// 本物の環境
// ---------------------------------------------------------------------------------------------

function runProcess(
  command: string,
  args: readonly string[],
  options: RunOptions,
): Promise<RunResult> {
  return new Promise((settle) => {
    // 色の符号を出させない。FORCE_COLOR と NO_COLOR が両方あると、node が警告を出すので、FORCE_COLOR は外す
    const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1' };
    delete env.FORCE_COLOR;
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let timedOut = false;
    const collect = (chunk: Buffer): void => {
      output += chunk.toString('utf8');
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, options.timeoutMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      settle({ status: null, output: error.message, timedOut: false });
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      settle({ status, output, timedOut });
    });
  });
}

export const REAL_ENVIRONMENT: Environment = {
  root: resolve(import.meta.dirname, '..'),
  nodePath: process.execPath,
  exists: (path) => existsSync(path),
  readText: (path) => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return undefined;
    }
  },
  realPath: (path) => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  },
  readStdin: () => readFileSync(0, 'utf8'),
  error: (message) => {
    process.stderr.write(`${message}\n`);
  },
  run: runProcess,
};

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2), REAL_ENVIRONMENT);
}
