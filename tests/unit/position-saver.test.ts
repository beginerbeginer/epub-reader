import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Relocation } from '../../src/renderer/application/ports/reader-engine.ts';
import { createPositionSaver } from '../../src/renderer/application/services/position-saver.ts';
import { POSITION_DEBOUNCE_MS, POSITION_MAX_INTERVAL_MS } from '../../src/shared/constants.ts';
import { err, ok } from '../../src/shared/result.ts';
import type { Result } from '../../src/shared/result.ts';
import type { AppError } from '../../src/shared/types/errors.ts';
import type { BookId } from '../../src/shared/types/ids.ts';
import type { ReadingPosition } from '../../src/shared/types/user-data.ts';
import { bookIdOf, cfiOf, isoOf, unwrapError } from './support/memory-fixtures.ts';

// 読書位置の保存の規則（PositionSaver。詳細設計§11.2。M3-12a-1）。
// 保存先は、呼ばれたことを記録する作り物にする。結果（成功・失敗・終わらない）を、試験が1回ごとに決められるように。
// 時間は、偽のタイマー（vi.useFakeTimers）で進める。本物の時間を待たない。
//
// あえてやらなかったこと：
// - メモリ用の保存（createMemoryStorage）を、ここで使うこと。書き込みの途中（終わらない）や、決まった回の失敗を作れず、
//   「古い位置が、新しい位置を上書きしない」などの順序の規則を、確かめられない。メモリ用の保存と組み合わせた動きは、
//   ReaderService の試験（reader-service.test.ts）が確かめる。
// - 待ち時間の数値（1000・5000）を、試験に直接書くこと。定数（POSITION_*）を読み、境界は「定数 − 1」と「定数」で確かめる。

const BOOK: BookId = bookIdOf('a');
const STEP = POSITION_DEBOUNCE_MS / 2;
const IO_ERROR: AppError = { code: 'IO', detail: 'disk' };

/** 位置の見本。n が違えば、別の位置（CFI・進み具合が違う）。 */
const at = (n: number, cause: Relocation['cause'] = 'user'): Relocation => ({
  cfi: cfiOf(`/6/8!/4/2/1:${String(n)}`),
  cause,
  progress: n / 100,
  chapterTitle: '第三章',
  sectionIndex: 2,
});

/** 保存先が、n 番目の呼び出し（0 から）に返す結果。`hold` は、試験が `settle` するまで終わらない。 */
type Outcome = Result<void, AppError> | 'hold' | 'throw' | 'reject';

interface Write {
  bookId: BookId;
  position: ReadingPosition;
  /** `hold` の書き込みを、終わらせる。 */
  settle: (result: Result<void, AppError>) => void;
}

function fakeStorage(outcomeOf: (index: number) => Outcome) {
  const writes: Write[] = [];
  const storage = {
    savePosition: (bookId: BookId, position: ReadingPosition): Promise<Result<void, AppError>> => {
      const index = writes.length;
      const outcome = outcomeOf(index);
      let settle: (result: Result<void, AppError>) => void = () => undefined;
      const promise = new Promise<Result<void, AppError>>((resolve) => {
        settle = resolve;
      });
      writes.push({ bookId, position, settle });
      if (outcome === 'throw') throw new Error('disk exploded');
      if (outcome === 'reject') return Promise.reject(new Error('disk exploded'));
      if (outcome !== 'hold') settle(outcome);
      return promise;
    },
  };
  return { storage, writes };
}

/** `savedThrows`：最初の何回の `onSaved` が、例外を出すか（呼び出し側の不具合の見立て）。 */
function setup(outcomeOf: (index: number) => Outcome = () => ok(undefined), savedThrows = 0) {
  const { storage, writes } = fakeStorage(outcomeOf);
  const clock = { now: isoOf('2026-12-11T10:00:00+09:00') };
  const failures: AppError[] = [];
  let saved = 0;
  const saver = createPositionSaver({
    bookId: BOOK,
    storage,
    clock: () => clock.now,
    onSaved: () => {
      saved += 1;
      if (saved <= savedThrows) throw new Error('sink bug');
    },
    onFailure: (error) => {
      failures.push(error);
    },
  });
  return { saver, writes, failures, clock, saved: () => saved };
}

