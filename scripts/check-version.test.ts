import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  CATEGORIES,
  checkVersions,
  compareVersions,
  type Environment,
  main,
  parseOptions,
  parseVersion,
  type Problem,
  RULES,
} from './check-version.ts';
import { classifyTag } from './make-tag.ts';

// scripts/check-version.ts（版の検査。リリース管理設計書§8.1）の試験。
// 実行：node --test "scripts/*.test.ts"（pnpm test:scripts）。
//
// 本物の package.json と CHANGELOG.md は、コンポーネントテストでは読まない。書き方をまねた、小さな偽の
// 文書で、規則ごとに、検出されることを確かめる。いまのリポジトリが検査に通ることは、最後の試験（と、
// CI の `pnpm check:version`）が確かめる。

// ---------------------------------------------------------------------------------------------
// 偽の文書
// ---------------------------------------------------------------------------------------------

function packageJson(version: string): string {
  return JSON.stringify({ name: 'epub-reader', version }, null, 2);
}

/** 変更履歴の見本。先頭の見出しと説明のあとに、行を並べる。 */
function changelog(...rest: string[]): string {
  return ['# 変更履歴', '', 'Keep a Changelog に倣う。', '', ...rest, ''].join('\n');
}

const UNRELEASED = ['## [Unreleased]', '', '### 追加', '- 例', ''];

/** 版の見出しと、区分1つ。 */
function release(version: string, date = '2026-12-31'): string[] {
  return [`## [${version}] - ${date}`, '', '### 追加', '- 例', ''];
}

function check(version: string, log: string, tag?: string): readonly Problem[] {
  return checkVersions({ packageJson: packageJson(version), changelog: log, tag }).problems;
}

function rulesOf(problems: readonly Problem[]): string[] {
  return problems.map((problem) => problem.rule);
}

/** 問題が1件だけのとき、それを返す。 */
function only(problems: readonly Problem[]): Problem {
  assert.equal(problems.length, 1, JSON.stringify(problems));
  const [first] = problems;
  assert.ok(first);
  return first;
}

const OK_LOG = changelog(...UNRELEASED, ...release('0.1.0'));

/** 文書の中で、行の全体が text と等しい行の、行番号（1から）。n 番目に出るものを探す。 */
function lineOf(log: string, text: string, n = 1): number {
  const found = log
    .split('\n')
    .map((line, index) => ({ line, number: index + 1 }))
    .filter((entry) => entry.line === text);
  const entry = found[n - 1];
  assert.ok(entry, `${text} が ${String(n)} 回、出てこない`);
  return entry.number;
}

/** 問題の文に、「N 行目」が入っている。 */
function mentionsLine(problem: Problem, number: number): boolean {
  return problem.message.includes(`${String(number)} 行目`);
}

// ---------------------------------------------------------------------------------------------
// 規則の一覧と、設計書
// ---------------------------------------------------------------------------------------------

describe('規則の一覧は、設計書（リリース管理設計書§4・§8.1）と合っている', () => {
  const doc = readFileSync(
    join(import.meta.dirname, '..', 'docs', '09-release-management.md'),
    'utf8',
  );

  test('規則は V-1 から V-6', () => {
    assert.deepEqual(RULES, ['V-1', 'V-2', 'V-3', 'V-4', 'V-5', 'V-6']);
  });

  test('§8.1 の表に、同じ規則が、同じ順に並ぶ', () => {
    const section = doc.slice(doc.indexOf('### 8.1'));
    const ids = [...section.matchAll(/^\| (V-\d+) \|/gm)].map((match) => match[1]);
    assert.deepEqual(ids, [...RULES]);
  });

  test('区分は、§4 と §8.1（V-5）に、同じ並びで書いてある', () => {
    const names = CATEGORIES.join('・');
    assert.equal(names, '追加・変更・修正・削除・セキュリティ・データ形式');
    assert.equal(doc.split(names).length - 1, 2, '§4 と §8.1 の2か所に、区分の並びがあるはず');
  });
});

// ---------------------------------------------------------------------------------------------
// 版の読み方
// ---------------------------------------------------------------------------------------------

const VALID_VERSIONS = [
  '0.0.0',
  '0.1.0',
  '1.0.0',
  '10.20.30',
  '0.1.0-rc.1',
  '1.0.0-rc.12',
  '1.0.0-rc.123',
  '123456789012345678901234567890.0.0',
];

const INVALID_VERSIONS = [
  '',
  '1',
  '1.0',
  '1.0.0.0',
  'v1.0.0',
  '01.0.0',
  '1.00.0',
  '1.0.00',
  '1.0.0-rc',
  '1.0.0-rc.0',
  '1.0.0-rc.01',
  '1.0.0-rc.1.2',
  '1.0.0-beta.1',
  '1.0.0+build',
  ' 1.0.0',
  '1.0.0 ',
  '-1.0.0',
  '1.0.0-RC.1',
  '1.0.0-rc.1-x',
  '１.０.０',
  '1x0x0',
  '1.0x0',
  '1x0.0',
];

describe('parseVersion：版の形（X.Y.Z、X.Y.Z-rc.N。数に先頭の0を付けない）', () => {
  for (const version of VALID_VERSIONS) {
    test(`${version} は、版`, () => {
      assert.notEqual(parseVersion(version), undefined);
    });
  }
  for (const version of INVALID_VERSIONS) {
    test(`${JSON.stringify(version)} は、版ではない`, () => {
      assert.equal(parseVersion(version), undefined);
    });
  }

  test('数と rc の番号を、読んで返す', () => {
    assert.deepEqual(parseVersion('1.2.3'), { major: 1n, minor: 2n, patch: 3n, rc: undefined });
    assert.deepEqual(parseVersion('4.5.6-rc.7'), { major: 4n, minor: 5n, patch: 6n, rc: 7n });
  });

  test('タグの形（make-tag.ts の classifyTag）と、同じ版を、版とする', () => {
    for (const version of [...VALID_VERSIONS, ...INVALID_VERSIONS]) {
      const kind = classifyTag(`v${version}`)?.kind;
      const tagged = kind === 'release' || kind === 'rc';
      assert.equal(tagged, parseVersion(version) !== undefined, version);
    }
  });
});

