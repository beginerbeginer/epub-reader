// 試験のタグの書き方と、置き場所からの層の決め方（テスト計画書§2・§10）。
// 試験の見つけ方（discover-tests.ts）と、追跡の検査（check-traceability.ts）が、同じ語彙を使うための部品。
// 試験は scripts/traceability-vocabulary.test.ts。
//
// 読むのは、タイトルの文字列と、パスの文字列だけ。ファイルを開かず、要件定義書も読まない。
//
// 次のことは、あえてやらなかった。
// - タグが指す AC が、要件定義書にあるかどうかは、調べない。ここで決めるのは、書き方（形）だけ。AC の有無を
//   調べるには、要件定義書を読む必要があり、それはタグの検査（M0-08b2）の仕事にした。この部品は、文書にも
//   ファイルにも触れない、純粋な関数だけにしておく。
// - 置き場所の規則を、試験を動かす道具の設定（vitest.config.ts、playwright.config.ts）から読まない。設定を読み込むと、
//   道具（Vitest、Playwright）の読み込みが、検査の中に入る。規則は、ここに書き写した。写しが設定と合っていることは、
//   試験が、本物の設定を読んで確かめる（試験の側に置けば、設定が変わったときに、検査ではなく試験が落ちる）。
// - 印の大文字小文字を、見逃さない。`@Spike` を「ただの別の語」として黙って通すと、不安定な試験を外したつもりの
//   `@Quarantine` が、外れないまま数えられる。印の綴りの違いは、「形の違う印」として区別して返す。
// - パスの区切りは、`/` だけ。Windows の `\` は読まない。このリポジトリは macOS 専用で、パスは、根からの相対で、
//   `/` 区切りで渡す。

/** 試験の層（テスト計画書§2）。 */
export const LAYERS = ['UT', 'PT', 'MT', 'UI', 'VRT', 'EC', 'E2E', 'PKG', 'PERF'] as const;
export type Layer = (typeof LAYERS)[number];

/** 段階（要件定義書§3.3）。順に進む。 */
export const STAGES = ['R1', 'R2', 'R3'] as const;
export type Stage = (typeof STAGES)[number];

/** 「現在の段階」が、まだどの段階も始まっていないときの値（対応表の冒頭の表。テスト計画書§10）。 */
export const NO_STAGE = 'なし';

/** 「現在の段階」に書ける値：段階（R1・R2・R3）か、「なし」。 */
export const CURRENT_STAGES = [...STAGES, NO_STAGE] as const;
export type CurrentStage = (typeof CURRENT_STAGES)[number];

export function isCurrentStage(value: string): value is CurrentStage {
  return (CURRENT_STAGES as readonly string[]).includes(value);
}

/**
 * 印（タイトルに書く、AC 以外のタグ。テスト計画書§10・§11）。
 * - spike：技術スパイク（docs/06）。合格したらタグを外して、本番の試験にする
 * - env：試験の実行環境の確認（製品の振る舞いを確かめる試験ではない）
 * - quarantine：不安定な試験を、最長14日、合否から外す
 */
export const MARKERS = ['spike', 'env', 'quarantine'] as const;
export type Marker = (typeof MARKERS)[number];

/** タイトルの中のタグ。`text` は、`@` を含めて、書いたとおりの文字列。 */
export type Tag =
  /** `@AC-NN`（NN は2桁）。`id` は `AC-NN`。 */
  | { readonly kind: 'ac'; readonly id: string }
  | { readonly kind: 'marker'; readonly name: Marker }
  /** `@AC` か `@ac` で始まるのに、`@AC-NN` の形でない語（`@AC-1`、`@ac-01` など）。 */
  | { readonly kind: 'bad-ac'; readonly text: string }
  /** 印の、大文字小文字だけが違う語（`@Spike` など）。 */
  | { readonly kind: 'bad-marker'; readonly text: string }
  /** ほかの語。読むが、検査しない。 */
  | { readonly kind: 'other'; readonly text: string };

