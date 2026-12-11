import { describe, expect, it } from 'vitest';
import { registerIpc } from '../../src/main/ipc/register.ts';
import type { IpcHandlers, IpcMainLike } from '../../src/main/ipc/register.ts';
import { createSenderCheck } from '../../src/main/ipc/sender.ts';
import type { InvokeEventLike } from '../../src/main/ipc/sender.ts';
import { createTokenRegistry } from '../../src/main/ipc/token-registry.ts';
import type { TokenPurpose, TokenRegistry } from '../../src/main/ipc/token-registry.ts';
import { TOKEN_TTL_MS } from '../../src/shared/constants.ts';
import type { IpcInvokeChannel } from '../../src/shared/ipc/channels.ts';
import { err, ok } from '../../src/shared/result.ts';

// SEC-07：IPC の引数の検証（テスト計画書§6）。本物の入力の検証（M2-05a）、本物の token の登録簿、本物の送信元の検査を、
// 登録の部品でつないで、画面（renderer）から来る呼び出しが、どこで止まるかを確かめる。
// 個々の部品の細かい規則は、それぞれの試験（tests/unit/ipc-input*.test.ts、tests/main/ipc-*.test.ts）が確かめる。
// ここでは、「止めるべき呼び出しが、処理の手前で止まる」ことと、「止まったとき、token が減らない・減る」ことを見る。
//
// 処理は、経路ごとの本物（M2-07〜M2-10）の代わりに、登録簿で token を使うだけの、試験用の小さなものを置く。
//
// あえてやらなかったこと：実Electronでの呼び出し（M2-05c2 の実 Electron の試験。tests/e2e/ipc-wiring.spec.ts）。

const WINDOW_ID = 7;
const BOOK_ID = 'a'.repeat(64);
const IMPORT_PATH = '/Users/宮垣/本 1.epub';
const ZIP_PATH = '/Users/宮垣/backup.zip';
const NEVER_ISSUED = 'f'.repeat(32);

const TRUSTED: InvokeEventLike = {
  sender: { id: WINDOW_ID },
  senderFrame: { url: 'app://ui/index.html', parent: null },
};

interface Setup {
  readonly registry: TokenRegistry;
  readonly clock: { now: number };
  readonly imported: string[];
  readonly restored: string[];
  readonly deletedBooks: string[];
  readonly call: (
    channel: IpcInvokeChannel,
    event: InvokeEventLike,
    ...args: unknown[]
  ) => Promise<unknown>;
}

function setup(): Setup {
  const clock = { now: 1_000 };
  let counter = 0;
  const registry = createTokenRegistry({
    now: () => clock.now,
    randomBytes: (size) => {
      counter += 1;
      return Uint8Array.from({ length: size }, (_, index) => (counter * 31 + index * 7) % 256);
    },
  });
  const imported: string[] = [];
  const restored: string[] = [];
  const deletedBooks: string[] = [];
  const handlers: Partial<IpcHandlers> = {
    'import:run': (input) => {
      const paths: string[] = [];
      for (const source of input.sources) {
        const used = registry.consume(source.token, 'import');
        if (!used.ok) return Promise.resolve(err(used.error));
        paths.push(used.value);
      }
      imported.push(...paths);
      return Promise.resolve(ok([]));
    },
    'backup:restore': (input) => {
      const used = registry.consume(input.source.token, 'restore');
      if (!used.ok) return Promise.resolve(err(used.error));
      restored.push(used.value);
      return Promise.resolve(ok(undefined));
    },
    'library:delete': (input) => {
      deletedBooks.push(input.bookId);
      return Promise.resolve(ok(undefined));
    },
  };
  const listeners = new Map<string, (event: InvokeEventLike, ...args: unknown[]) => unknown>();
  const ipcMain: IpcMainLike = {
    handle(channel, listener) {
      listeners.set(channel, listener);
    },
  };
  registerIpc({
    ipcMain,
    isTrustedSender: createSenderCheck({
      trustedContentsId: () => WINDOW_ID,
      devServerOrigin: null,
    }),
    handlers,
  });
  return {
    registry,
    clock,
    imported,
    restored,
    deletedBooks,
    call: async (channel, event, ...args) => {
      const listener = listeners.get(channel);
      if (listener === undefined) throw new Error(`登録されていない経路：${channel}`);
      return await listener(event, ...args);
    },
  };
}

function importRun(token: string): { sources: { kind: 'token'; token: string }[] } {
  return { sources: [{ kind: 'token', token }] };
}

function refusedWith(detail: string): unknown {
  return { ok: false, error: { code: 'VALIDATION', detail } };
}

