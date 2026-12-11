import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildControls, type ControlBook } from './controls.ts';
import { buildF03 } from './f03.ts';
import { buildF04 } from './f04.ts';
import { buildF05 } from './f05.ts';
import { buildF06 } from './f06.ts';
import { buildF09 } from './f09.ts';
import { buildF10 } from './f10.ts';
import { buildF11, type RejectBook } from './f11.ts';
import {
  buildAll,
  DEFAULT_OUTPUT_DIRECTORY,
  type FixtureBook,
  parseOptions,
  writeFixtures,
} from './main.ts';

// tests/fixtures/build/main.ts（合成EPUBの生成の入り口。docs/05 §3.2）の試験。
// 実行：node --test "tests/fixtures/build/*.test.ts"（pnpm test:scripts）。
//
// 書き出す先は、いつも作りたての一時フォルダ。リポジトリの tests/fixtures/generated/ には書かない。

const root = mkdtempSync(join(tmpdir(), 'fixtures-main-'));
after(() => {
  rmSync(root, { recursive: true, force: true });
});

let counter = 0;
/** 中身のない、新しいフォルダの場所（フォルダ自体は、まだ作らない）。 */
function freshDirectory(): string {
  counter += 1;
  return join(root, String(counter));
}

const mainPath = join(import.meta.dirname, 'main.ts');

const book = buildF03();
const sample: FixtureBook = { id: 'F-99', epub: Uint8Array.of(1, 2, 3), expected: { value: 'あ' } };
const brokenSample: ControlBook = {
  id: 'control-99',
  epub: Uint8Array.of(9, 8),
  defect: '壊した見本',
  expectedErrorId: 'PKG-999',
};
const rejectSample: RejectBook = {
  id: 'F-98',
  epub: Uint8Array.of(7, 6, 5),
  defect: '拒否する見本',
  expectedReason: 'NOT_EPUB',
};
const acceptedSample: RejectBook = {
  id: 'F-97',
  epub: Uint8Array.of(4),
  defect: '受理する見本',
  expectedReason: null,
};

const F11_IDS = buildF11().map((entry) => entry.id);
const FIXTURE_IDS = ['F-03', 'F-04', 'F-05', 'F-06', 'F-09', 'F-10'];
/** 出力先に並ぶファイル（本のEPUB、期待値、壊した本、F-11、一覧）の名前。 */
const ALL_FILES = [
  ...FIXTURE_IDS.flatMap((id) => [`${id}.epub`, `${id}.expected.json`]),
  'control-no-mimetype.epub',
  ...F11_IDS.map((id) => `${id}.epub`),
  'manifest.json',
];

describe('buildAll（生成する本の一覧）', () => {
  test('いまは F-03、F-04、F-05、F-06、F-09、F-10 の順。本の名前は重ならず、ファイル名にそのまま使える', () => {
    const books = buildAll();
    assert.deepEqual(
      books.map((entry) => entry.id),
      FIXTURE_IDS,
    );
    assert.equal(new Set(books.map((entry) => entry.id)).size, books.length);
    for (const entry of books) {
      assert.match(entry.id, /^[A-Za-z0-9][A-Za-z0-9-]*$/);
    }
  });
});

