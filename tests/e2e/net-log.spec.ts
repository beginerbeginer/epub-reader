import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  ALLOWED_SCHEMES,
  externalUrls,
  readFinishedNetLog,
  readRequestedUrls,
  requestedUrls,
  splitKnownDifferences,
  withNetLogFile,
} from './support/net-log.ts';

// net log を読む補助（support/net-log.ts）の自己検査（足場の試験）。アプリ全体の外向きの要求が0件であること
// （sp05-network-egress.spec.ts）は、この補助が、記録された URL を拾い落とさないことが前提になる。拾い落とすと、
// 外へ出ていても、0件で通る。だから、読む側を先に確かめる。
//
// あえてやらなかったこと：
// - 実Electron・実ブラウザを使うこと。ここで確かめるのは、記録（JSON）の読み方だけ。形は、実際の net log から写した。
// - 取り消された要求と、実際に出た要求を見分ける読み方の確認。補助が、その区別をしないので、確かめるものがない。

/** 実際の net log（Chromium 156）の、スペルチェックの辞書の取得の記録を、必要な形だけ写したもの。 */
const DICTIONARY_URL = 'https://redirector.gvt1.com/edgedl/chrome/dict/en-us-10-2.bdic';
const REAL_SHAPED_NET_LOG = {
  constants: { logEventTypes: { REQUEST_ALIVE: 2, URL_REQUEST_START_JOB: 136 } },
  events: [
    { phase: 0, source: { id: 1, type: 0 }, time: '100', type: 45 },
    { phase: 1, source: { id: 7, type: 1 }, time: '200', type: 2, params: { url: DICTIONARY_URL } },
    {
      phase: 1,
      source: { id: 7, type: 1 },
      time: '201',
      type: 136,
      params: { url: DICTIONARY_URL, method: 'GET' },
    },
    { phase: 2, source: { id: 7, type: 1 }, time: '300', type: 2 },
  ],
};

/** 書き終わった net log の最小の例。 */
const COMPLETE_FILE = JSON.stringify({ events: [{ params: { url: DICTIONARY_URL } }] });