describe('compareVersions：版の大小', () => {
  function compare(a: string, b: string): number {
    const left = parseVersion(a);
    const right = parseVersion(b);
    assert.ok(left && right, `${a} と ${b} は、版のはず`);
    return compareVersions(left, right);
  }

  // [新しい版, 古い版]
  const NEWER: readonly (readonly [string, string])[] = [
    ['1.0.0', '0.9.9'],
    ['0.2.0', '0.1.9'],
    ['0.1.1', '0.1.0'],
    ['10.0.0', '9.0.0'],
    ['0.10.0', '0.9.0'],
    ['0.0.10', '0.0.9'],
    ['1.0.0', '1.0.0-rc.1'],
    ['1.0.0-rc.2', '1.0.0-rc.1'],
    ['1.0.0-rc.10', '1.0.0-rc.9'],
    ['1.0.0-rc.1', '0.9.9'],
    ['1.0.1-rc.1', '1.0.0'],
    ['123456789012345678901234567891.0.0', '123456789012345678901234567890.0.0'],
  ];
  for (const [newer, older] of NEWER) {
    test(`${newer} は、${older} より新しい`, () => {
      assert.equal(compare(newer, older), 1);
      assert.equal(compare(older, newer), -1);
    });
  }

  test('同じ版は、0', () => {
    assert.equal(compare('1.2.3', '1.2.3'), 0);
    assert.equal(compare('1.2.3-rc.4', '1.2.3-rc.4'), 0);
  });
});

// ---------------------------------------------------------------------------------------------
// V-1：package.json の version
// ---------------------------------------------------------------------------------------------

describe('V-1：package.json の version が、版の形である', () => {
  test('版の形なら、問題なし', () => {
    for (const version of VALID_VERSIONS) {
      const log = changelog(...UNRELEASED, ...release(version));
      assert.deepEqual(check(version, log), [], version);
    }
  });

  test('版の形でなければ、V-1 だけを報告する（版の食い違いは、重ねて報告しない）', () => {
    for (const version of INVALID_VERSIONS) {
      const problem = only(check(version, OK_LOG));
      assert.equal(problem.rule, 'V-1', version);
      assert.ok(problem.message.includes(JSON.stringify(version)), problem.message);
    }
  });

  test('JSON として読めなければ、V-1', () => {
    const problem = only(
      checkVersions({ packageJson: '{ "version": ', changelog: OK_LOG, tag: undefined }).problems,
    );
    assert.equal(problem.rule, 'V-1');
    assert.match(problem.message, /JSON/);
  });

  test('version がない・文字列でないときは、V-1', () => {
    for (const text of [
      '{}',
      '[]',
      'null',
      '"1.0.0"',
      '{ "version": 1 }',
      '{ "version": null }',
      '{ "version": ["1.0.0"] }',
    ]) {
      const problem = only(
        checkVersions({ packageJson: text, changelog: OK_LOG, tag: undefined }).problems,
      );
      assert.equal(problem.rule, 'V-1', text);
      assert.match(problem.message, /文字列の "version"/, text);
    }
  });

  test('version が読めないときの V-6 は、タグ名の形だけを見る', () => {
    const problems = checkVersions({
      packageJson: '{}',
      changelog: OK_LOG,
      tag: 'v0.1.0',
    }).problems;
    assert.deepEqual(rulesOf(problems), ['V-1']);
  });
});

// ---------------------------------------------------------------------------------------------
// V-2：[Unreleased]
// ---------------------------------------------------------------------------------------------

describe('V-2：## [Unreleased] が、1つだけあり、いちばん上の ## 見出しである', () => {
  test('いちばん上にあれば、問題なし', () => {
    assert.deepEqual(check('0.0.0', changelog(...UNRELEASED)), []);
  });

  test('ないとき', () => {
    const problem = only(check('0.1.0', changelog(...release('0.1.0'))));
    assert.equal(problem.rule, 'V-2');
    assert.match(problem.message, /Unreleased/);
  });

  test('2つあるとき（どの行にあるかを、すべて示す）', () => {
    const log = changelog(...UNRELEASED, '## [Unreleased]', '');
    const problem = only(check('0.0.0', log));
    assert.equal(problem.rule, 'V-2');
    assert.match(problem.message, /2 個/);
    assert.ok(mentionsLine(problem, lineOf(log, '## [Unreleased]', 1)), problem.message);
    assert.ok(mentionsLine(problem, lineOf(log, '## [Unreleased]', 2)), problem.message);
  });

  test('版の見出しより下にあるとき（上にある見出しを示す）', () => {
    const log = changelog(...release('0.1.0'), ...UNRELEASED);
    const problem = only(check('0.1.0', log));
    assert.equal(problem.rule, 'V-2');
    assert.match(problem.message, /いちばん上/);
    assert.ok(mentionsLine(problem, lineOf(log, '## [Unreleased]')), problem.message);
    assert.ok(mentionsLine(problem, lineOf(log, '## [0.1.0] - 2026-12-31')), problem.message);
  });

  test('大文字小文字が違う見出し（[unreleased]）は、Unreleased とは認めない', () => {
    const log = changelog('## [unreleased]', '');
    const problems = check('0.0.0', log);
    assert.deepEqual(rulesOf(problems).sort(), ['V-2', 'V-3']);
  });

  test('# のあとの空白は、タブでもよい', () => {
    assert.deepEqual(check('0.0.0', changelog('##\t[Unreleased]', '###\t追加', '- 例', '')), []);
  });

  test('見出しの後ろの空白は、無視する。前の空白（字下げ）は、見出しではない', () => {
    assert.deepEqual(check('0.0.0', changelog('## [Unreleased]   ', '')), []);
    const indented = only(check('0.0.0', changelog('  ## [Unreleased]', '')));
    assert.equal(indented.rule, 'V-2');
  });

  test('# や ### の見出しは、## の見出しとして数えない', () => {
    const log = ['# 変更履歴', '### [Unreleased]', '#### [Unreleased]', ''].join('\n');
    const problems = check('0.0.0', log);
    assert.deepEqual(rulesOf(problems).sort(), ['V-2', 'V-5']);
  });
});

// ---------------------------------------------------------------------------------------------
// V-3：版の見出し
// ---------------------------------------------------------------------------------------------

