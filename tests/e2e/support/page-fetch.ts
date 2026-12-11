import type { ReaderApp } from './reader-app.ts';

// 画面（renderer）の世界から URL を `fetch` して、応答の状態・種類・大きさと、本文の SHA-256 を返す補助。
// `app://book/<id>` が、取り込んだ本のバイト列を、そのまま返すことを見るのに使う（取り込み、起動時のデータフォルダの試験）。
//
// あえてやらなかったこと：応答の本文（バイト列）を、試験の側へ返すこと。200 MB 級の本を、Playwright の評価の結果として
// 運ぶと重い。画面の中で SHA-256 にして、長さと一緒に返せば、元のバイト列との一致を、試験の側で比べられる。

/** 画面の世界の `fetch` と `crypto`。このフォルダの型検査は DOM を持たない。 */
interface PageGlobals {
  fetch(url: string): Promise<{
    readonly status: number;
    readonly headers: { get(name: string): string | null };
    arrayBuffer(): Promise<ArrayBuffer>;
  }>;
  readonly crypto: {
    readonly subtle: { digest(algorithm: string, data: ArrayBuffer): Promise<ArrayBuffer> };
  };
}

export interface Fetched {
  readonly status: number;
  readonly contentType: string | null;
  readonly length: number;
  readonly sha256: string;
}

/** 画面から `url` を fetch して、応答の状態・種類・大きさと、本文の SHA-256 を返す。 */
export function fetchFromPage(reader: ReaderApp, url: string): Promise<Fetched> {
  return reader.window.evaluate(async (target) => {
    const page = globalThis as unknown as PageGlobals;
    const response = await page.fetch(target);
    const bytes = await response.arrayBuffer();
    const digest = new Uint8Array(await page.crypto.subtle.digest('SHA-256', bytes));
    return {
      status: response.status,
      contentType: response.headers.get('content-type'),
      length: bytes.byteLength,
      sha256: Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join(''),
    };
  }, url);
}
