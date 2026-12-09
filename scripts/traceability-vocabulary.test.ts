import type { PlaywrightTestConfig } from '@playwright/test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as traceability from './check-traceability.ts';
import {
  classifyTestFile,
  CURRENT_STAGES,
  isCurrentStage,
  type Layer,
  LAYERS,
  MARKERS,
  NO_STAGE,
  parseTags,
  STAGES,
  type Tag,
  type TestFilePlace,
} from './traceability-vocabulary.ts';

// scripts/traceability-vocabulary.ts（試験のタグの書き方と、置き場所からの層の決め方。docs/05 §10）の試験。
// 実行：node --test "scripts/*.test.ts"（pnpm test:scripts）。
//
// 読むのは、タイトルの文字列と、ファイルの置き場所（パスの文字列）だけ。試験のファイルは開かない。
// ただし、置き場所の規則は、試験を動かす道具の設定（playwright.config.ts、vitest.config.ts）とテスト計画書§2の
// 表と、食い違うと、見つけた試験が、実際には動かない試験になる。そこだけは、本物の設定と文書を読んで確かめる。
//
// 次のことは、あえてやらなかった。
// - タグが指す AC が、要件定義書にあるかどうかは、ここでは確かめない。この部品は、書き方（形）だけを読む。
//   AC の有無を調べるには、要件定義書を読む必要があり、それは、タグの検査（M0-08b2）の仕事にした。
// - 配布物（PKG）と性能（PERF）の置き場所の、ファイル名の規則は、道具の設定と突き合わせない。どちらも、
//   試験を動かす設定がまだ無い（M3-18 で作る）。設定ができたら、ここに足す。

const planPath = fileURLToPath(new URL('../docs/05-test-plan.md', import.meta.url));

function ac(id: string): Tag {
  return { kind: 'ac', id };
}

describe('層・段階・印の一覧', () => {
  test('check-traceability.ts は、層と段階の一覧を、ここから再公開している（写しを持たない）', () => {
    assert.equal(traceability.LAYERS, LAYERS);
    assert.equal(traceability.STAGES, STAGES);
  });

  test('印は、spike（技術スパイク）、env（試験の実行環境の確認）、quarantine（不安定な試験を外す）の3つ', () => {
    assert.deepEqual([...MARKERS], ['spike', 'env', 'quarantine']);
  });

  test('「現在の段階」の値は、段階（R1・R2・R3）と、段階がまだ始まっていないことを表す「なし」', () => {
    assert.equal(NO_STAGE, 'なし');
    assert.deepEqual([...CURRENT_STAGES], ['R1', 'R2', 'R3', 'なし']);
  });

  test('isCurrentStage は、一覧の値だけを受ける（綴りの揺れや、前後の空白は、受けない）', () => {
    for (const value of CURRENT_STAGES) {
      assert.equal(isCurrentStage(value), true, value);
    }
    for (const value of [
      '',
      'r1',
      'R4',
      'R0',
      'R1・R2',
      'R1〜R3',
      ' R1',
      'なし ',
      'none',
      '無し',
    ]) {
      assert.equal(isCurrentStage(value), false, JSON.stringify(value));
    }
  });
});

