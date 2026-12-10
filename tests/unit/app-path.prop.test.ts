import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseAppRequestUrl } from '../../src/main/protocol/request-path.ts';
import { BOOK_ID_PATTERN } from '../../src/shared/constants.ts';

// SEC-06 のうち、ファイルに触れない判定（app: の要求のURLから、何を返すかを決める。詳細設計§7.3 の 2〜5）の性質。
// どんな文字列を渡しても、「外へ出る名前の並び」を返さないこと。ファイルを実際に調べる部分（シンボリックリンク）は、MT が確かめる。
//
// この試験は tests/unit に置く。tests/unit は Node の型なしで型検査されるので、判定が Node に依存していないことも、
// この試験が型検査を通ることで確かめられる（判定を Node の path に頼って書くと、ここで型検査が落ちる）。
//
// あえてやらなかったこと：「ファイルの名前の並びを、実際にルートの下に結んで、外へ出ないこと」の確認。
// 並びに `.`・`..`・空・斜線・円記号・NUL が1つもないことを確かめれば、どんな結び方でも外へ出られない。
// 結んだあとを確かめるには Node の path が要り、ここでは使えない（結んだあとは、MT が確かめる）。

const BOOK_ID = 'c'.repeat(64);

// 攻撃に使われる形を、多めに混ぜる。ただの乱数だけでは、`%2e%2e%2f` のような形は、めったに出ない
const attackPiece = fc.constantFrom(
  '..',
  '.',
  '%2e%2e',
  '%2E%2E',
  '%2e',
  '.%2e',
  '%2e.',
  '%2f',
  '%2F',
  '%5c',
  '%5C',
  '%00',
  '%25',
  '%252e',
  '%252f',
  'x%2f..',
  '..%2fx',
  '%2e%2e%2fx',
  'x%2F%2e%2e%2Fy',
  '%',
  '%zz',
  '%ff',
  '',
  '\\',
  '/',
  ' ',
  '%20',
  '?',
  '#',
  BOOK_ID,
  `${BOOK_ID}.epub`,
);

const piece = fc.oneof(
  { weight: 4, arbitrary: attackPiece },
  { weight: 3, arbitrary: fc.stringMatching(/^[a-z0-9._-]{0,12}$/) },
  { weight: 1, arbitrary: fc.string({ unit: 'binary', maxLength: 8 }) },
);

const host = fc.constantFrom('ui', 'book', 'cover', 'other', 'UI', 'ui:80', 'u@ui', '');

const structuredUrl = fc
  .tuple(host, fc.array(piece, { maxLength: 6 }))
  .map(([h, pieces]) => `app://${h}/${pieces.join('/')}`);

const anyUrl = fc.oneof(
  { weight: 4, arbitrary: structuredUrl },
  { weight: 1, arbitrary: fc.string({ unit: 'binary', maxLength: 40 }) },
  { weight: 1, arbitrary: fc.string({ maxLength: 40 }).map((s) => `app://ui/${s}`) },
);

const numRuns = 2000;

// 判定がデコードするのと同じ手順で、デコードしたパスを求める（デコードできなければ undefined）
function decodedPathOf(url: string): string | undefined {
  try {
    return decodeURIComponent(new URL(url).pathname);
  } catch {
    return undefined;
  }
}

describe('SEC-06：app: の要求のURLの判定（どんな文字列でも）', () => {
  it('例外を投げない', () => {
    fc.assert(
      fc.property(anyUrl, (url) => {
        expect(() => parseAppRequestUrl(url)).not.toThrow();
      }),
      { numRuns },
    );
  });

  it('画面のファイルとして通るのは、`.`・`..`・空・斜線・円記号・NUL を含まない名前の並びだけ', () => {
    fc.assert(
      fc.property(anyUrl, (url) => {
        const target = parseAppRequestUrl(url);
        if (target.kind !== 'ui') return;

        expect(target.segments.length).toBeGreaterThan(0);
        for (const segment of target.segments) {
          expect(segment).not.toBe('');
          expect(segment).not.toBe('.');
          expect(segment).not.toBe('..');
          expect(segment).not.toMatch(/[/\\\0]/);
        }
      }),
      { numRuns },
    );
  });

  it('画面のファイルとして通った名前の並びは、デコードしたパスと同じ（読むファイルが、要求と食い違わない）', () => {
    fc.assert(
      fc.property(anyUrl, (url) => {
        const target = parseAppRequestUrl(url);
        if (target.kind !== 'ui') return;

        expect(`/${target.segments.join('/')}`).toBe(decodedPathOf(url));
      }),
      { numRuns },
    );
  });

  it('本・表紙として通るのは、bookId の規則に合う、1つの名前だけ（パスは、斜線と bookId だけ）', () => {
    fc.assert(
      fc.property(anyUrl, (url) => {
        const target = parseAppRequestUrl(url);
        if (target.kind !== 'book' && target.kind !== 'cover') return;

        expect(target.bookId).toMatch(BOOK_ID_PATTERN);
        expect(`/${target.bookId}`).toBe(decodedPathOf(url));
      }),
      { numRuns },
    );
  });

  it('デコードしたパスに `..` の区切りがあれば、何としても通らない', () => {
    fc.assert(
      fc.property(anyUrl, (url) => {
        const decoded = decodedPathOf(url);
        fc.pre(decoded?.split('/').includes('..') === true);

        const target = parseAppRequestUrl(url);

        expect(['ui', 'book', 'cover']).not.toContain(target.kind);
      }),
      { numRuns, maxSkipsPerRun: 100 },
    );
  });
});
