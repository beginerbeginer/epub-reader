import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import { type DiscoveredTest, discoverRepositoryTests, discoverTests } from './discover-tests.ts';
import { classifyTestFile, LAYERS } from './traceability-vocabulary.ts';

// scripts/discover-tests.ts（試験のファイルから、test・it・describe の宣言を見つける。docs/05 §10）の試験。
// 実行：node --test "scripts/*.test.ts"（pnpm test:scripts）。
//
// 試験の中身（偽のソース）は、文字列で渡す。見つけ方の部分（discoverTests）は、パスと文字列だけを受け取る
// 純粋な関数なので、ファイルを作らずに、書き方ごとに確かめられる。フォルダを歩く部分（discoverRepositoryTests）
// だけは、一時フォルダに、小さな偽のリポジトリを作って確かめる。
//
// 次のことは、あえてやらなかった。
// - 本物のリポジトリの、特定の試験（tests/e2e/sp07a-electron-automation.spec.ts の @spike など）を、見つかるはずの試験として
//   固定しない。試験の入れ替えのたびに、この試験が壊れる。本物のリポジトリでは、読めること（落ちない、
//   置き場所と層が合う）だけを確かめる。どの試験が、どのタグを持つかの検査は、M0-08b2 の仕事。

const FILE = 'tests/ui/sample.spec.ts';
const FN = '() => {}';

function discover(...lines: string[]): DiscoveredTest[] {
  return discoverTests(FILE, lines.join('\n'));
}

/** 宣言が1件だけのとき、それを返す。 */
function single(found: readonly DiscoveredTest[]): DiscoveredTest {
  assert.equal(
    found.length,
    1,
    `宣言が1件でない：${JSON.stringify(found.map((item) => item.title))}`,
  );
  const [first] = found;
  assert.ok(first);
  return first;
}

/** n 番目（0から数える）の宣言を返す。 */
function nth(found: readonly DiscoveredTest[], index: number): DiscoveredTest {
  const item = found[index];
  assert.ok(item, `${String(index)} 番目の宣言がない`);
  return item;
}

/** 種類とタイトルだけを、並べて見る。タイトルが読めないものは「?」。 */
function outline(found: readonly DiscoveredTest[]): string[] {
  return found.map((item) => `${item.kind}:${item.title ?? '?'}`);
}

/** 実行されない（スキップなど）かどうかを、タイトルをキーにして見る。 */
function skippedByTitle(found: readonly DiscoveredTest[]): Record<string, boolean> {
  return Object.fromEntries(found.map((item) => [item.title ?? '?', item.skipped]));
}

