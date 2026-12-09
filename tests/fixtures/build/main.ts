import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { buildF03 } from './f03.ts';

// 合成EPUBの生成の入り口（docs/05 §3.2）。
// 使い方：node tests/fixtures/build/main.ts [--out <フォルダ>]
//
// 本ごとに、EPUB（<ID>.epub）と、試験が正解として使う期待値（<ID>.expected.json）を書き、
// 書いた本の一覧（manifest.json）を書く。出力先の既定は tests/fixtures/generated/（Git に入れない）。
//
// あえてやらなかったこと：
// - 出力先のフォルダの中身を消さない。生成物だけが入るフォルダだが、消す処理は、指定を誤ったときの
//   被害が大きい。古い生成物が残っても、ほかの試験や検査が一覧（manifest.json）を読めば、迷わない。
// - 作る本を、引数で選べるようにしない。全部作っても、ごく短い時間で終わる。選べると、選び忘れて、
//   一部の本だけが古いまま試験に使われる。
// - 一時ファイルに書いてから入れ替える書き方をしない。壊れても、作り直せる試験データだから。
//   ただし、本の名前の誤り（ファイル名にできない、重なる）は、どれも書く前に、まとめて検査する。
//   途中まで書いて止まると、どの本が新しく、どれが古いか、わからなくなる。

/** 本のEPUBと期待値。 */
export interface FixtureBook {
  /** 本の名前（`F-03` など）。ファイル名の元になる。 */
  readonly id: string;
  readonly epub: Uint8Array;
  /** 試験が正解として使う期待値。JSON にできる値だけで作る。 */
  readonly expected: unknown;
}

export interface ManifestEntry {
  readonly id: string;
  /** EPUB のファイル名（出力先からの相対）。 */
  readonly epub: string;
  /** 期待値のJSONのファイル名（出力先からの相対）。 */
  readonly expected: string;
}

export interface Manifest {
  readonly fixtures: readonly ManifestEntry[];
}

/** 出力先の既定：tests/fixtures/generated/。 */
export const DEFAULT_OUTPUT_DIRECTORY = resolve(import.meta.dirname, '..', 'generated');

const MANIFEST_NAME = 'manifest.json';

/** ファイル名に、そのまま使える本の名前。パスの区切りや `..`、先頭のハイフン・ドットを許さない。 */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

/** 作る本の一覧。本を足すときは、ここに足す。 */
export function buildAll(): FixtureBook[] {
  return [buildF03()];
}

function checkBooks(books: readonly FixtureBook[]): void {
  const seen = new Set<string>();
  for (const { id } of books) {
    if (!SAFE_ID.test(id)) {
      throw new RangeError(
        `本の名前 ${JSON.stringify(id)} は、ファイル名に使えない。英数字とハイフンだけで、英数字から始める`,
      );
    }
    if (seen.has(id)) {
      throw new RangeError(`本の名前が重なっている：${id}`);
    }
    seen.add(id);
  }
}

function toJson(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n';
}

/**
 * 本ごとのEPUBと期待値、一覧（manifest.json）を、出力先に書く。出力先がなければ、親ごと作る。
 * 同じ名前のファイルは上書きし、ほかのファイルには触れない。
 */
export function writeFixtures(
  outputDirectory: string,
  books: readonly FixtureBook[] = buildAll(),
): Manifest {
  checkBooks(books);
  mkdirSync(outputDirectory, { recursive: true });

  const fixtures: ManifestEntry[] = [];
  for (const book of books) {
    const entry: ManifestEntry = {
      id: book.id,
      epub: `${book.id}.epub`,
      expected: `${book.id}.expected.json`,
    };
    writeFileSync(join(outputDirectory, entry.epub), book.epub);
    writeFileSync(join(outputDirectory, entry.expected), toJson(book.expected));
    fixtures.push(entry);
  }
  const manifest: Manifest = { fixtures };
  writeFileSync(join(outputDirectory, MANIFEST_NAME), toJson(manifest));
  return manifest;
}

export interface Options {
  readonly outputDirectory: string;
}

/** 引数を読む。知らない引数や余分な引数は、例外にする（黙って既定の場所へ書かない）。 */
export function parseOptions(args: readonly string[]): Options {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: { out: { type: 'string' } },
  });
  if (positionals.length > 0) {
    throw new Error(
      `余分な引数があります：${positionals.join(' ')}（指定できるのは --out <フォルダ> だけです）`,
    );
  }
  return {
    outputDirectory: values.out === undefined ? DEFAULT_OUTPUT_DIRECTORY : resolve(values.out),
  };
}

function main(args: readonly string[]): number {
  try {
    const { outputDirectory } = parseOptions(args);
    const manifest = writeFixtures(outputDirectory);
    console.log(`${String(manifest.fixtures.length)} 冊を書きました：${outputDirectory}`);
    for (const entry of manifest.fixtures) {
      console.log(`  ${entry.id}：${entry.epub}、${entry.expected}`);
    }
    return 0;
  } catch (error) {
    console.error(`エラー：${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
