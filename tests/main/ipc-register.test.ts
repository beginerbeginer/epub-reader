import { describe, expect, it, vi } from 'vitest';
import { registerIpc } from '../../src/main/ipc/register.ts';
import type { IpcHandler, IpcHandlers, IpcMainLike } from '../../src/main/ipc/register.ts';
import type { InvokeEventLike } from '../../src/main/ipc/sender.ts';
import { IPC_INVOKE_CHANNELS } from '../../src/shared/ipc/channels.ts';
import type { IpcInvokeChannel } from '../../src/shared/ipc/channels.ts';
import { parseIpcInput } from '../../src/shared/ipc/input.ts';
import { err, ok } from '../../src/shared/result.ts';

// 経路の登録の部品（詳細設計§6.5）。`ipcMain` と `event` の、使う部分だけの偽物を渡して、登録された受け口を、直接呼ぶ。
// 実Electronで、本当に呼ばれることは、M2-05c2 の実 Electron の試験（tests/e2e/ipc-wiring.spec.ts）が確かめる。
//
// あえてやらなかったこと：
// - 経路ごとの、入力の検証の細かい規則。それは M2-05a の試験（tests/unit/ipc-input*.test.ts）が確かめる。
//   ここでは、検証が、処理の前に、すべての経路で働くこと（代表の経路）と、結果の扱いだけを確かめる
// - token・bookId が有効かの検査。処理の側が決める（tests/main/ipc-sec07.test.ts が、本物の登録簿とつないで確かめる）

type Listener = (event: InvokeEventLike, ...args: unknown[]) => unknown;

const BOOK_ID = 'a'.repeat(64);
const SECRET = '/Users/宮垣/秘密のフォルダ/本.epub';
const UNEXPECTED_DETAIL = '処理中に予期しない例外が起きた';

const TRUSTED: InvokeEventLike = {
  sender: { id: 1 },
  senderFrame: { url: 'app://ui/index.html', parent: null },
};
const UNTRUSTED: InvokeEventLike = {
  sender: { id: 2 },
  senderFrame: { url: 'https://example.com/', parent: null },
};

interface Harness {
  readonly listeners: Map<string, Listener>;
  readonly checkedEvents: InvokeEventLike[];
  readonly reported: { channel: IpcInvokeChannel; error: unknown }[];
  readonly call: (
    channel: IpcInvokeChannel,
    event: InvokeEventLike,
    ...args: unknown[]
  ) => Promise<unknown>;
}

interface HarnessOptions {
  readonly reporter?: 'record' | 'none' | 'throwing';
  readonly senderCheck?: (event: InvokeEventLike) => boolean;
}

function throwValue(value: unknown): never {
  throw value;
}

function harness(handlers: Partial<IpcHandlers>, options: HarnessOptions = {}): Harness {
  const listeners = new Map<string, Listener>();
  const checkedEvents: InvokeEventLike[] = [];
  const reported: { channel: IpcInvokeChannel; error: unknown }[] = [];
  const ipcMain: IpcMainLike = {
    handle(channel, listener) {
      if (listeners.has(channel)) throw new Error(`二重の登録：${channel}`);
      listeners.set(channel, listener);
    },
  };
  const reporter = options.reporter ?? 'record';
  registerIpc({
    ipcMain,
    isTrustedSender: (event) => {
      checkedEvents.push(event);
      return (options.senderCheck ?? ((candidate) => candidate === TRUSTED))(event);
    },
    handlers,
    ...(reporter === 'none'
      ? {}
      : {
          onUnexpectedError: (channel: IpcInvokeChannel, error: unknown) => {
            reported.push({ channel, error });
            if (reporter === 'throwing') throw new Error('報告の失敗');
          },
        }),
  });
  return {
    listeners,
    checkedEvents,
    reported,
    call: async (channel, event, ...args) => {
      const listener = listeners.get(channel);
      if (listener === undefined) throw new Error(`登録されていない経路：${channel}`);
      return await listener(event, ...args);
    },
  };
}

