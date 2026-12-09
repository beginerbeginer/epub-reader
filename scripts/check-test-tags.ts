import type { DiscoveredFile, DiscoveredTest } from './discover-tests.ts';
import {
  type CurrentStage,
  type Layer,
  type Marker,
  NO_STAGE,
  type Stage,
  STAGES,
} from './traceability-vocabulary.ts';

// 試験のタグの検査（テスト計画書§10。M0-08b2・M0-08b3）。試験は scripts/check-test-tags.test.ts。
// 受け取るのは、試験の見つけ方（discover-tests.ts）が返した一覧と、要件定義書の AC の番号、対応表の AC の行（段階）と
// 現在の段階。ファイルも文書も開かない、純粋な関数だけにした。つなぐのは、check-traceability.ts の main（pnpm check:trace）。
//
// 次のことは、あえてやらなかった。
// - 要件定義書の読み取りを、ここに入れない。AC の番号は、呼ぶ側が渡す。番号が空のときは、要件定義書の表が読めて
//   いないので、「要件定義書にない AC」を、見ない。見ると、読めなかった表のせいで、すべての AC タグが問題になり、
//   本当の問題（表が読めないこと）が、埋もれる。表の問題は、要件定義書の検査が、先に示す。
// - タグのある試験の層が、対応表§4がその AC に挙げている層にあるかの突き合わせ。対応表の層は、確かめるつもりの層の
//   計画で、試験の置き場所を縛るものではない。計画にない層に試験を足すたびに、表を直す手間だけが増える。取りこぼしは、
//   TR-03（AC にタグのある試験が1つ以上ある）で見つかる。
// - UT・PT・MT の試験に、タグを求めること。AC に結びつかない、内部の部品の試験にまで、AC のタグを付けさせると、意味の
//   ないタグが増える。ただし、付いているタグの形と中身は、どの層でも見る（TR-02）。
// - 同じ問題を、原因と結果で重ねて示さない。タイトルが読めない宣言は、TR-04 だけを示す（タグを読めないので、TR-01 と
//   TR-02 は見ない）。形の違うタグのある試験は、TR-01 を示さない（綴りを直せば、一緒に直る）。並べると、直す人が、同じ
//   行を2度読むことになる。
// - 動かさない試験（skip・todo・fixme など）を、数えない側に倒さない。タグは、宣言の書き方の決まりで、動くかどうかと
//   は関わらない。動かす・動かさないの区別は、AC を確かめている試験を数える、TR-03 だけがする。
// - 1つのタイトルの、同じタグの重複と、タグの順番は、見ない。直す利益がない。
// - TR-03 で、複数の段階に割り当てた AC を、最も遅い段階で数えること。「R1〜R3」の AC が、R3 まで検査されず、R1 の
//   完了確認を、試験のない AC が通り抜ける。最も早い段階から数える。
// - TR-03 で、試験が通るか（合否）を見ること。試験を動かすのは、試験の道具と CI の仕事。ここは、確かめる試験が、動かす
//   ものとして宣言されているかだけを見る。AC の主な層（対応表§4）の試験があるかも、上の層の突き合わせと同じ理由で、見ない。
//   UT・PT・MT の試験も、AC のタグがあれば、AC を確かめる試験に数える。
// - TR-03 を、読めない試験や、形の違う AC タグがあるときに、止めること。どの AC を指すつもりかは、分からない。止めず、
//   先に直すよう添える。数えなかった試験の一覧には、上限を付けない。1つの AC に付く試験は、少ない。

/** 規則の番号（テスト計画書§10）。 */
export const RULES = ['TR-01', 'TR-02', 'TR-03', 'TR-04', 'TR-05'] as const;
export type Rule = (typeof RULES)[number];

/** AC のタグ（か、@spike・@env）を求める層：製品の振る舞いを、外から確かめる層（TR-01）。 */
export const TAGGED_LAYERS: readonly Layer[] = ['UI', 'VRT', 'EC', 'E2E', 'PKG', 'PERF'];

export interface Problem {
  readonly rule: Rule;
  /** 場所（ファイルと行）から始まる、直す人が読む文。規則の番号は含めない。 */
  readonly message: string;
}

/** 対応表§4の、AC の行のうち、TR-03 が使う分：AC の番号と、割り当てた段階。 */
export interface StagedAc {
  readonly id: string;
  readonly stages: readonly Stage[];
}

export interface Input {
  /** 置き場所で層が決まる試験のファイル（discoverRepositoryTests の files）。 */
  readonly files: readonly DiscoveredFile[];
  /** 試験の名前だが、置き場所が決まっていないファイル（同じく misplaced）。 */
  readonly misplaced: readonly string[];
  /** 要件定義書にある AC の番号。空は、要件定義書が読めていないことを表す。 */
  readonly knownAcs: readonly string[];
  /** 対応表§4の AC の行。空は、読めていないことを表す（TR-03 は、見ない）。 */
  readonly acRows: readonly StagedAc[];
  /** 対応表の「現在の段階」。「なし」は、TR-03 を見ない。 */
  readonly currentStage: CurrentStage;
}

