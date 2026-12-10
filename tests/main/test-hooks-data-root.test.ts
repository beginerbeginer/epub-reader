import { isAbsolute, join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { testDataRoot } from '../../src/main/test-hooks/data-root.ts';

// 試験用ビルドだけの、本の置き場（仮）。詳細設計§7.1「試験用ビルド」の「本の置き場（仮）」の行。
// 置き場は、基本設計§6.3 のレイアウト（ReaderData/sets/<世代ID>）の、世代のフォルダと同じ形にする。
// 試験の補助（tests/e2e/support/book-store.ts）が、同じ関数で本を置くので、置き場所が食い違わない。
//
// あえてやらなかったこと：
// - 実際にフォルダを作って確かめること。この関数は、パスを組み立てるだけで、ファイルに触れない。
//   置いた本が、app://book から返ることは、実Electronの試験（tests/e2e/sp05-book-display.spec.ts）が確かめる。

describe('testDataRoot：試験用ビルドの本の置き場（仮）', () => {
  it('userData の下の ReaderData/sets/e2e（基本設計§6.3 の世代のフォルダと同じ形）を指す', () => {
    expect(testDataRoot('/tmp/reader-e2e-abc')).toBe(
      join('/tmp/reader-e2e-abc', 'ReaderData', 'sets', 'e2e'),
    );
  });

  it('userData が違えば、置き場も違う（試験どうしが、本を共有しない）', () => {
    expect(testDataRoot('/tmp/reader-e2e-a')).not.toBe(testDataRoot('/tmp/reader-e2e-b'));
  });

  it('絶対パスの userData からは、絶対パスの置き場ができ、置き場は userData の中にある', () => {
    const userData = join(sep, 'tmp', 'reader-e2e-abc');

    const root = testDataRoot(userData);

    expect(isAbsolute(root)).toBe(true);
    const inside = relative(userData, root);
    expect(inside.startsWith('..')).toBe(false);
    expect(isAbsolute(inside)).toBe(false);
  });

  it('同じ入力からは、いつも同じ置き場ができる（呼ぶたびに変わると、置いた本が見つからなくなる）', () => {
    expect(testDataRoot('/tmp/reader-e2e-abc')).toBe(testDataRoot('/tmp/reader-e2e-abc'));
  });
});
