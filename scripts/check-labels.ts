import { execFileSync } from 'node:child_process';

// PR と、PR が閉じるイシューに、ラベルが貼ってあるかの検査（docs/07 §1.2「ラベル」）。
// 利用者の決定（2026-12-09）：イシューにも PR にも、ラベルを必ず貼る。貼り忘れを人の注意に任せず、CI で止める。
// 試験は scripts/check-labels.test.ts。ワークフローは .github/workflows/labels.yml。
//
// GitHub の GraphQL（gh pr view --json closingIssuesReferences）は使わない。手元の Claude Code の環境では
// GraphQL が通らず、同じ検査を手元で試せなくなる。REST で PR の説明を読み、閉じるイシューは自分で取り出す。
//
// Actions のイベントの内容（github.event.pull_request.labels）も使わない。再実行（Re-run）では、
// 最初のイベントの内容がそのまま使われ、あとから貼ったラベルが見えない。貼り直しても合格にならなくなる。
// ラベルは、実行のたびに API で読み直す。
//
// GitHub にあるラベルの一覧と突き合わせることはしない。検査が GitHub の設定に左右され、GitHub に繋がずに
// 試験できなくなる。種別と段階の名前は、このファイルと docs/07 の両方に書き、食い違いは試験で見つける。
// 領域は、必要になったら足してよいラベルなので、名前までは見ない。
//
// 外部のアクション（必須ラベルを検査するもの）も使わない。取り込むたびにコミットSHAの固定と更新の管理が増える
// うえ、「種別は1つだけ」「エピックとタスクは段階も必須」「閉じるイシューも見る」という、この
// リポジトリ独自の規則が書けない。
//
// PR のないイシューは、この検査では見ない（見るためのイベントが無い）。イシューは作るときに貼る。
// 貼り忘れたイシューも、それを閉じる PR の検査で見つかる。

export const TYPE_LABELS: readonly string[] = [
  '種別:エピック',
  '種別:タスク',
  '種別:運用',
  '種別:設計',
  '種別:不具合',
  '種別:改善',
];

export const STAGE_LABELS: readonly string[] = [
  '段階:M0',
  '段階:M1',
  '段階:M2',
  '段階:M3',
  '段階:M4',
  '段階:M5',
];

const TYPE_PREFIX = '種別:';
const STAGE_PREFIX = '段階:';

// 実装計画（docs/07 §2）のタスクとマイルストーンは、どの段階のものかが決まっている
const STAGE_REQUIRED_TYPES: readonly string[] = ['種別:エピック', '種別:タスク'];

export interface Problem {
  /** どのイシュー・PR についての問題か（例：`PR #5`、`イシュー #12`） */
  readonly subject: string;
  readonly message: string;
}

/** gh api の結果（JSON）を返す関数。試験では、決まった応答を返す関数に差し替える */
export type Api = (path: string) => unknown;

/** 1件のイシューまたは PR のラベルを規則に照らし、問題を文で返す。問題がなければ空 */
export function checkLabels(labels: readonly string[]): string[] {
  if (labels.length === 0) {
    return ['ラベルが1つもない。種別のラベル（種別:タスク など）を貼る'];
  }

  const problems: string[] = [];
  const types = labels.filter((label) => label.startsWith(TYPE_PREFIX));
  const stages = labels.filter((label) => label.startsWith(STAGE_PREFIX));

  if (types.length === 0) {
    problems.push(`種別のラベルがない（${TYPE_LABELS.join('、')} から1つ貼る）`);
  } else if (types.length > 1) {
    problems.push(`種別のラベルは1つだけ貼る（いま ${types.join('、')}）`);
  }
  // 無いラベルの名前を渡すと、貼る API は黙ってそのラベルを作る。打ち間違いで別のラベルが
  // できるのを、ここで止める
  for (const type of types.filter((label) => !TYPE_LABELS.includes(label))) {
    problems.push(`知らない種別のラベル ${type}（${TYPE_LABELS.join('、')} のどれか）`);
  }

  if (stages.length > 1) {
    problems.push(`段階のラベルは1つだけ貼る（いま ${stages.join('、')}）`);
  }
  for (const stage of stages.filter((label) => !STAGE_LABELS.includes(label))) {
    problems.push(`知らない段階のラベル ${stage}（${STAGE_LABELS.join('、')} のどれか）`);
  }
  if (stages.length === 0 && types.some((type) => STAGE_REQUIRED_TYPES.includes(type))) {
    problems.push('エピックとタスクには、段階のラベル（段階:M0 など）も貼る');
  }

  return problems;
}

