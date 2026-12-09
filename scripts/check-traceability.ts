import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { checkTestTags } from './check-test-tags.ts';
import { discoverRepositoryTests, type RepositoryTests } from './discover-tests.ts';
import {
  CURRENT_STAGES,
  type CurrentStage,
  isCurrentStage,
  type Layer,
  LAYERS,
  NO_STAGE,
  type Stage,
  STAGES,
} from './traceability-vocabulary.ts';

// 要件定義書と、要件・設計・テストの対応表（docs/12-traceability.md）の、食い違いの検査と、試験のタグの検査（docs/05 §10）。
// 使い方：node scripts/check-traceability.ts [--root <リポジトリの根>] [--stage <R1|R2|R3|なし>]
// （pnpm check:trace。CI の Linux ジョブは、引数なし。--stage は、手元で、別の段階の場合を試すためだけ）
// 試験は scripts/check-traceability.test.ts。
// 試験のタグの規則（TR-01 など）は scripts/check-test-tags.ts にある。ここでは、文書から読んだ AC の番号・段階・現在の
// 段階と、試験の一覧（discover-tests.ts）を、つなぐだけにした。
//
// 読む表は、次の4つだけ。
// - 要件定義書§10（受け入れ基準）の、AC の一覧
// - 対応表の冒頭の表（最初の「## 」より前）の、「現在の段階」の行
// - 対応表§4（受け入れ基準から見た一覧）の、AC ごとの段階と層
// - 対応表§1・§2（機能要件・非機能要件）の、要件ごとの AC
// 突き合わせるのは、AC の番号の過不足と、段階・層の書き方。どれかの表が読めなければ、合格と見なさず失敗にする。
// 表は、見出しの行（1列目が決まった文字の行）から、`|` のない行（空行・地の文）の前まで。表の中の行は、`|` で
// 始まって `|` で終わる行だけを、読める行とする（セルの中の `|` は `\|` と書く）。読む節の中の、表に入らない行
// （行頭か行末が `|` か全角の `｜` の行）と、見出しの1列目が違う表は、読み飛ばさず、問題にする。ただし、要件定義書§10は、
// 見出しの1列目が違う別の表を許す（AC の一覧どうしの突き合わせで、落ちた行は見つかる）。
//
// 次のことは、あえてやらなかった。
// - Markdown を、パーサ（remark など）で読まない。表の行を `|` で分けるだけにした。読む表は、この2つの文書の、
//   決まった形の表だけで、依存を足すほうが重い。表の形が変われば、読めない表として失敗する。見落とすのは、
//   下に挙げた限界のときだけ。
// - AC の番号を、文中の言及（`AC-13` という文字）から探さない。番号は、表の行だけから読む。文中まで拾うと、
//   変更履歴の「AC-01〜23を補正し」のような文が、AC の一覧に混ざる。
// - 対応表§4の「要件」の列と、要件定義書の「対応要件」の列は、突き合わせない。書き方が違う（範囲の「〜」など）。
//   要件の行が挙げる AC（§1・§2）と、要件定義書の AC 一覧の突き合わせで、足りるとした。
// - 読めない行を、読み飛ばさない。行末の `|` が欠けた行を、表の行ではないと見て捨てると、その行が挙げる
//   無効な AC の番号が、検査をすり抜ける（しかも、そこで表が終わったと見ると、あとの行まで落ちる）。表の中の、
//   `|` を含むのに `|` で始まって終わらない行は、問題にして、表は続ける。表の外でも、行頭か行末が `|`（全角の
//   `｜` も）の行は、表から切れた行として、問題にする。読まないのは、行頭にも行末にも `|` がない、地の文の `|`
//   （「A | B」）だけ。これは、壊れた表の行と見分けられない。
// - AC の欄の項目から、番号だけを拾わない。欄は「、」で区切った項目の並びで、AC なら「AC-01」か「AC-01, 31」、
//   AC でなければ `SEC-02`・`SEC-01〜10`・「－」（か空）の書き方どおりに読む。文字列の中から番号を探す読み方だと、
//   「AC-31x」から「AC-31」を取り出して、書き間違いを、正しい番号として受け付けてしまう。「AC」の文字を含むかどうかで
//   分けて、含まない項目を捨てる読み方だと、「99」「ac-99」「未定」のような書き間違いが、黙ってすり抜ける。
//   書き方の一覧（許可リスト）にして、どれにも合わない項目は、問題にする。「AC-01, AC-02」のような、書き方の揺れも、
//   問題にして、直す人に、決まった書き方を示す。
// - 食い違いを、最初の1件で止めない。直す人が、何度も動かさずに済むように、すべて示す。
// - 自動で直さない。どちらの文書が正しいかは、人が決める。
// - 「現在の段階」が読めないときに、段階を推測しない。「なし」として扱い（試験のない AC の検査をしない）、読めない問題を
//   示して失敗にする。R1 などと推測すると、文書の書き間違いが、無関係な「試験がない」の問題の山になって、直す場所が
//   埋もれる。
// - 「現在の段階」を、環境変数や CI の設定で渡さない。段階は、対応表の1か所に置く（段階の完了確認のタスクが書き換える）。
//   --stage は、手元で試すための、一時的な上書きで、文書は変えない。
// - 表の直後に、空行なしで置いた `|` のない行（表計算から貼った、タブ区切りの行など）は、読まない。GFM では、
//   表の1セルの行になるが、ここでは、`|` のない行で表が終わるとした。ブロックの終わりを正しく見分けるには、
//   Markdown のパーサが要る。
// - 見出しの行と区切り行の、列の数が違う表（GFM では、表にならない）や、区切り行のない表は、検査しない。
//   データは読めていて、崩れるのは見た目だけ。
// - コードフェンスの中の表や見出し、同じ語を含む見出しの節が2つあるときの、後ろの節は、考えない。いまの設計書では
//   起きず、そこまで厳密に読むと、パーサを作ることになる。