describe('V-3：版の見出し（## [X.Y.Z] - YYYY-MM-DD）', () => {
  test('形のとおりで、新しい順なら、問題なし', () => {
    const log = changelog(
      ...UNRELEASED,
      ...release('1.0.0', '2027-03-01'),
      ...release('0.2.0-rc.1', '2027-02-01'),
      ...release('0.1.0', '2027-01-01'),
    );
    assert.deepEqual(check('1.0.0', log), []);
  });

  // [書いた見出し, 問題の説明の一部]
  const BAD_HEADINGS: readonly (readonly [string, RegExp])[] = [
    ['## [0.1.0]', /形が違います/], // 日付がない
    ['## [0.1.0] 2026-12-31', /形が違います/], // ハイフンがない
    ['## [0.1.0] -2026-12-31', /形が違います/],
    ['## 0.1.0 - 2026-12-31', /形が違います/], // 角かっこがない
    ['## [0.1.0] - 2026-12-31 追記', /形が違います/], // 日付のあとに余分な文字
    ['## [Unreleased] - 2026-12-31', /形が違います/], // Unreleased に日付
    ['## 概要', /形が違います/], // 別の見出し
    ['## 版 [0.1.0] - 2026-12-31', /形が違います/], // 版の前に余分な文字
    ['##', /形が違います/], // 空の見出し
    ['## [v0.1.0] - 2026-12-31', /版の形ではありません/],
    ['## [1.0] - 2026-12-31', /版の形ではありません/],
    ['## [01.0.0] - 2026-12-31', /版の形ではありません/],
    ['## [] - 2026-12-31', /形が違います/],
    ['## [0.1.0] - 2026-13-01', /日付/], // 13月
    ['## [0.1.0] - 2026-00-10', /日付/],
    ['## [0.1.0] - 2026-02-30', /日付/], // 存在しない日
    ['## [0.1.0] - 2025-02-29', /日付/], // うるう年ではない
    ['## [0.1.0] - 2100-02-29', /日付/], // 100で割れるが400で割れない
    ['## [0.1.0] - 2026-04-31', /日付/],
    ['## [0.1.0] - 2026-06-31', /日付/],
    ['## [0.1.0] - 2026-09-31', /日付/],
    ['## [0.1.0] - 2026-11-31', /日付/],
    ['## [0.1.0] - 2026-01-32', /日付/],
    ['## [0.1.0] - 2026-02-29', /日付/],
    ['## [0.1.0] - 2026-12-32', /日付/],
    ['## [0.1.0] - 2026-2-3', /日付/], // 0を埋めていない
    ['## [0.1.0] - 26-12-31', /日付/],
    ['## [0.1.0] - 2026/12/31', /日付/],
    ['## [0.1.0] - 2026-12-31x', /日付/], // 日付のあとに余分な文字（空白なし）
    ['## [0.1.0] - x2026-12-31', /日付/], // 日付の前に余分な文字
    ['## [0.1.0] - 20261-12-31', /日付/],
    ['## [0.1.0] - 2026-2-03', /日付/], // 月が1桁
    ['## [0.1.0] - 2026-02-3', /日付/], // 日が1桁
    ['## [0.1.0] - 2026-012-01', /日付/], // 月が3桁
    ['## [0.1.0] - 2026-12-031', /日付/], // 日が3桁
    ['## [0.1.0] - 2026-12-00', /日付/],
  ];
  for (const [heading, expected] of BAD_HEADINGS) {
    test(`${heading} は、問題`, () => {
      const log = changelog(...UNRELEASED, heading, '', '### 追加', '- 例', '');
      const problems = check('0.1.0', log);
      assert.deepEqual(rulesOf(problems), ['V-3'], JSON.stringify(problems));
      const item = only(problems);
      assert.match(item.message, expected);
      assert.ok(mentionsLine(item, lineOf(log, heading)), item.message);
    });
  }

  test('実在する日付は、問題なし（うるう日を含む）', () => {
    for (const date of [
      '2026-01-01',
      '2026-01-31',
      '2026-02-28',
      '2024-02-29',
      '2020-02-29',
      '2000-02-29',
      '2026-03-31',
      '2026-04-30',
      '2026-05-31',
      '2026-06-30',
      '2026-07-31',
      '2026-08-31',
      '2026-09-30',
      '2026-10-31',
      '2026-11-30',
      '2026-12-31',
    ]) {
      const log = changelog(...UNRELEASED, ...release('0.1.0', date));
      assert.deepEqual(check('0.1.0', log), [], date);
    }
  });

  test('古い版が上にあれば、問題（下の行を示す）', () => {
    const log = changelog(...UNRELEASED, ...release('0.1.0'), ...release('0.2.0'));
    const problems = check('0.1.0', log);
    assert.deepEqual(rulesOf(problems), ['V-3']);
    const [item] = problems;
    assert.ok(item);
    assert.match(item.message, /新しい順/);
    assert.match(item.message, /0\.2\.0/);
  });

  test('並びの比べは、直前の版とする（先頭の版とではない）', () => {
    const log = changelog(
      ...UNRELEASED,
      ...release('0.3.0'),
      ...release('0.1.0'),
      ...release('0.2.0'),
    );
    const problems = check('0.3.0', log);
    assert.deepEqual(rulesOf(problems), ['V-3']);
    const [item] = problems;
    assert.ok(item);
    assert.match(item.message, /0\.2\.0/);
    assert.ok(mentionsLine(item, lineOf(log, '## [0.2.0] - 2026-12-31')), item.message);
    assert.ok(mentionsLine(item, lineOf(log, '## [0.1.0] - 2026-12-31')), item.message);
  });

  test('同じ版が2つあれば、問題', () => {
    const log = changelog(...UNRELEASED, ...release('0.1.0'), ...release('0.1.0'));
    const problems = check('0.1.0', log);
    assert.deepEqual(rulesOf(problems), ['V-3']);
    const [item] = problems;
    assert.ok(item);
    assert.match(item.message, /同じ版/);
  });

  test('間に別の版をはさんでも、同じ版は、2つあれば問題', () => {
    const log = changelog(
      ...UNRELEASED,
      ...release('0.3.0'),
      ...release('0.2.0'),
      ...release('0.3.0'),
    );
    const problems = check('0.3.0', log).filter((item) => item.rule === 'V-3');
    assert.ok(problems.length >= 1);
    assert.ok(problems.some((item) => item.message.includes('同じ版')));
  });

  test('rc の版は、同じ X.Y.Z の、ない版より古い。rc の番号は、数として比べる', () => {
    const ok = changelog(
      ...UNRELEASED,
      ...release('0.1.0'),
      ...release('0.1.0-rc.10'),
      ...release('0.1.0-rc.9'),
    );
    assert.deepEqual(check('0.1.0', ok), []);
    const bad = changelog(...UNRELEASED, ...release('0.1.0-rc.1'), ...release('0.1.0'));
    assert.deepEqual(rulesOf(check('0.1.0-rc.1', bad)), ['V-3']);
    const bad2 = changelog(...UNRELEASED, ...release('0.1.0-rc.9'), ...release('0.1.0-rc.10'));
    assert.deepEqual(rulesOf(check('0.1.0-rc.9', bad2)), ['V-3']);
  });

  test('形の違う見出しは、順序の比べから外す（そのぶんの食い違いを、重ねて報告しない）', () => {
    const log = changelog(
      ...UNRELEASED,
      ...release('0.2.0'),
      '## [x] - 2026-01-01',
      '',
      ...release('0.1.0'),
    );
    const problems = check('0.2.0', log);
    assert.deepEqual(rulesOf(problems), ['V-3']);
  });

  test('コードブロックの中の ## は、見出しではない', () => {
    const log = changelog(
      ...UNRELEASED,
      '```md',
      '## [9.9.9] - 2026-01-01',
      '## 概要',
      '### 英語の区分',
      '```',
      '',
    );
    assert.deepEqual(check('0.0.0', log), []);
  });

  test('行の途中に ``` があっても、コードブロックは始まらない', () => {
    const log = changelog(...UNRELEASED, '説明の途中に ``` を書いた行', '## 外', '');
    const problems = check('0.0.0', log);
    assert.deepEqual(rulesOf(problems), ['V-3']);
    assert.match(only(problems).message, /外/);
  });

  test('コードブロックの終わりのあとは、また見出しとして読む', () => {
    const log = changelog(...UNRELEASED, '```', '## 中', '```', '## 外', '');
    const problems = check('0.0.0', log);
    assert.deepEqual(rulesOf(problems), ['V-3']);
    const [item] = problems;
    assert.ok(item);
    assert.match(item.message, /外/);
  });

  test('CRLF の改行も読む', () => {
    const log = OK_LOG.replaceAll('\n', '\r\n');
    assert.deepEqual(check('0.1.0', log), []);
    const bad = log.replace('## [0.1.0] - 2026-12-31', '## [0.1.0] - 2026-02-30');
    assert.deepEqual(rulesOf(check('0.1.0', bad)), ['V-3']);
  });

  test('見出しの後ろの空白は、無視する', () => {
    const log = changelog(...UNRELEASED, '## [0.1.0] - 2026-12-31  ', '');
    assert.deepEqual(check('0.1.0', log), []);
  });
});

