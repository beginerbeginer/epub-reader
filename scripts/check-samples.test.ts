import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkSamples, parseRecords, type Problem, RULES } from './check-samples.ts';

// scripts/check-samples.ts（IDPFサンプルの記録の検査。docs/05 §3.7）の試験。
// 実行：node --test "scripts/*.test.ts"（pnpm test:scripts）。
//
// 検査の規則ごとに、小さな偽の置き場（一時フォルダ）で、見つかることを確かめる。いまのリポジトリの
// 置き場が通ることは、最後の試験が確かめる。

const root = fileURLToPath(new URL('..', import.meta.url));
const SAMPLES = join(root, 'tests', 'fixtures', 'samples');

const temporaryFolders: string[] = [];
after(() => {
  for (const folder of temporaryFolders) {
    rmSync(folder, { recursive: true, force: true });
  }
});

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

const FILE = 'sample-a.epub';
const BYTES = Uint8Array.from([80, 75, 3, 4, 1, 2, 3, 4]);

const HEADER = '| ID | ファイル | バイト数 | SHA-256 | 用途 |';
const DELIMITER = '|---|---|---|---|---|';

/** 記録の表の1行（読み取り用に、ファイル名と SHA-256 は、バッククォートで囲む）。 */
function row(
  fields: Partial<{ id: string; file: string; bytes: string; sha: string; purpose: string }> = {},
): string {
  const {
    id = 'F-01',
    file = FILE,
    bytes = String(BYTES.length),
    sha = sha256(BYTES),
    purpose = '縦書きの確認',
  } = fields;
  return `| ${id} | \`${file}\` | ${bytes} | \`${sha}\` | ${purpose} |`;
}

/** 本の節（見出し、出典、権利）。 */
function section(id = 'F-01', title = 'サンプルA'): string[] {
  return [
    `## ${id} ${title}`,
    '',
    '### 出典',
    '',
    '- 配布先 https://example.com/a.epub',
    '',
    '### 権利',
    '',
    '- CC0',
    '',
  ];
}

function readme(rows: string[] = [row()], sections: string[][] = [section()]): string {
  return [
    '# 試験データ：IDPFサンプル',
    '',
    '## 置いた本',
    '',
    HEADER,
    DELIMITER,
    ...rows,
    '',
    ...sections.flat(),
  ].join('\n');
}

interface Layout {
  /** README.md の中身。undefined なら、README.md を置かない。 */
  readonly readme?: string | undefined;
  /** 置くファイル（置き場からの相対のパス → 中身） */
  readonly files?: Readonly<Record<string, Uint8Array>>;
}

function place(layout: Layout): string {
  const folder = mkdtempSync(join(tmpdir(), 'check-samples-'));
  temporaryFolders.push(folder);
  if (layout.readme !== undefined) {
    writeFileSync(join(folder, 'README.md'), layout.readme);
  }
  for (const [name, bytes] of Object.entries(layout.files ?? { [FILE]: BYTES })) {
    const target = join(folder, name);
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, bytes);
  }
  return folder;
}

const rulesOf = (problems: readonly Problem[]): string[] => problems.map((problem) => problem.rule);

