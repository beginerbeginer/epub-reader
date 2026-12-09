// 版の一致を検査する：package.json の version、CHANGELOG.md の最新の版、（あれば）タグ名。
// 依存なし。Node.js 22.18 以上（TypeScript を直接実行できる版）で動く。
//
// 使い方：
//   node scripts/check-version.ts                  package.json と CHANGELOG.md を比べる
//   node scripts/check-version.ts --tag v0.1.0     タグ名も比べる
//   node scripts/check-version.ts --root <dir>     別のフォルダを対象にする（試験用）
// CI でタグの push のとき（GITHUB_REF_TYPE=tag）は、GITHUB_REF_NAME を自動で使う。

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export interface CheckInput {
  packageVersion: unknown;
  changelog: string;
  tag?: string;
}

/** 食い違いの説明の一覧を返す。空なら一致している。 */
export function checkVersion({ packageVersion, changelog, tag }: CheckInput): string[] {
  const errors: string[] = [];

  if (typeof packageVersion !== 'string' || !SEMVER.test(packageVersion)) {
    errors.push(`package.json の version が版の形式（X.Y.Z）ではありません：${String(packageVersion)}`);
  }

  // `## [Unreleased]` を除いた、最初の `## [X.Y.Z]` が最新のリリース
  const heading = [...changelog.matchAll(/^## \[([^\]]+)\]/gm)]
    .map((m) => m[1])
    .find((v) => v.toLowerCase() !== 'unreleased');
  if (heading === undefined) {
    errors.push('CHANGELOG.md に `## [X.Y.Z]` の見出しがありません');
  } else if (!SEMVER.test(heading)) {
    errors.push(`CHANGELOG.md の最新の見出しが版の形式（X.Y.Z）ではありません：${heading}`);
  } else if (typeof packageVersion === 'string' && heading !== packageVersion) {
    errors.push(`版が一致しません：package.json は ${packageVersion}、CHANGELOG.md の最新は ${heading}`);
  }

  if (tag !== undefined) {
    if (!tag.startsWith('v')) {
      errors.push(`タグ名が v で始まっていません：${tag}`);
    } else if (typeof packageVersion === 'string' && tag.slice(1) !== packageVersion) {
      errors.push(`版が一致しません：package.json は ${packageVersion}、タグは ${tag}`);
    }
  }

  return errors;
}

function parseArgs(argv: string[]): { root: string; tag?: string } {
  let root = process.cwd();
  let tag: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root' && argv[i + 1]) root = resolve(argv[++i]);
    else if (argv[i] === '--tag' && argv[i + 1]) tag = argv[++i];
    else throw new Error(`不明な引数です：${argv[i]}`);
  }
  if (tag === undefined && process.env.GITHUB_REF_TYPE === 'tag' && process.env.GITHUB_REF_NAME) {
    tag = process.env.GITHUB_REF_NAME;
  }
  return { root, tag };
}

function main(): number {
  const { root, tag } = parseArgs(process.argv.slice(2));
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version?: unknown };
  const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
  const errors = checkVersion({ packageVersion: pkg.version, changelog, tag });
  if (errors.length > 0) {
    for (const e of errors) console.error(`NG: ${e}`);
    return 1;
  }
  console.log(`OK: 版は一致しています（${String(pkg.version)}${tag ? `、タグ ${tag}` : ''}）`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
