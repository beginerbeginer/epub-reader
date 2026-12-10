import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  checkDocuments,
  type Environment,
  LAYERS,
  main,
  parseOptions,
  parseRequirements,
  parseTraceability,
  REAL_ENVIRONMENT,
  STAGES,
} from './check-traceability.ts';
import { discoverTests, type RepositoryTests } from './discover-tests.ts';
import { CURRENT_STAGES } from './traceability-vocabulary.ts';

// scripts/check-traceability.ts（要件定義書と対応表の食い違いの検査。docs/05 §10）の試験。
// 実行：node --test "scripts/*.test.ts"（pnpm test:scripts）。
//
// 本物の設計書は読まない。要件定義書と対応表の書き方をまねた、小さな偽の文書で、食い違いの種類ごとに、
// 検出されることを確かめる。いまの設計書が検査に通ることは、CI の `pnpm check:trace` が確かめる。

// ---------------------------------------------------------------------------------------------
// 偽の文書
// ---------------------------------------------------------------------------------------------

const GOOD_REQUIREMENT_ROWS = [
  '| AC-01 | FR-LIB-01, 02 | 取り込む |',
  '| AC-02 | FR-LIB-02、NFR-07 | 削除する |',
  '| AC-03 | NFR-01 | 測る |',
];

/** 要件定義書§10の形。節の外の表や、文中の言及は、AC として数えないことも確かめられるようにしてある。 */
function requirementsDocument(rows: readonly string[] = GOOD_REQUIREMENT_ROWS): string {
  return [
    '# 要件定義書',
    '',
    '## 3. スコープ',
    '',
    'ここでは、受け入れ基準を決めない（見出しではない行は、節の始まりに数えない）。',
    '',
    '| ID | 内容 |',
    '|---|---|',
    '| AC-90 | 受け入れ基準の節の外の表は、読まない |',
    '',
    '## 10. 受け入れ基準（Must要件とShould要件の一部）',
    '',
    'AC-91 のような、文中の言及は、数えない。',
    '',
    '| ID | 対応要件 | 検証手順（操作 → 期待結果） |',
    '|---|---|---|',
    ...rows,
    '',
    '## 11. 変更履歴・決定事項の反映',
    '',
    '| 版 | 内容 |',
    '|---|---|',
    '| 0.4 | AC-92 を追加 |',
    '',
  ].join('\n');
}

const GOOD_FUNCTIONAL_ROWS = [
  '| FR-LIB-01 取り込み | Must | R1 | 基本§7.1 | AC-01 | E2E、UI | M2-08 |',
  '| FR-LIB-02 書誌の取得 | Must | R1 | 詳細§9.2 | AC-01, 02 | MT、E2E | M2-07 |',
  '| FR-LIB-11 履歴 | Could | 対象外 | － | － | － | － |',
];

const GOOD_NON_FUNCTIONAL_ROWS = [
  '| NFR-01 起動の速さ | R1 | 基本§8 | AC-03 | PERF | M3-19 |',
  '| NFR-07 オフライン | R1 | 基本§8.1 | AC-02, 03、SEC-02 | E2E | M3-17 |',
];

const GOOD_AC_ROWS = [
  '| AC-01 | FR-LIB-01, 02 | R1 | E2E |',
  '| AC-02 | FR-LIB-02、NFR-07 | R1・R2 | MT |',
  '| AC-03 | NFR-01, 07 | R1〜R3 | PERF |',
];

/** 冒頭の表（| 項目 | 内容 |）の行。現在の段階は「なし」。 */
const GOOD_HEAD_ROWS = ['| 版 | 0.1 |', '| 現在の段階 | なし |'];

interface TraceabilityParts {
  readonly head?: readonly string[];
  readonly functional?: readonly string[];
  readonly nonFunctional?: readonly string[];
  readonly acRows?: readonly string[];
}

/** 対応表の形。リスクの表（§3）は、AC を挙げているが、要件の行ではないので、読まない。 */
function traceabilityDocument(parts: TraceabilityParts = {}): string {
  return [
    '# 要件・設計・テストの対応表',
    '',
    '| 項目 | 内容 |',
    '|---|---|',
    ...(parts.head ?? GOOD_HEAD_ROWS),
    '',
    '## 1. 機能要件',
    '',
    '### 1.1 書籍管理（LIB）',
    '',
    '| 要件 | 優先度 | 段階 | 設計 | AC | 試験の層 | タスク |',
    '|---|---|---|---|---|---|---|',
    ...(parts.functional ?? GOOD_FUNCTIONAL_ROWS),
    '',
    '## 2. 非機能要件',
    '',
    '| 要件 | 段階 | 設計 | AC・試験ID | 試験の層 | タスク |',
    '|---|---|---|---|---|---|',
    ...(parts.nonFunctional ?? GOOD_NON_FUNCTIONAL_ROWS),
    '',
    '## 3. リスク',
    '',
    'リスクの対応は、受け入れ基準から見た一覧にも出てくる。',
    '',
    '| リスク | 対策の設計 | 確かめる試験 |',
    '|---|---|---|',
    '| RSK-02 縦書きでの位置のずれ | SP-02 | EC（AC-13, 17） |',
    '',
    '## 4. 受け入れ基準から見た一覧',
    '',
    '各ACがどの要件に対応し、どの層で確かめるかの逆引き。',
    '',
    '| AC | 要件 | 段階 | 主な層 |',
    '|---|---|---|---|',
    ...(parts.acRows ?? GOOD_AC_ROWS),
    '',
    '## 5. 確認結果',
    '',
    '| 確認 | 結果 |',
    '|---|---|',
    '| ACのないMust・Should要件 | 0件 |',
    '',
  ].join('\n');
}

/** AC の欄の項目が読めないときの問題の文の、あとの部分（書き方の案内）。 */
const AC_CELL_HINT =
  '（AC は「AC-01」「AC-01, 31」の形。AC でない項目は「SEC-02」「SEC-01〜10」「－」の形。項目は「、」で区切ります）';

/** 文書の中の、1か所だけを置き換える。置き換える場所が1か所でなければ、試験の書き間違いなので、止める。 */
function replaceOnce(text: string, from: string, to: string): string {
  assert.equal(text.split(from).length - 1, 1, `置き換える場所が1か所ではない：${from}`);
  return text.replace(from, to);
}

// ---------------------------------------------------------------------------------------------
// 要件定義書
// ---------------------------------------------------------------------------------------------

