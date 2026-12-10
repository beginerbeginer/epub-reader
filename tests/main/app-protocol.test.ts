import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAppRequestHandler, installAppProtocol } from '../../src/main/protocol/handler.ts';
import { APP_CSP } from '../../src/main/security/csp.ts';

// app: プロトコルのハンドラ（詳細設計§7.3）：状態コード、ヘッダ、本体。一時フォルダの下に、画面のファイル（appRoot）と、
// データフォルダ（dataRoot）を実際に作って確かめる（SEC-06 の MT。パスの判定そのものは app-request-path.test.ts、
// リンクの解決は app-file-resolve.test.ts が確かめる。ここでは、それらが、応答に正しくつながっているかを見る）。
//
// あえてやらなかったこと：本物の Electron で、protocol.handle に渡して動かすこと。本物でしか確かめられないこと
// のうち、scheme の権限と CORS、Chromium が解析したあとの URL の扱いは、tests/e2e/sp05-main-security.spec.ts が確かめる。
// ストリームの本体が最後まで届くことは、データフォルダの本を、実Electronで表示する試験（M1-05c）が確かめる。

const ID_A = 'a'.repeat(64);
const ID_B = 'b'.repeat(64);
const ID_C = 'c'.repeat(64);
const ID_D = 'd'.repeat(64);
const ID_E = 'e'.repeat(64);
const ID_F = 'f'.repeat(64);

let base: string;
let appRoot: string;
let dataRoot: string;
let bigBook: Buffer;

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'app-protocol-'));
  appRoot = join(base, 'app');
  dataRoot = join(base, 'data');
  const outside = join(base, 'outside');

  mkdirSync(join(appRoot, 'assets'), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(outside, 'secret.txt'), 'SECRET');

  writeFileSync(join(appRoot, 'index.html'), '<!doctype html><title>reader</title>');
  writeFileSync(join(appRoot, 'assets', 'main.js'), 'export const x = 1;');
  writeFileSync(join(appRoot, 'assets', 'style.css'), 'body{color:var(--color-text)}');
  writeFileSync(join(appRoot, 'assets', 'data.unknown'), 'raw');
  writeFileSync(join(appRoot, 'a b.txt'), 'with space');
  symlinkSync(join('..', 'outside', 'secret.txt'), join(appRoot, 'link-out'));

  // 3 MB：ストリームが、複数のかたまりに分かれても、最後まで同じ内容で届くこと
  bigBook = randomBytes(3 * 1024 * 1024);
  mkdirSync(join(dataRoot, 'books', ID_A), { recursive: true });
  writeFileSync(join(dataRoot, 'books', ID_A, 'book.epub'), bigBook);
  writeFileSync(join(dataRoot, 'books', ID_A, 'cover.png'), 'PNG-A');

  mkdirSync(join(dataRoot, 'books', ID_B), { recursive: true });
  writeFileSync(join(dataRoot, 'books', ID_B, 'book.epub'), 'book-b');
  writeFileSync(join(dataRoot, 'books', ID_B, 'cover.png'), 'PNG-B');
  writeFileSync(join(dataRoot, 'books', ID_B, 'cover.jpg'), 'JPG-B');

  // 表紙だけがある（本はない）
  mkdirSync(join(dataRoot, 'books', ID_C), { recursive: true });
  writeFileSync(join(dataRoot, 'books', ID_C, 'cover.webp'), 'WEBP-C');

  // 外を指す本・表紙
  mkdirSync(join(dataRoot, 'books', ID_D), { recursive: true });
  symlinkSync(
    join('..', '..', '..', 'outside', 'secret.txt'),
    join(dataRoot, 'books', ID_D, 'book.epub'),
  );
  mkdirSync(join(dataRoot, 'books', ID_E), { recursive: true });
  symlinkSync(
    join('..', '..', '..', 'outside', 'secret.txt'),
    join(dataRoot, 'books', ID_E, 'cover.jpg'),
  );
  writeFileSync(join(dataRoot, 'books', ID_E, 'cover.png'), 'PNG-E');

  // 本のフォルダはあるが、中身がない
  mkdirSync(join(dataRoot, 'books', ID_F), { recursive: true });
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

function handler(overrides: { dataRoot?: () => string; appRoot?: string } = {}) {
  return createAppRequestHandler({
    dataRoot: overrides.dataRoot ?? (() => dataRoot),
    appRoot: overrides.appRoot ?? appRoot,
  });
}

