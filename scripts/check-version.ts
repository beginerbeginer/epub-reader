import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { type Classified, classifyTag, type TagKind } from './make-tag.ts';

// 版の検査：package.json の version、CHANGELOG.md、タグ名の、食い違いと書き間違いを見つける
// （リリース管理設計書§8.1。規則は V-1 から V-6）。
// 使い方：node scripts/check-version.ts [--tag <タグ名>] [--root <リポジトリの根>]
// （pnpm check:version。CI の Linux ジョブでは引数なし。リリースのタグを付ける前に、--tag を付けて動かす）
// 試験は scripts/check-version.test.ts。
//
// 読むのは、package.json の version と、CHANGELOG.md の見出しの行だけ。問題は、規則の番号つきで、すべて返す。
//
// 次のことは、あえてやらなかった。
// - 変更履歴の中身は、見ない。区分の下に箇条書きがあるか、データ形式の変更を書き漏らしていないかは、
//   機械では決まらない。リリースPRのレビューで見る（リリース管理設計書§6.2の4）。
// - Markdown を、パーサで読まない。見出しは、行頭の `##` か `###` と、空白（か行末）で続く行、コードブロックは、行頭
//   （字下げは許す）の ``` の行から次の ``` の行まで、とだけ読む。依存を足すほうが重い。`~~~` のコードブロックと、
//   字下げした見出し（`  ## …`）は、扱わない。この変更履歴は、どちらも使わない。字下げした見出しを見出しと読むと、
//   本文に書いた例の行を、拾ってしまう。
// - 日付が、今日以前かは、見ない（試験が、時計に左右される）。日付が、版の並びと合うかも見ない。古い系統の
//   保守版を、あとから出すことがある。実在しない日付（2月30日など）だけを、問題にする。
// - package.json の version が読めない（V-1）ときは、version と比べる V-4 と、V-6 の比べを、しない。V-1 を直すのが
//   先で、その食い違いまで重ねて示すと、直す手がかりが埋もれる。V-6 は、タグ名の形だけを見る。
//   同じ理由で、先頭の版の見出しの形が違う（V-3）ときも、V-4 と V-6 は、先頭の版と比べない。
// - 食い違いを、最初の1件で止めない。直す人が、何度も動かさずに済むように、すべて示す。自動で直さない。
//   どちらが正しいかは、人が決める。
// - Environment・parseOptions は、check-traceability.ts と同じ形を、写して書いた。共通のモジュールに括り出すのは、
//   3つ目の使い手が出てからにする。いま括り出すと、このPRが、別の検査の部品まで触ることになる。
// - 版の形の正規表現は、make-tag.ts の classifyTag と、別に持つ。classifyTag は、版の文字列を返すだけで、数を
//   取り出せない。2つが食い違わないことは、試験が、同じ入力を両方に通して確かめる。

// ---------------------------------------------------------------------------------------------
// 規則と、型
// ---------------------------------------------------------------------------------------------

/** 規則の番号（リリース管理設計書§8.1）。問題は、この順に並べる。 */
export const RULES = ['V-1', 'V-2', 'V-3', 'V-4', 'V-5', 'V-6'] as const;
export type Rule = (typeof RULES)[number];

/** 変更履歴の区分（リリース管理設計書§4）。 */
export const CATEGORIES = ['追加', '変更', '修正', '削除', 'セキュリティ', 'データ形式'] as const;

/** 変更履歴の、まだ版を付けていない変更の見出しの文（`## ` のあと）。 */
const UNRELEASED = '[Unreleased]';

/** 変更履歴に、版の見出しがまだ1つもないときの、package.json の version。 */
const INITIAL_VERSION = '0.0.0';

export interface Problem {
  readonly rule: Rule;
  readonly message: string;
}

export interface Input {
  readonly packageJson: string;
  readonly changelog: string;
  /** --tag で渡されたタグ名。なければ undefined（空の文字列は、タグ名として読む） */
  readonly tag: string | undefined;
}