describe('parseRequirements（要件定義書§10の AC 一覧）', () => {
  test('AC の番号を、表の順に読む。節の外の表や、文中の言及は、数えない', () => {
    assert.deepEqual(parseRequirements(requirementsDocument()), {
      ids: ['AC-01', 'AC-02', 'AC-03'],
      problems: [],
    });
  });

  test('受け入れ基準の節がなければ、問題にする', () => {
    const result = parseRequirements('# 要件定義書\n\n## 1. 目的\n\n文章\n');
    assert.deepEqual(result.ids, []);
    assert.deepEqual(result.problems, [
      '要件定義書：受け入れ基準の節（見出しに「受け入れ基準」を含む「## 」の行）が見つかりません',
    ]);
  });

  test('節に、AC の行が1件もなければ、問題にする', () => {
    const result = parseRequirements(requirementsDocument([]));
    assert.deepEqual(result.ids, []);
    assert.deepEqual(result.problems, ['要件定義書：受け入れ基準の節に、AC の行が1件もありません']);
  });

  test('書き方が違う番号は、問題にして、AC に数えない', () => {
    const result = parseRequirements(
      requirementsDocument([
        ...GOOD_REQUIREMENT_ROWS,
        '| AC-4 | FR-X | 手順 |',
        '| AC-100 | FR-X | 手順 |',
        '| xAC-04 | FR-X | 手順 |',
        '| AC-04x | FR-X | 手順 |',
        '| AC-xx | FR-X | 手順 |',
      ]),
    );
    assert.deepEqual(result.ids, ['AC-01', 'AC-02', 'AC-03']);
    assert.deepEqual(result.problems, [
      '要件定義書：AC の番号「AC-4」の書き方が違います（AC-NN の形。NN は2桁）',
      '要件定義書：AC の番号「AC-100」の書き方が違います（AC-NN の形。NN は2桁）',
      '要件定義書：AC の番号「xAC-04」の書き方が違います（AC-NN の形。NN は2桁）',
      '要件定義書：AC の番号「AC-04x」の書き方が違います（AC-NN の形。NN は2桁）',
      '要件定義書：AC の番号「AC-xx」の書き方が違います（AC-NN の形。NN は2桁）',
    ]);
  });

  test('行の列の数が、見出しと違えば、問題にして、AC に数えない', () => {
    const result = parseRequirements(
      requirementsDocument([
        ...GOOD_REQUIREMENT_ROWS,
        '| AC-04 |',
        '| AC-05 | FR-X | 手順 | 余分 |',
        '  | AC-06 | FR-X |  ',
      ]),
    );
    assert.deepEqual(result.ids, ['AC-01', 'AC-02', 'AC-03']);
    assert.deepEqual(result.problems, [
      '要件定義書：受け入れ基準の節の行の列の数が、見出し（3列）と違います：| AC-04 |',
      '要件定義書：受け入れ基準の節の行の列の数が、見出し（3列）と違います：| AC-05 | FR-X | 手順 | 余分 |',
      // 行の前後の空白は、示さない
      '要件定義書：受け入れ基準の節の行の列の数が、見出し（3列）と違います：| AC-06 | FR-X |',
    ]);
  });

  test('同じ番号が2回以上あれば、問題にする（1回だけ数える）', () => {
    const result = parseRequirements(
      requirementsDocument([
        ...GOOD_REQUIREMENT_ROWS,
        '| AC-02 | FR-X | 手順 |',
        '| AC-02 | FR-X | 手順 |',
      ]),
    );
    assert.deepEqual(result.ids, ['AC-01', 'AC-02', 'AC-03']);
    assert.deepEqual(result.problems, ['要件定義書：AC-02 が2回以上あります']);
  });

  test('表の行の前後の空白は、無視する', () => {
    const result = parseRequirements(
      requirementsDocument([...GOOD_REQUIREMENT_ROWS, '   | AC-04 | FR-X | 手順 |   ']),
    );
    assert.deepEqual(result, { ids: ['AC-01', 'AC-02', 'AC-03', 'AC-04'], problems: [] });
  });

  test('表の中の、「|」を含むのに「|」で始まって終わらない行は、読めない行として問題にする（黙って読み飛ばさない）。そのあとの行は、読む', () => {
    const result = parseRequirements(
      requirementsDocument([
        ...GOOD_REQUIREMENT_ROWS,
        '| AC-04 | FR-X | 末尾の | がない',
        '説明 | AC-05 | FR-X | 先頭の | がない |',
        'AC-07 | FR-X | 途中にしか | がない',
        '｜ AC-08 ｜ FR-X ｜ 全角の ｜ 縦線 ｜',
        '| AC-06 | FR-X | 手順 |',
      ]),
    );
    const broken = (line: string) =>
      `要件定義書：受け入れ基準の節の表に、読めない行があります（行は「|」で始まり、「|」で終わります）：${line}`;
    assert.deepEqual(result, {
      ids: ['AC-01', 'AC-02', 'AC-03', 'AC-06'],
      problems: [
        broken('| AC-04 | FR-X | 末尾の | がない'),
        broken('説明 | AC-05 | FR-X | 先頭の | がない |'),
        broken('AC-07 | FR-X | 途中にしか | がない'),
        broken('｜ AC-08 ｜ FR-X ｜ 全角の ｜ 縦線 ｜'),
      ],
    });
  });

  test('見出しの行も、データの行も読めないときは、見出しの問題を先に示す', () => {
    const text = replaceOnce(
      requirementsDocument([...GOOD_REQUIREMENT_ROWS, '| AC-04 | FR-X | 末尾の | がない']),
      '| ID | 対応要件 | 検証手順（操作 → 期待結果） |',
      '| ID | 対応要件 | 検証手順（操作 → 期待結果）',
    );
    assert.deepEqual(parseRequirements(text).problems, [
      '要件定義書：受け入れ基準の節の表の見出しが読めません（行は「|」で始まり、「|」で終わります）：| ID | 対応要件 | 検証手順（操作 → 期待結果）',
      '要件定義書：受け入れ基準の節の表に、読めない行があります（行は「|」で始まり、「|」で終わります）：| AC-04 | FR-X | 末尾の | がない',
    ]);
  });

  test('行が、すべて読めなくても、「AC の行が1件もありません」とは言わない（読めない行だけを示す）', () => {
    const result = parseRequirements(requirementsDocument(['| AC-01 | FR-X | 末尾の | がない']));
    assert.deepEqual(result, {
      ids: [],
      problems: [
        '要件定義書：受け入れ基準の節の表に、読めない行があります（行は「|」で始まり、「|」で終わります）：| AC-01 | FR-X | 末尾の | がない',
      ],
    });
  });

  test('見出しの行が読めない表は、行がなくても、見出しの問題を示す', () => {
    const text = replaceOnce(
      requirementsDocument([]),
      '| ID | 対応要件 | 検証手順（操作 → 期待結果） |',
      '| ID | 対応要件 | 検証手順（操作 → 期待結果）',
    );
    assert.deepEqual(parseRequirements(text), {
      ids: [],
      problems: [
        '要件定義書：受け入れ基準の節の表の見出しが読めません（行は「|」で始まり、「|」で終わります）：| ID | 対応要件 | 検証手順（操作 → 期待結果）',
        '要件定義書：受け入れ基準の節に、AC の行が1件もありません',
      ],
    });
  });

  test('セルの中の「\\|」は、区切りにせず、「|」の文字として読む', () => {
    const result = parseRequirements(
      requirementsDocument([
        ...GOOD_REQUIREMENT_ROWS,
        '| AC-04 | FR-X | 手順 a\\|b |',
        '| AC\\|05\\|06 | FR-X | 手順 |',
      ]),
    );
    assert.deepEqual(result, {
      ids: ['AC-01', 'AC-02', 'AC-03', 'AC-04'],
      problems: ['要件定義書：AC の番号「AC|05|06」の書き方が違います（AC-NN の形。NN は2桁）'],
    });
  });

  test('区切り行の「|」が欠けていても、読めない行として問題にする', () => {
    const text = replaceOnce(requirementsDocument(), '|---|---|---|', '|---|---|---');
    assert.deepEqual(parseRequirements(text), {
      ids: ['AC-01', 'AC-02', 'AC-03'],
      problems: [
        '要件定義書：受け入れ基準の節の表に、読めない行があります（行は「|」で始まり、「|」で終わります）：|---|---|---',
      ],
    });
  });

  test('表が、空行・地の文・コメントで切れたあとの、行頭か行末が「|」か「｜」の行は、読まず、問題にする（黙って捨てない）', () => {
    const cut = (...lines: string[]) =>
      parseRequirements(requirementsDocument([...GOOD_REQUIREMENT_ROWS, ...lines]));
    const stray = (line: string) =>
      `要件定義書：受け入れ基準の節の表の外に、表の行のような行があります（空行・地の文・コメントで、表が切れていませんか。全角の「｜」ではありませんか）：${line}`;
    const row = '| AC-04 | FR-X | 手順 |';
    for (const breaker of ['', '地の文（空行なし）。', '<!-- メモ -->']) {
      assert.deepEqual(
        cut(breaker, row),
        { ids: ['AC-01', 'AC-02', 'AC-03'], problems: [stray(row)] },
        `切れ目：${breaker}`,
      );
    }
    // 行頭か行末の、片方だけに「|」がある行も、表の行のつもりの行。全角の「｜」で書いた行も同じ
    for (const line of [
      '| AC-05 | FR-X | 末尾の | がない',
      'AC-06 | FR-X | 先頭の | がない |',
      '｜ AC-07 ｜ FR-X ｜ 手順 ｜',
      '｜ AC-08 | FR-X | 行頭だけが全角で、行末に縦線がない',
      'AC-09 | FR-X | 行末だけが全角 ｜',
    ]) {
      assert.deepEqual(cut('', line).problems, [stray(line)], line);
    }
    // 行の前後の空白は、判定にも、示す行にも入れない
    assert.deepEqual(cut('', `   ${row}   `).problems, [stray(row)]);
    // 切れたあとの行は、いくつあっても、1行ずつ示す
    assert.deepEqual(cut('', row, '| AC-05 | FR-X | 手順 |').problems, [
      stray(row),
      stray('| AC-05 | FR-X | 手順 |'),
    ]);
  });

  test('表の外の、行頭にも行末にも「|」がない地の文（「A | B」）は、読まず、問題にもしない', () => {
    const result = parseRequirements(
      requirementsDocument([
        ...GOOD_REQUIREMENT_ROWS,
        '',
        'A | B のような地の文は、表の行ではない。',
      ]),
    );
    assert.deepEqual(result, { ids: ['AC-01', 'AC-02', 'AC-03'], problems: [] });
  });

  test('節の最後の行が、表から切れた行でも、問題にする（次の行がなくても、別の表とは見なさない）', () => {
    const text = replaceOnce(
      requirementsDocument(),
      '| AC-03 | NFR-01 | 測る |\n\n## 11.',
      '| AC-03 | NFR-01 | 測る |\n\n| AC-04 | FR-X | 手順 |\n## 11.',
    );
    assert.deepEqual(parseRequirements(text), {
      ids: ['AC-01', 'AC-02', 'AC-03'],
      problems: [
        '要件定義書：受け入れ基準の節の表の外に、表の行のような行があります（空行・地の文・コメントで、表が切れていませんか。全角の「｜」ではありませんか）：| AC-04 | FR-X | 手順 |',
      ],
    });
  });

  test('ほかの表（要件定義書では、置いてよい）のあとの、空行で切れた表の行は、ほかの表の続きとは見なさず、問題にする', () => {
    const result = parseRequirements(
      requirementsDocument([
        ...GOOD_REQUIREMENT_ROWS,
        '',
        '| 補足 | 内容 |',
        '|---|---|',
        '| メモ | 読まない |',
        '',
        '| AC-04 | FR-X | 手順 |',
      ]),
    );
    assert.deepEqual(result, {
      ids: ['AC-01', 'AC-02', 'AC-03'],
      problems: [
        '要件定義書：受け入れ基準の節の表の外に、表の行のような行があります（空行・地の文・コメントで、表が切れていませんか。全角の「｜」ではありませんか）：| AC-04 | FR-X | 手順 |',
      ],
    });
  });

  test('見出しの行の「|」が欠けていても、表として読み、見出しの行を、読めない行として問題にする', () => {
    const header = '| ID | 対応要件 | 検証手順（操作 → 期待結果） |';
    const noTrailing = replaceOnce(
      requirementsDocument(),
      header,
      '| ID | 対応要件 | 検証手順（操作 → 期待結果）',
    );
    const noLeading = replaceOnce(
      requirementsDocument(),
      header,
      '  ID | 対応要件 | 検証手順（操作 → 期待結果） |  ',
    );
    assert.deepEqual(parseRequirements(noTrailing), {
      ids: ['AC-01', 'AC-02', 'AC-03'],
      problems: [
        '要件定義書：受け入れ基準の節の表の見出しが読めません（行は「|」で始まり、「|」で終わります）：| ID | 対応要件 | 検証手順（操作 → 期待結果）',
      ],
    });
    assert.deepEqual(parseRequirements(noLeading), {
      ids: ['AC-01', 'AC-02', 'AC-03'],
      problems: [
        '要件定義書：受け入れ基準の節の表の見出しが読めません（行は「|」で始まり、「|」で終わります）：ID | 対応要件 | 検証手順（操作 → 期待結果） |',
      ],
    });
  });

  test('区切り行は、すべてのセルが「-」だけ（寄せの「:」は付いてよい）の行。それ以外の行は、データの行', () => {
    const read = (row: string) =>
      parseRequirements(requirementsDocument([...GOOD_REQUIREMENT_ROWS, row]));
    const aligned = replaceOnce(requirementsDocument(), '|---|---|---|', '|:---|---:|:---:|');
    assert.deepEqual(parseRequirements(aligned), {
      ids: ['AC-01', 'AC-02', 'AC-03'],
      problems: [],
    });
    // 一部のセルが「-」だけの行は、区切り行ではない
    assert.deepEqual(read('| AC-04 | - | 手順 |').ids, ['AC-01', 'AC-02', 'AC-03', 'AC-04']);
    // 空のセルだけの行も、区切り行ではない（番号が空なので、問題になる）
    assert.deepEqual(read('|  |  |  |').problems, [
      '要件定義書：AC の番号「」の書き方が違います（AC-NN の形。NN は2桁）',
    ]);
    // 「-」で終わる（始まる）セルだけの行も、区切り行ではない
    assert.deepEqual(read('| AC-04- | x- | y- |').problems, [
      '要件定義書：AC の番号「AC-04-」の書き方が違います（AC-NN の形。NN は2桁）',
    ]);
    assert.deepEqual(read('| -AC-04 | -x | -y |').problems, [
      '要件定義書：AC の番号「-AC-04」の書き方が違います（AC-NN の形。NN は2桁）',
    ]);
  });

  test('表の見出しは、1列目で見分ける。ほかの列に「ID」とあっても、見出しにしない', () => {
    const rows = [...GOOD_REQUIREMENT_ROWS, '| AC-04 | ID | 手順 |'];
    assert.deepEqual(parseRequirements(requirementsDocument(rows)), {
      ids: ['AC-01', 'AC-02', 'AC-03', 'AC-04'],
      problems: [],
    });
  });

  test('節の中に、表が2つあれば、両方の AC を読む。「### 」の見出しでは、節は終わらない', () => {
    const text = replaceOnce(
      requirementsDocument(),
      '| AC-03 | NFR-01 | 測る |',
      '\n### 続き\n\n| ID | 対応要件 | 検証手順 |\n|---|---|---|\n| AC-03 | NFR-01 | 測る |',
    );
    assert.deepEqual(parseRequirements(text), { ids: ['AC-01', 'AC-02', 'AC-03'], problems: [] });
  });

  test('節に、見出しが「ID」の表が1つもなければ、AC の行が1件もない、と問題にする', () => {
    const text = replaceOnce(
      requirementsDocument(),
      '| ID | 対応要件 | 検証手順（操作 → 期待結果） |',
      '| 番号 | 対応要件 | 検証手順（操作 → 期待結果） |',
    );
    assert.deepEqual(parseRequirements(text), {
      ids: [],
      problems: ['要件定義書：受け入れ基準の節に、AC の行が1件もありません'],
    });
  });

  test('行のない表があっても、ほかの表に行があれば、AC の行が1件もない、とは言わない', () => {
    const header = '| ID | 対応要件 | 検証手順 |';
    const text = requirementsDocument([
      '',
      '### 空の表',
      '',
      header,
      '|---|---|---|',
      '',
      '### 続きの表',
      '',
      header,
      '|---|---|---|',
      ...GOOD_REQUIREMENT_ROWS,
    ]);
    assert.deepEqual(parseRequirements(text), { ids: ['AC-01', 'AC-02', 'AC-03'], problems: [] });
  });

  test('節の中の、見出しが「ID」でない別の表は、読まない', () => {
    const text = replaceOnce(
      requirementsDocument(),
      '| AC-03 | NFR-01 | 測る |',
      '| AC-03 | NFR-01 | 測る |\n\n| 補足 | 内容 |\n|---|---|\n| メモ | 読まない |',
    );
    assert.deepEqual(parseRequirements(text), { ids: ['AC-01', 'AC-02', 'AC-03'], problems: [] });
  });

  test('「### 」の見出しは、節の見出しに数えない', () => {
    const text = replaceOnce(
      requirementsDocument(),
      '## 10. 受け入れ基準（Must要件とShould要件の一部）',
      '### 9.9 受け入れ基準の書き方\n\n| ID | 内容 |\n|---|---|\n| AC-80 | 節ではない |\n\n## 10. 受け入れ基準（Must要件とShould要件の一部）',
    );
    assert.deepEqual(parseRequirements(text), { ids: ['AC-01', 'AC-02', 'AC-03'], problems: [] });
  });

  test('節が文書の最後にあって、最後の行に改行がなくても、読める', () => {
    const full = requirementsDocument();
    const text = full.slice(0, full.indexOf('## 11.')).trimEnd();
    assert.ok(text.endsWith('| AC-03 | NFR-01 | 測る |'));
    assert.deepEqual(parseRequirements(text), { ids: ['AC-01', 'AC-02', 'AC-03'], problems: [] });
  });

  test('改行が CRLF でも読める', () => {
    const result = parseRequirements(requirementsDocument().replaceAll('\n', '\r\n'));
    assert.deepEqual(result, { ids: ['AC-01', 'AC-02', 'AC-03'], problems: [] });
  });
});

// ---------------------------------------------------------------------------------------------
// 対応表
// ---------------------------------------------------------------------------------------------

