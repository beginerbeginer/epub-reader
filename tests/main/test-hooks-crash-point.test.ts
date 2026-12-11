import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { CRASH_POINT_NAMES, TEST_CRASH_AT_ENV } from '../../src/shared/constants.ts';
import { noCrashPoint } from '../../src/main/storage/crash-point.ts';
import type { CrashPoint } from '../../src/main/storage/crash-point.ts';
import { createCrashPoint } from '../../src/main/test-hooks/crash-point.ts';
import type { CrashPointStart } from '../../src/main/test-hooks/crash-point.ts';

// 強制終了の地点（詳細設計§7.1「強制終了の地点」、テスト計画書§7.1）の仕掛け。実際にプロセスを終えずに、
// `kill`（終わらせる操作）を差し替えて確かめる。
//
// 本物の `process.kill` は、どの試験でも差し替える（beforeEach）。実装が、渡した `kill` を無視して、既定の
// 操作（自分への SIGKILL）を呼んでしまっても、試験のプロセスを終えずに、「呼ばれた」ことを捉えるため。
//
// あえてやらなかったこと：
// - 実 Electron で、実際にプロセスが終わることの確認。地点を呼ぶ処理が、まだない（M2-08 以降が、最初の地点を置くときに確かめる。
//   テスト計画書§7.1）。
// - 本番のバンドルに、この仕掛けが残らないことの確認。配線する M2-04 で、scripts/build-modes.test.ts に足す。

// テスト計画書§7.1 の表の地点名（順も同じ）。定数と、表の食い違いを見つけるため、定数を参照せずに書く。
const POINTS = [
  'import:after-copy',
  'import:after-place',
  'import:after-index',
  'delete:after-index',
  'userdata:before-rename',
  'restore:before-switch',
  'restore:after-switch',
] as const;

let killSpy: MockInstance<typeof process.kill>;

beforeEach(() => {
  killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function readyOf(started: CrashPointStart): CrashPoint {
  if (started.kind !== 'ready') throw new Error(`断られた：${started.message}`);
  return started.crashPoint;
}

describe('強制終了の地点の名前と、環境変数の名前（テスト計画書§7.1）', () => {
  it('環境変数の名前は READER_TEST_CRASH_AT。地点の名前は、テスト計画書§7.1 の表の 7 つ（順も同じ）', () => {
    expect(TEST_CRASH_AT_ENV).toBe('READER_TEST_CRASH_AT');
    expect([...CRASH_POINT_NAMES]).toStrictEqual([...POINTS]);
  });
});

describe('createCrashPoint：試験用ビルドの強制終了の地点（詳細設計§7.1）', () => {
  it('環境変数が無い・空のときは、どの地点に来ても、終わらせない', () => {
    const envs = [{}, { [TEST_CRASH_AT_ENV]: undefined }, { [TEST_CRASH_AT_ENV]: '' }];
    for (const env of envs) {
      const kill = vi.fn();

      const crashPoint = readyOf(createCrashPoint(env, kill));
      for (const name of POINTS) crashPoint(name);

      expect(kill).not.toHaveBeenCalled();
      expect(killSpy).not.toHaveBeenCalled();
    }
  });

  it('地点の名前を指定すると、その地点に来たときだけ、1 回終わらせる。ほかの地点では終わらせない（7 つの名前のそれぞれで）', () => {
    for (const target of POINTS) {
      const kill = vi.fn();
      const crashPoint = readyOf(createCrashPoint({ [TEST_CRASH_AT_ENV]: target }, kill));

      for (const name of POINTS) {
        const before = kill.mock.calls.length;
        crashPoint(name);
        expect(kill.mock.calls.length - before, `指定：${target}、来た地点：${name}`).toBe(
          name === target ? 1 : 0,
        );
      }

      expect(kill).toHaveBeenCalledTimes(1);
      expect(killSpy).not.toHaveBeenCalled();
    }
  });

  it('地点の名前でない値（打ち間違い・大文字・前後の空白・名前の一部・空白だけ）は、断る。終わらせる関数は作らない', () => {
    const wrong = [
      'import:after-cpy',
      'IMPORT:AFTER-COPY',
      ' import:after-copy',
      'import:after-copy ',
      'import:after-copy\n',
      'import',
      'after-copy',
      ' ',
      'import:after-copy,delete:after-index',
    ];
    for (const value of wrong) {
      const kill = vi.fn();

      const started = createCrashPoint({ [TEST_CRASH_AT_ENV]: value }, kill);

      expect(started.kind, `値：${JSON.stringify(value)}`).toBe('refused');
      expect(kill).not.toHaveBeenCalled();
    }
  });

  it('断る理由に、環境変数の名前、指定された値、使える 7 つの名前が入る', () => {
    const started = createCrashPoint({ [TEST_CRASH_AT_ENV]: 'import:after-cpy' }, vi.fn());

    expect(started.kind).toBe('refused');
    if (started.kind !== 'refused') return;
    expect(started.message).toContain(TEST_CRASH_AT_ENV);
    expect(started.message).toContain('import:after-cpy');
    for (const name of POINTS) expect(started.message).toContain(name);
  });

  it('終わらせる操作の既定は、自分に SIGKILL を送ること（process.kill を差し替えて確かめる。本物は送らない）', () => {
    const crashPoint = readyOf(createCrashPoint({ [TEST_CRASH_AT_ENV]: 'delete:after-index' }));

    crashPoint('import:after-copy');
    expect(killSpy).not.toHaveBeenCalled();
    crashPoint('delete:after-index');

    expect(killSpy).toHaveBeenCalledTimes(1);
    expect(killSpy).toHaveBeenCalledWith(process.pid, 'SIGKILL');
  });
});

describe('noCrashPoint：何もしない地点（本番のビルドが渡す）', () => {
  it('どの地点を呼んでも、何も起きない', () => {
    for (const name of POINTS) {
      noCrashPoint(name);
    }

    expect(killSpy).not.toHaveBeenCalled();
  });
});