const deleteOk = (): ReturnType<IpcHandler<'library:delete'>> => Promise.resolve(ok(undefined));
const deleteHandler = () => vi.fn<IpcHandler<'library:delete'>>(deleteOk);

describe('登録する経路', () => {
  it('処理を渡した経路だけを、登録する', () => {
    const { listeners } = harness({
      'library:load': vi.fn(() => Promise.resolve(ok([]))),
      'library:delete': deleteHandler(),
    });
    expect([...listeners.keys()].sort()).toStrictEqual(['library:delete', 'library:load']);
  });

  it('処理を何も渡さなければ、何も登録しない', () => {
    expect(harness({}).listeners.size).toBe(0);
  });

  it('24 経路すべての処理を渡すと、24 経路が登録される（経路の一覧と同じ名前で、重複がない）', () => {
    const all = Object.fromEntries(IPC_INVOKE_CHANNELS.map((channel) => [channel, vi.fn()]));
    const { listeners } = harness(all);
    expect(listeners.size).toBe(24);
    expect([...listeners.keys()].sort()).toStrictEqual([...IPC_INVOKE_CHANNELS].sort());
  });
});

describe('呼び出しの流れ：送信元 → 引数の数 → 入力の検証 → 処理', () => {
  it('正しい入力：処理が 1 回だけ呼ばれ、処理の結果が、そのまま返る', async () => {
    const handler = deleteHandler();
    const { call } = harness({ 'library:delete': handler });
    const result = await call('library:delete', TRUSTED, { bookId: BOOK_ID });
    expect(result).toStrictEqual({ ok: true, value: undefined });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('処理に渡す入力は、検証関数が返した新しい値：知らない項目は落ち、元の値とは別のオブジェクト', async () => {
    const handler = deleteHandler();
    const { call } = harness({ 'library:delete': handler });
    const payload = { bookId: BOOK_ID, extra: '/etc/passwd', path: SECRET };
    await call('library:delete', TRUSTED, payload);
    expect(handler).toHaveBeenCalledWith({ bookId: BOOK_ID });
    const received: unknown = handler.mock.calls[0]?.[0];
    expect(received).not.toBe(payload);
    expect(received).toStrictEqual({ bookId: BOOK_ID });
  });

  it('処理の成功の値は、そのまま返る', async () => {
    const { call } = harness({ 'library:load': vi.fn(() => Promise.resolve(ok([]))) });
    expect(await call('library:load', TRUSTED)).toStrictEqual({ ok: true, value: [] });
  });

  it('処理が失敗の Result を返すと、そのまま返る（例外には変わらない）', async () => {
    const failure = { code: 'NOT_FOUND', detail: '本がない' } as const;
    const handler = vi.fn<IpcHandler<'library:delete'>>(() => Promise.resolve(err(failure)));
    const { call, reported } = harness({ 'library:delete': handler });
    expect(await call('library:delete', TRUSTED, { bookId: BOOK_ID })).toStrictEqual({
      ok: false,
      error: failure,
    });
    expect(reported).toHaveLength(0);
  });

  it('入力のない経路：引数なしでも、undefined を渡しても通り、処理は undefined で呼ばれる', async () => {
    const handler = vi.fn<IpcHandler<'library:load'>>(() => Promise.resolve(ok([])));
    const { call } = harness({ 'library:load': handler });
    expect(await call('library:load', TRUSTED)).toStrictEqual({ ok: true, value: [] });
    expect(await call('library:load', TRUSTED, undefined)).toStrictEqual({ ok: true, value: [] });
    expect(handler).toHaveBeenCalledTimes(2);
    expect(handler.mock.calls.map((callArgs) => callArgs[0])).toStrictEqual([undefined, undefined]);
  });

  it.each([null, {}, [], 0, '', 'x', false])(
    '入力のない経路に、値（%j）を渡すと、VALIDATION で断り、処理を呼ばない',
    async (payload) => {
      const handler = vi.fn<IpcHandler<'library:load'>>(() => Promise.resolve(ok([])));
      const { call } = harness({ 'library:load': handler });
      expect(await call('library:load', TRUSTED, payload)).toStrictEqual(
        parseIpcInput('library:load', payload),
      );
      expect(parseIpcInput('library:load', payload).ok).toBe(false);
      expect(handler).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['bookId が 63 文字', { bookId: 'a'.repeat(63) }],
    ['bookId が大文字', { bookId: 'A'.repeat(64) }],
    ['bookId が相対パス', { bookId: '../x' }],
    ['bookId が数', { bookId: 1 }],
    ['bookId がない', {}],
    ['入力が null', null],
    ['入力が文字列', BOOK_ID],
    ['入力が配列', [BOOK_ID]],
  ])('入力が不正（%s）：検証の失敗が、そのまま返り、処理は呼ばれない', async (_name, payload) => {
    const handler = deleteHandler();
    const { call } = harness({ 'library:delete': handler });
    const result = await call('library:delete', TRUSTED, payload);
    expect(result).toStrictEqual(parseIpcInput('library:delete', payload));
    expect(result).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
    expect(handler).not.toHaveBeenCalled();
  });

  it.each([
    ['2 個', [{ bookId: BOOK_ID }, { bookId: BOOK_ID }]],
    ['2 個（2 個目が undefined）', [{ bookId: BOOK_ID }, undefined]],
    ['3 個', [{ bookId: BOOK_ID }, 1, 2]],
  ])('引数が %s：VALIDATION（args:）で断り、処理を呼ばない', async (_name, args) => {
    const handler = deleteHandler();
    const { call } = harness({ 'library:delete': handler });
    const result = await call('library:delete', TRUSTED, ...args);
    expect(result).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
    expect(JSON.stringify(result)).toContain('args:');
    expect(handler).not.toHaveBeenCalled();
  });

  it('入力のない経路でも、引数が 2 個以上なら断る（1 個目が undefined でも）', async () => {
    const handler = vi.fn<IpcHandler<'library:load'>>(() => Promise.resolve(ok([])));
    const { call } = harness({ 'library:load': handler });
    const result = await call('library:load', TRUSTED, undefined, undefined);
    expect(result).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
    expect(JSON.stringify(result)).toContain('args:');
    expect(handler).not.toHaveBeenCalled();
  });

  it('信頼できない送信元：VALIDATION（sender:）で断り、処理を呼ばない', async () => {
    const handler = deleteHandler();
    const { call } = harness({ 'library:delete': handler });
    const result = await call('library:delete', UNTRUSTED, { bookId: BOOK_ID });
    expect(result).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
    expect(JSON.stringify(result)).toContain('sender:');
    expect(handler).not.toHaveBeenCalled();
  });

  it('送信元の検査は、受け取った event そのものを渡して、1 回だけ呼ぶ', async () => {
    const { call, checkedEvents } = harness({ 'library:delete': deleteHandler() });
    await call('library:delete', TRUSTED, { bookId: BOOK_ID });
    expect(checkedEvents).toHaveLength(1);
    expect(checkedEvents[0]).toBe(TRUSTED);
    await call('library:delete', UNTRUSTED, { bookId: BOOK_ID });
    expect(checkedEvents).toHaveLength(2);
    expect(checkedEvents[1]).toBe(UNTRUSTED);
  });

  it('調べる順序：送信元が先（送信元も引数の数も入力も不正なら、sender:）', async () => {
    const { call } = harness({ 'library:delete': deleteHandler() });
    const result = JSON.stringify(await call('library:delete', UNTRUSTED, { bookId: 'x' }, 1));
    expect(result).toContain('sender:');
    expect(result).not.toContain('args:');
  });

  it('調べる順序：引数の数が、入力より先（送信元が正しく、引数が 2 個で、入力も不正なら、args:）', async () => {
    const { call } = harness({ 'library:delete': deleteHandler() });
    const result = JSON.stringify(await call('library:delete', TRUSTED, { bookId: 'x' }, 1));
    expect(result).toContain('args:');
    expect(result).not.toContain('sender:');
  });

  it('調べる順序：入力の検証は、処理より先（不正な入力では、処理が呼ばれない。上の試験）。正しければ、処理に進む', async () => {
    const handler = deleteHandler();
    const { call } = harness({ 'library:delete': handler });
    await call('library:delete', TRUSTED, { bookId: 'x' });
    expect(handler).not.toHaveBeenCalled();
    await call('library:delete', TRUSTED, { bookId: BOOK_ID });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('呼び出しごとに、検証と処理が走る（前の呼び出しの結果を、持ち越さない）', async () => {
    const handler = deleteHandler();
    const { call } = harness({ 'library:delete': handler });
    await call('library:delete', TRUSTED, { bookId: BOOK_ID });
    const rejected = await call('library:delete', TRUSTED, { bookId: 'x' });
    const accepted = await call('library:delete', TRUSTED, { bookId: 'b'.repeat(64) });
    expect(rejected).toMatchObject({ ok: false });
    expect(accepted).toStrictEqual({ ok: true, value: undefined });
    expect(handler.mock.calls.map((callArgs) => callArgs[0])).toStrictEqual([
      { bookId: BOOK_ID },
      { bookId: 'b'.repeat(64) },
    ]);
  });

  it('経路ごとに、自分の処理だけを呼ぶ', async () => {
    const load = vi.fn<IpcHandler<'library:load'>>(() => Promise.resolve(ok([])));
    const remove = deleteHandler();
    const { call } = harness({ 'library:load': load, 'library:delete': remove });
    await call('library:load', TRUSTED);
    expect(load).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
    await call('library:delete', TRUSTED, { bookId: BOOK_ID });
    expect(load).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('経路ごとの検証が、それぞれの経路の入力に使われる（import:run の入力は、token の並び）', async () => {
    const handler = vi.fn<IpcHandler<'import:run'>>(() => Promise.resolve(ok([])));
    const { call } = harness({ 'import:run': handler });
    const token = '0123456789abcdef0123456789abcdef';
    expect(
      await call('import:run', TRUSTED, { sources: [{ kind: 'token', token }] }),
    ).toStrictEqual({
      ok: true,
      value: [],
    });
    expect(handler).toHaveBeenCalledWith({ sources: [{ kind: 'token', token }] });
    // bookId の形の入力は、この経路では不正
    expect(await call('import:run', TRUSTED, { bookId: BOOK_ID })).toMatchObject({ ok: false });
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe('例外：スタックトレースも、パスも、画面に渡さない', () => {
  it('処理が同期で投げると、IO の失敗に変わる。detail は固定で、例外のメッセージ・スタック・パスを含まない', async () => {
    const thrown = new Error(`ファイルが開けない：${SECRET}`);
    const handler = vi.fn<IpcHandler<'library:delete'>>(() => {
      throw thrown;
    });
    const { call } = harness({ 'library:delete': handler });
    const result = await call('library:delete', TRUSTED, { bookId: BOOK_ID });
    expect(result).toStrictEqual({ ok: false, error: { code: 'IO', detail: UNEXPECTED_DETAIL } });
    const text = JSON.stringify(result);
    expect(text).not.toContain('秘密');
    expect(text).not.toContain('Error');
    expect(text).not.toContain('at ');
    expect(text).not.toContain(thrown.stack ?? 'no-stack');
  });

  it('処理が非同期で失敗しても（Promise が拒否される）、同じ IO の失敗になる', async () => {
    const handler = vi.fn<IpcHandler<'library:delete'>>(() => Promise.reject(new Error(SECRET)));
    const { call } = harness({ 'library:delete': handler });
    const result = await call('library:delete', TRUSTED, { bookId: BOOK_ID });
    expect(result).toStrictEqual({ ok: false, error: { code: 'IO', detail: UNEXPECTED_DETAIL } });
    expect(JSON.stringify(result)).not.toContain('秘密');
  });

  it('onUnexpectedError に、経路名と、元の例外（そのもの）を渡す。1 回の失敗で 1 回', async () => {
    const thrown = new Error(SECRET);
    const { call, reported } = harness({
      'library:delete': vi.fn<IpcHandler<'library:delete'>>(() => Promise.reject(thrown)),
    });
    await call('library:delete', TRUSTED, { bookId: BOOK_ID });
    expect(reported).toHaveLength(1);
    expect(reported[0]?.channel).toBe('library:delete');
    expect(reported[0]?.error).toBe(thrown);
  });

  it.each([
    ['文字列', 'こわれた'],
    ['null', null],
    ['undefined', undefined],
    ['数', 42],
    ['オブジェクト', { code: 'EIO', path: SECRET }],
  ])(
    '例外でない値（%s）が投げられても、IO の失敗に変わり、中身は画面に渡らない',
    async (_name, value) => {
      const { call, reported } = harness({
        'library:delete': vi.fn<IpcHandler<'library:delete'>>(() => throwValue(value)),
      });
      const result = await call('library:delete', TRUSTED, { bookId: BOOK_ID });
      expect(result).toStrictEqual({ ok: false, error: { code: 'IO', detail: UNEXPECTED_DETAIL } });
      expect(reported[0]?.error).toBe(value);
    },
  );

  it('onUnexpectedError を渡さなくても、IO の失敗で返る', async () => {
    const { call } = harness(
      {
        'library:delete': vi.fn<IpcHandler<'library:delete'>>(() => Promise.reject(new Error('x'))),
      },
      { reporter: 'none' },
    );
    expect(await call('library:delete', TRUSTED, { bookId: BOOK_ID })).toStrictEqual({
      ok: false,
      error: { code: 'IO', detail: UNEXPECTED_DETAIL },
    });
  });

  it('onUnexpectedError が投げても、IO の失敗で返る（報告の失敗で、応答を壊さない）', async () => {
    const { call, reported } = harness(
      {
        'library:delete': vi.fn<IpcHandler<'library:delete'>>(() => Promise.reject(new Error('x'))),
      },
      { reporter: 'throwing' },
    );
    expect(await call('library:delete', TRUSTED, { bookId: BOOK_ID })).toStrictEqual({
      ok: false,
      error: { code: 'IO', detail: UNEXPECTED_DETAIL },
    });
    expect(reported).toHaveLength(1);
  });

  it('送信元の検査が例外を投げても、IO の失敗で返り、処理は呼ばれない', async () => {
    const handler = deleteHandler();
    const thrown = new Error('検査の失敗');
    const { call, reported } = harness(
      { 'library:delete': handler },
      {
        senderCheck: () => {
          throw thrown;
        },
      },
    );
    expect(await call('library:delete', TRUSTED, { bookId: BOOK_ID })).toStrictEqual({
      ok: false,
      error: { code: 'IO', detail: UNEXPECTED_DETAIL },
    });
    expect(handler).not.toHaveBeenCalled();
    expect(reported[0]?.error).toBe(thrown);
  });

  it('検証・送信元・引数の数の失敗では、onUnexpectedError を呼ばない（予期した失敗なので）', async () => {
    const { call, reported } = harness({ 'library:delete': deleteHandler() });
    await call('library:delete', UNTRUSTED, { bookId: BOOK_ID });
    await call('library:delete', TRUSTED, { bookId: BOOK_ID }, 1);
    await call('library:delete', TRUSTED, { bookId: 'x' });
    expect(reported).toHaveLength(0);
  });

  it('例外のあとも、次の呼び出しは、ふつうに動く', async () => {
    let calls = 0;
    const handler = vi.fn<IpcHandler<'library:delete'>>(() => {
      calls += 1;
      if (calls === 1) return Promise.reject(new Error('1 回目だけ失敗'));
      return Promise.resolve(ok(undefined));
    });
    const { call } = harness({ 'library:delete': handler });
    expect(await call('library:delete', TRUSTED, { bookId: BOOK_ID })).toMatchObject({ ok: false });
    expect(await call('library:delete', TRUSTED, { bookId: BOOK_ID })).toStrictEqual({
      ok: true,
      value: undefined,
    });
  });
});
