import { describe, expect, test } from 'vitest';
import { isTypingTarget } from '../../src/renderer/adapters/foliate/key-forward.ts';

// 本の文書の中で押されたキーの転送（M3-10e。詳細設計§5.4「本の中で押されたキー」）のうち、DOM の実体を要らない部分：
// 入力欄の見分け（`isTypingTarget`）。転送そのものは、実物の foliate-js を動かす、エンジン契約試験
// （tests/engine/foliate-engine-keys.spec.ts）が確かめる。
//
// あえてやらなかったこと：
// - `forwardKeydown` の確かめ。`KeyboardEvent` の実体が要る（Node の環境にはない）。エンジン契約試験が、実物で確かめる。
// - 本物の DOM の要素を作ること。本の文書の要素は、別の世界（iframe）で作られ、ホストの `HTMLElement` の実体ではない。
//   判定は形（`tagName`・`isContentEditable`）だけで決めるので、その形を持つ作り物で足りる。

/** 形（`tagName`・`isContentEditable`）だけを持つ、作り物のイベントの送り先。 */
function target(shape: object): EventTarget {
  return Object.assign(new EventTarget(), shape);
}

describe('isTypingTarget：本の文書の中の、文字を打つ場所', () => {
  test('送り先がない・要素の形でないものは、入力欄ではない', () => {
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget(new EventTarget())).toBe(false);
    expect(isTypingTarget(target({ tagName: 42 }))).toBe(false);
  });

  test.each(['INPUT', 'input', 'TEXTAREA', 'textarea', 'SELECT', 'select', 'Input'])(
    '%s は、入力欄（名前は、大文字・小文字を区別しない）',
    (tagName) => {
      expect(isTypingTarget(target({ tagName }))).toBe(true);
    },
  );

  test.each(['DIV', 'P', 'BODY', 'BUTTON', 'A', 'SPAN', 'LABEL', 'OPTION'])(
    '%s は、入力欄ではない',
    (tagName) => {
      expect(isTypingTarget(target({ tagName }))).toBe(false);
    },
  );

  test('contenteditable の要素は、名前に関わらず、入力欄', () => {
    expect(isTypingTarget(target({ tagName: 'DIV', isContentEditable: true }))).toBe(true);
    expect(isTypingTarget(target({ tagName: 'P', isContentEditable: true }))).toBe(true);
  });

  test('contenteditable でない要素・真偽でない値は、入力欄ではない', () => {
    expect(isTypingTarget(target({ tagName: 'DIV', isContentEditable: false }))).toBe(false);
    expect(isTypingTarget(target({ tagName: 'DIV', isContentEditable: 'true' }))).toBe(false);
    expect(isTypingTarget(target({ tagName: 'DIV', isContentEditable: 1 }))).toBe(false);
  });
});
