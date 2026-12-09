import { ESLint } from 'eslint';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import tseslint from 'typescript-eslint';
import { dependencyRules } from './dependency-rules.ts';

// 依存の向きの規則 D-01〜D-06（詳細設計§3.1）が、違反する見本で失敗し、守る見本で通ることを確かめる。
// 型情報は要らない規則なので、型情報なしの構成で、仮のファイル名の見本を検査する。
const root = fileURLToPath(new URL('..', import.meta.url));

async function lintCode(filePath: string, code: string) {
  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: [
      { files: ['**/*.{ts,tsx}'], languageOptions: { parser: tseslint.parser } },
      ...dependencyRules,
    ],
  });
  const [result] = await eslint.lintText(code, { filePath });
  assert.ok(result, '検査の結果が返らなかった');
  return result.messages;
}

interface Case {
  readonly title: string;
  readonly file: string;
  readonly code: string;
}

// 違反する見本：その規則の番号が、エラーの文言に含まれること。
function violates(rule: string, cases: readonly Case[]) {
  for (const c of cases) {
    test(`${rule}: ${c.title}は失敗する`, async () => {
      const messages = await lintCode(c.file, c.code);
      const hit = messages.find((m) => m.severity === 2 && m.message.includes(rule));
      assert.ok(hit, `${rule} のエラーが出なかった：${JSON.stringify(messages)}`);
    });
  }
}

// 守る見本：エラーが1件も出ないこと。
function complies(cases: readonly Case[]) {
  for (const c of cases) {
    test(`${c.title}は通る`, async () => {
      assert.deepEqual(await lintCode(c.file, c.code), []);
    });
  }
}

const domain = 'src/renderer/domain/ordering.ts';
const application = 'src/renderer/application/services/library.ts';
const ports = 'src/renderer/application/ports/storage.ts';
const ui = 'src/renderer/ui/App.tsx';
const state = 'src/renderer/state/store.ts';
const adapter = 'src/renderer/adapters/memory/storage.ts';
const foliateAdapter = 'src/renderer/adapters/foliate/engine.ts';
const main = 'src/main/storage/atomic.ts';
const preload = 'src/preload/index.ts';
const shared = 'src/shared/types/book.ts';

describe('D-01 domain は shared 以外を import しない', () => {
  violates('D-01', [
    {
      title: 'domain から adapters',
      file: domain,
      code: "import { a } from '../adapters/memory/storage';\nexport const x = a;\n",
    },
    {
      title: 'domain から application',
      file: domain,
      code: "import { a } from '../application/services/library';\nexport const x = a;\n",
    },
    {
      title: 'domain から ui',
      file: domain,
      code: "import { a } from '../ui/App';\nexport const x = a;\n",
    },
    {
      title: 'domain から state',
      file: domain,
      code: "import { a } from '../state/store';\nexport const x = a;\n",
    },
    {
      title: 'domain から Electron',
      file: domain,
      code: "import { app } from 'electron';\nexport const x = app;\n",
    },
    {
      title: 'domain から React',
      file: domain,
      code: "import { useState } from 'react';\nexport const x = useState;\n",
    },
    {
      title: 'domain から Node.js',
      file: domain,
      code: "import { join } from 'node:path';\nexport const x = join;\n",
    },
    {
      title: 'domain から foliate-js',
      file: domain,
      code: "import { View } from 'foliate-js/view.js';\nexport const x = View;\n",
    },
    {
      title: 'domain で DOM（document）',
      file: domain,
      code: 'export const x = document.title;\n',
    },
    {
      title: 'domain で DOM（window）',
      file: domain,
      code: 'export const x = window.innerWidth;\n',
    },
  ]);
  complies([
    {
      title: 'domain から shared',
      file: domain,
      code: "import type { Book } from '../../shared/types/book';\nexport type X = Book;\n",
    },
    {
      title: 'domain の中の import',
      file: domain,
      code: "import { b } from './search/normalize';\nexport const x = b;\n",
    },
  ]);
});

describe('D-02 application は domain・ports・shared だけを import する', () => {
  violates('D-02', [
    {
      title: 'application から adapters',
      file: application,
      code: "import { a } from '../../adapters/memory/storage';\nexport const x = a;\n",
    },
    {
      title: 'application から ui',
      file: application,
      code: "import { a } from '../../ui/App';\nexport const x = a;\n",
    },
    {
      title: 'application から state',
      file: application,
      code: "import { a } from '../../state/store';\nexport const x = a;\n",
    },
    {
      title: 'ports から adapters',
      file: ports,
      code: "import { a } from '../../adapters/memory/storage';\nexport const x = a;\n",
    },
    {
      title: 'application から React',
      file: application,
      code: "import { useState } from 'react';\nexport const x = useState;\n",
    },
    {
      title: 'application から foliate-js',
      file: application,
      code: "import { a } from 'foliate-js/view.js';\nexport const x = a;\n",
    },
    {
      title: 'application で DOM（document）',
      file: application,
      code: 'export const x = document.title;\n',
    },
  ]);
  complies([
    {
      title: 'application から domain',
      file: application,
      code: "import { a } from '../../domain/ordering';\nexport const x = a;\n",
    },
    {
      title: 'application から ports',
      file: application,
      code: "import type { StoragePort } from '../ports/storage';\nexport type X = StoragePort;\n",
    },
    {
      title: 'application から shared',
      file: application,
      code: "import { ok } from '../../../shared/result';\nexport const x = ok;\n",
    },
  ]);
});

