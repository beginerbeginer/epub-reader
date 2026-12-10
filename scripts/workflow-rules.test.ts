import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { checkWorkflow } from './workflow-rules.ts';

// 実行：node --test "scripts/*.test.ts"（pnpm test:scripts）。
// 約束の一覧は docs/10-setup-build.md §5.1（W-01〜W-08）。ここでは、守っている見本は違反なし、
// 破った見本はその約束だけが違反になることを確かめ、最後に実際のワークフローへ当てる。
const root = fileURLToPath(new URL('..', import.meta.url));
const workflowDir = `${root}.github/workflows/`;

const sha = '3d3c42e5aac5ba805825da76410c181273ba90b1';
const scripts = new Set(['typecheck', 'lint', 'test:unit', 'test:vrt']);

// すべての約束を守っている最小のワークフロー。見本は、ここの一部だけを書き換えて作る
const good = `name: CI
on:
  pull_request:
permissions:
  contents: read
jobs:
  linux:
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@${sha} # v7.0.1
      - uses: pnpm/action-setup@${sha} # v6.1.1
      - uses: actions/setup-node@${sha} # v7.2.0
        with:
          node-version-file: .node-version
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm typecheck
`;

function replaced(from: string, to: string): string {
  assert.ok(good.includes(from), `見本の元に「${from}」が無い`);
  return good.replace(from, to);
}

function rulesOf(text: string, names: ReadonlySet<string> = scripts): string[] {
  return checkWorkflow('sample.yml', text, names).map((v) => v.rule);
}

describe('守っているワークフロー', () => {
  test('すべての約束を守る見本は、違反が0件', () => {
    assert.deepEqual(rulesOf(good), []);
  });

  test('YAML として読めないときは、例外にせず違反として返す', () => {
    assert.deepEqual(rulesOf('jobs: [unclosed'), ['YAML']);
  });
});

describe('W-01 runs-on は版つきの名前', () => {
  for (const name of ['ubuntu-latest', 'macos-latest', 'windows-latest']) {
    test(`${name} は違反`, () => {
      assert.deepEqual(rulesOf(replaced('ubuntu-24.04', name)), ['W-01']);
    });
  }

  for (const name of ['ubuntu-24.04', 'ubuntu-24.04-arm', 'macos-26', 'macos-15']) {
    test(`${name} は守っている`, () => {
      assert.deepEqual(rulesOf(replaced('ubuntu-24.04', name)), []);
    });
  }

  test('式（matrix など）は、中身を検査できないので違反', () => {
    assert.deepEqual(rulesOf(replaced('ubuntu-24.04', '${{ matrix.os }}')), ['W-01']);
  });

  test('ラベルの配列（self-hosted など）は違反', () => {
    assert.deepEqual(rulesOf(replaced('ubuntu-24.04', '[self-hosted, macOS]')), ['W-01']);
  });

  test('runs-on が無いジョブは違反（理由に「無い」と出る）', () => {
    const violations = checkWorkflow(
      'sample.yml',
      replaced('    runs-on: ubuntu-24.04\n', ''),
      scripts,
    );
    assert.deepEqual(
      violations.map((v) => v.rule),
      ['W-01'],
    );
    assert.match(violations[0]?.message ?? '', /runs-on が無い/);
  });
});

describe('W-08 macOS は Apple Silicon の標準ランナー', () => {
  // -intel は Intel、-large は Intel の大きなランナー、-xlarge は有料の大きなランナー。macos-13 以前は Intel
  for (const name of [
    'macos-26-intel',
    'macos-15-intel',
    'macos-15-large',
    'macos-26-xlarge',
    'macos-13',
  ]) {
    test(`${name} は違反`, () => {
      assert.deepEqual(rulesOf(replaced('ubuntu-24.04', name)), ['W-08']);
    });
  }

  for (const name of ['macos-26', 'macos-15']) {
    test(`${name} は守っている`, () => {
      assert.deepEqual(rulesOf(replaced('ubuntu-24.04', name)), []);
    });
  }

  test('macos-latest は、W-01 で止まり、W-08 は重ねて出さない', () => {
    assert.deepEqual(rulesOf(replaced('ubuntu-24.04', 'macos-latest')), ['W-01']);
  });
});

