import { describe, expect, it } from 'vitest';
import { readRootfilePath } from '../../src/main/import/container.ts';
import { parseXml } from '../../src/main/import/xml.ts';
import type { XmlElement } from '../../src/main/import/xml.ts';

// container.xml から、OPF のパスを読む部品（詳細設計§9.6.3。M2-07c1）。XML の文字列を、実際の XML の読み取りに通して渡す。
//
// あえてやらなかったこと：
// - パスの正規化の試験（先頭の `/`・`./`・`%` の復号）。部品は、パスを直さず、そのまま返す。
//   呼ぶ側が、その名前で ZIP の項目を完全一致で探す（詳細設計§9.5）。直さないことを、試験で確かめる。
// - 本物の ZIP からの読み出し。ZIP の読み出しは、import-epub-zip.test.ts が確かめる。

const OCF_NS = 'urn:oasis:names:tc:opendocument:xmlns:container';
const OPF_TYPE = 'application/oebps-package+xml';

/** 試験の文書から、ルートの要素を取り出す。読めなければ、試験を落とす。 */
function rootOf(xml: string): XmlElement {
  const result = parseXml(new TextEncoder().encode(xml));
  if (!result.ok) {
    throw new Error(`読めるはずの XML が、${result.error} で失敗しました`);
  }
  return result.value;
}

/** 標準の形の container.xml（rootfiles の中身を指定する）。 */
function container(rootfiles: string): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    `<container version="1.0" xmlns="${OCF_NS}"><rootfiles>${rootfiles}</rootfiles></container>`
  );
}

function opfRootfile(path: string): string {
  return `<rootfile full-path="${path}" media-type="${OPF_TYPE}"/>`;
}

function pathOf(xml: string): ReturnType<typeof readRootfilePath> {
  return readRootfilePath(rootOf(xml));
}

describe('readRootfilePath：正常', () => {
  it('標準の container.xml から、OPF のパスを返す', () => {
    expect(pathOf(container(opfRootfile('OEBPS/content.opf')))).toEqual({
      ok: true,
      value: 'OEBPS/content.opf',
    });
  });

  it('接頭辞つきの container・rootfiles・rootfile でも、同じ', () => {
    const xml =
      `<c:container xmlns:c="${OCF_NS}" version="1.0"><c:rootfiles>` +
      `<c:rootfile full-path="a/b.opf" media-type="${OPF_TYPE}"/></c:rootfiles></c:container>`;

    expect(pathOf(xml)).toEqual({ ok: true, value: 'a/b.opf' });
  });

  it('rootfile が複数あれば、media-type が OPF の最初のものを選ぶ', () => {
    const rootfiles =
      opfRootfile('first.opf') + opfRootfile('second.opf') + opfRootfile('third.opf');

    expect(pathOf(container(rootfiles))).toEqual({ ok: true, value: 'first.opf' });
  });

  it('最初の rootfile が OPF でなければ、次の OPF の rootfile を選ぶ', () => {
    const rootfiles =
      '<rootfile full-path="book.pdf" media-type="application/pdf"/>' + opfRootfile('real.opf');

    expect(pathOf(container(rootfiles))).toEqual({ ok: true, value: 'real.opf' });
  });

  it('日本語・空白を含むパスも、そのまま返る', () => {
    expect(pathOf(container(opfRootfile('本の 中身/パッケージ.opf')))).toEqual({
      ok: true,
      value: '本の 中身/パッケージ.opf',
    });
  });

  it.each(['/OEBPS/content.opf', './OEBPS/content.opf', 'OEBPS//content.opf', '%E6%9C%AC.opf'])(
    'パス（%s）は、直さずに、そのまま返す',
    (path) => {
      expect(pathOf(container(opfRootfile(path)))).toEqual({ ok: true, value: path });
    },
  );

  it('rootfile の前後に、別の要素や属性があっても、読める', () => {
    const xml =
      `<container xmlns="${OCF_NS}" version="1.0"><rootfiles>` +
      `<rootfile full-path="x.opf" media-type="${OPF_TYPE}" other="1"><extra/></rootfile>` +
      '</rootfiles><links/></container>';

    expect(pathOf(xml)).toEqual({ ok: true, value: 'x.opf' });
  });
});