describe('SEC-07：token', () => {
  it('正しく発行した token は、検証を通り、処理で使える。1 回使うと、2 回目は断られる', async () => {
    const { registry, call, imported } = setup();
    const token = registry.issue('import', IMPORT_PATH);
    expect(await call('import:run', TRUSTED, importRun(token))).toStrictEqual({
      ok: true,
      value: [],
    });
    expect(imported).toStrictEqual([IMPORT_PATH]);
    expect(await call('import:run', TRUSTED, importRun(token))).toStrictEqual(
      refusedWith('token: 発行の記録にない'),
    );
    expect(imported).toStrictEqual([IMPORT_PATH]);
  });

  it('登録簿が発行する token は、いつも検証（形）を通り、処理に届く（500 個）', async () => {
    const { registry, call, imported } = setup();
    for (let index = 0; index < 500; index += 1) {
      const token = registry.issue('import', `/books/${String(index)}.epub`);
      expect(await call('import:run', TRUSTED, importRun(token))).toStrictEqual({
        ok: true,
        value: [],
      });
    }
    expect(imported).toHaveLength(500);
  });

  it('発行していない token（形は正しい）は、処理の中で断られ、何も取り込まれない', async () => {
    const { call, imported } = setup();
    expect(await call('import:run', TRUSTED, importRun(NEVER_ISSUED))).toStrictEqual(
      refusedWith('token: 発行の記録にない'),
    );
    expect(imported).toHaveLength(0);
  });

  it('期限切れの token は、断られる（60,000 ミリ秒の直前までは使え、ちょうどで断られる）', async () => {
    const { registry, clock, call, imported } = setup();
    const usable = registry.issue('import', IMPORT_PATH);
    const expired = registry.issue('import', ZIP_PATH);
    clock.now += TOKEN_TTL_MS - 1;
    expect(await call('import:run', TRUSTED, importRun(usable))).toStrictEqual({
      ok: true,
      value: [],
    });
    clock.now += 1;
    expect(await call('import:run', TRUSTED, importRun(expired))).toStrictEqual(
      refusedWith('token: 期限切れ'),
    );
    expect(imported).toStrictEqual([IMPORT_PATH]);
  });

  it.each<[string, TokenPurpose, IpcInvokeChannel]>([
    ['restore の token を、import:run に', 'restore', 'import:run'],
    ['backup-save の token を、import:run に', 'backup-save', 'import:run'],
    ['markdown-save の token を、import:run に', 'markdown-save', 'import:run'],
    ['import の token を、backup:restore に', 'import', 'backup:restore'],
    ['backup-save の token を、backup:restore に', 'backup-save', 'backup:restore'],
  ])('用途の違う token：%s 使うと、断られる', async (_name, purpose, channel) => {
    const { registry, call, imported, restored } = setup();
    const token = registry.issue(purpose, IMPORT_PATH);
    const payload =
      channel === 'import:run' ? importRun(token) : { source: { kind: 'token', token } };
    expect(await call(channel, TRUSTED, payload)).toStrictEqual(refusedWith('token: 用途が違う'));
    expect(imported).toHaveLength(0);
    expect(restored).toHaveLength(0);
  });

  it('用途の違う使いかたで断られても、token は消えない：正しい用途で、そのあと 1 回使える', async () => {
    const { registry, call, restored } = setup();
    const token = registry.issue('restore', ZIP_PATH);
    expect(await call('import:run', TRUSTED, importRun(token))).toStrictEqual(
      refusedWith('token: 用途が違う'),
    );
    expect(
      await call('backup:restore', TRUSTED, { source: { kind: 'token', token } }),
    ).toStrictEqual({
      ok: true,
      value: undefined,
    });
    expect(restored).toStrictEqual([ZIP_PATH]);
    expect(
      await call('backup:restore', TRUSTED, { source: { kind: 'token', token } }),
    ).toStrictEqual(refusedWith('token: 発行の記録にない'));
  });

  it.each([
    ['大文字', 'A'.repeat(32)],
    ['31 文字', 'a'.repeat(31)],
    ['33 文字', 'a'.repeat(33)],
    ['16進でない文字', 'g'.repeat(32)],
    ['空文字', ''],
    ['パス', '/etc/passwd'],
    ['改行つき', `${'a'.repeat(32)}\n`],
    ['数', 123],
    ['null', null],
    ['未指定', undefined],
    ['配列', ['a'.repeat(32)]],
  ])(
    '形の違う token（%s）は、検証で止まり、登録簿に届かない：発行ずみの token も消えない',
    async (_name, bad) => {
      const { registry, call, imported } = setup();
      const token = registry.issue('import', IMPORT_PATH);
      const result = await call('import:run', TRUSTED, {
        sources: [{ kind: 'token', token: bad }],
      });
      expect(result).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
      expect(JSON.stringify(result)).toContain('token');
      expect(JSON.stringify(result)).not.toContain('token: 発行の記録にない');
      expect(imported).toHaveLength(0);
      expect(registry.recordCount()).toBe(1);
      expect(await call('import:run', TRUSTED, importRun(token))).toStrictEqual({
        ok: true,
        value: [],
      });
    },
  );

  it('token の代わりに、パスを渡す形（kind が path）は、検証で止まる', async () => {
    const { call, imported } = setup();
    const result = await call('import:run', TRUSTED, {
      sources: [{ kind: 'path', path: '/etc/passwd' }],
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
    expect(imported).toHaveLength(0);
  });

  it('token に、パスを添えても、画面から来たパスは使われない（検証が落とし、処理は、発行したパスだけを見る）', async () => {
    const { registry, call, imported } = setup();
    const token = registry.issue('import', IMPORT_PATH);
    await call('import:run', TRUSTED, {
      sources: [{ kind: 'token', token, path: '/etc/passwd' }],
      path: '/etc/shadow',
    });
    expect(imported).toStrictEqual([IMPORT_PATH]);
  });

  it('空の token の並びは、検証で止まる', async () => {
    const { call, imported } = setup();
    expect(await call('import:run', TRUSTED, { sources: [] })).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION' },
    });
    expect(imported).toHaveLength(0);
  });
});

