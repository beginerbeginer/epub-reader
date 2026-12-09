import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  type Api,
  checkLabels,
  closingIssueNumbers,
  collectProblems,
  STAGE_LABELS,
  TYPE_LABELS,
} from './check-labels.ts';

// scripts/check-labels.ts（PR と、PR が閉じるイシューのラベルの検査。docs/07 §1.2）の試験。
// 実行：node --test "scripts/*.test.ts"（pnpm test:scripts）。
//
// ラベルの規則は純粋な関数（checkLabels）にし、GitHub への問い合わせ（gh api）は、差し替えられる関数
// （Api）として受ける。試験は GitHub に繋がない。gh を呼ぶ部分（コマンドの形と終了コード）だけは、
// gh の偽物を PATH に置いた実行で確かめる。
const scriptPath = fileURLToPath(new URL('./check-labels.ts', import.meta.url));
const planPath = fileURLToPath(new URL('../docs/07-implementation-plan.md', import.meta.url));

describe('checkLabels：1件のイシューまたは PR のラベルが、規則に合っているか', () => {
  // 種別がない、という言い方では、ラベルを1つも貼っていないことが伝わらない。1つもないことを、そのまま言う
  test('ラベルが1つもないと、問題。「1つもない」と言う', () => {
    const problems = checkLabels([]);
    assert.equal(problems.length, 1);
    assert.match(problems[0] ?? '', /1つもない/);
  });

  test('種別のラベルがないと、問題（領域だけでは足りない）', () => {
    const problems = checkLabels(['領域:CI']);
    assert.equal(problems.length, 1);
    assert.match(problems[0] ?? '', /種別/);
  });

  test('種別のラベルが2つあると、問題（1つだけ貼る）', () => {
    const problems = checkLabels(['種別:運用', '種別:設計']);
    assert.equal(problems.length, 1);
    assert.match(problems[0] ?? '', /1つだけ/);
  });

  test('運用・設計・不具合・改善は、種別だけでよい（段階は要らない）', () => {
    for (const type of ['種別:運用', '種別:設計', '種別:不具合', '種別:改善']) {
      assert.deepEqual(checkLabels([type]), [], type);
    }
  });

  test('タスクとエピックは、段階のラベルがないと問題', () => {
    for (const type of ['種別:タスク', '種別:エピック']) {
      const problems = checkLabels([type]);
      assert.equal(problems.length, 1, type);
      assert.match(problems[0] ?? '', /段階/, type);
    }
  });

  test('タスクに、段階を1つ足すと合格。領域は何個でもよい', () => {
    assert.deepEqual(checkLabels(['種別:タスク', '段階:M0']), []);
    assert.deepEqual(checkLabels(['種別:タスク', '段階:M0', '領域:CI', '領域:テスト']), []);
    assert.deepEqual(checkLabels(['種別:エピック', '段階:M3']), []);
  });

  test('段階のラベルを2つ貼ると、問題（1つのイシューは1つの段階に属する）', () => {
    const problems = checkLabels(['種別:タスク', '段階:M0', '段階:M1']);
    assert.equal(problems.length, 1);
    assert.match(problems[0] ?? '', /段階/);
  });

  test('運用に段階を1つ貼るのは構わない', () => {
    assert.deepEqual(checkLabels(['種別:運用', '段階:M0']), []);
  });

  // 貼る API は、無いラベルの名前を渡すと、そのラベルを黙って作ってしまう。打ち間違いで
  // 知らない種別・段階ができるのを、ここで止める
  test('知らない種別・段階のラベルは、問題（打ち間違いで、別のラベルができるのを防ぐ）', () => {
    const type = checkLabels(['種別:たすく', '段階:M0']);
    assert.equal(type.length >= 1, true);
    assert.match(type.join('\n'), /種別:たすく/);

    const stage = checkLabels(['種別:タスク', '段階:M9']);
    assert.equal(stage.length >= 1, true);
    assert.match(stage.join('\n'), /段階:M9/);
  });

  test('領域は、必要になったら足してよいので、名前は検査しない', () => {
    assert.deepEqual(checkLabels(['種別:運用', '領域:まだ無い領域']), []);
  });

  test('種別・段階・領域のどれでもないラベル（wontfix など）は、規則に影響しない', () => {
    assert.deepEqual(checkLabels(['種別:運用', 'wontfix']), []);
    assert.equal(checkLabels(['wontfix']).length, 1);
  });
});