describe('parseTags：タイトルから、タグを読む', () => {
  test('タグのないタイトルは、空', () => {
    assert.deepEqual(parseTags(''), []);
    assert.deepEqual(parseTags('通常終了後に同じ目印から再開する'), []);
  });

  test('@AC-NN（NN は2桁）は、AC のタグ', () => {
    assert.deepEqual(parseTags('@AC-13 通常終了後に同じ目印から再開する'), [ac('AC-13')]);
  });

  test('AC の番号の、存在は見ない（形だけ）。00 も、99 も、形は合っている', () => {
    assert.deepEqual(parseTags('@AC-00 @AC-99'), [ac('AC-00'), ac('AC-99')]);
  });

  test('タグは、書いた順に、重複も含めて、そのまま返す', () => {
    assert.deepEqual(parseTags('@AC-02 と @AC-01 と @AC-02'), [
      ac('AC-02'),
      ac('AC-01'),
      ac('AC-02'),
    ]);
  });

  test('タイトルの先頭・途中・末尾のどこにあっても読む', () => {
    assert.deepEqual(parseTags('@AC-01 前'), [ac('AC-01')]);
    assert.deepEqual(parseTags('前 @AC-01 後'), [ac('AC-01')]);
    assert.deepEqual(parseTags('後 @AC-01'), [ac('AC-01')]);
  });

  test('句読点・括弧・日本語の文字のすぐ後ろでも、タグはそこで終わる', () => {
    for (const title of [
      '@AC-01.',
      '@AC-01,',
      '@AC-01、',
      '(@AC-01)',
      '[@AC-01]',
      '@AC-01が通る',
    ]) {
      assert.deepEqual(parseTags(title), [ac('AC-01')], title);
    }
  });

  test('日本語の文字のすぐ後ろの @ も、タグ（日本語は、語の間に空白を置かない）', () => {
    assert.deepEqual(parseTags('再開は@AC-13を満たす'), [ac('AC-13')]);
  });

  test('英数字と下線のすぐ後ろの @ は、タグではない（メールアドレスのような文字列）', () => {
    assert.deepEqual(parseTags('foo@AC-01'), []);
    assert.deepEqual(parseTags('user@example.com'), []);
    assert.deepEqual(parseTags('a_@spike'), []);
    assert.deepEqual(parseTags('9@spike'), []);
  });

  test('@ の直後が英字でないものは、タグではない', () => {
    assert.deepEqual(parseTags('@ AC-01'), []);
    assert.deepEqual(parseTags('@1'), []);
    assert.deepEqual(parseTags('@-AC'), []);
    assert.deepEqual(parseTags('@'), []);
  });

  describe('形の違う AC タグ（AC の書き間違い）', () => {
    // [書いたタイトル, 返る text]。全角の数字は、語の文字ではないので、半角の部分（@AC-）までが語になる
    const BAD_AC: (readonly [string, string])[] = [
      ['@AC-1', '@AC-1'], // 桁が足りない
      ['@AC-001', '@AC-001'], // 桁が多い
      ['@AC-01x', '@AC-01x'], // 後ろに余分な文字
      ['@AC-ab', '@AC-ab'], // 数字でない（英字）
      ['@AC-0a', '@AC-0a'], // 数字と英字の混在
      ['@AC-a0', '@AC-a0'],
      ['@AC-__', '@AC-__'], // 下線（語の文字だが、数字ではない）
      ['@AC-', '@AC-'], // 番号がない
      ['@AC', '@AC'], // 番号がない
      ['@AC_01', '@AC_01'], // 区切りが違う
      ['@AC01', '@AC01'], // 区切りがない
      ['@ac-01', '@ac-01'], // 小文字
      ['@Ac-01', '@Ac-01'], // 大文字小文字の混在
      ['@ac', '@ac'], // 小文字で番号がない
      ['@AC-０１', '@AC-'], // 全角の数字
    ];
    for (const [written, text] of BAD_AC) {
      test(`${written} は、形の違う AC タグとして返す`, () => {
        assert.deepEqual(parseTags(`${written} 試験`), [{ kind: 'bad-ac', text }]);
      });
    }

    test('AC で始まる別の語（acme、account、actor）は、AC のタグの書き間違いではない', () => {
      assert.deepEqual(parseTags('@acme @account @actor @ACME'), [
        { kind: 'other', text: '@acme' },
        { kind: 'other', text: '@account' },
        { kind: 'other', text: '@actor' },
        { kind: 'other', text: '@ACME' },
      ]);
    });

    test('AC の番号を、語の途中に含むだけの語（@fooAC-01、@mac-os）は、AC のタグでも書き間違いでもない', () => {
      assert.deepEqual(parseTags('@fooAC-01 @mac-os'), [
        { kind: 'other', text: '@fooAC-01' },
        { kind: 'other', text: '@mac-os' },
      ]);
    });
  });

  describe('印（spike・env・quarantine）', () => {
    for (const name of MARKERS) {
      test(`@${name} は、印`, () => {
        assert.deepEqual(parseTags(`試験 @${name}`), [{ kind: 'marker', name }]);
      });
    }

    test('印の、大文字小文字の違いは、形の違う印として返す（黙って無視しない）', () => {
      assert.deepEqual(parseTags('@Spike @ENV @Quarantine'), [
        { kind: 'bad-marker', text: '@Spike' },
        { kind: 'bad-marker', text: '@ENV' },
        { kind: 'bad-marker', text: '@Quarantine' },
      ]);
    });

    test('印に似た別の語（spikes、environment、quarantined）は、別の語として返す', () => {
      assert.deepEqual(parseTags('@spikes @environment @quarantined @envs'), [
        { kind: 'other', text: '@spikes' },
        { kind: 'other', text: '@environment' },
        { kind: 'other', text: '@quarantined' },
        { kind: 'other', text: '@envs' },
      ]);
    });
  });

  test('ほかの語（@smoke など）は、読むが、検査しない（other として返す）', () => {
    assert.deepEqual(parseTags('@smoke @slow-test @a1_b @x'), [
      { kind: 'other', text: '@smoke' },
      { kind: 'other', text: '@slow-test' },
      { kind: 'other', text: '@a1_b' },
      { kind: 'other', text: '@x' },
    ]);
  });

  test('AC・印・ほかの語が混ざっていても、書いた順に読む', () => {
    assert.deepEqual(parseTags('@AC-01 @smoke @spike @AC-1 @Env'), [
      ac('AC-01'),
      { kind: 'other', text: '@smoke' },
      { kind: 'marker', name: 'spike' },
      { kind: 'bad-ac', text: '@AC-1' },
      { kind: 'bad-marker', text: '@Env' },
    ]);
  });

  test('同じ語を、2回呼んでも、同じ結果（正規表現の状態を持ち越さない）', () => {
    const title = '@AC-01 @spike';
    assert.deepEqual(parseTags(title), parseTags(title));
    assert.equal(parseTags(title).length, 2);
  });
});

