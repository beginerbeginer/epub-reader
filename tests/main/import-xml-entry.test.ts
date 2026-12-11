import { describe, expect, it } from 'vitest';
import { readXmlEntry } from '../../src/main/import/xml-entry.ts';
import {
  IMPORT_MAX_XML_BYTES,
  IMPORT_MAX_XML_DEPTH,
  IMPORT_MAX_XML_NODES,
} from '../../src/shared/constants.ts';
import { fakeZip } from './support/fake-zip.ts';
import { SOURCE_FAILURE } from './support/zip-craft.ts';

// ZIP の項目を、XML の木にして読む部品（詳細設計§9.7。M2-07c2）。試験計画書§5.24。
// ZIP は、項目の名前と中身だけを持つ偽物（support/fake-zip.ts）。木の作り方そのもの（名前空間・上限の境界）は、
// import-xml.test.ts が確かめる。ここでは、この部品が決めた 3 つ（項目がなければ null、ZIP の失敗をそのまま返す、
// XML の上限を既定のまま使う）だけを確かめる。
//
// あえてやらなかったこと：
// - 木の中身の細かい確かめ。読み取りの部品（parseXml）の試験で足りる。ここで繰り返すと、読み取りの決まりを変えたとき、
//   2 か所を直すことになる。

const NAME = 'META-INF/sample.xml';

describe('readXmlEntry', () => {
  it('XML の項目を、木にして返す', async () => {
    const zip = fakeZip({ [NAME]: '<root xmlns="urn:test"><child id="1"/></root>' });

    const result = await readXmlEntry(zip, NAME);

    expect(result.ok).toBe(true);
    if (!result.ok || result.value === null) {
      throw new Error('木になるはずの項目が、木になりませんでした');
    }
    expect(result.value.name).toBe('root');
    expect(result.value.namespace).toBe('urn:test');
    expect(result.value.children.map((child) => child.name)).toEqual(['child']);
  });

  it('項目がなければ、失敗ではなく、ok(null)（あるかないかは、呼ぶ側が決める）', async () => {
    const zip = fakeZip({ 'other.xml': '<root/>' });

    expect(await readXmlEntry(zip, NAME)).toEqual({ ok: true, value: null });
  });

  it.each([
    ['閉じていない要素', '<root>'],
    ['空の項目', ''],
    ['XML でない文字列', 'これは XML ではありません'],
    ['複数のルート', '<a/><b/>'],
  ])('XML として読めない項目（%s）は、CORRUPT', async (_label, text) => {
    const zip = fakeZip({ [NAME]: text });

    expect(await readXmlEntry(zip, NAME)).toEqual({ ok: false, error: 'CORRUPT' });
  });

  it('入れ子の深さが IMPORT_MAX_XML_DEPTH を超える項目は、TOO_LARGE', async () => {
    const depth = IMPORT_MAX_XML_DEPTH + 1;
    const zip = fakeZip({ [NAME]: '<a>'.repeat(depth) + '</a>'.repeat(depth) });

    expect(await readXmlEntry(zip, NAME)).toEqual({ ok: false, error: 'TOO_LARGE' });
  });

  it('要素の数が IMPORT_MAX_XML_NODES を超える項目は、TOO_LARGE', async () => {
    const zip = fakeZip({ [NAME]: `<r>${'<a/>'.repeat(IMPORT_MAX_XML_NODES)}</r>` });

    expect(await readXmlEntry(zip, NAME)).toEqual({ ok: false, error: 'TOO_LARGE' });
  });

  it.each(['CORRUPT', 'TOO_LARGE'] as const)(
    'ZIP が項目を読めない理由（%s）は、そのまま返す',
    async (failure) => {
      const zip = fakeZip({ [NAME]: { failure } });

      expect(await readXmlEntry(zip, NAME)).toEqual({ ok: false, error: failure });
    },
  );

  it('読む上限は IMPORT_MAX_XML_BYTES で、依頼は、項目の名前のとおりに 1 回だけ出す', async () => {
    const zip = fakeZip({ [NAME]: '<root/>' });

    await readXmlEntry(zip, NAME);

    expect(zip.requests()).toEqual([{ name: NAME, maxBytes: IMPORT_MAX_XML_BYTES }]);
  });

  it('ZIP が読み出しで例外を投げたときは、その例外をそのまま投げる（読めない本とは扱わない）', async () => {
    const zip = { readBytes: () => Promise.reject(SOURCE_FAILURE) };

    await expect(readXmlEntry(zip, NAME)).rejects.toBe(SOURCE_FAILURE);
  });
});