async function request(
  url: string,
  method = 'GET',
  overrides: Parameters<typeof handler>[0] = {},
): Promise<Response> {
  return handler(overrides)({ url, method });
}

async function bodyOf(response: Response): Promise<Buffer> {
  return Buffer.from(await response.arrayBuffer());
}

/** 成功・失敗を問わず、すべての応答に付くヘッダ（詳細設計§7.3 の「応答」） */
function expectCommonHeaders(response: Response): void {
  expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
  expect(response.headers.get('Content-Security-Policy')).toBe(APP_CSP);
}

describe('ui（アプリの画面のファイル）', () => {
  it('ファイルを返す：200、Content-Type、Content-Length、nosniff、CSP', async () => {
    const response = await request('app://ui/index.html');

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(response.headers.get('Content-Length')).toBe(
      String('<!doctype html><title>reader</title>'.length),
    );
    expectCommonHeaders(response);
    expect((await bodyOf(response)).toString()).toBe('<!doctype html><title>reader</title>');
  });

  it.each([
    ['app://ui/assets/main.js', 'text/javascript; charset=utf-8', 'export const x = 1;'],
    ['app://ui/assets/style.css', 'text/css; charset=utf-8', 'body{color:var(--color-text)}'],
    ['app://ui/assets/data.unknown', 'application/octet-stream', 'raw'],
  ])('%s の Content-Type は %s', async (url, contentType, body) => {
    const response = await request(url);

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe(contentType);
    expect((await bodyOf(response)).toString()).toBe(body);
  });

  it('クエリ文字列とフラグメントは見ない。エンコードした名前は、デコードして探す', async () => {
    expect((await request('app://ui/index.html?v=1#top')).status).toBe(200);
    const spaced = await request('app://ui/a%20b.txt');
    expect(spaced.status).toBe(200);
    expect((await bodyOf(spaced)).toString()).toBe('with space');
  });

  it('HEAD は、本文なしで、GET と同じヘッダを返す', async () => {
    const get = await request('app://ui/assets/main.js');
    const head = await request('app://ui/assets/main.js', 'HEAD');

    expect(head.status).toBe(200);
    expect(head.headers.get('Content-Type')).toBe(get.headers.get('Content-Type'));
    expect(head.headers.get('Content-Length')).toBe(get.headers.get('Content-Length'));
    expectCommonHeaders(head);
    expect((await bodyOf(head)).length).toBe(0);
  });

  it('dataRoot は、画面のファイルの要求では呼ばない（データフォルダが使えなくても、画面は出る）', async () => {
    const throwing = vi.fn(() => {
      throw new Error('data folder is not ready');
    });

    const response = await request('app://ui/index.html', 'GET', { dataRoot: throwing });

    expect(response.status).toBe(200);
    expect(throwing).not.toHaveBeenCalled();
  });
});

describe('book（本）', () => {
  it('本を返す：200、application/epub+zip、Content-Length、中身が最後まで同じ（3 MB）', async () => {
    const response = await request(`app://book/${ID_A}`);

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/epub+zip');
    expect(response.headers.get('Content-Length')).toBe(String(bigBook.length));
    expectCommonHeaders(response);
    expect(Buffer.compare(await bodyOf(response), bigBook)).toBe(0);
  });

  it('HEAD は、本文なしで、同じヘッダを返す', async () => {
    const head = await request(`app://book/${ID_A}`, 'HEAD');

    expect(head.status).toBe(200);
    expect(head.headers.get('Content-Type')).toBe('application/epub+zip');
    expect(head.headers.get('Content-Length')).toBe(String(bigBook.length));
    expectCommonHeaders(head);
    expect((await bodyOf(head)).length).toBe(0);
  });

  it('本がない（本のフォルダごとない、フォルダだけがある、表紙しかない）は 404', async () => {
    expect((await request(`app://book/${'9'.repeat(64)}`)).status).toBe(404);
    expect((await request(`app://book/${ID_F}`)).status).toBe(404);
    expect((await request(`app://book/${ID_C}`)).status).toBe(404);
  });

  it('bookId の規則に合わなければ 400（ファイルを探しにいかない）', async () => {
    const dataRootSpy = vi.fn(() => dataRoot);

    expect(
      (await request('app://book/not-a-book-id', 'GET', { dataRoot: dataRootSpy })).status,
    ).toBe(400);
    expect(
      (await request(`app://book/${ID_A.toUpperCase()}`, 'GET', { dataRoot: dataRootSpy })).status,
    ).toBe(400);
    expect(dataRootSpy).not.toHaveBeenCalled();
  });

  it('外のファイルへのリンクは 403', async () => {
    const response = await request(`app://book/${ID_D}`);

    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain('SECRET');
  });

  it('要求のたびに dataRoot を呼ぶ（世代が替わったら、新しいフォルダから読む）', async () => {
    const other = join(base, 'data-generation-2');
    mkdirSync(join(other, 'books', ID_A), { recursive: true });
    writeFileSync(join(other, 'books', ID_A, 'book.epub'), 'second-generation');
    let current = dataRoot;
    const dataRootFn = vi.fn(() => current);

    const first = await request(`app://book/${ID_A}`, 'HEAD', { dataRoot: dataRootFn });
    current = other;
    const second = await request(`app://book/${ID_A}`, 'GET', { dataRoot: dataRootFn });

    expect(first.headers.get('Content-Length')).toBe(String(bigBook.length));
    expect((await bodyOf(second)).toString()).toBe('second-generation');
    expect(dataRootFn).toHaveBeenCalledTimes(2);
  });
});