describe('writeFixtures（本ごとのEPUBと期待値、一覧を書く）', () => {
  test('<ID>.epub と <ID>.expected.json と manifest.json を書き、一覧を返す', () => {
    const directory = freshDirectory();
    const manifest = writeFixtures(directory, [sample], [], []);
    assert.deepEqual(manifest, {
      fixtures: [{ id: 'F-99', epub: 'F-99.epub', expected: 'F-99.expected.json' }],
      controls: [],
      rejects: [],
    });
    assert.deepEqual(readdirSync(directory).sort(), [
      'F-99.epub',
      'F-99.expected.json',
      'manifest.json',
    ]);
    assert.deepEqual([...readFileSync(join(directory, 'F-99.epub'))], [1, 2, 3]);
  });

  test('JSON は、2つの空白で字下げし、末尾を改行にする（日本語は、そのまま書く）', () => {
    const directory = freshDirectory();
    writeFixtures(directory, [sample], [brokenSample], [rejectSample, acceptedSample]);
    assert.equal(
      readFileSync(join(directory, 'F-99.expected.json'), 'utf8'),
      '{\n  "value": "あ"\n}\n',
    );
    assert.equal(
      readFileSync(join(directory, 'manifest.json'), 'utf8'),
      [
        '{',
        '  "fixtures": [',
        '    {',
        '      "id": "F-99",',
        '      "epub": "F-99.epub",',
        '      "expected": "F-99.expected.json"',
        '    }',
        '  ],',
        '  "controls": [',
        '    {',
        '      "id": "control-99",',
        '      "epub": "control-99.epub",',
        '      "defect": "壊した見本",',
        '      "expectedErrorId": "PKG-999"',
        '    }',
        '  ],',
        '  "rejects": [',
        '    {',
        '      "id": "F-98",',
        '      "epub": "F-98.epub",',
        '      "defect": "拒否する見本",',
        '      "expectedReason": "NOT_EPUB"',
        '    },',
        '    {',
        '      "id": "F-97",',
        '      "epub": "F-97.epub",',
        '      "defect": "受理する見本",',
        '      "expectedReason": null',
        '    }',
        '  ]',
        '}',
        '',
      ].join('\n'),
    );
  });

  test('本を渡さなければ、buildAll の本、buildControls の壊した本、buildF11 の拒否用の本を書く（各本のEPUBと期待値が、そのまま入る）', () => {
    const directory = freshDirectory();
    const manifest = writeFixtures(directory);
    assert.deepEqual(manifest, {
      fixtures: FIXTURE_IDS.map((id) => ({
        id,
        epub: `${id}.epub`,
        expected: `${id}.expected.json`,
      })),
      controls: buildControls().map(({ id, defect, expectedErrorId }) => ({
        id,
        epub: `${id}.epub`,
        defect,
        expectedErrorId,
      })),
      rejects: buildF11().map(({ id, defect, expectedReason }) => ({
        id,
        epub: `${id}.epub`,
        defect,
        expectedReason,
      })),
    });
    for (const control of buildControls()) {
      assert.ok(readFileSync(join(directory, `${control.id}.epub`)).equals(control.epub));
    }
    for (const reject of buildF11()) {
      assert.ok(readFileSync(join(directory, `${reject.id}.epub`)).equals(reject.epub), reject.id);
    }
    for (const built of [book, buildF04(), buildF05(), buildF06(), buildF09(), buildF10()]) {
      assert.ok(readFileSync(join(directory, `${built.id}.epub`)).equals(built.epub), built.id);
      assert.deepEqual(
        JSON.parse(readFileSync(join(directory, `${built.id}.expected.json`), 'utf8')),
        JSON.parse(JSON.stringify(built.expected)),
        built.id,
      );
    }
  });

  test('本が複数あれば、一覧は与えた順', () => {
    const directory = freshDirectory();
    const manifest = writeFixtures(
      directory,
      [
        { ...sample, id: 'F-02' },
        { ...sample, id: 'F-01' },
      ],
      [
        { ...brokenSample, id: 'control-b' },
        { ...brokenSample, id: 'control-a' },
      ],
      [
        { ...rejectSample, id: 'F-12' },
        { ...rejectSample, id: 'F-11' },
      ],
    );
    assert.deepEqual(
      manifest.fixtures.map((entry) => entry.id),
      ['F-02', 'F-01'],
    );
    assert.deepEqual(
      manifest.controls.map((entry) => entry.id),
      ['control-b', 'control-a'],
    );
    assert.deepEqual(
      manifest.rejects.map((entry) => entry.id),
      ['F-12', 'F-11'],
    );
  });

  test('出力先のフォルダがなければ、親ごと作る', () => {
    const directory = join(freshDirectory(), 'a', 'b');
    writeFixtures(directory, [sample], [], []);
    assert.ok(existsSync(join(directory, 'manifest.json')));
  });

  test('出力先にある、ほかのファイルは消さない。同じ名前のファイルは、上書きする', () => {
    const directory = freshDirectory();
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'keep.txt'), '残す');
    writeFileSync(join(directory, 'F-99.epub'), '古い');
    writeFixtures(directory, [sample], [], []);
    assert.equal(readFileSync(join(directory, 'keep.txt'), 'utf8'), '残す');
    assert.deepEqual([...readFileSync(join(directory, 'F-99.epub'))], [1, 2, 3]);
  });

  test('壊した本は、<ID>.epub だけを書く（期待値のJSONは書かない）。一覧の controls に、何を壊したか・想定するエラーのIDを載せる', () => {
    const directory = freshDirectory();
    const manifest = writeFixtures(directory, [], [brokenSample], []);
    assert.deepEqual(manifest, {
      fixtures: [],
      controls: [
        {
          id: 'control-99',
          epub: 'control-99.epub',
          defect: '壊した見本',
          expectedErrorId: 'PKG-999',
        },
      ],
      rejects: [],
    });
    assert.deepEqual(readdirSync(directory).sort(), ['control-99.epub', 'manifest.json']);
    assert.deepEqual([...readFileSync(join(directory, 'control-99.epub'))], [9, 8]);
  });

  test('拒否用の本（F-11）は、<ID>.epub だけを書く（期待値のJSONは書かない）。一覧の rejects に、意図した不正と、期待する判定（受理は null）を載せる', () => {
    const directory = freshDirectory();
    const manifest = writeFixtures(directory, [], [], [rejectSample, acceptedSample]);
    assert.deepEqual(manifest, {
      fixtures: [],
      controls: [],
      rejects: [
        { id: 'F-98', epub: 'F-98.epub', defect: '拒否する見本', expectedReason: 'NOT_EPUB' },
        { id: 'F-97', epub: 'F-97.epub', defect: '受理する見本', expectedReason: null },
      ],
    });
    assert.deepEqual(readdirSync(directory).sort(), ['F-97.epub', 'F-98.epub', 'manifest.json']);
    assert.deepEqual([...readFileSync(join(directory, 'F-98.epub'))], [7, 6, 5]);
    assert.deepEqual([...readFileSync(join(directory, 'F-97.epub'))], [4]);
  });

  test('壊した本の名前も、ファイル名として危ない・重なるなら、何も書かずに例外にする（正常本の名前とも、壊した本どうしとも）', () => {
    const cases: [string, readonly FixtureBook[], readonly ControlBook[], RegExp][] = [
      ['危ない名前', [sample], [{ ...brokenSample, id: '../x' }], /本の名前/],
      ['空の名前', [sample], [{ ...brokenSample, id: '' }], /本の名前/],
      ['正常本と重なる', [sample], [{ ...brokenSample, id: 'F-99' }], /重なって/],
      ['壊した本どうしで重なる', [], [brokenSample, brokenSample], /重なって/],
    ];
    for (const [label, books, controls, message] of cases) {
      const directory = freshDirectory();
      assert.throws(() => writeFixtures(directory, books, controls, []), message, label);
      assert.ok(!existsSync(directory), `${label}：何かを書いた`);
    }
  });

  test('拒否用の本の名前も、ファイル名として危ない・重なるなら、何も書かずに例外にする（正常本・壊した本・拒否用の本どうしの、どれとも）', () => {
    const cases: [string, readonly RejectBook[], RegExp][] = [
      ['危ない名前', [{ ...rejectSample, id: '../x' }], /本の名前/],
      ['空の名前', [{ ...rejectSample, id: '' }], /本の名前/],
      ['正常本と重なる', [{ ...rejectSample, id: 'F-99' }], /重なって/],
      ['壊した本と重なる', [{ ...rejectSample, id: 'control-99' }], /重なって/],
      ['拒否用の本どうしで重なる', [rejectSample, rejectSample], /重なって/],
    ];
    for (const [label, rejects, message] of cases) {
      const directory = freshDirectory();
      assert.throws(
        () => writeFixtures(directory, [sample], [brokenSample], rejects),
        message,
        label,
      );
      assert.ok(!existsSync(directory), `${label}：何かを書いた`);
    }
  });

  test('本の名前が、ファイル名として危ない（空、/ や .. を含む、空白など）なら、何も書かずに例外にする', () => {
    for (const id of ['', '../x', 'a/b', 'F 03', '.hidden', 'a\\b', '-x']) {
      const directory = freshDirectory();
      assert.throws(
        () => writeFixtures(directory, [sample, { ...sample, id }], [], []),
        /本の名前/,
        JSON.stringify(id),
      );
      assert.ok(
        !existsSync(join(directory, 'F-99.epub')),
        `${JSON.stringify(id)}：先の本を書いてしまった`,
      );
    }
  });

  test('本の名前が重なったら、何も書かずに例外にする（片方が、もう片方を上書きしてしまう）', () => {
    const directory = freshDirectory();
    assert.throws(() => writeFixtures(directory, [sample, sample], [], []), /重なって/);
    assert.ok(!existsSync(directory));
  });
});

