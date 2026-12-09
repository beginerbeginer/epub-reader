import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import {
  classifyTestFile,
  type Layer,
  type Marker,
  parseTags,
  type Tag,
} from './traceability-vocabulary.ts';

// 試験のファイルから、test・it・describe の宣言を見つける（テスト計画書§10）。
// タグの検査と、段階の検査（M0-08b2、M0-08b3）が、ここで見つけた一覧を使う。試験は scripts/discover-tests.test.ts。
//
// 読み方は、TypeScript の構文木（typescript パッケージ。lint と型検査が、すでに使っている）。宣言の形は、
// 呼び出しの、呼ぶ側の式（test・it・describe に、修飾と、each のような呼び出しを重ねたもの）と、引数で決める。
// 細かい決まりは、テスト計画書§10と、試験を読むこと。
//
// 次のことは、あえてやらなかった。
// - 正規表現で、`test(` の並びを探さない。文字列・コメント・テンプレートの中の `test('…')` を、宣言として
//   拾い、複数行にまたがる呼び出しや、each のような重ねた呼び出しを、読み落とす。タグを見落とす検査は、
//   見落としたことに、誰も気づけない。
// - 試験の道具の一覧（vitest list、playwright test --list）を使わない。道具ごとに出力の形が違い、macOS
//   だけで動く層（E2E など）の一覧は、Linux のジョブでは取れない。タグの検査は、Linux のジョブで動かす。
// - 別名の呼び出し（import { test as t }）と、添字の呼び出し（test['skip']）は、見ない。いまのリポジトリの書き方
//   にないので、見つけ方を複雑にしない。出てきたら、見つけ方を直す（試験が、見つけない書き方として、記録している）。
// - 構文に誤りのあるファイルを、報告しない。そういうファイルは、試験を動かす道具が、先に失敗させる。誤りの前の
//   宣言は、見つけられる。
// - リポジトリ全体を探さない。探すのは、試験を置き間違えやすい tests/ と src/ だけ。docs/・vendor/・patches/ には、
//   このリポジトリ自身の試験を置かない。探す場所を増やすと、vendor/ の中の、他人の試験まで拾う。
// - シンボリックリンクは、たどらない。

/** 見つけた宣言（test・it・describe の呼び出し）1件。 */
export interface DiscoveredTest {
  /** 渡されたパス（根からの相対）。 */
  readonly file: string;
  /** 宣言を書き始めた行。1から数える。 */
  readonly line: number;
  readonly kind: 'test' | 'describe';
  /** タイトルの文字列。タイトルが文字列の定数でないとき（読めないとき）と、タイトルのないグループは、undefined。 */
  readonly title: string | undefined;
  /** タイトルが、文字列の定数でない（変数・式を含むテンプレート・連結など）。タイトルのないグループは、false。 */
  readonly unreadableTitle: boolean;
  /** 書いた修飾（skip・only・each など）。書いた順。`describe` は含めない。 */
  readonly modifiers: readonly string[];
  /** この宣言のタイトルのタグ。外のグループのタイトルのタグは、含めない（引き継がない）。 */
  readonly tags: readonly Tag[];
  /** この宣言のタイトルの印と、外のグループから引き継いだ印。外のグループのものが先。同じ印は1つ。 */
  readonly markers: readonly Marker[];
  /**
   * 動かさない。この宣言が、スキップ・期待する失敗・条件つき（skip・fixme・todo・fail・fails・skipIf・runIf）か、
   * 本体のない宣言（Vitest は todo にする）か、そうしたグループの中にある。
   */
  readonly skipped: boolean;
}

// 呼び出しの、いちばん左の名前
const ROOTS: ReadonlySet<string> = new Set(['test', 'it', 'describe']);
// 呼び出しを2回重ねる書き方（test.each(表)('タイトル', 本体)）の、1回目の呼び出し
const FACTORIES: ReadonlySet<string> = new Set(['each', 'for', 'skipIf', 'runIf']);
// 1回目の呼び出しのうち、あとに修飾や each を続けられるもの（test.runIf(条件).each(表)）。表（each・for）は、続けられない
const CONDITIONS: ReadonlySet<string> = new Set(['skipIf', 'runIf']);
const SEGMENTS: ReadonlySet<string> = new Set([
  'describe',
  'skip',
  'only',
  'fixme',
  'todo',
  'fail',
  'fails',
  'concurrent',
  'sequential',
  'serial',
  'parallel',
  ...FACTORIES,
]);
// 動かさない修飾。skipIf・runIf は、条件しだいで動かないので、動くとは限らない
const NOT_RUN: ReadonlySet<string> = new Set([
  'skip',
  'fixme',
  'todo',
  'fail',
  'fails',
  'skipIf',
  'runIf',
]);
// Playwright の test は、試験の中で、同じ名前を実行時の呼び出しに使う（test.skip(条件, '理由')）。宣言と見分ける。
// it と describe（test.describe を含む）には、実行時の呼び出しがないので、見分けない
const ALSO_RUNTIME_CALL: ReadonlySet<string> = new Set(['skip', 'fixme', 'fail']);