export interface Result {
  readonly problems: readonly Problem[];
  /** package.json の version。版の形でなければ undefined */
  readonly packageVersion: string | undefined;
  /** 変更履歴の先頭の版。版の見出しがないか、先頭の見出しの版が読めなければ undefined */
  readonly changelogVersion: string | undefined;
  /** タグ名の種類。--tag がないか、どの形でもなければ undefined */
  readonly tagKind: TagKind | undefined;
}

// ---------------------------------------------------------------------------------------------
// 版
// ---------------------------------------------------------------------------------------------

export interface Version {
  readonly major: bigint;
  readonly minor: bigint;
  readonly patch: bigint;
  /** 試験的な版（`-rc.N`）の N。リリースの版は undefined */
  readonly rc: bigint | undefined;
}

// 先頭に0を付けない数。タグの形（make-tag.ts の classifyTag）と同じ決まり。
const NUMBER = '(0|[1-9]\\d*)';
const VERSION = new RegExp(`^${NUMBER}\\.${NUMBER}\\.${NUMBER}(?:-rc\\.([1-9]\\d*))?$`);

/** 版の形（`X.Y.Z` か `X.Y.Z-rc.N`。数に先頭の0を付けない）を読む。そうでなければ undefined。 */
export function parseVersion(text: string): Version | undefined {
  const match = VERSION.exec(text);
  if (match === null) return undefined;
  const [, major = '', minor = '', patch = '', rc] = match;
  return {
    major: BigInt(major),
    minor: BigInt(minor),
    patch: BigInt(patch),
    rc: rc === undefined ? undefined : BigInt(rc),
  };
}

function compareBigInts(a: bigint, b: bigint): -1 | 0 | 1 {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** 試験的な版は、同じ X.Y.Z のリリースの版より古い。 */
function compareCandidates(a: bigint | undefined, b: bigint | undefined): -1 | 0 | 1 {
  if (a === undefined || b === undefined) {
    if (a === b) return 0;
    return a === undefined ? 1 : -1;
  }
  return compareBigInts(a, b);
}

/** 版の大小。a が新しければ 1、古ければ -1、同じなら 0。 */
export function compareVersions(a: Version, b: Version): -1 | 0 | 1 {
  return (
    compareBigInts(a.major, b.major) ||
    compareBigInts(a.minor, b.minor) ||
    compareBigInts(a.patch, b.patch) ||
    compareCandidates(a.rc, b.rc)
  );
}

const VERSION_FORM = 'X.Y.Z か X.Y.Z-rc.N。数に先頭の0を付けません';

// ---------------------------------------------------------------------------------------------
// package.json（V-1）
// ---------------------------------------------------------------------------------------------

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function versionOf(value: unknown): string | undefined {
  return typeof value === 'object' &&
    value !== null &&
    'version' in value &&
    typeof value.version === 'string'
    ? value.version
    : undefined;
}

/** package.json の version を返す。読めなければ、問題の文を返す。 */
function readPackageVersion(
  text: string,
): { readonly version: string } | { readonly problem: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { problem: `package.json：JSON として読めません（${messageOf(error)}）` };
  }
  const version = versionOf(parsed);
  if (version === undefined) {
    return { problem: 'package.json：文字列の "version" がありません' };
  }
  if (parseVersion(version) === undefined) {
    return {
      problem: `package.json：version ${JSON.stringify(version)} が、版の形ではありません（${VERSION_FORM}）`,
    };
  }
  return { version };
}

// ---------------------------------------------------------------------------------------------
// CHANGELOG.md の見出し
// ---------------------------------------------------------------------------------------------

interface Heading {
  /** 行番号（1から） */
  readonly line: number;
  /** `#` の数（2か3。ほかの段の見出しは、読まない） */
  readonly level: number;
  /** 見出しの文（`#` と、後ろの空白を除く） */
  readonly text: string;
  /** 行の全体（後ろの空白は除く） */
  readonly raw: string;
}

