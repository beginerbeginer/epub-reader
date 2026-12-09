import type { Linter } from 'eslint';
import { builtinModules } from 'node:module';

// 依存の向きの規則 D-01〜D-06（詳細設計§3.1）を、ESLint 標準の no-restricted-imports と
// no-restricted-globals で検査する。専用のプラグイン（eslint-plugin-boundaries）も試したが、
// 型情報なしの仮ファイルでは違反を検出できず、規則の動きを読み切れなかったため採らなかった。
// この方式は、import の指定文字列（相対パス）で層を見分ける。パス別名（alias）を導入するときは、
// 別名でも同じ検査が効くか、この規則と試験を見直すこと。
//
// ESLint は、同じファイルに複数のブロックが当たると、規則の設定を「合成」せず、後のブロックで
// 丸ごと置き換える。そのため、ゾーンごとに必要な検査をすべてまとめて渡す。

interface PatternGroup {
  readonly group: readonly string[];
  readonly message: string;
}

interface Zone {
  readonly files: readonly string[];
  readonly groups: readonly PatternGroup[];
  readonly globals?: { readonly names: readonly string[]; readonly message: string };
}

// 相対パスで層を指す指定。'../**/adapters' と '../**/adapters/**' は、何階層上でも当たる。
// './adapters/...'（同じ階層の下）は、その層そのものではないので当たらない。
const layer = (...names: readonly string[]): string[] =>
  names.flatMap((name) => [`../**/${name}`, `../**/${name}/**`]);

// 外部パッケージ（相対パスで始まらない指定）をすべて対象にする。
const anyPackage = ['**', '!.', '!./**', '!..', '!../**'];

const nodeBuiltins = builtinModules.flatMap((name) => [name, `${name}/**`]);
const foliatePackage = ['foliate-js', 'foliate-js/**'];
const vendorPath = layer('vendor');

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
const pureGlobals = [...domGlobals, ...nodeGlobals];

const d04: PatternGroup = {
  group: [...foliatePackage, ...vendorPath],
  message:
    'D-04 foliate-js を import してよいのは renderer/adapters/foliate だけ（詳細設計§3.1・§3.3）',
};
const d05Renderer: PatternGroup = {
  group: layer('main', 'preload'),
  message: 'D-05 renderer は main・preload を import できない。共有物は shared に置く',
};

const zones: readonly Zone[] = [
  {
    // D-01 domain は shared 以外を import しない
    files: ['src/renderer/domain/**/*.{ts,tsx}'],
    groups: [
      {
        group: anyPackage,
        message:
          'D-01 domain は shared 以外を import できない（外部パッケージ・Electron・React・Node.js・foliate-js は使えない）',
      },
      {
        group: layer('application', 'adapters', 'state', 'ui', 'main', 'preload', 'vendor'),
        message: 'D-01 domain は shared 以外を import できない',
      },
    ],
    globals: {
      names: pureGlobals,
      message: 'D-01 domain は DOM・Node.js を使えない（純粋な規則だけを置く）',
    },
  },
  {
    // D-02 application は domain・ports・shared だけを import する
    files: ['src/renderer/application/**/*.{ts,tsx}'],
    groups: [
      {
        group: anyPackage,
        message:
          'D-02 application は domain・ports・shared だけを import できる（外部パッケージは使えない）',
      },
      {
        group: layer('adapters', 'state', 'ui', 'main', 'preload', 'vendor'),
        message: 'D-02 application は domain・ports・shared だけを import できる',
      },
    ],
    globals: {
      names: pureGlobals,
      message: 'D-02 application は DOM・Node.js を直接使えない（ポートを通す）',
    },
  },
  {
    // D-03 ui と state は adapters を直接 import しない
    files: ['src/renderer/ui/**/*.{ts,tsx}', 'src/renderer/state/**/*.{ts,tsx}'],
    groups: [
      {
        group: layer('adapters'),
        message:
          'D-03 ui・state は adapters を直接 import できない。アダプタは起動時に組み立てて注入する（詳細設計§11.1）',
      },
      d04,
      d05Renderer,
    ],
  },
  {
    // D-04 foliate-js は adapters/foliate だけ。それ以外の adapters
    files: ['src/renderer/adapters/!(foliate)/**/*.{ts,tsx}'],
    groups: [d04, d05Renderer],
  },
  {
    // adapters/foliate は foliate-js を import してよい（D-04 の例外）
    files: ['src/renderer/adapters/foliate/**/*.{ts,tsx}'],
    groups: [d05Renderer],
  },
  {
    // renderer の入口（main.tsx）と styles。組み立ての場所なので adapters は import してよい
    files: ['src/renderer/*.{ts,tsx}', 'src/renderer/styles/**/*.{ts,tsx}'],
    groups: [d04, d05Renderer],
  },
  {
    // D-05 main は renderer を import しない
    files: ['src/main/**/*.ts'],
    groups: [
      {
        group: layer('renderer', 'preload'),
        message: 'D-05 main は renderer・preload を import できない。共有物は shared に置く',
      },
      d04,
    ],
  },
  {
    // D-05 preload は renderer・main を import しない（shared だけ）
    files: ['src/preload/**/*.ts'],
    groups: [
      {
        group: layer('renderer', 'main'),
        message: 'D-05 preload は renderer・main を import できない。共有物は shared に置く',
      },
      d04,
    ],
  },
  {
    // D-06 shared は Node.js にも DOM にも依存しない
    files: ['src/shared/**/*.ts'],
    groups: [
      {
        group: [
          'node:*',
          ...nodeBuiltins,
          'electron',
          'electron/**',
          'react',
          'react-dom/**',
          'react-dom',
        ],
        message: 'D-06 shared は Node.js・Electron・DOM（React を含む）に依存できない',
      },
      {
        group: layer('main', 'preload', 'renderer'),
        message: 'D-06 shared は main・preload・renderer を import できない',
      },
      d04,
    ],
    globals: {
      names: pureGlobals,
      message: 'D-06 shared は Node.js にも DOM にも依存できない',
    },
  },
];

export const dependencyRules: Linter.Config[] = zones.map((zone) => ({
  files: [...zone.files],
  rules: {
    'no-restricted-imports': [
      'error',
      { patterns: zone.groups.map((g) => ({ group: [...g.group], message: g.message })) },
    ],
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