// ---------------------------------------------------------------------------------------------
// V-4：先頭の版と、package.json の version
// ---------------------------------------------------------------------------------------------

describe('V-4：CHANGELOG.md の先頭の版が、package.json の version と一致する', () => {
  test('一致すれば、問題なし。先頭は、[Unreleased] を除いた、最初の版', () => {
    assert.deepEqual(
      check('0.2.0', changelog(...UNRELEASED, ...release('0.2.0'), ...release('0.1.0'))),
      [],
    );
  });

  test('一致しなければ、問題（両方の版と、行を示す）', () => {
    const log = changelog(...UNRELEASED, ...release('0.2.0'), ...release('0.1.0'));
    const problem = only(check('0.1.0', log));
    assert.equal(problem.rule, 'V-4');
    assert.match(problem.message, /0\.2\.0/);
    assert.match(problem.message, /0\.1\.0/);
    assert.ok(mentionsLine(problem, lineOf(log, '## [0.2.0] - 2026-12-31')), problem.message);
  });

  test('package.json の版が、先頭より新しくても、古くても、問題', () => {
    const log = changelog(...UNRELEASED, ...release('0.2.0'));
    assert.deepEqual(rulesOf(check('0.3.0', log)), ['V-4']);
    assert.deepEqual(rulesOf(check('0.1.0', log)), ['V-4']);
  });

  test('版の見出しがまだ1つもないとき、version は 0.0.0 でなければならない', () => {
    assert.deepEqual(check('0.0.0', changelog(...UNRELEASED)), []);
    const problem = only(check('0.1.0', changelog(...UNRELEASED)));
    assert.equal(problem.rule, 'V-4');
    assert.match(problem.message, /0\.0\.0/);
    assert.match(problem.message, /0\.1\.0/);
    assert.deepEqual(rulesOf(check('0.0.0-rc.1', changelog(...UNRELEASED))), ['V-4']);
  });

  test('版の見出しがあるのに、version が 0.0.0 なら、問題', () => {
    assert.deepEqual(rulesOf(check('0.0.0', changelog(...UNRELEASED, ...release('0.1.0')))), [
      'V-4',
    ]);
  });

  test('rc の版は、rc のまま一致させる', () => {
    const log = changelog(...UNRELEASED, ...release('0.1.0-rc.1'));
    assert.deepEqual(check('0.1.0-rc.1', log), []);
    assert.deepEqual(rulesOf(check('0.1.0', log)), ['V-4']);
    assert.deepEqual(rulesOf(check('0.1.0-rc.2', log)), ['V-4']);
  });

  test('先頭の見出しの形が違うときは、V-3 だけを報告する（版の食い違いは、重ねて報告しない）', () => {
    // 2つ目の見出し（0.1.0）とも、package.json（0.5.0）は食い違う。先頭が読めないので、比べない
    const log = changelog(...UNRELEASED, '## [1.0] - 2026-12-31', '', ...release('0.1.0'));
    assert.deepEqual(rulesOf(check('0.5.0', log)), ['V-3']);
  });

  test('先頭の見出しの日付だけが違うときも、先頭の版は、その見出しの版', () => {
    const log = changelog(...UNRELEASED, ...release('0.2.0', '2026-02-30'), ...release('0.1.0'));
    assert.deepEqual(rulesOf(check('0.2.0', log)), ['V-3']);
    assert.deepEqual(rulesOf(check('0.1.0', log)).sort(), ['V-3', 'V-4']);
  });

  test('先頭の版を、結果にも返す', () => {
    const result = checkVersions({
      packageJson: packageJson('0.2.0'),
      changelog: changelog(...UNRELEASED, ...release('0.2.0'), ...release('0.1.0')),
      tag: undefined,
    });
    assert.equal(result.packageVersion, '0.2.0');
    assert.equal(result.changelogVersion, '0.2.0');
    const none = checkVersions({
      packageJson: packageJson('0.0.0'),
      changelog: changelog(...UNRELEASED),
      tag: undefined,
    });
    assert.equal(none.packageVersion, '0.0.0');
    assert.equal(none.changelogVersion, undefined);
  });
});

