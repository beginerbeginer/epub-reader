import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { defaultRoot, sortedPatchNames } from './apply-foliate-patches.ts';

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

  function runScript(args: readonly string[], extraEnv: NodeJS.ProcessEnv = {}) {
    return spawnSync(process.execPath, [scriptPath, ...args], {
      env: { ...gitEnv, ...extraEnv },
      encoding: 'utf8',
    });
  }

  function write(path: string, content: string): void {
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

  /** ルートに、中身のある vendor/foliate-js（git リポジトリ。サブモジュールの代わり）を置く */
  function createProject(): Project {
    const dir = createRoot();
    const vendor = join(dir, 'vendor', 'foliate-js');
    write(join(vendor, 'epub.js'), ORIGINAL);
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
      const diff = git(project.vendor, 'diff', '--cached');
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

  describe('適用できないとき', () => {
    /** 0001 は当たり、0002 は当たらず（上流が同じ行を変えた）、0003 は未着手 */
    function createBrokenProject(): Project {
      const project = createProject();
      authorPatches(project, [
        { name: '0001-first.patch', edit: appendToLine(2) },
        { name: '0002-second.patch', edit: appendToLine(6) },
        { name: '0003-third.patch', edit: appendToLine(11) },
      ]);
      const path = join(project.vendor, 'epub.js');
      writeFileSync(path, readFileSync(path, 'utf8').replace('line 6\n', 'line 6 changed\n'));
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
    ] as const;
    for (const [name, command] of guarded) {
      test(`${name} は、patches:apply のあとに ${command} を動かす`, () => {
        assert.equal(scripts[name], `pnpm patches:apply && ${command}`);
      });
    }
  });
});
