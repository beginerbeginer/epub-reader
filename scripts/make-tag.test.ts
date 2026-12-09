import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildMessage, classifyTag } from './make-tag.ts';

// scripts/make-tag.ts（Git のタグを作って push する。docs/09 §3）の試験。
// 実行：node --test "scripts/*.test.ts"（pnpm test:scripts）。
//
// 名前の規則とメッセージの組み立ては、純粋な関数（classifyTag、buildMessage）として試験する。
// git を呼ぶ部分は、本物の git で動かす。origin は手元のベアリポジトリ。「あとから push したコミットか」
// 「タグが本当にリモートに注釈つきで届いたか」は、モックでは確かめられないため。
const scriptPath = fileURLToPath(new URL('./make-tag.ts', import.meta.url));

describe('classifyTag：タグの名前が、どの種類か', () => {
  test('リリース（vX.Y.Z）', () => {
    assert.deepEqual(classifyTag('v0.1.0'), {
      kind: 'release',
      heading: 'v0.1.0',
      version: '0.1.0',
    });
    assert.equal(classifyTag('v1.0.0')?.kind, 'release');
    assert.equal(classifyTag('v12.345.6')?.kind, 'release');
  });

  test('試験的な版（vX.Y.Z-rc.N）', () => {
    assert.deepEqual(classifyTag('v0.1.0-rc.1'), {
      kind: 'rc',
      heading: 'v0.1.0-rc.1',
      version: '0.1.0-rc.1',
    });
  });

  test('マイルストーン（mN-done）は、段階を持つ', () => {
    assert.deepEqual(classifyTag('m0-done'), {
      kind: 'milestone',
      heading: 'M0 完了',
      stage: 'M0',
    });
    assert.equal(classifyTag('m2-done')?.stage, 'M2');
  });

  test('タスク（mN-NN-done）は、段階とタスクIDを持つ。小文字で書き、IDは大文字に戻す', () => {
    assert.deepEqual(classifyTag('m0-05-done'), {
      kind: 'task',
      heading: 'M0-05 完了',
      stage: 'M0',
    });
    assert.equal(classifyTag('m3-21-done')?.heading, 'M3-21 完了');
  });

  test('枝番のあるタスク（M1-07a）も受ける', () => {
    assert.equal(classifyTag('m1-07a-done')?.heading, 'M1-07a 完了');
    assert.equal(classifyTag('m1-07a-done')?.kind, 'task');
  });

  test('規則に合わない名前は、undefined', () => {
    const invalid = [
      '',
      'v1',
      'v0.1',
      'V0.1.0', // 大文字の V
      '0.1.0', // v が無い
      'v01.0.0', // 先頭の0
      'v0.1.0-beta.1', // rc 以外の接尾辞
      'v0.1.0-rc',
      'v0.1.0-rc.1.2',
      'm0',
      'M0-done', // 大文字
      'm0-5-done', // タスク番号は2桁
      'm0-005-done',
      'm0-05',
      'm0-05-done-1',
      'm-done',
      'm0-05A-done', // 枝番は小文字
      'latest',
      'm0-05-done ',
      ' m0-05-done',
      'refs/tags/m0-05-done',
    ];
    for (const name of invalid) {
      assert.equal(classifyTag(name), undefined, JSON.stringify(name));
    }
  });
});

