import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, test } from 'node:test';

// AGENTS.md（Codex 向けの入口）の試験（M0-11a、イシュー #58）。
// 実行：node --test "scripts/*.test.ts"（pnpm test:scripts）。
//
// 確かめること：
//   1. AGENTS.md が、リポジトリの根にある（Codex は、根の AGENTS.md を読む）
//   2. CLAUDE.md を指している。指す先が、実在する（ルールの本文は、CLAUDE.md に1つだけ置く。docs/08 §5）
//   3. 禁止事項が、docs/08 §5 の表の「禁止事項」の行と、同じ項目を、同じ順に挙げる
//   4. 節は、設計書（docs/08 §5）が決めた「読むもの」と「禁止事項」だけ（案内と禁止事項だけにする、と設計書が決めている）
//   5. docs/08 §5 が、AGENTS.md を決定済みとして書き、docs/03 §2 のリポジトリ構成が、AGENTS.md を挙げる
//
// 次のことは、あえてやらなかった。
// 禁止事項の言い回しを、設計書と一字一句、そろえること。項目（何をしないか）だけを見る。AGENTS.md は、
// Codex に向けて書くので、「Codex は、…しません」の形にしてよい。設計書の表は、指示に必ず含める項目の表で、
// 同じ文の形にする理由がない。
// AGENTS.md の本文が、CLAUDE.md の写しになっていないかを、文字の一致では見ない。節の名前を、設計書が決めた2つに
// 限って、写しを書き込む場所を、なくす。節を足すときは、設計書（docs/08 §5）を先に直す。節の順は、設計書が
// 決めていないので、見ない。
// docs/08 §11 の未決事項の表（CX-3）の状態は、見ない。表の更新は、レビューで見る。
// Codex が、実際に AGENTS.md を読んで従うかは、確かめない。それは Codex の動作で、確かめるには Codex を
// 動かす必要がある。試行（docs/08 §10 の T-2）で見る。

const ROOT = resolve(import.meta.dirname, '..');

const read = (path: string): string =>
  readFileSync(resolve(ROOT, path), 'utf8').replaceAll('\r\n', '\n');

/** 値があることを確かめて返す（なければ、何が読めなかったかを添えて落とす） */
function must<T>(value: T | null | undefined, what: string): T {
  if (value === undefined || value === null) {
    throw new Error(`${what}が読めません`);
  }
  return value;
}

/** `heading` で始まる見出し（`## …`）の節の本文。次の `## ` の見出しの手前まで。なければ落とす */
function sectionOf(markdown: string, heading: string): string {
  const lines = markdown.split('\n');
  const start = lines.findIndex((line) => line.startsWith(heading));
  if (start === -1) {
    throw new Error(`見出し「${heading}」がありません`);
  }
  const rest = lines.slice(start + 1);
  const next = rest.findIndex((line) => line.startsWith('## '));
  return (next === -1 ? rest : rest.slice(0, next)).join('\n');
}

/** 項目の前後の空白と、バッククォート（コードの印）を外す */
const plain = (item: string): string => item.replaceAll('`', '').trim();

/** docs/08 §5 の表の、「禁止事項」の行の、内容の列を、「、」で分けた項目 */
function prohibitionsOfDesign(doc: string): string[] {
  const row = must(
    sectionOf(doc, '## 5. ')
      .split('\n')
      .find((line) => line.startsWith('| 禁止事項 |')),
    'docs/08 §5 の表の「禁止事項」の行',
  );
  const cells = row
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
  return must(cells[1], 'docs/08 §5 の「禁止事項」の内容').split('、').map(plain);
}

/** AGENTS.md の「禁止事項」の節の、箇条書き（`- ` で始まる行）の項目 */
function prohibitionsOfAgents(agents: string): string[] {
  return sectionOf(agents, '## 禁止事項')
    .split('\n')
    .flatMap((line) => {
      const item = /^- (.+)$/.exec(line)?.[1];
      return item === undefined ? [] : [plain(item)];
    });
}

describe('AGENTS.md（Codex 向けの入口）', () => {
  test('リポジトリの根に、中身のあるファイルがある（Codex は、根の AGENTS.md を読む）', () => {
    assert.notEqual(read('AGENTS.md').trim(), '');
  });

  test('CLAUDE.md を指している。指す先は、実在する', () => {
    assert.match(read('AGENTS.md'), /CLAUDE\.md/);
    assert.ok(existsSync(resolve(ROOT, 'CLAUDE.md')), 'CLAUDE.md が、リポジトリの根にありません');
  });

  test('「読むもの」の節が、CLAUDE.md を指す', () => {
    assert.match(sectionOf(read('AGENTS.md'), '## 読むもの'), /CLAUDE\.md/);
  });

  test('禁止事項は、docs/08 §5 の表の「禁止事項」の行と、同じ項目を、同じ順に挙げる', () => {
    const design = prohibitionsOfDesign(read('docs/08-codex-harness.md'));
    assert.deepEqual(design, [
      'vendor/foliate-js/ の編集',
      'セキュリティ設定の変更',
      '依存の版の変更',
      'コミット・push',
    ]);
    assert.deepEqual(prohibitionsOfAgents(read('AGENTS.md')), design);
  });

  test('禁止事項は、Codex がすること（「Codex は」）として書く。レビューする PR の内容への決まりではない', () => {
    assert.match(sectionOf(read('AGENTS.md'), '## 禁止事項'), /Codex は/);
  });

  test('節は、設計書（docs/08 §5）が決めた2つだけ（順は問わない）。本文を、CLAUDE.md の写しにしない', () => {
    const match = must(
      /節は、「([^」]+)」と「([^」]+)」の2つに決める/.exec(
        sectionOf(read('docs/08-codex-harness.md'), '## 5. '),
      ),
      'docs/08 §5 の「節は、「…」と「…」の2つに決める」の文',
    );
    const decided = [must(match[1], '1つ目の節の名前'), must(match[2], '2つ目の節の名前')];
    const headings = read('AGENTS.md')
      .split('\n')
      .filter((line) => line.startsWith('## '))
      .map((line) => line.slice('## '.length).trim());
    const byName = (a: string, b: string): number => a.localeCompare(b);
    assert.deepEqual([...headings].sort(byName), [...decided].sort(byName));
  });

  test('docs/08 §5 は、AGENTS.md を、決定済みとして書く（【仮案】のままにしない）', () => {
    const lines = sectionOf(read('docs/08-codex-harness.md'), '## 5. ')
      .split('\n')
      .filter((line) => line.includes('`AGENTS.md`'));
    assert.ok(lines.length > 0, 'docs/08 §5 に、AGENTS.md を書いた文がありません');
    for (const line of lines) {
      assert.doesNotMatch(line, /【仮案】/);
    }
  });

  test('docs/03 §2 のリポジトリ構成が、AGENTS.md を挙げる', () => {
    const tree = sectionOf(read('docs/03-detailed-design.md'), '## 2. ');
    assert.match(tree, /^├─ AGENTS\.md /m);
  });
});