interface Chain {
  /** `test.describe.serial.skip` なら、['describe', 'serial', 'skip']。 */
  readonly segments: readonly string[];
  readonly describe: boolean;
  /** いちばん左の名前（test・it・describe）。 */
  readonly root: string;
}

/**
 * `test`・`it`・`describe` に、修飾を `.` でつないだ式を読む。条件の呼び出し（`skipIf(条件)`・`runIf(条件)`）は、
 * あとに修飾を続けられるので、読み通す。それ以外の式は、undefined。
 */
function chainOf(expression: ts.Expression): Chain | undefined {
  if (ts.isIdentifier(expression)) {
    return ROOTS.has(expression.text)
      ? { segments: [], describe: expression.text === 'describe', root: expression.text }
      : undefined;
  }
  if (ts.isPropertyAccessExpression(expression) && SEGMENTS.has(expression.name.text)) {
    const base = chainOf(expression.expression);
    if (base === undefined) return undefined;
    const name = expression.name.text;
    return {
      ...base,
      segments: [...base.segments, name],
      describe: base.describe || name === 'describe',
    };
  }
  if (ts.isCallExpression(expression)) {
    const inner = chainOf(expression.expression);
    return inner !== undefined && endsWithCondition(inner) ? inner : undefined;
  }
  return undefined;
}

function endsWithFactory(chain: Chain): boolean {
  const last = chain.segments.at(-1);
  return last !== undefined && FACTORIES.has(last);
}

function endsWithCondition(chain: Chain): boolean {
  const last = chain.segments.at(-1);
  return last !== undefined && CONDITIONS.has(last);
}

function isFunctionLike(node: ts.Node): boolean {
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node);
}

function isStringLike(node: ts.Node): boolean {
  return (
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateExpression(node)
  );
}

/**
 * 本体ではない引数：Vitest・Playwright が受ける、オプションの object と、時間切れの数値。
 * 本体を書かなかったのと同じ `undefined` も、本体ではない。
 */
function isNotBody(node: ts.Node): boolean {
  return (
    ts.isObjectLiteralExpression(node) ||
    ts.isNumericLiteral(node) ||
    (ts.isIdentifier(node) && node.text === 'undefined')
  );
}

interface Declaration {
  readonly chain: Chain;
  /** タイトルの式。タイトルのないグループ（test.describe(() => { … })）は、undefined。 */
  readonly title: ts.Expression | undefined;
  readonly hasBody: boolean;
}

/** 呼び出しが、試験・グループの宣言なら、その形を返す。 */
function declarationOf(call: ts.CallExpression): Declaration | undefined {
  const callee = call.expression;
  let chain: Chain | undefined;
  if (ts.isCallExpression(callee) || ts.isTaggedTemplateExpression(callee)) {
    // 呼び出しを重ねる書き方：test.each(表)('タイトル', 本体)、it.each`表`('タイトル', 本体)
    const inner = chainOf(ts.isCallExpression(callee) ? callee.expression : callee.tag);
    chain = inner !== undefined && endsWithFactory(inner) ? inner : undefined;
  } else {
    // test.each(表) だけの呼び出しは、表を作るだけで、宣言ではない
    const plain = chainOf(callee);
    chain = plain !== undefined && !endsWithFactory(plain) ? plain : undefined;
  }
  if (chain === undefined) return undefined;

  const [first, ...rest] = call.arguments;
  if (first === undefined) return undefined;
  if (isFunctionLike(first)) {
    // test.describe(() => { … })：タイトルのないグループ。グループでなければ、test.skip(({ browserName }) => …) の
    // ような、実行時の呼び出し
    return chain.describe ? { chain, title: undefined, hasBody: true } : undefined;
  }
  const last = chain.segments.at(-1);
  if (
    chain.root === 'test' &&
    !chain.describe &&
    last !== undefined &&
    ALSO_RUNTIME_CALL.has(last) &&
    !isStringLike(first) &&
    !rest.some(isFunctionLike)
  ) {
    // test.skip(条件, '理由') のような、実行時の呼び出し。宣言なら、最初の引数がタイトルの文字列か、
    // 本体（関数）が続く。test.skip(名前, 名前) は、Vitest のタイトルと本体の名前と、書き方が同じで、
    // 見分けられない。実行時の呼び出しとして、見つけない側に倒す（タイトルが読めない宣言と、誤って
    // 報告するより、よく書く Playwright の書き方を、邪魔しない）
    return undefined;
  }
  return { chain, title: first, hasBody: rest.some((argument) => !isNotBody(argument)) };
}

