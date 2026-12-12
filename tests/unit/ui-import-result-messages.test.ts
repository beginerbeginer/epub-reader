import { describe, expect, it } from 'vitest';
import type { ImportOutcome, ImportRejectReason } from '../../src/shared/types/import.ts';
import {
  IMPORT_REJECT_MESSAGES,
  IMPORT_RESULT_MESSAGES,
  importOutcomeMessage,
} from '../../src/renderer/ui/messages.ts';
import { bookIdOf, makeBook } from './support/memory-fixtures.ts';

// 取り込み結果（D-01）の文言（UI設計書§3.5「D-01 取り込み結果の作り」・§8、詳細設計§11.8。M3-04b2）。
//
// あえてやらなかったこと：
// - 文言を、UI設計書§8 の表のファイルから読んで、突き合わせること。設計書の体裁（表の列、強調）に、試験が縛られる。
//   期待する文言は、ここに、設計書の表のとおりに書き写す（書き違いは、この比較で見つかる）。

/** UI設計書§8 の表のとおり。取り込めなかった理由 10 種類の、順も、表のとおり。 */
const EXPECTED_REJECT_MESSAGES: readonly (readonly [ImportRejectReason, string])[] = [
  ['NOT_EPUB', 'EPUBファイルではありません'],
  ['CORRUPT', 'EPUBが壊れているか、構造を読み取れません'],
  ['UNSUPPORTED_VERSION', '対応していない版のEPUBです（EPUB 3だけに対応しています）'],
  ['INVALID_VERSION', 'EPUBの版の指定が正しくありません'],
  ['FIXED_LAYOUT', '固定レイアウトのEPUBには対応していません'],
  ['DRM', 'DRMで保護されたEPUBは開けません'],
  ['UNKNOWN_PROTECTION', '対応していない方法で保護されたEPUBです'],
  ['TOO_LARGE', 'ファイルが大きすぎます'],
  ['DISK_FULL', 'ディスクの空き容量が足りません'],
  ['PERMISSION_DENIED', 'ファイルを読み書きする権限がありません'],
];

describe('IMPORT_RESULT_MESSAGES', () => {
  it('見出しは「取り込み結果」、ボタンは「閉じる」', () => {
    expect(IMPORT_RESULT_MESSAGES).toStrictEqual({ title: '取り込み結果', close: '閉じる' });
  });
});

describe('IMPORT_REJECT_MESSAGES', () => {
  it('取り込めなかった理由の 10 種類のすべてに、文言がある（過不足がない）', () => {
    expect(Object.keys(IMPORT_REJECT_MESSAGES).sort()).toStrictEqual(
      EXPECTED_REJECT_MESSAGES.map(([reason]) => reason).sort(),
    );
  });

  it('文言は、UI設計書§8 の表のとおり（10 種類）', () => {
    for (const [reason, message] of EXPECTED_REJECT_MESSAGES) {
      expect(IMPORT_REJECT_MESSAGES[reason], reason).toBe(message);
    }
  });
});

describe('importOutcomeMessage', () => {
  it('取り込めた（imported）は「追加しました」、すでにある（duplicate）は「すでに蔵書にあります」', () => {
    const book = makeBook(bookIdOf('a'), '吾輩は猫である');
    const imported: ImportOutcome = { status: 'imported', book, fileName: 'a.epub' };
    const duplicate: ImportOutcome = { status: 'duplicate', bookId: book.id, fileName: 'a.epub' };

    expect(importOutcomeMessage(imported)).toBe('追加しました');
    expect(importOutcomeMessage(duplicate)).toBe('すでに蔵書にあります');
  });

  it('取り込めなかった（rejected）は、「取り込めません：」に、理由の文言を続ける（10 種類）', () => {
    for (const [reason, message] of EXPECTED_REJECT_MESSAGES) {
      const rejected: ImportOutcome = { status: 'rejected', reason, fileName: 'x.epub' };

      expect(importOutcomeMessage(rejected), reason).toBe(`取り込めません：${message}`);
    }
  });
});
