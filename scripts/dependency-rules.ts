import type { ESLint, Linter, Rule } from 'eslint';
import globals from 'globals';
import { builtinModules } from 'node:module';
import path from 'node:path';

// 依存の向きの規則 D-01〜D-06（詳細設計§3.1）を ESLint で検査する。
//
// import の行き先は、指定文字列を import 元のファイルからの相対パスとして解決し、
// どの層のファイルかを決めて判定する。行き先の層が決まれば、次の2通りの書き方ができる。
//  - 許可リスト（domain・application）：自層と明示した層だけを import してよい。新しいディレクトリや
//    renderer のエントリーポイントのような「禁止リストに載っていない場所」も、既定で禁止になる
//  - 禁止リスト（それ以外）：決めた層だけを import できない
//
// 採らなかった方式と理由：
//  - ESLint 標準の no-restricted-imports の gitignore 形式の指定。文字列の見た目で判定するので、
//    相対パスの深さが分からず許可リストを書けない。さらに import() や typeof import()、require() は
//    別の仕組みで検査する必要があり、書き方が増えるたびに抜け道が見つかった
//  - eslint-plugin-boundaries。型情報なしの仮ファイルでも実ファイルでも違反を検出できず、
//    動きを読み切れなかった
//  - eslint-plugin-import 系の no-restricted-paths。パスの解決のために、リゾルバーなどの依存が
//    増える。必要な解決は path.resolve だけで済むので、自前の規則にした
//  - TypeScript のモジュール解決で行き先を決める方式。tsconfig のパス別名（alias）も扱えるが、
//    型情報つきの検査になり遅い。別名を導入するときに、この規則を見直す（既知の限界）
//
// モジュールを指す書き方は、1か所（collect の各ハンドラー）ですべて集める。新しい書き方が見つかったら、
// ここにハンドラーを足し、試験を先に書く。

type Kind =
  | 'shared'
  | 'domain'
  | 'application'
  | 'adapters'
  | 'foliateAdapter'
  | 'state'
  | 'ui'
  | 'renderer'
  | 'main'
  | 'preload'
  | 'vendor'
  | 'node'
  | 'electron'
  | 'react'
  | 'package'
  | 'other';

interface ZoneOptions {
  // 規則の番号。動的 import の指定が文字列リテラルでないときの文言に使う
  readonly label: string;
  // 指定すると、ここに挙げた層以外はすべて禁止になる（許可リスト）
  readonly allow?: readonly Kind[];
  readonly allowMessage?: string;
  // 層ごとの禁止の文言（禁止リスト）
  readonly deny: Readonly<Partial<Record<Kind, string>>>;
}

interface Zone {
  readonly files: readonly string[];
  readonly options: ZoneOptions;
  readonly globals?: { readonly names: readonly string[]; readonly message: string };
}

const within = (rel: string, dir: string): boolean => rel === dir || rel.startsWith(`${dir}/`);

// リポジトリのルートからの相対パス（/ 区切り）で、どの層のファイルかを決める。
function classifyPath(rel: string): Kind {
  if (within(rel, 'src/shared')) return 'shared';
  if (within(rel, 'src/main')) return 'main';
  if (within(rel, 'src/preload')) return 'preload';
  if (within(rel, 'vendor')) return 'vendor';
  if (within(rel, 'src/renderer')) {
    if (within(rel, 'src/renderer/domain')) return 'domain';
    if (within(rel, 'src/renderer/application')) return 'application';
    if (within(rel, 'src/renderer/adapters/foliate')) return 'foliateAdapter';
    if (within(rel, 'src/renderer/adapters')) return 'adapters';
    if (within(rel, 'src/renderer/state')) return 'state';
    if (within(rel, 'src/renderer/ui')) return 'ui';
    return 'renderer';
  }
  return 'other';
}

function packageName(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier);
}

