import { describe, expect, it } from 'vitest';
import type { EngineMove } from '../../src/renderer/application/ports/reader-engine.ts';
import { createStores } from '../../src/renderer/state/stores.ts';
import type { Stores } from '../../src/renderer/state/stores.ts';
import {
  installReaderKeys,
  keyInputOf,
  keyLayoutOf,
  keyTargetOf,
} from '../../src/renderer/ui/reader-keys.ts';
import type { KeyTargetElement, ReaderKeyEvent } from '../../src/renderer/ui/reader-keys.ts';
import { DEFAULT_SETTINGS } from '../../src/shared/constants.ts';
import type { KeyTarget } from '../../src/renderer/domain/reader-keys.ts';
import { makeSection } from './support/state-fixtures.ts';

// 読書のキー操作の配線（詳細設計§11.5。M3-10b）。ブラウザは使わない。`document`・要素・イベントは、規則に要る項目
// だけを持つ作り物（実際の DOM での確認は、UI 試験 `tests/ui/reader-keys.spec.ts`）。

interface ElementSpec {
  tag: string;
  type?: string;
  role?: string;
  href?: string;
  /** `isContentEditable`。 */
  editable?: boolean;
}

/** 属性を、`getAttribute` で返す、要素の作り物。タグ名は、DOM と同じく、大文字で返す。 */
function element({ tag, type, role, href, editable = false }: ElementSpec): KeyTargetElement {
  const attributes: Record<string, string> = {
    ...(type !== undefined && { type }),
    ...(role !== undefined && { role }),
    ...(href !== undefined && { href }),
  };
  return {
    tagName: tag.toUpperCase(),
    isContentEditable: editable,
    getAttribute: (name) => attributes[name] ?? null,
  };
}

