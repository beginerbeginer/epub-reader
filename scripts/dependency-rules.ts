import type { Linter } from 'eslint';
import { builtinModules } from 'node:module';

// 依存の向きの規則 D-01〜D-06（詳細設計§3.1）を、ESLint 標準の規則で検査する。
//  - 静的な import・再エクスポート：no-restricted-imports
//  - 動的な import()：no-restricted-syntax（上の規則は import() を検査しないため）
//  - DOM・Node.js の全域変数：no-restricted-globals（globalThis・self・global 経由も禁止）
// 専用のプラグイン（eslint-plugin-boundaries）も試したが、型情報なしの仮ファイルでは違反を検出できず、
// 規則の動きを読み切れなかったため採らなかった。
// この方式は、import の指定文字列（相対パス）で層を見分ける。パス別名（alias）を導入するときは、
// 別名でも同じ検査が効くか、この規則と試験を見直すこと。
//
// ESLint は、同じファイルに複数のブロックが当たると、規則の設定を「合成」せず、後のブロックで
// 丸ごと置き換える。そのため、ゾーンごとに必要な検査をすべてまとめて渡す。
// 広いゾーンを先に、狭いゾーンを後に置く（後のゾーンが優先される）。

interface PatternGroup {
  // 静的な import 用（gitignore 形式）。
  readonly group: readonly string[];
  // 動的な import() 用。group と同じ範囲を表す正規表現（import の指定文字列に対して）。
  readonly regex: string;
  readonly message: string;
}

interface Zone {
  // 規則の番号。動的 import の指定が文字列リテラルでないときの文言に使う。
  readonly label: string;
  readonly files: readonly string[];
  readonly groups: readonly PatternGroup[];
  readonly globals?: { readonly names: readonly string[]; readonly message: string };
}

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 相対パスで層を指す指定。'../**/adapters' と '../**/adapters/**' は、何階層上でも当たる。
// './adapters/...'（同じ階層の下）は、その層そのものではないので当たらない。
const layer = (...names: readonly string[]): { group: string[]; regex: string } => ({
  group: names.flatMap((name) => [`../**/${name}`, `../**/${name}/**`]),
  regex: `^\\.\\./(?:.*/)?(?:${names.map(escapeRegex).join('|')})(?:/.*)?$`,
});

// 外部パッケージ（相対パスで始まらない指定）をすべて対象にする。
const anyPackage = {
  group: ['**', '!.', '!./**', '!..', '!../**'],
  regex: '^[^.]',
};

const packageNames = (names: readonly string[]): { group: string[]; regex: string } => ({
  group: names.flatMap((name) => [name, `${name}/**`]),
  regex: `^(?:${names.map(escapeRegex).join('|')})(?:/.*)?$`,
});

const foliatePackage = packageNames(['foliate-js']);
const vendorPath = layer('vendor');
const nodePackages = {
  group: ['node:*', ...builtinModules.flatMap((name) => [name, `${name}/**`])],
  regex: `^(?:node:.*|(?:${builtinModules.map(escapeRegex).join('|')})(?:/.*)?)$`,
};
const electronAndDom = packageNames(['electron', 'react', 'react-dom']);

const domGlobals = [
  'window',
  'document',
  'navigator',
  'location',
  'history',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'HTMLElement',
  'Element',
  'MouseEvent',
  'KeyboardEvent',
] as const;
const nodeGlobals = ['process', 'Buffer', 'require', '__dirname', '__filename', 'module'] as const;
// globalThis・self・global を経由すると、上の全域変数を名前なしで取り出せてしまう。
// 純粋な規則を置く場所では、これらの使用自体を禁止する。
const globalObjects = ['globalThis', 'self', 'global'] as const;
const pureGlobals = [...domGlobals, ...nodeGlobals, ...globalObjects];

const group = (
  parts: readonly { group: readonly string[]; regex: string }[],
  message: string,
): PatternGroup => ({
  group: parts.flatMap((p) => p.group),
  regex: parts.map((p) => `(?:${p.regex})`).join('|'),
  message,
});

const d04 = group(
  [foliatePackage, vendorPath],
  'D-04 foliate-js を import してよいのは renderer/adapters/foliate だけ（詳細設計§3.1・§3.3）',
);
const d05Renderer = group(
  [layer('main', 'preload')],
  'D-05 renderer は main・preload を import できない。共有物は shared に置く',
);

const rendererTs = '*.{ts,tsx}';

