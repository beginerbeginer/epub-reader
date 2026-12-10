import { describe, expect, it } from 'vitest';
import {
  axisOfWritingMode,
  causeOfReason,
  convertToc,
  isRealFraction,
  pageProgressionOf,
} from '../../src/renderer/adapters/foliate/convert.ts';
import type { FoliateTocItem } from '../../src/renderer/adapters/foliate/foliate-types.ts';

// アダプタ（M3-06a）の純粋な部分：foliate-js の値を、ReaderEngine の型に直す（詳細設計§5.4）。
// DOM も foliate-js も使わない。foliate-js を動かす確認は、エンジン契約試験（tests/engine/）が受け持つ。

describe('convertToc：目次の変換', () => {
  it('空の目次は、空の配列になる', () => {
    expect(convertToc([])).toStrictEqual([]);
  });

  it('目次が無い本（undefined・null）は、空の配列になる（EPUB は、目次が無くても開ける）', () => {
    expect(convertToc(undefined)).toStrictEqual([]);
    expect(convertToc(null)).toStrictEqual([]);
  });

  it('節の無い項目（subitems が null）は、children が空の配列になる', () => {
    const items: FoliateTocItem[] = [
      { label: '第1章', href: 'EPUB/text/ch1.xhtml', subitems: null },
    ];

    expect(convertToc(items)).toStrictEqual([
      { label: '第1章', href: 'EPUB/text/ch1.xhtml', children: [] },
    ]);
  });

  it('subitems が空の配列でも、children は空の配列になる', () => {
    const items: FoliateTocItem[] = [{ label: '第1章', href: 'a.xhtml', subitems: [] }];

    expect(convertToc(items)).toStrictEqual([{ label: '第1章', href: 'a.xhtml', children: [] }]);
  });

  it('subitems が無い（プロパティが無い）項目も、children は空の配列になる', () => {
    const items: FoliateTocItem[] = [{ label: '第1章', href: 'a.xhtml' }];

    expect(convertToc(items)).toStrictEqual([{ label: '第1章', href: 'a.xhtml', children: [] }]);
  });

  it('入れ子は、順序と階層を保って、children に入る（3階層）', () => {
    const items: FoliateTocItem[] = [
      { label: '第1章', href: 'ch1.xhtml', subitems: null },
      {
        label: '第2章',
        href: 'ch2.xhtml',
        subitems: [
          { label: '2.1', href: 'ch2.xhtml#sec-2-1', subitems: null },
          {
            label: '2.2',
            href: 'ch2.xhtml#sec-2-2',
            subitems: [{ label: '2.2.1', href: 'ch2.xhtml#sec-2-2-1', subitems: null }],
          },
        ],
      },
      { label: '第3章', href: 'ch3.xhtml', subitems: null },
    ];

    expect(convertToc(items)).toStrictEqual([
      { label: '第1章', href: 'ch1.xhtml', children: [] },
      {
        label: '第2章',
        href: 'ch2.xhtml',
        children: [
          { label: '2.1', href: 'ch2.xhtml#sec-2-1', children: [] },
          {
            label: '2.2',
            href: 'ch2.xhtml#sec-2-2',
            children: [{ label: '2.2.1', href: 'ch2.xhtml#sec-2-2-1', children: [] }],
          },
        ],
      },
      { label: '第3章', href: 'ch3.xhtml', children: [] },
    ]);
  });

  it('foliate-js が付ける、ほかのプロパティ（id など）は、持ち込まない', () => {
    const items = [{ label: '第1章', href: 'a.xhtml', subitems: null, id: 7, extra: 'x' }];

    const [converted] = convertToc(items);

    expect(Object.keys(converted ?? {}).sort()).toStrictEqual(['children', 'href', 'label']);
  });

  it('渡した配列を、書き換えない', () => {
    const items: FoliateTocItem[] = [
      {
        label: '第1章',
        href: 'a.xhtml',
        subitems: [{ label: '1.1', href: 'a.xhtml#s', subitems: null }],
      },
    ];
    const before = JSON.stringify(items);

    convertToc(items);

    expect(JSON.stringify(items)).toBe(before);
  });
});

