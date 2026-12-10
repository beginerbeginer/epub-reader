import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// IDPFサンプルの記録の検査（docs/05 §3.7）：tests/fixtures/samples/ に置いた EPUB が、README.md に書いた
// 記録（バイト数と SHA-256）のとおりか、記録にない EPUB が混ざっていないか、本ごとに出典と権利が書いてあるか
// を見る。規則は S-1 から S-6。試験は scripts/check-samples.test.ts で、`pnpm test:scripts` が動かす
// （CI の Linux ジョブ）。専用のコマンドは足さない。いまのリポジトリの置き場も、その試験の中で検査する。
//
// 読むのは、README.md の記録の表と、「## <ID> …」の節の中の「### 出典」「### 権利」の小見出しだけ。
// 問題は、規則の番号の順に、すべて返す。
//
// 次のことは、あえてやらなかった。
// - 公式の配布先から取り直して、照合しない。通信と、配布先の都合に、試験が左右される。照合するのは、
//   手元の写しと、README.md の記録の一致だけ。公式の配布物と同じものかは、取得したときに人が確かめ、その
//   値を記録に書いた（docs/05 §3.7。試験にも、取得時の値を1つ置く）。
// - EPUB の中身（音声や画像）は、開かない。置いた写しに手を加えていないことは、SHA-256 の一致で足りる。
// - 出典や権利の文章の中身は、見ない。機械で決まらない。小見出しがあることだけを見て、中身はレビューで見る。
// - Markdown を、パーサで読まない。表は、「| 」で始まる行をセルに分け、見出しの行と区切りの行で始まる
//   最初の表だけを読む。節は、行頭の `## ` と `### ` の行だけで見つける。コードブロックの中に書いた見出しも
//   拾うが、この README は、コードブロックを使わない。依存を足すほうが重い。
// - 置き場のサブフォルダの中の EPUB を、記録できる場所とは認めない。記録の表のファイル名は、置き場の直下の
//   名前だけ（パスの区切りを許さない）。サブフォルダの EPUB は、記録にない EPUB（S-5）として見つかる。
// - 問題を、最初の1件で止めない。直す人が、何度も動かさずに済むように、すべて示す。自動で直さない。
//   記録と実物のどちらが正しいかは、人が決める。

export const RULES = ['S-1', 'S-2', 'S-3', 'S-4', 'S-5', 'S-6'] as const;
export type Rule = (typeof RULES)[number];

export interface Problem {
  readonly rule: Rule;
  readonly message: string;
}

export interface SampleRecord {
  readonly id: string;
  readonly file: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface ParsedRecords {
  readonly records: readonly SampleRecord[];
  /** 表の書き方の問題（S-1）。 */
  readonly problems: readonly Problem[];
}

/** 記録の表の見出しの行のセル。 */
const HEADER = ['ID', 'ファイル', 'バイト数', 'SHA-256', '用途'] as const;

const ID_PATTERN = /^F-\d{2}$/;
/** 置き場の直下のファイル名。パスの区切りと、先頭の点を許さない。 */
const FILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*\.epub$/;
const BYTES_PATTERN = /^[1-9]\d*$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const DELIMITER_CELL = /^:?-+:?$/;

/** 本の節にある小見出し（`### ` のあと）。 */
const REQUIRED_SUBHEADINGS = ['出典', '権利'] as const;

/** 表の行をセルに分ける。表の行（先頭が `|`）でなければ、空の配列。セルの中に | を書くと、数がずれる。 */
function cells(line: string): string[] {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|') || trimmed.length < 2) {
    return [];
  }
  return trimmed
    .slice(1, -1)
    .split('|')
    .map((cell) => cell.trim());
}