describe('宣言の形（test・it・describe）', () => {
  test('test の宣言を見つけて、ファイル・行・種類・タイトルを返す', () => {
    const found = single(discover("test('通常終了後に再開する', () => {});"));
    assert.equal(found.file, FILE);
    assert.equal(found.line, 1);
    assert.equal(found.kind, 'test');
    assert.equal(found.title, '通常終了後に再開する');
    assert.equal(found.unreadableTitle, false);
    assert.deepEqual(found.modifiers, []);
    assert.deepEqual(found.tags, []);
    assert.deepEqual(found.markers, []);
    assert.equal(found.skipped, false);
  });

  test('it も、test と同じ', () => {
    const found = single(discover("it('通る', () => {});"));
    assert.equal(found.kind, 'test');
    assert.equal(found.title, '通る');
  });

  test('describe は、種類が describe。中の試験も、書いた順に見つける（外が先）', () => {
    const found = discover(
      "describe('グループ', () => {",
      "  it('一つ目', () => {});",
      "  it('二つ目', () => {});",
      '});',
    );
    assert.deepEqual(outline(found), ['describe:グループ', 'test:一つ目', 'test:二つ目']);
  });

  test('test.describe（Playwright）も describe', () => {
    const found = discover("test.describe('グループ', () => { test('t', () => {}); });");
    assert.deepEqual(outline(found), ['describe:グループ', 'test:t']);
  });

  test('グループの入れ子は、何段でも見つける', () => {
    const found = discover(
      "describe('A', () => {",
      "  describe('B', () => {",
      "    describe('C', () => {",
      "      it('深い', () => {});",
      '    });',
      '  });',
      '});',
    );
    assert.deepEqual(outline(found), ['describe:A', 'describe:B', 'describe:C', 'test:深い']);
  });

  test('タイトルは、"…"・`…`（式を含まない）でも読む。エスケープは、解いた文字を返す', () => {
    assert.equal(single(discover('test("二重引用符", () => {});')).title, '二重引用符');
    assert.equal(single(discover('test(`バッククォート`, () => {});')).title, 'バッククォート');
    assert.equal(single(discover("test('it\\'s', () => {});")).title, "it's");
    assert.equal(single(discover("test('a\\tb', () => {});")).title, 'a\tb');
  });

  test('本体は、アロー関数・async・function 式・フィクスチャの分割代入のどれでも見つける', () => {
    const found = discover(
      "test('a', () => {});",
      "test('b', async () => {});",
      "test('c', function () {});",
      "test('d', async function () {});",
      "test('e', async ({ page }) => {});",
    );
    assert.deepEqual(outline(found), ['test:a', 'test:b', 'test:c', 'test:d', 'test:e']);
    assert.ok(found.every((item) => !item.skipped));
  });

  test('本体を、関数の参照で渡しても、試験として数える（本体なしの扱いにしない）', () => {
    const found = single(discover("it('t', handler);"));
    assert.equal(found.title, 't');
    assert.equal(found.skipped, false);
  });

  test('詳細の引数（{ tag: … }）は、読まない。タグは、タイトルに書く', () => {
    const found = single(discover("test('t', { tag: '@AC-01' }, async () => {});"));
    assert.equal(found.title, 't');
    assert.deepEqual(found.tags, []);
    assert.equal(found.skipped, false);
  });

  test('本体のあとに、時間切れの数値を渡す古い書き方も、試験として数える', () => {
    const found = single(discover("it('t', () => {}, 5000);"));
    assert.equal(found.skipped, false);
  });

  test('Vitest は、本体のない試験・グループを、todo として動かさない（数えない）', () => {
    for (const source of [
      "it('t');",
      "describe('g');",
      "it('t', { timeout: 1000 });",
      "it('t', 5000);",
      "it('t', undefined);",
      "it('t', undefined, 5000);",
      "it('t', { timeout: 1000 }, undefined);",
      "describe('g', undefined);",
    ]) {
      assert.equal(single(discover(source)).skipped, true, source);
    }
  });

  test('宣言のない書き方（ほかの関数、フック、実行時の呼び出し）は、見つけない', () => {
    const NOT_DECLARATIONS = [
      "foo('x', () => {});",
      "obj.test('x', () => {});",
      "obj.it('x', () => {});",
      "obj.describe('x', () => {});",
      "test.step('x', async () => {});",
      "test.use({ locale: 'ja' });",
      'test.beforeEach(async () => {});',
      'test.afterAll(() => {});',
      'test.setTimeout(30_000);',
      'test.info();',
      'test.slow();',
      'beforeEach(() => {});',
      'afterEach(() => {});',
      'expect(1).toBe(1);',
      "test.describe.configure({ mode: 'serial' });",
      // Vitest の別名（suite）、Mocha の別名（specify）、計測（bench）は、このリポジトリで使わない
      "suite('x', () => {});",
      "specify('x', () => {});",
      "bench('x', () => {});",
      'test();',
      'it();',
      'describe();',
      'const x = test;',
      'test;',
    ];
    for (const source of NOT_DECLARATIONS) {
      assert.deepEqual(discover(source), [], source);
    }
  });

  test('文字列やコメントの中に書いた test(…) は、宣言ではない（構文木で読む）', () => {
    const found = discover(
      'const code = "test(\'文字列の中\', () => {})";',
      "// test('コメントの中', () => {});",
      "/* it('ブロックコメントの中', () => {}); */",
      "const template = `describe('テンプレートの中', () => {})`;",
      "test('本物', () => {});",
    );
    assert.deepEqual(outline(found), ['test:本物']);
  });

  test('関数・条件・繰り返しの中の宣言も、見つける', () => {
    const found = discover(
      'function register() {',
      "  test('関数の中', () => {});",
      '}',
      'if (process.platform === "darwin") {',
      "  test('条件の中', () => {});",
      '}',
      'for (const n of [1, 2]) {',
      "  test('繰り返しの中', () => {});",
      '}',
    );
    assert.deepEqual(outline(found), ['test:関数の中', 'test:条件の中', 'test:繰り返しの中']);
  });

  test('試験の本体の中の、実行時の呼び出しは、宣言ではない。外の試験は、数える', () => {
    const found = single(
      discover(
        "test('t', async ({ page, browserName }) => {",
        "  test.skip(browserName === 'webkit', 'WebKit は対象外');",
        "  test.skip(true, '理由');",
        "  test.skip(({ browserName: name }) => name === 'webkit', '理由');",
        '  test.skip();',
        '  test.skip(isCi);',
        "  test.fixme(isCi, '理由');",
        '  test.fixme();',
        '  test.fail();',
        "  test.fail(isCi, '理由');",
        '  test.slow();',
        "  await test.step('手順', async () => {});",
        '});',
      ),
    );
    assert.equal(found.title, 't');
    assert.equal(found.skipped, false);
  });
});

