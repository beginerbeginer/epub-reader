import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, test } from 'node:test';

import { closingIssueNumbers } from './check-labels.ts';

// PRのテンプレート（.github/PULL_REQUEST_TEMPLATE.md）の試験（M0-10b、イシュー #57）。
// 実行：node --test "scripts/*.test.ts"（pnpm test:scripts）。
//
// 確かめること：
//   1. テンプレートが、GitHub が読む場所にある
//   2. テンプレートの欄が、設計書（docs/09 §5.1）の表と、同じ名前で、同じ順に並ぶ
//   3. CLAUDE.md「作業の流れ」4 と、docs/09 §5 と、docs/08 §9 が、説明に書くと決めた項目を、すべて欄に持つ。
//      CLAUDE.md、実装計画§1.2 の手順6、docs/09 の §5 と §9 が、テンプレートの場所を示す
//   4. `Closes #<イシュー番号>` の行は、番号を埋める前は、どのイシューも閉じず、埋めたあとは、
//      ラベルの検査（scripts/check-labels.ts）が読める形になる
//   5. テンプレートが指す設計書の節（docs/NN §X.Y）が、実在する
//
// 次のことは、あえてやらなかった。
// 欄の中の文言（案内の言い回し、チェックの項目）は、見ない。欄の名前と並びだけを見る。文言は、レビューで見る。
// GitHub が、テンプレートを入力欄に出すかも、確かめない。それは GitHub の動作で、確かめるにはネットワークが要る。
// なお、API で作る PR には、テンプレートが入らない。そのため、CLAUDE.md が「欄に沿って書く」と決めている（3 の試験）。
// 実際の PR の説明が、欄に沿っているかも、見ない。CI で説明の欄まで検査するのは、ラベルの検査の範囲を超える。
// 必要になったら、別のイシューにする。
// 複数のテンプレート（.github/PULL_REQUEST_TEMPLATE/ の下）は、使わない。1つで足りるうちは、1つにする。
// Markdown の表を読む部品は、glossary-jstqb.test.ts にもある。共通にしなかった。試験どうしが部品を共有すると、
// 片方の直しが、もう片方の試験を壊すから。3つ目の試験が同じ読み方を要るようになったら、共通にする。

const ROOT = resolve(import.meta.dirname, '..');
const TEMPLATE = '.github/PULL_REQUEST_TEMPLATE.md';
const REPOSITORY = 'beginerbeginer/epub-reader';

const read = (path: string): string =>
  readFileSync(resolve(ROOT, path), 'utf8').replaceAll('\r\n', '\n');

/** 値があることを確かめて返す（なければ、何が読めなかったかを添えて落とす） */
function must<T>(value: T | null | undefined, what: string): T {
  if (value === undefined || value === null) {
    throw new Error(`${what}が読めません`);
  }
  return value;
}

// ---------------------------------------------------------------------------------------------
// テンプレートの読み取り
// ---------------------------------------------------------------------------------------------

/** HTML のコメント（<!-- … -->）を取り除く。コメントは、書く人への案内で、PR の説明には出ない */
const withoutComments = (markdown: string): string => markdown.replaceAll(/<!--[\s\S]*?-->/g, '');

/**
 * テンプレートの欄の名前を、上から順に返す。
 * 先頭（最初の `##` の見出しより前）の箇条書きは、`：` より前を、欄の名前とする（`：` がなければ、行ぜんぶ）。
 * そのあとは、`##` の見出しを、欄の名前とする。
 */
function fieldsOfTemplate(template: string): string[] {
  const fields: string[] = [];
  let inHead = true;
  for (const line of withoutComments(template).split('\n')) {
    const heading = /^## (.+)$/.exec(line);
    if (heading?.[1] !== undefined) {
      inHead = false;
      fields.push(heading[1].trim());
      continue;
    }
    const item = /^- (.+)$/.exec(line);
    if (inHead && item?.[1] !== undefined) {
      fields.push((item[1].split('：')[0] ?? '').trim());
    }
  }
  return fields;
}