describe('SEC-07：bookId と、型の違う値', () => {
  it('正しい bookId は、処理に届く', async () => {
    const { call, deletedBooks } = setup();
    expect(await call('library:delete', TRUSTED, { bookId: BOOK_ID })).toStrictEqual({
      ok: true,
      value: undefined,
    });
    expect(deletedBooks).toStrictEqual([BOOK_ID]);
  });

  it.each([
    ['63 文字', 'a'.repeat(63)],
    ['65 文字', 'a'.repeat(65)],
    ['大文字', 'A'.repeat(64)],
    ['相対パス', '../../etc/passwd'],
    ['区切りを含む', `${'a'.repeat(32)}/${'a'.repeat(31)}`],
    ['空文字', ''],
    ['改行つき', `${'a'.repeat(64)}\n`],
    ['数', 1],
    ['null', null],
    ['オブジェクト', { toString: () => BOOK_ID }],
  ])('不正な bookId（%s）は、処理の手前で止まる', async (_name, bookId) => {
    const { call, deletedBooks } = setup();
    expect(await call('library:delete', TRUSTED, { bookId })).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION' },
    });
    expect(deletedBooks).toHaveLength(0);
  });

  it.each([null, undefined, 'x', 1, [], [BOOK_ID], {}])(
    '入力が、オブジェクトでない値（%s）なら、処理の手前で止まる',
    async (payload) => {
      const { call, deletedBooks } = setup();
      expect(await call('library:delete', TRUSTED, payload)).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION' },
      });
      expect(deletedBooks).toHaveLength(0);
    },
  );
});

describe('SEC-07：送信元', () => {
  it('信頼できない送信元からは、有効な token があっても止まり、token は使われない（そのあと、信頼できる送信元からは使える）', async () => {
    const { registry, call, imported } = setup();
    const token = registry.issue('import', IMPORT_PATH);
    const strangers: InvokeEventLike[] = [
      { sender: { id: WINDOW_ID + 1 }, senderFrame: TRUSTED.senderFrame },
      { sender: { id: WINDOW_ID }, senderFrame: { url: 'https://example.com/', parent: null } },
      {
        sender: { id: WINDOW_ID },
        senderFrame: { url: 'app://ui/index.html', parent: TRUSTED.senderFrame },
      },
      { sender: { id: WINDOW_ID }, senderFrame: null },
    ];
    for (const stranger of strangers) {
      expect(await call('import:run', stranger, importRun(token))).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION' },
      });
    }
    expect(imported).toHaveLength(0);
    expect(registry.recordCount()).toBe(1);
    expect(await call('import:run', TRUSTED, importRun(token))).toStrictEqual({
      ok: true,
      value: [],
    });
    expect(imported).toStrictEqual([IMPORT_PATH]);
  });

  it('信頼できない送信元からの、不正な bookId でも、処理には届かない', async () => {
    const { call, deletedBooks } = setup();
    const stranger: InvokeEventLike = { sender: { id: 99 }, senderFrame: null };
    await call('library:delete', stranger, { bookId: BOOK_ID });
    await call('library:delete', stranger, { bookId: 'x' });
    expect(deletedBooks).toHaveLength(0);
  });
});
