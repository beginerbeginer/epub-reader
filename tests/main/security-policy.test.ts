import { describe, expect, it } from 'vitest';
import {
  isAllowedNavigation,
  isAllowedRequestUrl,
  parseExternalUrl,
  resolveDevServerOrigin,
} from '../../src/main/security/policy.ts';
import {
  APP_UI_ENTRY_URL,
  DEV_SERVER_URL_ENV,
  EXTERNAL_URL_MAX_LENGTH,
} from '../../src/shared/constants.ts';

// main のセキュリティ設定（詳細設計§7.2）の、判定の部分。Electron を使わず、URL を渡して答えを見る。
// 実際に、通信が止まること・遷移が止まることは、実Electronの試験（M1-05c・M1-05d）が確かめる。
//
// あえてやらなかったこと：
// - 実在しそうなホスト名の網羅。止めるのは「許可の一覧にないもの」で、悪いホストの一覧ではない。
//   許可するものを細かく確かめ、許可しないものは、種類（スキーム、前方一致の抜け道、解析できない形）ごとに確かめる。

const BOOK_ID = 'a'.repeat(64);
const DEV = 'http://localhost:5173';

describe('isAllowedRequestUrl：通信の遮断（許可するのは app:・data:・devtools:・自アプリの blob:。開発時だけ開発サーバー）', () => {
  it.each([
    'app://ui/index.html',
    'app://ui/assets/index-abc123.js',
    `app://book/${BOOK_ID}`,
    `app://cover/${BOOK_ID}`,
    'app://other/anything',
    // ホストのない app: も通す。守るのは、ハンドラ（ホストが3つでなければ 404）で、遮断を二重にしても、守れるものが増えない
    'app:',
    'app:///x',
    'APP://ui/index.html',
    'data:image/png;base64,iVBORw0KGgo=',
    'data:text/plain,hello',
    'devtools://devtools/bundled/devtools_app.html',
    'blob:app://ui/6f1f7a53-4a52-4a5c-9d52-0d3b5d4b8c11',
  ])('許可する：%s', (url) => {
    expect(isAllowedRequestUrl(url, null)).toBe(true);
  });

  it.each([
    'https://example.com/',
    'http://example.com/',
    'http://127.0.0.1:8080/',
    'http://localhost:5173/',
    'ws://example.com/socket',
    'wss://example.com/socket',
    'ftp://example.com/file',
    'file:///etc/passwd',
    'file:///Users/me/Library/Application%20Support/reader/ReaderData/sets/x/library.json',
    'chrome-extension://abcdefghijklmnop/page.html',
    'chrome://gpu',
    'about:blank',
    'javascript:alert(1)',
    'mailto:someone@example.com',
    'view-source:app://ui/index.html',
    'filesystem:app://ui/temporary/file.txt',
  ])('許可しない：%s', (url) => {
    expect(isAllowedRequestUrl(url, null)).toBe(false);
  });

  it.each(['', ' ', 'not a url', 'http://', '://example.com', '//example.com/x', '/relative/path'])(
    '解析できないURLは、取り消す（許可しない）：%j',
    (url) => {
      expect(isAllowedRequestUrl(url, null)).toBe(false);
      expect(isAllowedRequestUrl(url, DEV)).toBe(false);
    },
  );

  describe('blob:（埋め込まれたURLが、自アプリのものだけ許可する）', () => {
    it.each([
      'blob:https://example.com/6f1f7a53-4a52-4a5c-9d52-0d3b5d4b8c11',
      'blob:http://localhost:5173/6f1f7a53-4a52-4a5c-9d52-0d3b5d4b8c11',
      'blob:null/6f1f7a53-4a52-4a5c-9d52-0d3b5d4b8c11',
      'blob:app://other/6f1f7a53-4a52-4a5c-9d52-0d3b5d4b8c11',
      'blob:app://ui@example.com/6f1f7a53-4a52-4a5c-9d52-0d3b5d4b8c11',
      'blob:app://ui.example.com/6f1f7a53-4a52-4a5c-9d52-0d3b5d4b8c11',
      'blob:app://ui:8080/6f1f7a53-4a52-4a5c-9d52-0d3b5d4b8c11',
      'blob:file:///etc/passwd',
      'blob:',
      'blob:not-a-url',
    ])('許可しない：%s', (url) => {
      expect(isAllowedRequestUrl(url, null)).toBe(false);
    });

    it('開発時は、開発サーバーのオリジンの blob: も許可する。ほかのオリジンの blob: は、開発時でも許可しない', () => {
      expect(isAllowedRequestUrl('blob:http://localhost:5173/6f1f7a53', DEV)).toBe(true);
      expect(isAllowedRequestUrl('blob:http://localhost:5174/6f1f7a53', DEV)).toBe(false);
      expect(isAllowedRequestUrl('blob:http://localhost:5173/6f1f7a53', null)).toBe(false);
    });
  });

  describe('開発サーバー（devServerOrigin が null でないときだけ）', () => {
    it.each([
      'http://localhost:5173/',
      'http://localhost:5173',
      'http://localhost:5173/src/main.tsx',
      'http://localhost:5173/@vite/client',
      'http://localhost:5173/?x=1#y',
      'ws://localhost:5173/',
      'ws://localhost:5173/?token=abc',
    ])('許可する：%s', (url) => {
      expect(isAllowedRequestUrl(url, DEV)).toBe(true);
    });

    it.each([
      // ポートの違い（前方一致で通ってしまう形を含む）
      'http://localhost:5174/',
      'http://localhost:51730/',
      'http://localhost:517/',
      'http://localhost/',
      'ws://localhost:5174/',
      // ホスト名の違い（前方一致・後方一致で通ってしまう形を含む）
      'http://localhost.example.com:5173/',
      'http://evil-localhost:5173/',
      'http://localhost:5173@example.com/',
      'http://user:password@localhost:5173/',
      'ws://user@localhost:5173/',
      'http://example.com/?http://localhost:5173/',
      'http://example.com/http://localhost:5173/',
      'http://127.0.0.1:5173/',
      // スキームの違い（http の開発サーバーに、https・wss で届く形）
      'https://localhost:5173/',
      'wss://localhost:5173/',
      'ftp://localhost:5173/',
      'file://localhost:5173/etc/passwd',
    ])('許可しない：%s', (url) => {
      expect(isAllowedRequestUrl(url, DEV)).toBe(false);
    });

    it('開発サーバーが https のときは、wss: は許可し、ws: は許可しない', () => {
      const secure = 'https://localhost:5173';
      expect(isAllowedRequestUrl('https://localhost:5173/', secure)).toBe(true);
      expect(isAllowedRequestUrl('wss://localhost:5173/', secure)).toBe(true);
      expect(isAllowedRequestUrl('ws://localhost:5173/', secure)).toBe(false);
      expect(isAllowedRequestUrl('http://localhost:5173/', secure)).toBe(false);
    });

    it('既定のポートは、書いても省いても同じオリジンとして扱う', () => {
      expect(isAllowedRequestUrl('http://localhost:80/x', 'http://localhost')).toBe(true);
      expect(isAllowedRequestUrl('http://localhost/x', 'http://localhost')).toBe(true);
      expect(isAllowedRequestUrl('ws://localhost/x', 'http://localhost')).toBe(true);
      expect(isAllowedRequestUrl('https://localhost:443/x', 'https://localhost')).toBe(true);
      expect(isAllowedRequestUrl('wss://localhost/x', 'https://localhost')).toBe(true);
      expect(isAllowedRequestUrl('http://localhost:8080/x', 'http://localhost')).toBe(false);
    });

    it.each([
      'not a url',
      '',
      'file:///',
      'app://ui',
      'ws://localhost:5173',
      'ftp://localhost:5173',
      'data:,',
    ])(
      '開発サーバーのオリジンが、http・https のURLでない（%j）ときは、開発サーバーなしとして扱い、何も通さない',
      (devServerOrigin) => {
        for (const url of [
          'file:///etc/passwd',
          'http://localhost:5173/',
          'ws://localhost:5173/',
          'https://example.com/',
        ]) {
          expect(isAllowedRequestUrl(url, devServerOrigin), url).toBe(false);
          expect(isAllowedNavigation(url, true, devServerOrigin), url).toBe(false);
        }
        expect(isAllowedRequestUrl('app://ui/index.html', devServerOrigin)).toBe(true);
      },
    );

    it('開発サーバーを許しても、app: などの許可は変わらない', () => {
      expect(isAllowedRequestUrl('app://ui/index.html', DEV)).toBe(true);
      expect(isAllowedRequestUrl('https://example.com/', DEV)).toBe(false);
      expect(isAllowedRequestUrl('file:///etc/passwd', DEV)).toBe(false);
    });
  });
});

