import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import { DEFAULT_OUTPUT_DIRECTORY } from '../tests/fixtures/build/main.ts';
import {
  checkEpub,
  type CommandResult,
  DEFAULT_FIXTURES_DIRECTORY,
  DEFAULT_TOOLS_DIRECTORY,
  ensureEpubcheck,
  EPUBCHECK_PIN,
  EPUBCHECK_SHA256,
  EPUBCHECK_URL,
  EPUBCHECK_VERSION,
  type EpubcheckPin,
  errorMessages,
  type Environment,
  fetchArchive,
  hasErrors,
  javaArguments,
  main,
  parseManifest,
  parseOptions,
  parseReport,
  REAL_ENVIRONMENT,
  runCommand,
  type RunCommand,
  sha256Hex,
  verifyManifest,
  verifySha256,
} from './epubcheck.ts';

// scripts/epubcheck.ts（EPUBCheck の取得・実行と、レポートの判定。docs/05 §3.2、docs/10 §6.1）の試験。
// 実行：node --test "scripts/*.test.ts"（pnpm test:scripts）。
//
// 本物の EPUBCheck と Java は動かさない（取得も、実行も、偽の部品で置き換える）。本物は、CI の
// `pnpm fixtures` が、生成した本で確かめる。ここで確かめるのは、判定と、手順（取得→照合→展開→実行）と、
// 失敗のときに、合格と見なさないこと。

const root = mkdtempSync(join(tmpdir(), 'epubcheck-test-'));
after(() => {
  rmSync(root, { recursive: true, force: true });
});

let counter = 0;
/** 作りたての、空のフォルダ。 */
function freshDirectory(): string {
  counter += 1;
  const directory = join(root, String(counter));
  mkdirSync(directory, { recursive: true });
  return directory;
}

// ---------------------------------------------------------------------------------------------
// レポートの見本
// ---------------------------------------------------------------------------------------------

interface MessageInput {
  readonly id: string;
  readonly severity: string;
  readonly message?: string;
  readonly path?: string;
  readonly line?: number;
}

/** EPUBCheck の --json のレポートの形（使わない項目も含む）。 */
function reportJson(
  options: {
    fatal?: number;
    errors?: number;
    warnings?: number;
    messages?: readonly MessageInput[];
  } = {},
): unknown {
  return {
    customMessageFileName: null,
    messages: (options.messages ?? []).map((message) => ({
      ID: message.id,
      severity: message.severity,
      message: message.message ?? `${message.id} の説明`,
      additionalLocations: 0,
      suggestion: null,
      locations: [
        {
          path: message.path ?? 'EPUB/package.opf',
          line: message.line ?? -1,
          column: -1,
          context: null,
        },
      ],
    })),
    checker: {
      path: '/tmp/book.epub',
      filename: 'book.epub',
      checkSum: null,
      checkDate: '2026-12-09T00:00:00Z',
      elapsedTime: 123,
      nFatal: options.fatal ?? 0,
      nError: options.errors ?? 0,
      nWarning: options.warnings ?? 0,
      nUsage: 0,
      checkerVersion: EPUBCHECK_VERSION,
    },
    publication: { title: '見本' },
    items: [],
  };
}

const OK: CommandResult = { status: 0, stdout: '', stderr: '', error: undefined };

interface Call {
  readonly command: string;
  readonly args: readonly string[];
}

/** 呼ばれたコマンドを記録して、決めた結果を返す、偽の実行器。 */
function recorder(handler: (call: Call) => CommandResult): { run: RunCommand; calls: Call[] } {
  const calls: Call[] = [];
  const run: RunCommand = (command, args) => {
    const call = { command, args: [...args] };
    calls.push(call);
    return handler(call);
  };
  return { run, calls };
}

/**
 * JSON.parse が、このテキストを読めないときに言う文。文面は Node の版で変わるので、決め打ちにせず、
 * 同じテキストで、そのつど JSON.parse に言わせる。
 */
