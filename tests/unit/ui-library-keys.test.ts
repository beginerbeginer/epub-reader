import { describe, expect, it } from 'vitest';
import { installLibraryKeys } from '../../src/renderer/ui/library-keys.ts';
import type { ReaderKeyEvent } from '../../src/renderer/ui/reader-keys.ts';

// 蔵書の画面の、取り込みのキー（`Cmd+O`）の配線（詳細設計§11.8。M3-04b1）。ブラウザは使わない。`document` とイベントは、
// 配線に要る項目だけを持つ作り物（実際の DOM で、キーで取り込みが始まることは、UI 試験 tests/ui/library-import.spec.ts）。
// 読書のキーの配線の試験（ui-reader-keys.test.ts）と同じ形。
//
// あえてやらなかったこと：
// - どの修飾キーの組み合わせが取り込みのキーかを、ここで細かく確かめること。それは規則 `isImportKey` の試験
//   （library-keys.test.ts・library-keys.prop.test.ts）の仕事。ここは、規則の結果で `preventDefault()` と取り込みの開始を
//   呼ぶ配線を確かめるのに要る数だけにする。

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
}

interface Harness {
  /** 取り込みの開始が、呼ばれた回数。 */
  imports: () => number;
  /** 登録されている、`keydown` の聞き手の数。 */
  listenerCount: () => number;
  /** `addEventListener`・`removeEventListener` の呼び出し（`add:<種類>`・`remove:<種類>`）。呼ばれた順。 */
  registrations: () => readonly string[];
  /** 登録された聞き手へ、キーのイベントを届ける。`preventDefault` が呼ばれた回数を返す。 */
  press: (init: KeyInit) => number;
  dispose: () => void;
}

/** 聞き始める。 */
function install(): Harness {
  let imports = 0;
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
  const dispose = installLibraryKeys(doc, () => {
    imports += 1;
  });
  return {
    imports: () => imports,
    listenerCount: () => listeners.size,
    registrations: () => registrations,
    press: (init) => {
      let prevented = 0;
      const event: ReaderKeyEvent = {
        key: init.key,
        shiftKey: init.shiftKey ?? false,
        metaKey: init.metaKey ?? false,
        ctrlKey: init.ctrlKey ?? false,
        altKey: init.altKey ?? false,
        isComposing: init.isComposing ?? false,
        defaultPrevented: init.defaultPrevented ?? false,
        target: null,
        preventDefault: () => {
          prevented += 1;
        },
      };
      for (const listener of [...listeners]) listener(event);
      return prevented;
    },
    dispose,
  };
}

describe('installLibraryKeys：Cmd+O', () => {
  it('Cmd+O を受けると、キーをブラウザに渡さず（preventDefault を 1 回）、取り込みを 1 回始める', () => {
    const harness = install();

    const prevented = harness.press({ key: 'o', metaKey: true });

    expect(prevented).toBe(1);
    expect(harness.imports()).toBe(1);
  });

  it('Caps Lock で大文字になった Cmd+O（key が O）も、同じに受ける', () => {
    const harness = install();

    const prevented = harness.press({ key: 'O', metaKey: true });

    expect(prevented).toBe(1);
    expect(harness.imports()).toBe(1);
  });

  it.each([
    ['Shift をおした Cmd+O', { key: 'O', metaKey: true, shiftKey: true }],
    ['Ctrl をおした Cmd+O', { key: 'o', metaKey: true, ctrlKey: true }],
    ['Option をおした Cmd+O', { key: 'o', metaKey: true, altKey: true }],
    ['Cmd をおさない o', { key: 'o' }],
    ['Cmd+P（別のキー）', { key: 'p', metaKey: true }],
  ] satisfies readonly (readonly [string, KeyInit])[])(
    '%s は、受け流す（preventDefault も、取り込みの開始も、呼ばない）',
    (_name, init) => {
      const harness = install();

      const prevented = harness.press(init);

      expect(prevented).toBe(0);
      expect(harness.imports()).toBe(0);
    },
  );

  it('変換の途中（isComposing）の Cmd+O は、受け流す', () => {
    const harness = install();

    const prevented = harness.press({ key: 'o', metaKey: true, isComposing: true });

    expect(prevented).toBe(0);
    expect(harness.imports()).toBe(0);
  });

  it('ほかが処理済み（defaultPrevented）の Cmd+O も、受ける。読書のキーと違い、見送らない', () => {
    const harness = install();

    const prevented = harness.press({ key: 'o', metaKey: true, defaultPrevented: true });

    expect(prevented).toBe(1);
    expect(harness.imports()).toBe(1);
  });

  it('続けて押すと、そのたびに、preventDefault を呼び、取り込みを始める（取り込み中かは、呼ばれる側が決める）', () => {
    const harness = install();

    const first = harness.press({ key: 'o', metaKey: true });
    const second = harness.press({ key: 'o', metaKey: true });

    expect(first).toBe(1);
    expect(second).toBe(1);
    expect(harness.imports()).toBe(2);
  });

  it('`keydown` の聞き手を、1 つだけ足す。返す関数で、同じ種類の聞き手を外す', () => {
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

    const prevented = harness.press({ key: 'o', metaKey: true });

    expect(prevented).toBe(0);
    expect(harness.imports()).toBe(0);
  });
});
