import { describe, expect, it } from 'vitest';
import { contentTypeFor } from '../../src/main/protocol/content-type.ts';

// app: の応答の Content-Type（詳細設計§7.3 の表）。
// 応答には X-Content-Type-Options: nosniff を付けるので、ブラウザは、ここで決めた型のまま扱う。
// 型が違うと、スクリプトやスタイルが読まれない（text/plain の .js は、実行されない）。

describe('contentTypeFor', () => {
  it('book は、ファイルの名前によらず、EPUB', () => {
    expect(contentTypeFor('book', '/data/books/x/book.epub')).toBe('application/epub+zip');
    expect(contentTypeFor('book', '/data/books/x/book.bin')).toBe('application/epub+zip');
    expect(contentTypeFor('book', '/data/books/x/book')).toBe('application/epub+zip');
  });

  it.each([
    ['.png', 'image/png'],
    ['.jpg', 'image/jpeg'],
    ['.jpeg', 'image/jpeg'],
    ['.gif', 'image/gif'],
    ['.webp', 'image/webp'],
  ])('cover の %s → %s', (extension, expected) => {
    expect(contentTypeFor('cover', `/data/books/x/cover${extension}`)).toBe(expected);
  });

  it.each([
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
  ])('ui の %s → %s', (extension, expected) => {
    expect(contentTypeFor('ui', `/app/renderer/assets/file${extension}`)).toBe(expected);
  });

  it('拡張子の大文字小文字は区別しない', () => {
    expect(contentTypeFor('ui', '/app/renderer/INDEX.HTML')).toBe('text/html; charset=utf-8');
    expect(contentTypeFor('ui', '/app/renderer/a.JS')).toBe('text/javascript; charset=utf-8');
    expect(contentTypeFor('cover', '/data/books/x/cover.JPG')).toBe('image/jpeg');
  });

  it('表にない拡張子、拡張子のないファイル、ドットで始まるだけの名前は、application/octet-stream', () => {
    expect(contentTypeFor('ui', '/app/renderer/a.unknown')).toBe('application/octet-stream');
    expect(contentTypeFor('ui', '/app/renderer/README')).toBe('application/octet-stream');
    expect(contentTypeFor('ui', '/app/renderer/.js')).toBe('application/octet-stream');
    expect(contentTypeFor('cover', '/data/books/x/cover')).toBe('application/octet-stream');
  });

  it('拡張子は、最後のドットから後ろだけを見る（フォルダ名のドットや、二重の拡張子に惑わされない）', () => {
    expect(contentTypeFor('ui', '/app/render.js/file')).toBe('application/octet-stream');
    expect(contentTypeFor('ui', '/app/renderer/a.js.map')).toBe('application/json; charset=utf-8');
    expect(contentTypeFor('ui', '/app/renderer/a.html.txt')).toBe('application/octet-stream');
  });

  it('表にない名前（prototype の名前）を、拡張子として引いても、表の外の値を返さない', () => {
    expect(contentTypeFor('ui', '/app/renderer/a.constructor')).toBe('application/octet-stream');
    expect(contentTypeFor('ui', '/app/renderer/a.__proto__')).toBe('application/octet-stream');
    expect(contentTypeFor('ui', '/app/renderer/a.toString')).toBe('application/octet-stream');
  });
});