describe('ウインドウが最初に開く URL（APP_UI_ENTRY_URL）', () => {
  it('通信も、遷移（メインフレーム）も、許す。開発サーバーの有無に関わらない', () => {
    for (const devServer of [null, DEV]) {
      expect(isAllowedRequestUrl(APP_UI_ENTRY_URL, devServer)).toBe(true);
      expect(isAllowedNavigation(APP_UI_ENTRY_URL, true, devServer)).toBe(true);
    }
  });
});

describe('isAllowedNavigation：遷移（自アプリだけ。比較は、解析した URL の部品で行い、前方一致で比べない）', () => {
  describe('最上位のフレーム', () => {
    it.each([
      'app://ui/index.html',
      'app://ui/',
      'app://ui',
      'app://ui/index.html?x=1',
      'app://ui/index.html#top',
      'app://ui/assets/other.html',
    ])('許可する：%s', (url) => {
      expect(isAllowedNavigation(url, true, null)).toBe(true);
    });

    it.each([
      // 前方一致・後方一致で通ってしまう形
      'app://ui.example.com/',
      'app://ui@example.com/',
      'app://ui:evil@example.com/',
      'app://uievil/',
      'app://evilui/',
      'app://xui/',
      'app://ui:8080/',
      'app://user:password@ui/',
      'app://user@ui/',
      'app://ui.evil/index.html',
      'app://example.com/ui/',
      'app://example.com/?app://ui/',
      // 自アプリの、UI 以外の経路（文書として開く場所ではない）
      `app://book/${BOOK_ID}`,
      `app://cover/${BOOK_ID}`,
      'app://other/',
      // 外
      'https://example.com/',
      'http://localhost:5173/',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'blob:app://ui/6f1f7a53-4a52-4a5c-9d52-0d3b5d4b8c11',
      'about:blank',
      'about:srcdoc',
      'chrome://gpu',
      'view-source:app://ui/index.html',
      // 大文字のホスト名。Chromium は標準スキームのホスト名を小文字にして渡すので、起きない。起きたら、止める側に倒す
      'app://UI/index.html',
    ])('許可しない：%s', (url) => {
      expect(isAllowedNavigation(url, true, null)).toBe(false);
    });

    it.each(['', 'not a url', 'app:', '://ui/', '/index.html', 'index.html'])(
      '解析できないURLは、止める：%j',
      (url) => {
        expect(isAllowedNavigation(url, true, null)).toBe(false);
        expect(isAllowedNavigation(url, false, null)).toBe(false);
      },
    );

    it('開発時だけ、開発サーバーのオリジンへ遷移できる（前方一致の抜け道は、通らない）', () => {
      expect(isAllowedNavigation('http://localhost:5173/', true, DEV)).toBe(true);
      expect(isAllowedNavigation('http://localhost:5173/index.html?x=1', true, DEV)).toBe(true);
      expect(isAllowedNavigation('http://localhost:5173/', true, null)).toBe(false);
      for (const url of [
        'http://localhost:51730/',
        'http://localhost:5173.example.com/',
        'http://localhost:5173@example.com/',
        'https://localhost:5173/',
        'http://example.com/?http://localhost:5173/',
        // WebSocket は、ページとして開く場所ではない
        'ws://localhost:5173/',
      ]) {
        expect(isAllowedNavigation(url, true, DEV), url).toBe(false);
      }
      expect(isAllowedNavigation('app://ui/index.html', true, DEV)).toBe(true);
    });
  });

  describe('サブフレーム（本文の読み込みに使う blob:app://ui/…、about:blank、about:srcdoc も許可する）', () => {
    it.each([
      'app://ui/index.html',
      'blob:app://ui/6f1f7a53-4a52-4a5c-9d52-0d3b5d4b8c11',
      'about:blank',
      'about:srcdoc',
    ])('許可する：%s', (url) => {
      expect(isAllowedNavigation(url, false, null)).toBe(true);
    });

    it.each([
      `app://book/${BOOK_ID}`,
      'app://ui.example.com/',
      'app://ui@example.com/',
      'https://example.com/',
      'file:///etc/passwd',
      'data:text/html,<script>alert(1)</script>',
      'javascript:alert(1)',
      'about:blank#x',
      'about:invalid',
      'about:blank?x=1',
      'blob:https://example.com/6f1f7a53-4a52-4a5c-9d52-0d3b5d4b8c11',
      'blob:app://ui.example.com/6f1f7a53-4a52-4a5c-9d52-0d3b5d4b8c11',
      'blob:app://ui@example.com/6f1f7a53-4a52-4a5c-9d52-0d3b5d4b8c11',
      'blob:null/6f1f7a53-4a52-4a5c-9d52-0d3b5d4b8c11',
      'blob:',
    ])('許可しない：%s', (url) => {
      expect(isAllowedNavigation(url, false, null)).toBe(false);
    });

    it('開発時は、開発サーバーの blob: も許可する。開発サーバーでなければ、許可しない', () => {
      expect(isAllowedNavigation('blob:http://localhost:5173/6f1f7a53', false, DEV)).toBe(true);
      expect(isAllowedNavigation('blob:http://localhost:5173/6f1f7a53', false, null)).toBe(false);
      expect(isAllowedNavigation('blob:http://localhost:51730/6f1f7a53', false, DEV)).toBe(false);
      expect(isAllowedNavigation('http://localhost:5173/', false, DEV)).toBe(true);
    });
  });
});

