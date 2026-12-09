import type { DiscoveredFile, DiscoveredTest } from './discover-tests.ts';
import type { Layer } from './traceability-vocabulary.ts';

// 試験のタグの検査（テスト計画書§10。M0-08b2）。試験は scripts/check-test-tags.test.ts。
// 受け取るのは、試験の見つけ方（discover-tests.ts）が返した一覧と、要件定義書の AC の番号。ファイルも文書も開かない、
// 純粋な関数だけにした。つなぐのは、check-traceability.ts の main（pnpm check:trace）。
//
// 次のことは、あえてやらなかった。
// - 要件定義書の読み取りを、ここに入れない。AC の番号は、呼ぶ側が渡す。番号が空のときは、要件定義書の表が読めて
//   いないので、「要件定義書にない AC」を、見ない。見ると、読めなかった表のせいで、すべての AC タグが問題になり、
//   本当の問題（表が読めないこと）が、埋もれる。表の問題は、要件定義書の検査が、先に示す。
// - タグのある試験の層が、対応表§4がその AC に挙げている層にあるかの突き合わせ。対応表の層は、確かめるつもりの層の
//   計画で、試験の置き場所を縛るものではない。計画にない層に試験を足すたびに、表を直す手間だけが増える。取りこぼしは、
//   M0-08b3 の「AC にタグのある試験が1つ以上ある」で見つかる。
// - UT・PT・MT の試験に、タグを求めること。AC に結びつかない、内部の部品の試験にまで、AC のタグを付けさせると、意味の
//   ないタグが増える。ただし、付いているタグの形と中身は、どの層でも見る（TR-02）。
// - 同じ問題を、原因と結果で重ねて示さない。タイトルが読めない宣言は、TR-04 だけを示す（タグを読めないので、TR-01 と
//   TR-02 は見ない）。形の違うタグのある試験は、TR-01 を示さない（綴りを直せば、一緒に直る）。並べると、直す人が、同じ
//   行を2度読むことになる。
// - 動かさない試験（skip・todo・fixme など）を、数えない側に倒さない。タグは、宣言の書き方の決まりで、動くかどうかと
//   は関わらない。動かす・動かさないの区別は、AC を確かめている試験を数える、M0-08b3 の仕事。
// - 1つのタイトルの、同じタグの重複と、タグの順番は、見ない。直す利益がない。

/** 規則の番号（テスト計画書§10）。TR-03（AC に、タグのある試験が1つもない）は、M0-08b3 で足す。 */
export const RULES = ['TR-01', 'TR-02', 'TR-04', 'TR-05'] as const;
export type Rule = (typeof RULES)[number];

/** AC のタグ（か、@spike・@env）を求める層：製品の振る舞いを、外から確かめる層（TR-01）。 */
export const TAGGED_LAYERS: readonly Layer[] = ['UI', 'VRT', 'EC', 'E2E', 'PKG', 'PERF'];

export interface Problem {
  readonly rule: Rule;
  /** 場所（ファイルと行）から始まる、直す人が読む文。規則の番号は含めない。 */
  readonly message: string;
}

export interface Input {
  /** 置き場所で層が決まる試験のファイル（discoverRepositoryTests の files）。 */
  readonly files: readonly DiscoveredFile[];
  /** 試験の名前だが、置き場所が決まっていないファイル（同じく misplaced）。 */
  readonly misplaced: readonly string[];
  /** 要件定義書にある AC の番号。空は、要件定義書が読めていないことを表す。 */
  readonly knownAcs: readonly string[];
}

export interface Result {
  /** 規則の番号の順。同じ規則の中では、渡されたファイルの順、書いた行の順。 */
  readonly problems: readonly Problem[];
  readonly fileCount: number;
  /** 試験（test・it）の宣言の数。describe は数えない。動かさない試験も数える。 */
  readonly testCount: number;
}

const SUBJECT: Readonly<Record<DiscoveredTest['kind'], string>> = {
  test: '試験',
  describe: 'グループ（describe）',
};

/** 宣言の場所：「ファイル:行」。 */
function placeOf(declaration: DiscoveredTest): string {
  return `${declaration.file}:${String(declaration.line)}`;
}

function declarationsOf(files: readonly DiscoveredFile[]): DiscoveredTest[] {
  return files.flatMap((file) => file.tests);
}

// ---------------------------------------------------------------------------------------------
// TR-01：ACタグのない試験
// ---------------------------------------------------------------------------------------------