const AC_TAG = /^AC-\d{2}$/;
// 「AC」の書き間違いに見えるもの：ac の直後が、語の終わり・ハイフン・下線・数字（acme・account・actor は、別の語）
const AC_LIKE = /^ac(?:$|[-_\d])/i;
// 語の文字（英数字・下線）の直後でない `@` から始まる、英字で始まる語。日本語の文字のすぐ後ろの `@` は、タグ
const TAG_WORD = /(?<!\w)@([A-Za-z][\w-]*)/g;

function isMarker(name: string): name is Marker {
  return (MARKERS as readonly string[]).includes(name);
}

/** 試験のタイトルから、タグを、書いた順に読む（重複もそのまま）。 */
export function parseTags(title: string): Tag[] {
  return [...title.matchAll(TAG_WORD)].map((match): Tag => {
    const name = match[1] ?? '';
    const text = `@${name}`;
    if (AC_TAG.test(name)) return { kind: 'ac', id: name };
    if (AC_LIKE.test(name)) return { kind: 'bad-ac', text };
    if (isMarker(name)) return { kind: 'marker', name };
    if (isMarker(name.toLowerCase())) return { kind: 'bad-marker', text };
    return { kind: 'other', text };
  });
}

export type NotReadPlace = 'scripts' | 'fixtures-build' | 'local-only';

/** 試験のファイルの置き場所が、何を意味するか。 */
export type TestFilePlace =
  /** 置き場所で層が決まり、その層の道具が動かす試験。 */
  | { readonly kind: 'layer'; readonly layer: Layer }
  /** 読まない場所：開発用スクリプトの試験（scripts/、tests/fixtures/build/）と、手持ちの本の試験（tests/local-only/）。 */
  | { readonly kind: 'not-read'; readonly place: NotReadPlace }
  /** 試験の名前のファイルだが、置き場所が決まっていない（どの道具も動かさない）。 */
  | { readonly kind: 'misplaced' }
  /** 試験のファイルの名前ではない。 */
  | { readonly kind: 'not-test' };

// 試験のファイルの名前。Playwright の既定（`**/*.@(spec|test).?(c|m)[jt]s?(x)`）と同じ
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

const NOT_READ_PLACES: readonly (readonly [string, NotReadPlace])[] = [
  ['scripts/', 'scripts'],
  ['tests/fixtures/build/', 'fixtures-build'],
  ['tests/local-only/', 'local-only'],
];

function layerOf(path: string): Layer | undefined {
  // Vitest（vitest.config.ts）は、tests/unit/ と tests/main/ の *.test.ts だけを動かす
  if (path.startsWith('tests/unit/')) {
    if (!path.endsWith('.test.ts')) return undefined;
    return path.endsWith('.prop.test.ts') ? 'PT' : 'UT';
  }
  if (path.startsWith('tests/main/')) return path.endsWith('.test.ts') ? 'MT' : undefined;
  // Playwright（playwright.config.ts）：ui は *.vrt.spec.ts を除き、vrt は *.vrt.spec.ts だけを動かす
  if (path.startsWith('tests/ui/')) return path.endsWith('.vrt.spec.ts') ? 'VRT' : 'UI';
  if (path.startsWith('tests/engine/')) return 'EC';
  if (path.startsWith('tests/e2e/')) return 'E2E';
  // 配布物と性能は、試験を動かす設定がまだ無い（M3-18）。名前は、Playwright と同じものを受ける
  if (path.startsWith('tests/package/')) return 'PKG';
  if (path.startsWith('tests/perf/')) return 'PERF';
  return undefined;
}

/**
 * 根からの相対パス（`/` 区切り）から、試験のファイルの置き場所を決める（テスト計画書§2・§10）。
 * 試験のファイルの名前（`*.test.*`・`*.spec.*`）でなければ、`not-test`。
 */
export function classifyTestFile(path: string): TestFilePlace {
  if (!TEST_FILE.test(path)) return { kind: 'not-test' };
  for (const [prefix, place] of NOT_READ_PLACES) {
    if (path.startsWith(prefix)) return { kind: 'not-read', place };
  }
  const layer = layerOf(path);
  return layer === undefined ? { kind: 'misplaced' } : { kind: 'layer', layer };
}