function classifySpecifier(specifier: string, filename: string, cwd: string): Kind {
  if (specifier.startsWith('.') || path.isAbsolute(specifier)) {
    const resolved = path.resolve(path.dirname(filename), specifier);
    return classifyPath(path.relative(cwd, resolved).split(path.sep).join('/'));
  }
  if (specifier.startsWith('node:') || builtinModules.includes(specifier)) return 'node';
  const name = packageName(specifier);
  if (builtinModules.includes(name)) return 'node';
  if (name === 'electron') return 'electron';
  if (name === 'react' || name === 'react-dom') return 'react';
  // foliate-js は vendor/foliate-js と同じものなので、同じ扱いにする（D-04）
  if (name === 'foliate-js') return 'vendor';
  return 'package';
}

interface LooseNode {
  readonly type?: unknown;
  readonly value?: unknown;
  readonly source?: unknown;
  readonly argument?: unknown;
  readonly parameter?: unknown;
  readonly literal?: unknown;
  readonly moduleReference?: unknown;
  readonly expression?: unknown;
  readonly callee?: unknown;
  readonly arguments?: unknown;
  readonly object?: unknown;
  readonly property?: unknown;
  readonly meta?: unknown;
  readonly name?: unknown;
  readonly computed?: unknown;
}

// TypeScript 固有の構文（TSImportType など）は ESLint の型に無いので、必要な項目だけを緩く読む。
const loose = (node: unknown): LooseNode | undefined =>
  typeof node === 'object' && node !== null ? node : undefined;

const stringLiteral = (node: unknown): string | undefined => {
  const n = loose(node);
  return n?.type === 'Literal' && typeof n.value === 'string' ? n.value : undefined;
};

const layerImports: Rule.RuleModule = {
  meta: {
    type: 'problem',
    schema: [
      {
        type: 'object',
        properties: {
          label: { type: 'string' },
          allow: { type: 'array', items: { type: 'string' } },
          allowMessage: { type: 'string' },
          deny: { type: 'object', additionalProperties: { type: 'string' } },
        },
        required: ['label', 'deny'],
        additionalProperties: false,
      },
    ],
    messages: {
      restricted: '{{message}}（import 先：{{specifier}}）',
      nonLiteral:
        '{{label}} import() と require() の指定は文字列リテラルで書く（依存の向きを検査できないため）',
      glob: '{{label}} import.meta.glob は使わない（import 先を検査できないため。import を並べて書く）',
    },
  },
  create(context) {
    const options = context.options[0] as ZoneOptions;
    const filename = context.filename;
    const cwd = context.cwd;

    const check = (node: Rule.Node, specifier: string): void => {
      const kind = classifySpecifier(specifier, filename, cwd);
      const denied = options.deny[kind];
      if (denied !== undefined) {
        context.report({ node, messageId: 'restricted', data: { message: denied, specifier } });
        return;
      }
      if (options.allow && !options.allow.includes(kind)) {
        context.report({
          node,
          messageId: 'restricted',
          data: { message: options.allowMessage ?? options.label, specifier },
        });
      }
    };

    const checkSource = (node: Rule.Node, source: unknown): void => {
      const specifier = stringLiteral(source);
      if (specifier !== undefined) check(node, specifier);
    };

    return {
      // import x from '...'、import type、import '...'
      ImportDeclaration(node) {
        checkSource(node, node.source);
      },
      // export { x } from '...'、export * from '...'、export * as ns from '...'
      ExportNamedDeclaration(node) {
        checkSource(node, node.source);
      },
      ExportAllDeclaration(node) {
        checkSource(node, node.source);
      },
      // import('...')。指定が文字列リテラルでないものは、行き先を検査できない
      ImportExpression(node) {
        const specifier = stringLiteral(node.source);
        if (specifier === undefined) {
          context.report({ node, messageId: 'nonLiteral', data: { label: options.label } });
        } else {
          check(node, specifier);
        }
      },
      // 型の import 式：typeof import('...')、import('...').Type
      TSImportType(node: Rule.Node) {
        const n = loose(node);
        const argument = loose(n?.argument ?? n?.parameter);
        if (argument?.type === 'TSLiteralType') checkSource(node, argument.literal);
      },
      // import x = require('...')
      TSImportEqualsDeclaration(node: Rule.Node) {
        const reference = loose(loose(node)?.moduleReference);
        if (reference?.type === 'TSExternalModuleReference')
          checkSource(node, reference.expression);
      },
      CallExpression(node) {
        const callee = loose(node.callee);
        if (callee?.type !== 'Identifier' || callee.name !== 'require') return;
        const [first] = node.arguments;
        if (first === undefined) return;
        const specifier = stringLiteral(first);
        if (specifier === undefined) {
          context.report({ node, messageId: 'nonLiteral', data: { label: options.label } });
        } else {
          check(node, specifier);
        }
      },
      // Vite の import.meta.glob('...')：パターンに当たるファイルをまとめて import する
      MemberExpression(node) {
        const object = loose(node.object);
        const property = loose(node.property);
        if (object?.type !== 'MetaProperty') return;
        if (node.computed || property?.name !== 'glob') return;
        if (loose(object.meta)?.name !== 'import' || loose(object.property)?.name !== 'meta') {
          return;
        }
        context.report({ node, messageId: 'glob', data: { label: options.label } });
      },
    };
  },
};