describe('keyTargetOf：キーを受けた要素の種類（詳細設計§11.5の表）', () => {
  const rows: readonly [string, ElementSpec, KeyTarget][] = [
    // text：文字を入力する欄
    ['input（type なし）', { tag: 'input' }, 'text'],
    ['input type=text', { tag: 'input', type: 'text' }, 'text'],
    ['input type=search', { tag: 'input', type: 'search' }, 'text'],
    ['input type=email', { tag: 'input', type: 'email' }, 'text'],
    ['input type=password', { tag: 'input', type: 'password' }, 'text'],
    ['input type=number', { tag: 'input', type: 'number' }, 'text'],
    ['input type=date', { tag: 'input', type: 'date' }, 'text'],
    ['input の type が大文字（TEXT）', { tag: 'input', type: 'TEXT' }, 'text'],
    ['textarea', { tag: 'textarea' }, 'text'],
    ['編集できる div（contenteditable）', { tag: 'div', editable: true }, 'text'],
    ['role=textbox', { tag: 'div', role: 'textbox' }, 'text'],
    ['role=searchbox', { tag: 'div', role: 'searchbox' }, 'text'],
    ['role=combobox', { tag: 'div', role: 'combobox' }, 'text'],
    // widget：矢印・Space・PageUp・PageDown を、自分で使う部品
    ['select', { tag: 'select' }, 'widget'],
    ['input type=radio', { tag: 'input', type: 'radio' }, 'widget'],
    ['input type=checkbox', { tag: 'input', type: 'checkbox' }, 'widget'],
    ['input type=range', { tag: 'input', type: 'range' }, 'widget'],
    ['input の type が大文字（CHECKBOX）', { tag: 'input', type: 'CHECKBOX' }, 'widget'],
    ['role=radio', { tag: 'div', role: 'radio' }, 'widget'],
    ['role=checkbox', { tag: 'div', role: 'checkbox' }, 'widget'],
    ['role=tab', { tag: 'div', role: 'tab' }, 'widget'],
    ['role=slider', { tag: 'div', role: 'slider' }, 'widget'],
    ['role=option', { tag: 'li', role: 'option' }, 'widget'],
    ['role=treeitem', { tag: 'li', role: 'treeitem' }, 'widget'],
    ['role=menuitem', { tag: 'li', role: 'menuitem' }, 'widget'],
    ['role=menuitemcheckbox', { tag: 'li', role: 'menuitemcheckbox' }, 'widget'],
    ['role=menuitemradio', { tag: 'li', role: 'menuitemradio' }, 'widget'],
    ['role=listbox', { tag: 'ul', role: 'listbox' }, 'widget'],
    ['role=tree', { tag: 'ul', role: 'tree' }, 'widget'],
    ['role=tablist', { tag: 'div', role: 'tablist' }, 'widget'],
    ['role=spinbutton', { tag: 'div', role: 'spinbutton' }, 'widget'],
    ['role=switch', { tag: 'div', role: 'switch' }, 'widget'],
    ['role=tab のボタン（role を、タグより先に見る）', { tag: 'button', role: 'tab' }, 'widget'],
    ['role の先頭の語だけを見る（slider button）', { tag: 'div', role: 'slider button' }, 'widget'],
    ['role の大文字・前後の空白は、無視する', { tag: 'div', role: '  Slider ' }, 'widget'],
    // control：Space・Enter で動かす部品
    ['button', { tag: 'button' }, 'control'],
    ['summary', { tag: 'summary' }, 'control'],
    ['href を持つ a', { tag: 'a', href: '#x' }, 'control'],
    ['input type=button', { tag: 'input', type: 'button' }, 'control'],
    ['input type=submit', { tag: 'input', type: 'submit' }, 'control'],
    ['input type=reset', { tag: 'input', type: 'reset' }, 'control'],
    ['input type=image', { tag: 'input', type: 'image' }, 'control'],
    ['input type=color', { tag: 'input', type: 'color' }, 'control'],
    ['input type=file', { tag: 'input', type: 'file' }, 'control'],
    ['input の type が大文字を含む（Submit）', { tag: 'input', type: 'Submit' }, 'control'],
    ['role=button の div', { tag: 'div', role: 'button' }, 'control'],
    ['role=link の span', { tag: 'span', role: 'link' }, 'control'],
    ['role=button の a（href なし）', { tag: 'a', role: 'button' }, 'control'],
    // other：それ以外
    ['body', { tag: 'body' }, 'other'],
    ['div', { tag: 'div' }, 'other'],
    ['段落 p', { tag: 'p' }, 'other'],
    ['href のない a', { tag: 'a' }, 'other'],
    ['SVG の要素', { tag: 'svg' }, 'other'],
    ['知らない role（presentation）の div', { tag: 'div', role: 'presentation' }, 'other'],
    [
      'role=presentation でも、button は button',
      { tag: 'button', role: 'presentation' },
      'control',
    ],
  ];

  it.each(rows)('%s → %s', (_name, spec, expected) => {
    expect(keyTargetOf(element(spec))).toBe(expected);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['文字列', 'input'],
    ['数', 3],
    ['空のオブジェクト（document や window のように、要素でないもの）', {}],
    ['タグ名だけを持つオブジェクト', { tagName: 'INPUT' }],
    ['getAttribute が関数でないオブジェクト', { tagName: 'INPUT', getAttribute: 'type' }],
    ['タグ名が文字列でないオブジェクト', { tagName: 7, getAttribute: () => null }],
  ] as const)('要素でないもの（%s）は、other', (_name, value) => {
    expect(keyTargetOf(value)).toBe('other');
  });
});

describe('keyInputOf：イベントから、規則への入力を作る', () => {
  const event = (init: Partial<ReaderKeyEvent>): ReaderKeyEvent => ({
    key: 'a',
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    isComposing: false,
    defaultPrevented: false,
    target: null,
    preventDefault: () => undefined,
    ...init,
  });

  it('キーと4つの修飾キーを、そのまま写す（取り違えない）', () => {
    expect(
      keyInputOf(event({ key: 'ArrowLeft', shiftKey: true, metaKey: false, ctrlKey: false })),
    ).toStrictEqual({
      key: 'ArrowLeft',
      shiftKey: true,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
    });
    expect(keyInputOf(event({ key: ']', metaKey: true }))).toStrictEqual({
      key: ']',
      shiftKey: false,
      metaKey: true,
      ctrlKey: false,
      altKey: false,
    });
    expect(keyInputOf(event({ key: ' ', ctrlKey: true }))).toStrictEqual({
      key: ' ',
      shiftKey: false,
      metaKey: false,
      ctrlKey: true,
      altKey: false,
    });
    expect(keyInputOf(event({ key: 'PageDown', altKey: true }))).toStrictEqual({
      key: 'PageDown',
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      altKey: true,
    });
  });
});