describe('parseTraceability（対応表）', () => {
  test('§4の AC の行（段階・層）と、§1・§2の要件の行（AC）を読む', () => {
    assert.deepEqual(parseTraceability(traceabilityDocument()), {
      currentStage: 'なし',
      acRows: [
        { id: 'AC-01', stages: ['R1'], layers: ['E2E'] },
        { id: 'AC-02', stages: ['R1', 'R2'], layers: ['MT'] },
        { id: 'AC-03', stages: ['R1', 'R2', 'R3'], layers: ['PERF'] },
      ],
      requirementRows: [
        { id: 'FR-LIB-01', acs: ['AC-01'] },
        { id: 'FR-LIB-02', acs: ['AC-01', 'AC-02'] },
        { id: 'FR-LIB-11', acs: [] },
        { id: 'NFR-01', acs: ['AC-03'] },
        { id: 'NFR-07', acs: ['AC-02', 'AC-03'] },
      ],
      problems: [],
    });
  });

  test('段階は、1つ、「・」でつないだもの、「〜」の範囲のどれでも読む', () => {
    const rows = [
      '| AC-01 | FR-X | R2 | UT |',
      '| AC-02 | FR-X | R1・R3 | UT |',
      '| AC-03 | FR-X | R2〜R3 | UT |',
      '| AC-04 | FR-X | R1〜R3 | UT |',
      '| AC-05 | FR-X | R2〜R2 | UT |',
    ];
    const { acRows, problems } = parseTraceability(traceabilityDocument({ acRows: rows }));
    assert.deepEqual(problems, []);
    assert.deepEqual(
      acRows.map((row) => row.stages),
      [['R2'], ['R1', 'R3'], ['R2', 'R3'], ['R1', 'R2', 'R3'], ['R2']],
    );
  });

  test('層は、1つ、「・」でつないだものを読む。すべての層の名前を読める', () => {
    const rows = ['| AC-01 | FR-X | R1 | UT・PT |', `| AC-02 | FR-X | R1 | ${LAYERS.join('・')} |`];
    const { acRows, problems } = parseTraceability(traceabilityDocument({ acRows: rows }));
    assert.deepEqual(problems, []);
    assert.deepEqual(
      acRows.map((row) => row.layers),
      [['UT', 'PT'], [...LAYERS]],
    );
    assert.deepEqual([...LAYERS], ['UT', 'PT', 'MT', 'UI', 'VRT', 'EC', 'E2E', 'PKG', 'PERF']);
    assert.deepEqual([...STAGES], ['R1', 'R2', 'R3']);
  });

  test('読めない段階・層は、問題にする（その行は、AC の行に数えない）', () => {
    const { acRows, problems } = parseTraceability(
      traceabilityDocument({
        acRows: [
          '| AC-01 | FR-X | R4 | E2E |',
          '| AC-02 | FR-X | R1・R9 | E2E |',
          '| AC-03 | FR-X | R3〜R1 | E2E |',
          '| AC-04 | FR-X | R1 | XX |',
          '| AC-05 | FR-X | R1 | E2E・YY |',
          '| AC-06 | FR-X | R1〜R2〜R3 | E2E |',
          '| AC-07 | FR-X | R9〜R2 | E2E |',
          '| AC-08 | FR-X | R1〜R9 | E2E |',
          '| AC-09 | FR-X |  | E2E |',
          '| AC-10 | FR-X | R1 | E2E |',
        ],
      }),
    );
    assert.deepEqual(
      acRows.map((row) => row.id),
      ['AC-10'],
    );
    assert.deepEqual(problems, [
      '対応表：§4の AC-01 の段階「R4」が読めません（R1、R2、R3。「R2・R3」「R1〜R3」の書き方もできます）',
      '対応表：§4の AC-02 の段階「R1・R9」が読めません（R1、R2、R3。「R2・R3」「R1〜R3」の書き方もできます）',
      '対応表：§4の AC-03 の段階「R3〜R1」が読めません（R1、R2、R3。「R2・R3」「R1〜R3」の書き方もできます）',
      '対応表：§4の AC-04 の層「XX」が読めません（UT、PT、MT、UI、VRT、EC、E2E、PKG、PERF）',
      '対応表：§4の AC-05 の層「E2E・YY」が読めません（UT、PT、MT、UI、VRT、EC、E2E、PKG、PERF）',
      '対応表：§4の AC-06 の段階「R1〜R2〜R3」が読めません（R1、R2、R3。「R2・R3」「R1〜R3」の書き方もできます）',
      '対応表：§4の AC-07 の段階「R9〜R2」が読めません（R1、R2、R3。「R2・R3」「R1〜R3」の書き方もできます）',
      '対応表：§4の AC-08 の段階「R1〜R9」が読めません（R1、R2、R3。「R2・R3」「R1〜R3」の書き方もできます）',
      '対応表：§4の AC-09 の段階「」が読めません（R1、R2、R3。「R2・R3」「R1〜R3」の書き方もできます）',
    ]);
  });

  test('§4の行の列の数が違えば、問題にする', () => {
    const { acRows, problems } = parseTraceability(
      traceabilityDocument({
        acRows: [
          '| AC-01 | FR-X | R1 |',
          '| AC-02 | FR-X | R1 | E2E | 余分 |',
          ...GOOD_AC_ROWS.slice(2),
        ],
      }),
    );
    assert.deepEqual(
      acRows.map((row) => row.id),
      ['AC-03'],
    );
    assert.deepEqual(problems, [
      '対応表：§4の行の列の数が、見出し（4列）と違います：| AC-01 | FR-X | R1 |',
      '対応表：§4の行の列の数が、見出し（4列）と違います：| AC-02 | FR-X | R1 | E2E | 余分 |',
    ]);
  });

  test('§4の表の中の、「|」を含むのに「|」で始まって終わらない行は、読めない行として問題にする。そのあとの行は、読む', () => {
    const { acRows, problems } = parseTraceability(
      traceabilityDocument({
        acRows: [
          '| AC-01 | FR-X | R1 | E2E',
          '| AC-02 | FR-X | R1 | MT |',
          'AC-03 | FR-X | R1 | PERF |',
          '| AC-04 | FR-X | R1 | UT |',
        ],
      }),
    );
    assert.deepEqual(
      acRows.map((row) => row.id),
      ['AC-02', 'AC-04'],
    );
    assert.deepEqual(problems, [
      '対応表：§4の表に、読めない行があります（行は「|」で始まり、「|」で終わります）：| AC-01 | FR-X | R1 | E2E',
      '対応表：§4の表に、読めない行があります（行は「|」で始まり、「|」で終わります）：AC-03 | FR-X | R1 | PERF |',
    ]);
  });

  test('§4の表が、空行・地の文・コメントで切れたあとの、行頭か行末が「|」の行は、読まず、問題にする（黙って捨てない）', () => {
    const stray = (line: string) =>
      `対応表：§4の表の外に、表の行のような行があります（空行・地の文・コメントで、表が切れていませんか。全角の「｜」ではありませんか）：${line}`;
    for (const breaker of ['', '地の文で、表は終わる。', '<!-- メモ -->']) {
      const { acRows, problems } = parseTraceability(
        traceabilityDocument({
          acRows: [
            ...GOOD_AC_ROWS,
            breaker,
            '| AC-04 | FR-X | R1 | E2E',
            '| AC-05 | FR-X | R1 | E2E |',
          ],
        }),
      );
      assert.deepEqual(
        acRows.map((row) => row.id),
        ['AC-01', 'AC-02', 'AC-03'],
        `切れ目：${breaker}`,
      );
      assert.deepEqual(
        problems,
        [stray('| AC-04 | FR-X | R1 | E2E'), stray('| AC-05 | FR-X | R1 | E2E |')],
        `切れ目：${breaker}`,
      );
    }
    // 行の前後の空白は、判定にも、示す行にも入れない
    assert.deepEqual(
      parseTraceability(
        traceabilityDocument({
          acRows: [...GOOD_AC_ROWS, '', '   | AC-04 | FR-X | R1 | E2E |   '],
        }),
      ).problems,
      [stray('| AC-04 | FR-X | R1 | E2E |')],
    );
  });

  test('§4の表の外の、行頭にも行末にも「|」がない地の文（「A | B」）は、読まず、問題にもしない', () => {
    const { acRows, problems } = parseTraceability(
      traceabilityDocument({
        acRows: [...GOOD_AC_ROWS, '', 'A | B のような地の文は、表の行ではない。'],
      }),
    );
    assert.equal(acRows.length, 3);
    assert.deepEqual(problems, []);
  });

  test('§4の表の見出しの行も、データの行も読めないとき、行が1件もないときの問題は、重ねない', () => {
    const text = replaceOnce(
      traceabilityDocument({ acRows: ['| AC-01 | FR-X | R1 | E2E'] }),
      '| AC | 要件 | 段階 | 主な層 |',
      '| AC | 要件 | 段階 | 主な層',
    );
    assert.deepEqual(parseTraceability(text).problems, [
      '対応表：§4の表の見出しが読めません（行は「|」で始まり、「|」で終わります）：| AC | 要件 | 段階 | 主な層',
      '対応表：§4の表に、読めない行があります（行は「|」で始まり、「|」で終わります）：| AC-01 | FR-X | R1 | E2E',
    ]);
  });

  test('§4の AC の番号が、書き方が違う・重なるときは、問題にする', () => {
    const { acRows, problems } = parseTraceability(
      traceabilityDocument({
        acRows: [
          '| AC-1 | FR-X | R1 | E2E |',
          '| AC-02 | FR-X | R1 | E2E |',
          '| AC-02 | FR-X | R2 | UT |',
          '| AC-02 | FR-X | R3 | PT |',
        ],
      }),
    );
    assert.deepEqual(acRows, [{ id: 'AC-02', stages: ['R1'], layers: ['E2E'] }]);
    assert.deepEqual(problems, [
      '対応表：§4の AC の番号「AC-1」の書き方が違います（AC-NN の形。NN は2桁）',
      '対応表：§4に AC-02 が2回以上あります',
    ]);
  });

  test('§4がなければ、問題にする', () => {
    const text = replaceOnce(
      traceabilityDocument(),
      '## 4. 受け入れ基準から見た一覧',
      '## 4. 別の節',
    );
    assert.deepEqual(parseTraceability(text).problems, [
      '対応表：受け入れ基準から見た一覧（見出しに「受け入れ基準から見た一覧」を含む「## 」の行）が見つかりません',
    ]);
  });

  test('§4に AC の行が1件もなければ、問題にする', () => {
    assert.deepEqual(parseTraceability(traceabilityDocument({ acRows: [] })).problems, [
      '対応表：§4に、AC の行が1件もありません',
    ]);
  });

  test('§4の表の見出しの1列目が「AC」でなければ、その表は読まず、問題にする（見出しの書き間違いで、表が黙って落ちない）', () => {
    const text = replaceOnce(
      traceabilityDocument(),
      '| AC | 要件 | 段階 | 主な層 |',
      '| 番号 | 要件 | 段階 | 主な層 |',
    );
    assert.deepEqual(parseTraceability(text).problems, [
      '対応表：§4の表のほかに、見出しの1列目が「AC」でない表があります（この節には、1列目が「AC」の表だけを置きます）：| 番号 | 要件 | 段階 | 主な層 |',
      '対応表：§4に、AC の行が1件もありません',
    ]);
  });

  test('対応表の、読む節の中の、見出しの1列目が違う表は、行も含めて、1件だけ問題にする。節の外の表（§3のリスクなど）は、読まず、問題にもしない', () => {
    const text = replaceOnce(
      traceabilityDocument(),
      '| AC-03 | NFR-01, 07 | R1〜R3 | PERF |',
      '| AC-03 | NFR-01, 07 | R1〜R3 | PERF |\n\n  | 補足 | 内容 |  \n|---|---|\n| メモ | 読まない |',
    );
    // 示す見出しの行は、前後の空白を除いたもの
    assert.deepEqual(parseTraceability(text).problems, [
      '対応表：§4の表のほかに、見出しの1列目が「AC」でない表があります（この節には、1列目が「AC」の表だけを置きます）：| 補足 | 内容 |',
    ]);
  });

  test('区切り行の端の「|」が欠けた別の表は、ほかの表とは見なさず、表の外の行として、1行ずつ問題にする（黙って落とさない）', () => {
    const text = replaceOnce(
      traceabilityDocument(),
      '| AC-03 | NFR-01, 07 | R1〜R3 | PERF |',
      '| AC-03 | NFR-01, 07 | R1〜R3 | PERF |\n\n| 補足 | 内容 |\n--- | ---\n| メモ | 読まない |',
    );
    const stray = (line: string) =>
      `対応表：§4の表の外に、表の行のような行があります（空行・地の文・コメントで、表が切れていませんか。全角の「｜」ではありませんか）：${line}`;
    assert.deepEqual(parseTraceability(text).problems, [
      stray('| 補足 | 内容 |'),
      stray('| メモ | 読まない |'),
    ]);
  });

  test('要件の表の見出しの1列目が「要件」でなければ、その表は読まず、問題にする（機能要件の表も、非機能要件の表も）', () => {
    const base = traceabilityDocument();
    const functional = parseTraceability(
      replaceOnce(
        base,
        '| 要件 | 優先度 | 段階 | 設計 | AC | 試験の層 | タスク |',
        '| 要旨 | 優先度 | 段階 | 設計 | AC | 試験の層 | タスク |',
      ),
    );
    assert.deepEqual(functional.problems, [
      '対応表：§1・§2の要件の表のほかに、見出しの1列目が「要件」でない表があります（この節には、1列目が「要件」の表だけを置きます）：| 要旨 | 優先度 | 段階 | 設計 | AC | 試験の層 | タスク |',
    ]);
    // 読まなかった表の行は、要件の行に数えない
    assert.deepEqual(
      functional.requirementRows.map((row) => row.id),
      ['NFR-01', 'NFR-07'],
    );
    const nonFunctional = parseTraceability(
      replaceOnce(
        base,
        '| 要件 | 段階 | 設計 | AC・試験ID | 試験の層 | タスク |',
        '| 要旨 | 段階 | 設計 | AC・試験ID | 試験の層 | タスク |',
      ),
    );
    assert.deepEqual(nonFunctional.problems, [
      '対応表：§1・§2の要件の表のほかに、見出しの1列目が「要件」でない表があります（この節には、1列目が「要件」の表だけを置きます）：| 要旨 | 段階 | 設計 | AC・試験ID | 試験の層 | タスク |',
    ]);
    assert.deepEqual(
      nonFunctional.requirementRows.map((row) => row.id),
      ['FR-LIB-01', 'FR-LIB-02', 'FR-LIB-11'],
    );
  });

  test('要件の表が、空行・地の文・コメントで切れたあとの、行頭か行末が「|」か「｜」の行は、読まず、問題にする（無効な AC を挙げる行が、すり抜けない）', () => {
    const stray = (line: string) =>
      `対応表：§1・§2の要件の表の外に、表の行のような行があります（空行・地の文・コメントで、表が切れていませんか。全角の「｜」ではありませんか）：${line}`;
    const functionalRow = '| FR-LIB-09 新規 | Must | R1 | 基本§6.2 | AC-99 | UT | M3-03 |';
    const nonFunctionalRow = '| NFR-09 新規 | R1 | 基本§8 | AC-99 | UT | M3-03 |';
    for (const breaker of ['', '地の文。', '<!-- メモ -->']) {
      const { requirementRows, problems } = parseTraceability(
        traceabilityDocument({
          functional: [...GOOD_FUNCTIONAL_ROWS, breaker, functionalRow],
          nonFunctional: [...GOOD_NON_FUNCTIONAL_ROWS, breaker, nonFunctionalRow],
        }),
      );
      assert.deepEqual(
        problems,
        [stray(functionalRow), stray(nonFunctionalRow)],
        `切れ目：${breaker}`,
      );
      assert.ok(!requirementRows.some((row) => row.id === 'FR-LIB-09' || row.id === 'NFR-09'));
    }
    // 全角の「｜」で書いた行は、表の外なら、表の行のつもりの行。末尾の「|」がない行も同じ
    const fullWidth = '｜ FR-LIB-09 新規 ｜ Must ｜ R1 ｜ 基本§6.2 ｜ AC-99 ｜ UT ｜ M3-03 ｜';
    const noTrailing = '| FR-LIB-09 新規 | Must | R1 | 基本§6.2 | AC-99 | UT | M3-03';
    for (const row of [fullWidth, noTrailing]) {
      const { problems } = parseTraceability(
        traceabilityDocument({ functional: [...GOOD_FUNCTIONAL_ROWS, '', row] }),
      );
      assert.deepEqual(problems, [stray(row)], row);
    }
  });

  test('セルの中の「\\|」は、区切りにせず、「|」の文字として読む（要件の行の列の数が、ずれない）', () => {
    const { requirementRows, problems } = parseTraceability(
      traceabilityDocument({
        functional: [
          '| FR-A-01 a | Must | R1 | 詳細§9.2、a\\|b | AC-01, 02 | UI | M3 |',
          ...GOOD_FUNCTIONAL_ROWS,
        ],
      }),
    );
    assert.deepEqual(problems, []);
    assert.deepEqual(requirementRows[0], { id: 'FR-A-01', acs: ['AC-01', 'AC-02'] });
  });

  test('AC の列は、「AC」と「AC・試験ID」のどちらの見出しでも読む。AC のない要件（「－」）は、空', () => {
    const { requirementRows, problems } = parseTraceability(traceabilityDocument());
    assert.deepEqual(problems, []);
    assert.deepEqual(requirementRows.find((row) => row.id === 'FR-LIB-11')?.acs, []);
    assert.deepEqual(requirementRows.find((row) => row.id === 'NFR-07')?.acs, ['AC-02', 'AC-03']);
  });

  test('要件の行が挙げる AC は、「,」でつないだ番号を、すべて読む。「、」のあとの別のID（SEC-02 など）は、AC に数えない', () => {
    const { requirementRows, problems } = parseTraceability(
      traceabilityDocument({
        functional: [
          '| FR-A-01 a | Must | R1 | 設計 | AC-04, 28, 33 | UI | M3 |',
          '| FR-A-02 b | Must | R1 | 設計 | AC-04、AC-28 | UI | M3 |',
          '| FR-A-03 c | Must | R1 | 設計 | AC-21, 27、SEC-02 | UI | M3 |',
          '| FR-A-04 d | Must | R1 | 設計 | AC-27、SEC-01〜10 | UI | M3 |',
          '| FR-A-05 e | Must | R1 | 設計 | AC-04,28,  33 | UI | M3 |',
        ],
      }),
    );
    assert.deepEqual(problems, []);
    assert.deepEqual(
      requirementRows.filter((row) => row.id.startsWith('FR-A')),
      [
        { id: 'FR-A-01', acs: ['AC-04', 'AC-28', 'AC-33'] },
        { id: 'FR-A-02', acs: ['AC-04', 'AC-28'] },
        { id: 'FR-A-03', acs: ['AC-21', 'AC-27'] },
        { id: 'FR-A-04', acs: ['AC-27'] },
        { id: 'FR-A-05', acs: ['AC-04', 'AC-28', 'AC-33'] },
      ],
    );
  });

  test('桁の足りない番号（AC-1）も、AC として読む（要件定義書にないので、あとの突き合わせで見つかる）', () => {
    const { requirementRows } = parseTraceability(
      traceabilityDocument({
        functional: ['| FR-A-01 a | Must | R1 | 設計 | AC-1, 2 | UI | M3 |'],
      }),
    );
    assert.deepEqual(requirementRows[0], { id: 'FR-A-01', acs: ['AC-1', 'AC-2'] });
  });

  test('AC の欄の項目（「、」で区切る）のうち、「AC」を含むものは、「AC-01」「AC-01, 31」の形でなければ、問題にする（読み違えて受け付けない）', () => {
    const { requirementRows, problems } = parseTraceability(
      traceabilityDocument({
        functional: [
          '| FR-A-01 a | Must | R1 | 設計 | AC-31x | UI | M3 |',
          '| FR-A-02 b | Must | R1 | 設計 | AC-04、AC-28x、SEC-02 | UI | M3 |',
          '| FR-A-03 c | Must | R1 | 設計 | AC-04, 28x | UI | M3 |',
          '| FR-A-04 d | Must | R1 | 設計 | AC31、xAC-04、（AC-05） | UI | M3 |',
          '| FR-A-05 e | Must | R1 | 設計 | AC-04〜06、AC-07, AC-08 | UI | M3 |',
          '| FR-A-06 f | Must | R1 | 設計 | AC-04，28 | UI | M3 |',
          '| FR-A-07 g | Must | R1 | 設計 | AC-04, 28, | UI | M3 |',
        ],
      }),
    );
    assert.deepEqual(problems, [
      `対応表：要件 FR-A-01 の AC の欄の「AC-31x」が読めません${AC_CELL_HINT}`,
      `対応表：要件 FR-A-02 の AC の欄の「AC-28x」が読めません${AC_CELL_HINT}`,
      `対応表：要件 FR-A-03 の AC の欄の「AC-04, 28x」が読めません${AC_CELL_HINT}`,
      `対応表：要件 FR-A-04 の AC の欄の「AC31」が読めません${AC_CELL_HINT}`,
      `対応表：要件 FR-A-04 の AC の欄の「xAC-04」が読めません${AC_CELL_HINT}`,
      `対応表：要件 FR-A-04 の AC の欄の「（AC-05）」が読めません${AC_CELL_HINT}`,
      `対応表：要件 FR-A-05 の AC の欄の「AC-04〜06」が読めません${AC_CELL_HINT}`,
      `対応表：要件 FR-A-05 の AC の欄の「AC-07, AC-08」が読めません${AC_CELL_HINT}`,
      `対応表：要件 FR-A-06 の AC の欄の「AC-04，28」が読めません${AC_CELL_HINT}`,
      `対応表：要件 FR-A-07 の AC の欄の「AC-04, 28,」が読めません${AC_CELL_HINT}`,
    ]);
    // 読めない項目だけを捨てる。同じ欄の、読める項目と、行そのものは、残す
    assert.deepEqual(
      requirementRows.filter((row) => row.id.startsWith('FR-A')),
      [
        { id: 'FR-A-01', acs: [] },
        { id: 'FR-A-02', acs: ['AC-04'] },
        { id: 'FR-A-03', acs: [] },
        { id: 'FR-A-04', acs: [] },
        { id: 'FR-A-05', acs: [] },
        { id: 'FR-A-06', acs: [] },
        { id: 'FR-A-07', acs: [] },
      ],
    );
  });

  test('AC の欄の、「AC」を含まない項目も、「SEC-02」「SEC-01〜10」「－」（か空）の形でなければ、問題にする（黙って捨てない）', () => {
    const { requirementRows, problems } = parseTraceability(
      traceabilityDocument({
        functional: [
          '| FR-A-01 a | Must | R1 | 設計 | AC-21、27 | UI | M3 |',
          '| FR-A-02 b | Must | R1 | 設計 | 99、28x | UI | M3 |',
          '| FR-A-03 c | Must | R1 | 設計 | ac-99、ＡＣ-99 | UI | M3 |',
          '| FR-A-04 d | Must | R1 | 設計 | 未定、TBD | UI | M3 |',
          '| FR-A-05 e | Must | R1 | 設計 | sec-02、SEC-2x、SEC-、（SEC-02） | UI | M3 |',
          '| FR-A-06 f | Must | R1 | 設計 | SEC-01〜、SEC-01〜10x | UI | M3 |',
          '| FR-A-07 g | Must | R1 | 設計 | 99-01、SEC-abc-01 | UI | M3 |',
          '| FR-A-08 h | Must | R1 | 設計 | SEC-01〜10〜20、SEC-01~10 | UI | M3 |',
        ],
      }),
    );
    assert.deepEqual(problems, [
      `対応表：要件 FR-A-01 の AC の欄の「27」が読めません${AC_CELL_HINT}`,
      `対応表：要件 FR-A-02 の AC の欄の「99」が読めません${AC_CELL_HINT}`,
      `対応表：要件 FR-A-02 の AC の欄の「28x」が読めません${AC_CELL_HINT}`,
      `対応表：要件 FR-A-03 の AC の欄の「ac-99」が読めません${AC_CELL_HINT}`,
      `対応表：要件 FR-A-03 の AC の欄の「ＡＣ-99」が読めません${AC_CELL_HINT}`,
      `対応表：要件 FR-A-04 の AC の欄の「未定」が読めません${AC_CELL_HINT}`,
      `対応表：要件 FR-A-04 の AC の欄の「TBD」が読めません${AC_CELL_HINT}`,
      `対応表：要件 FR-A-05 の AC の欄の「sec-02」が読めません${AC_CELL_HINT}`,
      `対応表：要件 FR-A-05 の AC の欄の「SEC-2x」が読めません${AC_CELL_HINT}`,
      `対応表：要件 FR-A-05 の AC の欄の「SEC-」が読めません${AC_CELL_HINT}`,
      `対応表：要件 FR-A-05 の AC の欄の「（SEC-02）」が読めません${AC_CELL_HINT}`,
      `対応表：要件 FR-A-06 の AC の欄の「SEC-01〜」が読めません${AC_CELL_HINT}`,
      `対応表：要件 FR-A-06 の AC の欄の「SEC-01〜10x」が読めません${AC_CELL_HINT}`,
      `対応表：要件 FR-A-07 の AC の欄の「99-01」が読めません${AC_CELL_HINT}`,
      `対応表：要件 FR-A-07 の AC の欄の「SEC-abc-01」が読めません${AC_CELL_HINT}`,
      `対応表：要件 FR-A-08 の AC の欄の「SEC-01〜10〜20」が読めません${AC_CELL_HINT}`,
      `対応表：要件 FR-A-08 の AC の欄の「SEC-01~10」が読めません${AC_CELL_HINT}`,
    ]);
    assert.deepEqual(
      requirementRows.filter((row) => row.id.startsWith('FR-A')).map((row) => row.acs),
      [['AC-21'], [], [], [], [], [], [], []],
    );
  });

  test('AC の欄の項目の前後の空白は、無視する。AC でない項目（SEC-02、PERF-01、－、空）は、AC に数えず、問題にもしない', () => {
    const { requirementRows, problems } = parseTraceability(
      traceabilityDocument({
        functional: [
          '| FR-A-01 a | Must | R1 | 設計 | AC-04  、  AC-28 、SEC-02、、－ | UI | M3 |',
          '| FR-A-02 b | Must | R1 | 設計 | SEC-01〜10 | UI | M3 |',
          '| FR-A-03 c | Must | R1 | 設計 | PERF-01、E2E-LAUNCH-03、SEC-ACL-01、- | UI | M3 |',
        ],
      }),
    );
    assert.deepEqual(problems, []);
    assert.deepEqual(
      requirementRows.filter((row) => row.id.startsWith('FR-A')),
      [
        { id: 'FR-A-01', acs: ['AC-04', 'AC-28'] },
        { id: 'FR-A-02', acs: [] },
        { id: 'FR-A-03', acs: [] },
      ],
    );
  });

  test('要件の表の中の、「|」を含むのに「|」で始まって終わらない行は、読めない行として問題にする。そのあとの行は、読む', () => {
    const { requirementRows, problems } = parseTraceability(
      traceabilityDocument({
        functional: [
          ...GOOD_FUNCTIONAL_ROWS.slice(0, 1),
          '| FR-LIB-02 書誌の取得 | Must | R1 | 詳細§9.2 | AC-99 | MT、E2E | M2-07',
          ...GOOD_FUNCTIONAL_ROWS.slice(2),
        ],
        nonFunctional: [
          'NFR-01 起動の速さ | R1 | 基本§8 | AC-03 | PERF | M3-19 |',
          ...GOOD_NON_FUNCTIONAL_ROWS.slice(1),
        ],
      }),
    );
    assert.deepEqual(problems, [
      '対応表：§1・§2の要件の表に、読めない行があります（行は「|」で始まり、「|」で終わります）：| FR-LIB-02 書誌の取得 | Must | R1 | 詳細§9.2 | AC-99 | MT、E2E | M2-07',
      '対応表：§1・§2の要件の表に、読めない行があります（行は「|」で始まり、「|」で終わります）：NFR-01 起動の速さ | R1 | 基本§8 | AC-03 | PERF | M3-19 |',
    ]);
    assert.deepEqual(
      requirementRows.map((row) => row.id),
      ['FR-LIB-01', 'FR-LIB-11', 'NFR-07'],
    );
  });

  test('見出しの行の「|」が欠けていても、表として読み、見出しの行を、読めない行として問題にする（§4と要件の表）', () => {
    const text = replaceOnce(
      replaceOnce(
        traceabilityDocument(),
        '| AC | 要件 | 段階 | 主な層 |',
        '| AC | 要件 | 段階 | 主な層',
      ),
      '| 要件 | 段階 | 設計 | AC・試験ID | 試験の層 | タスク |',
      '要件 | 段階 | 設計 | AC・試験ID | 試験の層 | タスク |',
    );
    const result = parseTraceability(text);
    assert.deepEqual(result.problems, [
      '対応表：§1・§2の要件の表の見出しが読めません（行は「|」で始まり、「|」で終わります）：要件 | 段階 | 設計 | AC・試験ID | 試験の層 | タスク |',
      '対応表：§4の表の見出しが読めません（行は「|」で始まり、「|」で終わります）：| AC | 要件 | 段階 | 主な層',
    ]);
    // 見出しが読めなくても、表の行は、ふだんどおり読む
    assert.deepEqual({ ...result, problems: [] }, parseTraceability(traceabilityDocument()));
  });

  test('要件の表が、AC の列を持たなければ、問題にする', () => {
    const text = replaceOnce(
      traceabilityDocument(),
      '| 要件 | 段階 | 設計 | AC・試験ID | 試験の層 | タスク |',
      '| 要件 | 段階 | 設計 | 試験ID | 試験の層 | タスク |',
    );
    const { problems, requirementRows } = parseTraceability(text);
    assert.deepEqual(problems, [
      '対応表：§1・§2の要件の表に、AC の列（見出しが「AC」または「AC・試験ID」）がありません',
    ]);
    // AC の列のない表の行は、要件の行に数えない
    assert.deepEqual(
      requirementRows.map((row) => row.id),
      ['FR-LIB-01', 'FR-LIB-02', 'FR-LIB-11'],
    );
  });

  test('どの要件の表も、AC の列を持たなければ、表ごとに問題にする（要件の行が1件もない、とは重ねない）', () => {
    const text = replaceOnce(
      replaceOnce(
        traceabilityDocument(),
        '| 要件 | 段階 | 設計 | AC・試験ID | 試験の層 | タスク |',
        '| 要件 | 段階 | 設計 | 試験ID | 試験の層 | タスク |',
      ),
      '| 要件 | 優先度 | 段階 | 設計 | AC | 試験の層 | タスク |',
      '| 要件 | 優先度 | 段階 | 設計 | 試験 | 試験の層 | タスク |',
    );
    const { problems, requirementRows } = parseTraceability(text);
    const message =
      '対応表：§1・§2の要件の表に、AC の列（見出しが「AC」または「AC・試験ID」）がありません';
    assert.deepEqual(problems, [message, message]);
    assert.deepEqual(requirementRows, []);
  });

  test('要件の行の列の数が、見出しと違えば、問題にする（行の前後の空白は、示さない）', () => {
    const { requirementRows, problems } = parseTraceability(
      traceabilityDocument({
        functional: [
          '  | FR-A-01 a | Must | R1 | 設計 | AC-04 |  ',
          '| FR-A-02 b | Must | R1 | 設計 | AC-04 | UI | M3 | 余分 |',
          ...GOOD_FUNCTIONAL_ROWS,
        ],
      }),
    );
    assert.deepEqual(problems, [
      '対応表：§1・§2の要件の行の列の数が、見出し（7列）と違います：| FR-A-01 a | Must | R1 | 設計 | AC-04 |',
      '対応表：§1・§2の要件の行の列の数が、見出し（7列）と違います：| FR-A-02 b | Must | R1 | 設計 | AC-04 | UI | M3 | 余分 |',
    ]);
    assert.ok(!requirementRows.some((row) => row.id === 'FR-A-01' || row.id === 'FR-A-02'));
  });

  test('問題は、文書に出てくる順（§1・§2、§4）に示す', () => {
    const { problems } = parseTraceability(
      traceabilityDocument({
        functional: ['| FR-A-01 a | Must | R1 | 設計 | AC-04 |', ...GOOD_FUNCTIONAL_ROWS],
        acRows: ['| AC-01 | FR-X | R1 | XX |', ...GOOD_AC_ROWS.slice(1)],
      }),
    );
    assert.deepEqual(problems, [
      '対応表：§1・§2の要件の行の列の数が、見出し（7列）と違います：| FR-A-01 a | Must | R1 | 設計 | AC-04 |',
      '対応表：§4の AC-01 の層「XX」が読めません（UT、PT、MT、UI、VRT、EC、E2E、PKG、PERF）',
    ]);
  });

  test('要件の節（機能要件・非機能要件）が見つからなければ、問題にする', () => {
    const noFunctional = replaceOnce(traceabilityDocument(), '## 1. 機能要件', '## 1. 別の節');
    // 「非機能要件」の節を、「機能要件」の節と取り違えない（「機能要件」を文字として含んでいても）
    assert.deepEqual(parseTraceability(noFunctional).problems, [
      '対応表：機能要件の節（番号を除いて「機能要件」で始まる「## 」の見出し）が見つかりません',
    ]);
    const noNonFunctional = replaceOnce(traceabilityDocument(), '## 2. 非機能要件', '## 2. 別の節');
    assert.deepEqual(parseTraceability(noNonFunctional).problems, [
      '対応表：非機能要件の節（番号を除いて「非機能要件」で始まる「## 」の見出し）が見つかりません',
    ]);
  });

  test('節の見出しは、番号（「1. 」）があってもなくても、「## 」のあとの空白がいくつあっても、見つける', () => {
    const base = traceabilityDocument();
    const withoutFunctionalNumber = base
      .replace('## 1. 機能要件', '## 機能要件')
      .replace('## 2. 非機能要件', '##  2.  非機能要件');
    const withoutNonFunctionalNumber = base
      .replace('## 1. 機能要件', '##  1.  機能要件')
      .replace('## 2. 非機能要件', '## 非機能要件');
    assert.deepEqual(parseTraceability(withoutFunctionalNumber), parseTraceability(base));
    assert.deepEqual(parseTraceability(withoutNonFunctionalNumber), parseTraceability(base));
  });

  test('要件の行が1件もなければ、問題にする', () => {
    assert.deepEqual(
      parseTraceability(traceabilityDocument({ functional: [], nonFunctional: [] })).problems,
      ['対応表：§1・§2に、要件の行が1件もありません'],
    );
  });

  test('改行が CRLF でも読める', () => {
    const text = traceabilityDocument().replaceAll('\n', '\r\n');
    assert.deepEqual(parseTraceability(text), parseTraceability(traceabilityDocument()));
  });
});