// GitHub が「閉じる」と扱うキーワード。直後の1件にだけ効く（「Closes #1, #2」で閉じるのは #1 だけ）。
// 同じ書き方に揃えておけば、検査が見るイシューと、マージで実際に閉じるイシューが一致する
const CLOSING_KEYWORD =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?[ \t]+(?:([\w.-]+\/[\w.-]+)#|#)(\d+)\b/gi;

/** PR の説明から、同じリポジトリの、閉じるイシューの番号を書いた順に取り出す（重複なし） */
export function closingIssueNumbers(body: string | null, repo: string): number[] {
  if (body === null) return [];
  // コードの中の Closes は、GitHub も閉じる指示として扱わない（説明の書き方を例示するときに使う）
  const text = body.replace(/(```|~~~)[\s\S]*?\1/g, '').replace(/`[^`\n]*`/g, '');
  const numbers: number[] = [];
  for (const match of text.matchAll(CLOSING_KEYWORD)) {
    const other = match[1];
    if (other !== undefined && other.toLowerCase() !== repo.toLowerCase()) continue;
    const number = Number(match[2]);
    if (!numbers.includes(number)) numbers.push(number);
  }
  return numbers;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function labelNamesOf(value: unknown): string[] {
  if (!isRecord(value) || !Array.isArray(value.labels)) {
    throw new Error('応答にラベルの一覧が無く、ラベルを読み取れない');
  }
  return value.labels.map((label: unknown) =>
    isRecord(label) && typeof label.name === 'string' ? label.name : '',
  );
}

function reasonOf(error: unknown): string {
  if (isRecord(error) && typeof error.stderr === 'string' && error.stderr.trim() !== '') {
    return error.stderr.trim();
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * PR のラベルと、PR が閉じるイシューのラベルを検査する。
 * PR を読めないときは、検査できないので例外のまま伝える。閉じるイシューを読めないときは、番号の
 * 書き間違いかもしれないので、問題として返す
 */
export function collectProblems(repo: string, prNumber: number, api: Api): Problem[] {
  const pull = api(`repos/${repo}/pulls/${String(prNumber)}`);
  const problems: Problem[] = checkLabels(labelNamesOf(pull)).map((message) => ({
    subject: `PR #${String(prNumber)}`,
    message,
  }));

  const body = isRecord(pull) && typeof pull.body === 'string' ? pull.body : null;
  for (const issueNumber of closingIssueNumbers(body, repo)) {
    const subject = `イシュー #${String(issueNumber)}`;
    let labels: string[];
    try {
      labels = labelNamesOf(api(`repos/${repo}/issues/${String(issueNumber)}`));
    } catch (error) {
      problems.push({
        subject,
        message: `GitHub から読めない（番号の書き間違いではないか）：${reasonOf(error)}`,
      });
      continue;
    }
    for (const message of checkLabels(labels)) problems.push({ subject, message });
  }
  return problems;
}

function ghApi(path: string): unknown {
  const output = execFileSync('gh', ['api', path], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const parsed: unknown = JSON.parse(output);
  return parsed;
}

function main(env: NodeJS.ProcessEnv): number {
  const repo = env.GITHUB_REPOSITORY;
  const number = env.PR_NUMBER;

  const invalid: string[] = [];
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo))
    invalid.push('GITHUB_REPOSITORY（owner/repo の形）');
  if (!number || !/^\d+$/.test(number)) invalid.push('PR_NUMBER（PR の番号）');
  if (invalid.length > 0 || !repo || !number) {
    console.error(`環境変数が足りないか、形が違います：${invalid.join('、')}`);
    return 1;
  }

  let problems: Problem[];
  try {
    problems = collectProblems(repo, Number(number), ghApi);
  } catch (error) {
    console.error(`ラベルを検査できません（GitHub から読めません）：${reasonOf(error)}`);
    return 1;
  }

  if (problems.length === 0) {
    console.log(`ラベルの検査に合格しました（PR #${number}）。`);
    return 0;
  }
  // 標準出力に出す。Actions は、標準出力の ::error:: を、実行の画面の注釈にする
  for (const problem of problems) {
    console.log(`::error::${problem.subject}: ${problem.message}`);
  }
  console.log(
    'ラベルの規則は docs/07-implementation-plan.md の §1.2「ラベル」にあります。PR のラベルを貼ると、この検査は自動でやり直されます（イシューのラベルを貼ったときは、Actions の画面から再実行します）。',
  );
  return 1;
}

if (import.meta.main) {
  process.exitCode = main(process.env);
}
