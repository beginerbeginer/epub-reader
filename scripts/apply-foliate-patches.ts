// foliate-js へのパッチを、vendor/foliate-js に当てる（詳細設計§3.3、環境構築・ビルド手順書§3・§6.3）。
//
// 使い方：node scripts/apply-foliate-patches.ts [ルート]
// ルートを省略すると、このリポジトリのルート。pnpm dev・dev:web・build の前に、pnpm patches:apply が動かす。
//
// 動き：
//   1. patches/foliate-js/ の NNNN-<名前>.patch を、名前の順に並べる。1つも無ければ、何も出さずに終わる
//   2. すべてのパッチの名前と記録（先頭の「理由:」「試験:」）を確かめる。1つでも不備があれば、何も当てずに失敗する
//   3. vendor/foliate-js（サブモジュール）が取得済みか確かめる
//   4. 当て済みのパッチを見分ける。固定したコミットに、パッチを先頭から順に、一時的な索引（別のファイル）の上だけで
//      当てて、各段階（パッチを k 個当てた状態）の、あるべき姿を作る。作業ツリーのうち、パッチが触るファイルの
//      中身（git が記録する形のハッシュ）と実行権限を、各段階と比べて、一致する一番先の段階までを、当て済みとして
//      飛ばす。どの段階とも一致しなければ、何も当てずに失敗する（パッチ以外の変更があるか、当てたあとでパッチを変えた）。
//      git が記録するのはファイルとリンクだけなので、フォルダは、そのパスにファイルが無いのと同じに数える
//   5. 残りのパッチを、順に、git apply で当てる。当たらないパッチで止まる
//
// あえてやらないこと：
//   - 逆向きに当たるか（git apply --check --reverse）で、当て済みを見分ける。あとのパッチが同じ行を変えていると、
//     手前のパッチの結果が作業ツリーに残っていないので、当て済みと分からず、2回目の実行が止まる。実行権限だけを変える
//     パッチは、当てる前でも、git が警告を出すだけで「逆向きに当たる」ので、当て済みに見えてしまう
//   - パッチを1つずつ独立に見分けること。パッチは、前のパッチを当てた結果が土台なので、先頭から順に当たっているか、
//     つまり段階のどれかか、だけを見る。手前が当たっていないのに、あとだけ当たっている状態は、受け入れずに止める
//   - サブモジュール自身の索引（.git の index）に当てる（git apply --index、--cached）。索引に差分が残ると、
//     サブモジュールでの git status の表示が変わり、docs/10 §6.3 の「checkout -- . で捨てる」が、パッチを捨てなくなる。
//     そのため、使い捨ての索引を別のファイル（GIT_INDEX_FILE）にして、その上だけで当てる。終われば消す
//   - vendor/foliate-js を元に戻す（git checkout、reset、clean）。失敗したときも、何も消さない。
//     パッチを外したいときは、利用者が自分で git -C vendor/foliate-js checkout -- . を実行する（docs/10 §6.3）。
//     どの段階とも一致しないときも、手の変更を消さずに、確かめて捨てる方法を案内するだけにする
//   - git apply --reject と --3way。当たらないパッチが、.rej や衝突の印を残して、中途半端な状態を作る。
//     git apply は、1つのパッチの中では「すべて当たる」か「何も変わらない」かのどちらかになる
//   - 失敗したときに、そこまでに当てたパッチを外す。次に動かすとき、当て済みは飛ばすので、直して動かし直せば続きから進む
//   - git の設定への依存。--whitespace=nowarn で、apply.whitespace の設定を打ち消す（fix は、当てるときに
//     行末の空白を削り、パッチの結果が上流の編集とずれて、「当て済みか」の見分けも外れる）
//   - vendor/foliate-js の「変更あり」の表示を隠す（.gitmodules の ignore = dirty）。パッチを当てると変更ありに
//     なるが、隠すと、パッチ以外の直接編集（CLAUDE.md の規則5）に気づけなくなる
//   - 試験の中身の検査。「試験:」は、ファイルがあることだけを見る。そのファイルが本当にパッチを守っているかは、
//     レビューで見る
//   - GIT_DIR などの環境変数の掃除。フックの中から動かす想定がない