describe('タイトルが読めないもの', () => {
  const UNREADABLE = [
    'test(name, () => {});', // 変数
    'test(`a ${name}`, () => {});', // 式を含むテンプレート
    "test('a' + 'b', () => {});", // 連結
    'test(titles.first, () => {});', // 参照
    'test(title(), () => {});', // 呼び出し
    'test(String.raw`a`, () => {});', // タグつきテンプレート
    'test(1, () => {});', // 文字列でない値
  ];
  for (const source of UNREADABLE) {
    test(source, () => {
      const found = single(discover(source));
      assert.equal(found.kind, 'test');
      assert.equal(found.title, undefined);
      assert.equal(found.unreadableTitle, true);
      assert.deepEqual(found.tags, []);
      assert.equal(found.skipped, false);
    });
  }

  test('読めないタイトルのグループも、宣言として数える。中の試験も、見つける', () => {
    const found = discover('describe(name, () => {', "  it('中', () => {});", '});');
    assert.deepEqual(outline(found), ['describe:?', 'test:中']);
    assert.equal(nth(found, 0).unreadableTitle, true);
    assert.equal(nth(found, 1).unreadableTitle, false);
  });

  test('スキップの書き方でも、本体が関数なら、読めないタイトルの宣言（実行時の呼び出しと区別する）', () => {
    const found = single(discover('test.skip(name, async () => {});'));
    assert.equal(found.unreadableTitle, true);
    assert.equal(found.skipped, true);
  });

  test('本体が function 式でも、同じ（アロー関数と区別しない）', () => {
    const found = single(discover('test.skip(name, function () {});'));
    assert.equal(found.unreadableTitle, true);
    assert.equal(found.skipped, true);
  });

  test('実行時の呼び出しとみなすのは、test の skip・fixme・fail だけ。it と describe（と test.describe）は、宣言', () => {
    const DECLARATIONS = [
      'it.skip(title, handler);',
      'it.fixme(title, handler);',
      'it.fail(title, handler);',
      'it.concurrent.skip(title, handler);',
      'describe.skip(title, registerTests);',
      'describe.fixme(title, registerTests);',
      'test.describe.skip(title, registerTests);',
      'test.describe.fixme(title, registerTests);',
    ];
    for (const source of DECLARATIONS) {
      const found = single(discover(source));
      assert.equal(found.unreadableTitle, true, source);
      assert.equal(found.skipped, true, source);
    }
  });

  test('本体のない宣言は、タイトルが変数でも、宣言として数える（動かさない）。実行時の呼び出しになるのは skip・fixme・fail だけ', () => {
    const CALLEES = [
      'test.todo',
      'it.todo',
      'test.fails',
      'it.fails',
      'test.only',
      'it.only',
      'describe.only',
      'test.describe.only',
      'it.concurrent',
      'describe.sequential',
      'test.describe.serial',
      'test.describe.parallel',
    ];
    for (const callee of CALLEES) {
      const found = single(discover(`${callee}(title);`));
      assert.equal(found.unreadableTitle, true, callee);
      assert.equal(found.skipped, true, callee);
    }
  });

  test('each のあとの宣言も、タイトルが変数なら、読めない', () => {
    const found = single(discover('test.each(table)(name, () => {});'));
    assert.equal(found.unreadableTitle, true);
    assert.equal(found.title, undefined);
  });

  test('読めるタイトルは、読めないものではない。読めないタイトルには、文字列がない', () => {
    const readable = single(discover("test('t', () => {});"));
    assert.equal(readable.unreadableTitle, false);
    assert.equal(readable.title, 't');
    const unreadable = single(discover('test(t, () => {});'));
    assert.equal(unreadable.unreadableTitle, true);
    assert.equal(unreadable.title, undefined);
  });
});

