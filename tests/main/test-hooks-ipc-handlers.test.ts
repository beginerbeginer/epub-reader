import { describe, expect, it, vi } from 'vitest';
import type { IpcHandlers } from '../../src/main/ipc/register.ts';
import {
  installIpcTest,
  IPC_TEST_KEY,
  type IpcTestBehavior,
  type IpcTestHook,
  type IpcTestState,
} from '../../src/main/test-hooks/ipc-handlers.ts';
import { IPC_INVOKE_CHANNELS } from '../../src/shared/ipc/channels.ts';
import type { IpcInvokeChannel } from '../../src/shared/ipc/channels.ts';
import { err, ok } from '../../src/shared/result.ts';
import type { AppError } from '../../src/shared/types/errors.ts';
import type { BookId, IsoDateTime } from '../../src/shared/types/ids.ts';

// 試験用ビルドだけの、IPC の処理の差し替え（詳細設計§7.1「IPC の処理の差し替え」、テスト計画書§5.21）。
// 実Electronの試験が、`app.evaluate` で、main の globalThis に置いたこの状態を読み書きして、経路ごとの処理の動きを決める。
// ここでは、Electron を使わずに、仕掛けそのものの規則を確かめる。本番のバンドルから消えることは、
// scripts/build-modes.test.ts の仕事。窓口から main の受け口までつないだ確認は、tests/e2e/ipc-wiring.spec.ts の仕事。
//
// あえてやらなかったこと：
// - 24 経路すべてで、すべての動き（ok・fail・throw）を確かめること。動きの分岐は、経路の名前によらない。経路ごとに確かめるのは、
//   「記録が、その経路の名前で残る」「差し込みが、その経路にだけ効く」の 2 つにとどめる。
// - 入力の中身の検査。入力は、`registerIpc` が検証して渡す（tests/main/ipc-register.test.ts）。ここでは、渡された値を、そのまま記録する。

const BOOK_ID = 'a'.repeat(64) as BookId;
const AT = '2026-12-11T09:30:00.000Z' as IsoDateTime;
const REPRESENTATIVE = 'library:markOpened' as const;
const REPRESENTATIVE_INPUT = { bookId: BOOK_ID, at: AT };
const OTHER = 'library:delete' as const;
const OTHER_INPUT = { bookId: BOOK_ID };
const NO_HANDLER_ERROR: AppError = {
  code: 'IO',
  detail: '試験用ビルド：この経路の処理は、まだない',
};
const FAIL_ERROR: AppError = { code: 'DISK_FULL', detail: '差し込んだ失敗' };
const THROWN_MESSAGE = '差し込んだ例外 /Users/example/secret.epub';

type AnyHandler = (input: unknown) => Promise<unknown>;

interface Installed {
  readonly target: object;
  readonly hook: IpcTestHook;
  readonly state: IpcTestState;
}

function install(production: Partial<IpcHandlers> = {}, target: object = {}): Installed {
  const hook = installIpcTest(target, production);
  const state = Reflect.get(target, IPC_TEST_KEY) as IpcTestState;
  return { target, hook, state };
}

/** 経路の処理を、入力の型を問わずに呼ぶ。 */
function invoke(hook: IpcTestHook, channel: IpcInvokeChannel, input: unknown): Promise<unknown> {
  const handler = hook.handlers[channel] as AnyHandler;
  return handler(input);
}

describe('installIpcTest：置き場所', () => {
  it('置き場所（IPC_TEST_KEY）に、空の状態（behaviors・calls・errors）を置く', () => {
    const { state } = install();

    expect(IPC_TEST_KEY).toBe('__readerIpcTest');
    expect(state).toStrictEqual({ behaviors: {}, calls: [], errors: [] });
  });

  it('置き場所は、列挙されず、書き換えられない（globalThis の持ち物を数える処理に混ざらない）', () => {
    const { target, state } = install();

    expect(Object.keys(target)).toStrictEqual([]);
    expect(Reflect.getOwnPropertyDescriptor(target, IPC_TEST_KEY)).toMatchObject({
      enumerable: false,
      writable: false,
    });
    expect(Reflect.set(target, IPC_TEST_KEY, {})).toBe(false);
    expect(Reflect.get(target, IPC_TEST_KEY)).toBe(state);
  });

  it('同じ対象にもう一度置くと、置き換わる。前の状態に、あとの呼び出しは記録されない', async () => {
    const target = {};
    const first = install({}, target);
    const second = install({}, target);

    expect(second.state).not.toBe(first.state);
    expect(Reflect.get(target, IPC_TEST_KEY)).toBe(second.state);

    await invoke(second.hook, REPRESENTATIVE, REPRESENTATIVE_INPUT);

    expect(second.state.calls).toHaveLength(1);
    expect(first.state.calls).toHaveLength(0);
  });
});

