import { describe, expect, it } from 'vitest';
import type {
  EngineFlow,
  WritingAxis,
} from '../../src/renderer/application/ports/reader-engine.ts';
import {
  readerKeyAction,
  type KeyInput,
  type KeyLayout,
  type KeyTarget,
  type ReaderKeyAction,
} from '../../src/renderer/domain/reader-keys.ts';
import type { ReaderPanel } from '../../src/renderer/state/reader-store.ts';

// 読書のキー割り当ての規則（詳細設計§11.6、UI設計書§6.3）。向きの表は、設計書の表の行をそのまま並べる。

type MutuallyAssignable<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

describe('規則の型は、ポートとストアの型と、同じ値の並び（domain は、それらを import できないので、写している）', () => {
  it('組み方向・表示方式・パネルの型が、互いに代入できる', () => {
    const sameAxis: MutuallyAssignable<KeyLayout['axis'], WritingAxis> = true;
    const sameFlow: MutuallyAssignable<KeyLayout['flow'], EngineFlow> = true;
    // 設定のパネルは、`open-settings` で開く（`toggle-panel` では開かない）ので、残りの4つが同じ並びになる
    const samePanel: MutuallyAssignable<
      Extract<ReaderKeyAction, { type: 'toggle-panel' }>['panel'],
      Exclude<ReaderPanel, 'settings'>
    > = true;
    expect([sameAxis, sameFlow, samePanel]).toEqual([true, true, true]);
  });
});

const keyOf = (key: string, modifiers: Partial<Omit<KeyInput, 'key'>> = {}): KeyInput => ({
  key,
  shiftKey: false,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  ...modifiers,
});
const cmd = (key: string, modifiers: Partial<Omit<KeyInput, 'key' | 'metaKey'>> = {}): KeyInput =>
  keyOf(key, { ...modifiers, metaKey: true });

const layoutOf = (
  axis: KeyLayout['axis'],
  pageProgression: KeyLayout['pageProgression'],
  flow: KeyLayout['flow'],
): KeyLayout => ({ axis, pageProgression, flow });

const NEXT: ReaderKeyAction = { type: 'next' };
const PREV: ReaderKeyAction = { type: 'prev' };

/** UI設計書§6.3 の表の行。向きは、組み方向（縦書きか）とページ進行方向で決まる */
const DIRECTION_ROWS: readonly {
  name: string;
  layout: KeyLayout;
  forward: string;
  backward: string;
}[] = [
  {
    name: '横書き・左開き（ltr）・頁をめくる',
    layout: layoutOf('horizontal', 'ltr', 'paginated'),
    forward: 'ArrowRight',
    backward: 'ArrowLeft',
  },
  {
    name: '横書き・左開き（default）・頁をめくる',
    layout: layoutOf('horizontal', 'default', 'paginated'),
    forward: 'ArrowRight',
    backward: 'ArrowLeft',
  },
  {
    name: '横書き・右開き（rtl）・頁をめくる',
    layout: layoutOf('horizontal', 'rtl', 'paginated'),
    forward: 'ArrowLeft',
    backward: 'ArrowRight',
  },
  {
    name: '横書き・左開き（ltr）・スクロール',
    layout: layoutOf('horizontal', 'ltr', 'scrolled'),
    forward: 'ArrowRight',
    backward: 'ArrowLeft',
  },
  {
    name: '横書き・右開き（rtl）・スクロール',
    layout: layoutOf('horizontal', 'rtl', 'scrolled'),
    forward: 'ArrowLeft',
    backward: 'ArrowRight',
  },
  {
    name: '縦書き（rtl）',
    layout: layoutOf('vertical', 'rtl', 'scrolled'),
    forward: 'ArrowLeft',
    backward: 'ArrowRight',
  },
  {
    // ページ進行方向が ltr の縦書きでも、右から左へ読む（foliate-js の goLeft・goRight は、ここで食い違う。M1-01c）
    name: '縦書き（ltr）',
    layout: layoutOf('vertical', 'ltr', 'scrolled'),
    forward: 'ArrowLeft',
    backward: 'ArrowRight',
  },
  {
    name: '縦書き（default）',
    layout: layoutOf('vertical', 'default', 'scrolled'),
    forward: 'ArrowLeft',
    backward: 'ArrowRight',
  },
];