describe('parseExternalUrl：外部リンク（http・https で、長さが上限以内のものだけ。渡すのは、解析したあとの href）', () => {
  it('http・https のURLは、解析したあとの href を返す', () => {
    expect(parseExternalUrl('https://example.com/a/b?c=d#e')).toBe('https://example.com/a/b?c=d#e');
    expect(parseExternalUrl('http://example.com/')).toBe('http://example.com/');
  });

  it('href は正規の形になる：パスの省略、スキーム・ホストの大文字、改行・タブ、前後の空白', () => {
    expect(parseExternalUrl('http://example.com')).toBe('http://example.com/');
    expect(parseExternalUrl('HTTPS://EXAMPLE.COM/Path')).toBe('https://example.com/Path');
    expect(parseExternalUrl('https://exa\nmple.com/\tpath')).toBe('https://example.com/path');
    expect(parseExternalUrl('  https://example.com/  ')).toBe('https://example.com/');
    expect(parseExternalUrl('https://example.com/a b')).toBe('https://example.com/a%20b');
    // 斜線が余分でも、解析した結果が、ホストを持つ。渡すのは、その href（何が開かれるかが、渡す文字列と一致する）
    expect(parseExternalUrl('https:///example.com/x')).toBe('https://example.com/x');
  });

  it.each([
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    ' javascript:alert(1)',
    'file:///etc/passwd',
    'mailto:someone@example.com',
    'tel:+81312345678',
    'ftp://example.com/file',
    'ws://example.com/',
    'wss://example.com/',
    'data:text/html,<script>alert(1)</script>',
    'blob:https://example.com/6f1f7a53',
    'about:blank',
    'app://ui/index.html',
    'app://book/aaaaaaaa',
    'chrome://gpu',
    'x-apple.systempreferences:com.apple.preference.security',
    'vscode://file/etc/passwd',
  ])('http・https 以外は null：%s', (value) => {
    expect(parseExternalUrl(value)).toBeNull();
  });

  it.each([
    '',
    ' ',
    'example.com',
    'www.example.com/path',
    '/relative/path',
    '//example.com/',
    'http://',
    'https://',
    'http://exa mple.com/',
    'http://[::1',
  ])('解析できない、または、ホストのないものは null：%j', (value) => {
    expect(parseExternalUrl(value)).toBeNull();
  });

  it.each([
    undefined,
    null,
    0,
    1,
    true,
    false,
    {},
    [],
    ['https://example.com/'],
    { href: 'https://example.com/' },
    () => 'https://example.com/',
    Symbol('x'),
    10n,
  ])('文字列でない値は null（IPC の引数が、型の違う値で来る）：%s', (value) => {
    expect(parseExternalUrl(value)).toBeNull();
  });

  it('URL オブジェクトや、toString を持つ値も、文字列でないので null', () => {
    expect(parseExternalUrl(new URL('https://example.com/'))).toBeNull();
    expect(parseExternalUrl({ toString: () => 'https://example.com/' })).toBeNull();
    expect(parseExternalUrl(new String('https://example.com/'))).toBeNull();
  });

  it('長さの上限（EXTERNAL_URL_MAX_LENGTH）ちょうどは通し、1文字超えたら null', () => {
    expect(EXTERNAL_URL_MAX_LENGTH).toBe(2048);
    const prefix = 'https://example.com/';
    const atLimit = prefix + 'a'.repeat(EXTERNAL_URL_MAX_LENGTH - prefix.length);
    const overLimit = atLimit + 'a';
    expect(atLimit).toHaveLength(EXTERNAL_URL_MAX_LENGTH);
    expect(parseExternalUrl(atLimit)).toBe(atLimit);
    expect(parseExternalUrl(overLimit)).toBeNull();
  });

  it('長さは、解析する前の文字列で数える（解析で短くなる改行や空白を足して、上限を越えさせない）', () => {
    const prefix = 'https://example.com/';
    const padded = prefix + '\n'.repeat(EXTERNAL_URL_MAX_LENGTH);
    expect(parseExternalUrl(padded)).toBeNull();
  });
});

