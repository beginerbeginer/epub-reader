import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { posix } from 'node:path';
import { escapeXml } from '../../fixtures/build/epub.ts';
import type { F10Book } from '../../fixtures/build/f10.ts';
import { readZip } from '../../fixtures/build/readers.ts';

// F-10（スクリプト入り本）の章を、本の外で開くための補助。攻撃の試験が、2種類の「守りのない（または弱い）対照」に使う。
//   ① 普通の http のサーバーから、章を配る（`servePages`）。守りのない普通のブラウザで、攻撃が実際に動き、届くことを確かめる。
//   ② 章を、1つで完結する文書にして、`data:` の URL にする（`dataUrl`）。CSP を持たない文書で、main の遮断だけが働く窓を作る。
//      `data:` の文書は、相対の参照（同梱のスクリプトと CSS）を解けないので、文書の中へ写す。
//
// あえてやらなかったこと：
// - 本を、アプリの経路（app://book → foliate-js）で開く補助。それは、book-host.ts の仕事（本物の経路は、アプリのものを使う）。
// - 章の XHTML を、パーサで組み替えること。同梱のスクリプトと CSS を写す置き換えは、決まった形のタグに当たる正規表現だけにして、
//   当たらなかったとき（F-10 の書き方が変わったとき）は、黙って通さず、例外にする。写し損ねると、対照が弱くなる。
// - ZIP を展開して、ファイルに書き出すこと。メモリの上で足りる大きさで、一時ファイルの後始末が増えるだけ。
// - 圧縮された項目への対応。生成した EPUB は、無圧縮（stored）で書く。圧縮されていたら、例外にする。

/** 章（1〜3）の番号。 */
export type F10Chapter = 1 | 2 | 3;

export interface F10Pages {
  /** 章の文書の、`servePages` のオリジンからの、パス（`/EPUB/text/ch1.xhtml`）。 */
  chapterPath(chapter: F10Chapter): string;
  /** 章の文書を、1つで完結する形にしたもの。同梱のスクリプトと CSS を、文書の中へ写してある。 */
  inlineChapter(chapter: F10Chapter): string;
  /** `inlineChapter` を、`data:` の URL にしたもの。 */
  dataUrl(chapter: F10Chapter): string;
  /** 本の項目（ZIP の名前 → 中身）。 */
  entries: ReadonlyMap<string, Buffer>;
}

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  xhtml: 'application/xhtml+xml',
  js: 'text/javascript',
  css: 'text/css',
};

/** パッケージ文書（EPUB/package.opf）の置き場。章の href は、ここからの相対。 */
const PACKAGE_DIRECTORY = 'EPUB';

/** F-10 の本から、章を取り出す。 */
export function f10Pages(book: F10Book): F10Pages {
  const entries = new Map<string, Buffer>();
  for (const entry of readZip(book.epub).entries) {
    if (entry.central.method !== 0) throw new Error(`圧縮された項目がある：${entry.name}`);
    entries.set(entry.name, Buffer.from(entry.data));
  }

  const entryText = (name: string): string => {
    const found = entries.get(name);
    if (found === undefined) throw new Error(`本に、項目がない：${name}`);
    return found.toString('utf8');
  };
  const chapterName = (chapter: F10Chapter): string => {
    const found = book.expected.chapters[chapter - 1];
    if (found === undefined) throw new RangeError(`章がない：${String(chapter)}`);
    return posix.join(PACKAGE_DIRECTORY, found.href);
  };

  const inlineChapter = (chapter: F10Chapter): string => {
    const name = chapterName(chapter);
    const directory = posix.dirname(name);
    // 章から見た相対の参照を、本の中の項目の名前にする
    const resolve = (reference: string): string => posix.join(directory, reference);
    let document = entryText(name);
    // XHTML の中の文字は、実体参照を戻して読まれる。スクリプトと CSS の中の &・<・> は、書き換えて入れる
    document = document.replace(
      /<script src="([^"]+)"><\/script>/g,
      (_whole, source: string) => `<script>${escapeXml(entryText(resolve(source)))}</script>`,
    );
    document = document.replace(
      /<link rel="stylesheet" type="text\/css" href="([^"]+)"\/>/g,
      (_whole, reference: string) => `<style>${escapeXml(entryText(resolve(reference)))}</style>`,
    );
    if (/<script[^>]*\ssrc=|<link[^>]*rel="stylesheet"/.test(document)) {
      throw new Error(`章 ${String(chapter)} に、写せなかった外部のスクリプトか CSS が残っている`);
    }
    return document;
  };

  return {
    chapterPath: (chapter) => `/${chapterName(chapter)}`,
    inlineChapter,
    dataUrl: (chapter) =>
      `data:application/xhtml+xml;charset=utf-8,${encodeURIComponent(inlineChapter(chapter))}`,
    entries,
  };
}

export interface PageServer {
  /** `http://127.0.0.1:<port>` */
  readonly origin: string;
  close(): Promise<void>;
}

/**
 * 本の項目を、普通の http のサーバーから配る。パスは、`/<項目の名前>`（`/EPUB/text/ch1.xhtml`）。
 * 配るのは、127.0.0.1 の上だけ。`data:` のページは、ループバックの受け口へ要求を出せない
 * （Chromium の Private Network Access が、安全でない文脈から、よりプライベートなアドレスへの要求を止める）ので、
 * 守りのない対照の章は、安全な文脈（http://127.0.0.1）から配る。
 */
export async function servePages(pages: F10Pages): Promise<PageServer> {
  const server = createServer((request, response) => {
    const name = decodeURIComponent((request.url ?? '').split('?')[0] ?? '').replace(/^\//, '');
    const body = pages.entries.get(name);
    if (body === undefined) {
      response.statusCode = 404;
      response.end();
      return;
    }
    const extension = name.slice(name.lastIndexOf('.') + 1);
    response.setHeader('content-type', MEDIA_TYPES[extension] ?? 'application/octet-stream');
    response.end(body);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${String(port)}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}