const HEADING = /^(#{2,3})(?:[ \t]+(.*))?$/;
const FENCE = /^[ \t]*```/;

/** コードブロックの外の、見出しの行を、出てくる順に返す。CRLF の `\r` は、行末の空白として、trimEnd が取る。 */
function readHeadings(changelog: string): Heading[] {
  const headings: Heading[] = [];
  let inFence = false;
  for (const [index, line] of changelog.split('\n').entries()) {
    const raw = line.trimEnd();
    if (FENCE.test(raw)) {
      inFence = !inFence;
    } else if (!inFence) {
      const [, hashes, text = ''] = HEADING.exec(raw) ?? [];
      if (hashes !== undefined) headings.push({ line: index + 1, level: hashes.length, text, raw });
    }
  }
  return headings;
}

function at(line: number): string {
  return `${String(line)} 行目`;
}

// ---------------------------------------------------------------------------------------------
// V-2：[Unreleased]
// ---------------------------------------------------------------------------------------------

function checkUnreleased(headings: readonly Heading[]): string[] {
  const secondLevel = headings.filter((heading) => heading.level === 2);
  const unreleased = secondLevel.filter((heading) => heading.text === UNRELEASED);
  const [first] = unreleased;
  if (first === undefined) {
    return [`CHANGELOG.md：「## ${UNRELEASED}」の見出しがありません`];
  }
  const messages: string[] = [];
  if (unreleased.length > 1) {
    const lines = unreleased.map((heading) => at(heading.line)).join('、');
    messages.push(
      `CHANGELOG.md：「## ${UNRELEASED}」の見出しが ${String(unreleased.length)} 個あります（${lines}）。1つだけにしてください`,
    );
  }
  const above = secondLevel.find((heading) => heading.line < first.line);
  if (above !== undefined) {
    messages.push(
      `CHANGELOG.md：${at(first.line)}の「## ${UNRELEASED}」が、いちばん上の「##」見出しではありません（${at(above.line)}に「${above.raw}」があります）`,
    );
  }
  return messages;
}

// ---------------------------------------------------------------------------------------------
// V-3：版の見出し
// ---------------------------------------------------------------------------------------------

// 「[版] - 日付」。日付は、空白を含まない1語（形と、実在するかは、あとで別に見る）
const VERSION_HEADING = /^\[([^\]]+)\] - (\S+)$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/** `YYYY-MM-DD`（0を埋めた形）で、実在する日付か。 */
function isRealDate(text: string): boolean {
  const match = DATE.exec(text);
  if (match === null) return false;
  const [, year = '', month = '', day = ''] = match;
  const monthNumber = Number(month);
  return (
    monthNumber >= 1 &&
    monthNumber <= 12 &&
    Number(day) >= 1 &&
    Number(day) <= daysInMonth(Number(year), monthNumber)
  );
}

/** 形も版も読めた、版の見出し。 */
interface Entry {
  readonly line: number;
  /** 見出しの版（例：`0.1.0-rc.1`） */
  readonly name: string;
  readonly version: Version;
}

function checkVersionHeadings(headings: readonly Heading[]): {
  readonly messages: string[];
  readonly entries: Entry[];
} {
  const messages: string[] = [];
  const entries: Entry[] = [];
  for (const heading of headings) {
    const where = `CHANGELOG.md：${at(heading.line)}`;
    const match = VERSION_HEADING.exec(heading.text);
    const [, name = '', date = ''] = match ?? [];
    if (match === null || name === 'Unreleased') {
      messages.push(
        `${where}の見出し「${heading.raw}」の形が違います。「## [X.Y.Z] - YYYY-MM-DD」と書きます（「## ${UNRELEASED}」には日付を付けず、1つだけ置きます）`,
      );
      continue;
    }
    if (!isRealDate(date)) {
      messages.push(
        `${where}の見出しの日付 ${JSON.stringify(date)} が、実在する日付（YYYY-MM-DD）ではありません`,
      );
    }
    const version = parseVersion(name);
    if (version === undefined) {
      messages.push(
        `${where}の見出しの版 ${JSON.stringify(name)} が、版の形ではありません（${VERSION_FORM}）`,
      );
      continue;
    }
    const same = entries.find((entry) => compareVersions(entry.version, version) === 0);
    if (same !== undefined) {
      messages.push(
        `${where}の版 ${name} が、${at(same.line)}の見出しと重なっています。同じ版の見出しは、1つだけにしてください`,
      );
    }
    const above = entries.at(-1);
    if (above !== undefined && compareVersions(version, above.version) === 1) {
      messages.push(
        `${where}の版 ${name} が、上の版 ${above.name}（${at(above.line)}）より新しい版です。新しい版を上にして、新しい順に並べてください`,
      );
    }
    entries.push({ line: heading.line, name, version });
  }
  return { messages, entries };
}