// 層と段階の一覧は、試験の見つけ方（discover-tests.ts）と共有するので、scripts/traceability-vocabulary.ts に置いた。
// ここに写しを持たず、再公開するだけにして、一覧が2つに割れないようにする。ここから import している
// 試験（check-traceability.test.ts）と、M0-08a の公開の形を、変えないためでもある。
export { LAYERS, STAGES };
export type { Layer, Stage };

function isLayer(value: string): value is Layer {
  return (LAYERS as readonly string[]).includes(value);
}

function isStage(value: string): value is Stage {
  return (STAGES as readonly string[]).includes(value);
}

const AC_ID = /^AC-\d{2}$/;
const AC_ID_HINT = 'AC-NN の形。NN は2桁';

// ---------------------------------------------------------------------------------------------
// Markdown の表
// ---------------------------------------------------------------------------------------------

/** 表の縦線。半角の `|` と、全角の `｜`（日本語入力で打ちやすく、見た目も近い）。 */
const BAR = /[|｜]/;

/** 表の行のつもりの行（行頭か行末が、縦線）。 */
const TABLE_LIKE = /^[|｜]|[|｜]$/;

/**
 * 縦線を含む行を、セルに分ける。含まない行は、表の行ではないので undefined。セルの中の `\|` は、区切りにせず、
 * `|` の文字として読む（GFM の書き方）。行頭か行末の `|` が欠けた行や、全角の `｜` で書いた行も、分ける
 * （wellFormed が false）。欠けた行を、表の行ではないと見て捨てると、壊れた行が、黙って検査をすり抜ける。
 * 捨てるか問題にするかは、呼ぶ側が決める。
 */
function splitRow(
  line: string,
): { readonly cells: string[]; readonly wellFormed: boolean } | undefined {
  const trimmed = line.trim();
  if (!BAR.test(trimmed)) {
    return undefined;
  }
  return {
    cells: trimmed
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split(/(?<!\\)\|/)
      .map((cell) => cell.trim().replaceAll('\\|', '|')),
    wellFormed: trimmed.startsWith('|') && trimmed.endsWith('|'),
  };
}

