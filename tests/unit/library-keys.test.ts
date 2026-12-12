import { describe, expect, it } from 'vitest';
import type { KeyInput } from '../../src/renderer/domain/reader-keys.ts';
import { isImportKey } from '../../src/renderer/domain/library-keys.ts';

// 蔵書の画面の、取り込みのキー（`Cmd+O`。UI設計書§6.1、詳細設計§11.8）。

const keyOf = (key: string, modifiers: Partial<Omit<KeyInput, 'key'>> = {}): KeyInput => ({
  key,
  shiftKey: false,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  ...modifiers,
});

describe('isImportKey', () => {
  it('Cmd+o は、取り込みのキー', () => {
    expect(isImportKey(keyOf('o', { metaKey: true }))).toBe(true);
  });

  it('Cmd+O（大文字。Caps Lock のときに、こうなりうる）も、取り込みのキー', () => {
    expect(isImportKey(keyOf('O', { metaKey: true }))).toBe(true);
  });

  it('Cmd を押していなければ、o だけ・Ctrl+o・Option+o は、取り込みのキーではない', () => {
    expect(isImportKey(keyOf('o'))).toBe(false);
    expect(isImportKey(keyOf('o', { ctrlKey: true }))).toBe(false);
    expect(isImportKey(keyOf('o', { altKey: true }))).toBe(false);
    expect(isImportKey(keyOf('o', { shiftKey: true }))).toBe(false);
  });

  it('Shift・Ctrl・Option のどれかがついた Cmd+o は、取り込みのキーではない（別のキー）', () => {
    expect(isImportKey(keyOf('o', { metaKey: true, shiftKey: true }))).toBe(false);
    expect(isImportKey(keyOf('O', { metaKey: true, shiftKey: true }))).toBe(false);
    expect(isImportKey(keyOf('o', { metaKey: true, ctrlKey: true }))).toBe(false);
    expect(isImportKey(keyOf('o', { metaKey: true, altKey: true }))).toBe(false);
  });

  it('Cmd と、o 以外のキー（p・0・Enter・ギリシャ文字のオミクロン・全角の O・空）は、取り込みのキーではない', () => {
    for (const key of ['p', '0', 'Enter', '\u03BF', '\uFF2F', 'oo', '']) {
      expect(isImportKey(keyOf(key, { metaKey: true })), `キー：${key}`).toBe(false);
    }
  });
});
