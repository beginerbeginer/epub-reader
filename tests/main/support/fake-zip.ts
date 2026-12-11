import { err, ok } from '../../../src/shared/result.ts';
import type { Result } from '../../../src/shared/result.ts';

// 項目を持つだけの、偽の ZIP（取り込みの判定の部品の試験の補助。M2-07c2）。
//
// 保護の判定（`checkProtection`）と、XML の項目を読む部品（`readXmlEntry`）は、ZIP の `has`・`readBytes` しか
// 使わない。本物の ZIP を作らなくても、項目の名前と中身を渡せば、判定の行ごとの試験が書ける。
// 本物の ZIP を通した確かめは、`inspectEpubSource` の試験（import-inspect.test.ts）が行う。
//
// あえてやらなかったこと：
// - 本物の `EpubZip` の実装（`openEpubZip`）を使うこと。1 項目を試すたびに ZIP を組み立てる手間がかかり、
//   試験が確かめたい判定の行より、ZIP の組み立てが目立つ。
// - 上限を超える大きさの項目を、実際に作ること。`readBytes` が、項目の長さと `maxBytes` を比べて `TOO_LARGE`
//   を返す動きだけを、本物と同じにする（本物は、申告の大きさと、展開した量の両方で止める。M2-07b の試験）。

/** 読む依頼の記録。 */
export interface ReadRequest {
  readonly name: string;
  readonly maxBytes: number;
}

export interface FakeZip {
  readonly has: (name: string) => boolean;
  readonly readBytes: (
    name: string,
    maxBytes: number,
  ) => Promise<Result<Uint8Array | null, 'CORRUPT' | 'TOO_LARGE'>>;
  /** `readBytes` が受けた依頼（受けた順）。 */
  readonly requests: () => readonly ReadRequest[];
}

/** 名前ごとの、読んだときの結果の指定。文字列・バイト列は、その中身が読める。`'CORRUPT'` などは、その失敗。 */
export type FakeEntry = string | Uint8Array | { readonly failure: 'CORRUPT' | 'TOO_LARGE' };

export function fakeZip(files: Readonly<Record<string, FakeEntry>>): FakeZip {
  const requests: ReadRequest[] = [];
  const entries = new Map<string, FakeEntry>(Object.entries(files));
  return {
    has: (name) => entries.has(name),
    readBytes: (name, maxBytes) => {
      requests.push({ name, maxBytes });
      const entry = entries.get(name);
      if (entry === undefined) {
        return Promise.resolve(ok(null));
      }
      if (typeof entry === 'object' && 'failure' in entry) {
        return Promise.resolve(err(entry.failure));
      }
      const bytes = typeof entry === 'string' ? new TextEncoder().encode(entry) : entry;
      if (bytes.length > maxBytes) {
        return Promise.resolve(err('TOO_LARGE'));
      }
      return Promise.resolve(ok(bytes.slice()));
    },
    requests: () => requests,
  };
}