function isSeparator(cells: readonly string[]): boolean {
  return cells.every((cell) => /^:?-+:?$/.test(cell));
}

/**
 * 見出し（`## ` で始まる行）が条件に合う節の、中身の行。次の `## ` の前まで。
 * isHeading には、見出しの `## ` を除いた文字を渡す。`### ` の見出しは、節の見出しにも、節の終わりにも数えない。
 */
function sectionLines(text: string, isHeading: (title: string) => boolean): string[] | undefined {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex(
    (line) => line.startsWith('## ') && isHeading(line.slice('## '.length).trim()),
  );
  if (start === -1) {
    return undefined;
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith('## '));
  return end === -1 ? rest : rest.slice(0, end);
}

interface Row {
  readonly cells: readonly string[];
  /** 元の行（前後の空白は除く）。問題を示すときに使う。 */
  readonly line: string;
  /** 行頭と行末に `|` があるか。なければ、表の行として読めない。 */
  readonly wellFormed: boolean;
}

interface Table {
  readonly header: readonly string[];
  /** 見出しの行に、行頭か行末の `|` がなかったときの、その行。そろっていれば undefined。 */
  readonly brokenHeaderLine: string | undefined;
  readonly rows: Row[];
}

/** 次の行が、区切り行（表の見出しの行の、すぐ下の行）か。 */
function isSeparatorLine(line: string | undefined): boolean {
  const row = line === undefined ? undefined : splitRow(line);
  return row !== undefined && row.wellFormed && isSeparator(row.cells);
}

/**
 * 節の中の、見出しの1列目が headerFirstCell である表を、すべて読む。
 * 表は、見出しの行から、`|` のない行（空行・地の文）の前まで。表の中の、行頭か行末の `|` が欠けた行は、
 * 読み飛ばさず、読めない行（wellFormed が false）として残す。
 *
 * 表に入らない行は、読み飛ばさず、問題にして problems に足す。where は、問題の文の頭に付ける、どの表かを示す言葉。
 * - 表から切れた、表の行のつもりの行（行頭か行末が縦線）。切れたあとの行を捨てると、その行が挙げる無効な AC が、
 *   検査をすり抜ける。
 * - 見出しの1列目が違う、ほかの表（見出しの行と区切り行の組で見分ける）。allowOtherTables が false のとき。
 *   見出しの書き間違いで、表が黙って読まれなくなるのを防ぐ。ほかの表の行は、問題にしない。
 * 行頭にも行末にも縦線がない、地の文の縦線（「A | B」）は、表の行と見分けられないので、読まず、問題にもしない。
 */
function readTables(
  lines: readonly string[],
  headerFirstCell: string,
  where: string,
  problems: string[],
  allowOtherTables: boolean,
): Table[] {
  const tables: Table[] = [];
  let current: Table | undefined;
  let inOtherTable = false;
  for (const [index, line] of lines.entries()) {
    const row = splitRow(line);
    if (row === undefined) {
      current = undefined;
      inOtherTable = false;
      continue;
    }
    const { cells, wellFormed } = row;
    if (wellFormed && isSeparator(cells)) {
      continue;
    }
    if (cells[0] === headerFirstCell) {
      current = { header: cells, brokenHeaderLine: wellFormed ? undefined : line.trim(), rows: [] };
      tables.push(current);
    } else if (current !== undefined) {
      current.rows.push({ cells, line: line.trim(), wellFormed });
    } else if (inOtherTable) {
      // ほかの表の行は、読まない
    } else if (isSeparatorLine(lines[index + 1])) {
      inOtherTable = true;
      if (!allowOtherTables) {
        problems.push(
          `${where}の表のほかに、見出しの1列目が「${headerFirstCell}」でない表があります（この節には、1列目が「${headerFirstCell}」の表だけを置きます）：${line.trim()}`,
        );
      }
    } else if (TABLE_LIKE.test(line.trim())) {
      problems.push(
        `${where}の表の外に、表の行のような行があります（空行・地の文・コメントで、表が切れていませんか。全角の「｜」ではありませんか）：${line.trim()}`,
      );
    }
  }
  return tables;
}