describe('W-02 uses はコミットのSHAで固定し、版をコメントに書く', () => {
  test('タグ（@v7）での指定は違反', () => {
    assert.deepEqual(rulesOf(replaced(`actions/checkout@${sha} # v7.0.1`, 'actions/checkout@v7')), [
      'W-02',
    ]);
  });

  test('短いSHAは違反', () => {
    const short = sha.slice(0, 7);
    assert.deepEqual(
      rulesOf(replaced(`actions/checkout@${sha} # v7.0.1`, `actions/checkout@${short} # v7.0.1`)),
      ['W-02'],
    );
  });

  test('版のコメントが無いと違反', () => {
    assert.deepEqual(
      rulesOf(replaced(`actions/checkout@${sha} # v7.0.1`, `actions/checkout@${sha}`)),
      ['W-02'],
    );
  });

  test('コメントが版（vX.Y.Z）でないと違反', () => {
    assert.deepEqual(
      rulesOf(replaced(`actions/checkout@${sha} # v7.0.1`, `actions/checkout@${sha} # latest`)),
      ['W-02'],
    );
  });

  test('docker:// での指定は違反', () => {
    const text = replaced(
      `      - uses: actions/checkout@${sha} # v7.0.1\n`,
      '      - uses: docker://alpine:3\n',
    );
    assert.deepEqual(rulesOf(text), ['W-02']);
  });

  test('ローカルのアクション（./）は対象外', () => {
    const text = replaced(
      `      - uses: actions/checkout@${sha} # v7.0.1\n`,
      '      - uses: ./.github/actions/setup\n',
    );
    assert.deepEqual(rulesOf(text), []);
  });

  test('再利用するワークフロー（ジョブの uses）も、SHAで固定していないと違反', () => {
    const text = `${good}  call:
    uses: someone/repo/.github/workflows/ci.yml@v1
`;
    assert.deepEqual(rulesOf(text), ['W-02']);
  });
});

describe('W-03 権限は最小', () => {
  test('最上位の permissions が無いと違反', () => {
    assert.deepEqual(rulesOf(replaced('permissions:\n  contents: read\n', '')), ['W-03']);
  });

  test('最上位が write-all だと違反', () => {
    assert.deepEqual(
      rulesOf(replaced('permissions:\n  contents: read\n', 'permissions: write-all\n')),
      ['W-03'],
    );
  });

  test('最上位に contents: write があると違反', () => {
    assert.deepEqual(rulesOf(replaced('contents: read', 'contents: write')), ['W-03']);
  });

  test('最上位に contents: read 以外の権限があると違反', () => {
    assert.deepEqual(rulesOf(replaced('contents: read', 'contents: read\n  issues: read')), [
      'W-03',
    ]);
  });

  test('最上位が空（権限なし）でも、contents: read だけという約束からは外れるので違反', () => {
    assert.deepEqual(rulesOf(replaced('permissions:\n  contents: read\n', 'permissions: {}\n')), [
      'W-03',
    ]);
  });

  test('書き込みが要るジョブが、そのジョブにだけ必要な権限を書くのは守っている', () => {
    const text = replaced(
      '    timeout-minutes: 10\n',
      '    timeout-minutes: 10\n    permissions:\n      contents: write\n      pull-requests: write\n',
    );
    assert.deepEqual(rulesOf(text), []);
  });

  test('ジョブの permissions が write-all だと違反', () => {
    const text = replaced(
      '    timeout-minutes: 10\n',
      '    timeout-minutes: 10\n    permissions: write-all\n',
    );
    assert.deepEqual(rulesOf(text), ['W-03']);
  });
});

describe('W-04 pull_request_target を使わない', () => {
  test('マップの形で書くと違反', () => {
    assert.deepEqual(rulesOf(replaced('  pull_request:\n', '  pull_request_target:\n')), ['W-04']);
  });

  test('配列の形で書くと違反', () => {
    assert.deepEqual(
      rulesOf(replaced('on:\n  pull_request:\n', 'on: [push, pull_request_target]\n')),
      ['W-04'],
    );
  });

  test('文字列の形で書くと違反', () => {
    assert.deepEqual(rulesOf(replaced('on:\n  pull_request:\n', 'on: pull_request_target\n')), [
      'W-04',
    ]);
  });
});

