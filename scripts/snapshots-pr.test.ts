import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SNAPSHOT_DIR } from './snapshots-pr.ts';

// scripts/snapshots-pr.ts（基準画像の更新をブランチにして、プルリクエストにする。テスト計画書§5.2）の試験。
// 実行：node --test "scripts/*.test.ts"（pnpm test:scripts）。
//
// 本物の GitHub には繋がない。origin は手元のベアリポジトリ、gh は呼ばれた引数を記録するだけの偽物に
// 差し替える。git は本物を使う。変更の検出（未追跡の新規ファイルを見落とさない）と、何をコミットするか
// （基準画像の置き場所だけ）は、モックでは確かめられず、本物の git で動かさないと分からないため。
const scriptPath = fileURLToPath(new URL('./snapshots-pr.ts', import.meta.url));

const base = mkdtempSync(join(tmpdir(), 'snapshots-pr-'));
after(() => {
  rmSync(base, { recursive: true, force: true });
});

// 試験の git が、開発者の手元の設定（署名、フックのパス）や、フック経由で渡る GIT_DIR に引きずられない
// ようにする。GITHUB_* も外す。実際の Actions の上で動かすと、本物の値が入っているため
const inherited = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !key.startsWith('GIT_') && !key.startsWith('GITHUB_'),
  ),
);
const gitConfig = join(base, 'gitconfig');
writeFileSync(gitConfig, '');
const gitEnv: NodeJS.ProcessEnv = {
  ...inherited,
  GIT_CONFIG_GLOBAL: gitConfig,
  GIT_CONFIG_NOSYSTEM: '1',
};

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8' });
}

// 呼ばれた gh の引数を、1行1回の JSON で FAKE_GH_LOG に足す。終了コードは FAKE_GH_EXIT
const fakeGh = `#!/usr/bin/env node
require('node:fs').appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');
process.exit(Number(process.env.FAKE_GH_EXIT || 0));
`;

interface Sandbox {
  readonly remote: string;
  readonly work: string;
  readonly bin: string;
  readonly ghLog: string;
}

function put(root: string, path: string, content: string | Buffer): void {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

let counter = 0;

/** main に初期コミットがあり、origin（ベアリポジトリ）へ push 済みの作業ツリーを作る */
function createSandbox(initialFiles: Record<string, string> = {}): Sandbox {
  counter += 1;
  const dir = join(base, String(counter));
  const remote = join(dir, 'remote.git');
  const work = join(dir, 'work');
  const bin = join(dir, 'bin');
  mkdirSync(work, { recursive: true });
  mkdirSync(bin);
  git(dir, 'init', '-q', '--bare', '--initial-branch=main', remote);
  git(work, 'init', '-q', '--initial-branch=main');
  git(work, 'remote', 'add', 'origin', remote);
  put(work, 'README.md', 'sandbox\n');
  for (const [path, content] of Object.entries(initialFiles)) put(work, path, content);
  git(work, 'add', '-A');
  git(
    work,
    '-c',
    'user.name=tester',
    '-c',
    'user.email=tester@example.com',
    'commit',
    '-q',
    '-m',
    'initial',
  );
  git(work, 'push', '-q', 'origin', 'main');
  const gh = join(bin, 'gh');
  writeFileSync(gh, fakeGh);
  chmodSync(gh, 0o755);
  return { remote, work, bin, ghLog: join(dir, 'gh.log') };
}

/** Actions が渡す環境変数のとおりに、スクリプトを作業ツリーで動かす。undefined を渡すと、その変数を外す */
function runScript(sandbox: Sandbox, overrides: Record<string, string | undefined> = {}) {
  const merged: Record<string, string | undefined> = {
    ...gitEnv,
    PATH: `${sandbox.bin}${delimiter}${process.env.PATH ?? ''}`,
    FAKE_GH_LOG: sandbox.ghLog,
    GITHUB_REF_NAME: 'main',
    GITHUB_RUN_ID: '123',
    GITHUB_RUN_ATTEMPT: '1',
    GITHUB_SERVER_URL: 'https://github.com',
    GITHUB_REPOSITORY: 'owner/repo',
    ...overrides,
  };
  const env: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(merged).filter(([, value]) => value !== undefined),
  );
  return spawnSync(process.execPath, [scriptPath], { cwd: sandbox.work, env, encoding: 'utf8' });
}

function ghCalls(sandbox: Sandbox): string[][] {
  if (!existsSync(sandbox.ghLog)) return [];
  return readFileSync(sandbox.ghLog, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const parsed: unknown = JSON.parse(line);
      assert.ok(Array.isArray(parsed));
      return parsed.map(String);
    });
}

/** `gh pr create --base main ...` の引数列から、フラグの値を取り出す */
function option(args: readonly string[], name: string): string {
  const at = args.indexOf(name);
  assert.ok(at >= 0, `${name} が無い：${args.join(' ')}`);
  return args[at + 1] ?? '';
}