const zones: readonly Zone[] = [
  {
    // どのゾーンにも当たらない場所（新しいディレクトリ）でも、最低限の規則を効かせる
    label: 'D-04',
    files: [`src/**/${rendererTs}`],
    groups: [d04],
  },
  {
    label: 'D-04・D-05',
    files: [`src/renderer/**/${rendererTs}`],
    groups: [d04, d05Renderer],
  },
  {
    // D-01 domain は shared 以外を import しない
    label: 'D-01',
    files: [`src/renderer/domain/**/${rendererTs}`],
    groups: [
      group(
        [anyPackage],
        'D-01 domain は shared 以外を import できない（外部パッケージ・Electron・React・Node.js・foliate-js は使えない）',
      ),
      group(
        [layer('application', 'adapters', 'state', 'ui', 'main', 'preload', 'vendor')],
        'D-01 domain は shared 以外を import できない',
      ),
    ],
    globals: {
      names: pureGlobals,
      message:
        'D-01 domain は DOM・Node.js を使えない（globalThis・self・global 経由も禁止。純粋な規則だけを置く）',
    },
  },
  {
    // D-02 application は domain・ports・shared だけを import する
    label: 'D-02',
    files: [`src/renderer/application/**/${rendererTs}`],
    groups: [
      group(
        [anyPackage],
        'D-02 application は domain・ports・shared だけを import できる（外部パッケージは使えない）',
      ),
      group(
        [layer('adapters', 'state', 'ui', 'main', 'preload', 'vendor')],
        'D-02 application は domain・ports・shared だけを import できる',
      ),
    ],
    globals: {
      names: pureGlobals,
      message:
        'D-02 application は DOM・Node.js を直接使えない（ポートを通す。globalThis・self・global 経由も禁止）',
    },
  },
  {
    // D-03 ui と state は adapters を直接 import しない
    label: 'D-03・D-04・D-05',
    files: [`src/renderer/ui/**/${rendererTs}`, `src/renderer/state/**/${rendererTs}`],
    groups: [
      group(
        [layer('adapters')],
        'D-03 ui・state は adapters を直接 import できない。アダプタは起動時に組み立てて注入する（詳細設計§11.1）',
      ),
      d04,
      d05Renderer,
    ],
  },
  {
    // adapters 直下のファイルと、foliate 以外のアダプタ（D-04：foliate-js を import できない）
    label: 'D-04・D-05',
    files: [
      `src/renderer/adapters/${rendererTs}`,
      `src/renderer/adapters/!(foliate)/**/${rendererTs}`,
    ],
    groups: [d04, d05Renderer],
  },
  {
    // adapters/foliate は foliate-js を import してよい（D-04 の例外）
    label: 'D-05',
    files: [`src/renderer/adapters/foliate/**/${rendererTs}`],
    groups: [d05Renderer],
  },
  {
    // D-05 main は renderer を import しない
    label: 'D-04・D-05',
    files: ['src/main/**/*.ts'],
    groups: [
      group(
        [layer('renderer', 'preload')],
        'D-05 main は renderer・preload を import できない。共有物は shared に置く',
      ),
      d04,
    ],
  },
  {
    // D-05 preload は renderer・main を import しない（shared だけ）
    label: 'D-04・D-05',
    files: ['src/preload/**/*.ts'],
    groups: [
      group(
        [layer('renderer', 'main')],
        'D-05 preload は renderer・main を import できない。共有物は shared に置く',
      ),
      d04,
    ],
  },
  {
    // D-06 shared は Node.js にも DOM にも依存しない
    label: 'D-06',
    files: ['src/shared/**/*.ts'],
    groups: [
      group(
        [nodePackages, electronAndDom],
        'D-06 shared は Node.js・Electron・DOM（React を含む）に依存できない',
      ),
      group(
        [layer('main', 'preload', 'renderer')],
        'D-06 shared は main・preload・renderer を import できない',
      ),
      d04,
    ],
    globals: {
      names: pureGlobals,
      message:
        'D-06 shared は Node.js にも DOM にも依存できない（globalThis・self・global 経由も禁止）',
    },
  },
];

// esquery の正規表現は /.../ で書く。中の / は \/ にする。
const selectorRegex = (regex: string): string => `/${regex.replaceAll('/', '\\/')}/`;

function dynamicImportSelectors(zone: Zone): { selector: string; message: string }[] {
  return [
    ...zone.groups.map((g) => ({
      selector: `ImportExpression[source.value=${selectorRegex(g.regex)}]`,
      message: g.message,
    })),
    {
      // import(name) や import(`...${name}`) は、行き先を検査できない。文字列リテラルで書く。
      selector: "ImportExpression:not([source.type='Literal'])",
      message: `${zone.label} 動的 import の指定は文字列リテラルで書く（依存の向きを検査できないため）`,
    },
  ];
}

export const dependencyRules: Linter.Config[] = zones.map((zone) => ({
  files: [...zone.files],
  rules: {
    'no-restricted-imports': [
      'error',
      { patterns: zone.groups.map((g) => ({ group: [...g.group], message: g.message })) },
    ],
    'no-restricted-syntax': ['error', ...dynamicImportSelectors(zone)],
    ...(zone.globals
      ? {
          'no-restricted-globals': [
            'error',
            ...zone.globals.names.map((name) => ({ name, message: zone.globals?.message ?? '' })),
          ],
        }
      : {}),
  },
}));