// ---------------------------------------------------------------------------------------------
// V-5：区分
// ---------------------------------------------------------------------------------------------

describe('V-5：区分の見出し（###）が、決まった6つのどれかである', () => {
  test('6つとも、問題なし', () => {
    const sections = CATEGORIES.flatMap((name) => [`### ${name}`, '- 例', '']);
    const log = changelog('## [Unreleased]', '', ...sections);
    assert.deepEqual(check('0.0.0', log), []);
  });

  const BAD_CATEGORIES = ['Added', '追加 ', '追記', '', '追加と変更', '新機能', '変更履歴'];
  for (const name of BAD_CATEGORIES.filter((item) => item !== '追加 ')) {
    test(`### ${name} は、問題`, () => {
      const log = changelog('## [Unreleased]', '', name === '' ? '###' : `### ${name}`, '- 例', '');
      const problem = only(check('0.0.0', log));
      assert.equal(problem.rule, 'V-5');
      assert.ok(mentionsLine(problem, 7), problem.message);
      assert.ok(problem.message.includes(CATEGORIES.join('・')), problem.message);
    });
  }

  test('後ろの空白は、無視する', () => {
    assert.deepEqual(
      check('0.0.0', changelog('## [Unreleased]', '', '### 追加  ', '- 例', '')),
      [],
    );
  });

  test('版の見出しの下の区分も、見る', () => {
    const log = changelog(...UNRELEASED, '## [0.1.0] - 2026-12-31', '', '### Fixed', '- 例', '');
    const problem = only(check('0.1.0', log));
    assert.equal(problem.rule, 'V-5');
    assert.ok(mentionsLine(problem, lineOf(log, '### Fixed')), problem.message);
  });

  test('#### 以下と、### のあとに空白のない行（###追加）は、区分の見出しではない', () => {
    const log = changelog('## [Unreleased]', '', '#### 小さな見出し', '###追加', '- 例', '');
    assert.deepEqual(check('0.0.0', log), []);
  });

  test('コードブロックの中の ### は、見ない', () => {
    const log = changelog('## [Unreleased]', '', '```', '### Added', '```', '');
    assert.deepEqual(check('0.0.0', log), []);
  });

  test('コードブロックの開きと閉じの ``` が、タブで字下げされていても、同じ', () => {
    const log = changelog('## [Unreleased]', '', '\t```', '### Added', '\t```', '');
    assert.deepEqual(check('0.0.0', log), []);
  });

  test('コードブロックの開きと閉じの ``` が、字下げされていても、同じ', () => {
    const log = changelog('## [Unreleased]', '', '  ```', '### Added', '  ```', '');
    assert.deepEqual(check('0.0.0', log), []);
  });
});

// ---------------------------------------------------------------------------------------------
// V-6：タグ名
// ---------------------------------------------------------------------------------------------

