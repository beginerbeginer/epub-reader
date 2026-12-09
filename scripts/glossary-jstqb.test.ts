import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, test } from 'node:test';

// 用語集（docs/11 §7）の、JSTQB の呼び方の試験（イシュー #49）。
// 実行：node --test "scripts/*.test.ts"（pnpm test:scripts）。
//
// 確かめること：
//   1. §7.2 の対応表の層が、テスト計画書§2 の層の一覧と、過不足なく一致する（層を足して、用語集を直し忘れない）
//   2. §7.2 が使う呼び方が、§7.1 の用語の表にあり、軸も合っている
//   3. §7.3 の表の命令（pnpm …）が、package.json に実在する
//   4. CLAUDE.md が、この呼び方に従うと書いている
//
// 次のことは、あえてやらなかった。
// 用語の意味の文が、JSTQB のシラバスと合っているかは、確かめない。機械では確かめられないので、レビューで見る。
// 設計書の本文の「試験」の語が、JSTQB の語に置き換わっているかも、確かめない。全面的な置き換えは、しないと決めたため（イシュー #49）。
// 層の並び順の一致は、求めなかった。取りこぼしは、集合の一致で見つかる。並び順まで求めると、層を足すときの手間が増えるだけだから。

const ROOT = resolve(import.meta.dirname, '..');

const read = (path: string): string => readFileSync(resolve(ROOT, path), 'utf8');

// ---------------------------------------------------------------------------------------------
// Markdown の表の読み取り
// ---------------------------------------------------------------------------------------------