describe('検査が知っている種別・段階は、実装計画書に書いてある', () => {
  const plan = readFileSync(planPath, 'utf8');

  // 文書と検査の名前がずれると、文書どおりに貼ったラベルが検査で落ちる
  for (const label of [...TYPE_LABELS, ...STAGE_LABELS]) {
    test(label, () => {
      assert.ok(plan.includes(`\`${label}\``), `docs/07 に \`${label}\` が無い`);
    });
  }

  test('段階は M0〜M5 の6つ（実装計画書のマイルストーンと同じ数）', () => {
    assert.deepEqual(STAGE_LABELS, [
      '段階:M0',
      '段階:M1',
      '段階:M2',
      '段階:M3',
      '段階:M4',
      '段階:M5',
    ]);
  });
});

describe('closingIssueNumbers：PR の説明から、閉じるイシューの番号を取り出す', () => {
  const repo = 'owner/repo';

  test('Closes #12', () => {
    assert.deepEqual(closingIssueNumbers('Closes #12', repo), [12]);
  });

  test('GitHub が閉じるキーワードの活用形と、大文字小文字', () => {
    const words = [
      'close',
      'closes',
      'closed',
      'fix',
      'fixes',
      'fixed',
      'resolve',
      'resolves',
      'resolved',
      'CLOSES',
      'Fixes',
    ];
    for (const word of words) {
      assert.deepEqual(closingIssueNumbers(`${word} #7`, repo), [7], word);
    }
  });

  test('キーワードのあとのコロンは認める（Closes: #7）', () => {
    assert.deepEqual(closingIssueNumbers('Closes: #7', repo), [7]);
  });

  test('複数行に書いた複数のイシューを、書いた順に取り出す', () => {
    assert.deepEqual(closingIssueNumbers('Closes #3\nCloses #1\nFixes #2', repo), [3, 1, 2]);
  });

  // GitHub は、キーワードの直後の1件だけを閉じる。「Closes #1, #2」で閉じるのは #1 だけ
  test('キーワードが付くのは、直後の1件だけ（Closes #1, #2 は #1 だけ）', () => {
    assert.deepEqual(closingIssueNumbers('Closes #1, #2', repo), [1]);
  });

  test('同じ番号は1回だけ', () => {
    assert.deepEqual(closingIssueNumbers('Closes #1\n\nあとで Closes #1 と書き直した', repo), [1]);
  });

  test('キーワードのない参照（関連 #3、See #4）は閉じない', () => {
    assert.deepEqual(closingIssueNumbers('関連 #3\nSee #4\n#5', repo), []);
  });

  test('単語の途中にキーワードが入っているだけ（disclosed #9、prefix #4）は閉じない', () => {
    assert.deepEqual(closingIssueNumbers('disclosed #9 と prefix #4', repo), []);
  });

  test('コードの中（インラインと、囲んだブロック）の Closes は数えない。GitHub も閉じない', () => {
    const body = [
      '説明に `Closes #<番号>` と `Closes #8` を書く。',
      '```text',
      'Closes #9',
      '```',
      'Closes #10',
    ].join('\n');
    assert.deepEqual(closingIssueNumbers(body, repo), [10]);
  });

  test('同じリポジトリを owner/repo#N で書いても取り出す。別のリポジトリは対象外', () => {
    assert.deepEqual(closingIssueNumbers('Closes owner/repo#5', repo), [5]);
    assert.deepEqual(closingIssueNumbers('Closes other/repo#5', repo), []);
  });

  test('説明が空（null）なら、なし', () => {
    assert.deepEqual(closingIssueNumbers(null, repo), []);
    assert.deepEqual(closingIssueNumbers('', repo), []);
  });
});

