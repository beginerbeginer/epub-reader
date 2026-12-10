import { extname } from 'node:path';
import { APP_HOST_BOOK } from '../../shared/constants.ts';
import type { AppRoute } from './request-path.ts';

// app: の応答の Content-Type（詳細設計§7.3 の表）。応答には nosniff を付けるので、ブラウザは、ここで決めた型のまま扱う。

const OCTET_STREAM = 'application/octet-stream';
const EPUB = 'application/epub+zip';

// Map にするのは、`a.constructor` のような拡張子で、オブジェクトの原型の名前を引かないため
const BY_EXTENSION: ReadonlyMap<string, string> = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.map', 'application/json; charset=utf-8'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.ico', 'image/x-icon'],
  ['.svg', 'image/svg+xml'],
  ['.woff2', 'font/woff2'],
  ['.woff', 'font/woff'],
  ['.ttf', 'font/ttf'],
  ['.otf', 'font/otf'],
]);

/** 本は、ファイルの名前によらず EPUB。画面と表紙は、拡張子（大文字小文字を区別しない）で決め、表にないものは octet-stream */
export function contentTypeFor(route: AppRoute, filePath: string): string {
  if (route === APP_HOST_BOOK) return EPUB;
  return BY_EXTENSION.get(extname(filePath).toLowerCase()) ?? OCTET_STREAM;
}
