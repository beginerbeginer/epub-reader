import { ESLint } from 'eslint';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as prettier from 'prettier';

// 実行：node --test "scripts/*.test.ts"（pnpm test:scripts）。
// ディレクトリを渡す形（node --test scripts/）は、Node.js 26 ではモジュールとして解釈されて失敗するため使わない。
const root = fileURLToPath(new URL('..', import.meta.url));

// typescript-eslint は、環境変数 CI=true のとき、1回だけ実行される検査（single run）とみなして、
// ファイルごとの型情報（TypeScript のプログラム）を最初の内容のまま使い回す。この試験は、同じファイルに
// 別の見本の内容を渡して何度も検査するので、2件目以降で、型情報が古い内容のままになり、型情報つきの規則
// （no-floating-promises）が見逃す。GitHub Actions では CI=true なので、手元では通るのにCIでだけ落ちた。
// 手元で再現するには、CI=true を付けて pnpm test:scripts を実行する。
// 見本ごとに別のファイルを用意する案は採らない。型情報つきの検査には、tsconfig に含まれる実在のファイルが要るため。
// CI 全体で single run を切る案も採らない。本番の pnpm lint は、1回だけの実行で高速化の恩恵を受けるため。
process.env.TSESTREE_SINGLE_RUN = 'false';

// 型情報つきの検査には、tsconfig に含まれる実在のファイルが要る。
// 見本のコードは、このファイルの中身として検査する（ディスク上のファイルは書き換えない）。
const hostFile = 'src/shared/constants.ts';

async function lintCode(code: string) {
  const eslint = new ESLint({ cwd: root });
  const [result] = await eslint.lintText(code, { filePath: hostFile });
  assert.ok(result, '検査の結果が返らなかった');
  return result.messages;
}

async function isFormatted(code: string) {
  const options = await prettier.resolveConfig(`${root}${hostFile}`);
  return prettier.check(code, { ...options, filepath: `${root}${hostFile}` });
}

test('正しいコードは lint を通る', async () => {
  const messages = await lintCode('export const answer = 42;\n');
  assert.deepEqual(messages, []);
});

test('any を使うと lint が失敗する', async () => {
  const messages = await lintCode('export const value: any = 1;\n');
  const rule = messages.find((m) => m.ruleId === '@typescript-eslint/no-explicit-any');
  assert.equal(rule?.severity, 2, JSON.stringify(messages));
});

test('待たない Promise があると lint が失敗する（型情報つきの規則）', async () => {
  const code = 'export async function run(): Promise<void> {\n  Promise.resolve(1);\n}\n';
  const messages = await lintCode(code);
  const rule = messages.find((m) => m.ruleId === '@typescript-eslint/no-floating-promises');
  assert.equal(rule?.severity, 2, JSON.stringify(messages));
});

test('整形が崩れたコードは Prettier の検査に失敗する', async () => {
  assert.equal(await isFormatted('export const   answer =42\n'), false);
});

test('整形済みのコードは Prettier の検査を通る', async () => {
  assert.equal(await isFormatted("export const answer = 'a';\n"), true);
});
