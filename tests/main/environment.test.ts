import { describe, expect, it } from 'vitest';

// main単体試験は Node 環境で動かす。mainのコードの本番の実行環境は Electron 同梱の Node.js（24系）で、
// ここで動く開発用の Node.js（26系）とは版が違う。版の違いで挙動が変わる箇所は、実Electronの試験（E2E）で確かめる。
describe('main単体試験の実行環境', () => {
  it('Node.js で動く', () => {
    expect(process.versions.node).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('DOM が無い', () => {
    expect('window' in globalThis).toBe(false);
    expect('document' in globalThis).toBe(false);
  });

  it('src/shared を、拡張子つきの相対パスで読み込める', async () => {
    const constants = await import('../../src/shared/constants.ts');
    expect(constants).toBeTypeOf('object');
  });
});