describe('classifyTestFile：パスから、試験の層を決める', () => {
  function layer(value: Layer): TestFilePlace {
    return { kind: 'layer', layer: value };
  }

  // [パス, 層]。テスト計画書§2の置き場所と、試験を動かす道具の設定（下の describe で突き合わせる）に合わせる
  const LAYER_CASES: readonly (readonly [string, Layer])[] = [
    ['tests/unit/a.test.ts', 'UT'],
    ['tests/unit/deep/er/a.test.ts', 'UT'],
    ['tests/unit/a.prop.test.ts', 'PT'],
    ['tests/unit/deep/a.prop.test.ts', 'PT'],
    ['tests/main/a.test.ts', 'MT'],
    ['tests/main/deep/er/a.test.ts', 'MT'],
    ['tests/ui/a.spec.ts', 'UI'],
    ['tests/ui/deep/er/a.spec.ts', 'UI'],
    ['tests/ui/a.vrt.spec.ts', 'VRT'],
    ['tests/ui/deep/er/a.vrt.spec.ts', 'VRT'],
    ['tests/engine/a.spec.ts', 'EC'],
    ['tests/engine/deep/a.spec.ts', 'EC'],
    ['tests/e2e/a.spec.ts', 'E2E'],
    ['tests/e2e/deep/a.spec.ts', 'E2E'],
    ['tests/package/a.spec.ts', 'PKG'],
    ['tests/package/deep/a.spec.ts', 'PKG'],
    ['tests/perf/a.spec.ts', 'PERF'],
    ['tests/perf/deep/a.spec.ts', 'PERF'],
  ];

  for (const [path, expected] of LAYER_CASES) {
    test(`${path} は ${expected}`, () => {
      assert.deepEqual(classifyTestFile(path), layer(expected));
    });
  }

  test('LAYERS の層は、どれも、置き場所がある（一覧に層を足して、規則を足し忘れない）', () => {
    assert.deepEqual(new Set(LAYER_CASES.map(([, expected]) => expected)), new Set(LAYERS));
  });

  describe('Playwright の層（UI・EC・E2E）は、.spec のほかに .test も、js・mjs・cts・tsx も動かす', () => {
    for (const name of ['a.test.ts', 'a.spec.js', 'a.spec.mjs', 'a.spec.cts', 'a.spec.tsx']) {
      test(`tests/ui/${name} は UI`, () => {
        assert.deepEqual(classifyTestFile(`tests/ui/${name}`), layer('UI'));
      });
    }

    test('画像比較（VRT）にするのは、.vrt.spec.* の、.spec.ts だけ。.vrt.test.ts は、UI の試験として動く', () => {
      // playwright.config.ts：ui は testIgnore: '**/*.vrt.spec.ts'、vrt は testMatch: '**/*.vrt.spec.ts'
      assert.deepEqual(classifyTestFile('tests/ui/a.vrt.test.ts'), layer('UI'));
      assert.deepEqual(classifyTestFile('tests/ui/a.vrt.spec.js'), layer('UI'));
    });
  });

  describe('配布物（PKG）と性能（PERF）は、設定がまだ無いので、.test と .spec の、どちらも受ける', () => {
    for (const dir of ['package', 'perf']) {
      for (const name of ['a.test.ts', 'a.spec.ts']) {
        test(`tests/${dir}/${name}`, () => {
          assert.equal(classifyTestFile(`tests/${dir}/${name}`).kind, 'layer');
        });
      }
    }
  });

  describe('読まない場所（部品の試験と、手持ちの本の試験）', () => {
    const NOT_READ: readonly (readonly [string, TestFilePlace])[] = [
      ['scripts/a.test.ts', { kind: 'not-read', place: 'scripts' }],
      ['scripts/deep/er/a.test.ts', { kind: 'not-read', place: 'scripts' }],
      ['tests/fixtures/build/a.test.ts', { kind: 'not-read', place: 'fixtures-build' }],
      ['tests/fixtures/build/deep/a.test.ts', { kind: 'not-read', place: 'fixtures-build' }],
      ['tests/local-only/a.spec.ts', { kind: 'not-read', place: 'local-only' }],
      ['tests/local-only/deep/a.test.ts', { kind: 'not-read', place: 'local-only' }],
    ];
    for (const [path, expected] of NOT_READ) {
      test(path, () => {
        assert.deepEqual(classifyTestFile(path), expected);
      });
    }
  });

  describe('置き場所が決まっていない（読まない場所でも、層の置き場所でもない、試験のファイル）', () => {
    const MISPLACED = [
      'a.test.ts', // 根
      'tests/a.test.ts', // tests の直下
      'tests/misc/a.test.ts', // 知らないフォルダ
      'tests/Unit/a.test.ts', // 大文字小文字の違うフォルダ
      'tests/fixtures/a.test.ts', // fixtures の直下
      'tests/fixtures/samples/a.test.ts',
      'tests/fixtures/generated/a.test.ts',
      'tests/units/a.test.ts', // 前方一致では、層にしない
      'tests/mains/a.test.ts',
      'tests/ui-extra/a.spec.ts',
      'tests/engines/a.spec.ts',
      'tests/e2e-old/a.spec.ts',
      'tests/packages/a.spec.ts',
      'tests/performance/a.spec.ts',
      'tests/scripts/a.test.ts', // scripts/ は、根の直下だけ
      'scripts-old/a.test.ts', // 前方一致では、読まない場所にしない
      'tests/fixtures/buildx/a.test.ts',
      'tests/local-onlyx/a.spec.ts',
      'src/renderer/domain/a.test.ts', // 本体の隣に置いた試験は、どの道具も動かさない
      'src/main/a.spec.ts',
      'docs/a.test.ts',
      'tests/unit/a.spec.ts', // 単体試験の道具（Vitest）は、*.test.ts だけを動かす
      'tests/unit/a.test.tsx',
      'tests/unit/a.test.js',
      'tests/unit/a.test.mts',
      'tests/main/a.spec.ts',
      'tests/main/a.test.tsx',
    ];
    for (const path of MISPLACED) {
      test(path, () => {
        assert.deepEqual(classifyTestFile(path), { kind: 'misplaced' });
      });
    }
  });

  describe('試験のファイルではない', () => {
    const NOT_TEST = [
      'tests/ui/helpers.ts',
      'tests/ui/test.ts', // 名前が test なだけ
      'tests/ui/spec.ts',
      'tests/ui/a.test.json',
      'tests/ui/a.spec.ts.snap',
      'tests/ui/a.test.d.ts',
      'tests/ui/a.test.ts.bak',
      'tests/ui/atest.ts',
      'tests/ui/a.tests.ts',
      'tests/ui/__screenshots__/a-light.png',
      'tests/fixtures/generated/F-03.epub',
      'scripts/check-labels.ts',
      'package.json',
      '',
    ];
    for (const path of NOT_TEST) {
      test(JSON.stringify(path), () => {
        assert.deepEqual(classifyTestFile(path), { kind: 'not-test' });
      });
    }
  });
});