describe('resolveDevServerOrigin：開発サーバーのオリジン（配布した .app と試験用ビルドでは、環境変数を見ない）', () => {
  const dev = (env: Record<string, string | undefined>) =>
    resolveDevServerOrigin({ env, packaged: false, testBuild: false });

  it('環境変数の名前は、ELECTRON_RENDERER_URL（electron-vite dev が設定する）', () => {
    expect(DEV_SERVER_URL_ENV).toBe('ELECTRON_RENDERER_URL');
  });

  it('開発時（配布していない、試験用ビルドでもない）は、環境変数のURLのオリジンを返す', () => {
    expect(dev({ [DEV_SERVER_URL_ENV]: 'http://localhost:5173' })).toBe('http://localhost:5173');
    expect(dev({ [DEV_SERVER_URL_ENV]: 'http://localhost:5173/' })).toBe('http://localhost:5173');
    expect(dev({ [DEV_SERVER_URL_ENV]: 'https://localhost:5173/index.html?x=1' })).toBe(
      'https://localhost:5173',
    );
    expect(dev({ [DEV_SERVER_URL_ENV]: 'http://127.0.0.1:3000/' })).toBe('http://127.0.0.1:3000');
  });

  it('配布した .app（packaged）では、環境変数があっても null', () => {
    expect(
      resolveDevServerOrigin({
        env: { [DEV_SERVER_URL_ENV]: 'http://localhost:5173' },
        packaged: true,
        testBuild: false,
      }),
    ).toBeNull();
  });

  it('試験用ビルドでは、環境変数があっても null（実Electronの試験は、本番と同じ経路を確かめる）', () => {
    expect(
      resolveDevServerOrigin({
        env: { [DEV_SERVER_URL_ENV]: 'http://localhost:5173' },
        packaged: false,
        testBuild: true,
      }),
    ).toBeNull();
    expect(
      resolveDevServerOrigin({
        env: { [DEV_SERVER_URL_ENV]: 'http://localhost:5173' },
        packaged: true,
        testBuild: true,
      }),
    ).toBeNull();
  });

  it('環境変数がない・空のときは null', () => {
    expect(dev({})).toBeNull();
    expect(dev({ [DEV_SERVER_URL_ENV]: undefined })).toBeNull();
    expect(dev({ [DEV_SERVER_URL_ENV]: '' })).toBeNull();
  });

  it('http・https のURLでないものは null（解析できない値、file:、javascript:、app: など）', () => {
    for (const value of [
      'localhost:5173',
      'not a url',
      'file:///Users/me/dev/index.html',
      'javascript:alert(1)',
      'app://ui/index.html',
      'ws://localhost:5173',
      'ftp://localhost:5173',
      'http://',
    ]) {
      expect(dev({ [DEV_SERVER_URL_ENV]: value }), value).toBeNull();
    }
  });

  it('ほかの環境変数は見ない', () => {
    expect(
      dev({
        ELECTRON_RENDERER_URLS: 'http://localhost:5173',
        RENDERER_URL: 'http://localhost:5173',
      }),
    ).toBeNull();
  });
});