describe('修飾（skip・only・serial など）', () => {
  // [呼び出し, 修飾（書いた順。describe は除く）, 種類]
  const NOT_RUN: readonly (readonly [string, readonly string[], 'test' | 'describe'])[] = [
    ['test.skip', ['skip'], 'test'],
    ['it.skip', ['skip'], 'test'],
    ['test.fixme', ['fixme'], 'test'],
    ['test.todo', ['todo'], 'test'],
    ['it.todo', ['todo'], 'test'],
    ['test.fail', ['fail'], 'test'],
    ['it.fails', ['fails'], 'test'],
    ['describe.skip', ['skip'], 'describe'],
    ['describe.todo', ['todo'], 'describe'],
    ['test.describe.skip', ['skip'], 'describe'],
    ['test.describe.fixme', ['fixme'], 'describe'],
    ['test.describe.serial.skip', ['serial', 'skip'], 'describe'],
    ['it.concurrent.skip', ['concurrent', 'skip'], 'test'],
  ];
  for (const [callee, modifiers, kind] of NOT_RUN) {
    test(`${callee} は、動かさない試験（skipped）`, () => {
      const found = single(discover(`${callee}('t', ${FN});`));
      assert.equal(found.kind, kind);
      assert.deepEqual(found.modifiers, modifiers);
      assert.equal(found.skipped, true);
      assert.equal(found.title, 't');
    });
  }

  const RUN: readonly (readonly [string, readonly string[], 'test' | 'describe'])[] = [
    ['test', [], 'test'],
    ['it', [], 'test'],
    ['describe', [], 'describe'],
    ['test.describe', [], 'describe'],
    ['test.only', ['only'], 'test'],
    ['it.only', ['only'], 'test'],
    ['describe.only', ['only'], 'describe'],
    ['test.describe.only', ['only'], 'describe'],
    ['it.concurrent', ['concurrent'], 'test'],
    ['it.sequential', ['sequential'], 'test'],
    ['describe.concurrent', ['concurrent'], 'describe'],
    ['describe.sequential', ['sequential'], 'describe'],
    ['test.describe.serial', ['serial'], 'describe'],
    ['test.describe.parallel', ['parallel'], 'describe'],
    ['test.describe.serial.only', ['serial', 'only'], 'describe'],
  ];
  for (const [callee, modifiers, kind] of RUN) {
    test(`${callee} は、動かす試験`, () => {
      const found = single(discover(`${callee}('t', ${FN});`));
      assert.equal(found.kind, kind);
      assert.deepEqual(found.modifiers, modifiers);
      assert.equal(found.skipped, false);
    });
  }

  test('skip の書き方でも、最初の引数が文字列なら、タイトルのある宣言（実行時の呼び出しは、文字列で始まらない）', () => {
    const found = single(discover("test.skip('t', handler);"));
    assert.equal(found.title, 't');
    assert.equal(found.skipped, true);
  });

  test('skip の書き方で、最初の引数がテンプレートでも、同じ（式を含むものは、タイトルが読めない）', () => {
    const plain = single(discover('test.skip(`t`, handler);'));
    assert.equal(plain.title, 't');
    assert.equal(plain.skipped, true);
    const substituted = single(discover('test.skip(`a ${name}`, handler);'));
    assert.equal(substituted.unreadableTitle, true);
    assert.equal(substituted.skipped, true);
  });

  test('スキップの呼び出しの、結果を呼ぶ形（it.skip(条件)(…)）の外側は、宣言ではない。内側は、本体のない宣言', () => {
    const found = single(discover("it.skip(cond)('t', () => {});"));
    assert.equal(found.title, undefined);
    assert.equal(found.unreadableTitle, true);
    assert.equal(found.skipped, true);
    assert.deepEqual(discover("test.skip(cond)('t', () => {});"), []);
  });

  describe('each・for・skipIf・runIf（呼び出しを2回重ねる書き方）', () => {
    // [書き方, 修飾, 種類, 動かさないか]
    const FACTORIES: readonly (readonly [
      string,
      readonly string[],
      'test' | 'describe',
      boolean,
    ])[] = [
      [`test.each([1, 2])('t %i', ${FN});`, ['each'], 'test', false],
      [`it.each([1, 2])('t %i', ${FN});`, ['each'], 'test', false],
      [`it.for([1, 2])('t %i', ${FN});`, ['for'], 'test', false],
      [`describe.each([1, 2])('t %i', ${FN});`, ['each'], 'describe', false],
      [`it.skip.each([1, 2])('t %i', ${FN});`, ['skip', 'each'], 'test', true],
      [`it.concurrent.each([1, 2])('t %i', ${FN});`, ['concurrent', 'each'], 'test', false],
      [`it.skipIf(cond)('t %i', ${FN});`, ['skipIf'], 'test', true],
      [`it.runIf(cond)('t %i', ${FN});`, ['runIf'], 'test', true],
      [`describe.skipIf(cond)('t %i', ${FN});`, ['skipIf'], 'describe', true],
      [`describe.runIf(cond)('t %i', ${FN});`, ['runIf'], 'describe', true],
      // 表を、タグつきテンプレートで渡す書き方
      [`it.each\`a | b\`('t %i', ${FN});`, ['each'], 'test', false],
      [`test.skip.each\`a | b\`('t %i', ${FN});`, ['skip', 'each'], 'test', true],
      // skipIf・runIf は、あとに修飾や each を続けられる
      [`test.runIf(cond).each([1, 2])('t %i', ${FN});`, ['runIf', 'each'], 'test', true],
      [`describe.runIf(cond).each([1, 2])('t %i', ${FN});`, ['runIf', 'each'], 'describe', true],
      [`it.skipIf(cond).each([1, 2])('t %i', ${FN});`, ['skipIf', 'each'], 'test', true],
      [`it.skipIf(cond).each\`a | b\`('t %i', ${FN});`, ['skipIf', 'each'], 'test', true],
      [`it.skipIf(cond).for([1, 2])('t %i', ${FN});`, ['skipIf', 'for'], 'test', true],
      [`it.skipIf(cond).concurrent('t %i', ${FN});`, ['skipIf', 'concurrent'], 'test', true],
      [`it.runIf(cond).only('t %i', ${FN});`, ['runIf', 'only'], 'test', true],
      [`it.runIf(a).skipIf(b)('t %i', ${FN});`, ['runIf', 'skipIf'], 'test', true],
      [
        `it.concurrent.runIf(a).each([1, 2])('t %i', ${FN});`,
        ['concurrent', 'runIf', 'each'],
        'test',
        true,
      ],
    ];
    for (const [source, modifiers, kind, skipped] of FACTORIES) {
      test(source, () => {
        const found = single(discover(source));
        assert.equal(found.title, 't %i');
        assert.equal(found.kind, kind);
        assert.deepEqual(found.modifiers, modifiers);
        assert.equal(found.skipped, skipped);
      });
    }

    test('表だけを作る呼び出し（test.each(表)）は、宣言ではない', () => {
      assert.deepEqual(discover('test.each([1, 2]);'), []);
      assert.deepEqual(discover('const run = it.skipIf(cond);'), []);
      assert.deepEqual(discover('const run = it.runIf(cond).each([1, 2]);'), []);
      assert.deepEqual(discover('const run = it.runIf(a).skipIf(b);'), []);
    });

    test('each(表)・for(表) のあとには、修飾も、条件も続けられない（Vitest・Playwright の書き方にない）', () => {
      assert.deepEqual(discover(`it.each([1, 2]).skip('t', ${FN});`), []);
      assert.deepEqual(discover(`it.each([1, 2]).skipIf(cond)('t', ${FN});`), []);
      assert.deepEqual(discover(`it.for([1, 2]).each([3])('t', ${FN});`), []);
    });

    test('skipIf・runIf の呼び出しに、ほかの名前の呼び出しをはさんだものは、宣言ではない', () => {
      assert.deepEqual(discover(`it.skipIf(cond).other(1)('t', ${FN});`), []);
      assert.deepEqual(discover(`obj.skipIf(cond)('t', ${FN});`), []);
      assert.deepEqual(discover(`obj.it.skipIf(cond).each([1])('t', ${FN});`), []);
    });

    test('each の本体の中に書いた宣言も、見つける', () => {
      const found = discover(`it.each([1, 2])('t %i', () => { it('内側', ${FN}); });`);
      assert.deepEqual(outline(found), ['test:t %i', 'test:内側']);
    });
  });

  describe('タイトルのないグループ（test.describe(() => { … })）', () => {
    test('グループとして数える。タイトルは無く、読めないタイトルでもない。中の試験も、見つける', () => {
      const found = discover("test.describe(() => { test('中', () => {}); });");
      assert.deepEqual(outline(found), ['describe:?', 'test:中']);
      assert.deepEqual(skippedByTitle(found), { '?': false, 中: false });
      assert.equal(nth(found, 0).unreadableTitle, false);
      assert.equal(nth(found, 0).title, undefined);
      assert.deepEqual(nth(found, 0).tags, []);
    });

    test('スキップにしたグループの中の試験は、動かさない', () => {
      const found = discover("test.describe.skip(() => { test('中', () => {}); });");
      assert.deepEqual(skippedByTitle(found), { '?': true, 中: true });
    });

    test('Vitest の describe(() => { … }) も同じ', () => {
      const found = discover("describe(() => { it('中', () => {}); });");
      assert.deepEqual(outline(found), ['describe:?', 'test:中']);
    });

    test('グループの本体が function 式でも、同じ（アロー関数と区別しない）', () => {
      const found = discover("describe(function () { it('中', () => {}); });");
      assert.deepEqual(outline(found), ['describe:?', 'test:中']);
      assert.equal(nth(found, 0).unreadableTitle, false);
    });

    test('試験（test）の最初の引数が関数のとき（test(() => {})）は、宣言ではない', () => {
      assert.deepEqual(discover('test(() => {});'), []);
    });
  });
});

