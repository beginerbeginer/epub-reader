import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

// Git のタグを、注釈つきで作り、origin に push する（docs/09-release-management.md §3）。
// 使い方：node scripts/make-tag.ts <タグ名> <コミット> --title <題名> [--issue N] [--pr N]... [--note 文]... [--dry-run]
// 例：node scripts/make-tag.ts m0-05-done 1a2b3c4 --title "CIの設定" --issue 10 --pr 28 --pr 29 --pr 30
// 利用者の指示（2026-12-09）：タグは Claude が付ける。試験は scripts/make-tag.test.ts（本物の git で動かす）。
//
// 採らなかったこと：
//  - 軽量タグ（git tag <名前>）。作った人・日時・説明が残らず、どのPRまでを含む記録点かが読めない。
//    `git describe` も、既定では注釈つきのタグだけを見る。
//  - 既存のタグの上書き（--force）と、手元のタグの同期（fetch --tags）による重複の確認。タグは動かさない
//    （docs/09 §3）。同じ名前があれば、手元にもリモートにも、作らずに止める。リモートの有無は、手元の
//    取得の状態に左右されないよう、ls-remote で直接尋ねる。
//  - main に入っていないコミットへのタグ。「どこまで完了したか」の記録が、マージされなかった作業を指すと
//    嘘になる。fetch で origin/main を新しくしてから、祖先かどうかを見る。
//  - REST API（git/tags と git/refs の2回の呼び出し）でのタグの作成。git push で足りる。2回に分けると、
//    途中で失敗したときにタグのオブジェクトだけが残る。
//  - 依存の版を、いまの作業ツリーから読むこと。あとから遡ってタグを付けるときに、その時点の版と違う版が
//    書かれてしまう。タグを付けるコミットの中身（git show、git ls-tree）から読む。
//  - 変更履歴（CHANGELOG.md）と、タグ名の一致の検査。M0-10 の scripts/check-version.ts が受け持つ。ここでは、
//    リリースのタグを作る瞬間に、package.json の版との食い違いだけを止める。

export type TagKind = 'release' | 'rc' | 'milestone' | 'task';

export interface Classified {
  readonly kind: TagKind;
  /** メッセージの1行目の見出し（例：`M0-05 完了`、`v0.1.0`） */
  readonly heading: string;
  /** マイルストーンとタスクの段階（例：`M0`） */
  readonly stage?: string;
  /** リリースと試験的な版の版（例：`0.1.0`、`0.1.0-rc.1`） */
  readonly version?: string;
}

// 先頭に0を付けない数（セマンティックバージョニングの規則）
const NUMBER = '(?:0|[1-9]\\d*)';
const RELEASE = new RegExp(`^v(${NUMBER}\\.${NUMBER}\\.${NUMBER})$`);
const RC = new RegExp(`^v(${NUMBER}\\.${NUMBER}\\.${NUMBER}-rc\\.[1-9]\\d*)$`);
const MILESTONE = new RegExp(`^m(${NUMBER})-done$`);
// タスクID（M0-05、M1-07a）は、小文字で書く。番号は2桁、枝番は小文字1字（実装計画§2）
const TASK = new RegExp(`^m(${NUMBER})-(\\d{2}[a-z]?)-done$`);

/** タグの名前が、リリース・試験的な版・マイルストーン・タスクのどれかを判定する。どれでもなければ undefined */
export function classifyTag(name: string): Classified | undefined {
  const release = RELEASE.exec(name)?.[1];
  if (release !== undefined) return { kind: 'release', heading: name, version: release };

  const rc = RC.exec(name)?.[1];
  if (rc !== undefined) return { kind: 'rc', heading: name, version: rc };

  const milestone = MILESTONE.exec(name)?.[1];
  if (milestone !== undefined) {
    return { kind: 'milestone', heading: `M${milestone} 完了`, stage: `M${milestone}` };
  }

  const task = TASK.exec(name);
  if (task?.[1] !== undefined && task[2] !== undefined) {
    return { kind: 'task', heading: `M${task[1]}-${task[2]} 完了`, stage: `M${task[1]}` };
  }
  return undefined;
}