import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
  type Stats,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

/** NNNN-<名前>.patch。<名前>は、半角の小文字・数字・ハイフン（ハイフンで始まらず、終わらず、続かない） */
const PATCH_NAME = /^(\d{4})-[a-z0-9]+(?:-[a-z0-9]+)*\.patch$/;

/** 差分の本体が始まる行。これより前が、先頭の説明と記録。git diff の形式（diff --git）のパッチだけを想定する */
const BODY_START = 'diff ';

// コロンは、半角でも全角でもよい。全角で書いて「行が無い」と言われるのは、分かりにくい
const REASON_LINE = /^理由[:：]\s*(.*?)\s*$/;
const TEST_LINE = /^試験[:：]\s*(.*?)\s*$/;

const SUBMODULE_HINT = 'git submodule update --init --recursive';

/** 利用者に見せる失敗。メッセージをそのまま出す */
class Refusal extends Error {}

export function defaultRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..');
}

interface PatchRecord {
  /** 「理由:」の行の値。行が無ければ undefined */
  readonly reason: string | undefined;
  /** 「試験:」の行の値。行の数だけ並ぶ */
  readonly tests: readonly string[];
}

function readRecord(text: string): PatchRecord {
  let reason: string | undefined;
  const tests: string[] = [];
  for (const line of text.split('\n')) {
    if (line.startsWith(BODY_START)) break;
    const reasonValue = REASON_LINE.exec(line)?.[1];
    if (reasonValue !== undefined) reason = reasonValue;
    const testValue = TEST_LINE.exec(line)?.[1];
    if (testValue !== undefined) tests.push(testValue);
  }
  return { reason, tests };
}

interface Problem {
  readonly subject: string;
  readonly message: string;
}

function nameProblems(names: readonly string[]): Problem[] {
  const problems: Problem[] = [];
  const byNumber = new Map<string, string[]>();
  for (const name of names) {
    const number = PATCH_NAME.exec(name)?.[1];
    if (number === undefined) {
      problems.push({
        subject: name,
        message:
          '名前が NNNN-<名前>.patch の形ではありません（例：0001-vertical-scroll.patch。<名前>は半角の小文字・数字・ハイフン）',
      });
      continue;
    }
    byNumber.set(number, [...(byNumber.get(number) ?? []), name]);
  }
  for (const [number, sameNumber] of byNumber) {
    if (sameNumber.length > 1) {
      problems.push({
        subject: sameNumber.join('、'),
        message: `番号 ${number} が重複しています（適用の順が決まりません）`,
      });
    }
  }
  return problems;
}

function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() === true;
}

function testProblem(root: string, value: string): string | undefined {
  if (value === '') return '「試験:」が空です。このパッチを守る試験のファイルを書いてください';
  const path = resolve(root, value);
  if (relative(root, path).split(sep)[0] === '..') {
    return `「試験:」の ${value} が、リポジトリの外を指しています`;
  }
  if (!isFile(path)) return `「試験:」の ${value} が見つかりません`;
  return undefined;
}

function recordProblems(root: string, name: string, text: string): Problem[] {
  const { reason, tests } = readRecord(text);
  const messages: (string | undefined)[] = [];
  if (reason === undefined) {
    messages.push(
      'パッチの先頭に「理由:」の行がありません。なぜ foliate-js を変える必要があるかを書いてください',
    );
  } else if (reason === '') {
    messages.push('「理由:」が空です。なぜ foliate-js を変える必要があるかを書いてください');
  }
  if (tests.length === 0) {
    messages.push(
      'パッチの先頭に「試験:」の行がありません。このパッチを守る試験のファイルを、リポジトリのルートからのパスで書いてください',
    );
  }
  for (const value of tests) messages.push(testProblem(root, value));
  return messages.flatMap((message) => (message === undefined ? [] : [{ subject: name, message }]));
}