describe('collectProblems：PR と、PR が閉じるイシューを、GitHub から読んで検査する', () => {
  const repo = 'owner/repo';

  const labelsOf = (names: string[]) => names.map((name) => ({ name }));
  const pull = (names: string[], body: string | null = null) => ({
    labels: labelsOf(names),
    body,
  });
  const issue = (names: string[]) => ({ labels: labelsOf(names) });

  /** 渡した応答だけを返す Api。ほかの問い合わせは、想定外として落とす */
  function fakeApi(responses: Record<string, unknown>): { api: Api; calls: string[] } {
    const known = new Map(Object.entries(responses));
    const calls: string[] = [];
    const api: Api = (path) => {
      calls.push(path);
      if (!known.has(path)) throw new Error(`想定外の問い合わせ：${path}`);
      return known.get(path);
    };
    return { api, calls };
  }

  test('PR のラベルが合っていて、閉じるイシューがなければ、問題なし。PR しか読まない', () => {
    const { api, calls } = fakeApi({
      'repos/owner/repo/pulls/5': pull(['種別:運用']),
    });
    assert.deepEqual(collectProblems(repo, 5, api), []);
    assert.deepEqual(calls, ['repos/owner/repo/pulls/5']);
  });

  test('PR にラベルがないと、問題。どの PR かが分かる', () => {
    const { api } = fakeApi({ 'repos/owner/repo/pulls/5': pull([]) });
    const problems = collectProblems(repo, 5, api);
    assert.equal(problems.length, 1);
    assert.equal(problems[0]?.subject, 'PR #5');
  });

  test('閉じるイシューのラベルも合っていれば、問題なし', () => {
    const { api, calls } = fakeApi({
      'repos/owner/repo/pulls/5': pull(['種別:タスク', '段階:M0'], 'Closes #12'),
      'repos/owner/repo/issues/12': issue(['種別:タスク', '段階:M0', '領域:CI']),
    });
    assert.deepEqual(collectProblems(repo, 5, api), []);
    assert.deepEqual(calls, ['repos/owner/repo/pulls/5', 'repos/owner/repo/issues/12']);
  });

  test('閉じるイシューにラベルがないと、問題。どのイシューかが分かる', () => {
    const { api } = fakeApi({
      'repos/owner/repo/pulls/5': pull(['種別:運用'], 'Closes #12'),
      'repos/owner/repo/issues/12': issue([]),
    });
    const problems = collectProblems(repo, 5, api);
    assert.equal(problems.length, 1);
    assert.equal(problems[0]?.subject, 'イシュー #12');
  });

  test('PR とイシューの両方が悪ければ、両方を報告する（1つ直すたびに落ち直さない）', () => {
    const { api } = fakeApi({
      'repos/owner/repo/pulls/5': pull([], 'Closes #12\nCloses #13'),
      'repos/owner/repo/issues/12': issue(['種別:タスク']),
      'repos/owner/repo/issues/13': issue(['種別:運用']),
    });
    const subjects = collectProblems(repo, 5, api).map((problem) => problem.subject);
    assert.deepEqual(subjects, ['PR #5', 'イシュー #12']);
  });

  test('同じイシューを2回書いても、1回しか読まない', () => {
    const { api, calls } = fakeApi({
      'repos/owner/repo/pulls/5': pull(['種別:運用'], 'Closes #12\nFixes #12'),
      'repos/owner/repo/issues/12': issue(['種別:運用']),
    });
    collectProblems(repo, 5, api);
    assert.deepEqual(calls, ['repos/owner/repo/pulls/5', 'repos/owner/repo/issues/12']);
  });

  // 番号の書き間違いでは、何も閉じない。ラベルの検査で気づけるようにする
  test('閉じるイシューを読めないと、問題（番号の書き間違いに気づける）', () => {
    const { api } = fakeApi({
      'repos/owner/repo/pulls/5': pull(['種別:運用'], 'Closes #999'),
    });
    const problems = collectProblems(repo, 5, api);
    assert.equal(problems.length, 1);
    const [problem] = problems;
    assert.ok(problem);
    assert.equal(problem.subject, 'イシュー #999');
    assert.match(problem.message, /読めない|取得/);
  });

  test('PR そのものを読めないときは、検査できないので、例外のまま伝える', () => {
    const { api } = fakeApi({});
    assert.throws(() => collectProblems(repo, 5, api), /想定外の問い合わせ/);
  });

  test('応答の形が違う（labels が配列でない）ときも、検査できないので例外', () => {
    const { api } = fakeApi({ 'repos/owner/repo/pulls/5': { labels: 'なし', body: null } });
    assert.throws(() => collectProblems(repo, 5, api), /ラベル/);
  });
});

