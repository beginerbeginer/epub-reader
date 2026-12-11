import { describe, expect, it, vi } from 'vitest';
import { createErrorReporter, errorMessage } from '../../src/main/ipc/report.ts';

// 処理が投げた例外の、ログ用の 1 行（詳細設計§6.5「配線」）。`registerIpc` の `onUnexpectedError` に渡す。
// 例外は、画面には渡らない（固定の文言の失敗だけが返る）。ここで書く 1 行が、本番で、処理の失敗を調べる、唯一の手がかり。
//
// あえてやらなかったこと：
// - スタックを書くこと。パスや内部の名前が、長く並ぶ。メッセージだけで、経路と原因が分かる。
// - 書き出す先（`process.stderr`）の確認。書き出す先は、`main/index.ts` が渡す。実Electronの試験
//   （tests/e2e/ipc-wiring.spec.ts）が、本物の標準エラーに、この 1 行が届くことを確かめる。

const MESSAGE = '読めない：/Users/example/secret-book.epub';

describe('errorMessage：例外の、ログ用の説明', () => {
  it('Error は、メッセージだけ（名前もスタックも、含まない）', () => {
    expect(errorMessage(new Error(MESSAGE))).toBe(MESSAGE);
  });

  it('Error を継承した例外（TypeError など）も、メッセージだけ', () => {
    expect(errorMessage(new TypeError(MESSAGE))).toBe(MESSAGE);
  });

  it.each([
    ['文字列', '文字列の例外', '文字列の例外'],
    ['数', 42, '42'],
    ['null', null, 'null'],
    ['undefined', undefined, 'undefined'],
  ])('Error でない例外（%s）は、文字列にする', (_name, thrown, expected) => {
    expect(errorMessage(thrown)).toBe(expected);
  });
});

describe('createErrorReporter：例外を、ログの 1 行にして書く', () => {
  it('経路の名前とメッセージを、改行で終わる 1 行にして、write に 1 回だけ渡す', () => {
    const write = vi.fn<(line: string) => void>();
    const report = createErrorReporter(write);

    report('library:delete', new Error(MESSAGE));

    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(
      `IPC の処理が、例外で終わった（library:delete）：${MESSAGE}\n`,
    );
  });

  it('Error でない例外も、書く', () => {
    const write = vi.fn<(line: string) => void>();
    const report = createErrorReporter(write);

    report('settings:save', 'こわれた');

    expect(write).toHaveBeenCalledWith('IPC の処理が、例外で終わった（settings:save）：こわれた\n');
  });

  it('スタックは、書かない（Error のスタックの行が、1 行の中に入らない）', () => {
    const write = vi.fn<(line: string) => void>();
    const report = createErrorReporter(write);
    const error = new Error(MESSAGE);
    expect(error.stack).toContain('    at ');

    report('library:delete', error);

    const written = String(write.mock.calls[0]?.[0]);
    expect(written).not.toContain('    at ');
    expect(written.split('\n')).toHaveLength(2);
  });

  it('呼ばれるたびに、1 行ずつ書く（前の行を、ためて、まとめて書かない）', () => {
    const write = vi.fn<(line: string) => void>();
    const report = createErrorReporter(write);

    report('library:delete', new Error('1 つ目'));
    report('library:load', new Error('2 つ目'));

    expect(write.mock.calls).toStrictEqual([
      ['IPC の処理が、例外で終わった（library:delete）：1 つ目\n'],
      ['IPC の処理が、例外で終わった（library:load）：2 つ目\n'],
    ]);
  });
});
