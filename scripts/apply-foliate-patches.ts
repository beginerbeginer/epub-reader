// foliate-js へのパッチを、vendor/foliate-js に当てる（詳細設計§3.3、環境構築・ビルド手順書§3・§6.3）。
//
// 使い方：node scripts/apply-foliate-patches.ts [ルート]
// ルートを省略すると、このリポジトリのルート。pnpm dev・dev:web・build の前に、pnpm patches:apply が動かす。
//
// 動き：
//   1. patches/foliate-js/ の NNNN-<名前>.patch を、名前の順に並べる。1つも無ければ、何も出さずに終わる
//   2. すべてのパッチの名前と記録（先頭の「理由:」「試験:」）を確かめる。1つでも不備があれば、何も当てずに失敗する
//   3. vendor/foliate-js（サブモジュール）が取得済みか確かめる
//   4. 順に当てる。すでに当たっているパッチは飛ばす（逆向きに当たるかで見分ける）。当たらないパッチで止まる
//
// あえてやらないこと：
//   - vendor/foliate-js を元に戻す（git checkout、reset、clean）。失敗したときも、何も消さない。
//     パッチを外したいときは、利用者が自分で git -C vendor/foliate-js checkout -- . を実行する（docs/10 §6.3）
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
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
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

function gitApply(vendor: string, patch: string, ...flags: string[]) {
  const result = spawnSync('git', ['-C', vendor, 'apply', '--whitespace=nowarn', ...flags, patch], {
    encoding: 'utf8',
  });
  if (result.error) throw new Refusal(`git を実行できません：${result.error.message}`);
  return result;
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

  for (const name of names) {
    const patch = join(patchesDirectory, name);
    if (gitApply(vendor, patch, '--check', '--reverse').status === 0) {
      console.log(`適用済みです（飛ばします）：${name}`);
      continue;
    }
    const applied = gitApply(vendor, patch);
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