describe('コマンドとして動かす（gh は偽物）', () => {
  const base = mkdtempSync(join(tmpdir(), 'check-labels-'));
  after(() => {
    rmSync(base, { recursive: true, force: true });
  });

  // 呼ばれたパスに、FAKE_GH_RESPONSES の応答を返す。無いパスは失敗させる（本物の gh の 404 と同じ）
  const fakeGh = `#!/usr/bin/env node
const [command, path] = process.argv.slice(2);
const responses = JSON.parse(process.env.FAKE_GH_RESPONSES || '{}');
if (command !== 'api' || !Object.hasOwn(responses, path)) {
  process.stderr.write('gh: Not Found (HTTP 404)\\n');
  process.exit(1);
}
process.stdout.write(JSON.stringify(responses[path]));
`;
  const bin = join(base, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'gh'), fakeGh);
  chmodSync(join(bin, 'gh'), 0o755);

  const labelsOf = (names: string[]) => names.map((name) => ({ name }));

  function run(
    responses: Record<string, unknown>,
    overrides: Record<string, string | undefined> = {},
  ) {
    const merged: Record<string, string | undefined> = {
      PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
      FAKE_GH_RESPONSES: JSON.stringify(responses),
      GITHUB_REPOSITORY: 'owner/repo',
      PR_NUMBER: '5',
      ...overrides,
    };
    const env: NodeJS.ProcessEnv = Object.fromEntries(
      Object.entries(merged).filter(([, value]) => value !== undefined),
    );
    return spawnSync(process.execPath, [scriptPath], { env, encoding: 'utf8' });
  }

  test('ラベルが合っていれば、終了コード 0', () => {
    const result = run({
      'repos/owner/repo/pulls/5': {
        labels: labelsOf(['種別:タスク', '段階:M0']),
        body: 'Closes #12',
      },
      'repos/owner/repo/issues/12': { labels: labelsOf(['種別:タスク', '段階:M0']) },
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /合格/);
  });

  test('PR にラベルがないと、終了コード 1。Actions の注釈（::error::）で、どの PR かを示す', () => {
    const result = run({ 'repos/owner/repo/pulls/5': { labels: [], body: null } });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /::error::PR #5/);
  });

  test('閉じるイシューにラベルがないと、終了コード 1。どのイシューかを示す', () => {
    const result = run({
      'repos/owner/repo/pulls/5': { labels: labelsOf(['種別:運用']), body: 'Closes #12' },
      'repos/owner/repo/issues/12': { labels: [] },
    });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /::error::イシュー #12/);
  });

  test('規則の置き場所（docs/07 §1.2）を、失敗のときに案内する', () => {
    const result = run({ 'repos/owner/repo/pulls/5': { labels: [], body: null } });
    assert.match(result.stdout, /docs\/07-implementation-plan\.md/);
  });

  test('PR の番号が渡されていないと、終了コード 1', () => {
    const result = run({}, { PR_NUMBER: undefined });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /PR_NUMBER/);
  });

  test('リポジトリが渡されていないと、終了コード 1', () => {
    const result = run({}, { GITHUB_REPOSITORY: undefined });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /GITHUB_REPOSITORY/);
  });

  test('PR の番号が数字でないと、終了コード 1（gh に変な値を渡さない）', () => {
    const result = run({}, { PR_NUMBER: '5/../../x' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /PR_NUMBER/);
  });

  test('gh が失敗したら（PR を読めない）、終了コード 1。落ちた理由を示す', () => {
    const result = run({});
    assert.equal(result.status, 1);
    assert.match(result.stderr, /読めません|取得/);
  });
});