test.describe('net log の読み方（support/net-log.ts）の自己検査 @env', () => {
  test.describe('requestedUrls', () => {
    test('実際の形の記録から、要求の URL を、1つだけ拾う（同じ要求の、複数のイベントは、まとめる）', () => {
      expect(requestedUrls(REAL_SHAPED_NET_LOG)).toEqual([DICTIONARY_URL]);
    });

    test('イベントの種類を問わず、`params.url` を持つものを、初めて出た順に拾う', () => {
      const urls = requestedUrls({
        events: [
          { type: 1, params: { url: 'https://b.invalid/' } },
          { type: 2, params: { url: 'https://a.invalid/' } },
          { type: 3, params: { url: 'https://b.invalid/' } },
          { type: 4, params: { url: 'wss://c.invalid/socket' } },
        ],
      });

      expect(urls).toEqual(['https://b.invalid/', 'https://a.invalid/', 'wss://c.invalid/socket']);
    });

    test('URL を持たないイベントと、文字列でない `url` は、拾わない', () => {
      const urls = requestedUrls({
        events: [
          { type: 1 },
          { type: 2, params: {} },
          { type: 3, params: { url: 42 } },
          { type: 4, params: { url: null } },
          { type: 5, params: { host: 'https://host.invalid' } },
        ],
      });

      expect(urls).toEqual([]);
    });

    test('イベントが無い記録は、0件（記録は、読めている）', () => {
      expect(requestedUrls({ events: [] })).toEqual([]);
    });

    test('events の配列が無い・JSON の形でないものは、理由をつけて、例外にする（0件と取り違えない）', () => {
      for (const broken of [{}, { events: 'x' }, null, 'text', 42, []]) {
        expect(() => requestedUrls(broken), JSON.stringify(broken)).toThrow(/net log の形式/);
      }
    });
  });

  test.describe('externalUrls', () => {
    test('アプリが自分の中で使う種類（app:・blob:・data:・devtools:）は、外向きに数えない', () => {
      expect(ALLOWED_SCHEMES).toEqual(['app:', 'blob:', 'data:', 'devtools:']);

      const external = externalUrls([
        'app://ui/index.html',
        'blob:app://ui/6f0c',
        'data:text/plain,x',
        'devtools://devtools/bundled/devtools_app.html',
      ]);

      expect(external).toEqual([]);
    });

    test('ネットワークの種類（http・https・ws・wss・ftp・file）は、外向きとして返す。順は、渡した順', () => {
      const urls = [
        'https://a.invalid/',
        'app://ui/index.html',
        'http://127.0.0.1:1/',
        'wss://b.invalid/',
        'ws://c.invalid/',
        'ftp://d.invalid/',
        'file:///etc/hosts',
      ];

      expect(externalUrls(urls)).toEqual([
        'https://a.invalid/',
        'http://127.0.0.1:1/',
        'wss://b.invalid/',
        'ws://c.invalid/',
        'ftp://d.invalid/',
        'file:///etc/hosts',
      ]);
    });

    test('URL として読めない文字列は、外向きとして返す（見落とさない）', () => {
      expect(externalUrls(['not a url', ''])).toEqual(['not a url', '']);
    });

    test('種類の大文字・小文字は、問わない（URL の種類は、小文字に直して読まれる）', () => {
      expect(externalUrls(['APP://ui/index.html', 'HTTPS://a.invalid/'])).toEqual([
        'HTTPS://a.invalid/',
      ]);
    });
  });

  test.describe('splitKnownDifferences：開発環境（Linux）だけの、既知の外向きの要求を分ける', () => {
    const LINUX_ONLY = 'https://redirector.gvt1.com/edgedl/chrome/dict/en-us-10-2.bdic';

    test('Linux では、スペルチェックの辞書の取得（Chromium が自分で取りに行く）を、既知の差として分ける', () => {
      const result = splitKnownDifferences([LINUX_ONLY, 'https://a.invalid/'], 'linux');

      expect(result).toEqual({ known: [LINUX_ONLY], unexpected: ['https://a.invalid/'] });
    });

    test('Linux 以外（製品の動く macOS など）では、同じ URL も、既知の差にしない', () => {
      for (const platform of ['darwin', 'win32', 'freebsd'] as const) {
        expect(splitKnownDifferences([LINUX_ONLY], platform), platform).toEqual({
          known: [],
          unexpected: [LINUX_ONLY],
        });
      }
    });

    test('辞書の取得に似た、別の URL は、既知の差にしない（宛先・種類・パス・後ろの文字・認証情報の見せかけ）', () => {
      const lookalikes = [
        'https://evil.invalid/edgedl/chrome/dict/en-us-10-2.bdic',
        'http://redirector.gvt1.com/edgedl/chrome/dict/en-us-10-2.bdic',
        'https://redirector.gvt1.com.evil.invalid/edgedl/chrome/dict/en-us-10-2.bdic',
        'https://redirector.gvt1.com@evil.invalid/edgedl/chrome/dict/en-us-10-2.bdic',
        'https://redirector.gvt1.com/edgedl/chrome/other/en-us-10-2.bdic',
        'https://redirector.gvt1.com/edgedl/chrome/dict/en-us-10-2.bdic?x=1',
        'https://redirector.gvt1.com/edgedl/chrome/dict/en-us-10-2.bdic/extra',
        'https://redirector.gvt1.com/edgedl/chrome/dict/en-us-10-2.exe',
        'https://redirector.gvt1.com/edgedl/chrome/dict/.bdic',
        'https://evil.invalid/?next=https://redirector.gvt1.com/edgedl/chrome/dict/en-us-10-2.bdic',
        'xhttps://redirector.gvt1.com/edgedl/chrome/dict/en-us-10-2.bdic',
        'https://redirector.gvt1.com/edgedl/chrome/dict/sub/en-us-10-2.bdic',
        'https://redirector.gvt1.com/edgedl/chrome/dict/../../evil.bdic',
        'https://redirector.gvt1.com/edgedl/chrome/dict/EN-US-10-2.bdic',
        ' https://redirector.gvt1.com/edgedl/chrome/dict/en-us-10-2.bdic',
        'https://redirector.gvt1.com/edgedl/chrome/dict/en-us-10-2.bdic ',
        'https://redirector-gvt1-com/edgedl/chrome/dict/en-us-10-2.bdic',
        'https://redirector.gvt1.com/edgedl/chrome/dict/en-us-10-2-bdic',
      ];

      const result = splitKnownDifferences(lookalikes, 'linux');

      expect(result.known).toEqual([]);
      expect(result.unexpected).toEqual(lookalikes);
    });

    test('他の言語の辞書も、同じ形なら、既知の差にする。分けても、渡した順を保つ', () => {
      const japanese = 'https://redirector.gvt1.com/edgedl/chrome/dict/ja-jp-3-0.bdic';
      const urls = ['https://b.invalid/', LINUX_ONLY, 'https://a.invalid/', japanese];

      expect(splitKnownDifferences(urls, 'linux')).toEqual({
        known: [LINUX_ONLY, japanese],
        unexpected: ['https://b.invalid/', 'https://a.invalid/'],
      });
    });

    test('外向きの要求が無ければ、どちらも空', () => {
      expect(splitKnownDifferences([], 'linux')).toEqual({ known: [], unexpected: [] });
    });
  });

  test('readRequestedUrls：ファイルの net log を読んで、要求の URL を返す', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'reader-netlog-spec-'));
    try {
      const path = join(directory, 'net-log.json');
      await writeFile(path, JSON.stringify(REAL_SHAPED_NET_LOG), 'utf8');

      expect(await readRequestedUrls(path)).toEqual([DICTIONARY_URL]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('readRequestedUrls：途中で切れた記録（JSON として読めない）は、例外にする', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'reader-netlog-spec-'));
    try {
      const path = join(directory, 'net-log.json');
      await writeFile(
        path,
        '{"constants":{},"events":[{"params":{"url":"https://a.invalid/"}},',
        'utf8',
      );

      await expect(readRequestedUrls(path)).rejects.toThrow();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test.describe('readFinishedNetLog：アプリが終わるまで、書き終わらない記録を、待って読む', () => {
    // 記録は、アプリが終了するときに、書き終わる（それまでは、JSON として読めない）。待つ上限は、試験のために短くする。
    const SHORT_WAIT_MS = 300;
    // 渡した上限（SHORT_WAIT_MS）で諦めたことを見る、ゆるい上限。既定の上限（10秒）より、十分に短い。
    const GIVE_UP_BY_MS = 5_000;
    const INCOMPLETE_FILE = '{"constants":{},"events":[{"params":{"url":"https://a.invalid/"}},';
    // 書き終わるまでの間に、読む側が、少なくとも1回は、書きかけを読むように、読み始めてから、少しあとに書き終える。
    // 時間で待つ試験ではない。書き終わる時刻を、読み始めのあとに置くための、段取り。
    const FINISH_AFTER_MS = 150;

    async function inTemporaryDirectory(body: (path: string) => Promise<void>): Promise<void> {
      const directory = await mkdtemp(join(tmpdir(), 'reader-netlog-spec-'));
      try {
        await body(join(directory, 'net-log.json'));
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }

    test('書き終わった記録は、すぐ読んで、URL を返す', async () => {
      await inTemporaryDirectory(async (path) => {
        await writeFile(path, COMPLETE_FILE, 'utf8');

        expect(await readFinishedNetLog(path)).toEqual([DICTIONARY_URL]);
      });
    });

    test('書きかけの記録は、書き終わるまで待って、読む', async () => {
      await inTemporaryDirectory(async (path) => {
        await writeFile(path, INCOMPLETE_FILE, 'utf8');
        setTimeout(() => {
          void writeFile(path, COMPLETE_FILE, 'utf8');
        }, FINISH_AFTER_MS);

        expect(await readFinishedNetLog(path)).toEqual([DICTIONARY_URL]);
      });
    });

    test('上限まで書き終わらない記録は、読めなかった理由をつけて、例外にする。上限は、引数で決まる', async () => {
      await inTemporaryDirectory(async (path) => {
        await writeFile(path, INCOMPLETE_FILE, 'utf8');
        const started = Date.now();

        await expect(readFinishedNetLog(path, SHORT_WAIT_MS)).rejects.toThrow(
          /net log が、書き終わる/,
        );

        // 既定の上限（10秒）まで待たずに、渡した上限で諦める
        expect(Date.now() - started).toBeLessThan(GIVE_UP_BY_MS);
      });
    });

    test('記録のファイルが、できない（アプリが、記録を始めていない）ときも、例外にする', async () => {
      await inTemporaryDirectory(async (path) => {
        await expect(readFinishedNetLog(path, SHORT_WAIT_MS)).rejects.toThrow(
          /net log が、書き終わる/,
        );
      });
    });
  });

  test.describe('withNetLogFile：記録の置き場と、起動の引数', () => {
    test('引数は `--log-net-log=<パス>`。パスは、新しい一時フォルダの中にあり、まだ無い', async () => {
      await withNetLogFile((netLog) => {
        expect(netLog.args).toEqual([`--log-net-log=${netLog.path}`]);
        expect(dirname(netLog.path).startsWith(tmpdir())).toBe(true);
        expect(existsSync(netLog.path)).toBe(false);
        return Promise.resolve();
      });
    });

    test('終わると、一時フォルダを消す（本体が失敗しても、失敗をそのまま返す）', async () => {
      let directory = '';
      await expect(
        withNetLogFile(async (netLog) => {
          directory = dirname(netLog.path);
          await writeFile(netLog.path, COMPLETE_FILE, 'utf8');
          throw new Error('本体の失敗');
        }),
      ).rejects.toThrow('本体の失敗');

      expect(directory).not.toBe('');
      expect(existsSync(directory)).toBe(false);
    });

    test('呼ぶたびに、別の一時フォルダを作る', async () => {
      const paths: string[] = [];
      await withNetLogFile((first) => {
        paths.push(first.path);
        return withNetLogFile((second) => {
          paths.push(second.path);
          return Promise.resolve();
        });
      });

      expect(new Set(paths.map((path) => dirname(path))).size).toBe(2);
    });
  });
});