describe('keyLayoutOf：ストアから、本の表示を作る', () => {
  it('本の文書が、まだ表示されていなければ、null（本が表示されていない）', () => {
    expect(keyLayoutOf(createStores())).toBeNull();
  });

  it('横書きは、文書の組み方向とページ進行方向のまま。表示方式は、設定の横書きの表示方式（頁をめくる）', () => {
    const stores = createStores();
    stores.reader.getState().setSection(makeSection('horizontal'));

    expect(keyLayoutOf(stores)).toStrictEqual({
      axis: 'horizontal',
      pageProgression: 'ltr',
      flow: 'paginated',
    });
  });

  it('横書きで、設定がスクロールなら、スクロール。設定を変えると、次に読むときから変わる', () => {
    const stores = createStores();
    stores.reader.getState().setSection(makeSection('horizontal'));
    stores.settings.getState().setSettings({ ...DEFAULT_SETTINGS, horizontalFlow: 'scrolled' });

    expect(keyLayoutOf(stores)?.flow).toBe('scrolled');

    stores.settings.getState().setSettings({ ...DEFAULT_SETTINGS, horizontalFlow: 'paginated' });

    expect(keyLayoutOf(stores)?.flow).toBe('paginated');
  });

  it('縦書きは、設定が頁をめくるでも、スクロール（縦書きは、いつもスクロール）', () => {
    const stores = createStores();
    stores.reader.getState().setSection(makeSection('vertical'));
    stores.settings.getState().setSettings({ ...DEFAULT_SETTINGS, horizontalFlow: 'paginated' });

    expect(keyLayoutOf(stores)).toStrictEqual({
      axis: 'vertical',
      pageProgression: 'rtl',
      flow: 'scrolled',
    });
  });

  it('ページ進行方向は、文書のとおり（右開きの横書き）', () => {
    const stores = createStores();
    stores.reader.getState().setSection({ ...makeSection('horizontal'), pageProgression: 'rtl' });

    expect(keyLayoutOf(stores)?.pageProgression).toBe('rtl');
  });
});

// ---- installReaderKeys ----

type Listener = (event: ReaderKeyEvent) => void;

interface FakeDocument {
  addEventListener(type: 'keydown', listener: Listener): void;
  removeEventListener(type: 'keydown', listener: Listener): void;
}

interface KeyInit {
  key: string;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
  target?: unknown;
}

interface Fired {
  /** `preventDefault` が呼ばれたか。 */
  prevented: boolean;
}

interface Harness {
  stores: Stores;
  /** 窓口の `move` が、呼ばれた順に受けた操作。 */
  moves: EngineMove[];
  /** 登録されている、`keydown` の聞き手の数。 */
  listenerCount: () => number;
  /** `addEventListener`・`removeEventListener` の呼び出し（`add:<種類>`・`remove:<種類>`）。呼ばれた順。 */
  registrations: () => readonly string[];
  /** 登録された聞き手へ、キーのイベントを届ける。 */
  press: (init: KeyInit) => Fired;
  dispose: () => void;
}

