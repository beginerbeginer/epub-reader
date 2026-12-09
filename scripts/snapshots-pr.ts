import { execFileSync, spawnSync } from 'node:child_process';

// 基準画像の更新を、新しいブランチにコミットして push し、プルリクエストにする（テスト計画書§5.2）。
// .github/workflows/update-snapshots.yml の最後のステップから、リポジトリの直下で呼ぶ。
// 試験は snapshots-pr.test.ts（本物の git と、偽の gh で動かす）。
//
// 手順を YAML の run: に書かず、このスクリプトに出したのは、変更の検出とコミットの範囲を、本物の git で
// 試験にするため。基準画像がまだ1枚も無い現状では、置き場所のフォルダ自体が無く、`git add` が「該当なし」で
// 落ちる。初めて基準画像ができるタスクで、新規ファイルを見落とす・巻き込むといった誤りに気づくのは遅すぎる。
//
// 採らなかったこと：
//  - `git add -A`（全体）。ビルドの出力（out/）や、試験の途中の生成物まで、基準画像の PR に混ざる。
//    コミットするのは、置き場所（SNAPSHOT_DIR）の下の変更だけ。
//  - 変更が無いときの空のコミットや PR。基準画像が合っているなら、何もせず正常終了する。
//  - PR の自動マージ。基準画像を変えてよいかは、差分画像を見て人が決める（テスト計画書§5.2 の3）。
//  - 環境変数の既定値。GITHUB_REF_NAME などが無ければ止める。手元で誤って動かしても、origin に
//    ブランチを push しないため。
//  - PR を作ったあとの、ラベルだけの貼り足し（gh pr edit）。作成と貼り付けが別の呼び出しになると、
//    間で失敗したときに、ラベルのない PR だけが残る。作成の呼び出しで一緒に付ける。

/**
 * 基準画像の置き場所。playwright.config.ts の vrt プロジェクトが基準画像を書く場所と同じ。
 * 食い違うと、更新されても「変更はありません」で終わってしまうので、playwright-config.test.ts が突き合わせる。
 */
export const SNAPSHOT_DIR = 'tests/ui/__screenshots__';

/** 更新前の比較で出た差分画像を保存する成果物の名前。update-snapshots.yml の upload-artifact と同じ */
const DIFF_ARTIFACT = 'snapshot-diffs';

const BRANCH_PREFIX = 'update-snapshots';

/**
 * 作る PR に貼るラベル（実装計画書§1.2。イシューにも PR にも、ラベルを必ず貼る）。この PR は、人ではなく
 * ワークフローが作るので、貼り忘れが起きないよう、作る時点で付ける。名前は scripts/check-labels.ts の
 * 一覧と、docs/07 の表にある。無い名前を渡すと gh が失敗するので、貼り間違いは試験とワークフローの実行で気づく
 */
const PR_LABELS = ['種別:運用', '領域:テスト'];
const BOT_NAME = 'github-actions[bot]';
const BOT_EMAIL = '41898282+github-actions[bot]@users.noreply.github.com';

interface Change {
  readonly kind: 'added' | 'modified' | 'deleted';
  readonly path: string;
}

const KIND_LABEL: Record<Change['kind'], string> = {
  added: '新規',
  modified: '更新',
  deleted: '削除',
};

function capture(command: string, args: readonly string[]): string {
  return execFileSync(command, args, { encoding: 'utf8' });
}

/** 出力を Actions のログにそのまま流す */
function show(command: string, args: readonly string[]): void {
  execFileSync(command, args, { stdio: 'inherit' });
}

/**
 * 置き場所の下の変更。未追跡の新規ファイルは、-uall で1枚ずつ数える（無いと、新しいフォルダが1行に
 * まとまる）。置き場所がまだ無くても、git status は何も出さずに正常終了する。
 * 名前変更は、--no-renames で、削除と新規に分けて数える。
 */
function detectChanges(): Change[] {
  const output = capture('git', [
    'status',
    '--porcelain=v1',
    '-z',
    '-uall',
    '--no-renames',
    '--',
    SNAPSHOT_DIR,
  ]);
  return output
    .split('\0')
    .filter((entry) => entry !== '')
    .map((entry) => {
      // 先頭の2文字が状態（XY）、その次の空白をはさんで、パス
      const code = entry.slice(0, 2);
      const path = entry.slice(3);
      if (code.includes('D')) return { kind: 'deleted', path };
      if (code === '??' || code.includes('A')) return { kind: 'added', path };
      return { kind: 'modified', path };
    });
}