describe('D-03 ui と state は adapters を直接 import しない', () => {
  violates('D-03', [
    {
      title: 'ui から adapters',
      file: ui,
      code: "import { a } from '../adapters/memory/storage';\nexport const x = a;\n",
    },
    {
      title: 'state から adapters',
      file: state,
      code: "import { a } from '../adapters/electron/storage';\nexport const x = a;\n",
    },
  ]);
  complies([
    {
      title: 'ui から application',
      file: ui,
      code: "import { a } from '../application/services/library';\nexport const x = a;\n",
    },
    {
      title: 'ui から state',
      file: ui,
      code: "import { a } from '../state/store';\nexport const x = a;\n",
    },
    {
      title: 'ui から React',
      file: ui,
      code: "import { useState } from 'react';\nexport const x = useState;\n",
    },
    {
      title: 'state から zustand',
      file: state,
      code: "import { create } from 'zustand';\nexport const x = create;\n",
    },
  ]);
});

describe('D-04 foliate-js を import してよいのは adapters/foliate だけ', () => {
  violates('D-04', [
    {
      title: 'ui から foliate-js',
      file: ui,
      code: "import { a } from 'foliate-js/view.js';\nexport const x = a;\n",
    },
    {
      title: 'ui から vendor/foliate-js',
      file: ui,
      code: "import { a } from '../../../vendor/foliate-js/view.js';\nexport const x = a;\n",
    },
    {
      title: '別のアダプタから vendor/foliate-js',
      file: adapter,
      code: "import { a } from '../../../../vendor/foliate-js/view.js';\nexport const x = a;\n",
    },
    {
      title: 'main から foliate-js',
      file: main,
      code: "import { a } from 'foliate-js/view.js';\nexport const x = a;\n",
    },
    {
      title: 'ui から foliate-js のパッケージ指定',
      file: ui,
      code: "import { a } from 'foliate-js';\nexport const x = a;\n",
    },
  ]);
  complies([
    {
      title: 'adapters/foliate から vendor/foliate-js',
      file: foliateAdapter,
      code: "import { a } from '../../../../vendor/foliate-js/view.js';\nexport const x = a;\n",
    },
  ]);
});

describe('D-05 main は renderer を import しない（共有物は shared）', () => {
  violates('D-05', [
    {
      title: 'main から renderer',
      file: main,
      code: "import { a } from '../../renderer/domain/ordering';\nexport const x = a;\n",
    },
    {
      title: 'preload から renderer',
      file: preload,
      code: "import { a } from '../renderer/domain/ordering';\nexport const x = a;\n",
    },
    {
      title: 'preload から main',
      file: preload,
      code: "import { a } from '../main/storage/atomic';\nexport const x = a;\n",
    },
    {
      title: 'renderer から main',
      file: ui,
      code: "import { a } from '../../main/storage/atomic';\nexport const x = a;\n",
    },
    {
      title: 'renderer から preload',
      file: ui,
      code: "import { a } from '../../preload/index';\nexport const x = a;\n",
    },
  ]);
  complies([
    {
      title: 'main から shared',
      file: main,
      code: "import { a } from '../../shared/constants';\nexport const x = a;\n",
    },
    {
      title: 'main の中の import',
      file: main,
      code: "import { a } from './paths';\nexport const x = a;\n",
    },
    {
      title: 'main から Electron と Node.js',
      file: main,
      code: "import { app } from 'electron';\nimport { join } from 'node:path';\nexport const x = [app, join];\n",
    },
    {
      title: 'preload から shared',
      file: preload,
      code: "import { a } from '../shared/constants';\nexport const x = a;\n",
    },
  ]);
});

describe('D-06 shared は Node.js にも DOM にも依存しない', () => {
  violates('D-06', [
    {
      title: 'shared から node:path',
      file: shared,
      code: "import { join } from 'node:path';\nexport const x = join;\n",
    },
    {
      title: 'shared から fs',
      file: shared,
      code: "import { readFile } from 'fs';\nexport const x = readFile;\n",
    },
    {
      title: 'shared から Electron',
      file: shared,
      code: "import { app } from 'electron';\nexport const x = app;\n",
    },
    {
      title: 'shared から React',
      file: shared,
      code: "import { useState } from 'react';\nexport const x = useState;\n",
    },
    {
      title: 'shared から main',
      file: shared,
      code: "import { a } from '../../main/storage/atomic';\nexport const x = a;\n",
    },
    {
      title: 'shared から renderer',
      file: shared,
      code: "import { a } from '../../renderer/domain/ordering';\nexport const x = a;\n",
    },
    {
      title: 'shared で DOM（document）',
      file: shared,
      code: 'export const x = document.title;\n',
    },
    {
      title: 'shared で Node.js（process）',
      file: shared,
      code: 'export const x = process.platform;\n',
    },
  ]);
  complies([
    {
      title: 'shared の中の import',
      file: shared,
      code: "import { a } from './ids';\nexport const x = a;\n",
    },
    {
      title: 'shared から zod',
      file: shared,
      code: "import { z } from 'zod';\nexport const x = z;\n",
    },
  ]);
});