describe('causeOfReason：relocate の reason から、RelocationCause への変換', () => {
  // 詳細設計§5.4「通知の種類と、保存の対象」の表。
  it.each([
    ['page', 'user'],
    ['scroll', 'user'],
    ['snap', 'user'],
  ] as const)('reason %s は、利用者の操作（user）', (reason, cause) => {
    expect(causeOfReason(reason, false)).toBe(cause);
  });

  it('reason が無い（undefined・null。スクロール表示の next・prev）は、利用者の操作（user）', () => {
    expect(causeOfReason(undefined, false)).toBe('user');
    expect(causeOfReason(null, false)).toBe('user');
  });

  it('本を開いている最中の navigation・anchor は、位置の復元（restore）の一部', () => {
    expect(causeOfReason('navigation', true)).toBe('restore');
    expect(causeOfReason('anchor', true)).toBe('restore');
  });

  it('本を開いたあとの anchor（組み直し）は、layout', () => {
    expect(causeOfReason('anchor', false)).toBe('layout');
  });

  it('本を開いたあとの navigation は、移動を作る（M3-06b）までは、layout（保存しない側）', () => {
    expect(causeOfReason('navigation', false)).toBe('layout');
  });

  it('selection（選択を見える位置へ動かす）は、layout', () => {
    expect(causeOfReason('selection', false)).toBe('layout');
    expect(causeOfReason('selection', true)).toBe('layout');
  });

  it('表にない reason（foliate-js の更新で増えたもの）は、layout（保存しない側）', () => {
    expect(causeOfReason('something-new', false)).toBe('layout');
    expect(causeOfReason('something-new', true)).toBe('layout');
    expect(causeOfReason('', false)).toBe('layout');
  });

  it('利用者の操作の reason は、開いている最中でも、user のまま（時間で区切らず、reason で絞る）', () => {
    expect(causeOfReason('page', true)).toBe('user');
    expect(causeOfReason('scroll', true)).toBe('user');
    expect(causeOfReason(undefined, true)).toBe('user');
  });
});

describe('isRealFraction：仮の通知の判定（SP-00）', () => {
  it('有限の数は、本物（0 と 1 を含む）', () => {
    expect(isRealFraction(0)).toBe(true);
    expect(isRealFraction(0.5)).toBe(true);
    expect(isRealFraction(1)).toBe(true);
  });

  it('NaN・無限大・数でないもの（undefined・null・文字列）は、仮の通知', () => {
    expect(isRealFraction(Number.NaN)).toBe(false);
    expect(isRealFraction(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isRealFraction(Number.NEGATIVE_INFINITY)).toBe(false);
    expect(isRealFraction(undefined)).toBe(false);
    expect(isRealFraction(null)).toBe(false);
    expect(isRealFraction('0.5')).toBe(false);
  });
});

describe('axisOfWritingMode：書字方向の判定（詳細設計§5.4）', () => {
  it.each(['vertical-rl', 'vertical-lr'])('%s は、縦書き（vertical）', (value) => {
    expect(axisOfWritingMode(value)).toBe('vertical');
  });

  it.each(['horizontal-tb', '', 'lr-tb', 'sideways-rl'])('%j は、横書き（horizontal）', (value) => {
    expect(axisOfWritingMode(value)).toBe('horizontal');
  });
});

describe('pageProgressionOf：ページ進行方向（book.dir）', () => {
  it('ltr・rtl は、そのまま', () => {
    expect(pageProgressionOf('ltr')).toBe('ltr');
    expect(pageProgressionOf('rtl')).toBe('rtl');
  });

  it('指定が無い（null・undefined）か、ほかの値は、default', () => {
    expect(pageProgressionOf(null)).toBe('default');
    expect(pageProgressionOf(undefined)).toBe('default');
    expect(pageProgressionOf('default')).toBe('default');
    expect(pageProgressionOf('auto')).toBe('default');
  });
});