/** 本が表示されている状態（横書き・左開き・頁をめくる）で、聞き始める。`withBook: false` なら、本の文書がまだ表示されていない。 */
function install(options: { withBook?: boolean } = {}): Harness {
  const { withBook = true } = options;
  const stores = createStores();
  if (withBook) stores.reader.getState().setSection(makeSection('horizontal'));
  const moves: EngineMove[] = [];
  const listeners = new Set<Listener>();
  const registrations: string[] = [];
  const doc: FakeDocument = {
    addEventListener: (type, listener) => {
      registrations.push(`add:${type}`);
      listeners.add(listener);
    },
    removeEventListener: (type, listener) => {
      registrations.push(`remove:${type}`);
      listeners.delete(listener);
    },
  };
  const dispose = installReaderKeys(doc, {
    stores,
    readerService: {
      move: (move) => {
        moves.push(move);
        return Promise.resolve();
      },
    },
  });
  return {
    stores,
    moves,
    listenerCount: () => listeners.size,
    registrations: () => registrations,
    press: (init) => {
      let prevented = false;
      const event: ReaderKeyEvent = {
        key: init.key,
        shiftKey: init.shiftKey ?? false,
        metaKey: init.metaKey ?? false,
        ctrlKey: init.ctrlKey ?? false,
        altKey: init.altKey ?? false,
        isComposing: init.isComposing ?? false,
        defaultPrevented: init.defaultPrevented ?? false,
        target: init.target ?? element({ tag: 'body' }),
        preventDefault: () => {
          prevented = true;
        },
      };
      for (const listener of [...listeners]) listener(event);
      return { prevented };
    },
    dispose,
  };
}

describe('installReaderKeys：聞き始める・やめる', () => {
  it('`keydown` の聞き手を、1つだけ足す。返す関数で、同じ種類の聞き手を外す', () => {
    const harness = install();

    expect(harness.listenerCount()).toBe(1);
    expect(harness.registrations()).toStrictEqual(['add:keydown']);

    harness.dispose();

    expect(harness.listenerCount()).toBe(0);
    expect(harness.registrations()).toStrictEqual(['add:keydown', 'remove:keydown']);
  });

  it('外したあとのキーには、何もしない', () => {
    const harness = install();
    harness.dispose();

    const fired = harness.press({ key: 'ArrowRight' });

    expect(harness.moves).toStrictEqual([]);
    expect(fired.prevented).toBe(false);
  });
});

describe('installReaderKeys：キーを、窓口の move につなぐ', () => {
  const wired: readonly [string, KeyInit, EngineMove][] = [
    ['→（左開きの横書き）', { key: 'ArrowRight' }, 'next'],
    ['←（左開きの横書き）', { key: 'ArrowLeft' }, 'prev'],
    ['Space', { key: ' ' }, 'next'],
    ['Shift＋Space', { key: ' ', shiftKey: true }, 'prev'],
    ['PageDown', { key: 'PageDown' }, 'next'],
    ['PageUp', { key: 'PageUp' }, 'prev'],
    ['Cmd＋]', { key: ']', metaKey: true }, 'nextSection'],
    ['Cmd＋[', { key: '[', metaKey: true }, 'prevSection'],
  ];

  it.each(wired)('%s → move を1回呼び、ブラウザの既定の動作を止める', (_name, init, move) => {
    const harness = install();

    const fired = harness.press(init);

    expect(harness.moves).toStrictEqual([move]);
    expect(fired.prevented).toBe(true);
  });

  it('押すたびに、1回ずつ呼ぶ（間引きは、窓口の仕事）', () => {
    const harness = install();

    harness.press({ key: 'ArrowRight' });
    harness.press({ key: 'ArrowRight' });
    harness.press({ key: 'ArrowLeft' });

    expect(harness.moves).toStrictEqual(['next', 'next', 'prev']);
  });

  it('向きは、聞き始めたときでなく、押したときの本の表示で決める', () => {
    const harness = install({ withBook: false });

    harness.press({ key: 'ArrowLeft' });
    harness.stores.reader.getState().setSection(makeSection('vertical'));
    harness.press({ key: 'ArrowLeft' });
    harness.stores.reader.getState().setSection(makeSection('horizontal'));
    harness.press({ key: 'ArrowLeft' });

    expect(harness.moves).toStrictEqual(['next', 'prev']);
  });

  it('縦書きは、←で進み、→で戻る', () => {
    const harness = install({ withBook: false });
    harness.stores.reader.getState().setSection(makeSection('vertical'));

    harness.press({ key: 'ArrowLeft' });
    harness.press({ key: 'ArrowRight' });

    expect(harness.moves).toStrictEqual(['next', 'prev']);
  });

  it('右開きの横書きは、←で進み、→で戻る', () => {
    const harness = install({ withBook: false });
    harness.stores.reader
      .getState()
      .setSection({ ...makeSection('horizontal'), pageProgression: 'rtl' });

    harness.press({ key: 'ArrowLeft' });
    harness.press({ key: 'ArrowRight' });

    expect(harness.moves).toStrictEqual(['next', 'prev']);
  });
});