// Codex の指摘への対応：import() 、globalThis 経由、adapters 直下のファイル、未知のディレクトリ。
describe('静的な import 以外の抜け道', () => {
  violates('D-01', [
    {
      title: 'domain の動的 import（adapters）',
      file: domain,
      code: "export async function load() {\n  return import('../adapters/memory/storage');\n}\n",
    },
    {
      title: 'domain の動的 import（指定が文字列リテラルでない）',
      file: domain,
      code: 'export async function load(name: string) {\n  return import(name);\n}\n',
    },
    {
      title: 'domain の動的 import（テンプレートリテラル）',
      file: domain,
      code: 'export async function load(name: string) {\n  return import(`../adapters/${name}`);\n}\n',
    },
    {
      title: 'domain で globalThis.document',
      file: domain,
      code: 'export const x = globalThis.document.title;\n',
    },
    {
      title: 'domain で globalThis を変数に入れる',
      file: domain,
      code: 'const g = globalThis;\nexport const x = g;\n',
    },
    { title: 'domain で self', file: domain, code: 'export const x = self;\n' },
  ]);
  violates('D-02', [
    {
      title: 'application の動的 import（ui）',
      file: application,
      code: "export async function load() {\n  return import('../../ui/App');\n}\n",
    },
    {
      title: 'application で globalThis.window',
      file: application,
      code: 'export const x = globalThis.window;\n',
    },
  ]);
  violates('D-04', [
    {
      title: 'ui の動的 import（vendor/foliate-js）',
      file: ui,
      code: "export async function load() {\n  return import('../../../vendor/foliate-js/view.js');\n}\n",
    },
    {
      title: 'ui の動的 import（foliate-js のパッケージ指定）',
      file: ui,
      code: "export async function load() {\n  return import('foliate-js/view.js');\n}\n",
    },
    {
      title: 'ui の動的 import（指定が文字列リテラルでない）',
      file: ui,
      code: 'export async function load(name: string) {\n  return import(name);\n}\n',
    },
    {
      title: 'adapters 直下のファイルから foliate-js',
      file: 'src/renderer/adapters/index.ts',
      code: "import { a } from 'foliate-js/view.js';\nexport const x = a;\n",
    },
    {
      title: '未知のディレクトリから foliate-js',
      file: 'src/renderer/unknown/x.ts',
      code: "import { a } from '../../../vendor/foliate-js/view.js';\nexport const x = a;\n",
    },
  ]);
  violates('D-05', [
    {
      title: 'main の動的 import（renderer）',
      file: main,
      code: "export async function load() {\n  return import('../../renderer/domain/ordering');\n}\n",
    },
    {
      title: 'adapters 直下のファイルから main',
      file: 'src/renderer/adapters/index.ts',
      code: "import { a } from '../../main/index';\nexport const x = a;\n",
    },
  ]);
  violates('D-06', [
    {
      title: 'shared で globalThis.process',
      file: shared,
      code: 'export const x = globalThis.process;\n',
    },
    {
      title: 'shared の動的 import（node:fs）',
      file: shared,
      code: "export async function load() {\n  return import('node:fs');\n}\n",
    },
  ]);
  complies([
    {
      title: 'ui の動的 import（application）',
      file: ui,
      code: "export async function load() {\n  return import('../application/services/library');\n}\n",
    },
    {
      title: 'adapters/foliate の動的 import（vendor/foliate-js）',
      file: foliateAdapter,
      code: "export async function load() {\n  return import('../../../../vendor/foliate-js/view.js');\n}\n",
    },
    {
      title: 'adapters 直下のファイルから ports',
      file: 'src/renderer/adapters/index.ts',
      code: "import type { StoragePort } from '../application/ports/storage';\nexport type X = StoragePort;\n",
    },
  ]);
});

// 規則を作っても eslint.config.js に繋ぎ忘れると、pnpm lint では何も検査されない。
// 実際の設定で、各層のファイルに規則が効いていることを確かめる。
describe('eslint.config.js に組み込まれている', () => {
  const targets: readonly [string, string][] = [
    ['D-01', domain],
    ['D-02', application],
    ['D-03', ui],
    ['D-03', state],
    ['D-04', adapter],
    ['D-05', main],
    ['D-05', preload],
    ['D-06', shared],
  ];
  for (const [rule, file] of targets) {
    test(`${rule}: ${file} に no-restricted-imports が効く`, async () => {
      const eslint = new ESLint({ cwd: root });
      const config = (await eslint.calculateConfigForFile(file)) as {
        rules?: Record<string, unknown>;
      };
      const setting = JSON.stringify(config.rules?.['no-restricted-imports']);
      assert.ok(setting.includes(rule), `${file} の設定に ${rule} が無い：${setting}`);
    });
  }
});
