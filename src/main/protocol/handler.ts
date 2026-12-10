import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { Protocol } from 'electron';
import {
  APP_HOST_BOOK,
  APP_HOST_COVER,
  APP_HOST_UI,
  APP_SCHEME,
  COVER_EXTENSIONS,
} from '../../shared/constants.ts';
import { APP_CSP, CSP_HEADER_NAME } from '../security/csp.ts';
import { contentTypeFor } from './content-type.ts';
import { findFileUnderRoot, type FileLookup } from './file-resolve.ts';
import { parseAppRequestUrl, type AppRoute } from './request-path.ts';

// app: プロトコルのハンドラ（詳細設計§7.3）。要求のURLを判定し（request-path.ts）、ファイルを探し（file-resolve.ts）、応答にする。
// Electron に依存しない部分（createAppRequestHandler）と、Electron に渡す部分（installAppProtocol）に分ける。
// 試験は、前者を直接呼ぶ。

export interface AppProtocolContext {
  /** 有効世代のフォルダ（ReaderData/sets/<世代ID>）。世代が替わる（復元）ので、要求のたびに呼ぶ。使えないときは例外を投げる */
  readonly dataRoot: () => string;
  /** ビルド済みの画面のファイルのフォルダ（絶対パス） */
  readonly appRoot: string;
}

/** ハンドラが読む、要求の部分（Request の一部。試験が、Request を作らずに渡せる） */
export interface AppRequest {
  readonly url: string;
  readonly method: string;
}

const STATUS_TEXT = {
  400: 'Bad Request',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
} as const;
type ErrorStatus = keyof typeof STATUS_TEXT;

/** 成功・失敗を問わず、すべての応答に付けるヘッダ（CSP は、§7.2 の `onHeadersReceived` と、ここの両方で付ける） */
function responseHeaders(contentType: string, contentLength: number): Headers {
  return new Headers({
    'Content-Type': contentType,
    'Content-Length': String(contentLength),
    'X-Content-Type-Options': 'nosniff',
    [CSP_HEADER_NAME]: APP_CSP,
  });
}

/** エラーの応答。本文は、状態の名前だけ（パスも、例外の文面も入れない）。HEAD は、本文なしで、同じヘッダを返す */
function errorResponse(status: ErrorStatus, method: string): Response {
  const text = STATUS_TEXT[status];
  const headers = responseHeaders('text/plain; charset=utf-8', Buffer.byteLength(text));
  if (status === 405) headers.set('Allow', 'GET, HEAD');
  return new Response(method === 'HEAD' ? null : text, { status, headers });
}

async function fileResponse(
  route: AppRoute,
  file: { path: string; size: number },
  method: string,
): Promise<Response> {
  const contentType = contentTypeFor(route, file.path);
  if (method === 'HEAD') {
    return new Response(null, { status: 200, headers: responseHeaders(contentType, file.size) });
  }
  if (route === APP_HOST_UI) {
    // 画面のファイルは、小さく、asar の中にもある。readFile は、asar の中も読める。読んだ長さを、Content-Length にする
    const body = await readFile(file.path);
    return new Response(body, { status: 200, headers: responseHeaders(contentType, body.length) });
  }
  // 本・表紙は、大きいので、ストリームで返す
  return new Response(Readable.toWeb(createReadStream(file.path)), {
    status: 200,
    headers: responseHeaders(contentType, file.size),
  });
}

async function lookupResponse(
  route: AppRoute,
  lookup: FileLookup,
  method: string,
): Promise<Response> {
  switch (lookup.kind) {
    case 'file':
      return fileResponse(route, lookup, method);
    case 'forbidden':
      return errorResponse(403, method);
    case 'not-found':
      return errorResponse(404, method);
  }
}

/** 有効世代のフォルダ。使えない（例外を投げる）ときは null */
function dataRootOrNull(ctx: AppProtocolContext): string | null {
  try {
    return ctx.dataRoot();
  } catch {
    return null;
  }
}

async function respond(ctx: AppProtocolContext, url: string, method: string): Promise<Response> {
  const target = parseAppRequestUrl(url);
  switch (target.kind) {
    case 'bad-request':
      return errorResponse(400, method);
    case 'forbidden':
      return errorResponse(403, method);
    case 'not-found':
      return errorResponse(404, method);
    case 'ui':
      return lookupResponse(
        APP_HOST_UI,
        await findFileUnderRoot(ctx.appRoot, target.segments),
        method,
      );
    case 'book': {
      const root = dataRootOrNull(ctx);
      if (root === null) return errorResponse(503, method);
      return lookupResponse(
        APP_HOST_BOOK,
        await findFileUnderRoot(root, ['books', target.bookId, 'book.epub']),
        method,
      );
    }
    case 'cover': {
      const root = dataRootOrNull(ctx);
      if (root === null) return errorResponse(503, method);
      // 拡張子の順に探して、最初にあるものを返す。リンクが外を指す（403）ものでも、そこで止める
      // （次の拡張子にある、正しい表紙へ、素通りしない）
      for (const extension of COVER_EXTENSIONS) {
        const lookup = await findFileUnderRoot(root, [
          'books',
          target.bookId,
          `cover.${extension}`,
        ]);
        if (lookup.kind !== 'not-found') return lookupResponse(APP_HOST_COVER, lookup, method);
      }
      return errorResponse(404, method);
    }
  }
}

/**
 * app: の要求を応答にする関数を作る。例外は投げない（想定外の失敗は 500 にする）。
 *
 * あえてやらなかったこと：Range 要求（部分取得）への対応。いまの用途（本全体を `fetch` して Blob にする）に要らない。
 * Electron の `net.fetch(file://…)` で返す方法。`net` は Electron の中でしか動かず、MT で試験できない。
 */
export function createAppRequestHandler(
  ctx: AppProtocolContext,
): (request: AppRequest) => Promise<Response> {
  return async ({ url, method }) => {
    if (method !== 'GET' && method !== 'HEAD') return errorResponse(405, method);
    try {
      return await respond(ctx, url, method);
    } catch {
      return errorResponse(500, method);
    }
  };
}

/** 準備完了後に呼ぶ（詳細設計§7.1 の 4）。 */
export function installAppProtocol(
  protocol: Pick<Protocol, 'handle'>,
  ctx: AppProtocolContext,
): void {
  protocol.handle(APP_SCHEME, createAppRequestHandler(ctx));
}