/** `## 名前` の見出しから、次の `##` の見出しの手前まで（コメントも含む）。なければ落とす */
function sectionOfTemplate(template: string, name: string): string {
  const lines = template.split('\n');
  const start = lines.findIndex((line) => line.trim() === `## ${name}`);
  if (start === -1) {
    throw new Error(`テンプレートに、欄「${name}」がありません`);
  }
  const rest = lines.slice(start + 1);
  const next = rest.findIndex((line) => line.startsWith('## '));
  return (next === -1 ? rest : rest.slice(0, next)).join('\n');
}

// ---------------------------------------------------------------------------------------------
// 設計書の読み取り
// ---------------------------------------------------------------------------------------------

function splitCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

/** `heading` で始まる見出しの節にある、最初の表の、行（見出しの行と区切りの行を除く）と、見出しの行 */
function readTable(markdown: string, heading: string): { header: string[]; rows: string[][] } {
  const lines = markdown.split('\n');
  const start = lines.findIndex((line) => line.startsWith(heading));
  if (start === -1) {
    throw new Error(`見出し「${heading}」がありません`);
  }
  const section = lines.slice(start + 1);
  const nextHeading = section.findIndex((line) => /^#{1,6} /.test(line));
  const body = nextHeading === -1 ? section : section.slice(0, nextHeading);
  const first = body.findIndex((line) => line.startsWith('|'));
  if (first === -1) {
    throw new Error(`見出し「${heading}」の節に、表がありません`);
  }
  const tableLines: string[] = [];
  for (const line of body.slice(first)) {
    if (!line.startsWith('|')) {
      break;
    }
    tableLines.push(line);
  }
  const [headerLine, separatorLine, ...rowLines] = tableLines;
  if (
    headerLine === undefined ||
    separatorLine === undefined ||
    !/^\|[\s:|-]+\|$/.test(separatorLine.trim())
  ) {
    throw new Error(`見出し「${heading}」の表に、見出しの行と、区切りの行がありません`);
  }
  const header = splitCells(headerLine);
  const rows = rowLines.map(splitCells);
  for (const row of rows) {
    if (row.length !== header.length) {
      throw new Error(
        `見出し「${heading}」の表で、列の数が合わない行があります：${row.join(' | ')}`,
      );
    }
  }
  return { header, rows };
}

/** docs/09 §5.1 の表の、欄の名前（先頭の列。前後のバッククォートは外す）を、上から順に */
function fieldsOfDesign(doc: string): string[] {
  const { header, rows } = readTable(doc, '### 5.1 ');
  assert.equal(header[0], '欄', '§5.1 の表の先頭の列の見出しが「欄」ではありません');
  return rows.map(([name = '']) => name.replaceAll(/^`|`$/g, ''));
}

/** CLAUDE.md「作業の流れ」4 の、「説明に、…を書く」が挙げる項目 */
function itemsOfClaudeMd(claude: string): string[] {
  const line = must(
    claude.split('\n').find((candidate) => candidate.startsWith('4. プルリクエストに')),
    'CLAUDE.md「作業の流れ」の「4. プルリクエストに」の行',
  );
  const list = must(/説明に、(.+?)を書く/.exec(line)?.[1], 'CLAUDE.md の「説明に、…を書く」の文');
  return list.split('、').map((item) => item.replaceAll('`', '').trim());
}

/** docs/09 §5 の、「説明の先頭には、…を書き、…を付ける」が挙げる、先頭に書く項目 */
function headItemsOfDesign(doc: string): string[] {
  const match = must(
    /説明の先頭には、(.+?)（例：[^）]*）を書き、`([^`]+)` を付ける/.exec(doc),
    'docs/09 §5 の「説明の先頭には、…を書き、…を付ける」の文',
  );
  return [must(match[1], 'タスクID の項目'), must(match[2], 'Closes の項目')];
}

// ---------------------------------------------------------------------------------------------
// 試験
// ---------------------------------------------------------------------------------------------

describe('PRのテンプレート（.github/PULL_REQUEST_TEMPLATE.md）', () => {
  test('GitHub が読む場所に、中身のあるファイルがある', () => {
    assert.notEqual(read(TEMPLATE).trim(), '');
  });

  test('欄が、設計書（docs/09 §5.1）の表と、同じ名前で、同じ順に並ぶ', () => {
    const fields = fieldsOfDesign(read('docs/09-release-management.md'));
    assert.ok(fields.length > 0, '設計書の表に、欄が1つもありません');
    assert.deepEqual(fieldsOfTemplate(read(TEMPLATE)), fields);
  });

  test('CLAUDE.md「作業の流れ」4 が、説明に書くと決めた項目は、すべて欄にある', () => {
    const items = itemsOfClaudeMd(read('CLAUDE.md'));
    assert.ok(items.length > 0, '説明に書く項目が、1つも読めません');
    const fields = fieldsOfTemplate(read(TEMPLATE));
    for (const item of items) {
      assert.ok(fields.includes(item), `欄「${item}」が、テンプレートにありません`);
    }
  });

  test('docs/09 §5 が、説明の先頭に書くと決めた項目は、先頭の欄に、この順で並ぶ', () => {
    const items = headItemsOfDesign(read('docs/09-release-management.md'));
    const fields = fieldsOfTemplate(read(TEMPLATE));
    assert.deepEqual(fields.slice(0, items.length), items);
  });

  test('docs/08 §9 が、PRの説明に設けると決めた節は、欄にある', () => {
    const name = must(
      /PRの説明に「([^」]+)」の節を設ける/.exec(read('docs/08-codex-harness.md'))?.[1],
      'docs/08 §9 の「PRの説明に「…」の節を設ける」の文',
    );
    assert.ok(
      fieldsOfTemplate(read(TEMPLATE)).includes(name),
      `欄「${name}」が、テンプレートにありません`,
    );
  });

  test('CLAUDE.md、実装計画§1.2 の手順6、リリース管理書の§5・§9 が、テンプレートの場所を示す', () => {
    const lineOf = (path: string, prefix: string): string =>
      must(
        read(path)
          .split('\n')
          .find((line) => line.startsWith(prefix)),
        `${path} の「${prefix}」で始まる行`,
      );
    const place = /\.github\/PULL_REQUEST_TEMPLATE\.md/;
    assert.match(lineOf('CLAUDE.md', '4. プルリクエストに'), place);
    assert.match(lineOf('docs/07-implementation-plan.md', '6. プルリクエストを作る'), place);
    assert.match(lineOf('docs/09-release-management.md', '- PRの説明は、PRテンプレート'), place);
    assert.match(lineOf('docs/09-release-management.md', '| PRテンプレート |'), /§5\.1/);
  });

  test('Closes の行は、番号を埋める前は、どのイシューも閉じない', () => {
    const template = read(TEMPLATE);
    assert.match(template, /Closes #<イシュー番号>/);
    assert.deepEqual(closingIssueNumbers(template, REPOSITORY), []);
  });

  test('Closes の行は、番号を埋めると、ラベルの検査が読める形になる', () => {
    // 行を、バッククォートや引用で包んでしまうと、埋めたあとも、検査は番号を読まない
    const filled = read(TEMPLATE).replaceAll('<イシュー番号>', '57');
    assert.deepEqual(closingIssueNumbers(filled, REPOSITORY), [57]);
  });

  test('テンプレートに、イシューや PR の番号（# と数字）を書かない', () => {
    assert.doesNotMatch(read(TEMPLATE), /#\d/);
  });

  test('変更履歴の欄が、CHANGELOG.md の [Unreleased] に触れる', () => {
    const section = sectionOfTemplate(read(TEMPLATE), '変更履歴');
    assert.match(section, /CHANGELOG\.md/);
    assert.match(section, /\[Unreleased\]/);
  });

  test('テンプレートが指す設計書の節（docs/NN §X.Y）は、実在する', () => {
    const references = [
      ...read(TEMPLATE).matchAll(/docs\/(\d{2})(?:-[\w-]+\.md)? ?§(\d+(?:\.\d+)*)/g),
    ];
    assert.ok(references.length >= 3, '指している節が少なすぎます（読み取りの誤りかもしれません）');
    const docs = readdirSync(resolve(ROOT, 'docs'));
    for (const reference of references) {
      const number = must(reference[1], '設計書の番号');
      const section = must(reference[2], '節の番号');
      const file = docs.find((name) => name.startsWith(`${number}-`) && name.endsWith('.md'));
      assert.ok(file !== undefined, `${reference[0]}：docs/${number}-… の設計書がありません`);
      const heading = new RegExp(`^#{2,4} ${section.replaceAll('.', '\\.')}\\.? `, 'm');
      assert.match(read(`docs/${file}`), heading, `${reference[0]}：その節が、設計書にありません`);
    }
  });
});
