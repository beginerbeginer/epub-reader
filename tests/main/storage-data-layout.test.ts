import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  activeFilePath,
  DATA_DIR_NAME,
  dataRootPath,
  generationPath,
  setsPath,
  workPath,
} from '../../src/main/storage/data-layout.ts';
import type { GenerationId } from '../../src/shared/types/ids.ts';

// データフォルダの中の名前と、パスの組み立て（詳細設計§8.1。基本設計§6.3）。名前が、保存・取り込み・回収・起動・試験の補助で、
// 同じものを指すことを確かめる。

const USER_DATA = '/Users/example/Library/Application Support/Reader';
const GENERATION = '20261211T093000Z-00000001' as GenerationId;

describe('データフォルダのパス', () => {
  it('ReaderData は、userData の直下（<userData>/ReaderData）', () => {
    expect(DATA_DIR_NAME).toBe('ReaderData');
    expect(dataRootPath(USER_DATA)).toBe(join(USER_DATA, 'ReaderData'));
  });

  it('active.json・sets・work は、ReaderData の直下', () => {
    const root = dataRootPath(USER_DATA);

    expect(activeFilePath(root)).toBe(join(USER_DATA, 'ReaderData', 'active.json'));
    expect(setsPath(root)).toBe(join(USER_DATA, 'ReaderData', 'sets'));
    expect(workPath(root)).toBe(join(USER_DATA, 'ReaderData', 'work'));
  });

  it('世代のフォルダは、sets/<世代ID>。詳細設計§7.3 の dataRoot', () => {
    expect(generationPath(dataRootPath(USER_DATA), GENERATION)).toBe(
      join(USER_DATA, 'ReaderData', 'sets', GENERATION),
    );
  });
});
