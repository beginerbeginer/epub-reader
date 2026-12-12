import { describe, expect, it } from 'vitest';
import { importProgressMessage, LIBRARY_MESSAGES } from '../../src/renderer/ui/messages.ts';

// 蔵書の画面の取り込みの文言（UI設計書§3.1「S-01 の取り込みの入口」、詳細設計§11.8）。

describe('importProgressMessage', () => {
  it('全部の冊数、冊中、いま何冊目か、冊目（例：3冊中2冊目）', () => {
    expect(importProgressMessage({ current: 2, total: 3 })).toBe('3冊中2冊目');
  });

  it('1 冊だけでも、同じ形（1冊中1冊目）', () => {
    expect(importProgressMessage({ current: 1, total: 1 })).toBe('1冊中1冊目');
  });

  it('2 桁の数も、そのまま（半角で、区切りなし）', () => {
    expect(importProgressMessage({ current: 10, total: 12 })).toBe('12冊中10冊目');
  });
});

describe('LIBRARY_MESSAGES', () => {
  it('［取り込む］の文言は「取り込む」', () => {
    expect(LIBRARY_MESSAGES.importButton).toBe('取り込む');
  });
});