describe('installIpcTest：処理（handlers）', () => {
  it('処理は、24 経路すべてにある（経路の一覧と過不足がない）', () => {
    const { hook } = install();

    expect(IPC_INVOKE_CHANNELS).toHaveLength(24);
    expect(Object.keys(hook.handlers).sort()).toStrictEqual([...IPC_INVOKE_CHANNELS].sort());
    for (const channel of IPC_INVOKE_CHANNELS) {
      expect(typeof hook.handlers[channel], channel).toBe('function');
    }
  });

  it.each(IPC_INVOKE_CHANNELS)(
    '%s：入力を、経路の名前つきで記録し、差し込みも本番の処理もなければ、IO の失敗を返す',
    async (channel) => {
      const { hook, state } = install();
      const input = { marker: channel };

      const result = await invoke(hook, channel, input);

      expect(result).toStrictEqual(err(NO_HANDLER_ERROR));
      expect(state.calls).toStrictEqual([{ channel, input }]);
    },
  );

  it.each(IPC_INVOKE_CHANNELS)(
    '%s：差し込みは、この経路にだけ効く（ほかの経路は、差し込みがないまま）',
    async (channel) => {
      const { hook, state } = install();
      state.behaviors[channel] = { kind: 'ok', value: `value of ${channel}` };

      for (const other of IPC_INVOKE_CHANNELS) {
        const result = await invoke(hook, other, undefined);
        expect(result, other).toStrictEqual(
          other === channel ? ok(`value of ${channel}`) : err(NO_HANDLER_ERROR),
        );
      }
    },
  );

  it('呼び出しは、経路をまたいで、届いた順に記録される', async () => {
    const { hook, state } = install();

    await invoke(hook, REPRESENTATIVE, REPRESENTATIVE_INPUT);
    await invoke(hook, OTHER, OTHER_INPUT);
    await invoke(hook, REPRESENTATIVE, { ...REPRESENTATIVE_INPUT, again: true });

    expect(state.calls).toStrictEqual([
      { channel: REPRESENTATIVE, input: REPRESENTATIVE_INPUT },
      { channel: OTHER, input: OTHER_INPUT },
      { channel: REPRESENTATIVE, input: { ...REPRESENTATIVE_INPUT, again: true } },
    ]);
  });

  it('入力のない経路（undefined）も、undefined のまま記録される', async () => {
    const { hook, state } = install();

    await invoke(hook, 'library:load', undefined);

    expect(state.calls).toHaveLength(1);
    expect(state.calls[0]).toStrictEqual({ channel: 'library:load', input: undefined });
  });
});