describe('installReaderKeys：手を出さないキー', () => {
  it('本の文書が、まだ表示されていなければ、何もしない', () => {
    const harness = install({ withBook: false });

    const fired = harness.press({ key: 'ArrowRight' });

    expect(harness.moves).toStrictEqual([]);
    expect(fired.prevented).toBe(false);
  });

  it('変換の途中（isComposing）のキーは、何もしない', () => {
    const harness = install();

    const fired = harness.press({ key: 'ArrowRight', isComposing: true });

    expect(harness.moves).toStrictEqual([]);
    expect(fired.prevented).toBe(false);
  });

  it('ほかが処理した（defaultPrevented）キーは、何もしない', () => {
    const harness = install();

    const fired = harness.press({ key: 'ArrowRight', defaultPrevented: true });

    expect(harness.moves).toStrictEqual([]);
    expect(fired.prevented).toBe(false);
  });

  it.each([
    ['→', { key: 'ArrowRight' }],
    ['Space', { key: ' ' }],
    ['PageDown', { key: 'PageDown' }],
  ] as const)('文字の入力欄では、%s を、本に使わない', (_name, init) => {
    const harness = install();

    const fired = harness.press({ ...init, target: element({ tag: 'input', type: 'text' }) });

    expect(harness.moves).toStrictEqual([]);
    expect(fired.prevented).toBe(false);
  });

  it('矢印を自分で使う部品（select）でも、本に使わない', () => {
    const harness = install();

    const fired = harness.press({ key: 'ArrowRight', target: element({ tag: 'select' }) });

    expect(harness.moves).toStrictEqual([]);
    expect(fired.prevented).toBe(false);
  });

  it('ボタンでは、Space をボタンに任せ（本に使わない）、矢印は、本に使う', () => {
    const harness = install();
    const button = element({ tag: 'button' });

    const space = harness.press({ key: ' ', target: button });
    const arrow = harness.press({ key: 'ArrowRight', target: button });

    expect(harness.moves).toStrictEqual(['next']);
    expect(space.prevented).toBe(false);
    expect(arrow.prevented).toBe(true);
  });

  it.each([
    ['Cmd＋→', { key: 'ArrowRight', metaKey: true }],
    ['Alt＋→', { key: 'ArrowRight', altKey: true }],
    ['Ctrl＋→', { key: 'ArrowRight', ctrlKey: true }],
    ['Ctrl＋Space', { key: ' ', ctrlKey: true }],
    ['Alt＋PageDown', { key: 'PageDown', altKey: true }],
    ['Shift＋→', { key: 'ArrowRight', shiftKey: true }],
  ] as const)('%s は、OS・ブラウザのキーとして残す', (_name, init) => {
    const harness = install();

    const fired = harness.press(init);

    expect(harness.moves).toStrictEqual([]);
    expect(fired.prevented).toBe(false);
  });

  it.each([
    ['Cmd＋2（しおりのパネル）', { key: '2', metaKey: true }],
    ['Cmd＋3（注釈のパネル）', { key: '3', metaKey: true }],
    ['Cmd＋4（検索のパネル）', { key: '4', metaKey: true }],
    ['Cmd＋F（検索）', { key: 'f', metaKey: true }],
    ['Cmd＋D（しおり）', { key: 'd', metaKey: true }],
    ['Cmd＋,（設定）', { key: ',', metaKey: true }],
    ['Cmd＋=（文字を大きく）', { key: '=', metaKey: true }],
    ['Cmd＋-（文字を小さく）', { key: '-', metaKey: true }],
    ['Cmd＋0（文字の大きさを戻す）', { key: '0', metaKey: true }],
    ['Cmd＋W（蔵書へ戻る）', { key: 'w', metaKey: true }],
    ['Esc', { key: 'Escape' }],
  ] as const)('まだ、つないでいない操作（%s）は、何もせず、キーを残す', (_name, init) => {
    const harness = install();

    const fired = harness.press(init);

    expect(harness.moves).toStrictEqual([]);
    expect(fired.prevented).toBe(false);
  });

  it('横書きのスクロール表示の ↓（少しずつ動く操作。まだ、つないでいない）は、何もせず、キーを残す', () => {
    const harness = install();
    harness.stores.settings
      .getState()
      .setSettings({ ...DEFAULT_SETTINGS, horizontalFlow: 'scrolled' });

    const fired = harness.press({ key: 'ArrowDown' });

    expect(harness.moves).toStrictEqual([]);
    expect(fired.prevented).toBe(false);
  });
});