interface Table {
  readonly header: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

function splitCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

/** `heading` で始まる見出しの節にある、最初の表（次の見出しより前にあるもの）。 */
function readTable(markdown: string, heading: string): Table {
  const lines = markdown.split(/\r?\n/);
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

function column(table: Table, name: string): string[] {
  const index = table.header.indexOf(name);
  if (index === -1) {
    throw new Error(`表に、「${name}」の列がありません（列：${table.header.join('、')}）`);
  }
  return table.rows.map((row) => row[index] ?? '');
}

/** セルの、呼び方の並び。「（…）」の補足は取り、「、」で区切る。 */
function itemsOf(cell: string): string[] {
  return cell
    .replace(/（[^（）]*）/g, '')
    .split('、')
    .map((item) => item.trim());
}

// ---------------------------------------------------------------------------------------------
// 用語集と、テスト計画書
// ---------------------------------------------------------------------------------------------

/** 軸（§7.1 の「軸」の列に書ける値）。JSTQB Foundation Level シラバス V4.0 の、2.2 と 3.1 に基づく。 */
const AXES = [
  'テストレベル',
  'テストタイプ',
  '変更のあとの目的',
  '静的／動的',
  'テストの評価',
] as const;

/** JSTQB のテストレベル（シラバス 2.2.1）。このプロジェクトに無い層も、用語集には定義する。 */
const TEST_LEVELS = [
  'コンポーネントテスト',
  'コンポーネント統合テスト',
  'システムテスト',
  'システム統合テスト',
  '受け入れテスト',
] as const;

const glossary = () => read('docs/11-glossary.md');

/** §7.1：用語の表。用語 → 軸。 */
function termAxes(): Map<string, string> {
  const table = readTable(glossary(), '### 7.1 ');
  assert.deepEqual(table.header, ['用語', '軸', '意味と、このプロジェクトでの使い方']);
  const terms = column(table, '用語');
  const axes = column(table, '軸');
  return new Map(terms.map((term, index) => [term, axes[index] ?? '']));
}

/** §7.2：層ごとの呼び方の表。 */
const layerTable = () => readTable(glossary(), '### 7.2 ');

/** テスト計画書§2 の、層の ID の一覧。 */
function plannedLayerIds(): string[] {
  return column(readTable(read('docs/05-test-plan.md'), '## 2. '), 'ID接頭辞');
}

// ---------------------------------------------------------------------------------------------
// この試験の、表の読み取り
// ---------------------------------------------------------------------------------------------

describe('readTable（この試験の、表の読み取り）', () => {
  const document = [
    '# 題',
    '',
    '## 1. 前の節',
    '',
    '| x |',
    '|---|',
    '| 1 |',
    '',
    '### 1.1 見出し',
    '',
    '説明の文。',
    '',
    '| 名前 | 値 |',
    '|:---|---:|',
    '| a | 1 |',
    '| b | 2 |',
    '表のあとの文。',
    '| c | 3 |',
    '',
    '## 2. 次の節',
    '',
    '| y |',
    '|---|',
  ].join('\n');

  test('見出しのあとの、最初の表の、見出しの行とデータの行を読む', () => {
    assert.deepEqual(readTable(document, '### 1.1 '), {
      header: ['名前', '値'],
      rows: [
        ['a', '1'],
        ['b', '2'],
      ],
    });
  });

  test('表が終わる行（| で始まらない行）で止まる。そのあとの表の行は読まない', () => {
    assert.equal(readTable(document, '### 1.1 ').rows.length, 2);
  });

  test('CRLF の文書も読める', () => {
    assert.deepEqual(readTable(document.replaceAll('\n', '\r\n'), '### 1.1 ').header, [
      '名前',
      '値',
    ]);
  });

  test('見出しがなければ、投げる', () => {
    assert.throws(() => readTable(document, '### 9.9 '), /見出し「### 9.9 」がありません/);
  });

  test('次の見出しまでに表がなければ、あとの節の表を読まずに、投げる', () => {
    assert.throws(
      () => readTable('### a\n\n文だけ。\n\n## b\n\n| x |\n|---|\n', '### a'),
      /節に、表がありません/,
    );
  });

  test('節の最後まで表がなければ、投げる', () => {
    assert.throws(() => readTable('### a\n\n文だけ。\n', '### a'), /節に、表がありません/);
  });

  test('区切りの行がなければ、投げる', () => {
    assert.throws(
      () => readTable('### a\n\n| x |\n| 1 |\n', '### a'),
      /見出しの行と、区切りの行がありません/,
    );
  });

  test('見出しの行だけで、区切りの行がなければ、投げる', () => {
    assert.throws(
      () => readTable('### a\n\n| x |\n', '### a'),
      /見出しの行と、区切りの行がありません/,
    );
  });

  test('列の数が合わない行があれば、その行を示して投げる', () => {
    assert.throws(
      () => readTable('### a\n\n| x | y |\n|---|---|\n| 1 |\n', '### a'),
      /列の数が合わない行があります：1/,
    );
  });

  test('データの行が0行の表は、読める', () => {
    assert.deepEqual(readTable('### a\n\n| x |\n|---|\n', '### a'), { header: ['x'], rows: [] });
  });
});

describe('column と itemsOf', () => {
  const table: Table = {
    header: ['a', 'b'],
    rows: [
      ['1', '2'],
      ['3', '4'],
    ],
  };

  test('column は、列の名前で、その列の値を返す', () => {
    assert.deepEqual(column(table, 'b'), ['2', '4']);
  });

  test('column は、列がなければ、列の一覧を示して投げる', () => {
    assert.throws(() => column(table, 'c'), /「c」の列がありません（列：a、b）/);
  });

  test('itemsOf は、「、」で区切り、「（…）」の補足を取る', () => {
    assert.deepEqual(itemsOf('機能テスト、非機能テスト（セキュリティ、信頼性）'), [
      '機能テスト',
      '非機能テスト',
    ]);
  });

  test('itemsOf は、補足だけがあるセルや、空のセルを、空の呼び方にする', () => {
    assert.deepEqual(itemsOf('（補足だけ）'), ['']);
    assert.deepEqual(itemsOf(''), ['']);
  });
});

// ---------------------------------------------------------------------------------------------
// 用語集§7.1：用語
// ---------------------------------------------------------------------------------------------

describe('用語集§7.1（JSTQB の用語）', () => {
  test('軸は、決まった5つのどれか', () => {
    for (const [term, axis] of termAxes()) {
      assert.ok(
        (AXES as readonly string[]).includes(axis),
        `「${term}」の軸「${axis}」が、決まった軸（${AXES.join('、')}）にありません`,
      );
    }
  });

  test('用語は重複しない', () => {
    const terms = column(readTable(glossary(), '### 7.1 '), '用語');
    assert.equal(new Set(terms).size, terms.length);
  });

  test('JSTQB のテストレベル5つが、すべて、テストレベルの軸の用語にある', () => {
    const axes = termAxes();
    for (const level of TEST_LEVELS) {
      assert.equal(axes.get(level), 'テストレベル', `「${level}」が、用語の表にありません`);
    }
  });

  test('テストレベルの軸の用語は、JSTQB のテストレベル5つだけ', () => {
    const levels = [...termAxes()].filter(([, axis]) => axis === 'テストレベル').map(([t]) => t);
    assert.deepEqual(levels.sort(), [...TEST_LEVELS].sort());
  });

  test('確認テストとリグレッションテストは、「変更のあとの目的」の軸にある', () => {
    const axes = termAxes();
    assert.equal(axes.get('確認テスト'), '変更のあとの目的');
    assert.equal(axes.get('リグレッションテスト'), '変更のあとの目的');
  });

  test('機能テストと非機能テストは、テストタイプの軸にある', () => {
    const axes = termAxes();
    assert.equal(axes.get('機能テスト'), 'テストタイプ');
    assert.equal(axes.get('非機能テスト'), 'テストタイプ');
  });

  test('静的テストと動的テストは、「静的／動的」の軸にある', () => {
    const axes = termAxes();
    assert.equal(axes.get('静的テスト'), '静的／動的');
    assert.equal(axes.get('動的テスト'), '静的／動的');
  });

  test('テストそのものの評価（ミューテーション解析）は、テストレベルでも、テストタイプでもない', () => {
    const axis = termAxes().get('ミューテーション解析');
    assert.equal(axis, 'テストの評価');
  });
});

// ---------------------------------------------------------------------------------------------
// 用語集§7.2：層ごとの呼び方
// ---------------------------------------------------------------------------------------------

describe('用語集§7.2（層ごとの呼び方）は、テスト計画書§2 の層と同じ', () => {
  test('列は、ID・層・テストレベル・テストタイプ・静的／動的 の順', () => {
    assert.deepEqual(layerTable().header, [
      'ID',
      '層',
      'テストレベル',
      'テストタイプ',
      '静的／動的',
    ]);
  });

  test('層の ID が、過不足なく一致する（用語集に無い層・計画書に無い層を、どちらも示す）', () => {
    const planned = plannedLayerIds();
    const documented = column(layerTable(), 'ID');
    assert.ok(planned.length > 0, 'テスト計画書§2 に、層がありません');
    assert.deepEqual(
      {
        用語集にない層: planned.filter((id) => !documented.includes(id)),
        計画書にない層: documented.filter((id) => !planned.includes(id)),
      },
      { 用語集にない層: [], 計画書にない層: [] },
    );
  });

  test('層の ID は重複しない', () => {
    const ids = column(layerTable(), 'ID');
    assert.equal(new Set(ids).size, ids.length);
  });
});

describe('用語集§7.2 の呼び方は、§7.1 の用語で、軸も合っている', () => {
  /** 欄の呼び方が、すべて §7.1 の用語で、指定した軸のものであること。個数も確かめる。 */
  function assertCells(columnName: string, axis: string, min: number, max: number): void {
    const axes = termAxes();
    const table = layerTable();
    const ids = column(table, 'ID');
    column(table, columnName).forEach((cell, index) => {
      const items = itemsOf(cell);
      const where = `${ids[index] ?? '?'} の「${columnName}」（${cell}）`;
      assert.ok(items.length >= min && items.length <= max, `${where} の呼び方の数が、範囲外`);
      assert.equal(new Set(items).size, items.length, `${where} に、同じ呼び方が2回ある`);
      for (const item of items) {
        assert.equal(
          axes.get(item),
          axis,
          `${where} の「${item}」は、「${axis}」の用語ではありません`,
        );
      }
    });
  }

  test('テストレベルの欄は、すべての層で、テストレベルの用語1つ', () => {
    assertCells('テストレベル', 'テストレベル', 1, 1);
  });

  test('テストタイプの欄は、すべての層で、機能テストか非機能テスト（両方でもよい）', () => {
    assertCells('テストタイプ', 'テストタイプ', 1, 2);
  });

  test('静的／動的の欄は、すべての層で、静的テストか動的テストの1つ', () => {
    assertCells('静的／動的', '静的／動的', 1, 1);
  });
});

// ---------------------------------------------------------------------------------------------
// 用語集§7.3：層に入らない検査
// ---------------------------------------------------------------------------------------------

describe('用語集§7.3（層に入らない検査）', () => {
  const table = () => readTable(glossary(), '### 7.3 ');

  test('列は、検査・呼び方 の順', () => {
    assert.deepEqual(table().header, ['検査', '呼び方']);
  });

  test('呼び方は、すべて、静的テスト（実行しない検査）', () => {
    const calls = column(table(), '呼び方');
    assert.notEqual(calls.length, 0);
    for (const call of calls) {
      assert.deepEqual(
        itemsOf(call),
        ['静的テスト'],
        `呼び方「${call}」が、静的テストではありません`,
      );
    }
  });

  test('書いてある pnpm の命令が、すべて package.json の scripts にある', () => {
    const scripts = Object.keys(
      (JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts,
    );
    const commands = column(table(), '検査').flatMap((cell) =>
      [...cell.matchAll(/`pnpm ([^`\s]+)[^`]*`/g)].map((match) => match[1] ?? ''),
    );
    assert.notEqual(commands.length, 0, '表に、pnpm の命令が1つもありません');
    for (const command of commands) {
      assert.ok(
        scripts.includes(command),
        `pnpm ${command} が、package.json の scripts にありません`,
      );
    }
  });
});

// ---------------------------------------------------------------------------------------------
// CLAUDE.md
// ---------------------------------------------------------------------------------------------

describe('CLAUDE.md', () => {
  test('テストの呼び方は JSTQB の用語に従う、と書いてあり、用語集§7 を指している', () => {
    const lines = read('CLAUDE.md').split(/\r?\n/);
    assert.ok(
      lines.some((line) => line.includes('JSTQB') && line.includes('docs/11-glossary.md')),
      'CLAUDE.md に、JSTQB の用語に従うことと、docs/11-glossary.md を指す行がありません',
    );
  });
});