describe('記録の表を読む（parseRecords）', () => {
  test('正しい表から、本の記録（ID・ファイル・バイト数・SHA-256）を読む', () => {
    const result = parseRecords(
      readme([row(), row({ id: 'F-02', file: 'sample-b.epub', bytes: '12', sha: 'a'.repeat(64) })]),
    );

    assert.deepEqual(result.problems, []);
    assert.deepEqual(result.records, [
      { id: 'F-01', file: FILE, bytes: BYTES.length, sha256: sha256(BYTES) },
      { id: 'F-02', file: 'sample-b.epub', bytes: 12, sha256: 'a'.repeat(64) },
    ]);
  });

  test('表の見出しの行がなければ、S-1', () => {
    const result = parseRecords('# 試験データ\n\n表はまだない\n');

    assert.deepEqual(rulesOf(result.problems), ['S-1']);
    assert.deepEqual(result.records, []);
  });

  test('見出しの列の名前が違う表は、記録の表と見なさず、S-1', () => {
    const wrongName = HEADER.replace('バイト数', '大きさ');
    const result = parseRecords([wrongName, DELIMITER, row(), ''].join('\n'));

    assert.deepEqual(rulesOf(result.problems), ['S-1']);
    assert.deepEqual(result.records, []);
  });

  test('見出しの行の次が区切りの行でなければ（記録の行、列の足りない区切り、空行）、S-1', () => {
    const next = [row(), '|---|---|', ''];
    for (const line of next) {
      const result = parseRecords(['# 試験データ', '', HEADER, line, row(), ''].join('\n'));

      assert.deepEqual(rulesOf(result.problems), ['S-1'], `次の行：${line}`);
      assert.deepEqual(result.records, [], `次の行：${line}`);
    }
  });

  test('セルの数が見出しと違えば、少なくても多くても S-1（その行は、記録に入れない）', () => {
    const fewer = `| F-01 | \`${FILE}\` | ${String(BYTES.length)} | \`${sha256(BYTES)}\` |`;
    const more = `${row({ id: 'F-03', file: 'sample-c.epub' })} 余分 |`;
    const result = parseRecords(readme([fewer, row({ id: 'F-02', file: 'sample-b.epub' }), more]));

    assert.deepEqual(rulesOf(result.problems), ['S-1', 'S-1']);
    assert.deepEqual(
      result.records.map((record) => record.id),
      ['F-02'],
    );
  });

  test('IDの形・ファイル名の形・バイト数の形・SHA-256の形が違えば、それぞれ S-1', () => {
    const cases: [string, string][] = [
      ['IDが F-数字2桁でない', row({ id: 'X-1' })],
      ['IDの前に余分な文字がある', row({ id: 'XF-01' })],
      ['IDの数字が1桁', row({ id: 'F-1' })],
      ['IDの数字が3桁', row({ id: 'F-001' })],
      ['ファイル名が .epub で終わらない', row({ file: 'sample-a.zip' })],
      ['ファイル名にパスの区切りがある', row({ file: 'sub/sample-a.epub' })],
      ['ファイル名が .. を含むパスを指す', row({ file: '../sample-a.epub' })],
      ['ファイル名が点から始まる', row({ file: '.sample-a.epub' })],
      ['バイト数が数字でない', row({ bytes: '8 bytes' })],
      ['バイト数が 0', row({ bytes: '0' })],
      ['バイト数に桁区切りがある', row({ bytes: '1,000' })],
      ['SHA-256 が 63 桁', row({ sha: 'a'.repeat(63) })],
      ['SHA-256 が 65 桁', row({ sha: 'a'.repeat(65) })],
      ['SHA-256 に大文字がある', row({ sha: 'A'.repeat(64) })],
      ['用途が空', row({ purpose: '' })],
    ];
    for (const [name, broken] of cases) {
      const result = parseRecords(readme([broken]));
      assert.deepEqual(rulesOf(result.problems), ['S-1'], name);
      assert.deepEqual(result.records, [], name);
    }
  });

  test('IDやファイル名が重なれば、S-1', () => {
    const sameId = parseRecords(readme([row(), row({ file: 'sample-b.epub' })], [section()]));
    assert.deepEqual(rulesOf(sameId.problems), ['S-1']);

    const sameFile = parseRecords(
      readme([row(), row({ id: 'F-02' })], [section(), section('F-02')]),
    );
    assert.deepEqual(rulesOf(sameFile.problems), ['S-1']);
  });

  test('表の次の行（空行など）で、表を終える。そのあとの | で始まる行は、記録に入れない', () => {
    const text = [
      HEADER,
      DELIMITER,
      row(),
      '',
      '| F-02 | `sample-b.epub` | 1 | `' + 'b'.repeat(64) + '` | 別の表 |',
      '',
    ].join('\n');
    const result = parseRecords(text);

    assert.deepEqual(
      result.records.map((record) => record.id),
      ['F-01'],
    );
  });
});