interface Inherited {
  readonly skipped: boolean;
  readonly markers: readonly Marker[];
}

function recordOf(
  file: string,
  sourceFile: ts.SourceFile,
  call: ts.CallExpression,
  declaration: Declaration,
  inherited: Inherited,
): DiscoveredTest {
  const { chain, title: titleNode, hasBody } = declaration;
  const title =
    titleNode !== undefined &&
    (ts.isStringLiteral(titleNode) || ts.isNoSubstitutionTemplateLiteral(titleNode))
      ? titleNode.text
      : undefined;
  const tags = title === undefined ? [] : parseTags(title);
  const ownMarkers = tags.flatMap((tag) => (tag.kind === 'marker' ? [tag.name] : []));
  const { line } = sourceFile.getLineAndCharacterOfPosition(call.getStart(sourceFile));
  return {
    file,
    line: line + 1,
    kind: chain.describe ? 'describe' : 'test',
    title,
    unreadableTitle: titleNode !== undefined && title === undefined,
    modifiers: chain.segments.filter((segment) => segment !== 'describe'),
    tags,
    markers: [...new Set([...inherited.markers, ...ownMarkers])],
    skipped:
      inherited.skipped || !hasBody || chain.segments.some((segment) => NOT_RUN.has(segment)),
  };
}

/**
 * 1つのファイルの、test・it・describe の宣言を、書いた順（外のグループが先）に返す。
 * `file` は、結果にそのまま載せるパス。拡張子で、構文の読み方（.ts・.tsx・.js・.jsx など）を決める。
 */
export function discoverTests(file: string, text: string): DiscoveredTest[] {
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  const found: DiscoveredTest[] = [];
  const visit = (node: ts.Node, inherited: Inherited): void => {
    let context = inherited;
    if (ts.isCallExpression(node)) {
      const declaration = declarationOf(node);
      if (declaration !== undefined) {
        const record = recordOf(file, sourceFile, node, declaration, inherited);
        found.push(record);
        context = { skipped: record.skipped, markers: record.markers };
      }
    }
    ts.forEachChild(node, (child) => {
      visit(child, context);
    });
  };
  visit(sourceFile, { skipped: false, markers: [] });
  return found;
}

/** 試験のファイル1つ分。 */
export interface DiscoveredFile {
  readonly file: string;
  readonly layer: Layer;
  readonly tests: readonly DiscoveredTest[];
}

export interface RepositoryTests {
  /** 置き場所で層が決まる試験のファイル。パスの順。 */
  readonly files: readonly DiscoveredFile[];
  /** 試験の名前だが、置き場所が決まっていないファイル（どの道具も動かさない）。パスの順。中は読まない。 */
  readonly misplaced: readonly string[];
}

// 試験を置き間違えやすい場所。ここだけを探す
const SEARCHED_DIRECTORIES = ['tests', 'src'] as const;
const SKIPPED_DIRECTORIES: ReadonlySet<string> = new Set(['node_modules', '__screenshots__']);

function listFiles(root: string, directory: string): string[] {
  if (!existsSync(join(root, directory))) return [];
  const paths: string[] = [];
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) paths.push(...listFiles(root, path));
    } else if (entry.isFile()) {
      paths.push(path);
    }
  }
  return paths;
}

// 文字コード順。ロケールで並びが変わる localeCompare は、使わない
function byCodeUnit(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/**
 * リポジトリの根の、tests/ と src/ にある試験のファイルを集めて、宣言を読む。
 * 読まない場所（scripts/・tests/fixtures/build/・tests/local-only/）と、試験の名前でないファイルは、含めない。
 */
export function discoverRepositoryTests(root: string): RepositoryTests {
  const paths = SEARCHED_DIRECTORIES.flatMap((directory) => listFiles(root, directory)).sort(
    byCodeUnit,
  );
  const files: DiscoveredFile[] = [];
  const misplaced: string[] = [];
  for (const path of paths) {
    const place = classifyTestFile(path);
    if (place.kind === 'layer') {
      const text = readFileSync(join(root, path), 'utf8');
      files.push({ file: path, layer: place.layer, tests: discoverTests(path, text) });
    } else if (place.kind === 'misplaced') {
      misplaced.push(path);
    }
  }
  return { files, misplaced };
}