/** セルを囲むバッククォートを外す。 */
function unquote(cell: string): string {
  const match = /^`([^`]*)`$/.exec(cell);
  return match?.[1] ?? cell;
}

function problem(rule: Rule, message: string): Problem {
  return { rule, message };
}

/** README.md の記録の表を読む。書き方に問題のある行は、記録に入れずに、S-1 で返す。 */
export function parseRecords(readme: string): ParsedRecords {
  const lines = readme.split(/\r?\n/);
  const header = lines.findIndex((line) => {
    const found = cells(line);
    return found.length === HEADER.length && found.every((cell, index) => cell === HEADER[index]);
  });
  if (header < 0) {
    return {
      records: [],
      problems: [problem('S-1', `記録の表の見出しの行（| ${HEADER.join(' | ')} |）がない`)],
    };
  }
  const delimiter = cells(lines[header + 1] ?? '');
  if (delimiter.length !== HEADER.length || !delimiter.every((cell) => DELIMITER_CELL.test(cell))) {
    return {
      records: [],
      problems: [
        problem(
          'S-1',
          `記録の表の見出しの行（${String(header + 1)} 行目）の次が、区切りの行ではない`,
        ),
      ],
    };
  }

  const records: SampleRecord[] = [];
  const problems: Problem[] = [];
  const seenIds = new Set<string>();
  const seenFiles = new Set<string>();
  for (let index = header + 2; index < lines.length; index += 1) {
    const found = cells(lines[index] ?? '');
    if (found.length === 0) {
      break;
    }
    const where = `記録の表の ${String(index + 1)} 行目`;
    if (found.length !== HEADER.length) {
      problems.push(
        problem(
          'S-1',
          `${where}：セルの数が ${String(found.length)}（見出しは ${String(HEADER.length)}）`,
        ),
      );
      continue;
    }
    const [id = '', fileCell = '', bytes = '', shaCell = '', purpose = ''] = found;
    const file = unquote(fileCell);
    const sha256 = unquote(shaCell);
    const broken: string[] = [];
    if (!ID_PATTERN.test(id)) broken.push('ID（F- と数字2桁）');
    if (!FILE_PATTERN.test(file)) broken.push('ファイル（置き場の直下の .epub の名前）');
    if (!BYTES_PATTERN.test(bytes)) broken.push('バイト数（桁区切りのない、1以上の整数）');
    if (!SHA256_PATTERN.test(sha256)) broken.push('SHA-256（小文字の16進数で64桁）');
    if (purpose === '') broken.push('用途（空）');
    if (broken.length > 0) {
      problems.push(problem('S-1', `${where}：${broken.join('、')}の書き方が違う`));
      continue;
    }
    if (seenIds.has(id) || seenFiles.has(file)) {
      problems.push(
        problem('S-1', `${where}：ID（${id}）かファイル（${file}）が、前の行と重なっている`),
      );
      continue;
    }
    seenIds.add(id);
    seenFiles.add(file);
    records.push({ id, file, bytes: Number(bytes), sha256 });
  }
  return { records, problems };
}

/**
 * 置き場の中の EPUB（拡張子の大文字小文字は問わない。サブフォルダの中も）の、置き場からの相対のパス。
 * 区切りの文字は、そのまま返す（このアプリは macOS 専用で、試験は macOS と Linux で動く。どちらも `/`）。
 */
function listEpubs(directory: string): string[] {
  return readdirSync(directory, { recursive: true, encoding: 'utf8' }).filter(
    (name) => name.toLowerCase().endsWith('.epub') && statSync(join(directory, name)).isFile(),
  );
}

/** 本の節（`## <ID> …` から、次の `## ` の前まで）に、必要な小見出しがあるか。 */
function sectionProblems(lines: readonly string[], id: string): Problem[] {
  const start = lines.findIndex((line) => line === `## ${id}` || line.startsWith(`## ${id} `));
  if (start < 0) {
    return [problem('S-6', `${id} の節（「## ${id} …」の見出し）がない`)];
  }
  const rest = lines.slice(start + 1);
  const next = rest.findIndex((line) => line.startsWith('## '));
  const body = next < 0 ? rest : rest.slice(0, next);
  return REQUIRED_SUBHEADINGS.filter(
    (label) => !body.some((line) => line.trimEnd() === `### ${label}`),
  ).map((label) => problem('S-6', `${id} の節に、「### ${label}」の小見出しがない`));
}

/** 置き場（tests/fixtures/samples/）を検査する。問題は、規則の番号の順に返す。 */
export function checkSamples(directory: string): readonly Problem[] {
  const readmePath = join(directory, 'README.md');
  if (!existsSync(readmePath)) {
    return [problem('S-1', `README.md がない：${readmePath}`)];
  }
  const readme = readFileSync(readmePath, 'utf8');
  const { records, problems: tableProblems } = parseRecords(readme);
  const found: Problem[] = [...tableProblems];

  for (const record of records) {
    const stat = statSync(join(directory, record.file), { throwIfNoEntry: false });
    if (!stat?.isFile()) {
      found.push(problem('S-2', `${record.id} のファイルがない：${record.file}`));
      continue;
    }
    if (stat.size !== record.bytes) {
      found.push(
        problem(
          'S-3',
          `${record.id} のバイト数が、記録（${String(record.bytes)}）と違う：${String(stat.size)}`,
        ),
      );
    }
    const actual = createHash('sha256')
      .update(readFileSync(join(directory, record.file)))
      .digest('hex');
    if (actual !== record.sha256) {
      found.push(
        problem(
          'S-4',
          `${record.id} の SHA-256 が、記録と違う：記録 ${record.sha256}、実物 ${actual}`,
        ),
      );
    }
  }

  const recorded = new Set(records.map((record) => record.file));
  for (const name of listEpubs(directory)) {
    if (!recorded.has(name)) {
      found.push(problem('S-5', `記録にない EPUB が置いてある：${name}`));
    }
  }

  const lines = readme.split(/\r?\n/);
  for (const record of records) {
    found.push(...sectionProblems(lines, record.id));
  }

  return found.sort((a, b) => RULES.indexOf(a.rule) - RULES.indexOf(b.rule));
}