describe('V-6：タグ名（--tag）', () => {
  test('--tag がなければ、タグは見ない', () => {
    assert.deepEqual(check('0.1.0', OK_LOG, undefined), []);
  });

  test('リリースのタグの版が、package.json と CHANGELOG.md の先頭の版に一致すれば、問題なし', () => {
    assert.deepEqual(check('0.1.0', OK_LOG, 'v0.1.0'), []);
  });

  test('試験的な版のタグも、同じ', () => {
    const log = changelog(...UNRELEASED, ...release('0.1.0-rc.1'));
    assert.deepEqual(check('0.1.0-rc.1', log, 'v0.1.0-rc.1'), []);
    assert.deepEqual(rulesOf(check('0.1.0-rc.1', log, 'v0.1.0')).sort(), ['V-6', 'V-6']);
  });

  test('package.json の version と違えば、問題（両方の版を示す）', () => {
    // package.json だけが先に進んでいる。タグは、変更履歴の先頭の版と同じ（V-4 も、食い違いを見つける）
    const problems = check('0.2.0', OK_LOG, 'v0.1.0');
    assert.deepEqual(rulesOf(problems), ['V-4', 'V-6']);
    const v6 = problems.find((item) => item.rule === 'V-6');
    assert.ok(v6);
    assert.match(v6.message, /package\.json/);
    assert.match(v6.message, /0\.1\.0/);
    assert.match(v6.message, /0\.2\.0/);
  });

  test('CHANGELOG.md の先頭の版と違えば、問題（package.json とは一致していても）', () => {
    const log = changelog(...UNRELEASED, ...release('0.2.0'));
    const problems = checkVersions({
      packageJson: packageJson('0.3.0'),
      changelog: log,
      tag: 'v0.3.0',
    }).problems;
    assert.deepEqual(rulesOf(problems).sort(), ['V-4', 'V-6']);
    const v6 = problems.find((item) => item.rule === 'V-6');
    assert.ok(v6);
    assert.match(v6.message, /CHANGELOG\.md/);
    assert.match(v6.message, /0\.2\.0/);
    assert.match(v6.message, /0\.3\.0/);
  });

  test('両方と違えば、2件の問題', () => {
    const problems = check('0.2.0', changelog(...UNRELEASED, ...release('0.2.0')), 'v0.9.0');
    assert.deepEqual(rulesOf(problems), ['V-6', 'V-6']);
  });

  test('CHANGELOG.md に版の見出しがなければ、問題（[Unreleased] を移すよう示す）', () => {
    const problems = checkVersions({
      packageJson: packageJson('0.1.0'),
      changelog: changelog(...UNRELEASED),
      tag: 'v0.1.0',
    }).problems;
    const v6 = problems.find((item) => item.rule === 'V-6');
    assert.ok(v6);
    assert.match(v6.message, /Unreleased/);
  });

  test('先頭の見出しが読めないときは、変更履歴の先頭の版と、タグを比べない（V-3 だけを報告する）', () => {
    const log = changelog(...UNRELEASED, '## [1.0] - 2026-12-31', '', ...release('0.1.0'));
    assert.deepEqual(rulesOf(check('0.1.0', log, 'v0.1.0')), ['V-3']);
  });

  test('マイルストーンとタスクのタグは、版を持たないので、形が正しければ、問題なし', () => {
    for (const tag of ['m0-done', 'm1-done', 'm0-05-done', 'm1-07a-done']) {
      assert.deepEqual(check('0.1.0', OK_LOG, tag), [], tag);
      assert.deepEqual(check('0.0.0', changelog(...UNRELEASED), tag), [], tag);
    }
  });

  test('どの形でもないタグ名は、問題', () => {
    for (const tag of [
      '',
      'foo',
      'v1.0',
      'V0.1.0',
      '0.1.0',
      'v0.1.0 ',
      'release-1',
      'm0',
      'v01.0.0',
    ]) {
      const problem = only(check('0.1.0', OK_LOG, tag));
      assert.equal(problem.rule, 'V-6', tag);
      assert.match(problem.message, /形/, tag);
    }
  });

  test('タグ名の形が違うときの問題は、1件だけ（版の食い違いと、重ねない）', () => {
    const problem = only(check('0.1.0', OK_LOG, 'v1.0'));
    assert.equal(problem.rule, 'V-6');
  });

  test('V-4 と V-6 の、結果に返す版', () => {
    const result = checkVersions({
      packageJson: packageJson('0.1.0'),
      changelog: OK_LOG,
      tag: 'v0.1.0',
    });
    assert.equal(result.tagKind, 'release');
    assert.equal(
      checkVersions({ packageJson: packageJson('0.1.0'), changelog: OK_LOG, tag: 'm0-done' })
        .tagKind,
      'milestone',
    );
    assert.equal(
      checkVersions({ packageJson: packageJson('0.1.0'), changelog: OK_LOG, tag: undefined })
        .tagKind,
      undefined,
    );
    assert.equal(
      checkVersions({ packageJson: packageJson('0.1.0'), changelog: OK_LOG, tag: 'foo' }).tagKind,
      undefined,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// 問題が重なるとき
// ---------------------------------------------------------------------------------------------

describe('問題が重なるとき', () => {
  test('食い違いは、最初の1件で止めず、すべて示す。規則の番号は、V-1 から順に並ぶ', () => {
    const log = changelog(
      '## [0.1.0] - 2026-02-30',
      '',
      '### Added',
      '',
      '## [Unreleased]',
      '',
      '## [0.2.0] - 2026-12-31',
      '',
    );
    const problems = checkVersions({
      packageJson: packageJson('x'),
      changelog: log,
      tag: 'foo',
    }).problems;
    const rules = rulesOf(problems);
    assert.deepEqual(rules, [...rules].sort());
    assert.deepEqual([...new Set(rules)], ['V-1', 'V-2', 'V-3', 'V-5', 'V-6']);
  });

  test('package.json が読めるときの並びも、V-2 から V-6 の順', () => {
    const log = changelog('## [0.2.0] - 2026-02-30', '', '### Added', '');
    const problems = checkVersions({
      packageJson: packageJson('0.1.0'),
      changelog: log,
      tag: 'v0.9.0',
    }).problems;
    assert.deepEqual(rulesOf(problems), ['V-2', 'V-3', 'V-4', 'V-5', 'V-6', 'V-6']);
  });

  test('同じ規則の問題は、行の順に並ぶ', () => {
    const log = changelog('## [Unreleased]', '', '### A', '', '### B', '', '### C', '');
    const lines = check('0.0.0', log).map((item) => /(\d+) 行目/.exec(item.message)?.[1]);
    assert.deepEqual(lines, ['7', '9', '11']);
  });
});

// ---------------------------------------------------------------------------------------------
// 問題の文（見本）
// ---------------------------------------------------------------------------------------------

describe('問題の文の見本：直す人が読む文なので、文面も、決めておく', () => {
  interface Sample {
    readonly name: string;
    readonly packageJson: string;
    readonly changelog: string;
    readonly tag?: string;
    readonly rule: string;
    readonly message: string | RegExp;
  }

  const SAMPLES: readonly Sample[] = [
    {
      name: 'V-1：JSON として読めない',
      packageJson: '{ "version": ',
      changelog: changelog(...UNRELEASED),
      rule: 'V-1',
      // かっこの中は、JSON を読む処理（実行環境）の文なので、形だけを見る
      message: /^package\.json：JSON として読めません（.+）$/,
    },
    {
      name: 'V-1：version がない',
      packageJson: '{}',
      changelog: changelog(...UNRELEASED),
      rule: 'V-1',
      message: 'package.json：文字列の "version" がありません',
    },
    {
      name: 'V-1：版の形ではない',
      packageJson: packageJson('1.0'),
      changelog: changelog(...UNRELEASED),
      rule: 'V-1',
      message:
        'package.json：version "1.0" が、版の形ではありません（X.Y.Z か X.Y.Z-rc.N。数に先頭の0を付けません）',
    },
    {
      name: 'V-2：ない',
      packageJson: packageJson('0.0.0'),
      changelog: changelog(),
      rule: 'V-2',
      message: 'CHANGELOG.md：「## [Unreleased]」の見出しがありません',
    },
    {
      name: 'V-2：2つある',
      packageJson: packageJson('0.0.0'),
      changelog: changelog('## [Unreleased]', '', '## [Unreleased]'),
      rule: 'V-2',
      message:
        'CHANGELOG.md：「## [Unreleased]」の見出しが 2 個あります（5 行目、7 行目）。1つだけにしてください',
    },
    {
      name: 'V-2：いちばん上ではない',
      packageJson: packageJson('0.1.0'),
      changelog: changelog('## [0.1.0] - 2026-12-31', '', '## [Unreleased]'),
      rule: 'V-2',
      message:
        'CHANGELOG.md：7 行目の「## [Unreleased]」が、いちばん上の「##」見出しではありません（5 行目に「## [0.1.0] - 2026-12-31」があります）',
    },
    {
      name: 'V-3：見出しの形が違う',
      packageJson: packageJson('0.0.0'),
      changelog: changelog('## [Unreleased]', '', '## 概要'),
      rule: 'V-3',
      message:
        'CHANGELOG.md：7 行目の見出し「## 概要」の形が違います。「## [X.Y.Z] - YYYY-MM-DD」と書きます（「## [Unreleased]」には日付を付けず、1つだけ置きます）',
    },
    {
      name: 'V-3：日付が実在しない',
      packageJson: packageJson('0.1.0'),
      changelog: changelog('## [Unreleased]', '', '## [0.1.0] - 2026-02-30'),
      rule: 'V-3',
      message:
        'CHANGELOG.md：7 行目の見出しの日付 "2026-02-30" が、実在する日付（YYYY-MM-DD）ではありません',
    },
    {
      name: 'V-3：版の形ではない',
      packageJson: packageJson('0.0.0'),
      changelog: changelog('## [Unreleased]', '', '## [1.0] - 2026-12-31'),
      rule: 'V-3',
      message:
        'CHANGELOG.md：7 行目の見出しの版 "1.0" が、版の形ではありません（X.Y.Z か X.Y.Z-rc.N。数に先頭の0を付けません）',
    },
    {
      name: 'V-3：同じ版が2つ',
      packageJson: packageJson('0.1.0'),
      changelog: changelog(
        '## [Unreleased]',
        '',
        '## [0.1.0] - 2026-12-31',
        '',
        '## [0.1.0] - 2026-12-30',
      ),
      rule: 'V-3',
      message:
        'CHANGELOG.md：9 行目の版 0.1.0 が、7 行目の見出しと重なっています。同じ版の見出しは、1つだけにしてください',
    },
    {
      name: 'V-3：新しい順ではない',
      packageJson: packageJson('0.1.0'),
      changelog: changelog(
        '## [Unreleased]',
        '',
        '## [0.1.0] - 2026-12-30',
        '',
        '## [0.2.0] - 2026-12-31',
      ),
      rule: 'V-3',
      message:
        'CHANGELOG.md：9 行目の版 0.2.0 が、上の版 0.1.0（7 行目）より新しい版です。新しい版を上にして、新しい順に並べてください',
    },
    {
      name: 'V-4：先頭の版と食い違う',
      packageJson: packageJson('0.1.0'),
      changelog: changelog('## [Unreleased]', '', '## [0.2.0] - 2026-12-31'),
      rule: 'V-4',
      message:
        'CHANGELOG.md：先頭の版 0.2.0（7 行目）が、package.json の version（0.1.0）と違います',
    },
    {
      name: 'V-4：版の見出しがないのに 0.0.0 ではない',
      packageJson: packageJson('0.1.0'),
      changelog: changelog(...UNRELEASED),
      rule: 'V-4',
      message:
        'CHANGELOG.md：版の見出しがまだないので、package.json の version は 0.0.0 のはずですが、0.1.0 です',
    },
    {
      name: 'V-5：区分が違う',
      packageJson: packageJson('0.0.0'),
      changelog: changelog('## [Unreleased]', '', '### Added'),
      rule: 'V-5',
      message:
        'CHANGELOG.md：7 行目の区分の見出し「Added」が、決まった区分ではありません（追加・変更・修正・削除・セキュリティ・データ形式）',
    },
    {
      name: 'V-6：タグ名の形が違う',
      packageJson: packageJson('0.0.0'),
      changelog: changelog(...UNRELEASED),
      tag: 'foo',
      rule: 'V-6',
      message: 'タグ名 "foo" が、どの形でもありません（vX.Y.Z、vX.Y.Z-rc.N、mN-done、mN-NN-done）',
    },
    {
      name: 'V-6：package.json の version と違う（タグは、変更履歴の先頭の版と同じ）',
      packageJson: packageJson('0.2.0'),
      changelog: changelog('## [Unreleased]', '', '## [0.1.0] - 2026-12-31'),
      tag: 'v0.1.0',
      rule: 'V-6',
      message: 'タグ v0.1.0 の版（0.1.0）が、package.json の version（0.2.0）と違います',
    },
    {
      name: 'V-6：変更履歴の先頭の版と違う（タグは、package.json の version と同じ）',
      packageJson: packageJson('0.3.0'),
      changelog: changelog('## [Unreleased]', '', '## [0.2.0] - 2026-12-31'),
      tag: 'v0.3.0',
      rule: 'V-6',
      message: 'タグ v0.3.0 の版（0.3.0）が、CHANGELOG.md の先頭の版（0.2.0）と違います',
    },
    {
      name: 'V-6：変更履歴に版の見出しがない',
      packageJson: packageJson('0.1.0'),
      changelog: changelog(...UNRELEASED),
      tag: 'v0.1.0',
      rule: 'V-6',
      message:
        'タグ v0.1.0 の版（0.1.0）の見出しが、CHANGELOG.md にありません。「## [Unreleased]」の内容を、「## [0.1.0] - 日付」に移してください',
    },
  ];

  for (const sample of SAMPLES) {
    test(sample.name, () => {
      const { problems } = checkVersions({
        packageJson: sample.packageJson,
        changelog: sample.changelog,
        tag: sample.tag,
      });
      const found = problems.filter((problem) => problem.rule === sample.rule);
      const [problem, ...others] = found;
      assert.ok(problem, `${sample.rule} の問題が、1件もない`);
      assert.deepEqual(others, [], `${sample.rule} の問題が、2件以上ある`);
      if (typeof sample.message === 'string') {
        assert.equal(problem.message, sample.message);
      } else {
        assert.match(problem.message, sample.message);
      }
    });
  }
});

// ---------------------------------------------------------------------------------------------
// コマンドの引数
// ---------------------------------------------------------------------------------------------

describe('parseOptions', () => {
  test('引数がなければ、既定の根を使い、タグは見ない', () => {
    assert.deepEqual(parseOptions([], '/repo'), { root: '/repo', tag: undefined });
  });

  test('--root は、絶対のパスにする', () => {
    assert.deepEqual(parseOptions(['--root', '/a/b'], '/repo'), { root: '/a/b', tag: undefined });
    assert.equal(parseOptions(['--root', 'rel'], '/repo').root, resolve('rel'));
  });

  test('--tag を読む', () => {
    assert.deepEqual(parseOptions(['--tag', 'v0.1.0'], '/repo'), { root: '/repo', tag: 'v0.1.0' });
    assert.deepEqual(parseOptions(['--tag=v0.1.0', '--root=/x'], '/repo'), {
      root: '/x',
      tag: 'v0.1.0',
    });
  });

  test('余分な引数、知らない引数、値のない --tag は、エラー', () => {
    assert.throws(() => parseOptions(['extra'], '/repo'), /余分な引数/);
    assert.throws(() => parseOptions(['--unknown'], '/repo'));
    assert.throws(() => parseOptions(['--tag'], '/repo'));
    assert.throws(() => parseOptions(['--root'], '/repo'));
  });
});

// ---------------------------------------------------------------------------------------------
// main（偽の環境）
// ---------------------------------------------------------------------------------------------

describe('main：偽の環境で動かす', () => {
  function run(
    args: string[],
    files: Record<string, string | undefined>,
  ): { status: number; log: string[]; error: string[] } {
    const log: string[] = [];
    const error: string[] = [];
    const environment: Environment = {
      root: '/repo',
      readText: (path) => files[path],
      log: (message) => log.push(message),
      error: (message) => error.push(message),
    };
    const status = main(args, environment);
    return { status, log, error };
  }

  const FILES = {
    '/repo/package.json': packageJson('0.1.0'),
    '/repo/CHANGELOG.md': OK_LOG,
  };

  test('食い違いがなければ、終了コード 0。版を示す', () => {
    assert.deepEqual(run([], FILES), {
      status: 0,
      log: [
        '版の検査：package.json の version は 0.1.0、CHANGELOG.md の先頭の版は 0.1.0。食い違いはありません',
      ],
      error: [],
    });
  });

  test('版の見出しがまだないときは、そう示す', () => {
    const result = run([], {
      '/repo/package.json': packageJson('0.0.0'),
      '/repo/CHANGELOG.md': changelog(...UNRELEASED),
    });
    assert.equal(result.status, 0);
    assert.deepEqual(result.log, [
      '版の検査：package.json の version は 0.0.0、CHANGELOG.md の先頭の版は なし（版の見出しがまだない）。食い違いはありません',
    ]);
  });

  test('--tag（リリースのタグ）が一致すれば、そう示す', () => {
    const result = run(['--tag', 'v0.1.0'], FILES);
    assert.equal(result.status, 0);
    assert.deepEqual(result.log, [
      '版の検査：package.json の version は 0.1.0、CHANGELOG.md の先頭の版は 0.1.0、タグ v0.1.0 も一致。食い違いはありません',
    ]);
  });

  test('--tag（試験的な版のタグ）も、版が一致すれば、そう示す', () => {
    const result = run(['--tag', 'v0.1.0-rc.1'], {
      '/repo/package.json': packageJson('0.1.0-rc.1'),
      '/repo/CHANGELOG.md': changelog(...UNRELEASED, ...release('0.1.0-rc.1')),
    });
    assert.equal(result.status, 0);
    assert.deepEqual(result.log, [
      '版の検査：package.json の version は 0.1.0-rc.1、CHANGELOG.md の先頭の版は 0.1.0-rc.1、タグ v0.1.0-rc.1 も一致。食い違いはありません',
    ]);
  });

  test('--tag（版を持たないタグ）は、形だけを見たことを示す', () => {
    const result = run(['--tag', 'm0-done'], FILES);
    assert.equal(result.status, 0);
    assert.deepEqual(result.log, [
      '版の検査：package.json の version は 0.1.0、CHANGELOG.md の先頭の版は 0.1.0、タグ m0-done は版を持たないので、形だけを見た。食い違いはありません',
    ]);
  });

  test('食い違いがあれば、終了コード 1。規則の番号つきで、すべて示し、件数を示す', () => {
    const result = run(['--tag', 'v0.2.0'], FILES);
    assert.equal(result.status, 1);
    assert.deepEqual(result.log, []);
    assert.equal(result.error.length, 3);
    assert.match(result.error[0] ?? '', /^✘ \[V-6\] /);
    assert.match(result.error[1] ?? '', /^✘ \[V-6\] /);
    assert.equal(result.error[2], 'エラー：問題が 2 件あります');
  });

  test('ファイルがなければ、終了コード 1（どのファイルかを示す）', () => {
    const noPackage = run([], { '/repo/CHANGELOG.md': OK_LOG });
    assert.equal(noPackage.status, 1);
    assert.match(noPackage.error.join('\n'), /package\.json/);
    assert.match(noPackage.error.join('\n'), /\/repo\/package\.json/);
    const noLog = run([], { '/repo/package.json': packageJson('0.1.0') });
    assert.equal(noLog.status, 1);
    assert.match(noLog.error.join('\n'), /CHANGELOG\.md/);
  });

  test('--root で、読む場所を変える', () => {
    const result = run(['--root', '/other'], {
      '/other/package.json': packageJson('0.1.0'),
      '/other/CHANGELOG.md': OK_LOG,
    });
    assert.equal(result.status, 0);
  });

  test('引数が違えば、終了コード 1', () => {
    const result = run(['--unknown'], FILES);
    assert.equal(result.status, 1);
    assert.match(result.error.join('\n'), /^エラー：/);
  });
});

// ---------------------------------------------------------------------------------------------
// コマンドとして動かす
// ---------------------------------------------------------------------------------------------

describe('コマンドとして動かす（本物の子プロセス）', () => {
  const scriptPath = join(import.meta.dirname, 'check-version.ts');
  const root = mkdtempSync(join(tmpdir(), 'check-version-test-'));
  after(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function writeProject(name: string, version: string, log: string): string {
    const directory = join(root, name);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'package.json'), packageJson(version));
    writeFileSync(join(directory, 'CHANGELOG.md'), log);
    return directory;
  }

  function run(args: string[]) {
    const result = spawnSync(process.execPath, [scriptPath, ...args], { encoding: 'utf8' });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  test('食い違いがなければ、終了コード 0', () => {
    const directory = writeProject('good', '0.1.0', OK_LOG);
    assert.deepEqual(run(['--root', directory]), {
      status: 0,
      stdout:
        '版の検査：package.json の version は 0.1.0、CHANGELOG.md の先頭の版は 0.1.0。食い違いはありません\n',
      stderr: '',
    });
  });

  test('package.json と CHANGELOG.md の版が食い違う見本は、終了コード 1', () => {
    const directory = writeProject('mismatch', '0.2.0', OK_LOG);
    const result = run(['--root', directory]);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /✘ \[V-4\] /);
    assert.match(result.stderr, /エラー：問題が 1 件あります\n$/);
  });

  test('タグ名が食い違う見本は、終了コード 1', () => {
    const directory = writeProject('tag', '0.1.0', OK_LOG);
    const result = run(['--root', directory, '--tag', 'v0.2.0']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /✘ \[V-6\] /);
  });

  test('package.json も CHANGELOG.md もないフォルダは、終了コード 1（どのファイルがないかを示す）', () => {
    const directory = join(root, 'empty');
    mkdirSync(directory, { recursive: true });
    const result = run(['--root', directory]);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^エラー：package\.json（.+）がありません\n$/);
    writeFileSync(join(directory, 'package.json'), packageJson('0.1.0'));
    const second = run(['--root', directory]);
    assert.equal(second.status, 1);
    assert.match(second.stderr, /^エラー：CHANGELOG\.md（.+）がありません\n$/);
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

  test('このリポジトリが、検査に通る（引数なし。pnpm check:version と同じ）', () => {
    const result = run([]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /^版の検査：package\.json の version は .+。食い違いはありません\n$/,
    );
  });
});