const ROW_HINT = '行は「|」で始まり、「|」で終わります';

/**
 * 表のデータの行のうち、読めて、列の数が見出しと同じものを返す。そうでない行と、読めない見出しは、問題にして、
 * 返さない。where は、問題の文の頭に付ける、どの表かを示す言葉。
 */
function usableRows(table: Table, where: string, problems: string[]): (readonly string[])[] {
  if (table.brokenHeaderLine !== undefined) {
    problems.push(`${where}の表の見出しが読めません（${ROW_HINT}）：${table.brokenHeaderLine}`);
  }
  const usable: (readonly string[])[] = [];
  for (const { cells, line, wellFormed } of table.rows) {
    if (!wellFormed) {
      problems.push(`${where}の表に、読めない行があります（${ROW_HINT}）：${line}`);
    } else if (cells.length !== table.header.length) {
      problems.push(
        `${where}の行の列の数が、見出し（${String(table.header.length)}列）と違います：${line}`,
      );
    } else {
      usable.push(cells);
    }
  }
  return usable;
}

// ---------------------------------------------------------------------------------------------
// 要件定義書：AC の一覧
// ---------------------------------------------------------------------------------------------

export interface Requirements {
  /** 要件定義書§10に書かれた AC の番号。表の順。 */
  readonly ids: readonly string[];
  readonly problems: readonly string[];
}

/** 要件定義書の、受け入れ基準の節（§10）の表から、AC の番号を読む。 */
export function parseRequirements(text: string): Requirements {
  const lines = sectionLines(text, (title) => title.includes('受け入れ基準'));
  if (lines === undefined) {
    return {
      ids: [],
      problems: [
        '要件定義書：受け入れ基準の節（見出しに「受け入れ基準」を含む「## 」の行）が見つかりません',
      ],
    };
  }
  const ids: string[] = [];
  const problems: string[] = [];
  const tables = readTables(lines, 'ID', '要件定義書：受け入れ基準の節', problems, true);
  const duplicated = new Set<string>();
  for (const table of tables) {
    for (const cells of usableRows(table, '要件定義書：受け入れ基準の節', problems)) {
      const id = cells[0] ?? '';
      if (!AC_ID.test(id)) {
        problems.push(`要件定義書：AC の番号「${id}」の書き方が違います（${AC_ID_HINT}）`);
      } else if (!ids.includes(id)) {
        ids.push(id);
      } else if (!duplicated.has(id)) {
        duplicated.add(id);
        problems.push(`要件定義書：${id} が2回以上あります`);
      }
    }
  }
  if (tables.every((table) => table.rows.length === 0)) {
    problems.push('要件定義書：受け入れ基準の節に、AC の行が1件もありません');
  }
  return { ids, problems };
}

// ---------------------------------------------------------------------------------------------
// 対応表
// ---------------------------------------------------------------------------------------------

/** 対応表§4の、AC の行。 */
export interface AcRow {
  readonly id: string;
  readonly stages: readonly Stage[];
  readonly layers: readonly Layer[];
}

/** 対応表§1・§2の、要件の行。 */
export interface RequirementRow {
  readonly id: string;
  /** その要件が挙げる AC の番号（書かれたまま。要件定義書にあるかは、あとで突き合わせる）。 */
  readonly acs: readonly string[];
}

export interface Traceability {
  /** 冒頭の表の「現在の段階」。読めなかったときは「なし」（読めなかった問題は、problems に入る）。 */
  readonly currentStage: CurrentStage;
  readonly acRows: readonly AcRow[];
  readonly requirementRows: readonly RequirementRow[];
  readonly problems: readonly string[];
}

/** 冒頭の表の、現在の段階の行の見出し（1列目）。 */
const CURRENT_STAGE_LABEL = '現在の段階';
const HEAD_WHERE = '対応表：冒頭';