describe('cover（表紙）', () => {
  it('表紙を返す：200、Content-Type（拡張子による）', async () => {
    const response = await request(`app://cover/${ID_A}`);

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('image/png');
    expect(response.headers.get('Content-Length')).toBe('5');
    expectCommonHeaders(response);
    expect((await bodyOf(response)).toString()).toBe('PNG-A');
  });

  it('拡張子は、jpg、jpeg、png、gif、webp の順に探して、最初にあるものを返す', async () => {
    const both = await request(`app://cover/${ID_B}`);
    expect(both.headers.get('Content-Type')).toBe('image/jpeg');
    expect((await bodyOf(both)).toString()).toBe('JPG-B');

    const webp = await request(`app://cover/${ID_C}`);
    expect(webp.headers.get('Content-Type')).toBe('image/webp');
    expect((await bodyOf(webp)).toString()).toBe('WEBP-C');
  });

  it('jpeg・gif も探す（順は、COVER_EXTENSIONS のとおり）', async () => {
    const id = '1'.repeat(64);
    mkdirSync(join(dataRoot, 'books', id), { recursive: true });
    writeFileSync(join(dataRoot, 'books', id, 'cover.gif'), 'GIF');
    expect((await request(`app://cover/${id}`)).headers.get('Content-Type')).toBe('image/gif');
    writeFileSync(join(dataRoot, 'books', id, 'cover.jpeg'), 'JPEG');
    const jpeg = await request(`app://cover/${id}`);
    expect(jpeg.headers.get('Content-Type')).toBe('image/jpeg');
    expect((await bodyOf(jpeg)).toString()).toBe('JPEG');
  });

  it('HEAD は、本文なしで、同じヘッダを返す', async () => {
    const head = await request(`app://cover/${ID_A}`, 'HEAD');

    expect(head.status).toBe(200);
    expect(head.headers.get('Content-Type')).toBe('image/png');
    expect(head.headers.get('Content-Length')).toBe('5');
    expect((await bodyOf(head)).length).toBe(0);
  });

  it('表紙がない（本のフォルダはある、本のフォルダもない）は 404', async () => {
    expect((await request(`app://cover/${ID_F}`)).status).toBe(404);
    expect((await request(`app://cover/${'9'.repeat(64)}`)).status).toBe(404);
  });

  it('表紙のリンクが外を指すときは 403（次の拡張子にある、正しい表紙へ、素通りしない）', async () => {
    const response = await request(`app://cover/${ID_E}`);

    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain('SECRET');
  });

  it('bookId の規則に合わなければ 400', async () => {
    expect((await request('app://cover/x')).status).toBe(400);
    expect((await request(`app://cover/${ID_A}/extra`)).status).toBe(400);
  });
});