describe('置き場を検査する（checkSamples）', () => {
  test('記録と実物が合い、節も揃っていれば、問題なし', () => {
    assert.deepEqual(checkSamples(place({ readme: readme() })), []);
  });

  test('README.md がなければ、S-1', () => {
    assert.deepEqual(rulesOf(checkSamples(place({ readme: undefined }))), ['S-1']);
  });

  test('記録した本のファイルがなければ、S-2', () => {
    const problems = checkSamples(place({ readme: readme(), files: {} }));

    assert.deepEqual(rulesOf(problems), ['S-2']);
  });

  test('記録したファイルの名前で、フォルダが置いてあれば、S-2（ファイルがない）', () => {
    const folder = place({ readme: readme(), files: {} });
    mkdirSync(join(folder, FILE));

    assert.deepEqual(rulesOf(checkSamples(folder)), ['S-2']);
  });

  test('バイト数が違えば、S-3', () => {
    const problems = checkSamples(
      place({ readme: readme([row({ bytes: String(BYTES.length + 1) })]) }),
    );

    assert.deepEqual(rulesOf(problems), ['S-3']);
  });

  test('バイト数が同じで中身が1バイト違えば、S-4（S-3 は出ない）', () => {
    const changed = BYTES.slice();
    changed[BYTES.length - 1] = (changed[BYTES.length - 1] ?? 0) ^ 1;
    const problems = checkSamples(place({ readme: readme(), files: { [FILE]: changed } }));

    assert.deepEqual(rulesOf(problems), ['S-4']);
  });

  test('記録にない EPUB が置いてあれば、S-5（サブフォルダの中も、大文字の拡張子も見つける）', () => {
    const extra = Uint8Array.from([1]);
    const problems = checkSamples(
      place({
        readme: readme(),
        files: {
          [FILE]: BYTES,
          'unlisted.epub': extra,
          'sub/deep.epub': extra,
          'UPPER.EPUB': extra,
        },
      }),
    );

    assert.deepEqual(rulesOf(problems), ['S-5', 'S-5', 'S-5']);
  });

  test('EPUB でないファイル（README.md、.gitkeep など）は、S-5 にならない', () => {
    const problems = checkSamples(
      place({
        readme: readme(),
        files: { [FILE]: BYTES, '.gitkeep': new Uint8Array(0), 'notes.txt': Uint8Array.from([1]) },
      }),
    );

    assert.deepEqual(problems, []);
  });

  test('末尾の | がない行は、表の行と見なさず、表がそこで終わる（その本は、記録にない EPUB として S-5）', () => {
    const noClosingBar = row().slice(0, -1);
    const problems = checkSamples(place({ readme: readme([noClosingBar]) }));

    assert.deepEqual(rulesOf(problems), ['S-5']);
  });

  test('名前が .epub で終わるフォルダは、EPUB ではないので、S-5 にならない', () => {
    const folder = place({ readme: readme() });
    mkdirSync(join(folder, 'folder.epub'));

    assert.deepEqual(checkSamples(folder), []);
  });

  test('本の節（## <ID>）がなければ、S-6', () => {
    const problems = checkSamples(place({ readme: readme([row()], []) }));

    assert.deepEqual(rulesOf(problems), ['S-6']);
  });

  test('節に「出典」「権利」の小見出しがなければ、それぞれ S-6', () => {
    const noSource = ['## F-01 サンプルA', '', '### 権利', '', '- CC0', ''];
    const noRights = ['## F-01 サンプルA', '', '### 出典', '', '- 配布先', ''];
    assert.deepEqual(rulesOf(checkSamples(place({ readme: readme([row()], [noSource]) }))), [
      'S-6',
    ]);
    assert.deepEqual(rulesOf(checkSamples(place({ readme: readme([row()], [noRights]) }))), [
      'S-6',
    ]);
  });

  test('見出しが「## <ID>」で始まっても、ID の直後が空白（か行末）でなければ、その本の節と見なさず、S-6', () => {
    const glued = [
      '## F-01の補足',
      '',
      '### 出典',
      '',
      '- 配布先',
      '',
      '### 権利',
      '',
      '- CC0',
      '',
    ];

    assert.deepEqual(rulesOf(checkSamples(place({ readme: readme([row()], [glued]) }))), ['S-6']);
  });

  test('「出典」「権利」の語が、本文に書いてあるだけでは、小見出しと見なさず、それぞれ S-6', () => {
    const plain = ['## F-01 サンプルA', '', '出典：配布先', '権利：CC0', '#### 出典', ''];

    assert.deepEqual(rulesOf(checkSamples(place({ readme: readme([row()], [plain]) }))), [
      'S-6',
      'S-6',
    ]);
  });

  test('小見出しは、その本の節の中にあるものだけを数える（次の本の節の小見出しで、足りたことにしない）', () => {
    const first = ['## F-01 サンプルA', '', '本文だけ', ''];
    const second = section('F-02', 'サンプルB');
    const text = readme(
      [
        row(),
        row({ id: 'F-02', file: 'sample-b.epub', bytes: '1', sha: sha256(Uint8Array.from([7])) }),
      ],
      [first, second],
    );
    const problems = checkSamples(
      place({ readme: text, files: { [FILE]: BYTES, 'sample-b.epub': Uint8Array.from([7]) } }),
    );

    assert.deepEqual(rulesOf(problems), ['S-6', 'S-6']);
    assert.ok(problems.every((problem) => problem.message.includes('F-01')));
  });

  test('問題は、見つけたものをすべて返す（最初の1件で止めない）', () => {
    const problems = checkSamples(
      place({
        readme: readme([row({ sha: 'c'.repeat(64) })], []),
        files: { [FILE]: BYTES, 'unlisted.epub': BYTES },
      }),
    );

    assert.deepEqual(rulesOf(problems), ['S-4', 'S-5', 'S-6']);
  });

  test('問題は、本が違っても、規則の番号の順に返す', () => {
    const otherBytes = Uint8Array.from([9, 9]);
    const text = readme(
      [
        row({ sha: 'd'.repeat(64) }),
        row({ id: 'F-02', file: 'sample-b.epub', bytes: '2', sha: sha256(otherBytes) }),
      ],
      [section(), section('F-02')],
    );
    const problems = checkSamples(place({ readme: text, files: { [FILE]: BYTES } }));

    assert.deepEqual(rulesOf(problems), ['S-2', 'S-4']);
  });

  test('規則の番号は、S-1 から S-6 まで', () => {
    assert.deepEqual([...RULES], ['S-1', 'S-2', 'S-3', 'S-4', 'S-5', 'S-6']);
  });
});

describe('いまのリポジトリの置き場', () => {
  test('tests/fixtures/samples/ が、検査に通る', () => {
    assert.deepEqual(checkSamples(SAMPLES), []);
  });

  test('F-01（草枕）の記録が、公式の配布物で確かめた値と一致する', () => {
    // 取得したときに、公式のリリース（IDPF/epub3-samples 20230704）の配布物で確かめた値。記録（README.md）と
    // 実物が、あとから一緒に書き換わっても、気づけるように、ここにも置く。
    const OFFICIAL = {
      id: 'F-01',
      file: 'kusamakura-japanese-vertical-writing.epub',
      bytes: 17_940_673,
      sha256: '6d4d4ed5eda3f612e3263c54fa0f74ccfa87260f43e81bb58ea658636e52eeb7',
    };
    const parsed = parseRecords(readFileSync(join(SAMPLES, 'README.md'), 'utf8'));
    const record = parsed.records.find((entry) => entry.id === OFFICIAL.id);

    assert.deepEqual(record, OFFICIAL);
  });
});
