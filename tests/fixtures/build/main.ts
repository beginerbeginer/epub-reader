import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { ImportRejectReason } from '../../../src/shared/types/import.ts';
import { buildControls, type ControlBook } from './controls.ts';
import { buildF03 } from './f03.ts';
import { buildF04 } from './f04.ts';
import { buildF05 } from './f05.ts';
import { buildF06 } from './f06.ts';
import { buildF09 } from './f09.ts';
import { buildF10 } from './f10.ts';
import { buildF11, type RejectBook } from './f11.ts';

// 合成EPUBの生成の入り口（docs/05 §3.2）。
// 使い方：node tests/fixtures/build/main.ts [--out <フォルダ>]
//
// 正常本ごとに、EPUB（<ID>.epub）と、試験が正解として使う期待値（<ID>.expected.json）を書く。
// 検査の対照にする壊した本（controls.ts）と、取り込みの判定を確かめる拒否用の本（F-11。f11.ts）は、
// EPUB（<ID>.epub）だけを書く。書いた本の一覧（manifest.json）には、正常本（fixtures）、壊した本
// （controls）、拒否用の本（rejects）を分けて載せる。
// 出力先の既定は tests/fixtures/generated/（Git に入れない）。
//
// あえてやらなかったこと：
// - 出力先のフォルダの中身を消さない。生成物だけが入るフォルダだが、消す処理は、指定を誤ったときの
//   被害が大きい。古い生成物が残っても、ほかの試験や検査が一覧（manifest.json）を読めば、迷わない。
// - 作る本を、引数で選べるようにしない。全部作っても、ごく短い時間で終わる。選べると、選び忘れて、
//   一部の本だけが古いまま試験に使われる。
// - 一時ファイルに書いてから入れ替える書き方をしない。壊れても、作り直せる試験データだから。
//   ただし、本の名前の誤り（ファイル名にできない、重なる）は、どれも書く前に、まとめて検査する。
//   途中まで書いて止まると、どの本が新しく、どれが古いか、わからなくなる。
// - 壊した本を、正常本と同じ一覧（fixtures）に混ぜない。混ぜると、「正常本は、すべて EPUBCheck を
//   通る」と読む側（scripts/epubcheck.ts）が、壊した本を、不合格として落としてしまう。拒否用の本も、
//   同じ理由で別の一覧（rejects）に載せる（意図した不正を含むので、EPUBCheck の対象にしない）。
// - 拒否用の本に、期待値のJSON（<ID>.expected.json）を書かない。期待する判定は、一覧の
//   expectedReason が持つ。判定の試験は、一覧を読んで、本ごとの判定と突き合わせる。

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

/** 一覧に載せる、壊した本。 */
export interface ManifestControlEntry {
  readonly id: string;
  /** EPUB のファイル名（出力先からの相対）。 */
  readonly epub: string;
  /** 何を壊したか。 */
  readonly defect: string;
  /** EPUBCheck が、エラーとして報告するはずのID。 */
  readonly expectedErrorId: string;
}

/** 一覧に載せる、拒否用の本（F-11）。 */
export interface ManifestRejectEntry {
  readonly id: string;
  /** EPUB のファイル名（出力先からの相対）。 */
  readonly epub: string;
  /** 土台から変えた、1か所。 */
  readonly defect: string;
  /** 取り込みの判定が返すはずの拒否の理由。拒否しない本（受理する本）は null。 */
  readonly expectedReason: ImportRejectReason | null;
}

export interface Manifest {
  readonly fixtures: readonly ManifestEntry[];
  readonly controls: readonly ManifestControlEntry[];
  readonly rejects: readonly ManifestRejectEntry[];
}

/** 出力先の既定：tests/fixtures/generated/。 */
export const DEFAULT_OUTPUT_DIRECTORY = resolve(import.meta.dirname, '..', 'generated');

const MANIFEST_NAME = 'manifest.json';

/** ファイル名に、そのまま使える本の名前。パスの区切りや `..`、先頭のハイフン・ドットを許さない。 */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

/** 作る本の一覧。本を足すときは、ここに足す。 */
export function buildAll(): FixtureBook[] {
  return [buildF03(), buildF04(), buildF05(), buildF06(), buildF09(), buildF10()];
}

/** 正常本・壊した本・拒否用の本の名前を、合わせて検査する。ファイルは、同じ出力先に並ぶ。 */
function checkNames(ids: readonly string[]): void {
  const seen = new Set<string>();
  for (const id of ids) {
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
 * 本ごとのEPUBと期待値、壊した本と拒否用の本のEPUB、一覧（manifest.json）を、出力先に書く。出力先が
 * なければ、親ごと作る。同じ名前のファイルは上書きし、ほかのファイルには触れない。
 */
export function writeFixtures(
  outputDirectory: string,
  books: readonly FixtureBook[] = buildAll(),
  controls: readonly ControlBook[] = buildControls(),
  rejects: readonly RejectBook[] = buildF11(),
): Manifest {
  checkNames([
    ...books.map((book) => book.id),
    ...controls.map((control) => control.id),
    ...rejects.map((reject) => reject.id),
  ]);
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

  const controlEntries: ManifestControlEntry[] = [];
  for (const control of controls) {
    const entry: ManifestControlEntry = {
      id: control.id,
      epub: `${control.id}.epub`,
      defect: control.defect,
      expectedErrorId: control.expectedErrorId,
    };
    writeFileSync(join(outputDirectory, entry.epub), control.epub);
    controlEntries.push(entry);
  }

  const rejectEntries: ManifestRejectEntry[] = [];
  for (const reject of rejects) {
    const entry: ManifestRejectEntry = {
      id: reject.id,
      epub: `${reject.id}.epub`,
      defect: reject.defect,
      expectedReason: reject.expectedReason,
    };
    writeFileSync(join(outputDirectory, entry.epub), reject.epub);
    rejectEntries.push(entry);
  }

  const manifest: Manifest = { fixtures, controls: controlEntries, rejects: rejectEntries };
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
    const count = manifest.fixtures.length + manifest.controls.length + manifest.rejects.length;
    console.log(`${String(count)} 冊を書きました：${outputDirectory}`);
    for (const entry of manifest.fixtures) {
      console.log(`  ${entry.id}：${entry.epub}、${entry.expected}`);
    }
    for (const entry of manifest.controls) {
      console.log(`  ${entry.id}（壊した本。${entry.defect}）：${entry.epub}`);
    }
    for (const entry of manifest.rejects) {
      console.log(
        `  ${entry.id}（F-11 の本。${entry.defect}。判定：${entry.expectedReason ?? '受理'}）：${entry.epub}`,
      );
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