describe('グループの修飾と印の引き継ぎ', () => {
  test('describe.runIf(条件).each(表) のグループも、中の試験に、動かさないことと印を引き継ぐ', () => {
    const found = discover(
      "describe.runIf(cond).each([1, 2])('G @quarantine', () => {",
      "  it('t @AC-01', () => {});",
      '});',
    );
    assert.deepEqual(outline(found), ['describe:G @quarantine', 'test:t @AC-01']);
    assert.equal(nth(found, 0).skipped, true);
    assert.equal(nth(found, 1).skipped, true);
    assert.deepEqual(nth(found, 1).markers, ['quarantine']);
  });

  test('スキップしたグループの、中のすべての試験（何段でも）は、動かさない。外と隣は、動かす', () => {
    const found = discover(
      "describe('A', () => {",
      "  describe.skip('B', () => {",
      "    it('b1', () => {});",
      "    describe('C', () => {",
      "      it('c1', () => {});",
      '    });',
      '  });',
      "  it('a1', () => {});",
      '});',
      "it('top', () => {});",
    );
    assert.deepEqual(skippedByTitle(found), {
      A: false,
      B: true,
      b1: true,
      C: true,
      c1: true,
      a1: false,
      top: false,
    });
  });

  test('動かさない試験は、あとに続く隣の試験に、影響しない', () => {
    const found = discover(
      "describe('G', () => {",
      "  it.skip('s', () => {});",
      "  it('next', () => {});",
      '});',
    );
    assert.deepEqual(skippedByTitle(found), { G: false, s: true, next: false });
  });

  test('skipIf・runIf・todo のグループも、中の試験を引き継ぎで動かさない', () => {
    for (const callee of ['describe.skipIf(cond)', 'describe.runIf(cond)', 'describe.todo']) {
      const found = discover(`${callee}('G', () => { it('t', () => {}); });`);
      assert.deepEqual(skippedByTitle(found), { G: true, t: true }, callee);
    }
  });

  test('グループの印（@spike・@env・@quarantine）は、中の試験に引き継ぐ。試験自身の印は、外に出ない', () => {
    const found = discover(
      "describe('G @quarantine', () => {",
      "  it('t1 @spike', () => {});",
      "  it('t2', () => {});",
      '});',
      "it('t3', () => {});",
    );
    const markers = Object.fromEntries(found.map((item) => [item.title ?? '?', item.markers]));
    assert.deepEqual(markers, {
      'G @quarantine': ['quarantine'],
      't1 @spike': ['quarantine', 'spike'],
      t2: ['quarantine'],
      t3: [],
    });
  });

  test('印は、入れ子の外から内へ、重ねて引き継ぐ。同じ印は、1つにまとめる', () => {
    const found = discover(
      "describe('A @env', () => {",
      "  describe('B @spike @env', () => {",
      "    it('t @spike', () => {});",
      '  });',
      '});',
    );
    assert.deepEqual(nth(found, found.length - 1).markers, ['env', 'spike']);
    assert.deepEqual(nth(found, 1).markers, ['env', 'spike']);
  });

  test('グループのタイトルの AC のタグは、中の試験に引き継がない（タイトルに書く、という決まり）', () => {
    const found = discover("describe('G @AC-01', () => {", "  it('t @AC-02', () => {});", '});');
    assert.deepEqual(nth(found, 0).tags, [{ kind: 'ac', id: 'AC-01' }]);
    assert.deepEqual(nth(found, 1).tags, [{ kind: 'ac', id: 'AC-02' }]);
  });

  test('形の違う印・AC タグ、ほかの語は、印として引き継がない', () => {
    const found = discover(
      "describe('G @Spike @AC-1 @smoke', () => {",
      "  it('t', () => {});",
      '});',
    );
    assert.deepEqual(nth(found, 1).markers, []);
  });

  test('読めないタイトルのグループは、印を引き継げない（読めないタイトルとして、別に出す）', () => {
    const found = discover('describe(name, () => {', "  it('t', () => {});", '});');
    assert.deepEqual(nth(found, 1).markers, []);
    assert.equal(nth(found, 0).unreadableTitle, true);
  });

  test('each のグループも、印とスキップを引き継ぐ', () => {
    const found = discover(
      "describe.skip.each([1])('G @quarantine', () => {",
      "  it('t', () => {});",
      '});',
    );
    assert.deepEqual(nth(found, 1).markers, ['quarantine']);
    assert.equal(nth(found, 1).skipped, true);
  });
});

