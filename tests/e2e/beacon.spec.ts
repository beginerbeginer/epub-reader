import { connect, type Socket } from 'node:net';
import { request as httpRequest } from 'node:http';
import { expect, test } from '@playwright/test';
import { startBeacon, withBeacon, type Beacon } from './support/beacon.ts';

// 受け口（support/beacon.ts）の自己検査（足場の試験）。攻撃の試験（sp05-book-isolation.spec.ts）は、「受け口に何も届かない」
// ことを、守れた証拠にする。受け口が、届いたものを数え落とすと、守れていなくても通る。だから、数える側を先に確かめる。
//
// あえてやらなかったこと：
// - 実Electron・実ブラウザを使うこと。ここで確かめるのは、受け口の数え方だけ。Node.js の http・net の客から、同じ要求を出せる。
// - 要求の本文（body）と、ヘッダの記録。攻撃の試験が見るのは、届いたかどうか（メソッドとパス）と、接続の数だけ。

/** 受け口へ、メソッドとパスを指定して要求を出す。応答の状態とヘッダを返す。 */
function send(
  beacon: Beacon,
  method: string,
  path: string,
  body?: string,
): Promise<{
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  /** 応答の本体（バイト列）。 */
  readonly responseBody: Buffer;
}> {
  return new Promise((resolve, reject) => {
    const client = httpRequest(
      `${beacon.origin}${path}`,
      // 接続を使い回さない：1つの要求が、1つの接続になるようにする（接続の数を、予想できるようにするため）
      { method, agent: false, headers: { connection: 'close' } },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => {
          chunks.push(chunk);
        });
        response.once('end', () => {
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            responseBody: Buffer.concat(chunks),
          });
        });
      },
    );
    client.once('error', reject);
    client.end(body);
  });
}

/** `close` が終わるのを待つ最長の時間。止まる場合は、数ミリ秒で終わる。固まったときだけ、ここまで待つ。 */
const CLOSE_LIMIT_MS = 5_000;

/**
 * `promise` が、上限の時間のうちに終わるか。終われば true、終わらなければ false。
 * 固まったときに、試験全体の時間切れ（90秒）を待たず、理由をつけて落とすための上限であり、固定の待ち時間ではない。
 */