describe('installIpcTest：差し込んだ動き（behaviors）', () => {
  it('ok：差し込んだ値を、成功として返す', async () => {
    const { hook, state } = install();
    const value = [{ id: 'book-1' }];
    state.behaviors[REPRESENTATIVE] = { kind: 'ok', value };

    expect(await invoke(hook, REPRESENTATIVE, REPRESENTATIVE_INPUT)).toStrictEqual(ok(value));
  });

  it('ok：値を差し込まなかったときは、値のない成功（value が undefined）を返す', async () => {
    const { hook, state } = install();
    state.behaviors[REPRESENTATIVE] = { kind: 'ok' };

    const result = await invoke(hook, REPRESENTATIVE, REPRESENTATIVE_INPUT);

    expect(result).toStrictEqual({ ok: true, value: undefined });
  });

  it('fail：差し込んだ失敗を、そのまま失敗として返す', async () => {
    const { hook, state } = install();
    state.behaviors[REPRESENTATIVE] = { kind: 'fail', error: FAIL_ERROR };

    expect(await invoke(hook, REPRESENTATIVE, REPRESENTATIVE_INPUT)).toStrictEqual(err(FAIL_ERROR));
  });

  it('throw：差し込んだメッセージの Error で、拒否される', async () => {
    const { hook, state } = install();
    state.behaviors[REPRESENTATIVE] = { kind: 'throw', message: THROWN_MESSAGE };

    const rejection = invoke(hook, REPRESENTATIVE, REPRESENTATIVE_INPUT);

    await expect(rejection).rejects.toBeInstanceOf(Error);
    await expect(rejection).rejects.toThrow(THROWN_MESSAGE);
  });

  it.each<IpcTestBehavior>([
    { kind: 'ok', value: 1 },
    { kind: 'fail', error: FAIL_ERROR },
    { kind: 'throw', message: THROWN_MESSAGE },
  ])('%j：動きより前に、入力を記録する（差し込みが、記録を飛ばさない）', async (behavior) => {
    const { hook, state } = install();
    state.behaviors[REPRESENTATIVE] = behavior;

    await invoke(hook, REPRESENTATIVE, REPRESENTATIVE_INPUT).catch(() => undefined);

    expect(state.calls).toStrictEqual([{ channel: REPRESENTATIVE, input: REPRESENTATIVE_INPUT }]);
  });

  it('動きは、呼ばれるたびに読む（途中で差し替えると、次の呼び出しから変わる）', async () => {
    const { hook, state } = install();

    state.behaviors[REPRESENTATIVE] = { kind: 'ok', value: 'first' };
    const first = await invoke(hook, REPRESENTATIVE, REPRESENTATIVE_INPUT);
    state.behaviors[REPRESENTATIVE] = { kind: 'fail', error: FAIL_ERROR };
    const second = await invoke(hook, REPRESENTATIVE, REPRESENTATIVE_INPUT);

    expect(first).toStrictEqual(ok('first'));
    expect(second).toStrictEqual(err(FAIL_ERROR));
  });
});