function remoteBranches(sandbox: Sandbox): string[] {
  return git(sandbox.remote, 'for-each-ref', '--format=%(refname:short)', 'refs/heads')
    .split('\n')
    .filter((line) => line !== '')
    .sort();
}

const png = Buffer.from('89504e470d0a1a0a', 'hex');
const baseline = (name: string) => `${SNAPSHOT_DIR}/${name}`;

describe('基準画像に変更が無いとき：ブランチも PR も作らず、正常終了する', () => {
  test('基準画像の置き場所がまだ無い（基準画像が1枚も無い現状）', () => {
    const sandbox = createSandbox();
    const result = runScript(sandbox);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /変更はありません/);
    assert.deepEqual(remoteBranches(sandbox), ['main']);
    assert.deepEqual(ghCalls(sandbox), []);
  });

  test('基準画像があり、どれも変わっていない', () => {
    const sandbox = createSandbox({ [baseline('reader-light.png')]: 'v1' });
    const result = runScript(sandbox);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(remoteBranches(sandbox), ['main']);
    assert.deepEqual(ghCalls(sandbox), []);
  });

  test('置き場所の外だけが変わっていても、変更なしとして扱う（ビルドの出力などを巻き込まない）', () => {
    const sandbox = createSandbox();
    put(sandbox.work, 'out/main/index.js', 'built');
    put(sandbox.work, 'tests/ui/other.png', png);
    const result = runScript(sandbox);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(remoteBranches(sandbox), ['main']);
    assert.deepEqual(ghCalls(sandbox), []);
  });
});