describe('parseOptions（引数）', () => {
  test('引数なしなら、出力先は、既定の tests/fixtures/generated/', () => {
    assert.deepEqual(parseOptions([]), { outputDirectory: DEFAULT_OUTPUT_DIRECTORY });
    assert.equal(DEFAULT_OUTPUT_DIRECTORY, resolve(import.meta.dirname, '..', 'generated'));
    assert.ok(DEFAULT_OUTPUT_DIRECTORY.endsWith(join('tests', 'fixtures', 'generated')));
  });

  test('--out で、出力先を決める（相対の場所は、いまのフォルダからの場所として、絶対にする）', () => {
    assert.deepEqual(parseOptions(['--out', 'x/y']), { outputDirectory: resolve('x/y') });
    assert.deepEqual(parseOptions(['--out', '/tmp/z']), { outputDirectory: resolve('/tmp/z') });
  });

  test('知らない引数、値のない --out、余分な位置引数は、例外にする（黙って既定の場所へ書かない）', () => {
    assert.throws(() => parseOptions(['--unknown']));
    assert.throws(() => parseOptions(['--out']));
    assert.throws(() => parseOptions(['extra']), /引数/);
    assert.throws(() => parseOptions(['--out', 'a', 'extra']), /引数/);
  });
});

describe('コマンドとして動かす（node tests/fixtures/build/main.ts）', () => {
  function run(args: string[], options: { cwd?: string; env?: Record<string, string> } = {}) {
    return spawnSync(process.execPath, [mainPath, ...args], {
      cwd: options.cwd ?? root,
      env: { ...process.env, ...options.env },
      encoding: 'utf8',
    });
  }

  test('--out の場所に、本と一覧のファイルを書き、終了コードは 0。何を書いたかを標準出力に出す', () => {
    const directory = freshDirectory();
    const result = run(['--out', directory]);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readdirSync(directory).sort(), [...ALL_FILES].sort());
    assert.deepEqual(result.stdout.split('\n'), [
      `18 冊を書きました：${directory}`,
      '  F-03：F-03.epub、F-03.expected.json',
      '  F-04：F-04.epub、F-04.expected.json',
      '  F-05：F-05.epub、F-05.expected.json',
      '  F-06：F-06.epub、F-06.expected.json',
      '  F-09：F-09.epub、F-09.expected.json',
      '  F-10：F-10.epub、F-10.expected.json',
      '  control-no-mimetype（壊した本。mimetype の項目がない）：control-no-mimetype.epub',
      ...buildF11().map(
        ({ id, defect, expectedReason }) =>
          `  ${id}（F-11 の本。${defect}。判定：${expectedReason ?? '受理'}）：${id}.epub`,
      ),
      '',
    ]);
  });

  test('引数が不正なら、何も書かず、理由を標準エラーに出して、終了コードは 1', () => {
    const directory = freshDirectory();
    const result = run(['--out', directory, 'extra']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /エラー：/);
    assert.ok(!existsSync(directory));
  });

  test('いつ・どこで・どの設定で動かしても、同じバイト列になる（時刻、タイムゾーン、ロケール、いまのフォルダ、出力先）', async () => {
    const first = freshDirectory();
    const second = freshDirectory();
    const cwd = join(root, 'cwd');
    mkdirSync(cwd, { recursive: true });

    const one = run(['--out', first], { env: { TZ: 'Pacific/Kiritimati', LC_ALL: 'C' } });
    assert.equal(one.status, 0, one.stderr);
    // ZIP の日時の細かさは 2 秒。時刻が入り込んでいれば、2 回目は、ここで必ず違う値になる
    await sleep(2200);
    const two = run(['--out', second], {
      cwd,
      env: { TZ: 'Pacific/Pago_Pago', LC_ALL: 'ja_JP.UTF-8' },
    });
    assert.equal(two.status, 0, two.stderr);

    for (const name of ALL_FILES) {
      assert.ok(
        readFileSync(join(first, name)).equals(readFileSync(join(second, name))),
        `${name} が、動かし方で変わった`,
      );
    }
  });
});