describe('installReaderKeys：目次のパネルの開閉（Cmd＋1。M3-11a）', () => {
  it('Cmd＋1 で、目次のパネルが開き、もう一度で閉じる。キーは止め、頁めくりの操作は呼ばない', () => {
    const harness = install();

    const opened = harness.press({ key: '1', metaKey: true });
    expect(harness.stores.reader.getState().panel).toBe('toc');
    const closed = harness.press({ key: '1', metaKey: true });
    expect(harness.stores.reader.getState().panel).toBeNull();

    expect(opened.prevented).toBe(true);
    expect(closed.prevented).toBe(true);
    expect(harness.moves).toStrictEqual([]);
  });

  it('別のパネルが開いているときの Cmd＋1 は、目次に切り替える（同時に開くパネルは1つ）', () => {
    const harness = install();
    harness.stores.reader.getState().openPanel('bookmarks');

    harness.press({ key: '1', metaKey: true });

    expect(harness.stores.reader.getState().panel).toBe('toc');
  });

  it('文字の入力欄にフォーカスがあっても、Cmd＋1 で開閉する（Cmd のキーは、要素に関わらず使う）', () => {
    const harness = install();

    const fired = harness.press({
      key: '1',
      metaKey: true,
      target: element({ tag: 'input', type: 'text' }),
    });

    expect(harness.stores.reader.getState().panel).toBe('toc');
    expect(fired.prevented).toBe(true);
  });

  it('本の文書が、まだ表示されていなくても、Cmd＋1 で開閉する（目次は、本が開いたときに入っている）', () => {
    const harness = install({ withBook: false });

    harness.press({ key: '1', metaKey: true });

    expect(harness.stores.reader.getState().panel).toBe('toc');
  });

  it.each([
    ['変換の途中（isComposing）', { key: '1', metaKey: true, isComposing: true }],
    ['ほかが処理した（defaultPrevented）', { key: '1', metaKey: true, defaultPrevented: true }],
    ['Shift つき', { key: '1', metaKey: true, shiftKey: true }],
    ['Alt つき', { key: '1', metaKey: true, altKey: true }],
    ['Ctrl つき', { key: '1', metaKey: true, ctrlKey: true }],
    ['Cmd なしの 1', { key: '1' }],
  ] as const)('%s の Cmd＋1 は、パネルを開閉しない', (_name, init) => {
    const harness = install();

    const fired = harness.press(init);

    expect(harness.stores.reader.getState().panel).toBeNull();
    expect(fired.prevented).toBe(false);
  });

  it.each([
    ['Cmd＋2（しおり）', '2'],
    ['Cmd＋3（注釈）', '3'],
    ['Cmd＋4（検索）', '4'],
  ] as const)('%s は、まだ、つないでいない。開いているパネルを変えない', (_name, key) => {
    const harness = install();
    harness.stores.reader.getState().openPanel('toc');

    const fired = harness.press({ key, metaKey: true });

    expect(harness.stores.reader.getState().panel).toBe('toc');
    expect(fired.prevented).toBe(false);
  });
});