describe('基準画像が変わったとき：新しいブランチにコミットして push し、PR を作る', () => {
  test('新規の基準画像（未追跡のファイル）を、ブランチ update-snapshots/<実行ID>-<試行> にコミットして push する', () => {
    const sandbox = createSandbox();
    put(sandbox.work, baseline('reader-light.png'), png);
    const result = runScript(sandbox);
    assert.equal(result.status, 0, result.stderr);

    const branch = 'update-snapshots/123-1';
    assert.deepEqual(remoteBranches(sandbox), ['main', branch]);
    assert.equal(
      git(sandbox.remote, 'diff', '--name-status', 'main', branch).trim(),
      `A\t${baseline('reader-light.png')}`,
    );
    // 親は main の先頭。基準画像の更新だけを積んだ、1コミットのブランチ
    assert.equal(git(sandbox.remote, 'rev-list', '--count', `main..${branch}`).trim(), '1');
  });

  // 置き場所のフォルダごと新規のとき、git status は既定だと、フォルダを1行にまとめて出す。
  // 基準画像が初めてできるとき（これから先、最初に起きる場面）に、枚数と名前を取り違えない
  test('基準画像が初めて作られるとき（置き場所のフォルダごと新規）も、1枚ずつ数えて、説明に書く', () => {
    const sandbox = createSandbox();
    put(sandbox.work, baseline('reader-light.png'), png);
    put(sandbox.work, baseline('reader-dark.png'), png);
    assert.equal(runScript(sandbox).status, 0);

    const [call] = ghCalls(sandbox);
    assert.ok(call);
    const body = option(call, '--body');
    assert.match(body, /2 件（新規 2、更新 0、削除 0）/);
    for (const name of ['reader-light.png', 'reader-dark.png']) {
      assert.ok(body.includes(baseline(name)), name);
    }
  });

  test('コミットした人は github-actions[bot]', () => {
    const sandbox = createSandbox();
    put(sandbox.work, baseline('reader-light.png'), png);
    assert.equal(runScript(sandbox).status, 0);
    assert.equal(
      git(sandbox.remote, 'log', '-1', '--format=%an <%ae>', 'update-snapshots/123-1').trim(),
      'github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>',
    );
  });

  test('gh pr create を、起動したブランチ向け・作ったブランチから、1回だけ呼ぶ', () => {
    const sandbox = createSandbox();
    put(sandbox.work, baseline('reader-light.png'), png);
    assert.equal(runScript(sandbox).status, 0);

    const calls = ghCalls(sandbox);
    assert.equal(calls.length, 1);
    const [call] = calls;
    assert.ok(call);
    assert.deepEqual(call.slice(0, 2), ['pr', 'create']);
    assert.equal(option(call, '--base'), 'main');
    assert.equal(option(call, '--head'), 'update-snapshots/123-1');
    assert.match(option(call, '--title'), /基準画像を更新/);
  });

  // イシューにも PR にも、ラベルを必ず貼る（実装計画書§1.2）。この PR は GitHub Actions が作るので、
  // 人が貼り忘れるのではなく、作る時点で付けておく。ラベルは GITHUB_TOKEN で PR を作る gh の --label で貼る。
  // 作ったあとに別の呼び出しで貼ると、PR は残ってラベルだけ付かない中途半端な失敗がありうる
  test('PR に、種別（運用）と領域（テスト）のラベルを付けて作る', () => {
    const sandbox = createSandbox();
    put(sandbox.work, baseline('reader-light.png'), png);
    assert.equal(runScript(sandbox).status, 0);

    const [call] = ghCalls(sandbox);
    assert.ok(call);
    const labels = call.flatMap((arg, at) => (arg === '--label' ? [call[at + 1]] : []));
    assert.deepEqual(labels, ['種別:運用', '領域:テスト']);
  });

  test('PR の向き先は、起動したブランチ（GITHUB_REF_NAME）。機能ブランチから起動すれば、そのブランチ向けになる', () => {
    const sandbox = createSandbox();
    put(sandbox.work, baseline('reader-light.png'), png);
    assert.equal(runScript(sandbox, { GITHUB_REF_NAME: 'task/M1-02-library' }).status, 0);
    const [call] = ghCalls(sandbox);
    assert.ok(call);
    assert.equal(option(call, '--base'), 'task/M1-02-library');
  });

  test('再実行（試行2回目）は別のブランチ名になり、1回目のブランチとぶつからない', () => {
    const sandbox = createSandbox();
    put(sandbox.work, baseline('reader-light.png'), png);
    assert.equal(runScript(sandbox, { GITHUB_RUN_ATTEMPT: '2' }).status, 0);
    assert.deepEqual(remoteBranches(sandbox), ['main', 'update-snapshots/123-2']);
  });

  test('PR の説明に、実行の URL・差分画像の成果物の名前・変わった件数と名前を書く', () => {
    const sandbox = createSandbox({
      [baseline('a.png')]: 'v1',
      [baseline('b.png')]: 'v1',
    });
    put(sandbox.work, baseline('a.png'), 'v2'); // 更新
    rmSync(join(sandbox.work, baseline('b.png'))); // 削除
    put(sandbox.work, baseline('c.png'), png); // 新規
    assert.equal(runScript(sandbox).status, 0);

    const [call] = ghCalls(sandbox);
    assert.ok(call);
    const body = option(call, '--body');
    assert.match(body, /https:\/\/github\.com\/owner\/repo\/actions\/runs\/123/);
    assert.match(body, /snapshot-diffs/);
    assert.match(body, /3 件/);
    assert.match(body, /新規 1/);
    assert.match(body, /更新 1/);
    assert.match(body, /削除 1/);
    for (const name of ['a.png', 'b.png', 'c.png']) assert.ok(body.includes(baseline(name)), name);
  });

  test('更新と削除も、コミットに入る', () => {
    const sandbox = createSandbox({
      [baseline('a.png')]: 'v1',
      [baseline('b.png')]: 'v1',
    });
    put(sandbox.work, baseline('a.png'), 'v2');
    rmSync(join(sandbox.work, baseline('b.png')));
    assert.equal(runScript(sandbox).status, 0);
    assert.deepEqual(
      git(sandbox.remote, 'diff', '--name-status', 'main', 'update-snapshots/123-1')
        .trim()
        .split('\n'),
      [`M\t${baseline('a.png')}`, `D\t${baseline('b.png')}`],
    );
  });

  test('置き場所の外の変更は、コミットに入れない', () => {
    const sandbox = createSandbox();
    put(sandbox.work, baseline('reader-light.png'), png);
    put(sandbox.work, 'out/main/index.js', 'built');
    put(sandbox.work, 'tests/ui/other.png', png);
    assert.equal(runScript(sandbox).status, 0);
    assert.equal(
      git(sandbox.remote, 'diff', '--name-status', 'main', 'update-snapshots/123-1').trim(),
      `A\t${baseline('reader-light.png')}`,
    );
  });
});

describe('うまくいかないとき', () => {
  test('gh pr create が失敗したら、失敗で終わり、設定の確認を案内する。ブランチは push 済みのまま残す', () => {
    const sandbox = createSandbox();
    put(sandbox.work, baseline('reader-light.png'), png);
    const result = runScript(sandbox, { FAKE_GH_EXIT: '1' });
    assert.notEqual(result.status, 0);
    // Actions のログの注釈（::error::）は、標準出力に出す
    assert.match(result.stdout, /::error::/);
    assert.match(result.stdout, /Allow GitHub Actions to create and approve pull requests/);
    assert.ok(result.stdout.includes('update-snapshots/123-1'), result.stdout);
    assert.deepEqual(remoteBranches(sandbox), ['main', 'update-snapshots/123-1']);
  });

  for (const name of ['GITHUB_REF_NAME', 'GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT']) {
    test(`環境変数 ${name} が無ければ、何もせずに失敗する`, () => {
      const sandbox = createSandbox();
      put(sandbox.work, baseline('reader-light.png'), png);
      const result = runScript(sandbox, { [name]: undefined });
      assert.notEqual(result.status, 0);
      assert.ok(result.stderr.includes(name), result.stderr);
      assert.deepEqual(remoteBranches(sandbox), ['main']);
      assert.deepEqual(ghCalls(sandbox), []);
    });
  }
});