function countOf(changes: readonly Change[], kind: Change['kind']): number {
  return changes.filter((change) => change.kind === kind).length;
}

function summaryOf(changes: readonly Change[]): string {
  const parts = (['added', 'modified', 'deleted'] as const).map(
    (kind) => `${KIND_LABEL[kind]} ${String(countOf(changes, kind))}`,
  );
  return `${String(changes.length)} 件（${parts.join('、')}）`;
}

function pullRequestBody(changes: readonly Change[], base: string, runUrl: string): string {
  return [
    '基準画像を更新しました（テスト計画書§5.2）。',
    '',
    `- 実行：${runUrl}`,
    `- 向き先：\`${base}\``,
    `- 変わった基準画像：${summaryOf(changes)}`,
    '',
    '## マージの前に',
    '',
    `差分画像（期待・実際・差分の3枚）は、上の実行の成果物 \`${DIFF_ARTIFACT}\` にあります。変更の内容と差分画像が一致していることを、この説明に書いてから、マージしてください。`,
    '',
    'GitHub Actions が作ったプルリクエストでは、ほかのワークフロー（CI）が動きません。CI の結果が要るときは、このプルリクエストを閉じて、開き直してください。',
    '',
    '## 変わったファイル',
    '',
    ...changes.map((change) => `- ${KIND_LABEL[change.kind]} \`${change.path}\``),
  ].join('\n');
}

function main(env: NodeJS.ProcessEnv): number {
  const base = env.GITHUB_REF_NAME;
  const runId = env.GITHUB_RUN_ID;
  const attempt = env.GITHUB_RUN_ATTEMPT;
  if (!base || !runId || !attempt) {
    const missing = Object.entries({
      GITHUB_REF_NAME: base,
      GITHUB_RUN_ID: runId,
      GITHUB_RUN_ATTEMPT: attempt,
    })
      .filter(([, value]) => !value)
      .map(([name]) => name);
    console.error(`環境変数が足りません：${missing.join('、')}`);
    return 1;
  }

  const changes = detectChanges();
  if (changes.length === 0) {
    console.log(`${SNAPSHOT_DIR} に変更はありません。プルリクエストは作りません。`);
    return 0;
  }

  const server = env.GITHUB_SERVER_URL;
  const repository = env.GITHUB_REPOSITORY;
  const runUrl =
    server && repository ? `${server}/${repository}/actions/runs/${runId}` : `実行 ${runId}`;

  // 試行の番号も入れる。同じ実行の再実行でも、前の試行のブランチとぶつからない
  const branch = `${BRANCH_PREFIX}/${runId}-${attempt}`;
  show('git', ['switch', '-c', branch]);
  show('git', ['add', '-A', '--', SNAPSHOT_DIR]);
  show('git', [
    '-c',
    `user.name=${BOT_NAME}`,
    '-c',
    `user.email=${BOT_EMAIL}`,
    'commit',
    '-m',
    'chore(snapshots): 基準画像を更新する',
    '-m',
    `実行：${runUrl}\n変わった基準画像：${summaryOf(changes)}`,
  ]);
  show('git', ['push', 'origin', `HEAD:refs/heads/${branch}`]);

  const created = spawnSync(
    'gh',
    [
      'pr',
      'create',
      '--base',
      base,
      '--head',
      branch,
      '--title',
      `chore(snapshots): 基準画像を更新する（${base}）`,
      ...PR_LABELS.flatMap((label) => ['--label', label]),
      '--body',
      pullRequestBody(changes, base, runUrl),
    ],
    { stdio: 'inherit' },
  );
  if (created.status !== 0) {
    // 標準出力に出す。Actions は、標準出力の ::error:: を、実行の画面の注釈にする
    console.log(
      `::error::プルリクエストを作れませんでした。リポジトリの設定（Settings › Actions › General › Workflow permissions）で、「Allow GitHub Actions to create and approve pull requests」がオンか確かめてください。ブランチ ${branch} は push 済みです。`,
    );
    return 1;
  }
  return 0;
}

if (import.meta.main) {
  process.exitCode = main(process.env);
}