function jsonErrorMessage(text: string): string {
  try {
    JSON.parse(text);
  } catch (error) {
    if (error instanceof Error) {
      return error.message;
    }
  }
  throw new Error(`JSON として読めるテキストです：${text}`);
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

// ---------------------------------------------------------------------------------------------
// 固定した値
// ---------------------------------------------------------------------------------------------

describe('固定した値（版・取得先・SHA-256）', () => {
  test('版は「数字.数字.数字」。取得先は、その版の GitHub Releases の配布物', () => {
    assert.match(EPUBCHECK_VERSION, /^\d+\.\d+\.\d+$/);
    assert.equal(
      EPUBCHECK_URL,
      `https://github.com/w3c/epubcheck/releases/download/v${EPUBCHECK_VERSION}/epubcheck-${EPUBCHECK_VERSION}.zip`,
    );
  });

  test('SHA-256 は、小文字の16進で64桁', () => {
    assert.match(EPUBCHECK_SHA256, /^[0-9a-f]{64}$/);
  });

  test('3つは、1つにまとめた固定（EPUBCHECK_PIN）にも、そのまま入っている', () => {
    assert.deepEqual(EPUBCHECK_PIN, {
      version: EPUBCHECK_VERSION,
      url: EPUBCHECK_URL,
      sha256: EPUBCHECK_SHA256,
    });
  });

  test('既定の場所：道具は tools/、検査する本は、生成の入り口（tests/fixtures/build/main.ts）の出力先と同じ', () => {
    assert.equal(DEFAULT_TOOLS_DIRECTORY, resolve(import.meta.dirname, '..', 'tools'));
    assert.equal(DEFAULT_FIXTURES_DIRECTORY, DEFAULT_OUTPUT_DIRECTORY);
  });
});

// ---------------------------------------------------------------------------------------------
// SHA-256
// ---------------------------------------------------------------------------------------------

describe('SHA-256 の計算と照合', () => {
  test('sha256Hex は、小文字の16進（既知の値：空と abc）', () => {
    assert.equal(
      sha256Hex(new Uint8Array()),
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    assert.equal(
      sha256Hex(Buffer.from('abc')),
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  test('合っていれば、何も起きない', () => {
    verifySha256(Buffer.from('abc'), sha256('abc'));
  });

  test('合っていなければ、期待した値と実際の値を示して、例外にする', () => {
    const expected = sha256('abc');
    assert.throws(
      () => {
        verifySha256(Buffer.from('abd'), expected);
      },
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /SHA-256が合いません/);
        assert.ok(error.message.includes(expected));
        assert.ok(error.message.includes(sha256('abd')));
        return true;
      },
    );
  });

  test('1文字違い・大文字小文字の違いも、合っていないものとして扱う', () => {
    const expected = sha256('abc');
    const flipped = `${expected.slice(0, 63)}${expected.endsWith('0') ? '1' : '0'}`;
    assert.throws(() => {
      verifySha256(Buffer.from('abc'), flipped);
    }, /SHA-256が合いません/);
    assert.throws(() => {
      verifySha256(Buffer.from('abc'), expected.toUpperCase());
    }, /SHA-256が合いません/);
  });
});

// ---------------------------------------------------------------------------------------------
// レポートの解釈
// ---------------------------------------------------------------------------------------------

describe('parseReport（レポートの解釈）', () => {
  test('件数と、メッセージ（ID・重大度・本文・場所）を取り出す。使わない項目は無視する', () => {
    const parsed = parseReport(
      reportJson({
        errors: 1,
        warnings: 1,
        messages: [
          {
            id: 'RSC-005',
            severity: 'ERROR',
            message: '見つからない',
            path: 'EPUB/a.xhtml',
            line: 12,
          },
          { id: 'OPF-099', severity: 'WARNING' },
        ],
      }),
    );
    assert.equal(parsed.fatal, 0);
    assert.equal(parsed.errors, 1);
    assert.equal(parsed.warnings, 1);
    assert.deepEqual(parsed.messages, [
      {
        id: 'RSC-005',
        severity: 'ERROR',
        message: '見つからない',
        locations: [{ path: 'EPUB/a.xhtml', line: 12, column: -1 }],
      },
      {
        id: 'OPF-099',
        severity: 'WARNING',
        message: 'OPF-099 の説明',
        locations: [{ path: 'EPUB/package.opf', line: -1, column: -1 }],
      },
    ]);
  });

  test('場所（locations）は、なくても読める（空）。場所の行・列がなければ -1、パスがなければ空', () => {
    const parsed = parseReport({
      messages: [
        { ID: 'A-001', severity: 'ERROR', message: 'm' },
        { ID: 'A-002', severity: 'ERROR', message: 'm', locations: [{}] },
      ],
      checker: { nFatal: 0, nError: 2, nWarning: 0, checkerVersion: '5.4.0' },
    });
    assert.deepEqual(
      parsed.messages.map((message) => message.locations),
      [[], [{ path: '', line: -1, column: -1 }]],
    );
  });

  test('形が想定と違うレポートは、どこが違うかを示して、例外にする（合格と見なさない）', () => {
    const valid = reportJson() as { checker: Record<string, unknown>; messages: unknown[] };
    const without = (key: string): unknown => ({
      ...valid,
      checker: Object.fromEntries(Object.entries(valid.checker).filter(([name]) => name !== key)),
    });
    const notObject = '全体が、オブジェクトではありません';
    const checkerNotObject = 'checker が、オブジェクトではありません';
    const messagesNotArray = 'messages が、配列ではありません';
    const messageNotObject = 'messages[] が、オブジェクトではありません';
    const locationNotObject = 'messages[].locations[] が、オブジェクトではありません';
    const locationsNotArray = 'messages[].locations が、配列ではありません';
    const count = (key: string) => `checker.${key} が、0以上の整数ではありません`;
    const text = (key: string) => `messages[].${key} が、文字列ではありません`;
    const broken: [label: string, value: unknown, detail: string][] = [
      ['null', null, notObject],
      ['配列', [], notObject],
      ['文字列', 'ok', notObject],
      ['空のオブジェクト', {}, checkerNotObject],
      ['checker がない', { messages: [] }, checkerNotObject],
      ['checker が配列', { ...valid, checker: [] }, checkerNotObject],
      ['messages がない', { checker: valid.checker }, messagesNotArray],
      ['messages が配列でない', { ...valid, messages: {} }, messagesNotArray],
      ['nFatal がない', without('nFatal'), count('nFatal')],
      ['nError がない', without('nError'), count('nError')],
      ['nWarning がない', without('nWarning'), count('nWarning')],
      [
        'nError が文字列',
        { ...valid, checker: { ...valid.checker, nError: '0' } },
        count('nError'),
      ],
      ['nFatal が負', { ...valid, checker: { ...valid.checker, nFatal: -1 } }, count('nFatal')],
      [
        'nWarning が小数',
        { ...valid, checker: { ...valid.checker, nWarning: 0.5 } },
        count('nWarning'),
      ],
      [
        'nError が NaN',
        { ...valid, checker: { ...valid.checker, nError: Number.NaN } },
        count('nError'),
      ],
      ['メッセージが文字列', { ...valid, messages: ['x'] }, messageNotObject],
      ['メッセージが null', { ...valid, messages: [null] }, messageNotObject],
      ['メッセージが配列', { ...valid, messages: [[]] }, messageNotObject],
      ['ID がない', { ...valid, messages: [{ severity: 'ERROR', message: 'm' }] }, text('ID')],
      [
        'severity がない',
        { ...valid, messages: [{ ID: 'A-001', message: 'm' }] },
        text('severity'),
      ],
      [
        'message がない',
        { ...valid, messages: [{ ID: 'A-001', severity: 'ERROR' }] },
        text('message'),
      ],
      [
        'locations が配列でない',
        { ...valid, messages: [{ ID: 'A', severity: 'ERROR', message: 'm', locations: {} }] },
        locationsNotArray,
      ],
      [
        'locations の要素が文字列',
        { ...valid, messages: [{ ID: 'A', severity: 'ERROR', message: 'm', locations: ['x'] }] },
        locationNotObject,
      ],
      [
        'locations の要素が配列',
        { ...valid, messages: [{ ID: 'A', severity: 'ERROR', message: 'm', locations: [[]] }] },
        locationNotObject,
      ],
    ];
    for (const [label, value, detail] of broken) {
      assert.throws(
        () => parseReport(value),
        { message: `レポートの形が想定と違います：${detail}` },
        label,
      );
    }
  });
});

describe('hasErrors・errorMessages（合否の判定）', () => {
  const parse = (options: Parameters<typeof reportJson>[0]) => parseReport(reportJson(options));

  test('エラーも致命的なエラーもなければ、合格。警告・情報があっても、合格', () => {
    const report = parse({
      warnings: 2,
      messages: [
        { id: 'W-001', severity: 'WARNING' },
        { id: 'W-002', severity: 'WARNING' },
        { id: 'U-001', severity: 'USAGE' },
        { id: 'I-001', severity: 'INFO' },
      ],
    });
    assert.equal(hasErrors(report), false);
    assert.deepEqual(errorMessages(report), []);
  });

  test('エラーの件数が1以上なら、エラーあり', () => {
    assert.equal(hasErrors(parse({ errors: 1 })), true);
  });

  test('致命的なエラー（fatal）の件数が1以上なら、エラーあり', () => {
    assert.equal(hasErrors(parse({ fatal: 1 })), true);
  });

  test('件数が0でも、ERROR・FATAL のメッセージがあれば、エラーあり（食い違いは、厳しいほうに倒す）', () => {
    assert.equal(hasErrors(parse({ messages: [{ id: 'E-001', severity: 'ERROR' }] })), true);
    assert.equal(hasErrors(parse({ messages: [{ id: 'E-002', severity: 'FATAL' }] })), true);
  });

  test('重大度は、大文字小文字を区別しない', () => {
    assert.equal(hasErrors(parse({ messages: [{ id: 'E-003', severity: 'error' }] })), true);
    assert.equal(hasErrors(parse({ messages: [{ id: 'E-004', severity: 'Fatal' }] })), true);
  });

  test('errorMessages は、ERROR と FATAL だけを、出てきた順に返す', () => {
    const report = parse({
      errors: 1,
      fatal: 1,
      messages: [
        { id: 'W-001', severity: 'WARNING' },
        { id: 'E-001', severity: 'ERROR' },
        { id: 'F-001', severity: 'FATAL' },
        { id: 'I-001', severity: 'INFO' },
      ],
    });
    assert.deepEqual(
      errorMessages(report).map((message) => message.id),
      ['E-001', 'F-001'],
    );
  });
});

// ---------------------------------------------------------------------------------------------
// 取得（fetchArchive）と実行（runCommand）の既定の実装
// ---------------------------------------------------------------------------------------------

describe('fetchArchive（既定の取得）', () => {
  const server = createServer((request, response) => {
    if (request.url === '/ok') {
      response.writeHead(200, { 'content-type': 'application/zip' });
      response.end(Buffer.from([1, 2, 3, 255]));
    } else if (request.url === '/redirect') {
      response.writeHead(302, { location: '/ok' });
      response.end();
    } else if (request.url === '/reset') {
      request.socket.destroy();
    } else if (request.url === '/slow') {
      // 先頭だけ送って、あとを送らない（取得が、止まったままになる）
      response.writeHead(200);
      response.write('x');
    } else {
      response.writeHead(404);
      response.end('ない');
    }
  });
  const ready = new Promise<string>((resolveReady) => {
    server.listen(0, '127.0.0.1', () => {
      resolveReady(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}`);
    });
  });
  after(() => {
    server.close();
    server.closeAllConnections();
  });

  test('本文のバイト列を、そのまま返す', async () => {
    const bytes = await fetchArchive(`${await ready}/ok`);
    assert.deepEqual([...bytes], [1, 2, 3, 255]);
  });

  test('転送（リダイレクト）は、たどる（GitHub Releases は、別の場所へ転送する）', async () => {
    const bytes = await fetchArchive(`${await ready}/redirect`);
    assert.deepEqual([...bytes], [1, 2, 3, 255]);
  });

  test('成功でない応答（404）は、URL と状態を示して、例外にする', async () => {
    const url = `${await ready}/missing`;
    await assert.rejects(fetchArchive(url), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /^取得に失敗しました：/);
      assert.ok(error.message.includes(url));
      assert.ok(error.message.includes('HTTP 404'));
      return true;
    });
  });

  test('通信が切れたら、URL と、詳しい理由（原因）を示して、例外にする', async () => {
    const url = `${await ready}/reset`;
    await assert.rejects(fetchArchive(url), (error: unknown) => {
      assert.ok(error instanceof Error);
      // fetch は「fetch failed」とだけ言い、詳しい理由は、原因（cause）に入れる
      const fetchFailure = error.cause;
      assert.ok(fetchFailure instanceof Error);
      assert.ok(fetchFailure.cause instanceof Error);
      assert.equal(
        error.message,
        `取得に失敗しました：${url}（${fetchFailure.message}：${fetchFailure.cause.message}）`,
      );
      return true;
    });
  });

  test('決めた時間のうちに終わらなければ、取得をやめて、例外にする（止まったままにならない）', async () => {
    const url = `${await ready}/slow`;
    await assert.rejects(fetchArchive(url, 200), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /^取得に失敗しました：/);
      assert.ok(error.message.includes(url));
      return true;
    });
  });
});

describe('runCommand（既定の実行器）', () => {
  test('終了コードと、標準出力・標準エラーを返す', () => {
    const result = runCommand(process.execPath, [
      '-e',
      'console.log("出力"); console.error("エラー"); process.exitCode = 3;',
    ]);
    assert.equal(result.status, 3);
    assert.equal(result.stdout, '出力\n');
    assert.equal(result.stderr, 'エラー\n');
    assert.equal(result.error, undefined);
  });

  test('標準入力は閉じてある（入力を待つコマンドが、止まったままにならない）', () => {
    const result = runCommand(process.execPath, [
      '-e',
      'let n = 0; process.stdin.on("data", (c) => { n += c.length; }).on("end", () => { console.log("end " + n); });',
    ]);
    assert.equal(result.status, 0);
    assert.equal(result.stdout, 'end 0\n');
  });

  // 既定の上限（5分）そのものは、確かめない。確かめるのに5分かかるから。渡した上限が効くことだけを
  // 確かめて、既定の値は、ほかの試験がすべて既定のまま動くこと（極端に短ければ、引っかかる）で見張る。
  test('決めた時間のうちに終わらなければ、止めて、error に入れる（終了コードは null）', () => {
    const result = runCommand(process.execPath, ['-e', 'setTimeout(() => undefined, 60000);'], 200);
    assert.equal(result.status, null);
    assert.equal((result.error as NodeJS.ErrnoException | undefined)?.code, 'ETIMEDOUT');
  });

  test('コマンドがなければ、error に ENOENT が入り、終了コードは null、出力は空', () => {
    const result = runCommand('epubcheck-test-no-such-command', []);
    assert.equal(result.status, null);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
    assert.equal((result.error as NodeJS.ErrnoException | undefined)?.code, 'ENOENT');
  });
});

// ---------------------------------------------------------------------------------------------
// 取得 → 照合 → 展開
// ---------------------------------------------------------------------------------------------

describe('ensureEpubcheck（取得・照合・展開）', () => {
  const archive = Buffer.from('これは、EPUBCheck の配布物の代わりの、ただのバイト列');
  const pin: EpubcheckPin = {
    version: '9.9.9',
    url: 'https://example.invalid/epubcheck-9.9.9.zip',
    sha256: sha256Hex(archive),
  };

  /** unzip -q <zip> -d <展開先> を、決まった構成のフォルダを作って済ませる、偽の実行器。 */
  function fakeUnzip(layout: (destination: string) => void, result: CommandResult = OK) {
    return recorder((call) => {
      assert.equal(call.command, 'unzip');
      const destination = call.args[3];
      assert.ok(destination !== undefined);
      layout(destination);
      return result;
    });
  }

  const normalLayout = (destination: string): void => {
    const folder = join(destination, `epubcheck-${pin.version}`);
    mkdirSync(join(folder, 'lib'), { recursive: true });
    writeFileSync(join(folder, 'epubcheck.jar'), 'jar');
    writeFileSync(join(folder, 'lib', 'a.jar'), 'lib');
  };

  /** 取得の回数を数える、偽の取得。 */
  function counting(bytes: Uint8Array = archive) {
    const urls: string[] = [];
    return {
      urls,
      fetchArchive: (url: string): Promise<Uint8Array> => {
        urls.push(url);
        return Promise.resolve(bytes);
      },
    };
  }

  test('固定した URL から取得し、SHA-256 を照合して、展開する。jar の場所と、取得したことを返す', async () => {
    const tools = join(freshDirectory(), 'tools');
    const fetcher = counting();
    const unzip = fakeUnzip(normalLayout);
    const installed = await ensureEpubcheck({
      toolsDirectory: tools,
      fetchArchive: fetcher.fetchArchive,
      run: unzip.run,
      pin,
    });
    assert.deepEqual(fetcher.urls, [pin.url]);
    assert.deepEqual(installed, {
      jar: join(tools, 'epubcheck-9.9.9', 'epubcheck.jar'),
      downloaded: true,
    });
    assert.equal(readFileSync(installed.jar, 'utf8'), 'jar');
    assert.equal(readFileSync(join(tools, 'epubcheck-9.9.9', 'lib', 'a.jar'), 'utf8'), 'lib');
  });

  test('unzip には、配布物を書いたファイルと、展開先を渡す（-q で静かに）。作業用のフォルダは、終わったら残らない', async () => {
    const tools = join(freshDirectory(), 'tools');
    let zipContent: Buffer | undefined;
    const unzip = recorder((call) => {
      const zipFile = call.args[1];
      assert.ok(zipFile !== undefined);
      zipContent = readFileSync(zipFile);
      normalLayout(call.args[3] ?? '');
      return OK;
    });
    await ensureEpubcheck({
      toolsDirectory: tools,
      fetchArchive: counting().fetchArchive,
      run: unzip.run,
      pin,
    });
    assert.equal(unzip.calls.length, 1);
    const [call] = unzip.calls;
    assert.ok(call);
    assert.equal(call.command, 'unzip');
    assert.equal(call.args[0], '-q');
    assert.equal(call.args[2], '-d');
    assert.equal(call.args.length, 4);
    assert.deepEqual(zipContent, archive);
    assert.deepEqual(readdirSync(tools), ['epubcheck-9.9.9']);
  });

  test('展開済みなら、取得も展開もしない', async () => {
    const tools = join(freshDirectory(), 'tools');
    const first = counting();
    await ensureEpubcheck({
      toolsDirectory: tools,
      fetchArchive: first.fetchArchive,
      run: fakeUnzip(normalLayout).run,
      pin,
    });
    const second = counting();
    const unzip = fakeUnzip(normalLayout);
    const again = await ensureEpubcheck({
      toolsDirectory: tools,
      fetchArchive: second.fetchArchive,
      run: unzip.run,
      pin,
    });
    assert.equal(again.downloaded, false);
    assert.equal(again.jar, join(tools, 'epubcheck-9.9.9', 'epubcheck.jar'));
    assert.deepEqual(second.urls, []);
    assert.deepEqual(unzip.calls, []);
  });

  test('版が違えば、別のフォルダに、取り直す（古い版は消さない）', async () => {
    const tools = join(freshDirectory(), 'tools');
    await ensureEpubcheck({
      toolsDirectory: tools,
      fetchArchive: counting().fetchArchive,
      run: fakeUnzip(normalLayout).run,
      pin,
    });
    const next: EpubcheckPin = { ...pin, version: '9.9.10' };
    const fetcher = counting();
    const installed = await ensureEpubcheck({
      toolsDirectory: tools,
      fetchArchive: fetcher.fetchArchive,
      run: fakeUnzip((destination) => {
        const folder = join(destination, 'epubcheck-9.9.10');
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, 'epubcheck.jar'), 'jar2');
      }).run,
      pin: next,
    });
    assert.equal(installed.downloaded, true);
    assert.deepEqual(readdirSync(tools).sort(), ['epubcheck-9.9.10', 'epubcheck-9.9.9']);
  });

  test('SHA-256 が合わなければ、例外にする。展開もしないし、何も残さない', async () => {
    const tools = join(freshDirectory(), 'tools');
    const unzip = fakeUnzip(normalLayout);
    await assert.rejects(
      ensureEpubcheck({
        toolsDirectory: tools,
        fetchArchive: counting(Buffer.from('すり替えられた配布物')).fetchArchive,
        run: unzip.run,
        pin,
      }),
      /SHA-256が合いません/,
    );
    assert.deepEqual(unzip.calls, []);
    assert.deepEqual(existsSync(tools) ? readdirSync(tools) : [], []);
  });

  test('既定の固定（引数の pin を省く）では、本物の SHA-256 と照合する（見本のバイト列は、合わない）', async () => {
    const tools = join(freshDirectory(), 'tools');
    await assert.rejects(
      ensureEpubcheck({
        toolsDirectory: tools,
        fetchArchive: counting().fetchArchive,
        run: fakeUnzip(normalLayout).run,
      }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /SHA-256が合いません/);
        assert.ok(error.message.includes(EPUBCHECK_SHA256));
        return true;
      },
    );
  });

  test('取得に失敗したら、その理由のまま例外にする。何も残さない', async () => {
    const tools = join(freshDirectory(), 'tools');
    await assert.rejects(
      ensureEpubcheck({
        toolsDirectory: tools,
        fetchArchive: () => Promise.reject(new Error('取得に失敗しました：HTTP 503')),
        run: fakeUnzip(normalLayout).run,
        pin,
      }),
      /HTTP 503/,
    );
    assert.deepEqual(existsSync(tools) ? readdirSync(tools) : [], []);
  });

  test('展開が失敗したら（終了コードが0でない）、標準エラーを示して、例外にする。何も残さない', async () => {
    const tools = join(freshDirectory(), 'tools');
    const unzip = fakeUnzip(normalLayout, {
      status: 9,
      stdout: '  標準出力の側  \n',
      stderr: '\nunzip: 壊れた書庫\n',
      error: undefined,
    });
    await assert.rejects(
      ensureEpubcheck({
        toolsDirectory: tools,
        fetchArchive: counting().fetchArchive,
        run: unzip.run,
        pin,
      }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /展開/);
        // 標準エラーを先に、標準出力を続けて示す。前後の空白と改行は、除く
        assert.ok(error.message.endsWith('：unzip: 壊れた書庫\n標準出力の側'));
        assert.ok(error.message.includes('終了コード 9'));
        return true;
      },
    );
    assert.deepEqual(readdirSync(tools), []);
  });

  test('unzip がなければ（ENOENT）、そう伝えて、例外にする', async () => {
    const tools = join(freshDirectory(), 'tools');
    const missing = Object.assign(new Error('spawnSync unzip ENOENT'), { code: 'ENOENT' });
    await assert.rejects(
      ensureEpubcheck({
        toolsDirectory: tools,
        fetchArchive: counting().fetchArchive,
        run: () => ({ status: null, stdout: '', stderr: '', error: missing }),
        pin,
      }),
      /unzip が見つかりません/,
    );
    assert.deepEqual(readdirSync(tools), []);
  });

  test('unzip を動かせなかった（ENOENT 以外）ときも、理由を示して、例外にする', async () => {
    const tools = join(freshDirectory(), 'tools');
    await assert.rejects(
      ensureEpubcheck({
        toolsDirectory: tools,
        fetchArchive: counting().fetchArchive,
        run: () => ({ status: null, stdout: '', stderr: '', error: new Error('時間切れ') }),
        pin,
      }),
      /unzip を動かせませんでした：時間切れ/,
    );
  });

  test('展開した構成が想定と違えば（epubcheck-<版>/epubcheck.jar がない）、例外にする。何も残さない', async () => {
    const layouts: [string, (destination: string) => void][] = [
      ['何も展開されない', () => undefined],
      [
        '外側のフォルダの名前が違う',
        (destination) => {
          mkdirSync(join(destination, 'epubcheck'), { recursive: true });
          writeFileSync(join(destination, 'epubcheck', 'epubcheck.jar'), 'jar');
        },
      ],
      [
        'jar がない',
        (destination) => {
          mkdirSync(join(destination, `epubcheck-${pin.version}`), { recursive: true });
        },
      ],
    ];
    for (const [label, layout] of layouts) {
      const tools = join(freshDirectory(), 'tools');
      await assert.rejects(
        ensureEpubcheck({
          toolsDirectory: tools,
          fetchArchive: counting().fetchArchive,
          run: fakeUnzip(layout).run,
          pin,
        }),
        /構成が想定と違/,
        label,
      );
      assert.deepEqual(readdirSync(tools), [], label);
    }
  });

  test('展開先のフォルダがあっても jar がない（途中で壊れた）なら、消して、取り直す', async () => {
    const tools = join(freshDirectory(), 'tools');
    mkdirSync(join(tools, 'epubcheck-9.9.9'), { recursive: true });
    writeFileSync(join(tools, 'epubcheck-9.9.9', 'ごみ.txt'), 'x');
    const installed = await ensureEpubcheck({
      toolsDirectory: tools,
      fetchArchive: counting().fetchArchive,
      run: fakeUnzip(normalLayout).run,
      pin,
    });
    assert.equal(installed.downloaded, true);
    assert.ok(existsSync(installed.jar));
    assert.ok(!existsSync(join(tools, 'epubcheck-9.9.9', 'ごみ.txt')));
  });
});

// ---------------------------------------------------------------------------------------------
// 実行（Java）
// ---------------------------------------------------------------------------------------------

describe('javaArguments（実行コマンドの組み立て）', () => {
  test('-jar <jar> <EPUB> --json <レポート> の順', () => {
    assert.deepEqual(javaArguments('/t/epubcheck.jar', '/b/F-03.epub', '/r/report.json'), [
      '-jar',
      '/t/epubcheck.jar',
      '/b/F-03.epub',
      '--json',
      '/r/report.json',
    ]);
  });
});

describe('checkEpub（1冊の検査）', () => {
  /** java のふりをして、渡されたレポートの場所に、決めたレポートを書く。 */
  function fakeJava(report: unknown, status: number | null = 0, stderr = '') {
    return recorder((call) => {
      const reportFile = call.args[4];
      assert.ok(reportFile !== undefined);
      writeFileSync(reportFile, JSON.stringify(report));
      return { status, stdout: '', stderr, error: undefined };
    });
  }

  test('java -jar <jar> <EPUB> --json <レポートの場所> を、1回動かす。レポートは、使い捨てのフォルダに書かせて、終わったら消す', () => {
    const java = fakeJava(reportJson());
    checkEpub({ jar: '/t/epubcheck.jar', epub: '/b/F-03.epub', run: java.run });
    assert.equal(java.calls.length, 1);
    const [call] = java.calls;
    assert.ok(call);
    assert.equal(call.command, 'java');
    const reportFile = call.args[4];
    assert.ok(reportFile !== undefined);
    assert.deepEqual(call.args, javaArguments('/t/epubcheck.jar', '/b/F-03.epub', reportFile));
    assert.ok(resolve(reportFile) === reportFile);
    assert.ok(reportFile.startsWith(tmpdir()));
    assert.ok(!existsSync(dirname(reportFile)));
  });

  test('終了コード0で、エラーがなければ、合格。レポートを読んで返す', () => {
    const outcome = checkEpub({
      jar: 'j',
      epub: 'e',
      run: fakeJava(reportJson({ warnings: 1, messages: [{ id: 'W-001', severity: 'WARNING' }] }))
        .run,
    });
    assert.equal(outcome.passed, true);
    assert.equal(outcome.exitStatus, 0);
    assert.equal(outcome.report.warnings, 1);
    assert.deepEqual(
      outcome.report.messages.map((message) => message.id),
      ['W-001'],
    );
  });

  test('エラーがあれば、不合格（終了コードが0でも、1でも）', () => {
    const withErrors = reportJson({ errors: 1, messages: [{ id: 'E-001', severity: 'ERROR' }] });
    for (const status of [0, 1]) {
      const outcome = checkEpub({ jar: 'j', epub: 'e', run: fakeJava(withErrors, status).run });
      assert.equal(outcome.passed, false, `終了コード ${String(status)}`);
      assert.equal(outcome.exitStatus, status);
    }
  });

  test('レポートにエラーがなくても、終了コードが0でなければ、不合格（食い違いは、厳しいほうに倒す）', () => {
    for (const status of [1, 2, null]) {
      const outcome = checkEpub({ jar: 'j', epub: 'e', run: fakeJava(reportJson(), status).run });
      assert.equal(outcome.passed, false, `終了コード ${String(status)}`);
      assert.equal(outcome.exitStatus, status);
    }
  });

  test('java がなければ（ENOENT）、そう伝えて例外にする（エラーの報告とは区別する）', () => {
    const missing = Object.assign(new Error('spawnSync java ENOENT'), { code: 'ENOENT' });
    assert.throws(
      () =>
        checkEpub({
          jar: 'j',
          epub: 'e',
          run: () => ({ status: null, stdout: '', stderr: '', error: missing }),
        }),
      /java が見つかりません/,
    );
  });

  test('java を動かせなかった（ENOENT 以外）ときも、理由を示して例外にする', () => {
    assert.throws(
      () =>
        checkEpub({
          jar: 'j',
          epub: 'e',
          run: () => ({ status: null, stdout: '', stderr: '', error: new Error('時間切れ') }),
        }),
      /java を動かせませんでした：時間切れ/,
    );
  });

  test('レポートが書かれなかったら、終了コードと標準エラーを示して例外にする', () => {
    assert.throws(
      () =>
        checkEpub({
          jar: 'j',
          epub: 'e',
          run: () => ({ status: 1, stdout: '', stderr: 'ファイルがない', error: undefined }),
        }),
      {
        message: 'EPUBCheck がレポートを書きませんでした（終了コード 1）：ファイルがない',
      },
    );
  });

  test('レポートが JSON として読めなければ、読めない理由を示して、例外にする', () => {
    const java = recorder((call) => {
      writeFileSync(call.args[4] ?? '', '{ 壊れた');
      return OK;
    });
    assert.throws(() => checkEpub({ jar: 'j', epub: 'e', run: java.run }), {
      message: `レポートが JSON として読めません：${jsonErrorMessage('{ 壊れた')}`,
    });
  });

  test('レポートの形が想定と違えば、例外にする（エラー0件と見なして合格にしない）', () => {
    assert.throws(
      () => checkEpub({ jar: 'j', epub: 'e', run: fakeJava({ messages: [] }).run }),
      /レポートの形/,
    );
  });

  test('例外になるときも、使い捨てのフォルダは消える', () => {
    let reportFile = '';
    const java = recorder((call) => {
      reportFile = call.args[4] ?? '';
      return { status: 1, stdout: '', stderr: '', error: undefined };
    });
    assert.throws(() => checkEpub({ jar: 'j', epub: 'e', run: java.run }));
    assert.ok(reportFile.length > 0);
    assert.ok(!existsSync(dirname(reportFile)));
  });
});

// ---------------------------------------------------------------------------------------------
// 一覧（manifest.json）
// ---------------------------------------------------------------------------------------------

describe('parseManifest（一覧の解釈）', () => {
  const fixture = { id: 'F-03', epub: 'F-03.epub', expected: 'F-03.expected.json' };
  const control = {
    id: 'control-no-mimetype',
    epub: 'control-no-mimetype.epub',
    defect: 'mimetype の項目がない',
    expectedErrorId: 'PKG-006',
  };

  test('正常本（id・epub）と、壊した本（id・epub・defect・expectedErrorId）を取り出す。ほかの項目は無視する', () => {
    assert.deepEqual(parseManifest({ fixtures: [fixture], controls: [control] }), {
      fixtures: [{ id: 'F-03', epub: 'F-03.epub' }],
      controls: [control],
    });
  });

  test('形が想定と違う一覧は、例外にする', () => {
    const broken: [string, unknown][] = [
      ['null', null],
      ['配列', []],
      ['fixtures がない', { controls: [control] }],
      ['controls がない', { fixtures: [fixture] }],
      ['fixtures が配列でない', { fixtures: {}, controls: [control] }],
      ['controls が配列でない', { fixtures: [fixture], controls: {} }],
      ['正常本が0冊（何も検査しないまま合格になる）', { fixtures: [], controls: [control] }],
      [
        '壊した本が0冊（検査が常に合格する設定か、確かめられない）',
        { fixtures: [fixture], controls: [] },
      ],
      ['正常本が文字列', { fixtures: ['F-03'], controls: [control] }],
      ['正常本が null', { fixtures: [null], controls: [control] }],
      ['壊した本が null', { fixtures: [fixture], controls: [null] }],
      ['正常本に id がない', { fixtures: [{ epub: 'a.epub' }], controls: [control] }],
      ['正常本に epub がない', { fixtures: [{ id: 'a' }], controls: [control] }],
      ['正常本の epub が文字列でない', { fixtures: [{ id: 'a', epub: 1 }], controls: [control] }],
      ['壊した本に id がない', { fixtures: [fixture], controls: [{ ...control, id: undefined }] }],
      [
        '壊した本に epub がない',
        { fixtures: [fixture], controls: [{ ...control, epub: undefined }] },
      ],
      ['正常本の id が空', { fixtures: [{ ...fixture, id: '' }], controls: [control] }],
      ['壊した本の id が空', { fixtures: [fixture], controls: [{ ...control, id: '' }] }],
      ['壊した本の defect が空', { fixtures: [fixture], controls: [{ ...control, defect: '' }] }],
      [
        '壊した本の expectedErrorId が空',
        { fixtures: [fixture], controls: [{ ...control, expectedErrorId: '' }] },
      ],
      [
        '壊した本に defect がない',
        { fixtures: [fixture], controls: [{ ...control, defect: undefined }] },
      ],
      [
        '壊した本に expectedErrorId がない',
        { fixtures: [fixture], controls: [{ ...control, expectedErrorId: undefined }] },
      ],
    ];
    for (const [label, value] of broken) {
      assert.throws(() => parseManifest(value), /一覧/, label);
    }
  });

  test('ファイル名は、フォルダを含まない名前だけ（出力先の外を指させない）', () => {
    for (const name of ['../x.epub', 'a/b.epub', 'a\\b.epub', '/abs.epub', '.hidden.epub', '']) {
      assert.throws(
        () => parseManifest({ fixtures: [{ ...fixture, epub: name }], controls: [control] }),
        /一覧/,
        `正常本 ${JSON.stringify(name)}`,
      );
      assert.throws(
        () => parseManifest({ fixtures: [fixture], controls: [{ ...control, epub: name }] }),
        /一覧/,
        `壊した本 ${JSON.stringify(name)}`,
      );
    }
  });
});

// ---------------------------------------------------------------------------------------------
// 一覧の検査と、コマンド
// ---------------------------------------------------------------------------------------------

/** 一覧と、本のファイル（中身は何でもよい）を、フォルダに書く。 */
function writeBooks(
  directory: string,
  manifest: unknown = {
    fixtures: [{ id: 'F-03', epub: 'F-03.epub', expected: 'F-03.expected.json' }],
    controls: [
      {
        id: 'control-no-mimetype',
        epub: 'control-no-mimetype.epub',
        defect: 'mimetype の項目がない',
        expectedErrorId: 'PKG-006',
      },
    ],
  },
): void {
  writeFileSync(join(directory, 'manifest.json'), JSON.stringify(manifest));
  writeFileSync(join(directory, 'F-03.epub'), 'f03');
  writeFileSync(join(directory, 'control-no-mimetype.epub'), 'control');
}

/** java のふりをして、EPUB のファイル名ごとに、決めたレポートを書く。 */
function javaByBook(
  reports: Record<string, { status: number; report: unknown }>,
): ReturnType<typeof recorder> {
  return recorder((call) => {
    assert.equal(call.command, 'java');
    const epub = call.args[2];
    const reportFile = call.args[4];
    assert.ok(epub !== undefined && reportFile !== undefined);
    const entry = reports[basename(epub)];
    assert.ok(entry, `${basename(epub)} のレポートがない`);
    writeFileSync(reportFile, JSON.stringify(entry.report));
    return { status: entry.status, stdout: '', stderr: '', error: undefined };
  });
}

const GOOD_REPORTS = {
  'F-03.epub': { status: 0, report: reportJson() },
  'control-no-mimetype.epub': {
    status: 1,
    report: reportJson({
      errors: 1,
      messages: [{ id: 'PKG-006', severity: 'ERROR', message: 'mimetype がない' }],
    }),
  },
};

describe('verifyManifest（一覧の本を、すべて検査する）', () => {
  function verify(
    reports: Record<string, { status: number; report: unknown }>,
    manifest?: unknown,
  ) {
    const directory = freshDirectory();
    writeBooks(directory, manifest);
    const java = javaByBook(reports);
    const verdicts = verifyManifest({
      directory,
      manifest: parseManifest(JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'))),
      jar: '/t/epubcheck.jar',
      run: java.run,
    });
    return { verdicts, java, directory };
  }

  test('正常本は、エラーがなければ合格。壊した本は、想定したエラーを報告すれば合格（想定どおり）', () => {
    const { verdicts, java, directory } = verify(GOOD_REPORTS);
    assert.deepEqual(
      verdicts.map(({ id, ok }) => ({ id, ok })),
      [
        { id: 'F-03', ok: true },
        { id: 'control-no-mimetype', ok: true },
      ],
    );
    assert.deepEqual(
      java.calls.map((call) => call.args[2]),
      [join(directory, 'F-03.epub'), join(directory, 'control-no-mimetype.epub')],
    );
    assert.deepEqual(
      java.calls.map((call) => call.args[1]),
      ['/t/epubcheck.jar', '/t/epubcheck.jar'],
    );
  });

  test('合格した正常本は、エラー0・警告の件数と、警告の中身（ID・場所・本文）を示す', () => {
    const { verdicts } = verify({
      ...GOOD_REPORTS,
      'F-03.epub': {
        status: 0,
        report: reportJson({
          warnings: 1,
          messages: [
            { id: 'OPF-099', severity: 'WARNING', message: '注意', path: 'EPUB/a.xhtml', line: 7 },
          ],
        }),
      },
    });
    const text = verdicts[0]?.lines.join('\n') ?? '';
    assert.match(text, /F-03/);
    assert.match(text, /エラー 0/);
    assert.match(text, /警告 1/);
    assert.match(text, /OPF-099/);
    assert.match(text, /EPUB\/a\.xhtml:7/);
    assert.match(text, /注意/);
  });

  test('警告の重大度は、文字の大きさを区別せずに、警告として示す。INFO や USAGE は、示さない', () => {
    const { verdicts } = verify({
      ...GOOD_REPORTS,
      'F-03.epub': {
        status: 0,
        report: reportJson({
          warnings: 1,
          messages: [
            { id: 'W-LOWER', severity: 'warning' },
            { id: 'I-INFO', severity: 'INFO' },
            { id: 'U-USAGE', severity: 'USAGE' },
          ],
        }),
      },
    });
    const text = verdicts[0]?.lines.join('\n') ?? '';
    assert.match(text, /W-LOWER/);
    assert.doesNotMatch(text, /I-INFO/);
    assert.doesNotMatch(text, /U-USAGE/);
  });

  test('場所は「パス:行」。行は1から数え、わからない（-1）ときや 0 のときは、パスだけを示す。場所がなければ、何も示さない', () => {
    const lineOf = (line: number): string => {
      const { verdicts } = verify({
        ...GOOD_REPORTS,
        'F-03.epub': {
          status: 0,
          report: reportJson({
            warnings: 1,
            messages: [{ id: 'OPF-099', severity: 'WARNING', path: 'EPUB/b.xhtml', line }],
          }),
        },
      });
      return verdicts[0]?.lines[1] ?? '';
    };
    assert.equal(lineOf(-1), '    WARNING OPF-099 EPUB/b.xhtml：OPF-099 の説明');
    assert.equal(lineOf(0), '    WARNING OPF-099 EPUB/b.xhtml：OPF-099 の説明');
    assert.equal(lineOf(1), '    WARNING OPF-099 EPUB/b.xhtml:1：OPF-099 の説明');
    assert.equal(lineOf(120), '    WARNING OPF-099 EPUB/b.xhtml:120：OPF-099 の説明');

    // 場所の配列が空、または、パスが空のとき
    for (const locations of [[], [{ path: '', line: 5, column: 1 }]]) {
      const report = {
        ...(reportJson({ warnings: 1 }) as object),
        messages: [{ ID: 'OPF-099', severity: 'WARNING', message: '場所なし', locations }],
      };
      const { verdicts } = verify({ ...GOOD_REPORTS, 'F-03.epub': { status: 0, report } });
      assert.equal(verdicts[0]?.lines[1], '    WARNING OPF-099：場所なし');
    }
  });

  test('致命的なエラーも、エラーの件数に数える（エラー 2 ＝ エラー 1 件と致命的 1 件）', () => {
    const { verdicts } = verify({
      ...GOOD_REPORTS,
      'F-03.epub': {
        status: 1,
        report: reportJson({
          fatal: 1,
          errors: 1,
          messages: [
            { id: 'F-001', severity: 'FATAL' },
            { id: 'E-001', severity: 'ERROR' },
          ],
        }),
      },
    });
    assert.equal(verdicts[0]?.lines[0], '✘ F-03：エラー 2、警告 0');
  });

  test('正常本にエラーがあれば、不合格。エラーのID・場所・本文を示す（警告は合否に使わない）', () => {
    const { verdicts } = verify({
      ...GOOD_REPORTS,
      'F-03.epub': {
        status: 1,
        report: reportJson({
          errors: 1,
          warnings: 1,
          messages: [
            {
              id: 'RSC-005',
              severity: 'ERROR',
              message: '要素が許されない',
              path: 'EPUB/c.xhtml',
              line: 3,
            },
            { id: 'OPF-099', severity: 'WARNING' },
          ],
        }),
      },
    });
    const [fixture] = verdicts;
    assert.ok(fixture);
    assert.equal(fixture.ok, false);
    // 見出し、エラー、警告の順
    assert.deepEqual(fixture.lines, [
      '✘ F-03：エラー 1、警告 1',
      '    ERROR RSC-005 EPUB/c.xhtml:3：要素が許されない',
      '    WARNING OPF-099 EPUB/package.opf：OPF-099 の説明',
    ]);
    assert.equal(verdicts[1]?.ok, true);
  });

  test('正常本は、レポートにエラーがなくても、終了コードが 0 でなければ、不合格。そのことを示す', () => {
    const { verdicts } = verify({
      ...GOOD_REPORTS,
      'F-03.epub': { status: 2, report: reportJson() },
    });
    const [fixture] = verdicts;
    assert.ok(fixture);
    assert.equal(fixture.ok, false);
    assert.match(fixture.lines.join('\n'), /終了コードが 0 ではありません（2）/);
  });

  test('エラーがあって不合格のときは、終了コードの食い違いを、わざわざ示さない', () => {
    const { verdicts } = verify({
      ...GOOD_REPORTS,
      'F-03.epub': {
        status: 1,
        report: reportJson({ errors: 1, messages: [{ id: 'RSC-005', severity: 'ERROR' }] }),
      },
    });
    assert.doesNotMatch(verdicts[0]?.lines.join('\n') ?? '', /終了コード/);
  });

  test('壊した本が、エラーを報告しなければ、不合格（検査が常に合格する設定になっていないか、確かめる）', () => {
    const { verdicts } = verify({
      ...GOOD_REPORTS,
      'control-no-mimetype.epub': { status: 0, report: reportJson() },
    });
    const control = verdicts[1];
    assert.ok(control);
    assert.equal(control.ok, false);
    assert.deepEqual(control.lines, [
      '✘ control-no-mimetype（壊した本）：エラーを報告しなかった。検査が、何も見ていないかもしれない' +
        '（想定したエラー：PKG-006。mimetype の項目がない）',
    ]);
  });

  test('壊した本が、想定と違うエラーだけを報告したときも、不合格。報告されたエラーのIDを示す', () => {
    const { verdicts } = verify({
      ...GOOD_REPORTS,
      'control-no-mimetype.epub': {
        status: 1,
        report: reportJson({
          errors: 2,
          messages: [
            { id: 'RSC-001', severity: 'ERROR' },
            { id: 'OPF-002', severity: 'ERROR' },
          ],
        }),
      },
    });
    const control = verdicts[1];
    assert.ok(control);
    assert.equal(control.ok, false);
    assert.deepEqual(control.lines, [
      '✘ control-no-mimetype（壊した本）：想定したエラー PKG-006 が報告されなかった（mimetype の項目がない）',
      '    報告されたエラー：RSC-001、OPF-002',
    ]);
  });

  test('報告されたエラーのIDは、同じものを1つにまとめて示す', () => {
    const { verdicts } = verify({
      ...GOOD_REPORTS,
      'control-no-mimetype.epub': {
        status: 1,
        report: reportJson({
          errors: 3,
          messages: [
            { id: 'RSC-001', severity: 'ERROR' },
            { id: 'OPF-002', severity: 'ERROR' },
            { id: 'RSC-001', severity: 'ERROR' },
          ],
        }),
      },
    });
    assert.equal(verdicts[1]?.lines[1], '    報告されたエラー：RSC-001、OPF-002');
  });

  test('壊した本が、想定したエラーを致命的なエラー（FATAL）として報告しても、合格', () => {
    const { verdicts } = verify({
      ...GOOD_REPORTS,
      'control-no-mimetype.epub': {
        status: 1,
        report: reportJson({ fatal: 1, messages: [{ id: 'PKG-006', severity: 'FATAL' }] }),
      },
    });
    assert.equal(verdicts[1]?.ok, true);
  });

  test('想定したIDが、警告として出ただけなら、壊した本の合格にはならない', () => {
    const { verdicts } = verify({
      ...GOOD_REPORTS,
      'control-no-mimetype.epub': {
        status: 1,
        report: reportJson({
          errors: 1,
          messages: [
            { id: 'PKG-006', severity: 'WARNING' },
            { id: 'RSC-001', severity: 'ERROR' },
          ],
        }),
      },
    });
    assert.equal(verdicts[1]?.ok, false);
  });

  test('壊した本の説明（defect）と想定したIDを、結果に示す', () => {
    const { verdicts } = verify(GOOD_REPORTS);
    const text = verdicts[1]?.lines.join('\n') ?? '';
    assert.match(text, /PKG-006/);
    assert.match(text, /mimetype の項目がない/);
  });

  test('本のファイルがなければ、例外にする（ファイル名を示す）', () => {
    const directory = freshDirectory();
    writeBooks(directory);
    rmSync(join(directory, 'F-03.epub'));
    assert.throws(
      () =>
        verifyManifest({
          directory,
          manifest: parseManifest(
            JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8')),
          ),
          jar: 'j',
          run: javaByBook(GOOD_REPORTS).run,
        }),
      /F-03\.epub/,
    );
  });

  test('java が動かせなければ、その時点で例外にする（あとの本の検査へ進まない）', () => {
    const directory = freshDirectory();
    writeBooks(directory);
    const java = recorder(() => ({
      status: null,
      stdout: '',
      stderr: '',
      error: Object.assign(new Error('x'), { code: 'ENOENT' }),
    }));
    assert.throws(
      () =>
        verifyManifest({
          directory,
          manifest: parseManifest(
            JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8')),
          ),
          jar: 'j',
          run: java.run,
        }),
      /java が見つかりません/,
    );
    assert.equal(java.calls.length, 1);
  });
});

describe('parseOptions（引数）', () => {
  test('引数なしなら、本のフォルダと道具のフォルダは、既定の場所', () => {
    assert.deepEqual(parseOptions([]), {
      directory: DEFAULT_FIXTURES_DIRECTORY,
      toolsDirectory: DEFAULT_TOOLS_DIRECTORY,
    });
  });

  test('--dir と --tools で、場所を決める（相対の場所は、いまのフォルダからの場所として、絶対にする）', () => {
    assert.deepEqual(parseOptions(['--dir', 'x/y']), {
      directory: resolve('x/y'),
      toolsDirectory: DEFAULT_TOOLS_DIRECTORY,
    });
    assert.deepEqual(parseOptions(['--tools', '/tmp/t']), {
      directory: DEFAULT_FIXTURES_DIRECTORY,
      toolsDirectory: resolve('/tmp/t'),
    });
    assert.deepEqual(parseOptions(['--dir', 'a', '--tools', 'b']), {
      directory: resolve('a'),
      toolsDirectory: resolve('b'),
    });
  });

  test('知らない引数、値のない --dir・--tools、余分な位置引数は、例外にする（黙って既定の場所を使わない）', () => {
    assert.throws(() => parseOptions(['--unknown']));
    assert.throws(() => parseOptions(['--dir']));
    assert.throws(() => parseOptions(['--tools']));
    assert.throws(() => parseOptions(['extra']), /引数/);
    assert.throws(() => parseOptions(['--dir', 'a', 'extra']), /引数/);
  });
});

describe('main（コマンド）', () => {
  const archive = Buffer.from('配布物の代わりのバイト列');
  const pin: EpubcheckPin = {
    version: '9.9.9',
    url: 'https://example.invalid/epubcheck-9.9.9.zip',
    sha256: sha256Hex(archive),
  };

  interface Setup {
    readonly directory: string;
    readonly tools: string;
    readonly jar: string;
    readonly logs: string[];
    readonly errors: string[];
    readonly urls: string[];
    readonly environment: Environment;
    readonly commands: Call[];
  }

  /**
   * 本のフォルダと、道具のフォルダを用意する。既定では、展開済みの EPUBCheck（偽の jar）がある。
   * install: false なら、ない。そのとき、取得は archive を返し、unzip は、決まった構成を作る。
   */
  function setup(
    reports: Record<string, { status: number; report: unknown }> = GOOD_REPORTS,
    options: { install?: boolean; bytes?: Uint8Array } = {},
  ): Setup {
    const directory = freshDirectory();
    const tools = join(freshDirectory(), 'tools');
    const jar = join(tools, 'epubcheck-9.9.9', 'epubcheck.jar');
    writeBooks(directory);
    if (options.install !== false) {
      mkdirSync(dirname(jar), { recursive: true });
      writeFileSync(jar, 'jar');
    }
    const logs: string[] = [];
    const errors: string[] = [];
    const urls: string[] = [];
    const java = javaByBook(reports);
    const commands: Call[] = [];
    const environment: Environment = {
      fetchArchive: (url) => {
        urls.push(url);
        return Promise.resolve(options.bytes ?? archive);
      },
      run: (command, args) => {
        commands.push({ command, args: [...args] });
        if (command === 'unzip') {
          const folder = join(args[3] ?? '', 'epubcheck-9.9.9');
          mkdirSync(folder, { recursive: true });
          writeFileSync(join(folder, 'epubcheck.jar'), 'jar');
          return OK;
        }
        return java.run(command, args);
      },
      pin,
      log: (message) => logs.push(message),
      error: (message) => errors.push(message),
    };
    return { directory, tools, jar, logs, errors, urls, environment, commands };
  }

  const javaCalls = (s: Setup): Call[] => s.commands.filter((call) => call.command === 'java');

  test('すべて合格なら、終了コード0。EPUBCheck の場所と、本ごとの結果、集計を出力する。取得はしない', async () => {
    const s = setup();
    const status = await main(['--dir', s.directory, '--tools', s.tools], s.environment);
    assert.equal(status, 0, s.errors.join('\n'));
    assert.deepEqual(s.logs, [
      `EPUBCheck 9.9.9：${s.jar}`,
      '✔ F-03：エラー 0、警告 0',
      '✔ control-no-mimetype（壊した本）：想定どおり PKG-006 を報告した（mimetype の項目がない）',
      'すべて想定どおりでした（正常本 1 冊、壊した本 1 冊）',
    ]);
    assert.deepEqual(s.errors, []);
    assert.deepEqual(s.urls, []);
    assert.equal(javaCalls(s).length, 2);
    assert.equal(javaCalls(s)[0]?.args[1], s.jar);
  });

  test('EPUBCheck がなければ、固定した URL から取得して、照合し、展開して、使う。取得して展開したことを出力する', async () => {
    const s = setup(GOOD_REPORTS, { install: false });
    const status = await main(['--dir', s.directory, '--tools', s.tools], s.environment);
    assert.equal(status, 0, s.errors.join('\n'));
    assert.deepEqual(s.urls, [pin.url]);
    assert.equal(s.logs[0], `EPUBCheck 9.9.9 を取得して、展開しました：${s.jar}`);
    assert.equal(javaCalls(s)[0]?.args[1], s.jar);
    assert.ok(existsSync(s.jar));
  });

  test('照合が合わなければ、終了コード1。展開も、検査もしない', async () => {
    const s = setup(GOOD_REPORTS, { install: false, bytes: Buffer.from('すり替えられた配布物') });
    const status = await main(['--dir', s.directory, '--tools', s.tools], s.environment);
    assert.equal(status, 1);
    assert.deepEqual(s.errors.length, 1);
    assert.match(s.errors[0] ?? '', /^エラー：SHA-256が合いません/);
    assert.deepEqual(s.commands, []);
    assert.deepEqual(existsSync(s.tools) ? readdirSync(s.tools) : [], []);
  });

  test('正常本にエラーがあれば、終了コード1。不合格の本と、エラーの中身を出力し、不合格の本の名前を標準エラーに出す', async () => {
    const s = setup({
      ...GOOD_REPORTS,
      'F-03.epub': {
        status: 1,
        report: reportJson({
          errors: 1,
          messages: [
            {
              id: 'RSC-005',
              severity: 'ERROR',
              message: '要素が許されない',
              path: 'EPUB/c.xhtml',
              line: 3,
            },
          ],
        }),
      },
    });
    const status = await main(['--dir', s.directory, '--tools', s.tools], s.environment);
    assert.equal(status, 1);
    assert.deepEqual(s.logs.slice(1, 4), [
      '✘ F-03：エラー 1、警告 0',
      '    ERROR RSC-005 EPUB/c.xhtml:3：要素が許されない',
      '✔ control-no-mimetype（壊した本）：想定どおり PKG-006 を報告した（mimetype の項目がない）',
    ]);
    assert.ok(!s.logs.some((line) => line.startsWith('すべて想定どおり')));
    assert.deepEqual(s.errors, ['エラー：想定と違う本があります：F-03']);
  });

  test('集計は、正常本と壊した本の冊数を、それぞれ示す', async () => {
    const s = setup({ ...GOOD_REPORTS, 'F-04.epub': { status: 0, report: reportJson() } });
    writeFileSync(join(s.directory, 'F-04.epub'), 'f04');
    writeFileSync(
      join(s.directory, 'manifest.json'),
      JSON.stringify({
        fixtures: [
          { id: 'F-03', epub: 'F-03.epub' },
          { id: 'F-04', epub: 'F-04.epub' },
        ],
        controls: [
          {
            id: 'control-no-mimetype',
            epub: 'control-no-mimetype.epub',
            defect: 'mimetype の項目がない',
            expectedErrorId: 'PKG-006',
          },
        ],
      }),
    );
    const status = await main(['--dir', s.directory, '--tools', s.tools], s.environment);
    assert.equal(status, 0, s.errors.join('\n'));
    assert.equal(s.logs.at(-1), 'すべて想定どおりでした（正常本 2 冊、壊した本 1 冊）');
    assert.deepEqual(
      javaCalls(s).map((call) => basename(call.args[2] ?? '')),
      ['F-03.epub', 'F-04.epub', 'control-no-mimetype.epub'],
    );
  });

  test('壊した本がエラーを報告しなければ、終了コード1', async () => {
    const s = setup({
      ...GOOD_REPORTS,
      'control-no-mimetype.epub': { status: 0, report: reportJson() },
    });
    const status = await main(['--dir', s.directory, '--tools', s.tools], s.environment);
    assert.equal(status, 1);
    assert.match(s.logs.join('\n'), /✘ control-no-mimetype/);
    assert.deepEqual(s.errors, ['エラー：想定と違う本があります：control-no-mimetype']);
  });

  test('想定と違う本が複数あれば、名前を「、」でつないで示す。どれも、途中で止めずに検査する', async () => {
    const s = setup({
      'F-03.epub': {
        status: 1,
        report: reportJson({ errors: 1, messages: [{ id: 'RSC-005', severity: 'ERROR' }] }),
      },
      'control-no-mimetype.epub': { status: 0, report: reportJson() },
    });
    const status = await main(['--dir', s.directory, '--tools', s.tools], s.environment);
    assert.equal(status, 1);
    assert.equal(javaCalls(s).length, 2);
    assert.deepEqual(s.errors, ['エラー：想定と違う本があります：F-03、control-no-mimetype']);
  });

  test('Error でない値が投げられても、文字にして、標準エラーに出す', async () => {
    const s = setup(GOOD_REPORTS, { install: false });
    // Promise.reject は、Error でない値を lint が許さない。then を持つ値で、文字列の拒否を作る
    const rejectedWithString = {
      then: (_resolve: unknown, reject: (reason: unknown) => void) => {
        reject('文字列のまま投げられた失敗');
      },
    } as unknown as Promise<Uint8Array>;
    const environment: Environment = {
      ...s.environment,
      fetchArchive: () => rejectedWithString,
    };
    const status = await main(['--dir', s.directory, '--tools', s.tools], environment);
    assert.equal(status, 1);
    assert.deepEqual(s.errors, ['エラー：文字列のまま投げられた失敗']);
  });

  test('一覧（manifest.json）がなければ、終了コード1。先に生成するよう案内する。取得も検査もしない', async () => {
    const s = setup(GOOD_REPORTS, { install: false });
    rmSync(join(s.directory, 'manifest.json'));
    const status = await main(['--dir', s.directory, '--tools', s.tools], s.environment);
    assert.equal(status, 1);
    assert.equal(s.errors.length, 1);
    assert.match(s.errors[0] ?? '', /^エラー：一覧（.*manifest\.json）がありません/);
    assert.match(s.errors[0] ?? '', /node tests\/fixtures\/build\/main\.ts/);
    assert.deepEqual(s.urls, []);
    assert.deepEqual(s.commands, []);
  });

  test('一覧が JSON として読めなければ、終了コード1', async () => {
    const s = setup();
    writeFileSync(join(s.directory, 'manifest.json'), '{ 壊れた');
    const status = await main(['--dir', s.directory, '--tools', s.tools], s.environment);
    assert.equal(status, 1);
    assert.match(
      s.errors.join('\n'),
      /^エラー：一覧（.*manifest\.json）が JSON として読めません：/,
    );
    assert.deepEqual(s.commands, []);
  });

  test('一覧の形が想定と違えば、終了コード1', async () => {
    const s = setup();
    writeFileSync(
      join(s.directory, 'manifest.json'),
      JSON.stringify({ fixtures: [], controls: [] }),
    );
    const status = await main(['--dir', s.directory, '--tools', s.tools], s.environment);
    assert.equal(status, 1);
    assert.match(s.errors.join('\n'), /^エラー：一覧（manifest\.json）の形が想定と違います/);
    assert.deepEqual(s.commands, []);
  });

  test('本のファイルがなければ、終了コード1', async () => {
    const s = setup();
    rmSync(join(s.directory, 'F-03.epub'));
    const status = await main(['--dir', s.directory, '--tools', s.tools], s.environment);
    assert.equal(status, 1);
    assert.match(s.errors.join('\n'), /^エラー：本のファイルがありません：.*F-03\.epub/);
  });

  test('引数が不正なら、何もせずに、終了コード1', async () => {
    for (const args of [['--unknown'], ['--dir'], ['extra'], ['--dir', 'a', 'extra']]) {
      const s = setup();
      const status = await main(args, s.environment);
      assert.equal(status, 1, args.join(' '));
      assert.equal(s.errors.length, 1);
      assert.match(s.errors[0] ?? '', /^エラー：/);
      assert.deepEqual(s.commands, []);
    }
  });

  test('例外の理由に原因（cause）が付いていても、標準エラーには、メッセージだけを出す（原因の言い直しを重ねない）', async () => {
    const s = setup();
    writeFileSync(join(s.directory, 'manifest.json'), '{ 壊れた');
    await main(['--dir', s.directory, '--tools', s.tools], s.environment);
    // JSON.parse の言い分は、メッセージに1回だけ入っている。原因（cause）としても付いているが、重ねて出さない
    assert.deepEqual(s.errors, [
      `エラー：一覧（${join(s.directory, 'manifest.json')}）が JSON として読めません：${jsonErrorMessage('{ 壊れた')}`,
    ]);
  });
});

describe('REAL_ENVIRONMENT（本物の接点）', () => {
  test('取得は fetchArchive、実行は runCommand、固定は EPUBCHECK_PIN', () => {
    assert.equal(REAL_ENVIRONMENT.fetchArchive, fetchArchive);
    assert.equal(REAL_ENVIRONMENT.run, runCommand);
    assert.equal(REAL_ENVIRONMENT.pin, EPUBCHECK_PIN);
  });

  test('log は標準出力へ、error は標準エラーへ出す', (context) => {
    const log = context.mock.method(console, 'log', () => undefined);
    const error = context.mock.method(console, 'error', () => undefined);
    REAL_ENVIRONMENT.log('出力');
    REAL_ENVIRONMENT.error('エラー出力');
    assert.deepEqual(
      log.mock.calls.map((call) => call.arguments),
      [['出力']],
    );
    assert.deepEqual(
      error.mock.calls.map((call) => call.arguments),
      [['エラー出力']],
    );
  });
});

describe('コマンドとして動かす（node scripts/epubcheck.ts）', () => {
  const scriptPath = join(import.meta.dirname, 'epubcheck.ts');

  /**
   * 偽の java（シェルスクリプト）を置いたフォルダ。--json で渡された場所に、EPUB の名前に応じた
   * レポートを書く。本物の EPUBCheck と Java は、ここでは動かさない。
   */
  function fakeJavaDirectory(reports: { fixture: unknown; control: unknown }): string {
    const directory = freshDirectory();
    const fixtureReport = join(directory, 'fixture.json');
    const controlReport = join(directory, 'control.json');
    writeFileSync(fixtureReport, JSON.stringify(reports.fixture));
    writeFileSync(controlReport, JSON.stringify(reports.control));
    writeFileSync(
      join(directory, 'java'),
      [
        '#!/bin/sh',
        'case "$(basename "$3")" in',
        `  control-*) cp '${controlReport}' "$5" ;;`,
        `  *) cp '${fixtureReport}' "$5" ;;`,
        'esac',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
    return directory;
  }

  /** 展開済みの EPUBCheck（偽の jar）がある道具のフォルダ。版は、このファイルに固定した版。 */
  function installedTools(): string {
    const tools = join(freshDirectory(), 'tools');
    mkdirSync(join(tools, `epubcheck-${EPUBCHECK_VERSION}`), { recursive: true });
    writeFileSync(join(tools, `epubcheck-${EPUBCHECK_VERSION}`, 'epubcheck.jar'), 'jar');
    return tools;
  }

  function run(args: string[], fakeJava: string) {
    return spawnSync(process.execPath, [scriptPath, ...args], {
      env: { ...process.env, PATH: `${fakeJava}${delimiter}${process.env.PATH ?? ''}` },
      encoding: 'utf8',
    });
  }

  const goodFixture = reportJson();
  const goodControl = reportJson({
    errors: 1,
    messages: [{ id: 'PKG-006', severity: 'ERROR', message: 'mimetype がない' }],
  });

  test('すべて想定どおりなら、終了コード 0。結果を標準出力に出す', () => {
    const directory = freshDirectory();
    writeBooks(directory);
    const result = run(
      ['--dir', directory, '--tools', installedTools()],
      fakeJavaDirectory({ fixture: goodFixture, control: goodControl }),
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /✔ F-03：エラー 0、警告 0/);
    assert.match(result.stdout, /✔ control-no-mimetype（壊した本）/);
    assert.match(result.stdout, /すべて想定どおりでした/);
    assert.equal(result.stderr, '');
  });

  test('想定と違う本があれば、終了コード 1。理由を標準エラーに出す', () => {
    const directory = freshDirectory();
    writeBooks(directory);
    const result = run(
      ['--dir', directory, '--tools', installedTools()],
      fakeJavaDirectory({ fixture: goodControl, control: goodControl }),
    );
    assert.equal(result.status, 1);
    assert.match(result.stdout, /✘ F-03/);
    assert.match(result.stderr, /^エラー：想定と違う本があります：F-03/);
  });

  test('一覧がなければ、終了コード 1。先に生成するよう、標準エラーに出す', () => {
    const result = run(
      ['--dir', freshDirectory(), '--tools', installedTools()],
      fakeJavaDirectory({ fixture: goodFixture, control: goodControl }),
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /manifest\.json/);
    assert.match(result.stderr, /tests\/fixtures\/build\/main\.ts/);
  });

  test('引数が不正なら、終了コード 1', () => {
    const result = run(
      ['--unknown'],
      fakeJavaDirectory({ fixture: goodFixture, control: goodControl }),
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^エラー：/);
  });
});