describe('installIpcTest：本番の処理（production）との関係', () => {
  const productionOf = (handler: IpcHandlers[typeof REPRESENTATIVE]): Partial<IpcHandlers> => ({
    [REPRESENTATIVE]: handler,
  });

  it('差し込みがなければ、本番の処理を、検証ずみの入力で 1 回だけ呼び、その結果をそのまま返す', async () => {
    const real = vi.fn<IpcHandlers[typeof REPRESENTATIVE]>(() => Promise.resolve(ok(undefined)));
    const { hook, state } = install(productionOf(real));

    const result = await invoke(hook, REPRESENTATIVE, REPRESENTATIVE_INPUT);

    expect(result).toStrictEqual(ok(undefined));
    expect(real).toHaveBeenCalledTimes(1);
    expect(real).toHaveBeenCalledWith(REPRESENTATIVE_INPUT);
    // 本番の処理に届いた呼び出しも、記録に残る
    expect(state.calls).toStrictEqual([{ channel: REPRESENTATIVE, input: REPRESENTATIVE_INPUT }]);
  });

  it('本番の処理が失敗を返したら、その失敗がそのまま返る', async () => {
    const real = vi.fn<IpcHandlers[typeof REPRESENTATIVE]>(() => Promise.resolve(err(FAIL_ERROR)));
    const { hook } = install(productionOf(real));

    expect(await invoke(hook, REPRESENTATIVE, REPRESENTATIVE_INPUT)).toStrictEqual(err(FAIL_ERROR));
  });

  it('本番の処理が拒否されたら、拒否のまま伝わる（受け口が、IO の失敗にそろえる）', async () => {
    const real = vi.fn<IpcHandlers[typeof REPRESENTATIVE]>(() =>
      Promise.reject(new Error(THROWN_MESSAGE)),
    );
    const { hook } = install(productionOf(real));

    await expect(invoke(hook, REPRESENTATIVE, REPRESENTATIVE_INPUT)).rejects.toThrow(
      THROWN_MESSAGE,
    );
  });

  it.each<IpcTestBehavior>([
    { kind: 'ok', value: 'injected' },
    { kind: 'fail', error: FAIL_ERROR },
    { kind: 'throw', message: THROWN_MESSAGE },
  ])('%j：差し込みがあれば、本番の処理は呼ばれない（差し込みが優先される）', async (behavior) => {
    const real = vi.fn<IpcHandlers[typeof REPRESENTATIVE]>(() => Promise.resolve(ok(undefined)));
    const { hook, state } = install(productionOf(real));
    state.behaviors[REPRESENTATIVE] = behavior;

    await invoke(hook, REPRESENTATIVE, REPRESENTATIVE_INPUT).catch(() => undefined);

    expect(real).not.toHaveBeenCalled();
  });

  it('差し込みを外すと（キーを消しても、undefined に戻しても）、本番の処理が呼ばれる', async () => {
    const real = vi.fn<IpcHandlers[typeof REPRESENTATIVE]>(() => Promise.resolve(ok(undefined)));
    const { hook, state } = install(productionOf(real));

    state.behaviors[REPRESENTATIVE] = { kind: 'fail', error: FAIL_ERROR };
    expect(await invoke(hook, REPRESENTATIVE, REPRESENTATIVE_INPUT)).toStrictEqual(err(FAIL_ERROR));
    expect(real).not.toHaveBeenCalled();

    delete state.behaviors['library:markOpened'];
    expect(await invoke(hook, REPRESENTATIVE, REPRESENTATIVE_INPUT)).toStrictEqual(ok(undefined));
    expect(real).toHaveBeenCalledTimes(1);

    state.behaviors[REPRESENTATIVE] = { kind: 'fail', error: FAIL_ERROR };
    state.behaviors[REPRESENTATIVE] = undefined;
    expect(await invoke(hook, REPRESENTATIVE, REPRESENTATIVE_INPUT)).toStrictEqual(ok(undefined));
    expect(real).toHaveBeenCalledTimes(2);
  });

  it('本番の処理を渡さなかった経路は、差し込みがなければ、IO の失敗を返す（ほかの経路の本番の処理は、呼ばれない）', async () => {
    const real = vi.fn<IpcHandlers[typeof REPRESENTATIVE]>(() => Promise.resolve(ok(undefined)));
    const { hook } = install(productionOf(real));

    expect(await invoke(hook, OTHER, OTHER_INPUT)).toStrictEqual(err(NO_HANDLER_ERROR));
    expect(real).not.toHaveBeenCalled();
  });
});

describe('installIpcTest：例外の記録（onUnexpectedError）', () => {
  it('Error の例外は、経路の名前と、メッセージを記録する', () => {
    const { hook, state } = install();

    hook.onUnexpectedError(REPRESENTATIVE, new Error(THROWN_MESSAGE));

    expect(state.errors).toStrictEqual([{ channel: REPRESENTATIVE, message: THROWN_MESSAGE }]);
  });

  it.each([
    ['文字列', '文字列の例外', '文字列の例外'],
    ['数', 42, '42'],
    ['null', null, 'null'],
    ['undefined', undefined, 'undefined'],
  ])('Error でない例外（%s）は、文字列にして記録する', (_name, thrown, expected) => {
    const { hook, state } = install();

    hook.onUnexpectedError(OTHER, thrown);

    expect(state.errors).toStrictEqual([{ channel: OTHER, message: expected }]);
  });

  it('届いた順に、積まれる。呼び出しの記録（calls）には、混ざらない', () => {
    const { hook, state } = install();

    hook.onUnexpectedError(REPRESENTATIVE, new Error('1 つ目'));
    hook.onUnexpectedError(OTHER, new Error('2 つ目'));

    expect(state.errors).toStrictEqual([
      { channel: REPRESENTATIVE, message: '1 つ目' },
      { channel: OTHER, message: '2 つ目' },
    ]);
    expect(state.calls).toStrictEqual([]);
  });
});