// ---------------------------------------------------------------------------------------------
// 道具の設定・設計書との突き合わせ
// ---------------------------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function withoutDotSlash(path: string): string {
  return path.replace(/^\.\//, '').replace(/\/$/, '');
}

describe('置き場所の規則は、試験を動かす道具の設定と、合っている', () => {
  test('Playwright：ui・vrt・engine・e2e の置き場所（testDir）と、画像比較の名前の規則（*.vrt.spec.ts）', async () => {
    const loaded: unknown = await import('../playwright.config.ts');
    assert.ok(isRecord(loaded) && isRecord(loaded.default));
    const config = loaded.default as PlaywrightTestConfig;
    const projects = new Map((config.projects ?? []).map((project) => [project.name, project]));

    const expected: readonly (readonly [string, Layer])[] = [
      ['ui', 'UI'],
      ['vrt', 'VRT'],
      ['engine', 'EC'],
      ['e2e', 'E2E'],
    ];
    for (const [name, layer] of expected) {
      const project = projects.get(name);
      assert.ok(project?.testDir, `Playwright の ${name} に testDir がない`);
      const dir = withoutDotSlash(project.testDir);
      const file = name === 'vrt' ? 'sample.vrt.spec.ts' : 'sample.spec.ts';
      assert.deepEqual(classifyTestFile(`${dir}/${file}`), { kind: 'layer', layer }, name);
    }
    assert.deepEqual(
      [...projects.keys()].sort(),
      ['e2e', 'engine', 'ui', 'vrt'],
      'プロジェクトの増減',
    );
    assert.equal(projects.get('vrt')?.testMatch, '**/*.vrt.spec.ts');
    assert.equal(projects.get('ui')?.testIgnore, '**/*.vrt.spec.ts');
  });

  test('Vitest：unit（UT・PT）と main（MT）は、それぞれの置き場所の *.test.ts だけを動かす', async () => {
    const loaded: unknown = await import('../vitest.config.ts');
    assert.ok(isRecord(loaded) && isRecord(loaded.default));
    const { test: testConfig } = loaded.default;
    assert.ok(isRecord(testConfig) && Array.isArray(testConfig.projects));
    const includes = new Map<string, unknown>();
    for (const project of testConfig.projects as unknown[]) {
      assert.ok(isRecord(project) && isRecord(project.test));
      const name = project.test.name;
      assert.ok(typeof name === 'string', 'Vitest のプロジェクトに名前がない');
      includes.set(name, project.test.include);
    }
    assert.deepEqual([...includes.keys()].sort(), ['main', 'unit'], 'プロジェクトの増減');
    assert.deepEqual(includes.get('unit'), ['tests/unit/**/*.test.ts']);
    assert.deepEqual(includes.get('main'), ['tests/main/**/*.test.ts']);
  });
});