describe('readerKeyAction：進む・戻る（UI設計書§6.3 の表）', () => {
  it.each(DIRECTION_ROWS)(
    '$name：矢印キーの向きで、進む・戻る',
    ({ layout, forward, backward }) => {
      expect(readerKeyAction(keyOf(forward), layout, 'other')).toEqual(NEXT);
      expect(readerKeyAction(keyOf(backward), layout, 'other')).toEqual(PREV);
    },
  );

  it.each(DIRECTION_ROWS)(
    '$name：Space・PageDown は進む。Shift+Space・PageUp は戻る（向きに関係しない）',
    ({ layout }) => {
      expect(readerKeyAction(keyOf(' '), layout, 'other')).toEqual(NEXT);
      expect(readerKeyAction(keyOf('PageDown'), layout, 'other')).toEqual(NEXT);
      expect(readerKeyAction(keyOf(' ', { shiftKey: true }), layout, 'other')).toEqual(PREV);
      expect(readerKeyAction(keyOf('PageUp'), layout, 'other')).toEqual(PREV);
    },
  );

  it.each(DIRECTION_ROWS)(
    '$name：Shift を足した矢印・PageDown・PageUp は、割り当てなし（本文の選択の操作に任せる）',
    ({ layout, forward, backward }) => {
      expect(readerKeyAction(keyOf(forward, { shiftKey: true }), layout, 'other')).toBeNull();
      expect(readerKeyAction(keyOf(backward, { shiftKey: true }), layout, 'other')).toBeNull();
      expect(readerKeyAction(keyOf('PageDown', { shiftKey: true }), layout, 'other')).toBeNull();
      expect(readerKeyAction(keyOf('PageUp', { shiftKey: true }), layout, 'other')).toBeNull();
    },
  );
});

describe('readerKeyAction：少しずつ動く（横書きのスクロール表示）', () => {
  it.each([
    ['ltr', layoutOf('horizontal', 'ltr', 'scrolled')],
    ['rtl', layoutOf('horizontal', 'rtl', 'scrolled')],
    ['default', layoutOf('horizontal', 'default', 'scrolled')],
  ] as const)('横書き・スクロール（%s）：↓・↑ は、少しずつ動く', (_name, layout) => {
    expect(readerKeyAction(keyOf('ArrowDown'), layout, 'other')).toEqual({ type: 'scroll-down' });
    expect(readerKeyAction(keyOf('ArrowUp'), layout, 'other')).toEqual({ type: 'scroll-up' });
  });

  it.each([
    ['横書き・頁をめくる', layoutOf('horizontal', 'ltr', 'paginated')],
    ['縦書き', layoutOf('vertical', 'rtl', 'scrolled')],
  ] as const)('%s：↓・↑ は、割り当てなし', (_name, layout) => {
    expect(readerKeyAction(keyOf('ArrowDown'), layout, 'other')).toBeNull();
    expect(readerKeyAction(keyOf('ArrowUp'), layout, 'other')).toBeNull();
  });

  it('横書き・スクロールでも、←・→ は、進む・戻る（1画面ずつ）', () => {
    const layout = layoutOf('horizontal', 'ltr', 'scrolled');
    expect(readerKeyAction(keyOf('ArrowRight'), layout, 'other')).toEqual(NEXT);
    expect(readerKeyAction(keyOf('ArrowLeft'), layout, 'other')).toEqual(PREV);
  });
});

describe('readerKeyAction：キーを受けた要素（target）と、本の状態（layout）', () => {
  const layout = layoutOf('horizontal', 'ltr', 'paginated');

  it.each(['text', 'widget'] as const)(
    '%s：文字入力・部品の操作を優先し、矢印・Space・PageDown・↓ を、本文の操作にしない',
    (target) => {
      const scrolled = layoutOf('horizontal', 'ltr', 'scrolled');
      for (const key of [
        'ArrowRight',
        'ArrowLeft',
        'ArrowDown',
        'ArrowUp',
        ' ',
        'PageDown',
        'PageUp',
      ]) {
        expect(readerKeyAction(keyOf(key), scrolled, target)).toBeNull();
      }
      expect(readerKeyAction(keyOf(' ', { shiftKey: true }), layout, target)).toBeNull();
    },
  );

  it('control（ボタン・リンクなど）：Space は部品に任せ、矢印・PageDown・PageUp は、本文を動かす', () => {
    expect(readerKeyAction(keyOf(' '), layout, 'control')).toBeNull();
    expect(readerKeyAction(keyOf(' ', { shiftKey: true }), layout, 'control')).toBeNull();
    expect(readerKeyAction(keyOf('ArrowRight'), layout, 'control')).toEqual(NEXT);
    expect(readerKeyAction(keyOf('ArrowLeft'), layout, 'control')).toEqual(PREV);
    expect(readerKeyAction(keyOf('PageDown'), layout, 'control')).toEqual(NEXT);
    expect(readerKeyAction(keyOf('PageUp'), layout, 'control')).toEqual(PREV);
  });

  it('control：横書きのスクロールなら、↓・↑ も本文を動かす', () => {
    const scrolled = layoutOf('horizontal', 'ltr', 'scrolled');
    expect(readerKeyAction(keyOf('ArrowDown'), scrolled, 'control')).toEqual({
      type: 'scroll-down',
    });
    expect(readerKeyAction(keyOf('ArrowUp'), scrolled, 'control')).toEqual({ type: 'scroll-up' });
  });

  it.each(['text', 'widget', 'control', 'other'] as const)(
    '%s：本が表示されていない（layout が null）ときは、進む・戻る・少しずつ動くを使わない',
    (target) => {
      for (const key of [
        'ArrowRight',
        'ArrowLeft',
        'ArrowDown',
        'ArrowUp',
        ' ',
        'PageDown',
        'PageUp',
      ]) {
        expect(readerKeyAction(keyOf(key), null, target)).toBeNull();
      }
    },
  );

  it('割り当てのないキー（英字・Enter・Home・End・Tab）は、割り当てなし', () => {
    for (const key of ['a', 'j', 'Enter', 'Home', 'End', 'Tab', 'Backspace', 'F5']) {
      expect(readerKeyAction(keyOf(key), layout, 'other')).toBeNull();
    }
  });
});