const cfisOf = (writes: Write[]) => writes.map((write) => write.position.cfi);
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('PositionSaver：保存の対象', () => {
  it('user の通知を、待ち時間のあとに、位置・進み具合・章の名前・保存を始める時刻をつけて保存する', async () => {
    const { saver, writes, clock } = setup();
    saver.onRelocate(at(30));
    clock.now = isoOf('2026-12-11T10:00:05+09:00'); // 通知のあと、保存を始めるまでに、時刻が進んだ
    await advance(POSITION_DEBOUNCE_MS);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.bookId).toBe(BOOK);
    expect(writes[0]?.position).toEqual({
      cfi: at(30).cfi,
      progress: 0.3,
      chapterTitle: '第三章',
      updatedAt: clock.now,
    });
  });

  it('jump の通知も、保存する', async () => {
    const { saver, writes } = setup();
    saver.onRelocate(at(40, 'jump'));
    await advance(POSITION_DEBOUNCE_MS);
    expect(cfisOf(writes)).toEqual([at(40).cfi]);
  });

  it.each(['restore', 'layout'] as const)(
    '%s の通知は、いつまで待っても、flush しても、保存しない',
    async (cause) => {
      const { saver, writes } = setup();
      saver.onRelocate(at(50, cause));
      await advance(POSITION_MAX_INTERVAL_MS * 2);
      const flushed = await saver.flush();
      expect(flushed.ok).toBe(true);
      expect(writes).toHaveLength(0);
    },
  );

  it('restore・layout の通知は、保留中の user の位置を、消さない', async () => {
    const { saver, writes } = setup();
    saver.onRelocate(at(1, 'user'));
    saver.onRelocate(at(2, 'restore'));
    saver.onRelocate(at(3, 'layout'));
    await advance(POSITION_DEBOUNCE_MS);
    expect(cfisOf(writes)).toEqual([at(1).cfi]);
  });
});

describe('PositionSaver：待ち時間', () => {
  it('位置が変わってから POSITION_DEBOUNCE_MS が過ぎるまでは、保存しない', async () => {
    const { saver, writes } = setup();
    saver.onRelocate(at(1));
    await advance(POSITION_DEBOUNCE_MS - 1);
    expect(writes).toHaveLength(0);
    await advance(1);
    expect(writes).toHaveLength(1);
  });

  it('変わるたびに待ち直し、最後の位置だけを、1回保存する', async () => {
    const { saver, writes } = setup();
    saver.onRelocate(at(1));
    await advance(STEP);
    saver.onRelocate(at(2));
    await advance(STEP);
    saver.onRelocate(at(3));
    await advance(POSITION_DEBOUNCE_MS - 1);
    expect(writes).toHaveLength(0);
    await advance(1);
    expect(cfisOf(writes)).toEqual([at(3).cfi]);
  });

  it('保存したあとは、次の変更まで、何も書かない', async () => {
    const { saver, writes } = setup();
    saver.onRelocate(at(1));
    await advance(POSITION_DEBOUNCE_MS);
    await advance(POSITION_MAX_INTERVAL_MS * 3);
    expect(writes).toHaveLength(1);
  });

  it('変わり続けても、最初の未保存の変更から POSITION_MAX_INTERVAL_MS を超えては待たない', async () => {
    const { saver, writes } = setup();
    const changes = POSITION_MAX_INTERVAL_MS / STEP;
    for (let i = 0; i < changes; i += 1) {
      saver.onRelocate(at(i));
      if (i < changes - 1) {
        await advance(STEP);
        expect(writes, `${String(i)} 回目の変更のあと`).toHaveLength(0);
      }
    }
    // 最初の変更から、POSITION_MAX_INTERVAL_MS − STEP が過ぎている。あと STEP で、上限に届く
    await advance(STEP - 1);
    expect(writes).toHaveLength(0);
    await advance(1);
    expect(cfisOf(writes)).toEqual([at(changes - 1).cfi]);
  });

  it('上限で保存したあとの変更は、そこから数え直す（次の上限は、その変更から）', async () => {
    const { saver, writes } = setup();
    const changes = POSITION_MAX_INTERVAL_MS / STEP;
    for (let i = 0; i < changes; i += 1) {
      saver.onRelocate(at(i));
      await advance(STEP);
    }
    expect(cfisOf(writes)).toEqual([at(changes - 1).cfi]);
    for (let i = changes; i < changes * 2; i += 1) {
      saver.onRelocate(at(i));
      await advance(STEP);
    }
    expect(cfisOf(writes)).toEqual([at(changes - 1).cfi, at(changes * 2 - 1).cfi]);
  });
});