describe('タグ', () => {
  test('タイトルのタグを、tags に読む（AC・印・形の違うもの・ほかの語。書いた順）', () => {
    const found = single(discover("test('@AC-01 @AC-02 通る @spike @AC-1 @smoke', () => {});"));
    assert.deepEqual(found.tags, [
      { kind: 'ac', id: 'AC-01' },
      { kind: 'ac', id: 'AC-02' },
      { kind: 'marker', name: 'spike' },
      { kind: 'bad-ac', text: '@AC-1' },
      { kind: 'other', text: '@smoke' },
    ]);
    assert.deepEqual(found.markers, ['spike']);
  });

  test('タグのない試験は、tags も markers も空', () => {
    const found = single(discover("test('タグなし', () => {});"));
    assert.deepEqual(found.tags, []);
    assert.deepEqual(found.markers, []);
  });

  test('本物のメールアドレスのような、@ を含むタイトルは、タグにしない', () => {
    const found = single(discover("test('user@example.com に送る', () => {});"));
    assert.deepEqual(found.tags, []);
  });
});

describe('行の番号', () => {
  test('宣言を書き始めた行（1から数える）。複数行にまたがる書き方は、呼び出しの先頭の行', () => {
    const found = discover(
      "test('one', () => {});", // 1
      '', // 2
      "describe('group', () => {", // 3
      "  it('two', () => {});", // 4
      '', // 5
      '  test(', // 6
      "    'three',", // 7
      '    () => {},', // 8
      '  );', // 9
      '});', // 10
    );
    assert.deepEqual(
      found.map((item) => item.line),
      [1, 3, 4, 6],
    );
  });

  test('前の行のコメントや空行は、数えない（宣言そのものの行）', () => {
    const found = discover('// 説明', '', '/** 説明 */', "test('t', () => {});");
    assert.equal(single(found).line, 4);
  });

  test('each のように、呼び出しを2回重ねる書き方は、1回目の呼び出しの行', () => {
    const found = discover('', 'test.each([1, 2])(', "  't %i',", '  () => {},', ');');
    assert.equal(single(found).line, 2);
  });

  test('改行が CRLF でも、行の番号は同じ', () => {
    const found = discoverTests(
      FILE,
      ["test('a', () => {});", '', "test('b', () => {});"].join('\r\n'),
    );
    assert.deepEqual(
      found.map((item) => item.line),
      [1, 3],
    );
  });

  test('行頭の空白（インデント）は、行の番号に影響しない', () => {
    const found = discover('\t\t', "\t  test('t', () => {});");
    assert.equal(single(found).line, 2);
  });
});