describe('readerKeyAction：Cmd のキー', () => {
  const CASES: readonly (readonly [string, KeyInput, ReaderKeyAction])[] = [
    ['Cmd+]：次の章', cmd(']'), { type: 'next-section' }],
    ['Cmd+[：前の章', cmd('['), { type: 'prev-section' }],
    ['Cmd+1：目次', cmd('1'), { type: 'toggle-panel', panel: 'toc' }],
    ['Cmd+2：しおり', cmd('2'), { type: 'toggle-panel', panel: 'bookmarks' }],
    ['Cmd+3：注釈', cmd('3'), { type: 'toggle-panel', panel: 'annotations' }],
    ['Cmd+4：検索', cmd('4'), { type: 'toggle-panel', panel: 'search' }],
    ['Cmd+F：検索を開いて入力欄へ', cmd('f'), { type: 'open-search' }],
    ['Cmd+F（Caps Lock で大文字）', cmd('F'), { type: 'open-search' }],
    ['Cmd+D：しおりを足す', cmd('d'), { type: 'add-bookmark' }],
    ['Cmd+,：表示設定', cmd(','), { type: 'open-settings' }],
    ['Cmd+=：文字を大きく（US 配列）', cmd('='), { type: 'font-larger' }],
    [
      'Cmd+Shift+=（＋）：文字を大きく（US 配列）',
      cmd('+', { shiftKey: true }),
      { type: 'font-larger' },
    ],
    [
      'Cmd+Shift+-（＝）：文字を大きく（JIS 配列）',
      cmd('=', { shiftKey: true }),
      { type: 'font-larger' },
    ],
    ['Cmd+-：文字を小さく', cmd('-'), { type: 'font-smaller' }],
    ['Cmd+0：文字を標準に', cmd('0'), { type: 'font-reset' }],
    ['Cmd+W：蔵書へ戻る', cmd('w'), { type: 'back-to-library' }],
  ];

  it.each(CASES)('%s', (_name, input, expected) => {
    expect(readerKeyAction(input, layoutOf('horizontal', 'ltr', 'paginated'), 'other')).toEqual(
      expected,
    );
  });

  it.each(CASES)('%s：本の状態と、キーを受けた要素に関係なく、同じ', (_name, input, expected) => {
    for (const layout of [null, layoutOf('vertical', 'rtl', 'scrolled')]) {
      for (const target of [
        'text',
        'widget',
        'control',
        'other',
      ] as const satisfies readonly KeyTarget[]) {
        expect(readerKeyAction(input, layout, target)).toEqual(expected);
      }
    }
  });

  it('Shift を足すと、割り当てなし（文字を大きくする `=`・`+` を除く）', () => {
    for (const key of [']', '[', '1', '2', '3', '4', 'f', 'd', ',', '-', '0', 'w']) {
      expect(readerKeyAction(cmd(key, { shiftKey: true }), null, 'other')).toBeNull();
    }
  });

  it('割り当てのない Cmd の組み合わせは、割り当てなし（Cmd+Q・Cmd+O は、アプリ全体のキー）', () => {
    for (const key of ['q', 'o', 'a', 'c', 'v', 'z', '5', 'ArrowRight', 'Enter', ' ']) {
      expect(
        readerKeyAction(cmd(key), layoutOf('horizontal', 'ltr', 'paginated'), 'other'),
      ).toBeNull();
    }
  });
});

describe('readerKeyAction：Esc と、Alt・Ctrl', () => {
  it.each(['text', 'widget', 'control', 'other'] as const)(
    '%s：Esc は、本の状態に関係なく、閉じる操作',
    (target) => {
      expect(readerKeyAction(keyOf('Escape'), null, target)).toEqual({ type: 'escape' });
      expect(
        readerKeyAction(keyOf('Escape'), layoutOf('vertical', 'rtl', 'scrolled'), target),
      ).toEqual({ type: 'escape' });
    },
  );

  it('Esc に Cmd・Shift を足すと、割り当てなし', () => {
    expect(readerKeyAction(cmd('Escape'), null, 'other')).toBeNull();
    expect(readerKeyAction(keyOf('Escape', { shiftKey: true }), null, 'other')).toBeNull();
  });

  it('Alt か Ctrl が押されているときは、どのキーも割り当てなし（OS・ブラウザのキーに任せる）', () => {
    const layout = layoutOf('horizontal', 'ltr', 'paginated');
    for (const modifiers of [
      { altKey: true },
      { ctrlKey: true },
      { altKey: true, ctrlKey: true },
    ]) {
      for (const key of ['ArrowRight', ' ', 'PageDown', 'Escape', ']', '1', 'f', '=']) {
        expect(readerKeyAction(keyOf(key, modifiers), layout, 'other')).toBeNull();
        expect(readerKeyAction(cmd(key, modifiers), layout, 'other')).toBeNull();
      }
    }
  });
});
