import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import {
  checkTestTags,
  type Problem,
  type Rule,
  RULES,
  type StagedAc,
  TAGGED_LAYERS,
} from './check-test-tags.ts';
import { type DiscoveredFile, type DiscoveredTest, discoverTests } from './discover-tests.ts';
import {
  type CurrentStage,
  LAYERS,
  type Layer,
  type Marker,
  parseTags,
} from './traceability-vocabulary.ts';

// scripts/check-test-tags.ts（試験のタグの検査。docs/05 §10）の試験。
// 実行：node --test "scripts/*.test.ts"（pnpm test:scripts）。
//
// 検査の部品は、見つけた試験の一覧（discover-tests.ts の結果）と、要件定義書の AC の番号を受けて、問題を返す
// だけの関数。ここでは、一覧を手で組み立てて、規則ごとに確かめる。最後の節だけは、本物の見つけ方（discoverTests）と
// 組み合わせて、実際の書き方で動くことを確かめる。いまのリポジトリが検査に通ることは、check-traceability.test.ts と、
// CI の `pnpm check:trace` が確かめる。

// ---------------------------------------------------------------------------------------------
// 見本づくり
// ---------------------------------------------------------------------------------------------

/** 層ごとの、試験のファイルの置き場所（テスト計画書§2・§10）。 */
const PATH_OF: Readonly<Record<Layer, string>> = {
  UT: 'tests/unit/a.test.ts',
  PT: 'tests/unit/a.prop.test.ts',
  MT: 'tests/main/a.test.ts',
  UI: 'tests/ui/a.spec.ts',
  VRT: 'tests/ui/a.vrt.spec.ts',
  EC: 'tests/engine/a.spec.ts',
  E2E: 'tests/e2e/a.spec.ts',
  PKG: 'tests/package/a.spec.ts',
  PERF: 'tests/perf/a.spec.ts',
};

// 設計書（テスト計画書§10 の TR-01）が、タグを求める層と書いたもの。実装の定数とは別に、ここに書く
const OUTER_LAYERS: readonly Layer[] = ['UI', 'VRT', 'EC', 'E2E', 'PKG', 'PERF'];
const INNER_LAYERS: readonly Layer[] = ['UT', 'PT', 'MT'];

const KNOWN_ACS = ['AC-01', 'AC-02', 'AC-13'];

interface Spec {
  /** 読めるタイトル。省略は「タイトル」。 */
  readonly title?: string;
  readonly kind?: 'test' | 'describe';
  readonly line?: number;
  /** タイトルが、文字列の定数でない。 */
  readonly unreadable?: boolean;
  /** タイトルのないグループ（describe(() => { … })）。 */
  readonly untitled?: boolean;
  /** 外側の describe から引き継いだ印。 */
  readonly inherited?: readonly Marker[];
  readonly skipped?: boolean;
}

/** 見つけた宣言1件。タグと印は、タイトルから、本物の読み方（parseTags）で作る。 */
function declaration(file: string, spec: Spec = {}): DiscoveredTest {
  const unreadable = spec.unreadable === true;
  const title = unreadable || spec.untitled === true ? undefined : (spec.title ?? 'タイトル');
  const tags = title === undefined ? [] : parseTags(title);
  const own = tags.flatMap((tag) => (tag.kind === 'marker' ? [tag.name] : []));
  return {
    file,
    line: spec.line ?? 1,
    kind: spec.kind ?? 'test',
    title,
    unreadableTitle: unreadable,
    modifiers: [],
    tags,
    markers: [...new Set([...(spec.inherited ?? []), ...own])],
    skipped: spec.skipped ?? false,
  };
}

function fileOf(layer: Layer, specs: readonly Spec[]): DiscoveredFile {
  const file = PATH_OF[layer];
  return { file, layer, tests: specs.map((spec) => declaration(file, spec)) };
}

interface Extra {
  readonly misplaced?: readonly string[];
  readonly known?: readonly string[];
  /** 対応表§4の AC の行（TR-03）。省略は、空（読めていない）。 */
  readonly acRows?: readonly StagedAc[];
  /** 現在の段階（TR-03）。省略は「なし」。 */
  readonly stage?: CurrentStage;
}

function check(files: readonly DiscoveredFile[], extra: Extra = {}) {
  return checkTestTags({
    files,
    misplaced: extra.misplaced ?? [],
    knownAcs: extra.known ?? KNOWN_ACS,
    acRows: extra.acRows ?? [],
    currentStage: extra.stage ?? 'なし',
  });
}

/** 1つの層に、宣言を1つ置いたときの問題。 */
function checkOne(layer: Layer, spec: Spec, extra: Extra = {}): readonly Problem[] {
  return check([fileOf(layer, [spec])], extra).problems;
}

function rulesOf(problems: readonly Problem[]): Rule[] {
  return problems.map((problem) => problem.rule);
}

/** 「場所：」の前の、場所だけ。 */
function placesOf(problems: readonly Problem[]): string[] {
  return problems.map((problem) => problem.message.split('：')[0] ?? '');
}

// ---------------------------------------------------------------------------------------------
// 規則の一覧と、設計書
// ---------------------------------------------------------------------------------------------