export interface MessageInput {
  readonly tag: Classified;
  readonly title: string;
  /** タグを付けるコミットの完全な SHA */
  readonly commit: string;
  readonly electron: string | undefined;
  readonly foliate: string | undefined;
  readonly issue: number | undefined;
  readonly prs: readonly number[];
  readonly notes: readonly string[];
}

/** 注釈つきタグのメッセージ。版・完了した段階・固定した主な依存の版を書く（docs/09 §3） */
export function buildMessage(input: MessageInput): string {
  const { tag } = input;
  const lines: string[] = [`${tag.heading}：${input.title}`, ''];
  if (tag.stage !== undefined) lines.push(`段階: ${tag.stage}`);
  if (tag.version !== undefined) lines.push(`版: ${tag.version}`);
  if (input.issue !== undefined) lines.push(`イシュー: #${String(input.issue)}`);
  if (input.prs.length > 0) {
    lines.push(`PR: ${input.prs.map((number) => `#${String(number)}`).join('、')}`);
  }
  lines.push(`対象のコミット: ${input.commit}`);
  lines.push(
    `固定した依存: Electron ${input.electron ?? '未導入'}、foliate-js ${input.foliate ?? '未導入'}`,
  );
  lines.push(...input.notes);
  return `${lines.join('\n')}\n`;
}

/** 入力の誤りなど、利用者に伝えて終わる失敗 */
class Refusal extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stderrOf(error: unknown): string {
  if (isRecord(error) && typeof error.stderr === 'string' && error.stderr.trim() !== '') {
    return error.stderr.trim();
  }
  return error instanceof Error ? error.message : String(error);
}

function git(args: readonly string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** 失敗したら undefined（終了コードが0以外、または出力が空） */
function tryGit(args: readonly string[]): string | undefined {
  try {
    return git(args);
  } catch {
    return undefined;
  }
}

/** コミットの中のファイル。無ければ undefined */
function fileAt(commit: string, path: string): string | undefined {
  return tryGit(['show', `${commit}:${path}`]);
}

function packageJsonAt(commit: string): Record<string, unknown> | undefined {
  const text = fileAt(commit, 'package.json');
  if (text === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function electronVersionOf(pkg: Record<string, unknown> | undefined): string | undefined {
  for (const section of ['devDependencies', 'dependencies']) {
    const dependencies = pkg?.[section];
    const version = isRecord(dependencies) ? dependencies.electron : undefined;
    if (typeof version === 'string') return version;
  }
  return undefined;
}

/** サブモジュール（gitlink）が指すコミット。まだ入っていなければ undefined */
function foliatePinAt(commit: string): string | undefined {
  const entry = tryGit(['ls-tree', commit, '--', 'vendor/foliate-js']);
  return /^160000 commit ([0-9a-f]{40})\t/.exec(entry ?? '')?.[1];
}

function parseNumber(option: string, text: string): number {
  if (!/^[1-9]\d*$/.test(text)) {
    throw new Refusal(`${option} は、番号（数字）で渡してください：${JSON.stringify(text)}`);
  }
  return Number(text);
}

function singleLine(option: string, text: string): string {
  if (text.trim() === '' || /[\r\n]/.test(text)) {
    throw new Refusal(`${option} は、空でない1行で渡してください`);
  }
  return text.trim();
}

function run(args: readonly string[]): number {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      title: { type: 'string' },
      issue: { type: 'string' },
      pr: { type: 'string', multiple: true },
      note: { type: 'string', multiple: true },
      'dry-run': { type: 'boolean' },
    },
  });

  const [name, commitArg, ...extra] = positionals;
  if (name === undefined || commitArg === undefined || extra.length > 0) {
    throw new Refusal('引数は、タグ名とコミットの2つです（例：m0-05-done 1a2b3c4 --title "…"）');
  }
  const tag = classifyTag(name);
  if (tag === undefined) {
    throw new Refusal(
      `タグの名前 ${JSON.stringify(name)} が、規則に合いません。リリース（v0.1.0）、試験的な版（v0.1.0-rc.1）、マイルストーン（m0-done）、タスク（m0-05-done、m1-07a-done）のどれかで書きます（docs/09 §3）`,
    );
  }
  if (values.title === undefined) throw new Refusal('--title（題名）が要ります');
  const title = singleLine('--title', values.title);
  const issue = values.issue === undefined ? undefined : parseNumber('--issue', values.issue);
  const prs = (values.pr ?? []).map((text) => parseNumber('--pr', text));
  const notes = (values.note ?? []).map((text) => singleLine('--note', text));

  // コミットを探す前に取得する。GitHub で squash マージしたコミットは、手元にまだ無い
  try {
    git(['fetch', '--quiet', 'origin', 'main']);
  } catch (error) {
    throw new Refusal(`origin/main を取得できません：${stderrOf(error)}`);
  }
  const commit = tryGit(['rev-parse', '--verify', '--quiet', `${commitArg}^{commit}`])?.trim();
  if (commit === undefined || commit === '') {
    throw new Refusal(`コミット ${commitArg} が見つかりません`);
  }
  const ancestry = spawnSync('git', ['merge-base', '--is-ancestor', commit, 'origin/main']);
  if (ancestry.status !== 0) {
    throw new Refusal(
      `コミット ${commit} は、origin/main に入っていません。マージされたコミットにだけ、タグを付けます`,
    );
  }

  const ref = `refs/tags/${name}`;
  if (tryGit(['rev-parse', '--verify', '--quiet', ref]) !== undefined) {
    throw new Refusal(`タグ ${name} は、手元にすでにあります。タグは動かしません（docs/09 §3）`);
  }
  if ((tryGit(['ls-remote', '--tags', 'origin', ref]) ?? '').trim() !== '') {
    throw new Refusal(`タグ ${name} は、origin にすでにあります。タグは動かしません（docs/09 §3）`);
  }

  const pkg = packageJsonAt(commit);
  if (tag.version !== undefined) {
    const actual = pkg?.version;
    if (actual !== tag.version) {
      throw new Refusal(
        `package.json の version（${typeof actual === 'string' ? actual : '読めない'}）が、タグの版（${tag.version}）と一致しません。リリースPRで版を上げてから、そのマージコミットに付けます`,
      );
    }
  }

  const message = buildMessage({
    tag,
    title,
    commit,
    electron: electronVersionOf(pkg),
    foliate: foliatePinAt(commit),
    issue,
    prs,
    notes,
  });
  if (values['dry-run'] === true) {
    console.log(`（--dry-run：タグは作りません）\nタグ ${name} → ${commit}\n\n${message}`);
    return 0;
  }

  // メッセージはファイルで渡す。引数に埋め込むと、1行目と本文の区切りや、先頭の # の扱いが、シェルと git に左右される
  const directory = mkdtempSync(join(tmpdir(), 'make-tag-'));
  try {
    const file = join(directory, 'message.txt');
    writeFileSync(file, message);
    git(['tag', '-a', name, commit, '-F', file]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }

  try {
    // 利用者の設定が push.followTags でも、作ったタグだけを押す。設定に任せると、手元に書きかけの
    // v* のタグがあるとき、版の検査を通さずに公開してしまう。--tags や --all のような、まとめて押す指定もしない
    git(['push', '--no-follow-tags', 'origin', ref]);
  } catch (error) {
    // 手元だけに残すと、次の実行が「手元にすでにある」で止まる。push できなかったタグは、取り消す
    tryGit(['tag', '-d', name]);
    throw new Refusal(`タグ ${name} を origin に push できませんでした：${stderrOf(error)}`);
  }
  console.log(
    `タグ ${name} を作って push しました（${tag.heading}：${title}、対象 ${commit.slice(0, 7)}）。`,
  );
  return 0;
}

function main(args: readonly string[]): number {
  try {
    return run(args);
  } catch (error) {
    console.error(`エラー：${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