export interface Result {
  /** 規則の番号の順。同じ規則の中では、渡されたファイルの順、書いた行の順。 */
  readonly problems: readonly Problem[];
  readonly fileCount: number;
  /** 試験（test・it）の宣言の数。describe は数えない。動かさない試験も数える。 */
  readonly testCount: number;
  /** TR-03 が検査した AC の数（現在の段階までに割り当てた AC）。検査しなかったときは 0。 */
  readonly dueAcCount: number;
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
// TR-03：テストのない AC
// ---------------------------------------------------------------------------------------------

/** AC を確かめる試験に数えない印（テスト計画書§11）。理由を示す順。 */
const UNCOUNTED_MARKERS = ['quarantine', 'spike', 'env'] as const satisfies readonly Marker[];

const UNREADABLE_HINT =
  '。タイトルが読めない試験か、形の違う AC タグがあります。TR-04・TR-02 を、先に直してください';

function acIdsOf(test: DiscoveredTest): string[] {
  return test.tags.flatMap((tag) => (tag.kind === 'ac' ? [tag.id] : []));
}

/** 試験を、AC を確かめる試験に数えない理由。数えるなら、空。 */
function uncountedReasons(test: DiscoveredTest): string[] {
  return [
    ...(test.skipped ? ['動かさない'] : []),
    ...UNCOUNTED_MARKERS.filter((marker) => test.markers.includes(marker)).map(
      (marker) => `@${marker}`,
    ),
  ];
}

/** AC に割り当てた段階のうち、最も早いもの。 */
function startStageOf(ac: StagedAc): Stage | undefined {
  return STAGES.find((stage) => ac.stages.includes(stage));
}

function checkUntested(
  files: readonly DiscoveredFile[],
  acRows: readonly StagedAc[],
  currentStage: CurrentStage,
): { readonly messages: string[]; readonly dueAcCount: number } {
  // 「なし」は、段階の並び（STAGES）にないので、この行を消しても、あとの比べ方で、どの AC も検査しない結果になる。
  // それでも、ここで返す。「検査しない」と読めるほうが、読み違えにくく、段階の型も、R1・R2・R3 に絞れるため
  if (currentStage === NO_STAGE) return { messages: [], dueAcCount: 0 };
  const last = STAGES.indexOf(currentStage);
  const due = acRows.flatMap((ac) => {
    const start = startStageOf(ac);
    return start !== undefined && STAGES.indexOf(start) <= last ? [{ id: ac.id, start }] : [];
  });
  const declarations = declarationsOf(files);
  const tests = declarations.filter((declaration) => declaration.kind === 'test');
  const counted = new Set(
    tests.filter((test) => uncountedReasons(test).length === 0).flatMap(acIdsOf),
  );
  const unreadable = declarations.some(
    (declaration) =>
      declaration.unreadableTitle || declaration.tags.some((tag) => tag.kind === 'bad-ac'),
  );
  const messages = due
    .filter(({ id }) => !counted.has(id))
    .map(({ id, start }) => {
      // この AC のタグがある試験は、数えた試験に1つもない（数えた試験にあれば、ここへ来ない）ので、
      // タグがあるだけで、数えなかった試験になる
      const notCounted = tests
        .filter((test) => acIdsOf(test).includes(id))
        .map((test) => `${placeOf(test)}（${uncountedReasons(test).join('・')}）`);
      return [
        `${id}（${start} から）：現在の段階 ${currentStage} までに割り当てた AC ですが、@${id} のタグがあって、動かしている試験が、1つもありません`,
        notCounted.length === 0 ? '' : `。数えなかった試験：${notCounted.join('、')}`,
        unreadable ? UNREADABLE_HINT : '',
      ].join('');
    });
  return { messages, dueAcCount: due.length };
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
  const untested = checkUntested(input.files, input.acRows, input.currentStage);
  const groups: readonly (readonly [Rule, readonly string[]])[] = [
    ['TR-01', checkUntagged(input.files)],
    ['TR-02', checkTags(input.files, known)],
    ['TR-03', untested.messages],
    ['TR-04', checkReadable(input.files)],
    ['TR-05', checkMisplaced(input.misplaced)],
  ];
  return {
    problems: groups.flatMap(([rule, messages]) => messages.map((message) => ({ rule, message }))),
    fileCount: input.files.length,
    testCount: declarationsOf(input.files).filter((declaration) => declaration.kind === 'test')
      .length,
    dueAcCount: untested.dueAcCount,
  };
}