describe('parseTraceability：現在の段階（冒頭の表）', () => {
  const read = (head: readonly string[]) => parseTraceability(traceabilityDocument({ head }));
  const MISSING =
    '対応表：冒頭の表に、「現在の段階」の行がありません（「| 現在の段階 | なし |」の形。値は R1、R2、R3、なし）';

  for (const value of CURRENT_STAGES) {
    test(`「現在の段階」の行を読む：${value}`, () => {
      const { currentStage, problems } = read(['| 版 | 0.1 |', `| 現在の段階 | ${value} |`]);
      assert.equal(currentStage, value);
      assert.deepEqual(problems, []);
    });
  }

  test('行は、表のどこにあってもよい。セルの前後の空白は、読み飛ばす', () => {
    assert.equal(read(['|  現在の段階  |  R2  |', '| 版 | 0.1 |']).currentStage, 'R2');
    const rows = ['| 版 | 0.1 |', '| 作成日 | 2026-12-05 |', '| 現在の段階 | R3 |'];
    assert.equal(read(rows).currentStage, 'R3');
  });

  test('「現在の段階」の行がなければ、問題にして、「なし」として扱う', () => {
    const { currentStage, problems } = read(['| 版 | 0.1 |']);
    assert.equal(currentStage, 'なし');
    assert.deepEqual(problems, [MISSING]);
  });

  test('冒頭の表がなくても、同じ問題にする', () => {
    const headTable = ['| 項目 | 内容 |', '|---|---|', ...GOOD_HEAD_ROWS].join('\n');
    const text = replaceOnce(traceabilityDocument(), `${headTable}\n\n`, '');
    const { currentStage, problems } = parseTraceability(text);
    assert.equal(currentStage, 'なし');
    assert.deepEqual(problems, [MISSING]);
  });

  test('「現在の段階」の行が2つ以上あれば、値が同じでも、問題にして、「なし」として扱う', () => {
    for (const rows of [
      ['| 現在の段階 | R1 |', '| 現在の段階 | R2 |'],
      ['| 現在の段階 | R1 |', '| 版 | 0.1 |', '| 現在の段階 | R1 |'],
    ]) {
      const { currentStage, problems } = read(rows);
      assert.equal(currentStage, 'なし');
      assert.deepEqual(problems, ['対応表：冒頭の表に、「現在の段階」の行が2回以上あります']);
    }
  });

  for (const value of ['R4', 'r1', 'R1・R2', 'R1〜R3', '完了', '', 'なし。', 'none']) {
    test(`読めない値は、問題にして、「なし」として扱う：「${value}」`, () => {
      const { currentStage, problems } = read([`| 現在の段階 | ${value} |`]);
      assert.equal(currentStage, 'なし');
      assert.deepEqual(problems, [
        `対応表：冒頭の表の現在の段階「${value}」が読めません（R1、R2、R3、なし）`,
      ]);
    });
  }

  test('「|」が欠けた行は、問題にして、「現在の段階」の行に数えない', () => {
    const { currentStage, problems } = read(['| 版 | 0.1 |', '| 現在の段階 | R1']);
    assert.equal(currentStage, 'なし');
    assert.deepEqual(problems, [
      '対応表：冒頭の表に、読めない行があります（行は「|」で始まり、「|」で終わります）：| 現在の段階 | R1',
      MISSING,
    ]);
  });

  test('列の数が見出しと違う行は、問題にして、「現在の段階」の行に数えない', () => {
    const { currentStage, problems } = read(['| 現在の段階 | R1 | 余分 |']);
    assert.equal(currentStage, 'なし');
    assert.deepEqual(problems, [
      '対応表：冒頭の行の列の数が、見出し（2列）と違います：| 現在の段階 | R1 | 余分 |',
      MISSING,
    ]);
  });

  test('冒頭の表のほかの表は、問題にする', () => {
    const text = replaceOnce(
      traceabilityDocument(),
      '## 1. 機能要件',
      '| 別の表 | 内容 |\n|---|---|\n| a | b |\n\n## 1. 機能要件',
    );
    assert.deepEqual(parseTraceability(text).problems, [
      '対応表：冒頭の表のほかに、見出しの1列目が「項目」でない表があります（この節には、1列目が「項目」の表だけを置きます）：| 別の表 | 内容 |',
    ]);
  });

  test('空行で切れた、表の行のような行は、問題にして、「現在の段階」の行に数えない', () => {
    const { currentStage, problems } = read(['| 版 | 0.1 |', '', '| 現在の段階 | R1 |']);
    assert.equal(currentStage, 'なし');
    assert.deepEqual(problems, [
      '対応表：冒頭の表の外に、表の行のような行があります（空行・地の文・コメントで、表が切れていませんか。全角の「｜」ではありませんか）：| 現在の段階 | R1 |',
      MISSING,
    ]);
  });

  test('§1 より後ろにある「現在の段階」の行は、読まない', () => {
    const text = replaceOnce(
      traceabilityDocument({ head: ['| 版 | 0.1 |'] }),
      '| ACのないMust・Should要件 | 0件 |',
      '| ACのないMust・Should要件 | 0件 |\n| 現在の段階 | R2 |',
    );
    const { currentStage, problems } = parseTraceability(text);
    assert.equal(currentStage, 'なし');
    assert.deepEqual(problems, [MISSING]);
  });

  test('最初の見出し（## ）の直後にある「現在の段階」の行も、読まない（冒頭は、最初の「## 」の前まで）', () => {
    const text = replaceOnce(
      traceabilityDocument({ head: ['| 版 | 0.1 |'] }),
      '## 1. 機能要件\n',
      '## 1. 機能要件\n\n| 項目 | 内容 |\n|---|---|\n| 現在の段階 | R2 |\n',
    );
    const { currentStage, problems } = parseTraceability(text);
    assert.equal(currentStage, 'なし');
    assert.equal(problems[0], MISSING);
  });

  test('見出し（## ）が1つもない文書でも、1行目から最後の行まで、冒頭の表を読む', () => {
    const { currentStage, problems } = parseTraceability(
      '| 項目 | 内容 |\n|---|---|\n| 現在の段階 | R2 |',
    );
    assert.equal(currentStage, 'R2');
    assert.ok(!problems.some((problem) => problem.includes('冒頭')), problems.join('\n'));
  });

  test('冒頭の表の最後の行の、すぐ後ろに見出し（## ）が続いても、その行を読む', () => {
    const { currentStage, problems } = parseTraceability(
      '| 項目 | 内容 |\n|---|---|\n| 現在の段階 | R2 |\n## 1. 機能要件\n',
    );
    assert.equal(currentStage, 'R2');
    assert.ok(!problems.some((problem) => problem.includes('冒頭')), problems.join('\n'));
  });

  test('改行が CRLF の文書でも、読む', () => {
    const text = traceabilityDocument({ head: ['| 現在の段階 | R2 |'] })
      .split('\n')
      .join('\r\n');
    const { currentStage, problems } = parseTraceability(text);
    assert.equal(currentStage, 'R2');
    assert.deepEqual(problems, []);
  });

  test('冒頭の問題は、ほかの問題より先に示す。要件の行が1件もない問題も、冒頭の問題と並べて示す', () => {
    const { problems } = parseTraceability(
      traceabilityDocument({
        head: ['| 版 | 0.1 |'],
        functional: [],
        nonFunctional: [],
        acRows: ['| AC-01 | FR-X | R4 | E2E |'],
      }),
    );
    assert.deepEqual(problems, [
      MISSING,
      '対応表：§1・§2に、要件の行が1件もありません',
      '対応表：§4の AC-01 の段階「R4」が読めません（R1、R2、R3。「R2・R3」「R1〜R3」の書き方もできます）',
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// 突き合わせ
// ---------------------------------------------------------------------------------------------

describe('checkDocuments（要件定義書と対応表の突き合わせ）', () => {
  const check = (parts: { requirements?: string; traceability?: string } = {}) =>
    checkDocuments({
      requirements: parts.requirements ?? requirementsDocument(),
      traceability: parts.traceability ?? traceabilityDocument(),
    });

  test('食い違いがなければ、問題はなく、数を返す', () => {
    const { problems, acCount, requirementCount } = check();
    assert.deepEqual(
      { problems, acCount, requirementCount },
      {
        problems: [],
        acCount: 3,
        requirementCount: 5,
      },
    );
  });

  test('要件定義書の AC の番号と、対応表§4の AC の行（段階つき）と、現在の段階も、返す', () => {
    const traceability = traceabilityDocument({ head: ['| 現在の段階 | R2 |'] });
    const result = check({ traceability });
    assert.equal(result.currentStage, 'R2');
    assert.deepEqual(result.acIds, ['AC-01', 'AC-02', 'AC-03']);
    assert.deepEqual(result.acRows, [
      { id: 'AC-01', stages: ['R1'], layers: ['E2E'] },
      { id: 'AC-02', stages: ['R1', 'R2'], layers: ['MT'] },
      { id: 'AC-03', stages: ['R1', 'R2', 'R3'], layers: ['PERF'] },
    ]);
  });

  test('現在の段階の問題は、要件定義書の問題のあと、対応表の問題の先頭に示す', () => {
    const requirements = requirementsDocument([...GOOD_REQUIREMENT_ROWS, '| AC-5 | FR-X | 手順 |']);
    const traceability = traceabilityDocument({
      head: ['| 現在の段階 | R9 |'],
      acRows: ['| AC-01 | FR-LIB-01, 02 | R4 | E2E |', ...GOOD_AC_ROWS.slice(1)],
    });
    assert.deepEqual(check({ requirements, traceability }).problems, [
      '要件定義書：AC の番号「AC-5」の書き方が違います（AC-NN の形。NN は2桁）',
      '対応表：冒頭の表の現在の段階「R9」が読めません（R1、R2、R3、なし）',
      '対応表：§4の AC-01 の段階「R4」が読めません（R1、R2、R3。「R2・R3」「R1〜R3」の書き方もできます）',
      'AC-01 が、要件定義書にあるのに、対応表§4にありません',
    ]);
  });

  test('要件定義書にあって、対応表§4にない AC は、問題にする', () => {
    const traceability = traceabilityDocument({ acRows: GOOD_AC_ROWS.slice(0, 2) });
    const result = check({ traceability });
    assert.deepEqual(result.problems, ['AC-03 が、要件定義書にあるのに、対応表§4にありません']);
    assert.equal(result.acCount, 3);
    assert.equal(result.requirementCount, 5);
  });

  test('対応表§4にあって、要件定義書にない AC は、問題にする', () => {
    const traceability = traceabilityDocument({
      acRows: [...GOOD_AC_ROWS, '| AC-04 | FR-LIB-01 | R1 | E2E |'],
    });
    assert.deepEqual(check({ traceability }).problems, [
      'AC-04 が、対応表§4にあるのに、要件定義書にありません',
    ]);
  });

  test('要件の行が挙げる AC が、要件定義書になければ、問題にする', () => {
    const traceability = traceabilityDocument({
      functional: [
        '| FR-LIB-01 取り込み | Must | R1 | 基本§7.1 | AC-01, 99 | E2E | M2-08 |',
        ...GOOD_FUNCTIONAL_ROWS.slice(1),
      ],
    });
    assert.deepEqual(check({ traceability }).problems, [
      '要件 FR-LIB-01 が挙げる AC-99 が、要件定義書にありません',
    ]);
  });

  test('どの要件の行も挙げていない AC は、問題にする', () => {
    const traceability = traceabilityDocument({
      nonFunctional: [
        '| NFR-01 起動の速さ | R1 | 基本§8 | － | PERF | M3-19 |',
        '| NFR-07 オフライン | R1 | 基本§8.1 | AC-02、SEC-02 | E2E | M3-17 |',
      ],
    });
    assert.deepEqual(check({ traceability }).problems, [
      'AC-03 を挙げている要件が、対応表の§1・§2にありません',
    ]);
  });

  test('食い違いは、最初の1件で止めず、すべて示す。順序は、要件定義書、対応表の読み取り、突き合わせ', () => {
    const requirements = requirementsDocument([...GOOD_REQUIREMENT_ROWS, '| AC-5 | FR-X | 手順 |']);
    const traceability = traceabilityDocument({
      functional: [
        '| FR-LIB-01 取り込み | Must | R1 | 基本§7.1 | AC-01, 99 | E2E | M2-08 |',
        '| FR-LIB-02 書誌の取得 | Must | R1 | 詳細§9.2 | AC-01 | MT、E2E | M2-07 |',
      ],
      // AC-02 を挙げる行は、どこにもない（AC-03 は、ここで挙げている）
      nonFunctional: ['| NFR-01 起動の速さ | R1 | 基本§8 | AC-03 | PERF | M3-19 |'],
      acRows: ['| AC-01 | FR-LIB-01 | R1 | XX |', '| AC-04 | FR-LIB-01 | R1 | E2E |'],
    });
    assert.deepEqual(check({ requirements, traceability }).problems, [
      '要件定義書：AC の番号「AC-5」の書き方が違います（AC-NN の形。NN は2桁）',
      '対応表：§4の AC-01 の層「XX」が読めません（UT、PT、MT、UI、VRT、EC、E2E、PKG、PERF）',
      'AC-01 が、要件定義書にあるのに、対応表§4にありません',
      'AC-02 が、要件定義書にあるのに、対応表§4にありません',
      'AC-03 が、要件定義書にあるのに、対応表§4にありません',
      'AC-04 が、対応表§4にあるのに、要件定義書にありません',
      '要件 FR-LIB-01 が挙げる AC-99 が、要件定義書にありません',
      'AC-02 を挙げている要件が、対応表の§1・§2にありません',
    ]);
  });

  test('要件定義書の AC の行が、セルを欠けば、合格にしない（番号だけの行を、AC として受け付けない）', () => {
    const requirements = requirementsDocument(['| AC-01 |', ...GOOD_REQUIREMENT_ROWS.slice(1)]);
    assert.deepEqual(check({ requirements }).problems, [
      '要件定義書：受け入れ基準の節の行の列の数が、見出し（3列）と違います：| AC-01 |',
      'AC-01 が、対応表§4にあるのに、要件定義書にありません',
      '要件 FR-LIB-01 が挙げる AC-01 が、要件定義書にありません',
      '要件 FR-LIB-02 が挙げる AC-01 が、要件定義書にありません',
    ]);
  });

  test('「|」が欠けた要件の行は、読み飛ばして合格にせず、問題にする（無効な AC の参照が、検証をすり抜けない）', () => {
    const traceability = traceabilityDocument({
      functional: [
        ...GOOD_FUNCTIONAL_ROWS.slice(0, 1),
        '| FR-LIB-02 書誌の取得 | Must | R1 | 詳細§9.2 | AC-99 | MT、E2E | M2-07',
        ...GOOD_FUNCTIONAL_ROWS.slice(2),
      ],
    });
    assert.deepEqual(check({ traceability }).problems, [
      '対応表：§1・§2の要件の表に、読めない行があります（行は「|」で始まり、「|」で終わります）：| FR-LIB-02 書誌の取得 | Must | R1 | 詳細§9.2 | AC-99 | MT、E2E | M2-07',
    ]);
  });

  test('AC の参照の書き間違い（AC-01x）は、AC-01 として受け付けず、合格にしない', () => {
    const traceability = traceabilityDocument({
      functional: [
        '| FR-LIB-01 取り込み | Must | R1 | 基本§7.1 | AC-01x | E2E、UI | M2-08 |',
        '| FR-LIB-02 書誌の取得 | Must | R1 | 詳細§9.2 | AC-02 | MT、E2E | M2-07 |',
        ...GOOD_FUNCTIONAL_ROWS.slice(2),
      ],
    });
    assert.deepEqual(check({ traceability }).problems, [
      `対応表：要件 FR-LIB-01 の AC の欄の「AC-01x」が読めません${AC_CELL_HINT}`,
      'AC-01 を挙げている要件が、対応表の§1・§2にありません',
    ]);
  });

  test('AC の欄の、区切りの書き間違い（AC-01、99）は、読み飛ばして合格にせず、問題にする', () => {
    const traceability = traceabilityDocument({
      functional: [
        '| FR-LIB-01 取り込み | Must | R1 | 基本§7.1 | AC-01、99 | E2E、UI | M2-08 |',
        ...GOOD_FUNCTIONAL_ROWS.slice(1),
      ],
    });
    assert.deepEqual(check({ traceability }).problems, [
      `対応表：要件 FR-LIB-01 の AC の欄の「99」が読めません${AC_CELL_HINT}`,
    ]);
  });

  test('表から切れた要件の行が、無効な AC を挙げても、読み飛ばして合格にせず、問題にする', () => {
    const traceability = traceabilityDocument({
      functional: [
        ...GOOD_FUNCTIONAL_ROWS,
        '',
        '| FR-LIB-09 新規 | Must | R1 | 基本§6.2 | AC-99 | UT | M3-03 |',
      ],
    });
    assert.deepEqual(check({ traceability }).problems, [
      '対応表：§1・§2の要件の表の外に、表の行のような行があります（空行・地の文・コメントで、表が切れていませんか。全角の「｜」ではありませんか）：| FR-LIB-09 新規 | Must | R1 | 基本§6.2 | AC-99 | UT | M3-03 |',
    ]);
  });

  test('表から切れた AC の行（要件定義書）が、読まれないまま、合格にならない', () => {
    const requirements = requirementsDocument([
      ...GOOD_REQUIREMENT_ROWS,
      '',
      '| AC-04 | FR-X | 手順 |',
    ]);
    const traceability = traceabilityDocument({
      acRows: [...GOOD_AC_ROWS, '| AC-04 | FR-LIB-01 | R1 | E2E |'],
    });
    assert.deepEqual(check({ requirements, traceability }).problems, [
      '要件定義書：受け入れ基準の節の表の外に、表の行のような行があります（空行・地の文・コメントで、表が切れていませんか。全角の「｜」ではありませんか）：| AC-04 | FR-X | 手順 |',
      'AC-04 が、対応表§4にあるのに、要件定義書にありません',
    ]);
  });

  test('同じ問題が、2つの表から出たときは、2件とも示す', () => {
    const traceability = replaceOnce(
      replaceOnce(
        traceabilityDocument(),
        '| 要件 | 段階 | 設計 | AC・試験ID | 試験の層 | タスク |',
        '| 要件 | 段階 | 設計 | 試験ID | 試験の層 | タスク |',
      ),
      '| 要件 | 優先度 | 段階 | 設計 | AC | 試験の層 | タスク |',
      '| 要件 | 優先度 | 段階 | 設計 | 試験 | 試験の層 | タスク |',
    );
    const message =
      '対応表：§1・§2の要件の表に、AC の列（見出しが「AC」または「AC・試験ID」）がありません';
    assert.deepEqual(check({ traceability }).problems, [message, message]);
  });

  test('読めなかった側は、その問題だけを示す（読めたものを、すべて「ない」と言わない）', () => {
    const noSection = check({ requirements: '# 要件定義書\n' });
    assert.deepEqual(noSection.problems, [
      '要件定義書：受け入れ基準の節（見出しに「受け入れ基準」を含む「## 」の行）が見つかりません',
    ]);
    const noAcRows = check({ traceability: traceabilityDocument({ acRows: [] }) });
    assert.deepEqual(noAcRows.problems, ['対応表：§4に、AC の行が1件もありません']);
    const noRequirementRows = check({
      traceability: traceabilityDocument({ functional: [], nonFunctional: [] }),
    });
    assert.deepEqual(noRequirementRows.problems, ['対応表：§1・§2に、要件の行が1件もありません']);
  });
});

// ---------------------------------------------------------------------------------------------
// コマンド
// ---------------------------------------------------------------------------------------------

const ROOT = resolve('/repo');

const NO_TESTS: RepositoryTests = { files: [], misplaced: [] };

/** tests/ui/a.spec.ts に、書かれた試験（本物の見つけ方で読む）がある、試験の一覧。 */
function uiTests(...lines: string[]): RepositoryTests {
  const file = 'tests/ui/a.spec.ts';
  return {
    files: [{ file, layer: 'UI', tests: discoverTests(file, lines.join('\n')) }],
    misplaced: [],
  };
}

function setup(files: Record<string, string>, tests: RepositoryTests = NO_TESTS) {
  const logs: string[] = [];
  const errors: string[] = [];
  /** 試験を探した場所（呼ばれた順）。 */
  const searched: string[] = [];
  const environment: Environment = {
    root: ROOT,
    readText: (path) => files[path],
    findTests: (root) => {
      searched.push(root);
      return tests;
    },
    log: (message) => {
      logs.push(message);
    },
    error: (message) => {
      errors.push(message);
    },
  };
  return { environment, logs, errors, searched };
}

const requirementsPath = join(ROOT, 'docs', '01-requirements.md');
const traceabilityPath = join(ROOT, 'docs', '12-traceability.md');

describe('parseOptions', () => {
  test('--root がなければ、既定の場所。あれば、絶対のパスにして使う', () => {
    assert.deepEqual(parseOptions([], '/default'), { root: '/default' });
    assert.deepEqual(parseOptions(['--root', 'a/b'], '/default'), { root: resolve('a/b') });
  });

  test('--stage は、現在の段階（R1・R2・R3・なし）を、上書きする値として読む。なければ、stage を持たない', () => {
    for (const stage of CURRENT_STAGES) {
      assert.deepEqual(parseOptions(['--stage', stage], '/default'), { root: '/default', stage });
    }
    assert.deepEqual(parseOptions(['--stage', 'R2', '--root', 'a/b'], '/default'), {
      root: resolve('a/b'),
      stage: 'R2',
    });
    assert.equal('stage' in parseOptions([], '/default'), false);
  });

  test('--stage の値が、一覧にないときは、例外にする（綴りの揺れも、通さない）', () => {
    for (const value of ['R4', 'r1', '', 'none', 'R1・R2']) {
      assert.throws(() => parseOptions(['--stage', value], '/default'), {
        message: `--stage には、R1・R2・R3・なし のどれかを指定してください：${value}`,
      });
    }
    assert.throws(() => parseOptions(['--stage'], '/default'), /--stage/);
  });

  test('知らない引数と、余分な引数は、例外にする', () => {
    assert.throws(() => parseOptions(['--unknown'], '/default'), /--unknown/);
    assert.throws(() => parseOptions(['--root'], '/default'), /--root/);
    assert.throws(() => parseOptions(['extra'], '/default'), {
      message: '余分な引数があります：extra',
    });
    assert.throws(() => parseOptions(['--root', 'a', 'x', 'y'], '/default'), {
      message: '余分な引数があります：x y',
    });
  });
});

/** 現在の段階が stage の、要件定義書と対応表（AC は3件。どれも、R1 から割り当てている）。 */
function docsAt(stage: string): Record<string, string> {
  return {
    [requirementsPath]: requirementsDocument(),
    [traceabilityPath]: traceabilityDocument({
      head: ['| 版 | 0.1 |', `| 現在の段階 | ${stage} |`],
    }),
  };
}

const THREE_TESTS = [
  "test('取り込める @AC-01', () => {});",
  "test('削除できる @AC-02', () => {});",
  "test('測る @AC-03', () => {});",
];

describe('main（コマンド）', () => {
  test('食い違いがなければ、数を標準出力に出して、終了コード0', () => {
    const { environment, logs, errors } = setup({
      [requirementsPath]: requirementsDocument(),
      [traceabilityPath]: traceabilityDocument(),
    });
    assert.equal(main([], environment), 0);
    assert.deepEqual(logs, [
      '追跡の検査：AC 3 件、要件の行 5 行、試験のファイル 0 件（試験 0 件）、現在の段階 なし（TR-03 は検査しない）。食い違いはありません',
    ]);
    assert.deepEqual(errors, []);
  });

  test('現在の段階が R1：段階までの AC に、動かしている試験がなければ、TR-03 を、規則の番号を付けて示す', () => {
    const { environment, logs, errors } = setup(
      docsAt('R1'),
      uiTests("test('取り込める @AC-01', () => {});"),
    );
    assert.equal(main([], environment), 1);
    assert.deepEqual(logs, []);
    assert.deepEqual(errors, [
      '✘ [TR-03] AC-02（R1 から）：現在の段階 R1 までに割り当てた AC ですが、@AC-02 のタグがあって、動かしている試験が、1つもありません',
      '✘ [TR-03] AC-03（R1 から）：現在の段階 R1 までに割り当てた AC ですが、@AC-03 のタグがあって、動かしている試験が、1つもありません',
      'エラー：食い違いが 2 件あります',
    ]);
  });

  test('現在の段階が R1：段階までのすべての AC に試験があれば、検査した AC の数を、成功の出力に添える', () => {
    const { environment, logs, errors } = setup(docsAt('R1'), uiTests(...THREE_TESTS));
    assert.equal(main([], environment), 0);
    assert.deepEqual(logs, [
      '追跡の検査：AC 3 件、要件の行 5 行、試験のファイル 1 件（試験 3 件）、現在の段階 R1（TR-03：AC 3 件を検査）。食い違いはありません',
    ]);
    assert.deepEqual(errors, []);
  });

  test('現在の段階より後の段階から始まる AC には、まだ試験を求めない', () => {
    const { environment, logs } = setup(
      {
        [requirementsPath]: requirementsDocument(),
        [traceabilityPath]: traceabilityDocument({
          head: ['| 現在の段階 | R1 |'],
          acRows: [
            '| AC-01 | FR-LIB-01, 02 | R1 | E2E |',
            '| AC-02 | FR-LIB-02、NFR-07 | R2 | MT |',
            '| AC-03 | NFR-01, 07 | R3 | PERF |',
          ],
        }),
      },
      uiTests("test('取り込める @AC-01', () => {});"),
    );
    assert.equal(main([], environment), 0);
    assert.deepEqual(logs, [
      '追跡の検査：AC 3 件、要件の行 5 行、試験のファイル 1 件（試験 1 件）、現在の段階 R1（TR-03：AC 1 件を検査）。食い違いはありません',
    ]);
  });

  test('--stage は、文書の現在の段階を、上に上書きできる（文書は「なし」）。成功の出力に、指定を示す', () => {
    const failing = setup(docsAt('なし'));
    assert.equal(main(['--stage', 'R1'], failing.environment), 1);
    assert.equal(failing.errors.length, 4);
    assert.ok(failing.errors[0]?.startsWith('✘ [TR-03] AC-01（R1 から）：'), failing.errors[0]);
    assert.equal(failing.errors[3], 'エラー：食い違いが 3 件あります');

    const passing = setup(docsAt('なし'), uiTests(...THREE_TESTS));
    assert.equal(main(['--stage', 'R1'], passing.environment), 0);
    assert.deepEqual(passing.logs, [
      '追跡の検査：AC 3 件、要件の行 5 行、試験のファイル 1 件（試験 3 件）、現在の段階 R1（--stage で指定。TR-03：AC 3 件を検査）。食い違いはありません',
    ]);
  });

  test('--stage は、文書の現在の段階を、下にも上書きできる（文書は R1）。成功の出力に、指定を示す', () => {
    const { environment, logs, errors } = setup(docsAt('R1'));
    assert.equal(main(['--stage', 'なし'], environment), 0);
    assert.deepEqual(logs, [
      '追跡の検査：AC 3 件、要件の行 5 行、試験のファイル 0 件（試験 0 件）、現在の段階 なし（--stage で指定。TR-03 は検査しない）。食い違いはありません',
    ]);
    assert.deepEqual(errors, []);
  });

  test('--stage が、文書と同じ段階でも、指定したことを示す', () => {
    const { environment, logs } = setup(docsAt('R2'), uiTests(...THREE_TESTS));
    assert.equal(main(['--stage', 'R2'], environment), 0);
    assert.match(logs[0] ?? '', /、現在の段階 R2（--stage で指定。TR-03：AC 3 件を検査）。/);
  });

  test('--stage は、--root と一緒に使える', () => {
    const base = resolve('/elsewhere');
    const { environment, searched, errors } = setup({
      [join(base, 'docs', '01-requirements.md')]: requirementsDocument(),
      [join(base, 'docs', '12-traceability.md')]: traceabilityDocument(),
    });
    assert.equal(main(['--root', base, '--stage', 'R3'], environment), 1);
    assert.deepEqual(searched, [base]);
    assert.equal(errors.length, 4);
  });

  test('文書の「現在の段階」が読めなければ、その問題を示して失敗する。TR-03 は、検査しない', () => {
    const { environment, logs, errors } = setup(
      {
        [requirementsPath]: requirementsDocument(),
        [traceabilityPath]: traceabilityDocument({ head: ['| 版 | 0.1 |'] }),
      },
      uiTests("test('取り込める @AC-01', () => {});"),
    );
    assert.equal(main([], environment), 1);
    assert.deepEqual(logs, []);
    assert.deepEqual(errors, [
      '✘ 対応表：冒頭の表に、「現在の段階」の行がありません（「| 現在の段階 | なし |」の形。値は R1、R2、R3、なし）',
      'エラー：食い違いが 1 件あります',
    ]);
  });

  test('文書の「現在の段階」が読めなくても、--stage があれば、その段階で TR-03 を検査する。文書の問題も示す', () => {
    const { environment, errors } = setup(
      {
        [requirementsPath]: requirementsDocument(),
        [traceabilityPath]: traceabilityDocument({ head: ['| 版 | 0.1 |'] }),
      },
      uiTests("test('取り込める @AC-01', () => {});"),
    );
    assert.equal(main(['--stage', 'R1'], environment), 1);
    assert.equal(errors.length, 4);
    assert.ok(errors[0]?.startsWith('✘ 対応表：冒頭の表に、「現在の段階」の行がありません'));
    assert.ok(errors[1]?.startsWith('✘ [TR-03] AC-02（R1 から）：'), errors[1]);
    assert.ok(errors[2]?.startsWith('✘ [TR-03] AC-03（R1 から）：'), errors[2]);
    assert.equal(errors[3], 'エラー：食い違いが 3 件あります');
  });

  test('TR-03 は、TR-02 のあと、TR-04 の前に示す', () => {
    const { environment, errors } = setup(
      docsAt('R1'),
      uiTests(
        "test('タグがない', () => {});",
        "test('存在しない AC @AC-99', () => {});",
        'test(`${name} @AC-01`, () => {});',
      ),
    );
    assert.equal(main([], environment), 1);
    assert.deepEqual(
      errors.slice(0, -1).map((error) => error.slice(2).split(' ')[0]),
      ['[TR-01]', '[TR-02]', '[TR-03]', '[TR-03]', '[TR-03]', '[TR-04]'],
    );
    assert.equal(errors.at(-1), 'エラー：食い違いが 6 件あります');
  });

  test('--stage の値が、一覧にないときは、何も読まずに、終了コード1', () => {
    const { environment, logs, errors, searched } = setup(docsAt('R1'));
    assert.equal(main(['--stage', 'R4'], environment), 1);
    assert.deepEqual(logs, []);
    assert.deepEqual(errors, [
      'エラー：--stage には、R1・R2・R3・なし のどれかを指定してください：R4',
    ]);
    assert.deepEqual(searched, []);
  });

  test('試験のファイルと試験の数を、成功の出力に添える', () => {
    const { environment, logs, errors } = setup(
      {
        [requirementsPath]: requirementsDocument(),
        [traceabilityPath]: traceabilityDocument(),
      },
      uiTests(
        "describe('一覧', () => {",
        "  test('取り込める @AC-01', () => {});",
        "  test('開く @AC-02', () => {});",
        '});',
      ),
    );
    assert.equal(main([], environment), 0);
    assert.deepEqual(logs, [
      '追跡の検査：AC 3 件、要件の行 5 行、試験のファイル 1 件（試験 2 件）、現在の段階 なし（TR-03 は検査しない）。食い違いはありません',
    ]);
    assert.deepEqual(errors, []);
  });

  test('試験のタグの問題は、規則の番号を付けて、文書の問題のあとに示す。件数は、合わせて数える', () => {
    const { environment, logs, errors } = setup(
      {
        [requirementsPath]: requirementsDocument(),
        [traceabilityPath]: traceabilityDocument({ acRows: GOOD_AC_ROWS.slice(0, 2) }),
      },
      uiTests("test('タグがない', () => {});", "test('存在しない AC @AC-99', () => {});"),
    );
    assert.equal(main([], environment), 1);
    assert.deepEqual(logs, []);
    assert.equal(errors.length, 4);
    assert.equal(errors[0], '✘ AC-03 が、要件定義書にあるのに、対応表§4にありません');
    assert.ok(errors[1]?.startsWith('✘ [TR-01] tests/ui/a.spec.ts:1：試験「タグがない」に、'));
    assert.ok(
      errors[2]?.startsWith('✘ [TR-02] tests/ui/a.spec.ts:2：試験「存在しない AC @AC-99」の'),
    );
    assert.equal(errors[3], 'エラー：食い違いが 3 件あります');
  });

  test('置き場所が決まっていない試験のファイルも、問題にする', () => {
    const { environment, errors } = setup(
      {
        [requirementsPath]: requirementsDocument(),
        [traceabilityPath]: traceabilityDocument(),
      },
      { files: [], misplaced: ['tests/unit/a.spec.ts'] },
    );
    assert.equal(main([], environment), 1);
    assert.equal(errors.length, 2);
    assert.ok(errors[0]?.startsWith('✘ [TR-05] tests/unit/a.spec.ts：'));
    assert.equal(errors[1], 'エラー：食い違いが 1 件あります');
  });

  test('要件定義書の AC が読めないときは、「要件定義書にない AC」を見ない（表の問題だけを示す）', () => {
    const { environment, errors } = setup(
      {
        [requirementsPath]: requirementsDocument([]),
        [traceabilityPath]: traceabilityDocument(),
      },
      uiTests("test('存在しない AC @AC-99', () => {});"),
    );
    assert.equal(main([], environment), 1);
    assert.ok(errors.length > 0);
    assert.ok(
      errors.every((error) => !error.includes('TR-02')),
      errors.join('\n'),
    );
    assert.ok(errors.some((error) => error.includes('AC の行が1件もありません')));
  });

  test('試験は、設計書を読めたあとに、--root の場所（なければ、根）で探す', () => {
    const base = resolve('/elsewhere');
    const files = {
      [join(base, 'docs', '01-requirements.md')]: requirementsDocument(),
      [join(base, 'docs', '12-traceability.md')]: traceabilityDocument(),
    };
    const elsewhere = setup(files);
    assert.equal(main(['--root', base], elsewhere.environment), 0);
    assert.deepEqual(elsewhere.searched, [base]);

    const defaultRoot = setup({
      [requirementsPath]: requirementsDocument(),
      [traceabilityPath]: traceabilityDocument(),
    });
    assert.equal(main([], defaultRoot.environment), 0);
    assert.deepEqual(defaultRoot.searched, [ROOT]);
  });

  test('設計書のファイルがなければ、試験を探さない', () => {
    const { environment, searched } = setup({ [traceabilityPath]: traceabilityDocument() });
    assert.equal(main([], environment), 1);
    assert.deepEqual(searched, []);
  });

  test('試験を探すときに投げられたものも、文字にして示す', () => {
    const { environment, logs, errors } = setup({
      [requirementsPath]: requirementsDocument(),
      [traceabilityPath]: traceabilityDocument(),
    });
    const failing: Environment = {
      ...environment,
      findTests: () => {
        throw new Error('読めない');
      },
    };
    assert.equal(main([], failing), 1);
    assert.deepEqual(logs, []);
    assert.deepEqual(errors, ['エラー：読めない']);
  });

  test('食い違いがあれば、1件ずつ標準エラーに出し、件数を添えて、終了コード1', () => {
    const { environment, logs, errors } = setup({
      [requirementsPath]: requirementsDocument(),
      [traceabilityPath]: traceabilityDocument({ acRows: GOOD_AC_ROWS.slice(0, 1) }),
    });
    assert.equal(main([], environment), 1);
    assert.deepEqual(logs, []);
    assert.deepEqual(errors, [
      '✘ AC-02 が、要件定義書にあるのに、対応表§4にありません',
      '✘ AC-03 が、要件定義書にあるのに、対応表§4にありません',
      'エラー：食い違いが 2 件あります',
    ]);
  });

  test('設計書の場所は、--root で決める', () => {
    const base = resolve('/elsewhere');
    const environment: Environment = {
      ...setup({}).environment,
      readText: (path) =>
        ({
          [join(base, 'docs', '01-requirements.md')]: requirementsDocument(),
          [join(base, 'docs', '12-traceability.md')]: traceabilityDocument(),
        })[path],
    };
    assert.equal(main(['--root', base], environment), 0);
  });

  test('設計書のファイルがなければ、場所を示して、終了コード1', () => {
    const missingRequirements = setup({ [traceabilityPath]: traceabilityDocument() });
    assert.equal(main([], missingRequirements.environment), 1);
    assert.deepEqual(missingRequirements.errors, [
      `エラー：要件定義書（${requirementsPath}）がありません`,
    ]);

    const missingTraceability = setup({ [requirementsPath]: requirementsDocument() });
    assert.equal(main([], missingTraceability.environment), 1);
    assert.deepEqual(missingTraceability.errors, [
      `エラー：対応表（${traceabilityPath}）がありません`,
    ]);

    // どちらもなければ、要件定義書を先に示す
    const missingBoth = setup({});
    assert.equal(main([], missingBoth.environment), 1);
    assert.deepEqual(missingBoth.errors, [`エラー：要件定義書（${requirementsPath}）がありません`]);
  });

  test('読むときに、Error でないものが投げられても、文字にして示す', () => {
    const throwValue = (value: unknown): never => {
      throw value;
    };
    const { environment, logs, errors } = setup({});
    assert.equal(main([], { ...environment, readText: () => throwValue('壊れた') }), 1);
    assert.deepEqual(logs, []);
    assert.deepEqual(errors, ['エラー：壊れた']);
  });

  test('引数が不正なら、何も読まずに、終了コード1', () => {
    const { environment, logs, errors } = setup({});
    assert.equal(main(['extra'], environment), 1);
    assert.deepEqual(logs, []);
    assert.deepEqual(errors, ['エラー：余分な引数があります：extra']);
  });
});

describe('REAL_ENVIRONMENT（本物の接点）', () => {
  test('場所は、このリポジトリの根。読めないファイルは、undefined', () => {
    assert.equal(REAL_ENVIRONMENT.root, resolve(import.meta.dirname, '..'));
    assert.equal(
      REAL_ENVIRONMENT.readText(join(REAL_ENVIRONMENT.root, 'docs', 'ない.md')),
      undefined,
    );
    assert.match(
      REAL_ENVIRONMENT.readText(join(REAL_ENVIRONMENT.root, 'docs', '01-requirements.md')) ?? '',
      /受け入れ基準/,
    );
  });

  test('findTests は、本物の見つけ方：このリポジトリの試験のファイルを、層つきで返す', () => {
    const { files } = REAL_ENVIRONMENT.findTests(REAL_ENVIRONMENT.root);
    const launch = files.find(
      (file) => file.file === 'tests/e2e/sp07a-electron-automation.spec.ts',
    );
    assert.equal(launch?.layer, 'E2E');
    assert.ok(launch.tests.length > 0);
  });

  test('log は標準出力へ、error は標準エラーへ出す', (context) => {
    const log = context.mock.method(console, 'log', () => undefined);
    const error = context.mock.method(console, 'error', () => undefined);
    REAL_ENVIRONMENT.log('出力');
    REAL_ENVIRONMENT.error('エラー出力');
    assert.deepEqual(
      log.mock.calls.map((call) => call.arguments),
      [['出力']],
    );
    assert.deepEqual(
      error.mock.calls.map((call) => call.arguments),
      [['エラー出力']],
    );
  });
});

describe('コマンドとして動かす（node scripts/check-traceability.ts）', () => {
  const scriptPath = join(import.meta.dirname, 'check-traceability.ts');
  const root = mkdtempSync(join(tmpdir(), 'check-traceability-test-'));
  after(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function writeDocs(name: string, requirements: string, traceability: string): string {
    const directory = join(root, name);
    mkdirSync(join(directory, 'docs'), { recursive: true });
    writeFileSync(join(directory, 'docs', '01-requirements.md'), requirements);
    writeFileSync(join(directory, 'docs', '12-traceability.md'), traceability);
    return directory;
  }

  function writeTests(directory: string, files: Record<string, string>): void {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(directory, name, '..'), { recursive: true });
      writeFileSync(join(directory, name), text);
    }
  }

  function run(args: string[]) {
    const result = spawnSync(process.execPath, [scriptPath, ...args], { encoding: 'utf8' });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  test('食い違いがなければ、終了コード 0', () => {
    const directory = writeDocs('good', requirementsDocument(), traceabilityDocument());
    assert.deepEqual(run(['--root', directory]), {
      status: 0,
      stdout:
        '追跡の検査：AC 3 件、要件の行 5 行、試験のファイル 0 件（試験 0 件）、現在の段階 なし（TR-03 は検査しない）。食い違いはありません\n',
      stderr: '',
    });
  });

  test('--stage で現在の段階を上書きできる：試験のない AC があれば、終了コード 1', () => {
    const directory = writeDocs('stage-bad', requirementsDocument(), traceabilityDocument());
    writeTests(directory, { 'tests/ui/a.spec.ts': "test('取り込める @AC-01', () => {});\n" });
    assert.deepEqual(run(['--root', directory, '--stage', 'R1']), {
      status: 1,
      stdout: '',
      stderr: [
        '✘ [TR-03] AC-02（R1 から）：現在の段階 R1 までに割り当てた AC ですが、@AC-02 のタグがあって、動かしている試験が、1つもありません',
        '✘ [TR-03] AC-03（R1 から）：現在の段階 R1 までに割り当てた AC ですが、@AC-03 のタグがあって、動かしている試験が、1つもありません',
        'エラー：食い違いが 2 件あります',
        '',
      ].join('\n'),
    });
  });

  test('--stage を付けても、段階までの AC のすべてに試験があれば、終了コード 0', () => {
    const directory = writeDocs('stage-good', requirementsDocument(), traceabilityDocument());
    writeTests(directory, {
      'tests/ui/a.spec.ts':
        "test('取り込める @AC-01', () => {});\ntest('削除できる @AC-02', () => {});\ntest('測る @AC-03', () => {});\n",
    });
    assert.deepEqual(run(['--root', directory, '--stage', 'R3']), {
      status: 0,
      stdout:
        '追跡の検査：AC 3 件、要件の行 5 行、試験のファイル 1 件（試験 3 件）、現在の段階 R3（--stage で指定。TR-03：AC 3 件を検査）。食い違いはありません\n',
      stderr: '',
    });
  });

  test('--stage の値が、一覧にないときは、終了コード 1', () => {
    const directory = writeDocs('stage-invalid', requirementsDocument(), traceabilityDocument());
    assert.deepEqual(run(['--root', directory, '--stage', 'R4']), {
      status: 1,
      stdout: '',
      stderr: 'エラー：--stage には、R1・R2・R3・なし のどれかを指定してください：R4\n',
    });
  });

  test('試験のタグも合っていれば、試験の数を添えて、終了コード 0', () => {
    const directory = writeDocs('tagged', requirementsDocument(), traceabilityDocument());
    writeTests(directory, {
      'tests/ui/a.spec.ts': "test('取り込める @AC-01', () => {});\n",
      'tests/engine/a.spec.ts': "test('足場 @env', () => {});\n",
      'tests/unit/a.test.ts': "it('タグがなくてよい', () => {});\n",
    });
    assert.deepEqual(run(['--root', directory]), {
      status: 0,
      stdout:
        '追跡の検査：AC 3 件、要件の行 5 行、試験のファイル 3 件（試験 3 件）、現在の段階 なし（TR-03 は検査しない）。食い違いはありません\n',
      stderr: '',
    });
  });

  test('タグのない試験があれば、場所と規則の番号を示して、終了コード 1', () => {
    const directory = writeDocs('untagged', requirementsDocument(), traceabilityDocument());
    writeTests(directory, {
      'tests/ui/a.spec.ts': "test('取り込める @AC-01', () => {});\ntest('タグがない', () => {});\n",
    });
    const result = run(['--root', directory]);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    const lines = result.stderr.trimEnd().split('\n');
    assert.equal(lines.length, 2, result.stderr);
    assert.ok(lines[0]?.startsWith('✘ [TR-01] tests/ui/a.spec.ts:2：試験「タグがない」に、'));
    assert.equal(lines[1], 'エラー：食い違いが 1 件あります');
  });

  test('置き場所が決まっていない試験のファイルがあれば、終了コード 1', () => {
    const directory = writeDocs('misplaced', requirementsDocument(), traceabilityDocument());
    writeTests(directory, { 'tests/unit/a.spec.ts': "test('動かない', () => {});\n" });
    const result = run(['--root', directory]);
    assert.equal(result.status, 1);
    assert.ok(result.stderr.startsWith('✘ [TR-05] tests/unit/a.spec.ts：'), result.stderr);
  });

  test('食い違いがあれば、終了コード 1', () => {
    const directory = writeDocs(
      'bad',
      requirementsDocument(),
      traceabilityDocument({ acRows: GOOD_AC_ROWS.slice(0, 2) }),
    );
    assert.deepEqual(run(['--root', directory]), {
      status: 1,
      stdout: '',
      stderr:
        '✘ AC-03 が、要件定義書にあるのに、対応表§4にありません\nエラー：食い違いが 1 件あります\n',
    });
  });

  test('ほかのファイルから import しても、検査は動かない（動くのは、直接動かしたときだけ）', () => {
    const result = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        `await import(${JSON.stringify(pathToFileURL(scriptPath).href)});`,
      ],
      { encoding: 'utf8' },
    );
    assert.deepEqual(
      { status: result.status, stdout: result.stdout, stderr: result.stderr },
      { status: 0, stdout: '', stderr: '' },
    );
  });

  test('このリポジトリの設計書が、検査に通る（引数なし。pnpm check:trace と同じ）', () => {
    const result = run([]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /^追跡の検査：AC \d+ 件、要件の行 \d+ 行、試験のファイル \d+ 件（試験 \d+ 件）、現在の段階 (?:R[123]|なし)（[^）]+）。食い違いはありません\n$/,
    );
  });
});