async function settlesWithin(promise: Promise<unknown>, limitMs: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      resolve(false);
    }, limitMs);
  });
  try {
    return await Promise.race([promise.then(() => true as const), limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** 要求を出さずに、TCP の接続だけを開く（preconnect の動き）。閉じるまで待つ。 */
function connectOnly(beacon: Beacon): Promise<void> {
  const { port, hostname } = new URL(beacon.origin);
  return new Promise<void>((resolve, reject) => {
    const socket: Socket = connect({ host: hostname, port: Number(port) }, () => {
      socket.end();
    });
    socket.once('close', () => {
      resolve();
    });
    socket.once('error', reject);
  });
}

test.describe('受け口（beacon）の自己検査 @env', () => {
  test('届いた要求を、メソッドとパスで、届いた順に記録する', async () => {
    const beacon = await startBeacon();
    try {
      await send(beacon, 'GET', '/first');
      await send(beacon, 'POST', '/second', 'body');
      await send(beacon, 'PUT', '/third?query=1');

      expect(beacon.requests()).toEqual([
        { method: 'GET', path: '/first' },
        { method: 'POST', path: '/second' },
        { method: 'PUT', path: '/third?query=1' },
      ]);
      expect(beacon.paths()).toEqual(['/first', '/second', '/third?query=1']);
    } finally {
      await beacon.close();
    }
  });

  test('事前の確認（OPTIONS）も、要求として数える。漏れた要求を、見落とさない', async () => {
    const beacon = await startBeacon();
    try {
      const preflight = await send(beacon, 'OPTIONS', '/preflight');

      expect(beacon.requests()).toEqual([{ method: 'OPTIONS', path: '/preflight' }]);
      // 事前の確認が通る応答を返す（通らないと、本番の要求が出ないので、漏れが見えなくなる）
      expect(preflight.status).toBeGreaterThanOrEqual(200);
      expect(preflight.status).toBeLessThan(300);
      expect(preflight.headers['access-control-allow-origin']).toBe('*');
      expect(String(preflight.headers['access-control-allow-methods'])).toContain('POST');
    } finally {
      await beacon.close();
    }
  });

  test('どの要求にも、CORS を許す応答と、小さな画像（GIF）を返す。止まった理由が、CORS の拒否にならない', async () => {
    const beacon = await startBeacon();
    try {
      const response = await send(beacon, 'GET', '/anything.png');

      expect(response.status).toBe(200);
      expect(response.headers['access-control-allow-origin']).toBe('*');
      expect(response.headers['content-type']).toBe('image/gif');
      // 本体も、画像として読めるもの（1×1 の GIF）。空の本体だと、画像の読み込みの成否が、届いたかどうかの目印にならない
      expect(response.responseBody.subarray(0, 6).toString('latin1')).toBe('GIF89a');
      expect(response.responseBody.readUInt16LE(6), '幅').toBe(1);
      expect(response.responseBody.readUInt16LE(8), '高さ').toBe(1);
    } finally {
      await beacon.close();
    }
  });

  test('接続の数を数える。要求を出さない接続（preconnect の動き）も、1つの接続として数える', async () => {
    const beacon = await startBeacon();
    try {
      expect(beacon.connections(), '最初は、0').toBe(0);

      await connectOnly(beacon);
      await expect
        .poll(() => beacon.connections(), { message: '要求なしの接続が、数えられる' })
        .toBe(1);
      expect(beacon.requests(), '要求は、届いていない').toEqual([]);

      await send(beacon, 'GET', '/one');
      await expect
        .poll(() => beacon.connections(), { message: '要求の接続も、数えられる' })
        .toBe(2);
    } finally {
      await beacon.close();
    }
  });

  test('reset は、記録と、接続の数を、0 に戻す', async () => {
    const beacon = await startBeacon();
    try {
      await send(beacon, 'GET', '/before');
      expect(beacon.requests()).toHaveLength(1);
      expect(beacon.connections()).toBe(1);

      beacon.reset();

      expect(beacon.requests()).toEqual([]);
      expect(beacon.paths()).toEqual([]);
      expect(beacon.connections()).toBe(0);
      await send(beacon, 'GET', '/after');
      expect(beacon.paths(), 'リセットのあとも、記録できる').toEqual(['/after']);
    } finally {
      await beacon.close();
    }
  });

  test('requests が返す配列は、写し。書き換えても、受け口の記録は変わらない', async () => {
    const beacon = await startBeacon();
    try {
      await send(beacon, 'GET', '/kept');

      const copy = beacon.requests();
      copy.length = 0;
      beacon.paths().length = 0;

      expect(beacon.paths()).toEqual(['/kept']);
    } finally {
      await beacon.close();
    }
  });

  test('close のあとは、新しい接続を受けない。接続が残っていても、止まる', async () => {
    const beacon = await startBeacon();
    const { port, hostname } = new URL(beacon.origin);
    // 開いたままの接続を残して、止められることを確かめる
    const lingering = connect({ host: hostname, port: Number(port) });
    lingering.on('error', () => {
      // 受け口が接続を切ると、macOS では、接続のリセット（ECONNRESET）が届く（Linux では届かない）。
      // 受け取る先が無いと、試験が、そのエラーで落ちる。この試験が見るのは、止まるかどうかだけ
    });
    await new Promise<void>((resolve) => {
      lingering.once('connect', resolve);
    });

    await beacon.close();

    await expect(
      new Promise<void>((resolve, reject) => {
        const socket = connect({ host: hostname, port: Number(port) });
        socket.once('connect', () => {
          socket.destroy();
          resolve();
        });
        socket.once('error', reject);
      }),
    ).rejects.toThrow();
    lingering.destroy();
  });

  test('close は、要求の途中（本文がまだ届いていない）の接続が残っていても、止まる', async () => {
    const beacon = await startBeacon();
    const { port, hostname } = new URL(beacon.origin);
    // 見出しだけを送って、本文を送らない要求：受け口は、見出しを記録するが、要求は終わらない。
    // 何も送らない接続は、受け口の close が、自分で閉じる。終わっていない要求の接続は、閉じないで待つので、こちらで確かめる。
    const unfinished = connect({ host: hostname, port: Number(port) });
    unfinished.on('error', () => {
      // 受け口が接続を切ると、ECONNRESET が届く。この試験が見るのは、止まるかどうかだけ
    });
    unfinished.write(
      'POST /unfinished HTTP/1.1\r\nHost: beacon.invalid\r\nContent-Length: 100\r\n\r\npartial',
    );
    await expect
      .poll(() => beacon.paths(), {
        message: '要求の見出しが、受け口に届く（要求は、まだ終わっていない）',
      })
      .toContain('/unfinished');

    const stopped = await settlesWithin(beacon.close(), CLOSE_LIMIT_MS);
    unfinished.destroy();

    expect(stopped, '終わっていない要求の接続が残っていても、close は終わる').toBe(true);
  });

  test.describe('withBeacon', () => {
    test('本体の前に、対照（試験のプロセスからの要求が記録されること）を確かめ、記録を空にして渡す', async () => {
      let seen: { requests: unknown; connections: number } | undefined;

      await withBeacon((beacon) => {
        seen = { requests: beacon.requests(), connections: beacon.connections() };
        return Promise.resolve();
      });

      expect(seen).toEqual({ requests: [], connections: 0 });
    });

    test('本体が例外を投げても、受け口を止めて、例外をそのまま渡す', async () => {
      let origin = '';

      await expect(
        withBeacon((beacon) => {
          origin = beacon.origin;
          return Promise.reject(new Error('本体の失敗'));
        }),
      ).rejects.toThrow('本体の失敗');

      const { port, hostname } = new URL(origin);
      await expect(
        new Promise<void>((resolve, reject) => {
          const socket = connect({ host: hostname, port: Number(port) });
          socket.once('connect', () => {
            socket.destroy();
            resolve();
          });
          socket.once('error', reject);
        }),
        '止まったあとは、接続できない',
      ).rejects.toThrow();
    });
  });
});