describe('置き場所の規則は、テスト計画書§2の表（置き場所の列）と、合っている', () => {
  // 層ごとの行：[ID, 置き場所のセル]
  function planRows(): (readonly [string, string])[] {
    const lines = readFileSync(planPath, 'utf8').split('\n');
    const start = lines.findIndex((line) => line.startsWith('## 2. '));
    assert.notEqual(start, -1, 'テスト計画書に、見出し「## 2. 」がない');
    const rows: (readonly [string, string])[] = [];
    let inTable = false;
    for (const line of lines.slice(start + 1)) {
      if (!line.startsWith('|')) {
        if (inTable) break;
        continue;
      }
      inTable = true;
      const cells = line
        .split('|')
        .slice(1, -1)
        .map((cell) => cell.trim());
      rows.push([cells[1] ?? '', cells[3] ?? '']);
    }
    return rows.slice(2); // 見出しの行と、区切りの行を除く
  }

  function backticked(cell: string): string[] {
    return [...cell.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? '');
  }

  test('層の行の、置き場所のフォルダ（と、ファイル名の型）から作ったパスが、その層になる', () => {
    const rows = planRows();
    const ids = rows.map(([id]) => id);
    assert.deepEqual(
      [...ids].sort(),
      [...LAYERS, 'ST'].sort(),
      '表の層の ID が、LAYERS（と、部品の ST）と違う',
    );
    for (const [id, cell] of rows) {
      const tokens = backticked(cell);
      const dirs = tokens.filter((token) => token.endsWith('/'));
      const patterns = tokens.filter((token) => token.startsWith('*.'));
      if (id === 'ST') {
        // 部品の試験は、読まない場所
        assert.deepEqual(dirs, ['scripts/', 'tests/fixtures/build/']);
        for (const dir of dirs) {
          assert.equal(classifyTestFile(`${dir}sample.test.ts`).kind, 'not-read', dir);
        }
        continue;
      }
      assert.equal(dirs.length, 1, `${id} の置き場所のフォルダが1つでない：${cell}`);
      const dir = dirs[0] ?? '';
      const candidates =
        patterns.length > 0
          ? patterns.map((pattern) => `${dir}${pattern.replace('*', 'sample')}`)
          : [`${dir}sample.test.ts`, `${dir}sample.spec.ts`];
      assert.ok(
        candidates.some((path) => {
          const place = classifyTestFile(path);
          return place.kind === 'layer' && place.layer === id;
        }),
        `${id}：${candidates.join('、')} のどれも、${id} にならない`,
      );
    }
  });
});