describe('PositionSaver：復元中', () => {
  it('setRestoring(true) の間に届いた通知は、cause に関わらず捨てる。false に戻すと、また受ける', async () => {
    const { saver, writes } = setup();
    saver.setRestoring(true);
    saver.onRelocate(at(1, 'user'));
    saver.onRelocate(at(2, 'jump'));
    await advance(POSITION_MAX_INTERVAL_MS * 2);
    expect(writes).toHaveLength(0);

    saver.setRestoring(false);
    saver.onRelocate(at(3, 'user'));
    await advance(POSITION_DEBOUNCE_MS);
    expect(cfisOf(writes)).toEqual([at(3).cfi]);
  });

  it('setRestoring(true) にしても、すでに保留中の位置には、触れない', async () => {
    const { saver, writes } = setup();
    saver.onRelocate(at(1));
    saver.setRestoring(true);
    saver.onRelocate(at(2));
    await advance(POSITION_DEBOUNCE_MS);
    expect(cfisOf(writes)).toEqual([at(1).cfi]);
  });
});

describe('PositionSaver：flush', () => {
  it('待ち時間を待たずに、保留中の位置を保存して、成功を返す。そのあと、待ち時間が来ても、書かない', async () => {
    const { saver, writes } = setup();
    saver.onRelocate(at(1));
    const flushed = await saver.flush();
    expect(flushed).toEqual(ok(undefined));
    expect(cfisOf(writes)).toEqual([at(1).cfi]);
    await advance(POSITION_MAX_INTERVAL_MS * 2);
    expect(writes).toHaveLength(1);
  });

  it('保留中の位置がなければ、何も書かず、成功を返す', async () => {
    const { saver, writes } = setup();
    expect(await saver.flush()).toEqual(ok(undefined));
    expect(writes).toHaveLength(0);
  });

  it('進行中の書き込みが終わるまで、待つ', async () => {
    const { saver, writes } = setup((index) => (index === 0 ? 'hold' : ok(undefined)));
    saver.onRelocate(at(1));
    await advance(POSITION_DEBOUNCE_MS);
    expect(writes).toHaveLength(1);

    let finished = false;
    const flushing = saver.flush().then((result) => {
      finished = true;
      return result;
    });
    await advance(0);
    expect(finished).toBe(false);

    writes[0]?.settle(ok(undefined));
    expect(await flushing).toEqual(ok(undefined));
    expect(finished).toBe(true);
  });

  it('進行中の書き込みを待つあいだに待ち時間が過ぎても、呼んだ時点の保留中の位置を書き終えるまで、返らない', async () => {
    // タイマーが、保留中の位置を先に書き始めると、flush は、その書き込みを待たずに返ってしまう（終了時に、取りこぼす）
    const { saver, writes } = setup((index) => (index <= 1 ? 'hold' : ok(undefined)));
    saver.onRelocate(at(1));
    await advance(POSITION_DEBOUNCE_MS);
    saver.onRelocate(at(2));

    let finished = false;
    const flushing = saver.flush().then((result) => {
      finished = true;
      return result;
    });
    await advance(POSITION_MAX_INTERVAL_MS);
    expect(writes).toHaveLength(1);

    writes[0]?.settle(ok(undefined));
    await advance(0);
    expect(cfisOf(writes)).toEqual([at(1).cfi, at(2).cfi]);
    expect(finished).toBe(false);

    writes[1]?.settle(ok(undefined));
    expect(await flushing).toEqual(ok(undefined));
    expect(finished).toBe(true);
  });

  it('進行中の書き込みが失敗したら、その位置を、もう一度書く', async () => {
    const { saver, writes, failures } = setup((index) => (index === 0 ? 'hold' : ok(undefined)));
    saver.onRelocate(at(1));
    await advance(POSITION_DEBOUNCE_MS);
    const flushing = saver.flush();
    writes[0]?.settle(err(IO_ERROR));
    expect(await flushing).toEqual(ok(undefined));
    expect(cfisOf(writes)).toEqual([at(1).cfi, at(1).cfi]);
    expect(failures).toEqual([IO_ERROR]);
  });

  it('保存に失敗したら、その失敗を返す。onFailure も呼ぶ', async () => {
    const { saver, failures } = setup(() => err(IO_ERROR));
    saver.onRelocate(at(1));
    const flushed = await saver.flush();
    expect(unwrapError(flushed)).toEqual(IO_ERROR);
    expect(failures).toEqual([IO_ERROR]);
  });
});