// ---------------------------------------------------------------------------------------------
// V-4：先頭の版と、package.json の version
// ---------------------------------------------------------------------------------------------

interface Facts {
  /** package.json の version。版の形でなければ undefined */
  readonly packageVersion: string | undefined;
  /** 変更履歴に、版の見出しが1つでもあるか */
  readonly hasHeadings: boolean;
  /** 変更履歴の先頭の版の見出し。版の見出しがないか、先頭の見出しが読めなければ undefined */
  readonly head: Entry | undefined;
}

function checkHead({ packageVersion, hasHeadings, head }: Facts): string[] {
  if (packageVersion === undefined) return [];
  if (!hasHeadings) {
    return packageVersion === INITIAL_VERSION
      ? []
      : [
          `CHANGELOG.md：版の見出しがまだないので、package.json の version は ${INITIAL_VERSION} のはずですが、${packageVersion} です`,
        ];
  }
  if (head === undefined || head.name === packageVersion) return [];
  return [
    `CHANGELOG.md：先頭の版 ${head.name}（${at(head.line)}）が、package.json の version（${packageVersion}）と違います`,
  ];
}

// ---------------------------------------------------------------------------------------------
// V-5：区分
// ---------------------------------------------------------------------------------------------

function checkCategories(headings: readonly Heading[]): string[] {
  const names: readonly string[] = CATEGORIES;
  return headings
    .filter((heading) => heading.level === 3 && !names.includes(heading.text))
    .map(
      (heading) =>
        `CHANGELOG.md：${at(heading.line)}の区分の見出し「${heading.text}」が、決まった区分ではありません（${CATEGORIES.join('・')}）`,
    );
}

// ---------------------------------------------------------------------------------------------
// V-6：タグ名
// ---------------------------------------------------------------------------------------------

function checkTag(tag: string, classified: Classified | undefined, facts: Facts): string[] {
  if (classified === undefined) {
    return [
      `タグ名 ${JSON.stringify(tag)} が、どの形でもありません（vX.Y.Z、vX.Y.Z-rc.N、mN-done、mN-NN-done）`,
    ];
  }
  const { packageVersion, hasHeadings, head } = facts;
  const tagVersion = classified.version;
  // マイルストーンとタスクのタグは、版を持たないので、形が正しいことだけを見る
  if (tagVersion === undefined || packageVersion === undefined) return [];
  const messages: string[] = [];
  if (tagVersion !== packageVersion) {
    messages.push(
      `タグ ${tag} の版（${tagVersion}）が、package.json の version（${packageVersion}）と違います`,
    );
  }
  if (!hasHeadings) {
    messages.push(
      `タグ ${tag} の版（${tagVersion}）の見出しが、CHANGELOG.md にありません。「## ${UNRELEASED}」の内容を、「## [${tagVersion}] - 日付」に移してください`,
    );
  } else if (head !== undefined && head.name !== tagVersion) {
    messages.push(
      `タグ ${tag} の版（${tagVersion}）が、CHANGELOG.md の先頭の版（${head.name}）と違います`,
    );
  }
  return messages;
}

// ---------------------------------------------------------------------------------------------
// 検査
// ---------------------------------------------------------------------------------------------

