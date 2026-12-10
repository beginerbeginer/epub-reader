import { describe, expect, it, vi } from 'vitest';
import { prepareTestBuild } from '../../src/main/test-hooks/index.ts';
import { TEST_USER_DATA_ENV } from '../../src/shared/constants.ts';

// 試験用ビルドの起動の前処理（詳細設計§7.1 の 1）。Electron は使わず、setPath だけを持つ偽の app を渡す。
// 本番のバンドルから消えること、実際の Electron で userData が切り替わることは、ここでは確かめない
// （前者は scripts/build-modes.test.ts、後者は tests/e2e/sp07a-electron-automation.spec.ts の仕事）。
//
// あえてやらなかったこと：
// - 存在しないフォルダ、書き込めないフォルダの検査。フォルダは、起動の補助が作る一時フォルダで、
//   作れなければ、補助の側で落ちる。main の前処理が検査しても、取り込める誤りが増えるだけ。
// - 「一時フォルダの下か」の検査。macOS は /var が /private/var への別名で、実際のパスの比較に
//   余計な仕組みが要る割に、守れるのは、指定を間違えた試験だけ。

function fakeApp() {
  return { setPath: vi.fn<(name: 'userData', path: string) => void>() };
}

describe('prepareTestBuild：試験用ビルドの起動の前処理', () => {
  it('環境変数の名前は、READER_TEST_USER_DATA（詳細設計§7.1）', () => {
    expect(TEST_USER_DATA_ENV).toBe('READER_TEST_USER_DATA');
  });

  it('環境変数が絶対パスなら、userData をそのフォルダへ切り替えて、準備完了を返す', () => {
    const app = fakeApp();

    const started = prepareTestBuild({ [TEST_USER_DATA_ENV]: '/tmp/reader-e2e-abc' }, app);

    expect(started).toEqual({ kind: 'ready' });
    expect(app.setPath).toHaveBeenCalledTimes(1);
    expect(app.setPath).toHaveBeenCalledWith('userData', '/tmp/reader-e2e-abc');
  });

  it('環境変数が指定されていないときは、userData に触れず、断る', () => {
    const app = fakeApp();

    const started = prepareTestBuild({}, app);

    expect(started.kind).toBe('refused');
    expect(app.setPath).not.toHaveBeenCalled();
  });

  it('環境変数が undefined のときも、同じに断る（process.env の、無い変数の読み方）', () => {
    const app = fakeApp();

    const started = prepareTestBuild({ [TEST_USER_DATA_ENV]: undefined }, app);

    expect(started.kind).toBe('refused');
    expect(app.setPath).not.toHaveBeenCalled();
  });

  it('環境変数が空文字のときも、userData に触れず、断る', () => {
    const app = fakeApp();

    const started = prepareTestBuild({ [TEST_USER_DATA_ENV]: '' }, app);

    expect(started.kind).toBe('refused');
    expect(app.setPath).not.toHaveBeenCalled();
  });

  it('環境変数が相対パスのときも、userData に触れず、断る（作業フォルダしだいで、置き場所が変わってしまう）', () => {
    for (const relative of ['data', './data', '../data', 'tmp/reader-e2e']) {
      const app = fakeApp();

      const started = prepareTestBuild({ [TEST_USER_DATA_ENV]: relative }, app);

      expect(started.kind, relative).toBe('refused');
      expect(app.setPath, relative).not.toHaveBeenCalled();
    }
  });

  it('断る理由には、環境変数の名前と、指定された値を含める（直し方が、出力だけで分かる）', () => {
    const missing = prepareTestBuild({}, fakeApp());
    const relative = prepareTestBuild({ [TEST_USER_DATA_ENV]: 'relative/dir' }, fakeApp());

    expect(missing).toMatchObject({
      kind: 'refused',
      message: expect.stringContaining(TEST_USER_DATA_ENV) as string,
    });
    expect(relative).toMatchObject({
      kind: 'refused',
      message: expect.stringContaining(TEST_USER_DATA_ENV) as string,
    });
    expect(relative).toMatchObject({ message: expect.stringContaining('relative/dir') as string });
  });

  it('app.setPath が例外を投げたら、例外を外へ出さず、理由つきで断る', () => {
    const app = {
      setPath: vi.fn(() => {
        throw new Error('Failed to set path');
      }),
    };

    const started = prepareTestBuild({ [TEST_USER_DATA_ENV]: '/tmp/reader-e2e-abc' }, app);

    expect(started).toMatchObject({
      kind: 'refused',
      message: expect.stringContaining('Failed to set path') as string,
    });
  });

  it('ほかの環境変数は、読まない（READER_TEST_CRASH_AT などが、データフォルダの指定に混ざらない）', () => {
    const app = fakeApp();

    const started = prepareTestBuild({ READER_TEST_CRASH_AT: '/tmp/x', HOME: '/tmp/home' }, app);

    expect(started.kind).toBe('refused');
    expect(app.setPath).not.toHaveBeenCalled();
  });
});