describe('規則の一覧は、設計書（テスト計画書§10）と合っている', () => {
  const doc = readFileSync(join(import.meta.dirname, '..', 'docs', '05-test-plan.md'), 'utf8');
  const section = doc.slice(doc.indexOf('## 10.'), doc.indexOf('## 11.'));

  test('規則は TR-01 から TR-05 まで', () => {
    assert.deepEqual(RULES, ['TR-01', 'TR-02', 'TR-03', 'TR-04', 'TR-05']);
  });

  test('§10 に、同じ規則が、同じ順に並ぶ', () => {
    const ids = [...section.matchAll(/^ {2}- (TR-\d{2}) /gm)].map((match) => match[1]);
    assert.deepEqual(ids, [...RULES]);
  });

  test('§10 の TR-03 は、数える試験と、数えない試験と、現在の段階と、--stage を説明している', () => {
    const bullet = /^ {2}- TR-03 .*$/m.exec(section)?.[0] ?? '';
    assert.notEqual(bullet, '', '§10 に、TR-03 の項がない');
    for (const word of [
      '現在の段階',
      '最も早い段階',
      '@AC-NN',
      '動かさない',
      '@quarantine',
      '@spike',
      '@env',
      '「なし」',
      '--stage',
    ]) {
      assert.ok(bullet.includes(word), `§10 の TR-03 に「${word}」がない`);
    }
  });

  test('タグを求める層は、§10 の TR-01 に書いた層と同じ', () => {
    assert.deepEqual([...TAGGED_LAYERS], OUTER_LAYERS);
    assert.equal(section.split(OUTER_LAYERS.join('・')).length - 1, 1);
  });

  test('タグを求めない層は、UT・PT・MT', () => {
    assert.deepEqual(
      LAYERS.filter((layer) => !TAGGED_LAYERS.includes(layer)),
      INNER_LAYERS,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// TR-01：ACタグのない試験
// ---------------------------------------------------------------------------------------------

describe('TR-01：ACタグのない試験', () => {
  for (const layer of OUTER_LAYERS) {
    test(`${layer}：タグのない test は、問題にする（場所は、ファイルと行）`, () => {
      const problems = checkOne(layer, { title: 'タグのない試験', line: 7 });
      assert.deepEqual(rulesOf(problems), ['TR-01']);
      assert.deepEqual(placesOf(problems), [`${PATH_OF[layer]}:7`]);
    });
  }

  for (const layer of INNER_LAYERS) {
    test(`${layer}：内部の部品の試験には、タグを求めない`, () => {
      assert.deepEqual(checkOne(layer, { title: 'タグのない試験' }), []);
    });
  }

  const SATISFIED_TITLES = [
    '取り込める @AC-01',
    '@AC-13 通常終了後に同じ目印から再開する',
    '足場の確認 @env',
    '技術スパイク @spike',
    '複数の AC を確かめる @AC-01 @AC-02',
    'AC と印 @AC-01 @env',
    '別の語があっても @smoke @AC-01',
    '末尾にも付けられる @AC-02',
  ];
  for (const title of SATISFIED_TITLES) {
    test(`AC のタグか、@spike か、@env があれば、問題にしない：${title}`, () => {
      assert.deepEqual(checkOne('E2E', { title }), []);
    });
  }

  const UNSATISFIED_TITLES = [
    'タグがない',
    '不安定な試験は、合否から外す @quarantine',
    '別の語だけ @smoke',
    'AC に見えて別の語 @ACME',
    'メールアドレス a@b.example はタグではない',
    '@ の前に語の文字がある a@AC-01 は、タグではない',
  ];
  for (const title of UNSATISFIED_TITLES) {
    test(`AC のタグも、@spike も、@env もなければ、問題にする：${title}`, () => {
      assert.deepEqual(rulesOf(checkOne('E2E', { title })), ['TR-01']);
    });
  }

  test('外側の describe から引き継いだ @env と @spike は、持つものとして数える', () => {
    assert.deepEqual(checkOne('UI', { inherited: ['env'] }), []);
    assert.deepEqual(checkOne('UI', { inherited: ['spike'] }), []);
    assert.deepEqual(checkOne('UI', { inherited: ['env', 'spike'] }), []);
  });

  test('引き継いだ @quarantine だけでは、満たさない', () => {
    assert.deepEqual(rulesOf(checkOne('UI', { inherited: ['quarantine'] })), ['TR-01']);
  });

  test('describe のタイトルの AC のタグは、中の試験に引き継がれない（中の試験は、問題になる）', () => {
    const file = fileOf('UI', [
      { kind: 'describe', title: 'グループ @AC-01', line: 1 },
      { title: '中の試験', line: 2 },
    ]);
    const problems = check([file]).problems;
    assert.deepEqual(rulesOf(problems), ['TR-01', 'TR-02']);
    assert.deepEqual(placesOf(problems), [`${PATH_OF.UI}:2`, `${PATH_OF.UI}:1`]);
  });

  test('動かさない試験（skip・todo・fixme など）も、動かす試験と同じに数える', () => {
    assert.deepEqual(rulesOf(checkOne('E2E', { skipped: true })), ['TR-01']);
    assert.deepEqual(checkOne('E2E', { skipped: true, title: '@AC-01 休み中' }), []);
  });

  test('describe 自身は、対象ではない（グループにタグを求めない）', () => {
    assert.deepEqual(checkOne('UI', { kind: 'describe', title: 'タグのないグループ' }), []);
  });

  test('タイトルが読めない test は、TR-04 だけを示す（タグが読めないので、TR-01 は見ない）', () => {
    assert.deepEqual(rulesOf(checkOne('E2E', { unreadable: true })), ['TR-04']);
  });

  test('形の違うタグのある test は、TR-02 だけを示す（綴りを直せば、一緒に直る）', () => {
    assert.deepEqual(rulesOf(checkOne('E2E', { title: '書き間違い @AC-1' })), ['TR-02']);
    assert.deepEqual(rulesOf(checkOne('E2E', { title: '書き間違い @Env' })), ['TR-02']);
  });

  test('形の違うタグがあっても、ほかに正しいタグがあれば、TR-02 だけを示す', () => {
    assert.deepEqual(rulesOf(checkOne('E2E', { title: '@AC-1 @AC-01' })), ['TR-02']);
    assert.deepEqual(rulesOf(checkOne('E2E', { title: '@Spike @env' })), ['TR-02']);
  });
});

// ---------------------------------------------------------------------------------------------
// TR-02：タグの形と中身
// ---------------------------------------------------------------------------------------------

describe('TR-02：タグの形と中身', () => {
  const BAD_AC_TAGS = ['@AC-1', '@AC-001', '@ac-01', '@AC-ab', '@AC', '@AC_01', '@Ac-01'];
  for (const tag of BAD_AC_TAGS) {
    test(`形の違う AC タグは、問題にする：${tag}`, () => {
      const problems = checkOne('UT', { title: `書き間違い ${tag}`, line: 4 });
      assert.deepEqual(rulesOf(problems), ['TR-02']);
      assert.deepEqual(placesOf(problems), [`${PATH_OF.UT}:4`]);
      assert.match(problems[0]?.message ?? '', new RegExp(`${tag} は、AC のタグの形`));
    });
  }

  for (const layer of LAYERS) {
    test(`${layer}：形の違う AC タグは、どの層でも、問題にする`, () => {
      assert.deepEqual(rulesOf(checkOne(layer, { title: '書き間違い @AC-1' })), ['TR-02']);
    });
  }

  test('describe のタイトルの形の違う AC タグも、問題にする', () => {
    const problems = checkOne('UT', { kind: 'describe', title: 'グループ @AC-1' });
    assert.deepEqual(rulesOf(problems), ['TR-02']);
    assert.match(problems[0]?.message ?? '', /グループ（describe）/);
  });

  const BAD_MARKERS: readonly (readonly [string, string])[] = [
    ['@Spike', '@spike'],
    ['@ENV', '@env'],
    ['@Quarantine', '@quarantine'],
  ];
  for (const [written, expected] of BAD_MARKERS) {
    test(`形の違う印は、問題にして、正しい綴りを示す：${written}`, () => {
      const problems = checkOne('UT', { title: `印の書き間違い ${written}` });
      assert.deepEqual(rulesOf(problems), ['TR-02']);
      assert.match(problems[0]?.message ?? '', new RegExp(`${written} は、印の綴りが違います`));
      assert.ok(problems[0]?.message.endsWith(`（${expected}）`), problems[0]?.message);
    });
  }

  test('describe のタイトルの形の違う印も、問題にする', () => {
    const problems = checkOne('UI', { kind: 'describe', title: 'グループ @Env' });
    assert.deepEqual(rulesOf(problems), ['TR-02']);
  });

  test('describe のタイトルの AC のタグは、中の試験に引き継がれないので、問題にする', () => {
    const problems = checkOne('UI', { kind: 'describe', title: 'グループ @AC-01', line: 3 });
    assert.deepEqual(rulesOf(problems), ['TR-02']);
    assert.deepEqual(placesOf(problems), [`${PATH_OF.UI}:3`]);
    assert.match(problems[0]?.message ?? '', /@AC-01 は、中の試験に引き継がれません/);
  });

  test('describe のタイトルの、要件定義書にない AC のタグは、引き継がれない問題だけを示す（重ねない）', () => {
    const problems = checkOne('UI', { kind: 'describe', title: 'グループ @AC-99' });
    assert.equal(problems.length, 1);
    assert.match(problems[0]?.message ?? '', /@AC-99 は、中の試験に引き継がれません/);
  });

  test('describe のタイトルの印は、問題にしない（中の試験に引き継ぐ）', () => {
    assert.deepEqual(checkOne('UI', { kind: 'describe', title: 'グループ @env' }), []);
  });

  for (const layer of LAYERS) {
    test(`${layer}：要件定義書にない AC を指すタグは、どの層でも、問題にする`, () => {
      const problems = checkOne(layer, { title: '存在しない AC @AC-99', line: 2 });
      assert.deepEqual(rulesOf(problems), ['TR-02']);
      assert.deepEqual(placesOf(problems), [`${PATH_OF[layer]}:2`]);
      assert.match(problems[0]?.message ?? '', /@AC-99 が指す AC が、要件定義書にありません/);
    });
  }

  test('要件定義書にある AC を指すタグは、問題にしない', () => {
    for (const id of KNOWN_ACS) {
      assert.deepEqual(checkOne('UT', { title: `ある AC @${id}` }), []);
    }
  });

  test('要件定義書にない AC のタグが2つあれば、タグの順に、2件示す', () => {
    const problems = checkOne('E2E', { title: '@AC-98 と @AC-01 と @AC-99' });
    assert.equal(problems.length, 2);
    assert.match(problems[0]?.message ?? '', /@AC-98 が指す AC/);
    assert.match(problems[1]?.message ?? '', /@AC-99 が指す AC/);
  });

  test('要件定義書にない AC のタグだけでも、AC のタグがあるので、TR-01 は示さない', () => {
    assert.deepEqual(rulesOf(checkOne('E2E', { title: '存在しない AC @AC-99' })), ['TR-02']);
  });

  test('AC の一覧が読めない（空）ときは、「要件定義書にない」を見ない。形の違うタグは、見る', () => {
    assert.deepEqual(checkOne('UT', { title: '@AC-99' }, { known: [] }), []);
    assert.deepEqual(rulesOf(checkOne('UT', { title: '@AC-1' }, { known: [] })), ['TR-02']);
    assert.deepEqual(
      rulesOf(checkOne('UT', { kind: 'describe', title: '@AC-01' }, { known: [] })),
      ['TR-02'],
    );
  });

  test('動かさない試験のタグも、同じに見る', () => {
    assert.deepEqual(rulesOf(checkOne('UT', { title: '@AC-99', skipped: true })), ['TR-02']);
  });

  test('タイトルが読めない宣言は、タグを見ない', () => {
    assert.deepEqual(rulesOf(checkOne('UT', { unreadable: true })), ['TR-04']);
  });

  test('1つのタイトルに、同じ問題が2つあれば、2件示す', () => {
    assert.equal(checkOne('UT', { title: '@AC-1 @AC-2' }).length, 2);
  });
});

// ---------------------------------------------------------------------------------------------
// TR-03：テストのない AC
// ---------------------------------------------------------------------------------------------

describe('TR-03：テストのない AC', () => {
  /** 対応表§4の AC の行（番号と、割り当てた段階）。書いた順が、問題を示す順。 */
  const ROWS: readonly StagedAc[] = [
    { id: 'AC-01', stages: ['R1'] },
    { id: 'AC-02', stages: ['R2'] },
    { id: 'AC-03', stages: ['R3'] },
    { id: 'AC-04', stages: ['R1', 'R2', 'R3'] },
    { id: 'AC-05', stages: ['R2', 'R3'] },
    // 段階が、早い順に並んでいなくても、最も早い段階（R1）から数える
    { id: 'AC-06', stages: ['R3', 'R1'] },
  ];
  const AC_01: readonly StagedAc[] = [{ id: 'AC-01', stages: ['R1'] }];
  /** 読めない試験か、形の違う AC タグがあるときに、問題の文の終わりに添える案内。 */
  const HINT =
    '。タイトルが読めない試験か、形の違う AC タグがあります。TR-04・TR-02 を、先に直してください';

  /** 要件定義書の AC の番号は、渡さない（TR-02 の「要件定義書にない」を、見ない）。 */
  function run(
    files: readonly DiscoveredFile[],
    stage: CurrentStage,
    acRows: readonly StagedAc[] = ROWS,
  ) {
    return check(files, { acRows, stage, known: [] });
  }

  /** TR-03 の問題の、最初の1件の文（ほかの規則の問題が、先に並んでいても、取り出す）。 */
  function untestedMessage(problems: readonly Problem[]): string {
    const found = problems.find((problem) => problem.rule === 'TR-03');
    assert.ok(found, 'TR-03 の問題がありません');
    return found.message;
  }

  /** 問題の文の、「（」の前。AC の番号。 */
  function acsOf(problems: readonly Problem[]): string[] {
    return problems.map((problem) => problem.message.split('（')[0] ?? '');
  }

  const DUE: readonly (readonly [CurrentStage, readonly string[]])[] = [
    ['なし', []],
    ['R1', ['AC-01', 'AC-04', 'AC-06']],
    ['R2', ['AC-01', 'AC-02', 'AC-04', 'AC-05', 'AC-06']],
    ['R3', ['AC-01', 'AC-02', 'AC-03', 'AC-04', 'AC-05', 'AC-06']],
  ];
  for (const [stage, expected] of DUE) {
    test(`現在の段階が ${stage}：割り当てた段階（複数あれば、最も早い段階）が、その段階までの AC を、検査する（${expected.join('・') || '検査する AC なし'}）`, () => {
      const problems = run([], stage).problems;
      assert.deepEqual(
        rulesOf(problems),
        expected.map(() => 'TR-03'),
      );
      assert.deepEqual(acsOf(problems), expected);
    });
  }

  test('現在の段階が「なし」なら、検査しない（試験が1つもなくても）。検査した AC の数は 0', () => {
    const result = run([], 'なし');
    assert.deepEqual(result.problems, []);
    assert.equal(result.dueAcCount, 0);
  });

  test('対応表の AC の行がなければ（読めていない）、検査しない', () => {
    assert.deepEqual(run([], 'R3', []), {
      problems: [],
      fileCount: 0,
      testCount: 0,
      dueAcCount: 0,
    });
  });

  test('段階が1つもない AC の行（stages が空）は、いつ検査するかが決まらないので、検査しない', () => {
    const rows: readonly StagedAc[] = [{ id: 'AC-01', stages: [] }];
    assert.deepEqual(run([], 'R3', rows), {
      problems: [],
      fileCount: 0,
      testCount: 0,
      dueAcCount: 0,
    });
  });

  test('問題の文の初めに、AC の番号と、その AC を検査し始める段階（書いた順ではなく、最も早い段階）を添える', () => {
    const heads = run([], 'R3').problems.map((problem) => problem.message.split('：')[0]);
    assert.deepEqual(heads, [
      'AC-01（R1 から）',
      'AC-02（R2 から）',
      'AC-03（R3 から）',
      'AC-04（R1 から）',
      'AC-05（R2 から）',
      'AC-06（R1 から）',
    ]);
  });

  test('検査した AC の数を返す。試験があって、問題がなくても、数える', () => {
    const files = [fileOf('E2E', [{ title: '@AC-01' }, { title: '@AC-04' }, { title: '@AC-06' }])];
    const result = run(files, 'R1');
    assert.deepEqual(result.problems, []);
    assert.equal(result.dueAcCount, 3);
    assert.equal(run([], 'R2').dueAcCount, 5);
    assert.equal(run([], 'R3').dueAcCount, 6);
  });

  for (const layer of LAYERS) {
    test(`${layer}：AC のタグがあって、動かしている試験は、どの層でも、数える`, () => {
      assert.deepEqual(
        run([fileOf(layer, [{ title: '確かめる @AC-01' }])], 'R1', AC_01).problems,
        [],
      );
    });
  }

  test('1つの試験に AC のタグが2つあれば、2つの AC に数える', () => {
    const rows: readonly StagedAc[] = [
      { id: 'AC-01', stages: ['R1'] },
      { id: 'AC-02', stages: ['R1'] },
    ];
    assert.deepEqual(run([fileOf('E2E', [{ title: '@AC-01 @AC-02' }])], 'R1', rows).problems, []);
  });

  test('ほかのファイル・ほかの層の試験も、数える', () => {
    const files = [
      fileOf('E2E', [{ title: '休み中 @AC-01', skipped: true }]),
      fileOf('UT', [{ title: '@AC-01' }]),
    ];
    assert.deepEqual(run(files, 'R1', AC_01).problems, []);
  });

  test('動かす試験が1つでもあれば、動かさない試験が、ほかにあっても、問題にしない', () => {
    const file = fileOf('E2E', [
      { title: '休み中 @AC-01', skipped: true },
      { title: '揺れる @AC-01 @quarantine' },
      { title: '動く @AC-01' },
    ]);
    assert.deepEqual(run([file], 'R1', AC_01).problems, []);
  });

  test('別の AC のタグでは、数えない', () => {
    const problems = run([fileOf('E2E', [{ title: '@AC-02' }])], 'R1', AC_01).problems;
    assert.deepEqual(acsOf(problems), ['AC-01']);
    assert.ok(!problems[0]?.message.includes('数えなかった試験'), problems[0]?.message);
  });

  test('describe のタイトルの AC のタグは、中の試験に引き継がれないので、数えない（TR-02 も示す）', () => {
    const file = fileOf('E2E', [
      { kind: 'describe', title: 'グループ @AC-01', line: 1 },
      { title: '@env 中の試験', line: 2 },
    ]);
    const { problems } = run([file], 'R1', AC_01);
    assert.deepEqual(rulesOf(problems), ['TR-02', 'TR-03']);
    assert.ok(!problems[1]?.message.includes('数えなかった試験'), problems[1]?.message);
  });

  const NOT_COUNTED: readonly (readonly [string, Spec, string])[] = [
    ['動かさない試験', { title: '休み中 @AC-01', skipped: true }, '動かさない'],
    ['@quarantine の試験', { title: '揺れる @AC-01 @quarantine' }, '@quarantine'],
    [
      '外側の describe の @quarantine',
      { title: '揺れる @AC-01', inherited: ['quarantine'] },
      '@quarantine',
    ],
    ['@spike の試験', { title: '技術スパイク @AC-01 @spike' }, '@spike'],
    ['外側の describe の @spike', { title: '技術スパイク @AC-01', inherited: ['spike'] }, '@spike'],
    ['@env の試験', { title: '足場 @AC-01 @env' }, '@env'],
    ['外側の describe の @env', { title: '足場 @AC-01', inherited: ['env'] }, '@env'],
  ];
  for (const [name, spec, reason] of NOT_COUNTED) {
    test(`数えない：${name}。数えなかった試験として、場所と理由（${reason}）を示す`, () => {
      const problems = run([fileOf('E2E', [{ ...spec, line: 4 }])], 'R1', AC_01).problems;
      assert.deepEqual(rulesOf(problems), ['TR-03']);
      assert.ok(
        problems[0]?.message.includes(`数えなかった試験：${PATH_OF.E2E}:4（${reason}）`),
        problems[0]?.message,
      );
    });
  }

  test('数えない理由が複数あれば、決まった順（動かさない・@quarantine・@spike・@env）に、「・」でつなぐ', () => {
    const file = fileOf('E2E', [
      { title: '@AC-01 @env @spike @quarantine', skipped: true, line: 2 },
    ]);
    const problems = run([file], 'R1', AC_01).problems;
    assert.ok(
      problems[0]?.message.includes(
        `数えなかった試験：${PATH_OF.E2E}:2（動かさない・@quarantine・@spike・@env）`,
      ),
      problems[0]?.message,
    );
  });

  test('数えなかった試験は、ファイルの順、書いた行の順に、「、」でつなぐ。その AC のタグを持つ試験だけを示す', () => {
    const files = [
      fileOf('UI', [
        { title: '@AC-01', skipped: true, line: 9 },
        { title: '@AC-02', skipped: true, line: 10 },
        { title: '@AC-01 @env', line: 3 },
      ]),
      fileOf('E2E', [{ title: '@AC-01 @quarantine', line: 5 }]),
    ];
    const problems = run(files, 'R1', AC_01).problems;
    assert.ok(
      problems[0]?.message.endsWith(
        `数えなかった試験：${PATH_OF.UI}:9（動かさない）、${PATH_OF.UI}:3（@env）、${PATH_OF.E2E}:5（@quarantine）`,
      ),
      problems[0]?.message,
    );
  });

  test('タイトルが読めない試験があれば、先に直すよう添える（その試験は、どの AC のタグも読めない）', () => {
    const { problems } = run([fileOf('UT', [{ unreadable: true }])], 'R1', AC_01);
    assert.ok(untestedMessage(problems).endsWith(HINT), untestedMessage(problems));
  });

  test('タイトルが読めないグループ（describe）があっても、先に直すよう添える（グループの印が、読めていない）', () => {
    const file = fileOf('UT', [{ kind: 'describe', unreadable: true }]);
    const { problems } = run([file], 'R1', AC_01);
    assert.ok(untestedMessage(problems).endsWith(HINT), untestedMessage(problems));
  });

  test('形の違う AC タグの試験があれば、先に直すよう添える', () => {
    const { problems } = run([fileOf('UT', [{ title: '@AC-1' }])], 'R1', AC_01);
    assert.ok(untestedMessage(problems).endsWith(HINT), untestedMessage(problems));
  });

  test('形の違う AC タグが、ほかのタグと並んでいても、先に直すよう添える', () => {
    const { problems } = run([fileOf('UT', [{ title: '@AC-1 @quarantine' }])], 'R1', AC_01);
    assert.ok(untestedMessage(problems).endsWith(HINT), untestedMessage(problems));
  });

  test('タグのない試験は、読めない試験でも、形の違う AC タグでもないので、添えない', () => {
    const { problems } = run([fileOf('UT', [{ title: 'タグのない試験' }])], 'R1', AC_01);
    assert.ok(!untestedMessage(problems).includes('先に直してください'), untestedMessage(problems));
  });

  test('読めない試験も、形の違う AC タグもなければ、添えない（形の違う印は、AC タグではない）', () => {
    const { problems } = run([fileOf('UT', [{ title: '@env' }, { title: '@Env' }])], 'R1', AC_01);
    assert.ok(!untestedMessage(problems).includes('先に直してください'), untestedMessage(problems));
  });

  test('試験のファイルがなくても、渡された AC の行だけで、検査する', () => {
    assert.deepEqual(acsOf(run([], 'R1', AC_01).problems), ['AC-01']);
  });
});

// ---------------------------------------------------------------------------------------------
// TR-04：読めない試験
// ---------------------------------------------------------------------------------------------

describe('TR-04：読めない試験', () => {
  for (const layer of LAYERS) {
    test(`${layer}：タイトルが文字列の定数でない test は、どの層でも、問題にする`, () => {
      const problems = checkOne(layer, { unreadable: true, line: 5 });
      assert.deepEqual(rulesOf(problems), ['TR-04']);
      assert.deepEqual(placesOf(problems), [`${PATH_OF[layer]}:5`]);
    });

    test(`${layer}：タイトルが文字列の定数でない describe も、問題にする`, () => {
      const problems = checkOne(layer, { kind: 'describe', unreadable: true });
      assert.deepEqual(rulesOf(problems), ['TR-04']);
    });
  }

  test('タイトルのないグループ（describe(() => { … })）は、問題にしない', () => {
    assert.deepEqual(checkOne('UI', { kind: 'describe', untitled: true }), []);
  });

  test('動かさない試験でも、読めなければ、問題にする', () => {
    assert.deepEqual(rulesOf(checkOne('UT', { unreadable: true, skipped: true })), ['TR-04']);
  });

  test('タイトルが読めれば、問題にしない', () => {
    assert.deepEqual(checkOne('UT', { title: '読める' }), []);
  });
});

// ---------------------------------------------------------------------------------------------
// TR-05：置き場所が決まっていない試験のファイル
// ---------------------------------------------------------------------------------------------

describe('TR-05：置き場所が決まっていない試験のファイル', () => {
  test('1つずつ、ファイルのパスを示して、問題にする（渡された順）', () => {
    const { problems } = check([], { misplaced: ['src/a.test.ts', 'tests/unit/b.spec.ts'] });
    assert.deepEqual(rulesOf(problems), ['TR-05', 'TR-05']);
    assert.deepEqual(placesOf(problems), ['src/a.test.ts', 'tests/unit/b.spec.ts']);
  });

  test('なければ、問題にしない', () => {
    assert.deepEqual(check([fileOf('UT', [{}])]).problems, []);
  });
});

// ---------------------------------------------------------------------------------------------
// 問題の並びと、数
// ---------------------------------------------------------------------------------------------

describe('問題の並びと、数', () => {
  const FILES = [
    fileOf('UI', [
      { title: 'タグがない', line: 3 },
      { title: '書き間違い @AC-1', line: 5 },
    ]),
    fileOf('E2E', [
      { title: 'タグがない', line: 2 },
      { unreadable: true, line: 4 },
      { title: '存在しない @AC-99', line: 6 },
    ]),
  ];

  test('規則の番号の順。同じ規則の中では、渡されたファイルの順、書いた行の順', () => {
    const { problems } = check(FILES, { misplaced: ['src/x.test.ts'] });
    assert.deepEqual(
      problems.map((problem) => [problem.rule, problem.message.split('：')[0]]),
      [
        ['TR-01', `${PATH_OF.UI}:3`],
        ['TR-01', `${PATH_OF.E2E}:2`],
        ['TR-02', `${PATH_OF.UI}:5`],
        ['TR-02', `${PATH_OF.E2E}:6`],
        ['TR-04', `${PATH_OF.E2E}:4`],
        ['TR-05', 'src/x.test.ts'],
      ],
    );
  });

  test('食い違いは、最初の1件で止めず、すべて示す', () => {
    assert.equal(check(FILES).problems.length, 5);
  });

  test('TR-03 は、TR-02 のあと、TR-04 の前に示す', () => {
    const { problems } = check(FILES, {
      misplaced: ['src/x.test.ts'],
      acRows: [{ id: 'AC-13', stages: ['R1'] }],
      stage: 'R1',
    });
    assert.deepEqual(rulesOf(problems), [
      'TR-01',
      'TR-01',
      'TR-02',
      'TR-02',
      'TR-03',
      'TR-04',
      'TR-05',
    ]);
  });

  test('試験のファイルの数と、試験（test）の数を返す。describe は、試験に数えない', () => {
    const files = [
      fileOf('UT', [{ kind: 'describe' }, {}, {}]),
      fileOf('UI', [{ title: '@env', skipped: true }, { unreadable: true }]),
    ];
    const result = check(files, { misplaced: ['src/x.test.ts'] });
    assert.equal(result.fileCount, 2);
    assert.equal(result.testCount, 4);
  });

  test('試験がなければ、問題も数も0', () => {
    assert.deepEqual(check([]), { problems: [], fileCount: 0, testCount: 0, dueAcCount: 0 });
  });
});

// ---------------------------------------------------------------------------------------------
// 問題の文の見本
// ---------------------------------------------------------------------------------------------

describe('問題の文の見本：直す人が読む文なので、文面も、決めておく', () => {
  const at = PATH_OF.UI;

  test('TR-01', () => {
    assert.deepEqual(checkOne('UI', { title: '取り込める', line: 12 }), [
      {
        rule: 'TR-01',
        message: `${at}:12：試験「取り込める」に、AC のタグも、@spike も、@env も、ありません（確かめる AC のタグ @AC-NN を付けてください。足場の試験なら @env、技術スパイクなら @spike）`,
      },
    ]);
  });

  test('TR-02：形の違う AC タグ（試験）', () => {
    assert.deepEqual(checkOne('UI', { title: '取り込める @AC-1', line: 3 }), [
      {
        rule: 'TR-02',
        message: `${at}:3：試験「取り込める @AC-1」の @AC-1 は、AC のタグの形（@AC-NN。NN は2桁の数字）ではありません`,
      },
    ]);
  });

  test('TR-02：形の違う AC タグ（describe）', () => {
    assert.deepEqual(checkOne('UI', { kind: 'describe', title: '一覧 @ac-01', line: 1 }), [
      {
        rule: 'TR-02',
        message: `${at}:1：グループ（describe）「一覧 @ac-01」の @ac-01 は、AC のタグの形（@AC-NN。NN は2桁の数字）ではありません`,
      },
    ]);
  });

  test('TR-02：形の違う印', () => {
    assert.deepEqual(checkOne('UI', { title: '足場 @Env', line: 8 }), [
      {
        rule: 'TR-02',
        message: `${at}:8：試験「足場 @Env」の @Env は、印の綴りが違います（@env）`,
      },
    ]);
  });

  test('TR-02：要件定義書にない AC', () => {
    assert.deepEqual(checkOne('UI', { title: '存在しない @AC-99', line: 9 }), [
      {
        rule: 'TR-02',
        message: `${at}:9：試験「存在しない @AC-99」の @AC-99 が指す AC が、要件定義書にありません`,
      },
    ]);
  });

  test('TR-02：describe のタイトルの AC のタグ', () => {
    assert.deepEqual(checkOne('UI', { kind: 'describe', title: '一覧 @AC-01', line: 2 }), [
      {
        rule: 'TR-02',
        message: `${at}:2：グループ（describe）「一覧 @AC-01」の @AC-01 は、中の試験に引き継がれません（AC のタグは、試験のタイトルに書いてください）`,
      },
    ]);
  });

  test('TR-03：試験が1つもない', () => {
    assert.deepEqual(
      check([], { acRows: [{ id: 'AC-13', stages: ['R1', 'R2'] }], stage: 'R2' }).problems,
      [
        {
          rule: 'TR-03',
          message:
            'AC-13（R1 から）：現在の段階 R2 までに割り当てた AC ですが、@AC-13 のタグがあって、動かしている試験が、1つもありません',
        },
      ],
    );
  });

  test('TR-03：数えなかった試験がある', () => {
    const files = [
      fileOf('E2E', [{ title: '休み中 @AC-13', skipped: true, line: 3 }]),
      fileOf('UT', [{ title: '揺れる @AC-13 @quarantine @env', line: 8 }]),
    ];
    assert.deepEqual(
      check(files, { acRows: [{ id: 'AC-13', stages: ['R1'] }], stage: 'R1' }).problems,
      [
        {
          rule: 'TR-03',
          message: `AC-13（R1 から）：現在の段階 R1 までに割り当てた AC ですが、@AC-13 のタグがあって、動かしている試験が、1つもありません。数えなかった試験：${PATH_OF.E2E}:3（動かさない）、${PATH_OF.UT}:8（@quarantine・@env）`,
        },
      ],
    );
  });

  test('TR-03：読めない試験か、形の違う AC タグがある', () => {
    const files = [fileOf('UT', [{ unreadable: true, line: 2 }])];
    const problems = check(files, {
      acRows: [{ id: 'AC-13', stages: ['R1'] }],
      stage: 'R1',
    }).problems.filter((problem) => problem.rule === 'TR-03');
    assert.deepEqual(problems, [
      {
        rule: 'TR-03',
        message:
          'AC-13（R1 から）：現在の段階 R1 までに割り当てた AC ですが、@AC-13 のタグがあって、動かしている試験が、1つもありません。タイトルが読めない試験か、形の違う AC タグがあります。TR-04・TR-02 を、先に直してください',
      },
    ]);
  });

  test('TR-03：数えなかった試験があり、かつ、読めない試験もある', () => {
    const files = [
      fileOf('UT', [
        { title: '休み中 @AC-13', skipped: true, line: 1 },
        { unreadable: true, line: 2 },
      ]),
    ];
    const problems = check(files, {
      acRows: [{ id: 'AC-13', stages: ['R1'] }],
      stage: 'R1',
    }).problems.filter((problem) => problem.rule === 'TR-03');
    assert.deepEqual(problems, [
      {
        rule: 'TR-03',
        message: `AC-13（R1 から）：現在の段階 R1 までに割り当てた AC ですが、@AC-13 のタグがあって、動かしている試験が、1つもありません。数えなかった試験：${PATH_OF.UT}:1（動かさない）。タイトルが読めない試験か、形の違う AC タグがあります。TR-04・TR-02 を、先に直してください`,
      },
    ]);
  });

  test('TR-04：試験', () => {
    assert.deepEqual(checkOne('UI', { unreadable: true, line: 4 }), [
      {
        rule: 'TR-04',
        message: `${at}:4：試験のタイトルが、文字列の定数ではありません（タグを読めません。文字列の定数で書いてください）`,
      },
    ]);
  });

  test('TR-04：describe', () => {
    assert.deepEqual(checkOne('UI', { kind: 'describe', unreadable: true, line: 6 }), [
      {
        rule: 'TR-04',
        message: `${at}:6：グループ（describe）のタイトルが、文字列の定数ではありません（タグを読めません。文字列の定数で書いてください）`,
      },
    ]);
  });

  test('TR-05', () => {
    assert.deepEqual(check([], { misplaced: ['tests/unit/b.spec.ts'] }).problems, [
      {
        rule: 'TR-05',
        message:
          'tests/unit/b.spec.ts：試験のファイルの名前ですが、どの試験の道具も動かさない場所にあります（tests/ の下の、層ごとの置き場所に置いてください。テスト計画書§2・§10）',
      },
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// 実際の書き方（本物の見つけ方と組み合わせる）
// ---------------------------------------------------------------------------------------------

describe('実際の試験の書き方（discoverTests と組み合わせる）', () => {
  function fromSource(layer: Layer, lines: readonly string[]): DiscoveredFile {
    const file = PATH_OF[layer];
    return { file, layer, tests: discoverTests(file, lines.join('\n')) };
  }

  test('describe の @env は、中の試験に引き継がれる', () => {
    const file = fromSource('UI', [
      "describe('足場 @env', () => {",
      "  test('a', () => {});",
      "  test('b', () => {});",
      '});',
    ]);
    assert.deepEqual(check([file]).problems, []);
  });

  test('describe の @AC は、問題になる。中の試験が、自分のタグを持っていれば、それだけ', () => {
    const file = fromSource('E2E', [
      "test.describe('一覧 @AC-01', () => {",
      "  test('取り込める @AC-01', () => {});",
      '});',
    ]);
    const { problems } = check([file]);
    assert.deepEqual(rulesOf(problems), ['TR-02']);
    assert.deepEqual(placesOf(problems), [`${PATH_OF.E2E}:1`]);
  });

  test('表をはさんだ書き方（test.each）の、タイトルのタグを読む', () => {
    const file = fromSource('UI', [
      'test.each([1, 2])(',
      "  '値 %s を取り込める @AC-01',",
      '  () => {},',
      ');',
    ]);
    assert.deepEqual(check([file]).problems, []);
  });

  test('タグのない skip も、行を示して、問題にする', () => {
    const file = fromSource('E2E', ['', "test.skip('あとで書く', () => {});"]);
    const { problems } = check([file]);
    assert.deepEqual(rulesOf(problems), ['TR-01']);
    assert.deepEqual(placesOf(problems), [`${PATH_OF.E2E}:2`]);
  });

  test('Playwright の実行時の skip（test.skip(条件, 理由)）は、宣言ではないので、問題にしない', () => {
    const file = fromSource('E2E', [
      "test('取り込める @AC-01', () => {",
      "  test.skip(process.platform === 'linux', 'macOS だけ');",
      '});',
    ]);
    assert.deepEqual(check([file]).problems, []);
  });

  test('テンプレートで組み立てたタイトルは、読めない試験として、TR-04 だけを示す', () => {
    const file = fromSource('UI', ['test(`${name} @AC-01`, () => {});']);
    assert.deepEqual(rulesOf(check([file]).problems), ['TR-04']);
  });

  test('書き間違いの AC タグは、TR-02 だけを示す', () => {
    const file = fromSource('UI', ["test('取り込める @AC-1', () => {});"]);
    assert.deepEqual(rulesOf(check([file]).problems), ['TR-02']);
  });

  test('UT の describe と it は、タグがなくてよい', () => {
    const file = fromSource('UT', [
      "describe('グループ', () => {",
      "  it('割れる', () => {});",
      '});',
    ]);
    assert.deepEqual(check([file]).problems, []);
  });

  test('test.skip・test.fixme の試験と、@quarantine のグループの中の試験は、AC を確かめる試験に数えない', () => {
    const file = fromSource('E2E', [
      "test.skip('休み中 @AC-01', () => {});",
      "test.fixme('直す @AC-02', () => {});",
      "test.describe('不安定 @quarantine', () => {",
      "  test('揺れる @AC-13', () => {});",
      '});',
    ]);
    const { problems } = check([file], {
      acRows: [
        { id: 'AC-01', stages: ['R1'] },
        { id: 'AC-02', stages: ['R1'] },
        { id: 'AC-13', stages: ['R1'] },
      ],
      stage: 'R1',
    });
    assert.deepEqual(rulesOf(problems), ['TR-03', 'TR-03', 'TR-03']);
    assert.match(problems[0]?.message ?? '', /tests\/e2e\/a\.spec\.ts:1（動かさない）/);
    assert.match(problems[1]?.message ?? '', /tests\/e2e\/a\.spec\.ts:2（動かさない）/);
    assert.match(problems[2]?.message ?? '', /tests\/e2e\/a\.spec\.ts:4（@quarantine）/);
  });

  test('本体のない宣言（it(タイトル)）は、動かさない試験なので、数えない', () => {
    const file = fromSource('UT', ["it('本体がない @AC-01');"]);
    const { problems } = check([file], { acRows: [{ id: 'AC-01', stages: ['R1'] }], stage: 'R1' });
    assert.deepEqual(rulesOf(problems), ['TR-03']);
    assert.match(problems[0]?.message ?? '', /tests\/unit\/a\.test\.ts:1（動かさない）/);
  });

  test('describe の中の動かす試験は、AC を確かめる試験に数える（表をはさんだ書き方も）', () => {
    const file = fromSource('E2E', [
      "test.describe('一覧', () => {",
      "  test('取り込める @AC-01', () => {});",
      '  test.each([1, 2])(',
      "    '値 %s を開ける @AC-02',",
      '    () => {},',
      '  );',
      '});',
    ]);
    const rows: readonly StagedAc[] = [
      { id: 'AC-01', stages: ['R1'] },
      { id: 'AC-02', stages: ['R1'] },
    ];
    assert.deepEqual(check([file], { acRows: rows, stage: 'R1' }).problems, []);
  });

  test('試験の数は、test と it の宣言の数（describe は数えない）', () => {
    const file = fromSource('UT', [
      "describe('グループ', () => {",
      "  it('a', () => {});",
      "  test('b', () => {});",
      "  test.todo('c');",
      '});',
    ]);
    assert.equal(check([file]).testCount, 3);
  });
});
