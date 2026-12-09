import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { defaultRoot, parseRawChanges, sortedPatchNames } from './apply-foliate-patches.ts';

// foliate-js へのパッチの適用（詳細設計§3.3、環境構築・ビルド手順書§3・§6.3）の試験。
// 実行：node --test "scripts/*.test.ts"（pnpm test:scripts）。
//
// 本物の git で確かめる。一時フォルダに、リポジトリのルートの代わりになるフォルダを作り、
// vendor/foliate-js の代わりに小さな git リポジトリ（上流）を置く。そこで編集してパッチを書き出し、
// スクリプトに当てさせる。本物の vendor/foliate-js には触らない。
const scriptPath = fileURLToPath(new URL('./apply-foliate-patches.ts', import.meta.url));
const repoRoot = fileURLToPath(new URL('..', import.meta.url));

describe('apply-foliate-patches.ts', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'apply-patches-'));
  after(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  // 手元の git の設定（apply.whitespace、署名など）や、フック経由で渡る GIT_DIR に引きずられないようにする。
  // 名前とメールは環境変数で渡す（設定ファイルを使わない）
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith('GIT_') && !key.startsWith('GITHUB_'),
    ),
  );
  const gitConfig = join(tmp, 'gitconfig');
  // eol=crlf の試験で、git が出す「LF を CRLF に変える」警告を出さない
  writeFileSync(gitConfig, '[core]\n\tsafecrlf = false\n');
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

  function runScript(args: readonly string[], extraEnv: NodeJS.ProcessEnv = {}) {
    return spawnSync(process.execPath, [scriptPath, ...args], {
      env: { ...gitEnv, ...extraEnv },
      encoding: 'utf8',
    });
  }

  function write(path: string, content: string | Uint8Array): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }

  // 12行。離れた行を別々に変えるパッチが、互いの文脈（前後3行）に重ならないようにする
  const ORIGINAL = `${Array.from({ length: 12 }, (_, index) => `line ${String(index + 1)}`).join('\n')}\n`;

  // パッチの先頭に置く記録（理由と、対応する試験）。試験のファイルは createRoot が作る
  const RECORD = '理由: テスト用の変更\n試験: tests/engine/dummy.spec.ts\n';

  let counter = 0;

  /** 一時フォルダの中の、リポジトリのルートの代わり。試験のファイルだけがある */
  function createRoot(): string {
    counter += 1;
    const dir = join(tmp, String(counter));
    write(join(dir, 'tests', 'engine', 'dummy.spec.ts'), '');
    return dir;
  }

  interface Project {
    readonly root: string;
    readonly vendor: string;
    readonly patches: string;
    /** 上流のコミット。パッチを書き終えたら、vendor をここへ戻す */
    readonly base: string;
  }

  /**
   * ルートに、中身のある vendor/foliate-js（git リポジトリ。サブモジュールの代わり）を置く。
   * epub.js のほかに、上流にあるファイルがあれば、files で渡す（パッチが、消す・名前を変える・書き換える対象）
   */
  function createProject(files: Readonly<Record<string, string | Uint8Array>> = {}): Project {
    const dir = createRoot();
    const vendor = join(dir, 'vendor', 'foliate-js');
    write(join(vendor, 'epub.js'), ORIGINAL);
    for (const [name, content] of Object.entries(files)) write(join(vendor, name), content);
    git(vendor, 'init', '-q', '--initial-branch=main');
    git(vendor, 'add', '-A');
    git(vendor, 'commit', '-q', '-m', 'upstream');
    return {
      root: dir,
      vendor,
      patches: join(dir, 'patches', 'foliate-js'),
      base: git(vendor, 'rev-parse', 'HEAD').trim(),
    };
  }

  interface PatchSpec {
    readonly name: string;
    /** vendor の中を、パッチにしたい形に編集する */
    readonly edit: (vendor: string) => void;
    /** パッチの先頭に置く文。省略すると RECORD */
    readonly record?: string;
  }

  /**
   * 編集を順に重ね、それぞれの差分をパッチとして書く（あとのパッチは、前のパッチの結果が土台）。
   * 書き終えたら、vendor を上流の状態に戻す。ファイルは、名前の逆順に書く（ファイルシステムが
   * 作った順に返すとき、並べ替えを忘れた実装が、ここで失敗するように）
   */
  function authorPatches(project: Project, specs: readonly PatchSpec[]): void {
    const written: (readonly [string, string])[] = [];
    for (const spec of specs) {
      spec.edit(project.vendor);
      git(project.vendor, 'add', '-A');
      const diff = git(project.vendor, 'diff', '--cached', '--binary');
      git(project.vendor, 'commit', '-q', '-m', spec.name);
      written.push([spec.name, `${spec.record ?? RECORD}${diff}`]);
    }
    git(project.vendor, 'reset', '-q', '--hard', project.base);
    for (const [name, text] of written.reverse()) write(join(project.patches, name), text);
  }

  /** n 行目の行末に ' +' を足す編集 */
  const appendToLine = (n: number) => (vendor: string) => {
    const path = join(vendor, 'epub.js');
    const pattern = new RegExp(`^line ${String(n)}.*$`, 'm');
    writeFileSync(
      path,
      readFileSync(path, 'utf8').replace(pattern, (line) => `${line} +`),
    );
  };

  const readEpub = (project: Project): string =>
    readFileSync(join(project.vendor, 'epub.js'), 'utf8');

  /** 行 n に ' +' を足した、期待する中身 */
  const withLine = (n: number, suffix: string): string =>
    ORIGINAL.replace(`line ${String(n)}\n`, `line ${String(n)}${suffix}\n`);

  const isExecutable = (path: string): boolean => (statSync(path).mode & 0o100) !== 0;
  const makeExecutable = (path: string): void => {
    chmodSync(path, 0o755);
  };

  describe('パッチが無いとき', () => {
    test('patches/foliate-js が無ければ、何もしない（出力なし、終了コード0）', () => {
      const result = runScript([createRoot()]);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout + result.stderr, '');
    });

    test('パッチが1つも無ければ、vendor/foliate-js が空でも何もしない', () => {
      const dir = createRoot();
      mkdirSync(join(dir, 'vendor', 'foliate-js'), { recursive: true });
      write(join(dir, 'patches', 'foliate-js', '.gitkeep'), '');
      write(join(dir, 'patches', 'foliate-js', 'README.md'), '# パッチ\n');
      const result = runScript([dir]);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout + result.stderr, '');
    });

    test('.patch でないファイル（README.md、.gitkeep）は読まない', () => {
      const project = createProject();
      authorPatches(project, [{ name: '0001-first.patch', edit: appendToLine(2) }]);
      write(join(project.patches, '.gitkeep'), '');
      write(join(project.patches, 'README.md'), '理由: これはパッチではない\n');
      const result = runScript([project.root]);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readEpub(project), withLine(2, ' +'));
    });
  });

  describe('適用する', () => {
    test('1つのパッチを、vendor/foliate-js に適用する', () => {
      const project = createProject();
      authorPatches(project, [{ name: '0001-first.patch', edit: appendToLine(2) }]);

      const result = runScript([project.root]);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /適用しました：0001-first\.patch/);
      assert.equal(readEpub(project), withLine(2, ' +'));
    });

    test('記録の前に、自由な説明を書いてよい', () => {
      const project = createProject();
      authorPatches(project, [
        {
          name: '0001-first.patch',
          edit: appendToLine(2),
          record: `縦書きの送りを直す。\n\n${RECORD}\n`,
        },
      ]);
      const result = runScript([project.root]);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readEpub(project), withLine(2, ' +'));
    });

    test('記録のコロンは、全角でもよい', () => {
      const project = createProject();
      authorPatches(project, [
        {
          name: '0001-first.patch',
          edit: appendToLine(2),
          record: '理由：テスト\n試験：tests/engine/dummy.spec.ts\n',
        },
      ]);
      const result = runScript([project.root]);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readEpub(project), withLine(2, ' +'));
    });

    test('名前の順に適用する。あとのパッチは、前のパッチの結果を土台にする', () => {
      const project = createProject();
      // 5つとも同じ行を変える。順番を間違えると、2つ目以降の文脈が合わず、失敗する
      const names = [
        '0001-a.patch',
        '0002-b.patch',
        '0003-c.patch',
        '0004-d.patch',
        '0005-e.patch',
      ];
      authorPatches(
        project,
        names.map((name) => ({ name, edit: appendToLine(2) })),
      );

      const result = runScript([project.root]);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readEpub(project), withLine(2, ' + + + + +'));
      const order = [...result.stdout.matchAll(/適用しました：(\S+\.patch)/g)].map(
        (match) => match[1],
      );
      assert.deepEqual(order, names);
    });

    test('もう一度動かしても、同じ結果になる（適用済みは飛ばす）', () => {
      const project = createProject();
      authorPatches(project, [{ name: '0001-first.patch', edit: appendToLine(2) }]);
      assert.equal(runScript([project.root]).status, 0);
      const afterFirst = readEpub(project);

      const second = runScript([project.root]);
      assert.equal(second.status, 0, second.stderr);
      assert.match(second.stdout, /適用済み.*0001-first\.patch/);
      assert.doesNotMatch(second.stdout, /適用しました/);
      assert.equal(readEpub(project), afterFirst);
    });

    test('途中まで適用済みなら、残りだけ適用する', () => {
      const project = createProject();
      authorPatches(project, [
        { name: '0001-first.patch', edit: appendToLine(2) },
        { name: '0002-second.patch', edit: appendToLine(11) },
      ]);
      git(project.vendor, 'apply', join(project.patches, '0001-first.patch'));

      const result = runScript([project.root]);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /適用済み.*0001-first\.patch/);
      assert.match(result.stdout, /適用しました：0002-second\.patch/);
      assert.equal(readEpub(project), withLine(11, ' +').replace('line 2\n', 'line 2 +\n'));
    });

    // apply.whitespace=fix だと、git は適用のとき行末の空白を削る。そのままでは、パッチの結果が
    // 上流の編集と食い違い、2回目の「適用済みか」の判定も外れる
    test('利用者の git の設定（apply.whitespace=fix）に、左右されない', () => {
      const project = createProject();
      authorPatches(project, [
        {
          name: '0001-trailing.patch',
          edit: (vendor) => {
            appendFileSync(join(vendor, 'epub.js'), 'tail \n');
          },
        },
      ]);
      const env = {
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'apply.whitespace',
        GIT_CONFIG_VALUE_0: 'fix',
      };

      const first = runScript([project.root], env);
      assert.equal(first.status, 0, first.stderr);
      assert.equal(readEpub(project), `${ORIGINAL}tail \n`);
      const second = runScript([project.root], env);
      assert.equal(second.status, 0, second.stderr);
      assert.match(second.stdout, /適用済み/);
    });
  });

  describe('当て済みの見分け（パッチを順に当てた各段階と、作業ツリーを比べる）', () => {
    const skippedNames = (stdout: string): string[] =>
      [...stdout.matchAll(/適用済みです（飛ばします）：(\S+\.patch)/g)].map(
        (match) => match[1] ?? '',
      );
    const appliedNames = (stdout: string): string[] =>
      [...stdout.matchAll(/適用しました：(\S+\.patch)/g)].map((match) => match[1] ?? '');

    const chained = ['0001-a.patch', '0002-b.patch', '0003-c.patch'];
    /** 3つとも同じ行を変える。あとのパッチは、手前のパッチが変えた行を文脈に持つ */
    function createChainedProject(): Project {
      const project = createProject();
      authorPatches(
        project,
        chained.map((name) => ({ name, edit: appendToLine(2) })),
      );
      return project;
    }

    test('同じ行を重ねて変えるパッチも、2回目は、全部飛ばす', () => {
      const project = createChainedProject();
      assert.equal(runScript([project.root]).status, 0);
      const afterFirst = readEpub(project);
      assert.equal(afterFirst, withLine(2, ' + + +'));

      const second = runScript([project.root]);
      assert.equal(second.status, 0, second.stderr);
      assert.deepEqual(skippedNames(second.stdout), chained);
      assert.deepEqual(appliedNames(second.stdout), []);
      assert.equal(readEpub(project), afterFirst);
    });

    test('同じ行を重ねて変えるパッチが、途中まで適用済みなら、続きから適用する', () => {
      const project = createChainedProject();
      for (const name of chained.slice(0, 2)) {
        git(project.vendor, 'apply', join(project.patches, name));
      }

      const result = runScript([project.root]);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(skippedNames(result.stdout), chained.slice(0, 2));
      assert.deepEqual(appliedNames(result.stdout), chained.slice(2));
      assert.equal(readEpub(project), withLine(2, ' + + +'));
    });

    test('実行権限だけを変えるパッチは、当てる前なら当てる（当て済みと見なさない）。2回目は飛ばす', () => {
      const project = createProject();
      authorPatches(project, [
        {
          name: '0001-executable.patch',
          edit: (vendor) => {
            makeExecutable(join(vendor, 'epub.js'));
          },
        },
      ]);
      const file = join(project.vendor, 'epub.js');
      assert.equal(isExecutable(file), false);

      const first = runScript([project.root]);
      assert.equal(first.status, 0, first.stderr);
      assert.deepEqual(appliedNames(first.stdout), ['0001-executable.patch']);
      assert.deepEqual(skippedNames(first.stdout), []);
      assert.equal(isExecutable(file), true);
      assert.equal(readEpub(project), ORIGINAL);

      const second = runScript([project.root]);
      assert.equal(second.status, 0, second.stderr);
      assert.deepEqual(skippedNames(second.stdout), ['0001-executable.patch']);
      assert.deepEqual(appliedNames(second.stdout), []);
      assert.equal(isExecutable(file), true);
    });

    test('実行権限を変えるパッチと、同じファイルの中身を変えるパッチが続いても、順に当て、2回目は全部飛ばす', () => {
      const project = createProject();
      const names = ['0001-executable.patch', '0002-content.patch', '0003-executable-off.patch'];
      authorPatches(project, [
        {
          name: '0001-executable.patch',
          edit: (vendor) => {
            makeExecutable(join(vendor, 'epub.js'));
          },
        },
        { name: '0002-content.patch', edit: appendToLine(2) },
        {
          name: '0003-executable-off.patch',
          edit: (vendor) => {
            chmodSync(join(vendor, 'epub.js'), 0o644);
          },
        },
      ]);
      const file = join(project.vendor, 'epub.js');

      const first = runScript([project.root]);
      assert.equal(first.status, 0, first.stderr);
      assert.deepEqual(appliedNames(first.stdout), names);
      assert.equal(isExecutable(file), false);
      assert.equal(readEpub(project), withLine(2, ' +'));

      const second = runScript([project.root]);
      assert.equal(second.status, 0, second.stderr);
      assert.deepEqual(skippedNames(second.stdout), names);
      assert.deepEqual(appliedNames(second.stdout), []);
    });

    test('実行権限だけを変えるパッチが最後にあっても、2回目は飛ばす（毎回当て直さない）', () => {
      const project = createProject();
      const names = ['0001-content.patch', '0002-executable.patch'];
      authorPatches(project, [
        { name: '0001-content.patch', edit: appendToLine(2) },
        {
          name: '0002-executable.patch',
          edit: (vendor) => {
            makeExecutable(join(vendor, 'epub.js'));
          },
        },
      ]);
      assert.equal(runScript([project.root]).status, 0);
      const second = runScript([project.root]);
      assert.equal(second.status, 0, second.stderr);
      assert.deepEqual(skippedNames(second.stdout), names);
      assert.deepEqual(appliedNames(second.stdout), []);
    });

    test('実行権限は、git と同じく、所有者の実行ビットだけを見る', () => {
      const project = createProject();
      authorPatches(project, [
        {
          name: '0001-executable.patch',
          edit: (vendor) => {
            makeExecutable(join(vendor, 'epub.js'));
          },
        },
      ]);
      assert.equal(runScript([project.root]).status, 0);
      const file = join(project.vendor, 'epub.js');

      // 所有者だけが実行できる。git は、これも 100755 と見る
      chmodSync(file, 0o744);
      const owner = runScript([project.root]);
      assert.equal(owner.status, 0, owner.stderr);
      assert.deepEqual(skippedNames(owner.stdout), ['0001-executable.patch']);

      // 所有者は実行できず、グループとその他だけが実行できる。git は、これを 100644 と見る（何も当てていない状態）
      chmodSync(file, 0o655);
      const others = runScript([project.root]);
      assert.equal(others.status, 0, others.stderr);
      assert.deepEqual(appliedNames(others.stdout), ['0001-executable.patch']);
      assert.equal(isExecutable(file), true);
    });

    test('ファイルとフォルダを入れ替えるパッチが続いても、途中までの適用から続きを当て、2回目は全部飛ばす', () => {
      const project = createProject({ foo: 'file\n' });
      authorPatches(project, [
        {
          name: '0001-to-directory.patch',
          edit: (vendor) => {
            rmSync(join(vendor, 'foo'));
            write(join(vendor, 'foo', 'bar'), 'bar\n');
          },
        },
        {
          name: '0002-to-file.patch',
          edit: (vendor) => {
            rmSync(join(vendor, 'foo'), { recursive: true });
            write(join(vendor, 'foo'), 'file again\n');
          },
        },
      ]);
      // 1つ目だけ当てた状態（foo はフォルダ）から、続きの2つ目だけを当てる
      git(project.vendor, 'apply', join(project.patches, '0001-to-directory.patch'));
      assert.equal(statSync(join(project.vendor, 'foo')).isDirectory(), true);

      const first = runScript([project.root]);
      assert.equal(first.status, 0, first.stderr);
      assert.deepEqual(skippedNames(first.stdout), ['0001-to-directory.patch']);
      assert.deepEqual(appliedNames(first.stdout), ['0002-to-file.patch']);
      assert.equal(readFileSync(join(project.vendor, 'foo'), 'utf8'), 'file again\n');

      const second = runScript([project.root]);
      assert.equal(second.status, 0, second.stderr);
      assert.deepEqual(skippedNames(second.stdout), [
        '0001-to-directory.patch',
        '0002-to-file.patch',
      ]);
      assert.deepEqual(appliedNames(second.stdout), []);
    });

    test('当てて、すぐ戻すだけの並び（正味の変更が無い）は、当てなくても同じなので、当て済みと見なす', () => {
      const project = createProject();
      const names = ['0001-add.patch', '0002-revert.patch'];
      authorPatches(project, [
        { name: '0001-add.patch', edit: appendToLine(2) },
        {
          name: '0002-revert.patch',
          edit: (vendor) => {
            write(join(vendor, 'epub.js'), ORIGINAL);
          },
        },
      ]);

      const result = runScript([project.root]);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(skippedNames(result.stdout), names);
      assert.deepEqual(appliedNames(result.stdout), []);
      assert.equal(readEpub(project), ORIGINAL);
    });

    // checkout の直後は、変換後の（CRLF の）ファイルになっている。生のバイト列で比べると、最初の実行から一致しなくなる
    test('改行を変換する設定（.gitattributes の eol=crlf）がある上流でも、当てられて、2回目は飛ばす', () => {
      const project = createProject({ '.gitattributes': '*.js text eol=crlf\n' });
      authorPatches(project, [{ name: '0001-first.patch', edit: appendToLine(2) }]);
      assert.match(readEpub(project), /\r\n/);

      const first = runScript([project.root]);
      assert.equal(first.status, 0, first.stderr);
      assert.deepEqual(appliedNames(first.stdout), ['0001-first.patch']);
      const second = runScript([project.root]);
      assert.equal(second.status, 0, second.stderr);
      assert.deepEqual(skippedNames(second.stdout), ['0001-first.patch']);
    });

    interface Variation {
      readonly title: string;
      /** 上流にあるファイル（パッチが、消す・名前を変える・書き換える対象） */
      readonly files?: Readonly<Record<string, string | Uint8Array>>;
      readonly edit: (vendor: string) => void;
      /** 当てたあとの姿 */
      readonly check: (vendor: string) => void;
      /** 当てたあとに、手を加える。当て済みとは見なさず、止まるはず */
      readonly tamper: (vendor: string) => void;
    }

    const manyLines = 'one\ntwo\nthree\nfour\nfive\nsix\n';
    const variations: readonly Variation[] = [
      {
        title: 'ファイルの追加',
        edit: (vendor) => {
          write(join(vendor, 'added.js'), 'added\n');
        },
        check: (vendor) => {
          assert.equal(readFileSync(join(vendor, 'added.js'), 'utf8'), 'added\n');
        },
        tamper: (vendor) => {
          write(join(vendor, 'added.js'), 'changed\n');
        },
      },
      {
        title: 'ファイルの削除',
        files: { 'old.js': 'old\n' },
        edit: (vendor) => {
          rmSync(join(vendor, 'old.js'));
        },
        check: (vendor) => {
          assert.equal(existsSync(join(vendor, 'old.js')), false);
        },
        tamper: (vendor) => {
          write(join(vendor, 'old.js'), 'edited\n');
        },
      },
      {
        title: 'フォルダの中のファイルを消して、同じ名前のファイルを足す（フォルダ → ファイル）',
        files: { 'foo/bar': 'bar\n' },
        edit: (vendor) => {
          rmSync(join(vendor, 'foo'), { recursive: true });
          write(join(vendor, 'foo'), 'now a file\n');
        },
        check: (vendor) => {
          assert.equal(readFileSync(join(vendor, 'foo'), 'utf8'), 'now a file\n');
        },
        tamper: (vendor) => {
          write(join(vendor, 'foo'), 'edited\n');
        },
      },
      {
        title: 'ファイルを消して、同じ名前のフォルダの中に、ファイルを足す（ファイル → フォルダ）',
        files: { foo: 'file\n' },
        edit: (vendor) => {
          rmSync(join(vendor, 'foo'));
          write(join(vendor, 'foo', 'bar'), 'bar\n');
        },
        check: (vendor) => {
          assert.equal(readFileSync(join(vendor, 'foo', 'bar'), 'utf8'), 'bar\n');
        },
        tamper: (vendor) => {
          write(join(vendor, 'foo', 'bar'), 'edited\n');
        },
      },
      {
        title: 'ファイルの名前の変更',
        files: { 'old.js': manyLines },
        edit: (vendor) => {
          renameSync(join(vendor, 'old.js'), join(vendor, 'renamed.js'));
        },
        check: (vendor) => {
          assert.equal(existsSync(join(vendor, 'old.js')), false);
          assert.equal(readFileSync(join(vendor, 'renamed.js'), 'utf8'), manyLines);
        },
        tamper: (vendor) => {
          write(join(vendor, 'old.js'), manyLines);
        },
      },
      {
        title: 'シンボリックリンクの追加',
        edit: (vendor) => {
          symlinkSync('epub.js', join(vendor, 'link.js'));
        },
        check: (vendor) => {
          assert.equal(readlinkSync(join(vendor, 'link.js')), 'epub.js');
        },
        tamper: (vendor) => {
          rmSync(join(vendor, 'link.js'));
          symlinkSync('other.js', join(vendor, 'link.js'));
        },
      },
      {
        title: 'バイナリファイルの書き換え',
        files: { 'data.bin': Uint8Array.from([0, 1, 2, 255]) },
        edit: (vendor) => {
          write(join(vendor, 'data.bin'), Uint8Array.from([0, 9, 2, 255, 128]));
        },
        check: (vendor) => {
          assert.deepEqual([...readFileSync(join(vendor, 'data.bin'))], [0, 9, 2, 255, 128]);
        },
        tamper: (vendor) => {
          write(join(vendor, 'data.bin'), Uint8Array.from([0, 9, 2, 255, 129]));
        },
      },
      {
        title: '日本語と空白を含む名前のファイル',
        edit: (vendor) => {
          write(join(vendor, 'lib', '日本語 の名前.js'), 'x\n');
        },
        check: (vendor) => {
          assert.equal(readFileSync(join(vendor, 'lib', '日本語 の名前.js'), 'utf8'), 'x\n');
        },
        tamper: (vendor) => {
          write(join(vendor, 'lib', '日本語 の名前.js'), 'y\n');
        },
      },
      {
        title: '実行権限つきの新しいファイル',
        edit: (vendor) => {
          write(join(vendor, 'run.sh'), '#!/bin/sh\n');
          makeExecutable(join(vendor, 'run.sh'));
        },
        check: (vendor) => {
          assert.equal(isExecutable(join(vendor, 'run.sh')), true);
        },
        tamper: (vendor) => {
          chmodSync(join(vendor, 'run.sh'), 0o644);
        },
      },
      {
        title: '中身と実行権限を同時に変えるパッチ',
        edit: (vendor) => {
          appendToLine(2)(vendor);
          makeExecutable(join(vendor, 'epub.js'));
        },
        check: (vendor) => {
          assert.equal(isExecutable(join(vendor, 'epub.js')), true);
          assert.equal(readFileSync(join(vendor, 'epub.js'), 'utf8'), withLine(2, ' +'));
        },
        tamper: (vendor) => {
          chmodSync(join(vendor, 'epub.js'), 0o644);
        },
      },
    ];
    for (const { title, files, edit, check, tamper } of variations) {
      test(`${title}：当てて、2回目は飛ばし、手が入ったら止まる`, () => {
        const project = createProject(files);
        authorPatches(project, [{ name: '0001-change.patch', edit }]);

        const first = runScript([project.root]);
        assert.equal(first.status, 0, first.stderr);
        assert.deepEqual(appliedNames(first.stdout), ['0001-change.patch']);
        check(project.vendor);

        const second = runScript([project.root]);
        assert.equal(second.status, 0, second.stderr);
        assert.deepEqual(skippedNames(second.stdout), ['0001-change.patch']);
        assert.deepEqual(appliedNames(second.stdout), []);
        check(project.vendor);

        tamper(project.vendor);
        const third = runScript([project.root]);
        assert.equal(third.status, 1);
        assert.match(third.stderr, /どの段階とも一致しません/);
        assert.deepEqual(appliedNames(third.stdout), []);
      });
    }

    test('作業ツリーだけを変える。索引（ステージ）にも、HEAD にも、何も入れない', () => {
      const project = createChainedProject();
      assert.equal(runScript([project.root]).status, 0);
      assert.equal(git(project.vendor, 'diff', '--cached', '--stat'), '');
      assert.equal(git(project.vendor, 'rev-parse', 'HEAD').trim(), project.base);
      assert.equal(git(project.vendor, 'status', '--porcelain'), ' M epub.js\n');
    });

    test('一時ファイルを残さない（成功しても、失敗しても）', () => {
      const scratch = join(tmp, 'scratch');
      mkdirSync(scratch);
      const env = { TMPDIR: scratch };

      const ok = createChainedProject();
      assert.equal(runScript([ok.root], env).status, 0);
      assert.equal(runScript([ok.root], env).status, 0);

      const broken = createChainedProject();
      write(join(broken.vendor, 'epub.js'), 'hand edit\n');
      assert.equal(runScript([broken.root], env).status, 1);

      assert.deepEqual(readdirSync(scratch), []);
    });
  });

  describe('作業ツリーが、どの段階とも一致しないとき', () => {
    const mismatch = /どの段階とも一致しません/;

    test('パッチが触るファイルに、パッチ以外の変更があれば、何も当てずに失敗する', () => {
      const project = createProject();
      authorPatches(project, [{ name: '0001-first.patch', edit: appendToLine(2) }]);
      const edited = withLine(11, ' hand edit');
      write(join(project.vendor, 'epub.js'), edited);

      const result = runScript([project.root]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, mismatch);
      assert.doesNotMatch(result.stdout, /適用しました/);
      assert.equal(readEpub(project), edited);
    });

    test('当て終えたあとに、パッチが触るファイルを手で変えたら、失敗する（手の変更は消さない）', () => {
      const project = createProject();
      authorPatches(project, [{ name: '0001-first.patch', edit: appendToLine(2) }]);
      assert.equal(runScript([project.root]).status, 0);
      const edited = `${readEpub(project)}hand edit\n`;
      write(join(project.vendor, 'epub.js'), edited);

      const result = runScript([project.root]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, mismatch);
      assert.equal(readEpub(project), edited);
    });

    test('当てたあとに、パッチのファイルの中身を変えたら、失敗する', () => {
      const project = createProject();
      authorPatches(project, [{ name: '0001-first.patch', edit: appendToLine(2) }]);
      assert.equal(runScript([project.root]).status, 0);
      // 同じ名前で、別の行を変えるパッチに差し替える。上流の中身は同じなので、そのまま当たる形
      const other = createProject();
      authorPatches(other, [{ name: '0001-first.patch', edit: appendToLine(11) }]);
      write(
        join(project.patches, '0001-first.patch'),
        readFileSync(join(other.patches, '0001-first.patch'), 'utf8'),
      );

      const result = runScript([project.root]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, mismatch);
      assert.equal(readEpub(project), withLine(2, ' +'));
    });

    test('手前のパッチが当たっていないのに、あとのパッチだけ当たっていたら、失敗する', () => {
      const project = createProject();
      authorPatches(project, [
        { name: '0001-first.patch', edit: appendToLine(2) },
        { name: '0002-second.patch', edit: appendToLine(11) },
      ]);
      git(project.vendor, 'apply', join(project.patches, '0002-second.patch'));

      const result = runScript([project.root]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, mismatch);
      assert.doesNotMatch(result.stdout, /適用しました/);
      assert.equal(readEpub(project), withLine(11, ' +'));
    });

    test('パッチが触らないファイルの変更と、未追跡のファイルは、見ない', () => {
      const project = createProject();
      authorPatches(project, [{ name: '0001-first.patch', edit: appendToLine(2) }]);
      write(join(project.vendor, 'lib.js'), 'lib\n');
      git(project.vendor, 'add', 'lib.js');
      git(project.vendor, 'commit', '-q', '-m', 'add lib.js');
      write(join(project.vendor, 'lib.js'), 'hand edit\n');
      write(join(project.vendor, 'notes.txt'), 'memo\n');

      const result = runScript([project.root]);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readEpub(project), withLine(2, ' +'));
      assert.equal(readFileSync(join(project.vendor, 'lib.js'), 'utf8'), 'hand edit\n');
    });

    test('案内：違うファイルと、一番近い段階と、確かめて捨てる方法を示す', () => {
      const project = createProject({ 'lib.js': 'lib\n' });
      authorPatches(project, [
        { name: '0001-first.patch', edit: appendToLine(2) },
        {
          name: '0002-second.patch',
          edit: (vendor) => {
            appendFileSync(join(vendor, 'lib.js'), 'more\n');
          },
        },
      ]);
      assert.equal(runScript([project.root]).status, 0);
      write(join(project.vendor, 'lib.js'), 'hand edit\n');

      const result = runScript([project.root]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, mismatch);
      assert.match(result.stderr, /何も当てていません/);
      // 1つ目の段階でも、2つ目の段階でも、違うのは lib.js だけ。同じなら、先の段階を示す
      assert.match(result.stderr, /パッチ 2 個を当てた状態/);
      assert.match(result.stderr, /^ {2}lib\.js$/m);
      assert.doesNotMatch(result.stderr, /epub\.js/);
      assert.match(result.stderr, /git -C vendor\/foliate-js diff/);
      assert.match(result.stderr, /git -C vendor\/foliate-js checkout -- \./);
      assert.match(result.stderr, /git -C vendor\/foliate-js clean -fd/);
    });

    test('パッチがファイルを足す場所に、同じ名前のフォルダがあれば、git の説明を付けて失敗する（フォルダは消さない）', () => {
      const project = createProject();
      authorPatches(project, [
        {
          name: '0001-add.patch',
          edit: (vendor) => {
            write(join(vendor, 'added.js'), 'added\n');
          },
        },
      ]);
      // git が記録するのはファイルだけなので、フォルダは「そのパスにファイルが無い」のと同じ。
      // 何も当てていない状態と一致するので、パッチを当てようとして、git が、場所がふさがっていると知らせる
      mkdirSync(join(project.vendor, 'added.js'));
      write(join(project.vendor, 'added.js', 'inside.js'), 'mine\n');

      const result = runScript([project.root]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /パッチ 0001-add\.patch が、vendor\/foliate-js に当たりません/);
      assert.match(result.stderr, /added\.js/);
      assert.doesNotMatch(result.stderr, /どの段階とも一致しません/);
      assert.equal(readFileSync(join(project.vendor, 'added.js', 'inside.js'), 'utf8'), 'mine\n');
    });

    test('パッチが足したファイルを、同じ名前のフォルダに替えると、当て済みの状態と違うので、止まる', () => {
      const project = createProject();
      authorPatches(project, [
        {
          name: '0001-add.patch',
          edit: (vendor) => {
            write(join(vendor, 'added.js'), 'added\n');
          },
        },
        { name: '0002-edit.patch', edit: appendToLine(2) },
      ]);
      assert.equal(runScript([project.root]).status, 0);
      rmSync(join(project.vendor, 'added.js'));
      mkdirSync(join(project.vendor, 'added.js'));

      // added.js は、フォルダ（ファイルが無い）なので、1つ目も当たっていない状態と同じ。ところが epub.js には、
      // 2つ目のパッチの変更が残っている。どの段階とも一致しない
      const result = runScript([project.root]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /どの段階とも一致しません/);
      assert.doesNotMatch(result.stdout, /適用しました/);
    });

    test('パスを読めないとき（リンクの輪）は、何も無いことにせず、そのまま失敗する', () => {
      const project = createProject({ 'lib/a.js': 'a\n' });
      authorPatches(project, [
        {
          name: '0001-edit.patch',
          edit: (vendor) => {
            appendFileSync(join(vendor, 'lib', 'a.js'), 'x\n');
          },
        },
      ]);
      // lib を、自分自身を指すリンクにする。lib/a.js を読むと、「無い」（ENOENT）でも「親がファイル」（ENOTDIR）でもなく、
      // ELOOP になる。読めなかったものを、無いことにしてはいけない（無いと見て、パッチを当て直してしまう）
      rmSync(join(project.vendor, 'lib'), { recursive: true });
      symlinkSync('lib', join(project.vendor, 'lib'));

      const result = runScript([project.root]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /ELOOP/);
      assert.doesNotMatch(result.stdout, /適用しました/);
    });

    test('案内：違うファイルは、名前の順に、1つずつ示す', () => {
      const project = createProject({ 'lib/a.js': 'a\n', 'lib/b.js': 'b\n' });
      authorPatches(project, [
        {
          name: '0001-first.patch',
          edit: (vendor) => {
            appendFileSync(join(vendor, 'lib', 'b.js'), 'x\n');
          },
        },
        {
          name: '0002-second.patch',
          edit: (vendor) => {
            appendFileSync(join(vendor, 'lib', 'a.js'), 'x\n');
          },
        },
      ]);
      assert.equal(runScript([project.root]).status, 0);
      write(join(project.vendor, 'lib', 'a.js'), 'hand edit\n');
      write(join(project.vendor, 'lib', 'b.js'), 'hand edit\n');

      const result = runScript([project.root]);
      assert.equal(result.status, 1);
      assert.deepEqual(
        result.stderr.split('\n').filter((line) => line.startsWith('  lib/')),
        ['  lib/a.js', '  lib/b.js'],
      );
    });

    test('案内：何も当てていない状態が一番近いなら、そう言う', () => {
      const project = createProject({ 'lib.js': 'lib\n' });
      authorPatches(project, [
        {
          name: '0001-first.patch',
          edit: (vendor) => {
            appendToLine(2)(vendor);
            appendFileSync(join(vendor, 'lib.js'), 'more\n');
          },
        },
      ]);
      // epub.js だけ手で変える。何も当てていない状態とは epub.js だけが違い、当てた状態とは、lib.js も違う
      write(join(project.vendor, 'epub.js'), withLine(11, ' hand edit'));

      const result = runScript([project.root]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /何も当てていない状態/);
      assert.match(result.stderr, /^ {2}epub\.js$/m);
      assert.doesNotMatch(result.stderr, /lib\.js/);
    });

    // docs/10 §6.3 の手順。捨ててから動かし直せば、また当たる
    test('checkout -- . で捨てたあとは、また全部当てる', () => {
      const project = createProject();
      const names = ['0001-a.patch', '0002-b.patch'];
      authorPatches(
        project,
        names.map((name) => ({ name, edit: appendToLine(2) })),
      );
      assert.equal(runScript([project.root]).status, 0);
      git(project.vendor, 'checkout', '--', '.');
      assert.equal(readEpub(project), ORIGINAL);

      const result = runScript([project.root]);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(
        [...result.stdout.matchAll(/適用しました：(\S+\.patch)/g)].map((match) => match[1]),
        names,
      );
      assert.equal(readEpub(project), withLine(2, ' + +'));
    });

    // checkout -- . は、追跡しているファイルの変更しか戻さない。パッチが足した新しいファイルは残るので、
    // 手前の状態（何も当てていない）とも、当てた状態とも一致せず、止まる。clean -fd も実行すれば、また当たる
    test('新しいファイルを足すパッチは、checkout -- . だけでは捨てきれない。clean -fd も実行すれば、また当たる', () => {
      const project = createProject();
      authorPatches(project, [
        {
          name: '0001-change.patch',
          edit: (vendor) => {
            appendToLine(2)(vendor);
            write(join(vendor, 'added.js'), 'added\n');
          },
        },
      ]);
      assert.equal(runScript([project.root]).status, 0);
      git(project.vendor, 'checkout', '--', '.');

      const refused = runScript([project.root]);
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, /どの段階とも一致しません/);
      assert.match(refused.stderr, /clean -fd/);

      git(project.vendor, 'clean', '-fdq');
      const result = runScript([project.root]);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /適用しました：0001-change\.patch/);
      assert.equal(readFileSync(join(project.vendor, 'added.js'), 'utf8'), 'added\n');
      assert.equal(readEpub(project), withLine(2, ' +'));
    });
  });

  describe('適用できないとき', () => {
    /** 0001 は当たり、0002 は当たらず（上流が同じ行を変えた）、0003 は未着手 */
    function createBrokenProject(): Project {
      const project = createProject();
      authorPatches(project, [
        { name: '0001-first.patch', edit: appendToLine(2) },
        { name: '0002-second.patch', edit: appendToLine(6) },
        { name: '0003-third.patch', edit: appendToLine(11) },
      ]);
      // 上流（固定したコミット）が、パッチ2の変える行を変えた。サブモジュールのコミットを上げた状態
      const path = join(project.vendor, 'epub.js');
      writeFileSync(path, readFileSync(path, 'utf8').replace('line 6\n', 'line 6 changed\n'));
      git(project.vendor, 'commit', '-q', '-a', '-m', 'upstream changed line 6');
      return project;
    }

    test('当たらないパッチは、名前を示して失敗する。手前は適用済みのまま、あとには触れない', () => {
      const project = createBrokenProject();
      const result = runScript([project.root]);

      assert.equal(result.status, 1);
      assert.match(result.stderr, /0002-second\.patch/);
      assert.match(result.stdout, /適用しました：0001-first\.patch/);
      assert.doesNotMatch(result.stdout + result.stderr, /0003-third\.patch/);
      const content = readEpub(project);
      assert.match(content, /^line 2 \+$/m);
      assert.match(content, /^line 6 changed$/m);
      assert.doesNotMatch(content, /^line 11 \+$/m);
    });

    test('失敗しても、何も消さない（.rej を作らず、vendor の未追跡ファイルは残る）', () => {
      const project = createBrokenProject();
      write(join(project.vendor, 'notes.txt'), '手元のメモ\n');
      const result = runScript([project.root]);

      assert.equal(result.status, 1);
      assert.equal(readFileSync(join(project.vendor, 'notes.txt'), 'utf8'), '手元のメモ\n');
      assert.deepEqual(
        readdirSync(project.vendor)
          .filter((name) => name !== '.git')
          .sort(),
        ['epub.js', 'notes.txt'],
      );
    });

    test('当たらないパッチの失敗は、何度動かしても同じ（直すまで進まない）', () => {
      const project = createBrokenProject();
      assert.equal(runScript([project.root]).status, 1);
      const second = runScript([project.root]);
      assert.equal(second.status, 1);
      assert.match(second.stdout, /適用済み.*0001-first\.patch/);
      assert.match(second.stderr, /0002-second\.patch/);
    });

    // 当たらないパッチ（0002）は、段階の一覧を、そこで打ち切る。そのあとの0003を手で当てても、0002を飛ばして
    // 「0003まで当て済み」とは見なさない
    test('当たらないパッチのあとのパッチだけを手で当てても、当て済みとは見なさない', () => {
      const project = createBrokenProject();
      assert.equal(runScript([project.root]).status, 1);
      git(project.vendor, 'apply', join(project.patches, '0003-third.patch'));

      const result = runScript([project.root]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /どの段階とも一致しません/);
      assert.doesNotMatch(result.stdout, /適用しました/);
    });

    test('サブモジュールにコミットが無ければ、git の失敗を示して失敗する', () => {
      const dir = createRoot();
      const vendor = join(dir, 'vendor', 'foliate-js');
      mkdirSync(vendor, { recursive: true });
      git(vendor, 'init', '-q', '--initial-branch=main');
      write(
        join(dir, 'patches', 'foliate-js', '0001-first.patch'),
        `${RECORD}diff --git a/x b/x\n`,
      );

      const result = runScript([dir]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /git read-tree HEAD に失敗しました/);
    });

    test('git を起動できなければ、そう言って失敗する', () => {
      const project = createProject();
      authorPatches(project, [{ name: '0001-first.patch', edit: appendToLine(2) }]);
      const nowhere = join(tmp, 'empty-path');
      mkdirSync(nowhere);

      const result = runScript([project.root], { PATH: nowhere });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /git を実行できません/);
      assert.equal(readEpub(project), ORIGINAL);
    });
  });

  describe('パッチの記録（理由と試験。詳細設計§3.3）', () => {
    const missing: readonly {
      readonly title: string;
      readonly record: string;
      readonly message: RegExp;
    }[] = [
      {
        title: '「理由:」の行が無い',
        record: '試験: tests/engine/dummy.spec.ts\n',
        message: /「理由:」の行がありません/,
      },
      {
        title: '「理由:」が空',
        record: '理由:   \n試験: tests/engine/dummy.spec.ts\n',
        message: /「理由:」が空/,
      },
      {
        title: '「試験:」の行が無い',
        record: '理由: テスト\n',
        message: /「試験:」の行がありません/,
      },
      { title: '「試験:」が空', record: '理由: テスト\n試験:\n', message: /「試験:」が空/ },
      {
        title: '「試験:」のファイルが無い',
        record: '理由: テスト\n試験: tests/engine/nothing.spec.ts\n',
        message: /tests\/engine\/nothing\.spec\.ts/,
      },
      {
        title: '「試験:」がフォルダ',
        record: '理由: テスト\n試験: tests/engine\n',
        message: /tests\/engine が見つかりません/,
      },
      {
        title: '「試験:」がリポジトリの外を指す',
        record: '理由: テスト\n試験: ../outside.spec.ts\n',
        message: /リポジトリの外/,
      },
      { title: '記録が全く無い', record: '', message: /「理由:」の行がありません/ },
    ];
    for (const { title, record, message } of missing) {
      test(`${title}パッチがあれば、何も適用せずに失敗する（ほかの正しいパッチも当てない）`, () => {
        const project = createProject();
        // 「リポジトリの外」の試験が、ファイルとしては実在するようにしておく
        write(join(project.root, '..', 'outside.spec.ts'), '');
        authorPatches(project, [
          { name: '0001-good.patch', edit: appendToLine(2) },
          { name: '0002-bad.patch', edit: appendToLine(11), record },
        ]);

        const result = runScript([project.root]);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /0002-bad\.patch/);
        assert.match(result.stderr, message);
        assert.doesNotMatch(result.stderr, /0001-good\.patch/);
        assert.equal(readEpub(project), ORIGINAL);
        assert.equal(result.stdout, '');
      });
    }

    test('不備は、まとめて示す（1つ直すたびに、次の不備が出る、ということにしない）', () => {
      const project = createProject();
      authorPatches(project, [
        { name: '0001-a.patch', edit: appendToLine(2), record: '理由: テスト\n' },
        {
          name: '0002-b.patch',
          edit: appendToLine(6),
          record: '試験: tests/engine/dummy.spec.ts\n',
        },
      ]);
      const result = runScript([project.root]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /0001-a\.patch/);
      assert.match(result.stderr, /0002-b\.patch/);
    });

    test('パッチの先頭にない記録（差分のあとに書いた行）は、記録として数えない', () => {
      const project = createProject();
      authorPatches(project, [{ name: '0001-first.patch', edit: appendToLine(2), record: '' }]);
      appendFileSync(join(project.patches, '0001-first.patch'), `\n${RECORD}`);

      const result = runScript([project.root]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /0001-first\.patch/);
      assert.equal(readEpub(project), ORIGINAL);
    });

    test('「試験:」は複数書ける。すべて実在すれば適用し、1つでも無ければ失敗する', () => {
      const project = createProject();
      write(join(project.root, 'tests', 'engine', 'other.spec.ts'), '');
      authorPatches(project, [
        {
          name: '0001-first.patch',
          edit: appendToLine(2),
          record:
            '理由: テスト\n試験: tests/engine/dummy.spec.ts\n試験: tests/engine/other.spec.ts\n',
        },
      ]);
      assert.equal(runScript([project.root]).status, 0);

      const broken = createProject();
      authorPatches(broken, [
        {
          name: '0001-first.patch',
          edit: appendToLine(2),
          record:
            '理由: テスト\n試験: tests/engine/dummy.spec.ts\n試験: tests/engine/missing.spec.ts\n',
        },
      ]);
      const result = runScript([broken.root]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /tests\/engine\/missing\.spec\.ts/);
    });
  });

  describe('パッチの名前（NNNN-<名前>.patch）', () => {
    const bad = [
      'fix.patch',
      '1-fix.patch',
      '001-fix.patch',
      '00001-fix.patch',
      '0001_fix.patch',
      '0001-Fix.patch',
      '0001-fix_it.patch',
      '0001-.patch',
      '0001--fix.patch',
      '0001-fix-.patch',
      '0001-fix.patch.patch',
      '0001.patch',
    ];
    for (const name of bad) {
      test(`${name} は、何も適用せずに失敗する`, () => {
        const project = createProject();
        // 良いパッチの番号を、悪い名前の数字とずらす。そろえると、番号の重複の指摘に隠れて、名前の不備を見逃す
        authorPatches(project, [
          { name: '0007-good.patch', edit: appendToLine(2) },
          { name, edit: appendToLine(11) },
        ]);
        const result = runScript([project.root]);
        assert.equal(result.status, 1);
        assert.match(result.stderr, new RegExp(name.replaceAll('.', '\\.')));
        assert.equal(readEpub(project), ORIGINAL);
      });
    }

    test('番号が重複していたら、何も適用せずに失敗する（適用の順が決まらない）', () => {
      const project = createProject();
      authorPatches(project, [
        { name: '0001-a.patch', edit: appendToLine(2) },
        { name: '0001-b.patch', edit: appendToLine(11) },
      ]);
      const result = runScript([project.root]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /0001-a\.patch/);
      assert.match(result.stderr, /0001-b\.patch/);
      assert.match(result.stderr, /重複/);
      assert.equal(readEpub(project), ORIGINAL);
    });

    test('名前が不正なパッチが2つあっても、番号の重複とは言わない', () => {
      const project = createProject();
      authorPatches(project, [
        { name: 'fix.patch', edit: appendToLine(2) },
        { name: 'other.patch', edit: appendToLine(11) },
      ]);
      const result = runScript([project.root]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /fix\.patch/);
      assert.match(result.stderr, /other\.patch/);
      assert.doesNotMatch(result.stderr, /重複/);
    });

    test('ハイフンで区切った数字と小文字は使える', () => {
      const project = createProject();
      authorPatches(project, [{ name: '0042-vertical-scroll-2.patch', edit: appendToLine(2) }]);
      assert.equal(runScript([project.root]).status, 0);
    });
  });

  describe('サブモジュールが空のとき', () => {
    const hint = /git submodule update --init --recursive/;

    test('パッチがあるのに vendor/foliate-js が空なら、取得のコマンドを案内して失敗する', () => {
      const dir = createRoot();
      mkdirSync(join(dir, 'vendor', 'foliate-js'), { recursive: true });
      write(join(dir, 'patches', 'foliate-js', '0001-first.patch'), RECORD);
      const result = runScript([dir]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, hint);
    });

    test('vendor/foliate-js が無くても、同じ', () => {
      const dir = createRoot();
      write(join(dir, 'patches', 'foliate-js', '0001-first.patch'), RECORD);
      const result = runScript([dir]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, hint);
    });

    // 取得していないサブモジュールの空のフォルダは、親のリポジトリの中にある。そこで git apply を動かすと、
    // 親のリポジトリのファイルに当たってしまうかもしれない。サブモジュール自身のリポジトリが無ければ、何もしない
    test('空のフォルダが、別のリポジトリの中にあるとき、そのリポジトリのファイルに当てない', () => {
      const project = createProject();
      authorPatches(project, [{ name: '0001-first.patch', edit: appendToLine(2) }]);
      rmSync(project.vendor, { recursive: true, force: true });
      mkdirSync(project.vendor, { recursive: true });
      write(join(project.root, 'epub.js'), ORIGINAL);
      git(project.root, 'init', '-q', '--initial-branch=main');
      git(project.root, 'add', 'epub.js');
      git(project.root, 'commit', '-q', '-m', 'parent');

      const result = runScript([project.root]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, hint);
      assert.equal(readFileSync(join(project.root, 'epub.js'), 'utf8'), ORIGINAL);
    });
  });

  describe('sortedPatchNames', () => {
    test('.patch だけを、名前の順に並べる（読み出した順に頼らない）', () => {
      assert.deepEqual(
        sortedPatchNames(['0010-b.patch', '0002-a.patch', 'README.md', '.gitkeep', '0001-z.patch']),
        ['0001-z.patch', '0002-a.patch', '0010-b.patch'],
      );
    });
  });

  describe('parseRawChanges', () => {
    const zero = '0'.repeat(40);
    const idA = 'a'.repeat(40);
    const idB = 'b'.repeat(40);

    test('追加・変更・削除・種類の変更を、名前ごとの、前と後の状態にする', () => {
      const output = [
        `:000000 100644 ${zero} ${idA} A`,
        'added.js',
        `:100644 100755 ${idA} ${idB} M`,
        'lib/日本語 の名前.js',
        `:100755 000000 ${idB} ${zero} D`,
        'removed.sh',
        `:100644 120000 ${idA} ${idB} T`,
        'link.js',
        '',
      ].join('\0');

      assert.deepEqual(
        [...parseRawChanges(output)],
        [
          ['added.js', { before: undefined, after: { mode: '100644', id: idA } }],
          [
            'lib/日本語 の名前.js',
            { before: { mode: '100644', id: idA }, after: { mode: '100755', id: idB } },
          ],
          ['removed.sh', { before: { mode: '100755', id: idB }, after: undefined }],
          ['link.js', { before: { mode: '100644', id: idA }, after: { mode: '120000', id: idB } }],
        ],
      );
    });

    test('違いが無ければ（出力が空なら）、空', () => {
      assert.deepEqual([...parseRawChanges('')], []);
    });

    const malformed: readonly (readonly [string, string])[] = [
      ['終わりの NUL が無い', `:100644 100644 ${idA} ${idB} M\0epub.js`],
      ['名前が足りない', `:100644 100644 ${idA} ${idB} M\0`],
      ['名前が空', `:100644 100644 ${idA} ${idB} M\0\0`],
      ['先頭が : でない', `100644 100644 ${idA} ${idB} M\0epub.js\0`],
      ['種別が無い', `:100644 100644 ${idA} ${idB}\0epub.js\0`],
      ['id が16進でない', `:100644 100644 xyz ${idB} M\0epub.js\0`],
      ['mode が6桁でない', `:100644 10064 ${idA} ${idB} M\0epub.js\0`],
      ['終わりに余計なものがある', `:100644 100644 ${idA} ${idB} M\0epub.js\0garbage`],
      ['先頭に余計な文字がある', `junk:100644 100644 ${idA} ${idB} M\0epub.js\0`],
      ['種別のあとに余計な文字がある', `:100644 100644 ${idA} ${idB} Mxyz\0epub.js\0`],
      [
        '名前の変更（R100）は、想定していない',
        `:100644 100644 ${idA} ${idA} R100\0old.js\0new.js\0`,
      ],
    ];
    for (const [title, output] of malformed) {
      test(`読めない出力は、黙って捨てずに例外にする：${title}`, () => {
        assert.throws(() => parseRawChanges(output), /git diff-index の出力を読めません/);
      });
    }
  });

  describe('引数', () => {
    test('ルートを省略したときは、このリポジトリのルートを使う', () => {
      assert.equal(defaultRoot(), resolve(repoRoot));
    });

    test('引数が2つ以上なら、失敗する', () => {
      const result = runScript([createRoot(), createRoot()]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /エラー/);
    });

    test('知らないオプションなら、失敗する', () => {
      const result = runScript(['--nope']);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /エラー/);
    });
  });

  describe('package.json の配線（開発とビルドの前に、自動で動く）', () => {
    const { scripts } = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
      readonly scripts: Readonly<Record<string, string>>;
    };

    test('patches:apply が、このスクリプトを動かす', () => {
      assert.equal(scripts['patches:apply'], 'node scripts/apply-foliate-patches.ts');
    });

    const guarded = [
      ['dev', 'electron-vite dev'],
      ['dev:web', 'vite --config vite.web.config.ts'],
      ['build', 'electron-vite build'],
      ['build:e2e', 'electron-vite build --mode e2e'],
    ] as const;
    for (const [name, command] of guarded) {
      test(`${name} は、patches:apply のあとに ${command} を動かす`, () => {
        assert.equal(scripts[name], `pnpm patches:apply && ${command}`);
      });
    }
  });
});
