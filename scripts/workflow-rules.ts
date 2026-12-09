import { parse } from 'yaml';

// GitHub Actions のワークフロー（.github/workflows/*.yml）が守る約束 W-01〜W-08 の検査。
// 約束の一覧と理由は docs/10-setup-build.md §5.1。試験は scripts/workflow-rules.test.ts。
//
// actionlint のような外部のツールは使わない。Go の実行ファイルの取得が要り、版の固定とサプライチェーンの
// 管理が1つ増えるうえ、検査したいのは文法ではなく、このリポジトリ独自の約束だから。
// 逆に、検査できない書き方（式で組み立てた runs-on など）は、見逃さずに違反として扱う。

export interface Violation {
  readonly rule: string;
  readonly message: string;
}

type Mapping = Record<string, unknown>;

function isMapping(value: unknown): value is Mapping {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? (value as unknown[]) : [];
}

function jobsOf(doc: Mapping): [string, Mapping][] {
  const jobs = doc.jobs;
  if (!isMapping(jobs)) return [];
  return Object.entries(jobs).filter((entry): entry is [string, Mapping] => isMapping(entry[1]));
}

// ジョブの uses は、ほかのワークフローを呼ぶ書き方。この形のジョブには runs-on も timeout-minutes も書けない
function isReusableCall(job: Mapping): boolean {
  return typeof job.uses === 'string';
}