describe('W-05 呼ぶ pnpm のスクリプトは package.json にある', () => {
  test('無いスクリプトを呼ぶと違反', () => {
    assert.deepEqual(rulesOf(replaced('pnpm typecheck', 'pnpm build')), ['W-05']);
  });

  test('pnpm run <名前> の形でも、無ければ違反', () => {
    assert.deepEqual(rulesOf(replaced('pnpm typecheck', 'pnpm run build')), ['W-05']);
  });

  test('pnpm run <名前> は、あれば守っている', () => {
    assert.deepEqual(rulesOf(replaced('pnpm typecheck', 'pnpm run typecheck')), []);
  });

  test('pnpm install と pnpm exec は、スクリプトでなくても守っている', () => {
    const text = replaced('pnpm typecheck', 'pnpm exec playwright install chromium');
    assert.deepEqual(rulesOf(text), []);
  });

  test('引数つき（test:vrt --update-snapshots）でも、スクリプト名で判定する', () => {
    assert.deepEqual(rulesOf(replaced('pnpm typecheck', 'pnpm test:vrt --update-snapshots')), []);
  });

  test('複数行・&& でつないだ中に無いスクリプトがあると違反', () => {
    const text = replaced(
      '      - run: pnpm typecheck\n',
      '      - run: |\n          pnpm lint\n          pnpm typecheck && pnpm build\n',
    );
    assert.deepEqual(rulesOf(text), ['W-05']);
  });

  test('pnpm 以外のコマンドは対象外', () => {
    assert.deepEqual(rulesOf(replaced('pnpm typecheck', 'node --version')), []);
  });
});

describe('W-06 すべてのジョブに timeout-minutes', () => {
  test('無いと違反', () => {
    assert.deepEqual(rulesOf(replaced('    timeout-minutes: 10\n', '')), ['W-06']);
  });
});

describe('W-07 Node.js と pnpm の版は置き場所から読む', () => {
  test('setup-node に node-version を直書きすると違反', () => {
    const text = replaced('node-version-file: .node-version', 'node-version: 26');
    assert.deepEqual(rulesOf(text), ['W-07']);
  });

  test('setup-node の node-version-file が .node-version 以外だと違反', () => {
    const text = replaced('node-version-file: .node-version', 'node-version-file: package.json');
    assert.deepEqual(rulesOf(text), ['W-07']);
  });

  test('node-version と node-version-file の両方を書くと違反（node-version が優先され、.node-version が効かなくなる）', () => {
    const text = replaced(
      'node-version-file: .node-version',
      'node-version-file: .node-version\n          node-version: 20',
    );
    assert.deepEqual(rulesOf(text), ['W-07']);
  });

  test('setup-node に版の指定が何も無いと違反', () => {
    const text = replaced('          node-version-file: .node-version\n', '');
    assert.deepEqual(rulesOf(text), ['W-07']);
  });

  test('pnpm/action-setup に version を直書きすると違反', () => {
    const text = replaced(
      `      - uses: pnpm/action-setup@${sha} # v6.1.1\n`,
      `      - uses: pnpm/action-setup@${sha} # v6.1.1\n        with:\n          version: 12\n`,
    );
    assert.deepEqual(rulesOf(text), ['W-07']);
  });
});

describe('実際のワークフロー', () => {
  const files = readdirSync(workflowDir).filter((f) => f.endsWith('.yml'));
  const pkg: unknown = JSON.parse(readFileSync(`${root}package.json`, 'utf-8'));
  const names = new Set(
    typeof pkg === 'object' &&
      pkg !== null &&
      'scripts' in pkg &&
      typeof pkg.scripts === 'object' &&
      pkg.scripts !== null
      ? Object.keys(pkg.scripts)
      : [],
  );

  test('ci.yml がある', () => {
    assert.ok(files.includes('ci.yml'), `見つかったのは ${files.join(', ')}`);
  });

  for (const file of files) {
    test(`${file} は、すべての約束を守っている`, () => {
      const text = readFileSync(`${workflowDir}${file}`, 'utf-8');
      assert.deepEqual(checkWorkflow(file, text, names), []);
    });
  }
});