/** .patch のファイル名だけを、名前の順に並べる。readdir が返す順は、ファイルシステム次第なので頼らない */
export function sortedPatchNames(names: readonly string[]): string[] {
  return names.filter((name) => name.endsWith('.patch')).sort();
}

function patchNames(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return sortedPatchNames(readdirSync(directory));
}

interface GitOptions {
  /** 環境変数。省略すると、このプロセスのもの */
  readonly env?: NodeJS.ProcessEnv;
  /** 標準入力に渡す文字列 */
  readonly input?: string;
}

/** vendor/foliate-js の中で git を動かす。git を起動できなかったときだけ例外にし、終了コードは呼び出し側が見る */
function git(vendor: string, args: readonly string[], options: GitOptions = {}) {
  const result = spawnSync('git', ['-C', vendor, ...args], {
    encoding: 'utf8',
    env: options.env,
    input: options.input,
  });
  if (result.error) throw new Refusal(`git を実行できません：${result.error.message}`);
  return result;
}

/** git が失敗したら、その説明を付けて例外にする。成功したら、標準出力を返す */
function gitOutput(vendor: string, args: readonly string[], options: GitOptions = {}): string {
  const result = git(vendor, args, options);
  if (result.status !== 0) {
    throw new Refusal(`git ${args.join(' ')} に失敗しました。\n${result.stderr.trim()}`);
  }
  return result.stdout;
}

/** ファイル1つの状態。mode は git の表記（100644、100755、120000）、id は中身のハッシュ */
interface FileState {
  readonly mode: string;
  readonly id: string;
}

/** ファイルの状態。ファイルが無いときは undefined */
type Slot = FileState | undefined;

/** 固定したコミットとの違い1件。before は固定したコミットでの状態、after は段階の状態 */
interface RawChange {
  readonly before: Slot;
  readonly after: Slot;
}

/** 固定したコミットとの違いを、ファイルの名前ごとに持つ */
type Stage = ReadonlyMap<string, RawChange>;

const NO_MODE = '000000';
const RAW_META = /^:(\d{6}) (\d{6}) ([0-9a-f]+) ([0-9a-f]+) [A-Z]$/;

function slot(mode: string, id: string): Slot {
  return mode === NO_MODE ? undefined : { mode, id };
}

/**
 * git diff-index --raw -z の出力を読む。1件は「:旧mode 新mode 旧id 新id 種別」と「名前」を、NULで区切って並べる。
 * diff-index は、-M を付けない限り名前の変更を探さない（diff.renames の設定にも左右されない。設定が効くのは git diff などの
 * 上位のコマンドだけ）ので、名前の変更は、消した名前と足した名前の2件になる。id も、全桁で出る（--abbrev を付けない限り）。
 * 想定と違う形（名前の変更を表す R100 など）が来たときは、読み違えずに、例外にする
 */
export function parseRawChanges(output: string): Map<string, RawChange> {
  const fields = output.split('\0');
  if (fields.pop() !== '') throw new Refusal(`git diff-index の出力を読めません：${output}`);
  const changes = new Map<string, RawChange>();
  for (let index = 0; index < fields.length; index += 2) {
    const [, oldMode, newMode, oldId, newId] = RAW_META.exec(fields[index] ?? '') ?? [];
    const path = fields[index + 1];
    if (
      oldMode === undefined ||
      newMode === undefined ||
      oldId === undefined ||
      newId === undefined ||
      path === undefined ||
      path === ''
    ) {
      throw new Refusal(`git diff-index の出力を読めません：${output}`);
    }
    changes.set(path, { before: slot(oldMode, oldId), after: slot(newMode, newId) });
  }
  return changes;
}

/**
 * 固定したコミットにパッチを順に当てて、各段階（先頭から k 個を当てた状態）の、固定したコミットとの違いを作る。
 * 当てるのは、使い捨ての索引の上だけで、作業ツリーにも、サブモジュールの索引にも触れない。
 * 当たらないパッチがあれば、そこで止める（それ以降の段階は作れない）。当たらないことは、次の本当の適用が、名前を示して知らせる
 */