describe('エラーの応答', () => {
  it.each([
    ['ない', 'app://ui/no-such-file.js', 404, 'Not Found'],
    ['フォルダ', 'app://ui/assets', 404, 'Not Found'],
    ['ルート自身', 'app://ui/', 404, 'Not Found'],
    ['知らないホスト', 'app://other/x', 404, 'Not Found'],
    ['ホストにポートがつく', 'app://ui:8080/index.html', 404, 'Not Found'],
    ['空の区切り（絶対パスの形）', 'app://ui//etc/passwd', 400, 'Bad Request'],
    ['NUL', 'app://ui/a%00b', 400, 'Bad Request'],
    ['デコードできない', 'app://ui/%', 400, 'Bad Request'],
    ['円記号', 'app://ui/..%5C..%5Csecret', 400, 'Bad Request'],
    ['エンコードした `..`', 'app://ui/%2e%2e%2f%2e%2e%2fsecret', 403, 'Forbidden'],
    ['斜線をエンコードした `..`', 'app://ui/..%2foutside%2fsecret.txt', 403, 'Forbidden'],
    ['外のファイルへのリンク', 'app://ui/link-out', 403, 'Forbidden'],
    ['URL として解析できない', 'not a url', 400, 'Bad Request'],
    ['空', '', 400, 'Bad Request'],
  ])('%s → %i', async (_label, url, status, text) => {
    const response = await request(url);

    expect(response.status).toBe(status);
    expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
    expectCommonHeaders(response);
    // Allow は、405 の応答にだけ付く（ほかの失敗に付けると、許すメソッドの案内として、意味が変わる）
    expect(response.headers.get('Allow')).toBeNull();
    // 応答の本文は、状態の名前だけ。パスも、例外の文面も入れない
    const body = await response.text();
    expect(body).toBe(text);
    expect(response.headers.get('Content-Length')).toBe(String(Buffer.byteLength(body)));
  });

  it('HEAD のエラーは、本文なし（ヘッダは同じ）', async () => {
    const response = await request('app://ui/no-such-file.js', 'HEAD');

    expect(response.status).toBe(404);
    expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
    expectCommonHeaders(response);
    expect((await bodyOf(response)).length).toBe(0);
  });

  it.each(['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'])(
    '%s は 405。Allow: GET, HEAD（要求のURLが正しくても、ファイルを探さない）',
    async (method) => {
      const response = await request('app://ui/index.html', method);

      expect(response.status).toBe(405);
      expect(response.headers.get('Allow')).toBe('GET, HEAD');
      expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
      expectCommonHeaders(response);
      expect(await response.text()).toBe('Method Not Allowed');
    },
  );

  it('メソッドの判定は、URL の判定より先（不正なURLでも、POST は 405）', async () => {
    expect((await request('not a url', 'POST')).status).toBe(405);
  });

  it('データフォルダが使えない（dataRoot が例外を投げる）ときは 503。本・表紙だけ', async () => {
    const throwing = () => {
      throw new Error(`cannot open ${base}`);
    };

    for (const url of [`app://book/${ID_A}`, `app://cover/${ID_A}`]) {
      const response = await request(url, 'GET', { dataRoot: throwing });

      expect(response.status).toBe(503);
      expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
      expectCommonHeaders(response);
      expect(response.headers.get('Allow')).toBeNull();
      expect(await response.text()).toBe('Service Unavailable');
    }
  });

  it('想定外の失敗（ルートが相対パス）は 500。本文に、パスも例外の文面も入れない', async () => {
    const appResponse = await request('app://ui/index.html', 'GET', { appRoot: 'relative/app' });
    const dataResponse = await request(`app://book/${ID_A}`, 'GET', {
      dataRoot: () => 'relative/data',
    });

    for (const response of [appResponse, dataResponse]) {
      expect(response.status).toBe(500);
      expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
      expectCommonHeaders(response);
      expect(response.headers.get('Allow')).toBeNull();
      expect(await response.text()).toBe('Internal Server Error');
    }
  });

  it('どんな入力でも、例外を投げずに、応答を返す', async () => {
    for (const url of [
      '',
      '\0',
      'app://ui/\u0000',
      'app://ui/%E0%A4%A',
      'app://' + 'x'.repeat(10_000),
    ]) {
      const response = await request(url);
      expect(response.status).toBeGreaterThanOrEqual(400);
    }
  });
});

describe('installAppProtocol', () => {
  it('scheme app に、ハンドラを1つ登録する。登録したものは、createAppRequestHandler と同じように動く', async () => {
    const handle = vi.fn();

    installAppProtocol({ handle }, { dataRoot: () => dataRoot, appRoot });

    expect(handle).toHaveBeenCalledTimes(1);
    const [scheme, registered] = handle.mock.calls[0] as [
      string,
      (request: Request) => Promise<Response>,
    ];
    expect(scheme).toBe('app');
    const response = await registered(new Request('app://ui/index.html'));
    expect(response.status).toBe(200);
    expect(
      (await registered(new Request('app://ui/index.html', { method: 'POST', body: 'x' }))).status,
    ).toBe(405);
  });
});