describe('buildMessage：注釈つきタグのメッセージ', () => {
  function tagOf(name: string) {
    const classified = classifyTag(name);
    assert.ok(classified, `${name} は分類できるはず`);
    return classified;
  }

  const commit = 'a'.repeat(40);
  const foliate = 'b'.repeat(40);
  const base = {
    title: 'CIの設定',
    commit,
    electron: '45.6.2',
    foliate,
    issue: undefined,
    prs: [] as number[],
    notes: [] as string[],
  };

  test('1行目は「見出し：題名」。1行目のあとに空行を1つ置く', () => {
    const message = buildMessage({ ...base, tag: tagOf('m0-05-done') });
    const lines = message.split('\n');
    assert.equal(lines[0], 'M0-05 完了：CIの設定');
    assert.equal(lines[1], '');
  });

  test('タスクとマイルストーンには段階を書く。版は書かない', () => {
    for (const name of ['m0-05-done', 'm0-done']) {
      const message = buildMessage({ ...base, tag: tagOf(name) });
      assert.match(message, /^段階: M0$/m, name);
      assert.doesNotMatch(message, /^版:/m, name);
    }
  });

  test('リリースと試験的な版には版を書く。段階は書かない', () => {
    for (const [name, version] of [
      ['v0.1.0', '0.1.0'],
      ['v0.1.0-rc.2', '0.1.0-rc.2'],
    ] as const) {
      const message = buildMessage({ ...base, tag: tagOf(name) });
      assert.match(message, new RegExp(`^版: ${version.replaceAll('.', '\\.')}$`, 'm'), name);
      assert.doesNotMatch(message, /^段階:/m, name);
    }
  });

  test('対象のコミットと、固定した依存（Electron の版、foliate-js の SHA）を書く', () => {
    const message = buildMessage({ ...base, tag: tagOf('m0-05-done') });
    assert.match(message, new RegExp(`^対象のコミット: ${commit}$`, 'm'));
    assert.match(
      message,
      new RegExp(`^固定した依存: Electron 45\\.6\\.2、foliate-js ${foliate}$`, 'm'),
    );
  });

  test('まだ入っていない依存は「未導入」と書く', () => {
    const message = buildMessage({
      ...base,
      tag: tagOf('m0-01-done'),
      electron: undefined,
      foliate: undefined,
    });
    assert.match(message, /^固定した依存: Electron 未導入、foliate-js 未導入$/m);
  });

  test('イシューと PR は、あれば書く（PR は複数、読点で区切る）。無ければ行ごと書かない', () => {
    const none = buildMessage({ ...base, tag: tagOf('m0-05-done') });
    assert.doesNotMatch(none, /^イシュー:/m);
    assert.doesNotMatch(none, /^PR:/m);

    const some = buildMessage({
      ...base,
      tag: tagOf('m0-05-done'),
      issue: 10,
      prs: [28, 29, 30],
    });
    assert.match(some, /^イシュー: #10$/m);
    assert.match(some, /^PR: #28、#29、#30$/m);
  });

  test('補足（--note）は、最後に1行ずつ書く', () => {
    const message = buildMessage({
      ...base,
      tag: tagOf('m0-05-done'),
      notes: ['完了時ではなく、あとから付けた', '付けた日: 2026-12-09'],
    });
    const lines = message.trimEnd().split('\n');
    assert.deepEqual(lines.slice(-2), ['完了時ではなく、あとから付けた', '付けた日: 2026-12-09']);
  });

  test('末尾は改行で終わる（git の注釈の作法）', () => {
    assert.ok(buildMessage({ ...base, tag: tagOf('m0-05-done') }).endsWith('\n'));
  });
});

describe('コマンドとして動かす（本物の git。origin は手元のベアリポジトリ）', () => {
  const root = mkdtempSync(join(tmpdir(), 'make-tag-'));
  after(() => {
    rmSync(root, { recursive: true, force: true });
  });

  // 手元の git の設定（署名、フックのパス）や、フック経由で渡る GIT_DIR に引きずられないようにする。
  // 名前とメールは環境変数で渡す（設定ファイルを使わない）
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith('GIT_') && !key.startsWith('GITHUB_'),
    ),
  );
  const gitConfig = join(root, 'gitconfig');
  writeFileSync(gitConfig, '');
  const gitEnv: NodeJS.ProcessEnv = {
    ...inherited,
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'tester',
    GIT_AUTHOR_EMAIL: 'tester@example.com',
    GIT_COMMITTER_NAME: 'tester',
    GIT_COMMITTER_EMAIL: 'tester@example.com',
  };

  function git(cwd: string, ...args: string[]): string {
    return execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8' });
  }

  interface Sandbox {
    readonly remote: string;
    readonly work: string;
  }

  let counter = 0;

  function writeIn(work: string, path: string, content: string): void {
    const full = join(work, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }

  function packageJson(version: string, electron?: string): string {
    return JSON.stringify({
      name: 'sandbox',
      version,
      ...(electron === undefined ? {} : { devDependencies: { electron } }),
    });
  }

  /** ファイルを書いて、コミットし、そのコミットの SHA を返す */
  function commit(work: string, files: Record<string, string>, message: string): string {
    for (const [path, content] of Object.entries(files)) writeIn(work, path, content);
    git(work, 'add', '-A');
    git(work, 'commit', '-q', '-m', message);
    return git(work, 'rev-parse', 'HEAD').trim();
  }

  /** main に初期コミットがあり、origin（ベアリポジトリ）へ push 済みの作業ツリー */
  function createSandbox(): Sandbox & { readonly first: string } {
    counter += 1;
    const dir = join(root, String(counter));
    const remote = join(dir, 'remote.git');
    const work = join(dir, 'work');
    mkdirSync(work, { recursive: true });
    git(dir, 'init', '-q', '--bare', '--initial-branch=main', remote);
    git(work, 'init', '-q', '--initial-branch=main');
    git(work, 'remote', 'add', 'origin', remote);
    const first = commit(work, { 'package.json': packageJson('0.0.0', '1.0.0') }, 'initial');
    git(work, 'push', '-q', 'origin', 'main');
    return { remote, work, first };
  }

  function run(sandbox: Sandbox, ...args: string[]) {
    return spawnSync(process.execPath, [scriptPath, ...args], {
      cwd: sandbox.work,
      env: gitEnv,
      encoding: 'utf8',
    });
  }

  const remoteTags = (sandbox: Sandbox): string[] =>
    git(sandbox.remote, 'for-each-ref', '--format=%(refname:short)', 'refs/tags')
      .split('\n')
      .filter((line) => line !== '');
  const localTags = (sandbox: Sandbox): string[] =>
    git(sandbox.work, 'tag', '--list')
      .split('\n')
      .filter((line) => line !== '');

  describe('作る', () => {
    test('注釈つきのタグを、指定したコミットに作り、origin に push する', () => {
      const sandbox = createSandbox();
      const result = run(sandbox, 'm0-01-done', sandbox.first, '--title', '骨組み');
      assert.equal(result.status, 0, result.stdout + result.stderr);

      assert.deepEqual(remoteTags(sandbox), ['m0-01-done']);
      // 注釈つき（タグのオブジェクトがある）。軽量タグなら、種類は commit になる
      assert.equal(git(sandbox.remote, 'cat-file', '-t', 'refs/tags/m0-01-done').trim(), 'tag');
      assert.equal(git(sandbox.remote, 'rev-parse', 'm0-01-done^{commit}').trim(), sandbox.first);
    });

    // push.followTags=true だと、git push は、押すコミットから辿れる注釈つきタグを、頼んでいなくても一緒に押す。
    // 手元に書きかけの v* のタグがあると、版の検査（package.json との一致）を通さずに公開されてしまう
    test('利用者の設定が push.followTags でも、作ったタグのほかは push しない', () => {
      const sandbox = createSandbox();
      git(sandbox.work, 'config', 'push.followTags', 'true');
      git(sandbox.work, 'tag', '-a', 'v99.0.0', '-m', '書きかけ', sandbox.first);

      const result = run(sandbox, 'm0-01-done', sandbox.first, '--title', '骨組み');
      assert.equal(result.status, 0, result.stdout + result.stderr);

      assert.deepEqual(remoteTags(sandbox), ['m0-01-done']);
      // 手元の書きかけのタグには、触らない
      assert.deepEqual(localTags(sandbox).sort(), ['m0-01-done', 'v99.0.0']);
    });

    test('メッセージに、見出し・段階・対象のコミットを書く', () => {
      const sandbox = createSandbox();
      assert.equal(run(sandbox, 'm0-01-done', sandbox.first, '--title', '骨組み').status, 0);
      const message = git(sandbox.remote, 'tag', '-l', '--format=%(contents)', 'm0-01-done');
      assert.match(message, /^M0-01 完了：骨組み$/m);
      assert.match(message, /^段階: M0$/m);
      assert.match(message, new RegExp(`^対象のコミット: ${sandbox.first}$`, 'm'));
    });

    test('イシュー・PR・補足を、メッセージに書く', () => {
      const sandbox = createSandbox();
      const result = run(
        sandbox,
        'm0-01-done',
        sandbox.first,
        '--title',
        '骨組み',
        '--issue',
        '10',
        '--pr',
        '28',
        '--pr',
        '29',
        '--note',
        'あとから付けた',
      );
      assert.equal(result.status, 0, result.stdout + result.stderr);
      const message = git(sandbox.remote, 'tag', '-l', '--format=%(contents)', 'm0-01-done');
      assert.match(message, /^イシュー: #10$/m);
      assert.match(message, /^PR: #28、#29$/m);
      assert.match(message, /^あとから付けた$/m);
    });

    // 依存の版は、いまの作業ツリーではなく、タグを付けるコミットの中身から読む。あとから遡って付けても、
    // その時点の版が書かれる
    test('固定した依存は、対象のコミットの中身から読む（あとのコミットの版を書かない）', () => {
      const sandbox = createSandbox();
      const pin = 'c'.repeat(40);
      // git add -A は、作業ツリーに実体の無い gitlink を、削除として積んでしまう。ファイルだけを add する
      git(sandbox.work, 'update-index', '--add', '--cacheinfo', `160000,${pin},vendor/foliate-js`);
      writeIn(sandbox.work, 'package.json', packageJson('0.0.0', '2.0.0'));
      git(sandbox.work, 'add', 'package.json');
      git(sandbox.work, 'commit', '-q', '-m', 'foliate-js を固定し、Electron を上げる');
      const second = git(sandbox.work, 'rev-parse', 'HEAD').trim();
      git(sandbox.work, 'push', '-q', 'origin', 'main');

      assert.equal(run(sandbox, 'm0-01-done', sandbox.first, '--title', 'a').status, 0);
      assert.equal(run(sandbox, 'm0-02-done', second, '--title', 'b').status, 0);

      const early = git(sandbox.remote, 'tag', '-l', '--format=%(contents)', 'm0-01-done');
      assert.match(early, /^固定した依存: Electron 1\.0\.0、foliate-js 未導入$/m);
      const late = git(sandbox.remote, 'tag', '-l', '--format=%(contents)', 'm0-02-done');
      assert.match(late, new RegExp(`^固定した依存: Electron 2\\.0\\.0、foliate-js ${pin}$`, 'm'));
    });

    test('--dry-run は、メッセージを表示するだけで、タグを作らない・push しない', () => {
      const sandbox = createSandbox();
      const result = run(sandbox, 'm0-01-done', sandbox.first, '--title', '骨組み', '--dry-run');
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /M0-01 完了：骨組み/);
      assert.deepEqual(localTags(sandbox), []);
      assert.deepEqual(remoteTags(sandbox), []);
    });

    // GitHub の画面や API で squash マージしたコミットは、手元にまだ無い。コミットを探す前に、
    // origin/main を取得しておかないと、マージした直後に付けようとして「見つかりません」になる
    test('GitHub 側でマージされて、手元にまだ無いコミットにも付けられる（先に origin/main を取得する）', () => {
      const sandbox = createSandbox();
      const other = join(dirname(sandbox.work), 'other');
      git(dirname(sandbox.work), 'clone', '-q', sandbox.remote, other);
      const merged = commit(other, { 'merged.txt': 'merged' }, 'マージされたコミット');
      git(other, 'push', '-q', 'origin', 'main');
      assert.throws(() => git(sandbox.work, 'cat-file', '-e', `${merged}^{commit}`));

      const result = run(sandbox, 'm0-01-done', merged, '--title', 'a');
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(git(sandbox.remote, 'rev-parse', 'm0-01-done^{commit}').trim(), merged);
    });

    test('コミットは、ブランチ名や短い SHA でも指定できる', () => {
      const sandbox = createSandbox();
      const second = commit(sandbox.work, { 'a.txt': 'a' }, 'second');
      git(sandbox.work, 'push', '-q', 'origin', 'main');
      assert.equal(run(sandbox, 'm0-01-done', 'origin/main', '--title', 'a').status, 0);
      assert.equal(run(sandbox, 'm0-02-done', second.slice(0, 8), '--title', 'b').status, 0);
      assert.equal(git(sandbox.remote, 'rev-parse', 'm0-01-done^{commit}').trim(), second);
      assert.equal(git(sandbox.remote, 'rev-parse', 'm0-02-done^{commit}').trim(), second);
    });
  });

  describe('作らない（タグは動かさない、間違った場所に付けない）', () => {
    function assertRefused(
      sandbox: Sandbox,
      result: ReturnType<typeof run>,
      pattern: RegExp,
    ): void {
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, pattern);
      assert.deepEqual(localTags(sandbox), []);
      assert.deepEqual(remoteTags(sandbox), []);
    }

    test('規則に合わない名前', () => {
      const sandbox = createSandbox();
      assertRefused(
        sandbox,
        run(sandbox, 'milestone-0', sandbox.first, '--title', 'a'),
        /タグの名前/,
      );
    });

    test('題名（--title）が無い・空・複数行', () => {
      const sandbox = createSandbox();
      assertRefused(sandbox, run(sandbox, 'm0-01-done', sandbox.first), /--title/);
      assertRefused(sandbox, run(sandbox, 'm0-01-done', sandbox.first, '--title', '  '), /--title/);
      assertRefused(
        sandbox,
        run(sandbox, 'm0-01-done', sandbox.first, '--title', '1行目\n2行目'),
        /--title/,
      );
    });

    test('引数の数が違う（タグ名とコミットの2つが要る）', () => {
      const sandbox = createSandbox();
      assertRefused(sandbox, run(sandbox, 'm0-01-done', '--title', 'a'), /タグ名.*コミット/);
      assertRefused(
        sandbox,
        run(sandbox, 'm0-01-done', sandbox.first, 'extra', '--title', 'a'),
        /タグ名.*コミット/,
      );
    });

    test('イシュー・PR の番号が数字でない', () => {
      const sandbox = createSandbox();
      assertRefused(
        sandbox,
        run(sandbox, 'm0-01-done', sandbox.first, '--title', 'a', '--issue', 'ten'),
        /--issue/,
      );
      assertRefused(
        sandbox,
        run(sandbox, 'm0-01-done', sandbox.first, '--title', 'a', '--pr', '1', '--pr', '2x'),
        /--pr/,
      );
    });

    test('補足（--note）が複数行', () => {
      const sandbox = createSandbox();
      assertRefused(
        sandbox,
        run(sandbox, 'm0-01-done', sandbox.first, '--title', 'a', '--note', 'a\nb'),
        /--note/,
      );
    });

    test('存在しないコミット', () => {
      const sandbox = createSandbox();
      assertRefused(
        sandbox,
        run(sandbox, 'm0-01-done', 'f'.repeat(40), '--title', 'a'),
        /コミット/,
      );
    });

    test('origin/main に入っていないコミット（push していない、別ブランチだけにある）', () => {
      const sandbox = createSandbox();
      git(sandbox.work, 'switch', '-q', '-c', 'feature');
      const local = commit(sandbox.work, { 'a.txt': 'a' }, 'push していない');
      assertRefused(sandbox, run(sandbox, 'm0-01-done', local, '--title', 'a'), /origin\/main/);

      git(sandbox.work, 'push', '-q', 'origin', 'feature');
      assertRefused(sandbox, run(sandbox, 'm0-01-done', local, '--title', 'a'), /origin\/main/);
    });

    // 前に push できなくて、手元にだけ残ったタグ。git の英語のエラーではなく、理由と対処が分かる言い方で止める
    test('同じ名前のタグが、手元にだけある（origin には無い）', () => {
      const sandbox = createSandbox();
      git(sandbox.work, 'tag', 'm0-01-done');
      const result = run(sandbox, 'm0-01-done', sandbox.first, '--title', 'a');
      assert.equal(result.status, 1);
      assert.match(result.stderr, /手元にすでに/);
      assert.deepEqual(remoteTags(sandbox), []);
    });

    test('同じ名前のタグが、手元にも origin にもある。タグは動かさない', () => {
      const sandbox = createSandbox();
      const second = commit(sandbox.work, { 'a.txt': 'a' }, 'second');
      git(sandbox.work, 'push', '-q', 'origin', 'main');
      assert.equal(run(sandbox, 'm0-01-done', sandbox.first, '--title', 'a').status, 0);

      const again = run(sandbox, 'm0-01-done', second, '--title', 'b');
      assert.equal(again.status, 1);
      assert.match(again.stderr, /すでに/);
      assert.equal(git(sandbox.remote, 'rev-parse', 'm0-01-done^{commit}').trim(), sandbox.first);
    });

    test('同じ名前のタグがすでにある（リモートだけに）。別の作業ツリーからでも動かさない', () => {
      const sandbox = createSandbox();
      assert.equal(run(sandbox, 'm0-01-done', sandbox.first, '--title', 'a').status, 0);
      git(sandbox.work, 'tag', '-d', 'm0-01-done');
      assert.deepEqual(localTags(sandbox), []);

      const again = run(sandbox, 'm0-01-done', sandbox.first, '--title', 'b');
      assert.equal(again.status, 1);
      assert.match(again.stderr, /すでに/);
      assert.deepEqual(localTags(sandbox), []);
    });

    test('push できなかったら、手元のタグも消す（やり直せるようにする）', () => {
      const sandbox = createSandbox();
      const hook = join(sandbox.remote, 'hooks', 'pre-receive');
      mkdirSync(dirname(hook), { recursive: true });
      writeFileSync(
        hook,
        '#!/bin/sh\nwhile read old new ref; do\n  case "$ref" in refs/tags/*) echo "タグは受け付けない" >&2; exit 1;; esac\ndone\n',
      );
      chmodSync(hook, 0o755);

      const result = run(sandbox, 'm0-01-done', sandbox.first, '--title', 'a');
      assert.equal(result.status, 1);
      assert.match(result.stderr, /push/);
      assert.deepEqual(localTags(sandbox), []);
      assert.deepEqual(remoteTags(sandbox), []);
    });
  });

  describe('リリースのタグは、package.json の版と一致するときだけ作る', () => {
    test('一致していれば作る', () => {
      const sandbox = createSandbox();
      const release = commit(
        sandbox.work,
        { 'package.json': packageJson('0.1.0', '1.0.0') },
        'release 0.1.0',
      );
      git(sandbox.work, 'push', '-q', 'origin', 'main');
      const result = run(sandbox, 'v0.1.0', release, '--title', 'R1 読む');
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.deepEqual(remoteTags(sandbox), ['v0.1.0']);
      const message = git(sandbox.remote, 'tag', '-l', '--format=%(contents)', 'v0.1.0');
      assert.match(message, /^v0\.1\.0：R1 読む$/m);
      assert.match(message, /^版: 0\.1\.0$/m);
    });

    test('食い違っていれば作らない', () => {
      const sandbox = createSandbox();
      const result = run(sandbox, 'v0.1.0', sandbox.first, '--title', 'R1 読む');
      assert.equal(result.status, 1);
      assert.match(result.stderr, /package\.json/);
      assert.match(result.stderr, /0\.0\.0/);
      assert.deepEqual(remoteTags(sandbox), []);
    });

    test('試験的な版（rc）も、版の全体（0.1.0-rc.1）が package.json と一致するときだけ', () => {
      const sandbox = createSandbox();
      const rc = commit(
        sandbox.work,
        { 'package.json': packageJson('0.1.0-rc.1', '1.0.0') },
        'rc 1',
      );
      git(sandbox.work, 'push', '-q', 'origin', 'main');
      assert.equal(run(sandbox, 'v0.1.0-rc.2', rc, '--title', 'a').status, 1);
      assert.equal(run(sandbox, 'v0.1.0-rc.1', rc, '--title', 'a').status, 0);
    });

    test('タスクとマイルストーンのタグは、版を見ない', () => {
      const sandbox = createSandbox();
      assert.equal(run(sandbox, 'm0-done', sandbox.first, '--title', 'a').status, 0);
    });
  });
});