const pluginName = 'epub-reader';
const plugin: ESLint.Plugin = { rules: { 'layer-imports': layerImports } };

// DOM と Node.js の全域変数は、手で並べず globals パッケージの一覧から作る。手で並べた一覧は
// DOMParser や MutationObserver を取りこぼした。ブラウザーと Node.js の両方にあるもの
// （URL、TextEncoder、structuredClone、console、setTimeout など）は、純粋な層でも使うので禁止しない。
const nodeGlobalNames = new Set(Object.keys(globals.node));
const browserGlobalNames = new Set(Object.keys(globals.browser));
const domOnlyGlobals = [...browserGlobalNames].filter((name) => !nodeGlobalNames.has(name));
const nodeOnlyGlobals = [...nodeGlobalNames].filter((name) => !browserGlobalNames.has(name));
// globalThis・self・global を経由すると、上の全域変数を名前なしで取り出せてしまう。
// 純粋な層では、これらの使用自体を禁止する。
const globalObjects = ['globalThis', 'self', 'global'];
const pureGlobals = [...new Set([...domOnlyGlobals, ...nodeOnlyGlobals, ...globalObjects])];

const deny = (kinds: readonly Kind[], message: string): Readonly<Partial<Record<Kind, string>>> =>
  Object.fromEntries(kinds.map((kind) => [kind, message]));

const rendererKinds: readonly Kind[] = [
  'domain',
  'application',
  'adapters',
  'foliateAdapter',
  'state',
  'ui',
  'renderer',
];

const d04 = deny(
  ['vendor'],
  'D-04 foliate-js を import してよいのは renderer/adapters/foliate だけ（詳細設計§3.1・§3.3）',
);
const d05Renderer = deny(
  ['main', 'preload'],
  'D-05 renderer は main・preload を import できない。共有物は shared に置く',
);

// 拡張子を変えるだけで規則を回避できないように、TypeScript 系と JavaScript 系のすべてを対象にする。
// src に JavaScript を置く予定はないが、置かれたときに検査の外になるほうが危険なため。
const ts = '*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}';

