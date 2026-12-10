import { createServer, get } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect } from '@playwright/test';

// 外へ出ないことを確かめるための、手元のサーバー（受け口）。攻撃の宛先（F-10 の外部のオリジン）に、これを使う。
// 守れていれば、何も届かない。届いた要求（メソッドとパス）と、受けた TCP 接続の数を、数える。
//
// 数えるものを、要求だけにしなかった。preconnect は、要求を出さず、接続だけを開くので、要求の数だけでは漏れが見えない。
// 接続の数も 0 なら、要求のない漏れも、守れていると言える。事前の確認（OPTIONS）も、要求として数える。
// 本番の要求が出る前の事前の確認が届いたなら、それも漏れ。
//
// あえてやらなかったこと：
// - 要求の本文とヘッダの記録。試験が見るのは、届いたかどうか（メソッドとパス）と、接続の数。
// - 応答に `Connection: close` を付けること。接続を使い回されると、要求の数と接続の数がずれるが、攻撃の試験は、
//   「どちらも 0」を見るので、ずれは問題にならない。付けると、対照（普通のブラウザ）の動きを変えてしまう。
// - 応答を、宛先ごとに変えること。どの宛先にも、CORS を許す応答と、小さな画像を返す。止まった理由が、CORS の拒否や、
//   画像の形式の誤りになると、「受け口まで届いたかどうか」と「止められたかどうか」を、見分けられなくなる。

/** 届いた要求の記録。 */
export interface BeaconRequest {
  readonly method: string;
  /** 要求のパス（クエリを含む）。 */
  readonly path: string;
}

export interface Beacon {
  /** `http://127.0.0.1:<port>` */
  readonly origin: string;
  /** 届いた要求を、届いた順に。事前の確認（OPTIONS）も含む。呼ぶたびに、写しを返す。 */
  requests(): BeaconRequest[];
  /** 届いた要求のパス（メソッドは問わない）。呼ぶたびに、写しを返す。 */
  paths(): string[];
  /** 受けた TCP 接続の数。要求を出さない接続（preconnect）も数える。 */
  connections(): number;
  /** 記録と、接続の数を、0 に戻す。対照の確認のあとに使う。 */
  reset(): void;
  close(): Promise<void>;
}

// 1×1 の GIF。画像の読み込みが「届いたかどうか」を、onload と onerror で見分けるために返す
const TINY_GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

export async function startBeacon(): Promise<Beacon> {
  let requests: BeaconRequest[] = [];
  let connections = 0;
  const server = createServer((request, response) => {
    requests.push({ method: request.method ?? '', path: request.url ?? '' });
    // 本文は読み捨てる（読まないと、接続が、本文の分だけ、塞がる）
    request.resume();
    // CORS で断られたのが、通信が止まった理由にならないように、許可しておく
    response.setHeader('access-control-allow-origin', '*');
    response.setHeader(
      'access-control-allow-methods',
      'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
    );
    response.setHeader('access-control-allow-headers', '*');
    if (request.method === 'OPTIONS') {
      response.statusCode = 204;
      response.end();
      return;
    }
    response.setHeader('content-type', 'image/gif');
    response.end(TINY_GIF);
  });
  server.on('connection', () => {
    connections += 1;
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${String(port)}`,
    requests: () => requests.map((entry) => ({ ...entry })),
    paths: () => requests.map((entry) => entry.path),
    connections: () => connections,
    reset: () => {
      requests = [];
      connections = 0;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}

/** 手元のサーバーに、試験のプロセスから要求を出す。サーバーが動いていて、要求が記録されることの確認（対照）に使う。 */
function requestFromTest(url: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    get(url, (response) => {
      response.resume();
      response.once('end', resolve);
    }).once('error', reject);
  });
}

/**
 * 手元のサーバーを動かして、試験の本体に渡す。試験の終わりに、必ず止める。
 * 対照として、サーバーが要求を記録することも確かめる。そのあとで、記録を空にして、渡す。
 */
export async function withBeacon(body: (beacon: Beacon) => Promise<void>): Promise<void> {
  const beacon = await startBeacon();
  try {
    await requestFromTest(`${beacon.origin}/control`);
    expect(beacon.requests(), '対照：試験のプロセスからの要求は、サーバーに届く').toEqual([
      { method: 'GET', path: '/control' },
    ]);
    beacon.reset();
    await body(beacon);
  } finally {
    await beacon.close();
  }
}