describe('readRootfilePath：CORRUPT', () => {
  it('rootfile がない（rootfiles が空）', () => {
    expect(pathOf(container(''))).toEqual({ ok: false, error: 'CORRUPT' });
  });

  it('media-type が OPF の rootfile が 1 つもない', () => {
    const rootfiles = '<rootfile full-path="a.pdf" media-type="application/pdf"/>';

    expect(pathOf(container(rootfiles))).toEqual({ ok: false, error: 'CORRUPT' });
  });

  it('media-type の大文字小文字が違うものは、OPF として扱わない（完全一致）', () => {
    const rootfiles = `<rootfile full-path="a.opf" media-type="${OPF_TYPE.toUpperCase()}"/>`;

    expect(pathOf(container(rootfiles))).toEqual({ ok: false, error: 'CORRUPT' });
  });

  it('media-type の属性がない rootfile は、OPF として扱わない', () => {
    expect(pathOf(container('<rootfile full-path="a.opf"/>'))).toEqual({
      ok: false,
      error: 'CORRUPT',
    });
  });

  it('OPF の rootfile に、full-path がない', () => {
    expect(pathOf(container(`<rootfile media-type="${OPF_TYPE}"/>`))).toEqual({
      ok: false,
      error: 'CORRUPT',
    });
  });

  it('OPF の rootfile の full-path が、空', () => {
    expect(pathOf(container(opfRootfile('')))).toEqual({ ok: false, error: 'CORRUPT' });
  });

  it('full-path のない最初の OPF の rootfile のあとに、読める OPF の rootfile があっても、飛ばさない', () => {
    const rootfiles = `<rootfile media-type="${OPF_TYPE}"/>` + opfRootfile('second.opf');

    expect(pathOf(container(rootfiles))).toEqual({ ok: false, error: 'CORRUPT' });
  });

  it('rootfiles がない（container の直下に rootfile がある）', () => {
    const xml = `<container xmlns="${OCF_NS}" version="1.0">${opfRootfile('a.opf')}</container>`;

    expect(pathOf(xml)).toEqual({ ok: false, error: 'CORRUPT' });
  });

  it('OPF の rootfile が、2 つ目の rootfiles にしかない（最初の rootfiles だけを見る）', () => {
    const xml =
      `<container xmlns="${OCF_NS}" version="1.0"><rootfiles/>` +
      `<rootfiles>${opfRootfile('a.opf')}</rootfiles></container>`;

    expect(pathOf(xml)).toEqual({ ok: false, error: 'CORRUPT' });
  });

  it('rootfile が、rootfiles の直下でなく、深い所にある', () => {
    const xml =
      `<container xmlns="${OCF_NS}" version="1.0"><rootfiles><wrapper>` +
      `${opfRootfile('a.opf')}</wrapper></rootfiles></container>`;

    expect(pathOf(xml)).toEqual({ ok: false, error: 'CORRUPT' });
  });

  it('ルートが container でない', () => {
    const xml = `<other xmlns="${OCF_NS}"><rootfiles>${opfRootfile('a.opf')}</rootfiles></other>`;

    expect(pathOf(xml)).toEqual({ ok: false, error: 'CORRUPT' });
  });

  it('名前空間が違う', () => {
    const xml =
      '<container xmlns="urn:other" version="1.0"><rootfiles>' +
      `${opfRootfile('a.opf')}</rootfiles></container>`;

    expect(pathOf(xml)).toEqual({ ok: false, error: 'CORRUPT' });
  });

  it('名前空間がない', () => {
    const xml = `<container version="1.0"><rootfiles>${opfRootfile('a.opf')}</rootfiles></container>`;

    expect(pathOf(xml)).toEqual({ ok: false, error: 'CORRUPT' });
  });

  it('container だけが、名前空間が違う（rootfiles・rootfile は合っている）', () => {
    const xml =
      '<container xmlns="urn:other" version="1.0">' +
      `<rootfiles xmlns="${OCF_NS}">${opfRootfile('a.opf')}</rootfiles></container>`;

    expect(pathOf(xml)).toEqual({ ok: false, error: 'CORRUPT' });
  });

  it('container だけが、名前空間がない（rootfiles・rootfile は合っている）', () => {
    const xml =
      '<container version="1.0">' +
      `<rootfiles xmlns="${OCF_NS}">${opfRootfile('a.opf')}</rootfiles></container>`;

    expect(pathOf(xml)).toEqual({ ok: false, error: 'CORRUPT' });
  });

  it('rootfiles・rootfile の名前空間が違う（container だけが合っている）', () => {
    const xml =
      `<container xmlns="${OCF_NS}" version="1.0"><rootfiles xmlns="urn:other">` +
      `${opfRootfile('a.opf')}</rootfiles></container>`;

    expect(pathOf(xml)).toEqual({ ok: false, error: 'CORRUPT' });
  });
});