/** 最初の `## ` の見出しより前の行（文書の題と、冒頭の表）。 */
function headLines(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const end = lines.findIndex((line) => line.startsWith('## '));
  return end === -1 ? lines : lines.slice(0, end);
}

/**
 * 冒頭の表の、「現在の段階」の行を読む。行は、ちょうど1つで、値は、R1・R2・R3・なし のどれか。
 * 読めなければ、問題にして、「なし」を返す（試験のない AC の検査をしない側に倒す）。
 */
function parseCurrentStage(text: string, problems: string[]): CurrentStage {
  const rows = readTables(headLines(text), '項目', HEAD_WHERE, problems, false)
    .flatMap((table) => usableRows(table, HEAD_WHERE, problems))
    .filter((cells) => cells[0] === CURRENT_STAGE_LABEL);
  if (rows.length === 0) {
    problems.push(
      `${HEAD_WHERE}の表に、「${CURRENT_STAGE_LABEL}」の行がありません（「| ${CURRENT_STAGE_LABEL} | ${NO_STAGE} |」の形。値は ${CURRENT_STAGES.join('、')}）`,
    );
    return NO_STAGE;
  }
  if (rows.length > 1) {
    problems.push(`${HEAD_WHERE}の表に、「${CURRENT_STAGE_LABEL}」の行が2回以上あります`);
    return NO_STAGE;
  }
  const value = rows[0]?.[1] ?? '';
  if (!isCurrentStage(value)) {
    problems.push(
      `${HEAD_WHERE}の表の現在の段階「${value}」が読めません（${CURRENT_STAGES.join('、')}）`,
    );
    return NO_STAGE;
  }
  return value;
}

/** 「R1」「R2・R3」「R1〜R3」を、段階の並びにする。読めなければ undefined。 */
function parseStages(cell: string): Stage[] | undefined {
  const range = cell.split('〜');
  if (range.length === 2) {
    const from = STAGES.findIndex((stage) => stage === range[0]);
    const to = STAGES.findIndex((stage) => stage === range[1]);
    // 終わりが読めない（to が -1）ときも、to < from になるので、ここで弾かれる
    return from === -1 || to < from ? undefined : STAGES.slice(from, to + 1);
  }
  const parts = cell.split('・');
  const stages = parts.filter(isStage);
  return stages.length === parts.length ? stages : undefined;
}

/** 「E2E」「UT・PT」を、層の並びにする。読めなければ undefined。 */
function parseLayers(cell: string): Layer[] | undefined {
  const parts = cell.split('・');
  const layers = parts.filter(isLayer);
  return layers.length === parts.length ? layers : undefined;
}

function parseAcRows(text: string, problems: string[]): AcRow[] {
  const lines = sectionLines(text, (title) => title.includes('受け入れ基準から見た一覧'));
  if (lines === undefined) {
    problems.push(
      '対応表：受け入れ基準から見た一覧（見出しに「受け入れ基準から見た一覧」を含む「## 」の行）が見つかりません',
    );
    return [];
  }
  const tables = readTables(lines, 'AC', '対応表：§4', problems, false);
  const acRows: AcRow[] = [];
  const duplicated = new Set<string>();
  for (const table of tables) {
    for (const cells of usableRows(table, '対応表：§4', problems)) {
      const id = cells[0] ?? '';
      if (!AC_ID.test(id)) {
        problems.push(`対応表：§4の AC の番号「${id}」の書き方が違います（${AC_ID_HINT}）`);
        continue;
      }
      const stageCell = cells[2] ?? '';
      const stages = parseStages(stageCell);
      if (stages === undefined) {
        problems.push(
          `対応表：§4の ${id} の段階「${stageCell}」が読めません（${STAGES.join('、')}。「R2・R3」「R1〜R3」の書き方もできます）`,
        );
      }
      const layerCell = cells[3] ?? '';
      const layers = parseLayers(layerCell);
      if (layers === undefined) {
        problems.push(
          `対応表：§4の ${id} の層「${layerCell}」が読めません（${LAYERS.join('、')}）`,
        );
      }
      if (stages === undefined || layers === undefined) {
        continue;
      }
      if (acRows.some((row) => row.id === id)) {
        if (!duplicated.has(id)) {
          duplicated.add(id);
          problems.push(`対応表：§4に ${id} が2回以上あります`);
        }
        continue;
      }
      acRows.push({ id, stages, layers });
    }
  }
  if (tables.every((table) => table.rows.length === 0)) {
    problems.push('対応表：§4に、AC の行が1件もありません');
  }
  return acRows;
}