function hasRequiredTag(test: DiscoveredTest): boolean {
  return (
    test.tags.some((tag) => tag.kind === 'ac') ||
    test.markers.includes('spike') ||
    test.markers.includes('env')
  );
}

function hasMalformedTag(test: DiscoveredTest): boolean {
  return test.tags.some((tag) => tag.kind === 'bad-ac' || tag.kind === 'bad-marker');
}

function checkUntagged(files: readonly DiscoveredFile[]): string[] {
  return declarationsOf(files.filter((file) => TAGGED_LAYERS.includes(file.layer))).flatMap(
    (test) => {
      const { title } = test;
      // タイトルが読めない試験は、TR-04 が示す。形の違うタグのある試験は、TR-02 が示す
      if (test.kind !== 'test' || title === undefined) return [];
      if (hasRequiredTag(test) || hasMalformedTag(test)) return [];
      return [
        `${placeOf(test)}：試験「${title}」に、AC のタグも、@spike も、@env も、ありません（確かめる AC のタグ @AC-NN を付けてください。足場の試験なら @env、技術スパイクなら @spike）`,
      ];
    },
  );
}

// ---------------------------------------------------------------------------------------------
// TR-02：タグの形と中身
// ---------------------------------------------------------------------------------------------

function problemsOfTag(
  test: DiscoveredTest,
  tag: DiscoveredTest['tags'][number],
  where: string,
  known: ReadonlySet<string> | undefined,
): string[] {
  if (tag.kind === 'bad-ac') {
    return [`${where}の ${tag.text} は、AC のタグの形（@AC-NN。NN は2桁の数字）ではありません`];
  }
  if (tag.kind === 'bad-marker') {
    return [`${where}の ${tag.text} は、印の綴りが違います（${tag.text.toLowerCase()}）`];
  }
  if (tag.kind !== 'ac') return [];
  if (test.kind === 'describe') {
    return [
      `${where}の @${tag.id} は、中の試験に引き継がれません（AC のタグは、試験のタイトルに書いてください）`,
    ];
  }
  return known === undefined || known.has(tag.id)
    ? []
    : [`${where}の @${tag.id} が指す AC が、要件定義書にありません`];
}

function checkTags(files: readonly DiscoveredFile[], known: ReadonlySet<string> | undefined) {
  return declarationsOf(files).flatMap((test) => {
    const { title } = test;
    if (title === undefined) return [];
    const where = `${placeOf(test)}：${SUBJECT[test.kind]}「${title}」`;
    return test.tags.flatMap((tag) => problemsOfTag(test, tag, where, known));
  });
}

// ---------------------------------------------------------------------------------------------
// TR-04：読めない試験
// ---------------------------------------------------------------------------------------------

function checkReadable(files: readonly DiscoveredFile[]): string[] {
  return declarationsOf(files)
    .filter((declaration) => declaration.unreadableTitle)
    .map(
      (declaration) =>
        `${placeOf(declaration)}：${SUBJECT[declaration.kind]}のタイトルが、文字列の定数ではありません（タグを読めません。文字列の定数で書いてください）`,
    );
}

// ---------------------------------------------------------------------------------------------
// TR-05：置き場所が決まっていない試験のファイル
// ---------------------------------------------------------------------------------------------

function checkMisplaced(misplaced: readonly string[]): string[] {
  return misplaced.map(
    (path) =>
      `${path}：試験のファイルの名前ですが、どの試験の道具も動かさない場所にあります（tests/ の下の、層ごとの置き場所に置いてください。テスト計画書§2・§10）`,
  );
}

// ---------------------------------------------------------------------------------------------
// 検査
// ---------------------------------------------------------------------------------------------

/** 見つけた試験の一覧を、タグの規則に照らす。問題は、すべて、規則の番号の順に返す。 */
export function checkTestTags(input: Input): Result {
  const known = input.knownAcs.length === 0 ? undefined : new Set(input.knownAcs);
  const groups: readonly (readonly [Rule, readonly string[]])[] = [
    ['TR-01', checkUntagged(input.files)],
    ['TR-02', checkTags(input.files, known)],
    ['TR-04', checkReadable(input.files)],
    ['TR-05', checkMisplaced(input.misplaced)],
  ];
  return {
    problems: groups.flatMap(([rule, messages]) => messages.map((message) => ({ rule, message }))),
    fileCount: input.files.length,
    testCount: declarationsOf(input.files).filter((declaration) => declaration.kind === 'test')
      .length,
  };
}