function simulateStages(vendor: string, patches: readonly string[]): Stage[] {
  const scratch = mkdtempSync(join(tmpdir(), 'foliate-patches-'));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index') };
    gitOutput(vendor, ['read-tree', 'HEAD'], { env });
    const stages: Stage[] = [new Map()];
    for (const patch of patches) {
      const applied = git(vendor, ['apply', '--cached', '--whitespace=nowarn', patch], { env });
      if (applied.status !== 0) break;
      const raw = gitOutput(vendor, ['diff-index', '--cached', '--raw', '-z', 'HEAD'], { env });
      stages.push(parseRawChanges(raw));
    }
    return stages;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * パスの状態を、リンクを辿らずに読む。何も無ければ undefined。
 * 親が通常ファイルのとき（foo がファイルのときの foo/bar）は、ENOENT でなく ENOTDIR になる。
 * lstatSync の throwIfNoEntry: false は ENOENT しか抑えないので、ここで両方を「何も無い」にする
 */
function lstatIfExists(file: string): Stats | undefined {
  try {
    return lstatSync(file);
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    ) {
      return undefined;
    }
    throw error;
  }
}

/**
 * 作業ツリーにある、ファイル1つの状態。git が記録するのと同じ形にする。
 * 中身は git hash-object のハッシュ（git status と同じく、改行の変換などの設定（.gitattributes、core.autocrlf）を
 * 戻した形で数える。生のバイト列で数えると、eol=crlf の設定がある checkout 直後から、どの段階とも一致しなくなる）。
 * mode は、git と同じく、所有者の実行権限だけを見て、100644 か 100755 にする
 */
function worktreeSlot(vendor: string, path: string): Slot {
  const file = join(vendor, path);
  const stat = lstatIfExists(file);
  if (stat === undefined) return undefined;
  if (stat.isSymbolicLink()) {
    // リンクの中身は、リンク先の名前の文字列。git は、その文字列を、ファイルの中身として記録する。
    // ファイルの名前を渡すと、リンクの先の中身を数えてしまうので、標準入力で渡す
    const id = gitOutput(vendor, ['hash-object', '--stdin'], { input: readlinkSync(file) });
    return { mode: '120000', id: id.trim() };
  }
  // git が記録するのは、通常ファイルとリンクだけ。フォルダは、中のファイルを記録するだけで、フォルダ自身は記録しない
  // （foo/bar を持つフォルダ foo があることは、ファイル foo があることではない）。名前付きパイプなども記録しない。
  // これらは、そのパスにファイルが無いのと同じに数える。こうしないと、ファイルを消してフォルダを足す（またはその逆の）
  // パッチが、何も当てていない状態でも、どの段階とも一致しなくなる。フォルダの中のファイルは、それぞれのパスで比べる
  if (!stat.isFile()) return undefined;
  const id = gitOutput(vendor, ['hash-object', '--', path]);
  return { mode: (stat.mode & 0o100) === 0 ? '100644' : '100755', id: id.trim() };
}

function sameSlot(a: Slot, b: Slot): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.mode === b.mode && a.id === b.id;
}

function mismatchMessage(applied: number, paths: readonly string[]): string {
  const nearest =
    applied === 0 ? '何も当てていない状態' : `パッチ ${String(applied)} 個を当てた状態`;
  return [
    'vendor/foliate-js の状態が、固定したコミットにパッチを先頭から順に当てた、どの段階とも一致しません。何も当てていません。',
    `一番近い段階（${nearest}）と、違うファイル：`,
    ...paths.map((path) => `  ${path}`),
    'パッチ以外の変更が残っているか、当てたあとでパッチを変えたのかもしれません。次で内容を確かめてください：',
    '  git -C vendor/foliate-js diff',
    '捨ててよければ、次を実行してから、やり直してください：',
    '  git -C vendor/foliate-js checkout -- .',
    'パッチが新しいファイルを足していたときは、続けて次も実行してください（未追跡のファイルが消えます）：',
    '  git -C vendor/foliate-js clean -fd',
    '詳しくは docs/10-setup-build.md §6.3。',
  ].join('\n');
}