describe('ci.yml の内容（docs/10 §5）', () => {
  const doc: unknown = parse(readFileSync(`${workflowDir}ci.yml`, 'utf-8'));
  const record = doc as Record<string, unknown>;

  test('pull_request と main への push で動く', () => {
    const on = record.on as Record<string, unknown>;
    assert.ok('pull_request' in on, 'pull_request で動かない');
    assert.deepEqual((on.push as { branches: string[] }).branches, ['main']);
  });

  test('linux ジョブは、型検査・lint・各層の試験を実行する', () => {
    const jobs = record.jobs as Record<string, { steps: { run?: string }[] }>;
    const commands = (jobs.linux?.steps ?? []).map((s) => s.run).filter((r) => r !== undefined);
    for (const expected of [
      'pnpm install --frozen-lockfile',
      'pnpm typecheck',
      'pnpm lint',
      'pnpm test:scripts',
      'pnpm test:unit',
      'pnpm test:main',
    ]) {
      assert.ok(commands.includes(expected), `${expected} を実行していない`);
    }
  });

  describe('macos ジョブ（T1：案A、GitHub の macOS 実行環境）', () => {
    const jobs = record.jobs as Record<
      string,
      { 'runs-on'?: string; steps: Record<string, unknown>[] }
    >;
    const macos = jobs.macos;
    const steps = macos?.steps ?? [];
    const runs = steps.map((s) => s.run).filter((r): r is string => typeof r === 'string');
    const usesOf = (name: string) => steps.filter((s) => String(s.uses).startsWith(`${name}@`));
    const withOf = (step: Record<string, unknown>) =>
      (step.with ?? {}) as Record<string, string | undefined>;

    // 基準画像は、この環境で作り、この環境で比べる（テスト計画書§5.1）。版が変わったら、基準画像を作り直す
    // 専用のPRが要る（§5.2 の4）ので、ラベルを変えるときは、この試験も一緒に直すことになる
    test('Apple Silicon の macos-26 で動く', () => {
      assert.equal(macos?.['runs-on'], 'macos-26');
    });

    test('ブラウザと Electron を用意してから、UI・画像比較・エンジン契約・ビルド・E2E の順に実行する', () => {
      const wanted = [
        'pnpm install --frozen-lockfile',
        'pnpm exec playwright install chromium',
        'pnpm exec install-electron',
        'pnpm test:ui',
        'pnpm test:vrt',
        'pnpm test:engine',
        'pnpm build:e2e',
        'pnpm test:e2e',
      ];
      const positions = wanted.map((command) => runs.indexOf(command));
      assert.deepEqual(
        positions.filter((p) => p < 0),
        [],
        `実行していない：${wanted.filter((_, i) => (positions[i] ?? -1) < 0).join(', ')}`,
      );
      assert.deepEqual(
        positions,
        [...positions].sort((a, b) => a - b),
        '順序が違う',
      );
    });

    test('Playwright のブラウザと Electron のバイナリを、ロックファイルのハッシュをキーにしてキャッシュする', () => {
      const paths = usesOf('actions/cache').map((s) => withOf(s).path);
      assert.deepEqual(paths.sort(), [
        '~/Library/Caches/electron',
        '~/Library/Caches/ms-playwright',
      ]);
      for (const cache of usesOf('actions/cache')) {
        assert.match(withOf(cache).key ?? '', /hashFiles\('pnpm-lock\.yaml'\)/);
      }
    });

    test('失敗したときに、HTMLレポートと試験の出力（差分画像）を成果物に保存する', () => {
      const [upload] = usesOf('actions/upload-artifact');
      assert.ok(upload, 'upload-artifact が無い');
      assert.equal(upload.if, 'failure()');
      const path = withOf(upload).path ?? '';
      assert.ok(path.includes('playwright-report/') && path.includes('test-results/'), path);
    });
  });

  // 同じ concurrency のグループは、実行中1つと待ち1つしか持てない。cancel-in-progress が false でも、
  // 待っている実行は、新しい実行に置き換えられて消える。main に続けてマージすると、途中のコミットの
  // CI の結果が残らない。そのため、main への push は、コミットごとに別のグループにする
  test('PR は PR ごとのグループで古い実行を取り消し、main への push はコミットごとのグループで取り消さない', () => {
    const concurrency = record.concurrency as Record<string, unknown>;
    assert.equal(
      concurrency.group,
      "${{ github.workflow }}-${{ github.event_name == 'pull_request' && github.ref || github.sha }}",
    );
    assert.equal(concurrency['cancel-in-progress'], "${{ github.event_name == 'pull_request' }}");
  });
});