describe('ファイルの種類（拡張子で、構文の読み方を変える）', () => {
  test('.tsx は、JSX を含む本体も読める', () => {
    const found = discoverTests(
      'tests/unit/view.test.tsx',
      'it(\'t\', () => { const el = <div className="a">x</div>; render(el); });',
    );
    assert.deepEqual(outline(found), ['test:t']);
  });

  test('.jsx も、JSX を読める', () => {
    const found = discoverTests(
      'tests/ui/view.spec.jsx',
      "test('t', () => { const el = <div>x</div>; render(el); });",
    );
    assert.deepEqual(outline(found), ['test:t']);
  });

  test('.tsx・.jsx では、JSX の文字（<p>…</p> の中）に書いた test(…) は、宣言ではない', () => {
    const source = "const view = <p>test('文字', () => {})</p>;";
    assert.deepEqual(discoverTests('tests/unit/view.test.tsx', source), []);
    assert.deepEqual(discoverTests('tests/ui/view.spec.jsx', source), []);
  });

  test('.ts では、山括弧の型アサーション（<number>x）の後ろの宣言も、見つける（.tsx では、JSX の始まりになる）', () => {
    const found = discover('const n = <number>(<unknown>1);', "test('後ろ', () => {});");
    assert.deepEqual(outline(found), ['test:後ろ']);
  });

  for (const extension of ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs']) {
    test(`.${extension} も読める`, () => {
      const found = discoverTests(`tests/ui/a.spec.${extension}`, "test('t', () => {});");
      assert.deepEqual(outline(found), ['test:t']);
    });
  }

  test('.ts では、型の構文（as・satisfies・ジェネリクス）を読める', () => {
    const found = discover(
      'const table = [1, 2] as const;',
      "test('t', async ({ page }: { page: Page }) => {",
      '  const v = identity<number>(1) satisfies number;',
      '});',
    );
    assert.deepEqual(outline(found), ['test:t']);
  });

  test('空のファイル・コメントだけのファイルは、宣言なし', () => {
    assert.deepEqual(discoverTests(FILE, ''), []);
    assert.deepEqual(discoverTests(FILE, '// 何もない\n'), []);
  });

  test('構文に誤りのあるファイルでも、落ちない。誤りより前の宣言は、見つける', () => {
    const found = discover("test('前', () => {});", 'test(', "test('後', () => {});");
    assert.ok(found.some((item) => item.title === '前'));
  });
});

describe('見つけない書き方（あえてやらなかったこと。いまのリポジトリの書き方にない）', () => {
  test('添字での呼び出し（test["skip"](…)）は、見つけない', () => {
    assert.deepEqual(discover("test['skip']('t', () => {});"), []);
  });

  test('test.skip(名前, 名前) は、Playwright の実行時の呼び出し（条件, 理由）と、書き方が同じ。見つけない', () => {
    assert.deepEqual(discover('test.skip(isCi, reason);'), []);
    assert.deepEqual(discover('test.skip(title, handler);'), []);
  });

  test('別名での呼び出し（import { test as t }）は、見つけない', () => {
    assert.deepEqual(
      discover("import { test as t } from '@playwright/test';", "t('x', () => {});"),
      [],
    );
  });
});