/**
 * すでに当たっているパッチの数（先頭から数えて）を返す。
 * パッチが触るファイルの状態（中身と実行権限）が、パッチを k 個当てた段階と一致する、一番大きい k。
 * どの段階とも一致しなければ、手を加えた状態なので、例外にする
 */
function countApplied(vendor: string, patches: readonly string[]): number {
  const stages = simulateStages(vendor, patches);
  const paths = [...new Set(stages.flatMap((stage) => [...stage.keys()]))].sort();
  // 固定したコミットでの状態。どの段階の before も同じなので、どれを使ってもよい
  const origin = new Map<string, Slot>();
  for (const stage of stages) {
    for (const [path, change] of stage) origin.set(path, change.before);
  }
  const actual = new Map(paths.map((path) => [path, worktreeSlot(vendor, path)] as const));

  const candidates = stages.map((stage, applied) => ({
    applied,
    differing: paths.filter((path) => {
      const change = stage.get(path);
      const expected = change === undefined ? origin.get(path) : change.after;
      return !sameSlot(expected, actual.get(path));
    }),
  }));
  const matching = candidates.findLast((candidate) => candidate.differing.length === 0);
  if (matching !== undefined) return matching.applied;
  // 違うファイルが一番少ない段階を示す。同じ数なら、先の段階（スクリプトは、当て終えた状態に整えるため）
  const nearest = candidates.reduce((best, candidate) =>
    candidate.differing.length <= best.differing.length ? candidate : best,
  );
  throw new Refusal(mismatchMessage(nearest.applied, nearest.differing));
}

function run(args: readonly string[]): number {
  const { positionals } = parseArgs({ args: [...args], allowPositionals: true });
  if (positionals.length > 1) throw new Refusal('引数は、ルート（省略できる）の1つだけです');
  const root = resolve(positionals[0] ?? defaultRoot());
  const patchesDirectory = join(root, 'patches', 'foliate-js');
  const vendor = join(root, 'vendor', 'foliate-js');

  const names = patchNames(patchesDirectory);
  if (names.length === 0) return 0;

  const problems = [
    ...nameProblems(names),
    ...names.flatMap((name) =>
      recordProblems(root, name, readFileSync(join(patchesDirectory, name), 'utf8')),
    ),
  ];
  if (problems.length > 0) {
    const lines = problems.map((problem) => `  ${problem.subject}：${problem.message}`);
    throw new Refusal(
      `パッチに不備があります。何も当てていません。\n${lines.join('\n')}\nパッチの書き方：docs/03-detailed-design.md §3.3`,
    );
  }

  // 取得していないサブモジュールの空のフォルダは、親のリポジトリの中にある。サブモジュール自身の .git が
  // 無いまま git apply を動かすと、親のリポジトリのファイルに当たりかねない
  if (!existsSync(join(vendor, '.git'))) {
    throw new Refusal(
      `vendor/foliate-js が空です（サブモジュールを取得していません）。次を実行してから、やり直してください：${SUBMODULE_HINT}`,
    );
  }

  const appliedCount = countApplied(
    vendor,
    names.map((name) => join(patchesDirectory, name)),
  );
  for (const [index, name] of names.entries()) {
    if (index < appliedCount) {
      console.log(`適用済みです（飛ばします）：${name}`);
      continue;
    }
    const applied = git(vendor, ['apply', '--whitespace=nowarn', join(patchesDirectory, name)]);
    if (applied.status !== 0) {
      throw new Refusal(
        `パッチ ${name} が、vendor/foliate-js に当たりません。\n${applied.stderr.trim()}\nfoliate-js のコミットを上げたあとなら、パッチを作り直してください（docs/10-setup-build.md §6.3）。`,
      );
    }
    console.log(`適用しました：${name}`);
  }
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
