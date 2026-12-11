import { describe, expect, it } from 'vitest';
import { createMemoryPorts } from '../../src/renderer/adapters/memory/memory-ports.ts';
import type { ReaderEngine } from '../../src/renderer/application/ports/reader-engine.ts';
import { expectCode, isoOf, unwrap } from './support/memory-fixtures.ts';

// メモリ用の Ports（詳細設計§11.1）。StoragePort 以外の部品の振る舞い。

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

describe('メモリ用の Ports：時計と識別子', () => {
  it('clock は、now があれば、その日時。なければ、タイムゾーン付きの現在の日時', () => {
    const fixed = isoOf('2026-12-05T12:34:56+09:00');
    expect(createMemoryPorts({ now: fixed }).clock()).toBe(fixed);
    expect(createMemoryPorts().clock()).toMatch(ISO_WITH_ZONE);
  });

  it('newId は、UUID v4 の形で、呼ぶたびに違う', () => {
    const ports = createMemoryPorts();
    const ids = new Set([ports.newId(), ports.newId(), ports.newId()]);
    expect(ids.size).toBe(3);
    for (const id of ids) expect(id).toMatch(UUID_V4);
  });
});

describe('メモリ用の Ports：エンジンの作り方', () => {
  it('createEngine は、シードで渡した作り方を使う', () => {
    const engine = {} as ReaderEngine;
    const ports = createMemoryPorts({ createEngine: () => engine });
    expect(ports.createEngine()).toBe(engine);
  });

  it('createEngine は、作り方を渡さなければ、呼ぶと例外（組み立ての誤り）', () => {
    expect(() => createMemoryPorts().createEngine()).toThrow('MemorySeed.createEngine');
  });
});

describe('メモリ用の Ports：ファイルとシェル', () => {
  it('pickEpubs・pickBackupZip・pickSaveTarget は、利用者が取り消した（CANCELLED）', async () => {
    const { file } = createMemoryPorts();
    expectCode(await file.pickEpubs(), 'CANCELLED', 'pickEpubs');
    expectCode(await file.pickBackupZip(), 'CANCELLED', 'pickBackupZip');
    expectCode(
      await file.pickSaveTarget('markdown', 'ハイライト.md'),
      'CANCELLED',
      'pickSaveTarget',
    );
  });

  it('fromDroppedFiles は、ファイル名を token にする。writeText は成功する', async () => {
    const { file } = createMemoryPorts();
    const dropped = [new File(['x'], '吾輩は猫である.epub'), new File(['y'], '坊っちゃん.epub')];
    expect(unwrap(await file.fromDroppedFiles(dropped))).toStrictEqual([
      { kind: 'token', token: '吾輩は猫である.epub' },
      { kind: 'token', token: '坊っちゃん.epub' },
    ]);
    unwrap(await file.writeText({ kind: 'token', token: 't' }, '本文'));
  });

  it('openExternal・showDataFolder は、成功する', async () => {
    const { shell } = createMemoryPorts();
    unwrap(await shell.openExternal('https://example.com/'));
    unwrap(await shell.showDataFolder());
  });
});
