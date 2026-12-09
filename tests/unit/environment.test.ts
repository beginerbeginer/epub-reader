import { describe, expect, it } from 'vitest';

// 単体試験は、DOM も Electron も無い Node 環境で動かす。domain は DOM を使えない（詳細設計§3.1 D-01）ので、
// 試験の環境にも DOM を置かない。jsdom を入れると、DOM に依存したコードが試験の中だけ通ってしまう。
describe('単体試験の実行環境', () => {
  it('DOM が無い', () => {
    expect('window' in globalThis).toBe(false);
    expect('document' in globalThis).toBe(false);
  });

  it('src/shared を、拡張子つきの相対パスで読み込める', async () => {
    const constants = await import('../../src/shared/constants.ts');
    expect(constants).toBeTypeOf('object');
  });
});