// 広いゾーンを先に、狭いゾーンを後に置く。ESLint は、同じファイルに複数のブロックが当たると
// 規則の設定を合成せず、後のブロックで丸ごと置き換える。そのため、各ゾーンが必要な検査をすべて持つ。
const zones: readonly Zone[] = [
  {
    // src の未知のディレクトリ（まだ層が決まっていない場所）。ここを経由すると、shared・main・preload・
    // domain などが禁止している依存を、1つ挟んで回避できてしまう。そのため、shared と外部パッケージだけを
    // 許可リストにして、新しいディレクトリを作るときに、設計書と規則へ層を足すよう促す
    files: [`src/**/${ts}`],
    options: {
      label: 'D-04',
      allow: ['shared', 'package'],
      allowMessage:
        '未知のディレクトリは shared と外部パッケージだけを import できる。新しいディレクトリを作るときは、設計書（docs/03 §3）と scripts/dependency-rules.ts に層を足す',
      deny: d04,
    },
  },
  {
    // adapters 直下のファイル、foliate 以外のアダプタ、エントリーポイント、styles など。
    // foliate-js を import できない（D-04）、main・preload を import できない（D-05）
    files: [`src/renderer/**/${ts}`],
    options: { label: 'D-04・D-05', deny: { ...d04, ...d05Renderer } },
  },
  {
    // D-01 domain は shared 以外を import しない
    files: [`src/renderer/domain/**/${ts}`],
    options: {
      label: 'D-01',
      allow: ['domain', 'shared'],
      allowMessage:
        'D-01 domain は自層と shared だけを import できる（外部パッケージ・Electron・React・Node.js・foliate-js・ほかの層・エントリーポイントは使えない）',
      deny: {},
    },
    globals: {
      names: pureGlobals,
      message:
        'D-01 domain は DOM・Node.js を使えない（globalThis・self・global 経由も禁止。純粋な規則だけを置く）',
    },
  },
  {
    // D-02 application は domain・ports・shared だけを import する（ports は application の中にある）
    files: [`src/renderer/application/**/${ts}`],
    options: {
      label: 'D-02',
      allow: ['application', 'domain', 'shared'],
      allowMessage:
        'D-02 application は自層（ports を含む）と domain・shared だけを import できる（外部パッケージ・ほかの層・エントリーポイントは使えない）',
      deny: {},
    },
    globals: {
      names: pureGlobals,
      message:
        'D-02 application は DOM・Node.js を直接使えない（ポートを通す。globalThis・self・global 経由も禁止）',
    },
  },
  {
    // D-03 ui と state は adapters を直接 import しない
    files: [`src/renderer/ui/**/${ts}`, `src/renderer/state/**/${ts}`],
    options: {
      label: 'D-03・D-04・D-05',
      deny: {
        ...deny(
          ['adapters', 'foliateAdapter'],
          'D-03 ui・state は adapters を直接 import できない。アダプタは起動時に組み立てて注入する（詳細設計§11.1）',
        ),
        ...d04,
        ...d05Renderer,
      },
    },
  },
  {
    // adapters/foliate は foliate-js を import してよい（D-04 の例外）
    files: [`src/renderer/adapters/foliate/**/${ts}`],
    options: { label: 'D-05', deny: d05Renderer },
  },
  {
    // D-05 main は renderer・preload を import しない
    files: [`src/main/**/${ts}`],
    options: {
      label: 'D-04・D-05',
      deny: {
        ...deny(
          [...rendererKinds, 'preload'],
          'D-05 main は renderer・preload を import できない。共有物は shared に置く',
        ),
        ...d04,
      },
    },
  },
  {
    // D-05 preload は renderer・main を import しない（shared だけ）
    files: [`src/preload/**/${ts}`],
    options: {
      label: 'D-04・D-05',
      deny: {
        ...deny(
          [...rendererKinds, 'main'],
          'D-05 preload は renderer・main を import できない。共有物は shared に置く',
        ),
        ...d04,
      },
    },
  },
  {
    // D-06 shared は Node.js にも DOM にも依存しない
    files: [`src/shared/**/${ts}`],
    options: {
      label: 'D-06',
      deny: {
        ...deny(
          ['node', 'electron', 'react'],
          'D-06 shared は Node.js・Electron・DOM（React を含む）に依存できない',
        ),
        ...deny(
          ['main', 'preload', ...rendererKinds],
          'D-06 shared は main・preload・renderer を import できない',
        ),
        ...d04,
      },
    },
    globals: {
      names: pureGlobals,
      message:
        'D-06 shared は Node.js にも DOM にも依存できない（globalThis・self・global 経由も禁止）',
    },
  },
];

export const dependencyRules: Linter.Config[] = zones.map((zone) => ({
  files: [...zone.files],
  plugins: { [pluginName]: plugin },
  rules: {
    [`${pluginName}/layer-imports`]: ['error', zone.options],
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