describe('discoverRepositoryTests：リポジトリの試験のファイルを集める', () => {
  const roots: string[] = [];
  after(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  /** パス → 中身 の対応から、一時フォルダに、小さな偽のリポジトリを作る。 */
  function makeRepository(files: Record<string, string>): string {
    const root = mkdtempSync(join(tmpdir(), 'discover-tests-'));
    roots.push(root);
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    return root;
  }

  const ONE = "test('t', () => {});";

  test('置き場所ごとの層を付けて、パスの順に並べる。試験の宣言には、根からのパスを付ける', () => {
    const root = makeRepository({
      'tests/perf/i.spec.ts': ONE,
      'tests/package/h.spec.ts': ONE,
      'tests/e2e/g.spec.ts': ONE,
      'tests/engine/f.spec.ts': ONE,
      'tests/ui/e.vrt.spec.ts': ONE,
      'tests/ui/d.spec.ts': ONE,
      'tests/ui/a/z.spec.ts': ONE,
      'tests/ui/a-b.spec.ts': ONE,
      'tests/main/c.test.ts': ONE,
      'tests/unit/b.prop.test.ts': ONE,
      'tests/unit/a.test.ts': ONE,
    });
    const { files, misplaced } = discoverRepositoryTests(root);
    assert.deepEqual(
      files.map((file) => [file.file, file.layer]),
      [
        ['tests/e2e/g.spec.ts', 'E2E'],
        ['tests/engine/f.spec.ts', 'EC'],
        ['tests/main/c.test.ts', 'MT'],
        ['tests/package/h.spec.ts', 'PKG'],
        ['tests/perf/i.spec.ts', 'PERF'],
        // 文字コード順（'-' は '/' より前）。フォルダごとに並べると、a/z.spec.ts が先になる
        ['tests/ui/a-b.spec.ts', 'UI'],
        ['tests/ui/a/z.spec.ts', 'UI'],
        ['tests/ui/d.spec.ts', 'UI'],
        ['tests/ui/e.vrt.spec.ts', 'VRT'],
        ['tests/unit/a.test.ts', 'UT'],
        ['tests/unit/b.prop.test.ts', 'PT'],
      ],
    );
    assert.deepEqual(misplaced, []);
    for (const file of files) {
      assert.deepEqual(
        file.tests.map((item) => [item.file, item.title]),
        [[file.file, 't']],
      );
    }
  });

  test('読まない場所（scripts/、tests/fixtures/build/、tests/local-only/）は、集めない。置き場所の違いにも、しない', () => {
    const root = makeRepository({
      'tests/unit/a.test.ts': ONE,
      'tests/fixtures/build/zip.test.ts': ONE,
      'tests/local-only/book.spec.ts': ONE,
      'scripts/check.test.ts': ONE,
    });
    const { files, misplaced } = discoverRepositoryTests(root);
    assert.deepEqual(
      files.map((file) => file.file),
      ['tests/unit/a.test.ts'],
    );
    assert.deepEqual(misplaced, []);
  });

  test('記号リンク（ファイル・フォルダ・行き先のないもの）は、たどらない。集めない', () => {
    const root = makeRepository({
      'tests/unit/a.test.ts': ONE,
      'elsewhere/real.test.ts': ONE,
      'elsewhere/dir/inner.test.ts': ONE,
    });
    symlinkSync(join(root, 'elsewhere/real.test.ts'), join(root, 'tests/unit/link.test.ts'));
    symlinkSync(join(root, 'elsewhere/dir'), join(root, 'tests/unit/linked-dir'));
    symlinkSync(join(root, 'no-such-file'), join(root, 'tests/unit/dangling.test.ts'));
    const { files, misplaced } = discoverRepositoryTests(root);
    assert.deepEqual(
      files.map((file) => file.file),
      ['tests/unit/a.test.ts'],
    );
    assert.deepEqual(misplaced, []);
  });

  test('置き場所が決まっていない試験のファイルは、パスの順に、misplaced に出す。中は読まない', () => {
    const root = makeRepository({
      'tests/unit/ok.test.ts': ONE,
      'tests/unit/runner-does-not-run-this.spec.ts': ONE,
      'tests/misc/y.test.ts': ONE,
      'src/renderer/domain/x.test.ts': ONE,
    });
    const { files, misplaced } = discoverRepositoryTests(root);
    assert.deepEqual(
      files.map((file) => file.file),
      ['tests/unit/ok.test.ts'],
    );
    assert.deepEqual(misplaced, [
      'src/renderer/domain/x.test.ts',
      'tests/misc/y.test.ts',
      'tests/unit/runner-does-not-run-this.spec.ts',
    ]);
  });

  test('試験ではないファイル（補助・画像・設定）は、集めない。置き場所の違いにも、しない', () => {
    const root = makeRepository({
      'tests/ui/helpers.ts': "export const x = 1;\ntest('t', () => {});",
      'tests/ui/__screenshots__/a-light.png': 'png',
      'tests/fixtures/samples/book.epub': 'epub',
      'src/main/index.ts': ONE,
    });
    const { files, misplaced } = discoverRepositoryTests(root);
    assert.deepEqual(files, []);
    assert.deepEqual(misplaced, []);
  });

  test('node_modules と __screenshots__ の中は、歩かない', () => {
    const root = makeRepository({
      'tests/unit/node_modules/dep/x.test.ts': ONE,
      'src/node_modules/dep/y.test.ts': ONE,
      'tests/ui/__screenshots__/z.spec.ts': ONE,
      'tests/unit/a.test.ts': ONE,
    });
    const { files, misplaced } = discoverRepositoryTests(root);
    assert.deepEqual(
      files.map((file) => file.file),
      ['tests/unit/a.test.ts'],
    );
    assert.deepEqual(misplaced, []);
  });

  test('探すのは、tests/ と src/ だけ。ほかの場所（docs/、vendor/ など）の、試験の名前のファイルは、見ない', () => {
    const root = makeRepository({
      'docs/a.test.ts': ONE,
      'vendor/foliate-js/tests/b.test.ts': ONE,
      'a.test.ts': ONE,
    });
    assert.deepEqual(discoverRepositoryTests(root), { files: [], misplaced: [] });
  });

  test('宣言が1つもない試験のファイルも、層つきで一覧に載せる（宣言は空）', () => {
    const root = makeRepository({ 'tests/e2e/empty.spec.ts': '// まだ何もない\n' });
    const { files } = discoverRepositoryTests(root);
    assert.deepEqual(files, [{ file: 'tests/e2e/empty.spec.ts', layer: 'E2E', tests: [] }]);
  });

  test('tests/ も src/ も無いフォルダは、空の結果（落ちない）', () => {
    const root = makeRepository({ 'README.md': '# なし' });
    assert.deepEqual(discoverRepositoryTests(root), { files: [], misplaced: [] });
  });

  test('深い階層の試験も、見つける', () => {
    const root = makeRepository({ 'tests/ui/a/b/c/d.spec.ts': ONE });
    const { files } = discoverRepositoryTests(root);
    assert.deepEqual(
      files.map((file) => [file.file, file.layer]),
      [['tests/ui/a/b/c/d.spec.ts', 'UI']],
    );
  });

  test('本物のリポジトリを読める。パスと層は、classifyTestFile と合い、層は LAYERS のどれか', () => {
    const root = resolve(import.meta.dirname, '..');
    const { files, misplaced } = discoverRepositoryTests(root);
    assert.ok(files.length > 0, '試験のファイルが1つも見つからない');
    for (const file of files) {
      assert.deepEqual(
        classifyTestFile(file.file),
        { kind: 'layer', layer: file.layer },
        file.file,
      );
      assert.ok((LAYERS as readonly string[]).includes(file.layer), file.file);
      for (const item of file.tests) assert.equal(item.file, file.file);
    }
    for (const path of misplaced) {
      assert.deepEqual(classifyTestFile(path), { kind: 'misplaced' }, path);
    }
  });
});