// 基準画像を更新する手動ワークフロー（テスト計画書§5.2、docs/10 §5）。書き込みの権限を持つ唯一の
// ワークフローなので、手動起動だけであること、権限、トークンの渡し方、ci.yml の macos と同じ実行環境で
// 動くことを確かめる。手順そのものの動き（変更の検出、コミット、PR）は snapshots-pr.test.ts で確かめる
describe('update-snapshots.yml の内容（docs/10 §5、テスト計画書§5.2）', () => {
  type Step = Record<string, unknown>;
  interface Job {
    'runs-on'?: string;
    permissions?: unknown;
    steps: Step[];
  }
  const files = readdirSync(workflowDir).filter((f) => f.endsWith('.yml'));
  const readDoc = (file: string) =>
    parse(readFileSync(`${workflowDir}${file}`, 'utf-8')) as Record<string, unknown>;
  const doc = readDoc('update-snapshots.yml');
  const update = (doc.jobs as Record<string, Job>).update;
  const steps = update?.steps ?? [];
  const withOf = (step: Step | undefined) => (step?.with ?? {}) as Record<string, unknown>;
  const indexOfRun = (command: string) => steps.findIndex((s) => s.run === command);
  const indexOfUses = (name: string) =>
    steps.findIndex((s) => typeof s.uses === 'string' && s.uses.startsWith(`${name}@`));
  const indexOfScript = () =>
    steps.findIndex(
      (s) => typeof s.run === 'string' && s.run.includes('node scripts/snapshots-pr.ts'),
    );

  // 名前つきで書き込みを許している場所（最上位と各ジョブ）を集める
  function writeGrants(file: string): string[] {
    const grants: string[] = [];
    const scan = (where: string, permissions: unknown) => {
      if (permissions === 'write-all') grants.push(`${where}: write-all`);
      if (typeof permissions !== 'object' || permissions === null) return;
      for (const [scope, level] of Object.entries(permissions)) {
        if (level === 'write') grants.push(`${where}: ${scope}`);
      }
    };
    const parsed = readDoc(file);
    scan('最上位', parsed.permissions);
    for (const [name, job] of Object.entries((parsed.jobs ?? {}) as Record<string, Job>)) {
      scan(`ジョブ ${name}`, job.permissions);
    }
    return grants;
  }

  test('手動起動（workflow_dispatch）だけで動く。PR や push では動かない', () => {
    const on = doc.on;
    assert.ok(typeof on === 'object' && on !== null, 'on が書かれていない');
    assert.deepEqual(Object.keys(on), ['workflow_dispatch']);
  });

  // 基準画像は、この環境で作り、この環境で比べる（テスト計画書§5.1）。ラベルが違うと、作った基準画像が
  // CI の画像比較で合わなくなる
  test('実行環境は、ci.yml の macos ジョブと同じ（Apple Silicon の標準ランナー）', () => {
    const ci = readDoc('ci.yml').jobs as Record<string, Job>;
    assert.match(String(update?.['runs-on']), /^macos-\d+$/);
    assert.equal(update?.['runs-on'], ci.macos?.['runs-on']);
  });

  test('権限は、最上位は読み取りだけ、update ジョブだけが contents と pull-requests の書き込み', () => {
    assert.deepEqual(doc.permissions, { contents: 'read' });
    assert.deepEqual(update?.permissions, { contents: 'write', 'pull-requests': 'write' });
  });

  test('ほかのワークフローには、書き込みの権限を付けない', () => {
    for (const file of files.filter((f) => f !== 'update-snapshots.yml')) {
      assert.deepEqual(writeGrants(file), [], `${file} に書き込みの権限がある`);
    }
    assert.deepEqual(writeGrants('update-snapshots.yml'), [
      'ジョブ update: contents',
      'ジョブ update: pull-requests',
    ]);
  });

  // タグを選んで起動しても、PR の向き先にできない。ブランチを作って push したあとで落ちて、
  // 使われないブランチが残るのを避けるため、最初に止める
  test('ブランチ以外（タグ）から起動したら、最初のステップで失敗する', () => {
    const [first] = steps;
    assert.ok(first, '最初のステップが無い');
    assert.equal(first.if, "github.ref_type != 'branch'");
    assert.match(String(first.run), /exit 1/);
  });

  test('準備 → 今の基準画像との比較 → 差分の保存 → 更新 → PR の順に実行する', () => {
    const order = [
      indexOfRun('pnpm install --frozen-lockfile'),
      indexOfRun('pnpm exec playwright install chromium'),
      indexOfRun('pnpm test:vrt'),
      indexOfUses('actions/upload-artifact'),
      indexOfRun('pnpm test:vrt --update-snapshots'),
      indexOfScript(),
    ];
    assert.ok(
      order.every((i) => i >= 0),
      `見つからない手順がある：${JSON.stringify(order)}`,
    );
    assert.deepEqual(
      order,
      [...order].sort((a, b) => a - b),
      '順序が違う',
    );
  });

  // pnpm は `--` をそのまま Playwright に渡す。`pnpm test:vrt -- --update-snapshots` では、
  // --update-snapshots が効かず、基準画像が更新されないまま落ちる
  test('更新は pnpm test:vrt --update-snapshots（-- を挟まない）', () => {
    const wrong = steps.filter(
      (s) => typeof s.run === 'string' && s.run.includes('-- --update-snapshots'),
    );
    assert.deepEqual(wrong, []);
  });

  // --update-snapshots の実行は、実際の画像を書くだけで、期待・差分の画像を作らない。3枚そろった
  // 差分画像（テスト計画書§5.2 の3）は、更新の前の、通常の比較の実行でしか出ない
  test('更新の前に、今の基準画像と比べる。差分が出ても止まらず、更新の実行は止まる', () => {
    assert.equal(steps[indexOfRun('pnpm test:vrt')]?.['continue-on-error'], true);
    assert.notEqual(
      steps[indexOfRun('pnpm test:vrt --update-snapshots')]?.['continue-on-error'],
      true,
    );
  });

  test('差分画像（test-results/）は、更新で消える前に、成果物 snapshot-diffs として保存する', () => {
    const upload = steps[indexOfUses('actions/upload-artifact')];
    assert.equal(withOf(upload).name, 'snapshot-diffs');
    assert.match(String(withOf(upload).path), /test-results\//);
  });

  // 書き込みのトークンを渡すのは、最後の1ステップだけ。それより前の、依存のインストール
  // （ビルドスクリプト）やブラウザの取得には、トークンを渡さず、チェックアウトにも残さない
  test('トークン（github.token）を受け取るのは、PR を作るステップだけ。チェックアウトは認証情報を残さない', () => {
    const holders = steps.filter((s) => JSON.stringify(s).includes('github.token'));
    assert.equal(holders.length, 1);
    assert.equal(holders[0], steps[indexOfScript()]);
    assert.equal(withOf(steps[indexOfUses('actions/checkout')])['persist-credentials'], false);
  });

  test('PR を作るステップは、gh を git の認証に設定してから、スクリプトを動かす', () => {
    const run = String(steps[indexOfScript()]?.run);
    const setup = run.indexOf('gh auth setup-git');
    assert.ok(setup >= 0, 'gh auth setup-git が無い');
    assert.ok(setup < run.indexOf('node scripts/snapshots-pr.ts'), 'スクリプトより後ろにある');
  });
});

describe('labels.yml の内容（docs/10 §5、実装計画書§1.2）', () => {
  type Step = Record<string, unknown>;
  interface Job {
    permissions?: unknown;
    steps: Step[];
  }
  const doc = parse(readFileSync(`${workflowDir}labels.yml`, 'utf-8')) as Record<string, unknown>;
  const job = (doc.jobs as Record<string, Job>).labels;
  const steps = job?.steps ?? [];
  const withOf = (step: Step | undefined) => (step?.with ?? {}) as Record<string, unknown>;
  const envOf = (step: Step | undefined) => (step?.env ?? {}) as Record<string, unknown>;
  const indexOfUses = (name: string) =>
    steps.findIndex((s) => typeof s.uses === 'string' && s.uses.startsWith(`${name}@`));
  const indexOfCheck = () =>
    steps.findIndex(
      (s) => typeof s.run === 'string' && s.run.includes('node scripts/check-labels.ts'),
    );

  test('PR のイベントだけで動く。main への push や手動では動かない（見るべき PR が無い）', () => {
    const on = doc.on;
    assert.ok(typeof on === 'object' && on !== null, 'on が書かれていない');
    assert.deepEqual(Object.keys(on), ['pull_request']);
  });

  // 既定の3つだけだと、ラベルを貼っても検査がやり直されず、赤いまま残る。説明の編集も、
  // Closes の書き換え（閉じるイシューの変更）になりうる
  test('PR を開く・直す・再オープン・説明の編集・ラベルの貼り外しで、検査をやり直す', () => {
    const on = doc.on as Record<string, { types?: string[] }>;
    assert.deepEqual([...(on.pull_request?.types ?? [])].sort(), [
      'edited',
      'labeled',
      'opened',
      'reopened',
      'synchronize',
      'unlabeled',
    ]);
  });

  test('権限は、最上位もジョブも読み取りだけ。PR とイシューを読めればよい', () => {
    assert.deepEqual(doc.permissions, { contents: 'read' });
    assert.deepEqual(job?.permissions, {
      contents: 'read',
      'pull-requests': 'read',
      issues: 'read',
    });
  });

  test('同じ PR の古い実行は取り消す（ラベルは続けて何個も貼るので、実行が重なる）', () => {
    const concurrency = doc.concurrency as Record<string, unknown>;
    assert.match(String(concurrency.group), /github\.event\.pull_request\.number/);
    assert.equal(concurrency['cancel-in-progress'], true);
  });

  test('チェックアウト → Node.js の用意 → 検査の順に実行する', () => {
    const order = [
      indexOfUses('actions/checkout'),
      indexOfUses('actions/setup-node'),
      indexOfCheck(),
    ];
    assert.ok(
      order.every((i) => i >= 0),
      `見つからない手順がある：${JSON.stringify(order)}`,
    );
    assert.deepEqual(
      order,
      [...order].sort((a, b) => a - b),
      '順序が違う',
    );
  });

  // トークンは、検査のステップだけに渡す。PR の番号は、式を run に埋め込まず、環境変数で渡す
  test('トークンと PR の番号は、検査のステップの環境変数で渡す。チェックアウトは認証情報を残さない', () => {
    const check = steps[indexOfCheck()];
    assert.equal(envOf(check).GH_TOKEN, '${{ github.token }}');
    assert.equal(envOf(check).PR_NUMBER, '${{ github.event.pull_request.number }}');
    assert.doesNotMatch(String(check?.run), /\$\{\{/);

    const holders = steps.filter((s) => JSON.stringify(s).includes('github.token'));
    assert.deepEqual(holders, [check]);
    assert.equal(withOf(steps[indexOfUses('actions/checkout')])['persist-credentials'], false);
  });

  // ワークフローは pnpm install を呼ばない。検査のスクリプトが、Node.js の組み込みの部品だけで
  // 動くことが前提になる。外のパッケージを使いたくなったら、ここで気づいて、インストールを足す
  test('検査のスクリプトは、node: の部品と、同じフォルダのファイルだけを読み込む（インストール不要）', () => {
    const source = readFileSync(`${root}scripts/check-labels.ts`, 'utf-8');
    const specifiers = [...source.matchAll(/^import\s[^;]*?from\s+'([^']+)'/gm)].map(
      (match) => match[1] ?? '',
    );
    assert.ok(specifiers.length > 0, 'import が1つも見つからない');
    for (const specifier of specifiers) {
      assert.match(specifier, /^(node:|\.\/)/, `${specifier} はインストールが要る`);
    }
    assert.equal(
      steps.some((s) => typeof s.run === 'string' && /pnpm\s+install/.test(s.run)),
      false,
    );
  });
});