/** AC の参照の書き方。「AC-01」と、「,」でつないだ「AC-01, 31」（31 は AC-31 のこと）。 */
const AC_REFERENCE = /^AC-(\d+)((?:,\s*\d+)*)$/;

/**
 * AC ではない項目の書き方。試験 ID など（`SEC-02`、`SEC-01〜10`。大文字の英字と数字の ID）と、「－」と、空。
 * 「AC」で始まる ID は、AC の参照と区別がつかないので、含めない（「AC-31x」を、別の ID として通さない）。
 */
const OTHER_ITEM = /^(?:|[－-]|(?!AC)[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d+(?:〜\d+)?)$/;

const AC_CELL_HINT =
  '（AC は「AC-01」「AC-01, 31」の形。AC でない項目は「SEC-02」「SEC-01〜10」「－」の形。項目は「、」で区切ります）';

/**
 * 要件の行の、AC の欄を読む。欄は「、」で区切った項目の並び（「AC-21, 27、SEC-02」）。
 * 項目は、AC の参照（AC_REFERENCE）か、AC ではない項目（OTHER_ITEM。AC に数えない）のどちらかでなければならない。
 * どちらでもない項目は、読めない項目として返す（「AC-31x」から「AC-31」を取り出さず、「99」を黙って捨てない）。
 */
function readAcCell(cell: string): { readonly acs: string[]; readonly unreadable: string[] } {
  const acs: string[] = [];
  const unreadable: string[] = [];
  for (const item of cell.split('、').map((item) => item.trim())) {
    const match = AC_REFERENCE.exec(item);
    if (match === null) {
      if (!OTHER_ITEM.test(item)) {
        unreadable.push(item);
      }
      continue;
    }
    acs.push(`AC-${match[1] ?? ''}`);
    for (const continued of (match[2] ?? '').matchAll(/\d+/g)) {
      acs.push(`AC-${continued[0]}`);
    }
  }
  return { acs, unreadable };
}

function parseRequirementRows(text: string, problems: string[]): RequirementRow[] {
  // 「非機能要件」は、「機能要件」の文字を含む。見出しは、番号（「1. 」）を除いて、名前で始まるものだけを選ぶ。
  const sections: { readonly name: string; readonly isHeading: (title: string) => boolean }[] = [
    { name: '機能要件', isHeading: (title) => /^(?:\d+\.\s*)?機能要件/.test(title) },
    { name: '非機能要件', isHeading: (title) => /^(?:\d+\.\s*)?非機能要件/.test(title) },
  ];
  const requirementRows: RequirementRow[] = [];
  for (const { name, isHeading } of sections) {
    const lines = sectionLines(text, isHeading);
    if (lines === undefined) {
      problems.push(
        `対応表：${name}の節（番号を除いて「${name}」で始まる「## 」の見出し）が見つかりません`,
      );
      continue;
    }
    for (const table of readTables(lines, '要件', '対応表：§1・§2の要件', problems, false)) {
      const acColumn = table.header.findIndex((cell) => cell === 'AC' || cell === 'AC・試験ID');
      if (acColumn === -1) {
        problems.push(
          '対応表：§1・§2の要件の表に、AC の列（見出しが「AC」または「AC・試験ID」）がありません',
        );
        continue;
      }
      for (const cells of usableRows(table, '対応表：§1・§2の要件', problems)) {
        const id = (cells[0] ?? '').split(/\s+/)[0] ?? '';
        const { acs, unreadable } = readAcCell(cells[acColumn] ?? '');
        for (const item of unreadable) {
          problems.push(`対応表：要件 ${id} の AC の欄の「${item}」が読めません${AC_CELL_HINT}`);
        }
        requirementRows.push({ id, acs });
      }
    }
  }
  if (requirementRows.length === 0 && problems.length === 0) {
    problems.push('対応表：§1・§2に、要件の行が1件もありません');
  }
  return requirementRows;
}

/** 対応表から、冒頭の表の現在の段階と、§4の AC の行と、§1・§2の要件の行を読む。 */
export function parseTraceability(text: string): Traceability {
  // 冒頭の表の問題は、入れ物を分ける。要件の行が1件もない問題は、ほかの問題がないときだけ示す
  // （parseRequirementRows）ので、冒頭の問題が、その判断を変えないようにする。示す順は、文書の順
  const headProblems: string[] = [];
  const currentStage = parseCurrentStage(text, headProblems);
  const problems: string[] = [];
  const requirementRows = parseRequirementRows(text, problems);
  const acRows = parseAcRows(text, problems);
  return { currentStage, acRows, requirementRows, problems: [...headProblems, ...problems] };
}

// ---------------------------------------------------------------------------------------------
// 突き合わせ
// ---------------------------------------------------------------------------------------------

export interface CheckResult {
  readonly problems: readonly string[];
  readonly acCount: number;
  readonly requirementCount: number;
  /** 要件定義書§10の AC の番号。表の順。 */
  readonly acIds: readonly string[];
  /** 対応表§4の AC の行（段階つき）。試験のない AC の検査（TR-03）に渡す。 */
  readonly acRows: readonly AcRow[];
  /** 対応表の「現在の段階」。読めなかったときは「なし」。 */
  readonly currentStage: CurrentStage;
}

/**
 * 要件定義書と対応表を突き合わせる。問題は、すべて返す。順序は、要件定義書の読み取り、対応表の読み取り
 * （冒頭の表、§1・§2、§4）、突き合わせ（§4の過不足、要件の行の AC）。読めなかった表に関わる突き合わせは、しない
 * （読めた側のすべてを「ない」と言う、大量の問題で、本当の問題が埋もれるため）。
 */
export function checkDocuments(documents: {
  readonly requirements: string;
  readonly traceability: string;
}): CheckResult {
  const requirements = parseRequirements(documents.requirements);
  const traceability = parseTraceability(documents.traceability);
  const problems = [...requirements.problems, ...traceability.problems];
  const known = new Set(requirements.ids);

  if (requirements.ids.length > 0 && traceability.acRows.length > 0) {
    const listed = new Set(traceability.acRows.map((row) => row.id));
    for (const id of requirements.ids.filter((id) => !listed.has(id))) {
      problems.push(`${id} が、要件定義書にあるのに、対応表§4にありません`);
    }
    for (const { id } of traceability.acRows.filter((row) => !known.has(row.id))) {
      problems.push(`${id} が、対応表§4にあるのに、要件定義書にありません`);
    }
  }

  if (requirements.ids.length > 0 && traceability.requirementRows.length > 0) {
    for (const row of traceability.requirementRows) {
      for (const ac of row.acs.filter((ac) => !known.has(ac))) {
        problems.push(`要件 ${row.id} が挙げる ${ac} が、要件定義書にありません`);
      }
    }
    const cited = new Set(traceability.requirementRows.flatMap((row) => row.acs));
    for (const id of requirements.ids.filter((id) => !cited.has(id))) {
      problems.push(`${id} を挙げている要件が、対応表の§1・§2にありません`);
    }
  }

  return {
    problems,
    acCount: requirements.ids.length,
    requirementCount: traceability.requirementRows.length,
    acIds: requirements.ids,
    acRows: traceability.acRows,
    currentStage: traceability.currentStage,
  };
}

// ---------------------------------------------------------------------------------------------
// コマンド
// ---------------------------------------------------------------------------------------------

/** 外との接点。試験では、決まった文書を返すものに差し替える。 */
export interface Environment {
  /** リポジトリの根。--root がなければ、ここを見る。 */
  readonly root: string;
  /** ファイルの中身。なければ undefined。 */
  readonly readText: (path: string) => string | undefined;
  /** リポジトリの根の、試験のファイルと宣言。本物は、ファイルを歩いて読む。 */
  readonly findTests: (root: string) => RepositoryTests;
  readonly log: (message: string) => void;
  readonly error: (message: string) => void;
}

export const REAL_ENVIRONMENT: Environment = {
  root: resolve(import.meta.dirname, '..'),
  readText: (path) => (existsSync(path) ? readFileSync(path, 'utf8') : undefined),
  findTests: discoverRepositoryTests,
  log: (message) => {
    console.log(message);
  },
  error: (message) => {
    console.error(message);
  },
};

export interface Options {
  readonly root: string;
  /** --stage で指定した「現在の段階」。あれば、対応表の値より先に使う。なければ、キー自体がない。 */
  readonly stage?: CurrentStage;
}

/** コマンドの引数を読む。--root は、絶対のパスにする。--stage は、R1・R2・R3・なし のどれか。 */
export function parseOptions(args: readonly string[], defaultRoot: string): Options {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: { root: { type: 'string' }, stage: { type: 'string' } },
    allowPositionals: true,
  });
  if (positionals.length > 0) {
    throw new Error(`余分な引数があります：${positionals.join(' ')}`);
  }
  const root = values.root === undefined ? defaultRoot : resolve(values.root);
  if (values.stage === undefined) {
    return { root };
  }
  if (!isCurrentStage(values.stage)) {
    throw new Error(
      `--stage には、${CURRENT_STAGES.join('・')} のどれかを指定してください：${values.stage}`,
    );
  }
  return { root, stage: values.stage };
}