/** package.json と CHANGELOG.md（とタグ名）を突き合わせる。問題は、すべて、規則の番号の順に返す。 */
export function checkVersions(input: Input): Result {
  const read = readPackageVersion(input.packageJson);
  const packageVersion = 'version' in read ? read.version : undefined;
  const headings = readHeadings(input.changelog);
  const versionHeadings = headings.filter(
    (heading) => heading.level === 2 && heading.text !== UNRELEASED,
  );
  const { messages: headingMessages, entries } = checkVersionHeadings(versionHeadings);
  const [first] = versionHeadings;
  const facts: Facts = {
    packageVersion,
    hasHeadings: first !== undefined,
    head: entries.find((entry) => entry.line === first?.line),
  };
  const classified = input.tag === undefined ? undefined : classifyTag(input.tag);
  const groups: readonly (readonly [Rule, readonly string[]])[] = [
    ['V-1', 'problem' in read ? [read.problem] : []],
    ['V-2', checkUnreleased(headings)],
    ['V-3', headingMessages],
    ['V-4', checkHead(facts)],
    ['V-5', checkCategories(headings)],
    ['V-6', input.tag === undefined ? [] : checkTag(input.tag, classified, facts)],
  ];
  return {
    problems: groups.flatMap(([rule, messages]) => messages.map((message) => ({ rule, message }))),
    packageVersion,
    changelogVersion: facts.head?.name,
    tagKind: classified?.kind,
  };
}

// ---------------------------------------------------------------------------------------------
// コマンド
// ---------------------------------------------------------------------------------------------

/** 外との接点。試験では、決まった文書を返すものに差し替える。 */
export interface Environment {
  /** リポジトリの根。--root がなければ、ここを見る。 */
  readonly root: string;
  /** ファイルの中身。なければ undefined。 */
  readonly readText: (path: string) => string | undefined;
  readonly log: (message: string) => void;
  readonly error: (message: string) => void;
}

export const REAL_ENVIRONMENT: Environment = {
  root: resolve(import.meta.dirname, '..'),
  readText: (path) => (existsSync(path) ? readFileSync(path, 'utf8') : undefined),
  log: (message) => {
    console.log(message);
  },
  error: (message) => {
    console.error(message);
  },
};

export interface Options {
  readonly root: string;
  readonly tag: string | undefined;
}

/** コマンドの引数を読む。--root は、絶対のパスにする。 */
export function parseOptions(args: readonly string[], defaultRoot: string): Options {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: { root: { type: 'string' }, tag: { type: 'string' } },
    allowPositionals: true,
  });
  if (positionals.length > 0) {
    throw new Error(`余分な引数があります：${positionals.join(' ')}`);
  }
  return { root: values.root === undefined ? defaultRoot : resolve(values.root), tag: values.tag };
}

function describeTag(tag: string | undefined, kind: TagKind | undefined): string {
  if (tag === undefined) return '';
  return kind === 'release' || kind === 'rc'
    ? `、タグ ${tag} も一致`
    : `、タグ ${tag} は版を持たないので、形だけを見た`;
}

/** 終了コードを返す。0 は、食い違いがない。 */
export function main(args: readonly string[], environment: Environment = REAL_ENVIRONMENT): number {
  try {
    const options = parseOptions(args, environment.root);
    const packagePath = join(options.root, 'package.json');
    const changelogPath = join(options.root, 'CHANGELOG.md');
    const packageJson = environment.readText(packagePath);
    if (packageJson === undefined) {
      throw new Error(`package.json（${packagePath}）がありません`);
    }
    const changelog = environment.readText(changelogPath);
    if (changelog === undefined) {
      throw new Error(`CHANGELOG.md（${changelogPath}）がありません`);
    }
    const result = checkVersions({ packageJson, changelog, tag: options.tag });
    if (result.problems.length > 0) {
      for (const problem of result.problems) {
        environment.error(`✘ [${problem.rule}] ${problem.message}`);
      }
      environment.error(`エラー：問題が ${String(result.problems.length)} 件あります`);
      return 1;
    }
    const head = result.changelogVersion ?? 'なし（版の見出しがまだない）';
    environment.log(
      `版の検査：package.json の version は ${String(result.packageVersion)}、CHANGELOG.md の先頭の版は ${head}${describeTag(options.tag, result.tagKind)}。食い違いはありません`,
    );
    return 0;
  } catch (error) {
    environment.error(`エラー：${messageOf(error)}`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
