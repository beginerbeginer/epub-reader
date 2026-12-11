import { f11Base } from '../../fixtures/build/f11.ts';
import { writeZip } from '../../fixtures/build/zip.ts';
import type { ZipEntry } from '../../fixtures/build/zip.ts';

// 取り込みの判定（`inspectEpubSource`）の試験の補助（M2-07c2）。拒否用の本 F-11 の土台（ふつうのリフロー型
// EPUB 3。docs/05 §3.10）の ZIP の項目を、1 か所だけ変えて、判定表の行ごとの本を作る。
//
// 1 冊が複数の不正を持つと、断った理由が、決めた不正のせいだと言えなくなる。F-11 と同じく、変えるのは 1 か所。
// 判定の順序の試験だけは、わざと 2 か所を変える。
//
// あえてやらなかったこと：
// - 土台を、この試験の中で、もう一度組み立てること。F-11 の土台を使うと、F-11 の本（ファイルで渡す試験）と、
//   同じ本を土台にした本で、結果が食い違わない。

/** 土台の ZIP の項目。 */
export function baseEntries(): ZipEntry[] {
  return [...f11Base().entries];
}

function textOf(entry: ZipEntry): string {
  return typeof entry.data === 'string' ? entry.data : Buffer.from(entry.data).toString('utf8');
}

function indexOfEntry(entries: readonly ZipEntry[], name: string): number {
  const index = entries.findIndex((entry) => entry.name === name);
  if (index < 0) {
    throw new Error(`${name} が、土台の項目にない`);
  }
  return index;
}

/** 項目の中身を、別のものにする。 */
export function withEntry(
  entries: readonly ZipEntry[],
  name: string,
  data: string | Uint8Array,
): ZipEntry[] {
  const index = indexOfEntry(entries, name);
  return entries.map((entry, position) => (position === index ? { name, data } : entry));
}

/** 項目の中身（文字列）を、1 か所だけ書き換える。書き換える前の文字列が、ちょうど 1 つでなければ、例外。 */
export function replaceInEntry(
  entries: readonly ZipEntry[],
  name: string,
  from: string,
  to: string,
): ZipEntry[] {
  const entry = entries[indexOfEntry(entries, name)];
  if (entry === undefined) {
    throw new Error(`${name} が、土台の項目にない`);
  }
  const text = textOf(entry);
  const parts = text.split(from);
  if (parts.length !== 2) {
    throw new Error(
      `${name} の中で、${JSON.stringify(from)} が、ちょうど 1 つではない（${String(parts.length - 1)} 個）`,
    );
  }
  return withEntry(
    entries,
    name,
    text.replace(from, () => to),
  );
}

/** 項目の名前を変える（中身と並びは、そのまま）。 */
export function renamedEntry(entries: readonly ZipEntry[], from: string, to: string): ZipEntry[] {
  const index = indexOfEntry(entries, from);
  return entries.map((entry, position) =>
    position === index ? { name: to, data: entry.data } : entry,
  );
}

/** 項目を取り除く。 */
export function withoutEntry(entries: readonly ZipEntry[], name: string): ZipEntry[] {
  indexOfEntry(entries, name);
  return entries.filter((entry) => entry.name !== name);
}

/** 項目を足す（META-INF の項目は、container.xml の後ろに並べる）。 */
export function withAddedEntry(entries: readonly ZipEntry[], added: ZipEntry): ZipEntry[] {
  const index = indexOfEntry(entries, 'META-INF/container.xml');
  return [...entries.slice(0, index + 1), added, ...entries.slice(index + 1)];
}

/** ZIP のバイト列にする。 */
export function zipBytes(entries: readonly ZipEntry[]): Buffer {
  return writeZip(entries);
}