// 完全な40桁のコミットSHAで固定した指定。ローカルのアクション（./）は固定の対象外
const pinned = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_./-]+)?@[0-9a-f]{40}$/;
const versionComment = /^v\d+\.\d+\.\d+(?:\s|$)/;
const usesLine = /^\s*(?:-\s+)?uses:\s*(\S+?)(?:\s+#\s*(.*?))?\s*$/;

function unquote(text: string): string {
  return text.replace(/^(['"])(.*)\1$/, '$2');
}

// macOS の標準ランナーで Apple Silicon（arm64）なのは、macos-14 以降の「macos-<主版>」だけ。
// -intel は Intel、-large は Intel の大きなランナー、-xlarge は有料の大きなランナー。macos-13 以前は Intel
function isAppleSiliconStandard(label: string): boolean {
  const major = /^macos-(\d+)$/.exec(label)?.[1];
  return major !== undefined && Number(major) >= 14;
}

function triggersOf(doc: Mapping): string[] {
  const on = doc.on;
  if (typeof on === 'string') return [on];
  if (Array.isArray(on)) return (on as unknown[]).filter((t): t is string => typeof t === 'string');
  if (isMapping(on)) return Object.keys(on);
  return [];
}

// `pnpm <名前>` と `pnpm run <名前>` の「名前」を取り出す。`pnpm install` と `pnpm exec` は組み込みの命令なので除く。
// 行頭の環境変数の代入（FOO=1 pnpm build）は読み飛ばす。シェルの制御構文（if・for）の中は読まない。
// 複雑な処理は、ワークフローに書かず、scripts/ のスクリプトにする
function pnpmScriptsCalled(run: string): string[] {
  const names: string[] = [];
  for (const raw of run.split(/\r?\n|&&|\|\||[;|]/)) {
    const segment = raw.trim().replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, '');
    if (!/^pnpm(?:\s|$)/.test(segment)) continue;
    const tokens = segment.split(/\s+/);
    const first = tokens[1];
    if (first === 'install' || first === 'exec') continue;
    names.push((first === 'run' ? tokens[2] : first) ?? '');
  }
  return names;
}

export function checkWorkflow(
  file: string,
  text: string,
  scriptNames: ReadonlySet<string>,
): Violation[] {
  let doc: unknown;
  try {
    doc = parse(text);
  } catch {
    return [{ rule: 'YAML', message: `${file}: YAML として読めない` }];
  }
  if (!isMapping(doc)) {
    return [{ rule: 'YAML', message: `${file}: ワークフローがマップになっていない` }];
  }

  const violations: Violation[] = [];
  const add = (rule: string, where: string, detail: string): void => {
    violations.push({ rule, message: `${file}: ${rule} ${where}: ${detail}` });
  };

  // W-04
  if (triggersOf(doc).includes('pull_request_target')) {
    add(
      'W-04',
      'on',
      'pull_request_target を使わない（フォークからの PR のコードが、書き込み権限つきで動くため）',
    );
  }

  // W-03（最上位）
  const top = doc.permissions;
  const topKeys = isMapping(top) ? Object.keys(top) : [];
  if (!(isMapping(top) && topKeys.length === 1 && top.contents === 'read')) {
    add('W-03', 'permissions', '最上位の permissions は `contents: read` だけにする');
  }

  for (const [jobId, job] of jobsOf(doc)) {
    const where = `jobs.${jobId}`;

    // W-03（ジョブ）。書き込みは、必要なものだけを名前で書くのは認める。write-all・read-all は認めない
    if (typeof job.permissions === 'string') {
      add(
        'W-03',
        `${where}.permissions`,
        `${job.permissions} は広すぎる。必要な権限だけを名前で書く`,
      );
    }

    if (isReusableCall(job)) {
      // W-02（再利用するワークフローの呼び出し）
      const ref = job.uses as string;
      if (!ref.startsWith('./') && !pinned.test(ref)) {
        add('W-02', `${where}.uses`, `${ref} をコミットの完全なSHAで固定する`);
      }
      continue;
    }

    // W-01
    const runsOn = job['runs-on'];
    if (runsOn === undefined) {
      add('W-01', where, 'runs-on が無い');
    } else if (typeof runsOn !== 'string' || !/^[a-z0-9][a-z0-9.-]*$/.test(runsOn)) {
      add(
        'W-01',
        `${where}.runs-on`,
        '版つきの名前を文字列で直接書く（式・ラベルの配列は検査できない）',
      );
    } else if (/(^|-)latest($|-)/.test(runsOn) || !/\d/.test(runsOn)) {
      add(
        'W-01',
        `${where}.runs-on`,
        `${runsOn} は版つきの名前ではない（ubuntu-24.04 のように書く）`,
      );
    } else if (runsOn.startsWith('macos') && !isAppleSiliconStandard(runsOn)) {
      add(
        'W-08',
        `${where}.runs-on`,
        `${runsOn} は Apple Silicon の標準ランナーではない（macos-26 のように書く）`,
      );
    }

    // W-06
    if (job['timeout-minutes'] === undefined) {
      add('W-06', where, 'timeout-minutes が無い');
    }

    asArray(job.steps).forEach((step, index) => {
      if (!isMapping(step)) return;
      const at = `${where}.steps[${String(index)}]`;
      const uses = typeof step.uses === 'string' ? step.uses : undefined;

      // W-02（コミットのSHAで固定。版のコメントは、下で行ごとに見る）
      if (uses !== undefined && !uses.startsWith('./') && !pinned.test(uses)) {
        add('W-02', `${at}.uses`, `${uses} をコミットの完全なSHAで固定する`);
      }

      // W-07
      const withMap = isMapping(step.with) ? step.with : {};
      if (uses?.startsWith('actions/setup-node@') === true) {
        if ('node-version' in withMap) {
          add(
            'W-07',
            `${at}.with`,
            'node-version を直書きしない。node-version-file: .node-version を使う',
          );
        } else if (withMap['node-version-file'] !== '.node-version') {
          add('W-07', `${at}.with`, 'Node.js の版は node-version-file: .node-version から読む');
        }
      }
      if (uses?.startsWith('pnpm/action-setup@') === true && 'version' in withMap) {
        add(
          'W-07',
          `${at}.with`,
          'pnpm の版を直書きしない。package.json の packageManager から読む',
        );
      }

      // W-05
      if (typeof step.run === 'string') {
        for (const name of pnpmScriptsCalled(step.run)) {
          if (!scriptNames.has(name)) {
            add('W-05', `${at}.run`, `pnpm ${name} は package.json の scripts に無い`);
          }
        }
      }
    });
  }

  // W-02（版のコメント）。コメントは構文木に残らないので、元の行を見る
  for (const line of text.split(/\r?\n/)) {
    const match = usesLine.exec(line);
    const ref = match?.[1] === undefined ? undefined : unquote(match[1]);
    if (ref === undefined || !pinned.test(ref)) continue;
    if (!versionComment.test(match?.[2] ?? '')) {
      add('W-02', 'uses', `${ref} の行のコメントに、固定した版（# v7.0.1 のような形）を書く`);
    }
  }

  return violations;
}