describe('PositionSaver：書き込みの順序', () => {
  it('書き込みは、位置が変わった順に、1つずつ行う（前の書き込みが終わるまで、次は始めない）', async () => {
    const { saver, writes } = setup((index) => (index === 0 ? 'hold' : ok(undefined)));
    saver.onRelocate(at(1));
    await advance(POSITION_DEBOUNCE_MS); // 1つ目の書き込みが、終わらない
    saver.onRelocate(at(2));
    await advance(POSITION_DEBOUNCE_MS); // 2つ目の番が来ても、1つ目が終わるまで待つ
    expect(cfisOf(writes)).toEqual([at(1).cfi]);

    writes[0]?.settle(ok(undefined));
    await advance(0);
    expect(cfisOf(writes)).toEqual([at(1).cfi, at(2).cfi]);
  });
});

describe('PositionSaver：保存の結果', () => {
  it('呼び出し側（onSaved）が例外を出しても、書き込みの列は壊れない。次の位置は、保存する（例外は、待っていた flush に返る）', async () => {
    const { saver, writes } = setup(() => ok(undefined), 1);
    saver.onRelocate(at(1));
    await expect(saver.flush()).rejects.toThrow('sink bug');

    saver.onRelocate(at(2));
    expect(await saver.flush()).toEqual(ok(undefined));
    expect(cfisOf(writes)).toEqual([at(1).cfi, at(2).cfi]);
  });

  it('保存に成功するたびに、onSaved を呼ぶ', async () => {
    const { saver, saved } = setup();
    saver.onRelocate(at(1));
    await advance(POSITION_DEBOUNCE_MS);
    expect(saved()).toBe(1);
    saver.onRelocate(at(2));
    await advance(POSITION_DEBOUNCE_MS);
    expect(saved()).toBe(2);
  });

  it('保存に失敗したら、onFailure を呼び、待ち時間を延ばす再試行は、しない', async () => {
    const { saver, writes, failures, saved } = setup((index) =>
      index === 0 ? err(IO_ERROR) : ok(undefined),
    );
    saver.onRelocate(at(1));
    await advance(POSITION_DEBOUNCE_MS);
    expect(failures).toEqual([IO_ERROR]);
    expect(saved()).toBe(0);
    await advance(POSITION_MAX_INTERVAL_MS * 3);
    expect(writes).toHaveLength(1);
  });

  it('失敗した位置は、保留に戻る。flush で、もう一度書く', async () => {
    const { saver, writes, saved } = setup((index) =>
      index === 0 ? err(IO_ERROR) : ok(undefined),
    );
    saver.onRelocate(at(1));
    await advance(POSITION_DEBOUNCE_MS);
    expect(await saver.flush()).toEqual(ok(undefined));
    expect(cfisOf(writes)).toEqual([at(1).cfi, at(1).cfi]);
    expect(saved()).toBe(1);
  });

  it('失敗のあとに新しい位置が来たら、新しい位置を保存する（失敗した古い位置は、捨てる）', async () => {
    const { saver, writes } = setup((index) => (index === 0 ? err(IO_ERROR) : ok(undefined)));
    saver.onRelocate(at(1));
    await advance(POSITION_DEBOUNCE_MS);
    saver.onRelocate(at(2));
    await advance(POSITION_DEBOUNCE_MS);
    expect(await saver.flush()).toEqual(ok(undefined));
    expect(cfisOf(writes)).toEqual([at(1).cfi, at(2).cfi]);
  });

  it('書き込みの最中に新しい位置が来て、その書き込みが失敗したら、新しい位置を残す（古い位置で、上書きしない）', async () => {
    const { saver, writes } = setup((index) => (index === 0 ? 'hold' : ok(undefined)));
    saver.onRelocate(at(1));
    await advance(POSITION_DEBOUNCE_MS);
    saver.onRelocate(at(2)); // 1つ目の書き込みが終わらないうちに、位置が変わった
    writes[0]?.settle(err(IO_ERROR));
    await advance(0);
    expect(await saver.flush()).toEqual(ok(undefined));
    expect(cfisOf(writes)).toEqual([at(1).cfi, at(2).cfi]);
  });

  it('書き込みの最中に、新しい位置の待ち時間が過ぎて、書き込みの列に入ったら、前の書き込みが失敗しても、古い位置を保留に戻さない', async () => {
    // 戻すと、新しい位置のあとに、古い位置を書き直して、最新の位置を上書きしてしまう（A、B、A の順）
    const { saver, writes } = setup((index) => (index === 0 ? 'hold' : ok(undefined)));
    saver.onRelocate(at(1));
    await advance(POSITION_DEBOUNCE_MS); // 1つ目の書き込みが、終わらないまま進行中
    saver.onRelocate(at(2));
    await advance(POSITION_DEBOUNCE_MS); // 2つ目の位置は、待ち時間が過ぎて、書き込みの列で、1つ目の終わりを待つ
    expect(writes).toHaveLength(1);

    writes[0]?.settle(err(IO_ERROR));
    await advance(0);

    expect(await saver.flush()).toEqual(ok(undefined));
    expect(cfisOf(writes)).toEqual([at(1).cfi, at(2).cfi]);
  });

  it('書き込みの列に入った新しい位置も失敗したら、新しい位置だけを保留に戻す（flush が書き直すのは、新しい位置）', async () => {
    const { saver, writes } = setup((index) =>
      index === 0 ? 'hold' : index === 1 ? err(IO_ERROR) : ok(undefined),
    );
    saver.onRelocate(at(1));
    await advance(POSITION_DEBOUNCE_MS);
    saver.onRelocate(at(2));
    await advance(POSITION_DEBOUNCE_MS);

    writes[0]?.settle(err(IO_ERROR));
    await advance(0);

    expect(await saver.flush()).toEqual(ok(undefined));
    expect(cfisOf(writes)).toEqual([at(1).cfi, at(2).cfi, at(2).cfi]);
  });

  it.each(['throw', 'reject'] as const)(
    '保存先が例外を出しても（%s）、IO の失敗にして、あとの保存は止めない',
    async (outcome) => {
      const { saver, writes, failures, saved } = setup((index) =>
        index === 0 ? outcome : ok(undefined),
      );
      saver.onRelocate(at(1));
      await advance(POSITION_DEBOUNCE_MS);
      expect(failures).toEqual([{ code: 'IO', detail: 'Error: disk exploded' }]);

      saver.onRelocate(at(2));
      await advance(POSITION_DEBOUNCE_MS);
      expect(cfisOf(writes)).toEqual([at(1).cfi, at(2).cfi]);
      expect(saved()).toBe(1);
    },
  );
});