/** 成功の出力に添える、現在の段階と、試験のない AC の検査（TR-03）をしたかどうか。 */
function describeStage(stage: CurrentStage, overridden: boolean, dueAcCount: number): string {
  const how = overridden ? '--stage で指定。' : '';
  const what =
    stage === NO_STAGE ? 'TR-03 は検査しない' : `TR-03：AC ${String(dueAcCount)} 件を検査`;
  return `現在の段階 ${stage}（${how}${what}）`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 終了コードを返す。0 は、食い違いがない。 */
export function main(args: readonly string[], environment: Environment = REAL_ENVIRONMENT): number {
  try {
    const options = parseOptions(args, environment.root);
    const requirementsPath = join(options.root, 'docs', '01-requirements.md');
    const traceabilityPath = join(options.root, 'docs', '12-traceability.md');
    const requirements = environment.readText(requirementsPath);
    if (requirements === undefined) {
      throw new Error(`要件定義書（${requirementsPath}）がありません`);
    }
    const traceability = environment.readText(traceabilityPath);
    if (traceability === undefined) {
      throw new Error(`対応表（${traceabilityPath}）がありません`);
    }
    const result = checkDocuments({ requirements, traceability });
    // --stage は、文書の現在の段階を、この実行だけ上書きする
    const stage = options.stage ?? result.currentStage;
    const tags = checkTestTags({
      ...environment.findTests(options.root),
      knownAcs: result.acIds,
      acRows: result.acRows,
      currentStage: stage,
    });
    const problems = [
      ...result.problems,
      ...tags.problems.map(({ rule, message }) => `[${rule}] ${message}`),
    ];
    if (problems.length > 0) {
      for (const problem of problems) {
        environment.error(`✘ ${problem}`);
      }
      environment.error(`エラー：食い違いが ${String(problems.length)} 件あります`);
      return 1;
    }
    environment.log(
      `追跡の検査：AC ${String(result.acCount)} 件、要件の行 ${String(result.requirementCount)} 行、試験のファイル ${String(tags.fileCount)} 件（試験 ${String(tags.testCount)} 件）、${describeStage(stage, options.stage !== undefined, tags.dueAcCount)}。食い違いはありません`,
    );
    return 0;
  } catch (error) {
    environment.error(`エラー：${messageOf(error)}`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
