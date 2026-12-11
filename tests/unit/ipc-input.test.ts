import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  EXTERNAL_URL_MAX_LENGTH,
  FILE_NAME_MAX_LENGTH,
  TOKEN_PATTERN,
} from '../../src/shared/constants.ts';
import { IPC_INVOKE_CHANNELS, IPC_PUSH_CHANNELS } from '../../src/shared/ipc/channels.ts';
import type { IpcInvokeChannel } from '../../src/shared/ipc/channels.ts';
import type { IpcInput } from '../../src/shared/ipc/contract.ts';
import {
  IPC_INPUT_PARSERS,
  IPC_PUSH_PARSERS,
  parseIpcInput,
  parseIpcPush,
} from '../../src/shared/ipc/input.ts';
import type { ValidationError } from '../../src/shared/types/errors.ts';
import type {
  AnnotationId,
  BookId,
  BookmarkId,
  Cfi,
  IsoDateTime,
} from '../../src/shared/types/ids.ts';
import {
  parseImportSource,
  parseOpenSource,
  parseSaveTarget,
} from '../../src/shared/types/import.ts';

// IPC の入力の検証（詳細設計§6.4。M2-05a）。画面から届く値は、信頼しない。経路ごとに、正しい入力が通り、
// 不正な入力（型の違い、欠け、規則違反）が、入力の値を含まない VALIDATION で断られることを確かめる。

const BOOK_ID = 'a'.repeat(64) as BookId;
const TOKEN = '0123456789abcdef0123456789abcdef';
const CFI = 'epubcfi(/6/4!/4/2/1:0)' as Cfi;
const AT = '2026-12-11T09:30:00.000Z' as IsoDateTime;
const BOOKMARK_ID = '3b241101-e2bb-4255-8caf-4136c566a962' as BookmarkId;
const ANNOTATION_ID = '9b2c6d7e-0f43-4a8f-bd1a-5c0f6a2e7d11' as AnnotationId;
const MARKER = 'SECRET-MARKER-91ab';
const URL_PREFIX = 'https://example.com/';
// 上限の値は、設計書の値（詳細設計§6.4・§13）を、ここに書いて固定する。定数をそのまま使うと、定数を書き換えても、境界の試験が、一緒に動いて通ってしまう
const NAME_MAX_LENGTH = 255;
const URL_MAX_LENGTH = 2048;
const MIN_REFUSED_CASES = 40; // 目印の試験で、断られた件数の、最低の数（試験が空振りしていないことの確認）

// 経路ごとの、正しい入力。型 `{ [C in IpcInvokeChannel]: IpcInput<C> }` が、経路の抜け・入力の型の違いを、コンパイル時に止める。
const VALID: { readonly [C in IpcInvokeChannel]: IpcInput<C> } = {
  'library:load': undefined,
  'library:markOpened': { bookId: BOOK_ID, at: AT },
  'library:delete': { bookId: BOOK_ID },
  'settings:load': undefined,
  'settings:save': { ...DEFAULT_SETTINGS },
  'userdata:load': { bookId: BOOK_ID },
  'userdata:savePosition': {
    bookId: BOOK_ID,
    position: { cfi: CFI, progress: 0.25, chapterTitle: null, updatedAt: AT },
  },
  'userdata:upsertBookmark': {
    bookId: BOOK_ID,
    bookmark: { id: BOOKMARK_ID, cfi: CFI, label: '', chapterTitle: '一', createdAt: AT },
  },
  'userdata:deleteBookmark': { bookId: BOOK_ID, id: BOOKMARK_ID },
  'userdata:upsertHighlight': {
    bookId: BOOK_ID,
    highlight: {
      id: ANNOTATION_ID,
      cfi: CFI,
      text: '吾輩は猫である。',
      color: 'pink',
      note: '',
      chapterTitle: null,
      createdAt: AT,
      updatedAt: AT,
    },
  },
  'userdata:deleteHighlight': { bookId: BOOK_ID, id: ANNOTATION_ID },
  'import:pick': undefined,
  'import:fromPaths': { paths: ['/Users/me/Books/a.epub', '/Users/me/Books/b.epub'] },
  'import:run': { sources: [{ kind: 'token', token: TOKEN }] },
  'backup:pickZip': undefined,
  'backup:pickSave': { suggestedName: 'reader-backup.zip' },
  'backup:export': { target: { kind: 'token', token: TOKEN } },
  'backup:restore': { source: { kind: 'token', token: TOKEN } },
  'file:pickSave': { kind: 'markdown', suggestedName: '吾輩は猫である.md' },
  'file:writeText': { target: { kind: 'token', token: TOKEN }, text: '# 見出し\n本文' },
  'shell:openExternal': { url: 'https://example.com/a?b=1#c' },
  'shell:showDataFolder': undefined,
  'app:dataFolderPath': undefined,
  'lifecycle:flushDone': { requestId: 1 },
};

const NO_INPUT_CHANNELS = IPC_INVOKE_CHANNELS.filter((channel) => VALID[channel] === undefined);
const OBJECT_CHANNELS = IPC_INVOKE_CHANNELS.filter((channel) => VALID[channel] !== undefined);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const errorOf = (channel: IpcInvokeChannel, payload: unknown): ValidationError => {
  const result = parseIpcInput(channel, payload);
  expect(result.ok, `${channel} は断られるはず`).toBe(false);
  if (result.ok) throw new Error('通ってはいけない');
  expect(result.error.code).toBe('VALIDATION');
  return result.error;
};

/** 入力の 1 項目を、置き換える（`undefined` は、項目を取り除く） */
const withField = (channel: IpcInvokeChannel, name: string, value: unknown): unknown => {
  const base = VALID[channel];
  if (!isRecord(base)) throw new Error(`${channel} は、項目を持たない`);
  const copy: Record<string, unknown> = { ...base };
  if (value === undefined) Reflect.deleteProperty(copy, name);
  else copy[name] = value;
  return copy;
};

const bookIdChannels = OBJECT_CHANNELS.filter((channel) => {
  const input = VALID[channel];
  return isRecord(input) && 'bookId' in input;
});

describe('経路の一覧', () => {
  it('呼び出し 24 と、通知 1（lifecycle:flushRequest）。名前に重複がない', () => {
    expect(IPC_INVOKE_CHANNELS).toHaveLength(24);
    expect(new Set(IPC_INVOKE_CHANNELS).size).toBe(IPC_INVOKE_CHANNELS.length);
    expect(IPC_PUSH_CHANNELS).toStrictEqual(['lifecycle:flushRequest']);
    for (const channel of [...IPC_INVOKE_CHANNELS, ...IPC_PUSH_CHANNELS]) {
      expect(channel).toMatch(/^[a-z]+:[a-zA-Z]+$/);
    }
  });

  it('呼び出しの経路すべてに、検証関数がある（抜けも、余りもない）', () => {
    expect(Object.keys(IPC_INPUT_PARSERS).sort()).toStrictEqual([...IPC_INVOKE_CHANNELS].sort());
    expect(Object.keys(VALID).sort()).toStrictEqual([...IPC_INVOKE_CHANNELS].sort());
  });

  it('通知の経路すべてに、検証関数がある（抜けも、余りもない）', () => {
    expect(Object.keys(IPC_PUSH_PARSERS).sort()).toStrictEqual([...IPC_PUSH_CHANNELS].sort());
  });

  it('上限の定数が、設計書の値（ファイル名 255、外部リンク 2048）と同じ', () => {
    expect(FILE_NAME_MAX_LENGTH).toBe(NAME_MAX_LENGTH);
    expect(EXTERNAL_URL_MAX_LENGTH).toBe(URL_MAX_LENGTH);
  });

  it('入力のない経路が 6、入力のある経路が 18', () => {
    expect([...NO_INPUT_CHANNELS].sort()).toStrictEqual(
      [
        'app:dataFolderPath',
        'backup:pickZip',
        'import:pick',
        'library:load',
        'settings:load',
        'shell:showDataFolder',
      ].sort(),
    );
    expect(OBJECT_CHANNELS).toHaveLength(18);
  });
});

describe('入力のない経路', () => {
  it('undefined だけが通り、null・{}・0・空文字・配列・false は断られる', () => {
    for (const channel of NO_INPUT_CHANNELS) {
      expect(parseIpcInput(channel, undefined), channel).toStrictEqual({
        ok: true,
        value: undefined,
      });
      for (const payload of [null, {}, 0, '', [], false, 'x']) {
        expect(errorOf(channel, payload).detail, channel).not.toBe('');
      }
    }
  });
});

describe('入力のある経路（共通の規則）', () => {
  it('正しい入力が通り、返すのは、同じ中身の新しいオブジェクト', () => {
    for (const channel of OBJECT_CHANNELS) {
      const result = parseIpcInput(channel, VALID[channel]);
      expect(result, channel).toStrictEqual({ ok: true, value: VALID[channel] });
      if (result.ok) expect(result.value, channel).not.toBe(VALID[channel]);
    }
  });

  it('オブジェクトでない入力（undefined・null・数・文字列・真偽値・配列・項目を持つ配列）は断られる', () => {
    for (const channel of OBJECT_CHANNELS) {
      const arrayWithFields: unknown = Object.assign([], VALID[channel]);
      for (const payload of [undefined, null, 42, 'text', true, [], arrayWithFields]) {
        expect(errorOf(channel, payload).code, channel).toBe('VALIDATION');
      }
    }
  });

  it('複数の項目が不正なとき、並びの先頭の項目の名前で断る（入力の項目の並びには、よらない）', () => {
    for (const channel of OBJECT_CHANNELS) {
      const names = Object.keys(VALID[channel] as object);
      const first = names[0];
      if (first === undefined) throw new Error(`${channel} は、項目を持つはず`);
      // すべての項目が欠けた入力と、すべての項目が不正な値の入力（項目の並びは、逆）
      const reversedBad: Record<string, unknown> = {};
      for (const name of [...names].reverse()) reversedBad[name] = null;
      for (const payload of [{}, reversedBad]) {
        expect(errorOf(channel, payload).detail.startsWith(`${first}:`), channel).toBe(true);
      }
    }
  });

  it('配列の中の要素も、知らない項目を写さず、検証した新しいオブジェクトにして返す', () => {
    const source = { kind: 'token', token: TOKEN, path: '/etc/passwd', extra: 1 };
    const result = parseIpcInput('import:run', { sources: [source] });
    expect(result).toStrictEqual({
      ok: true,
      value: { sources: [{ kind: 'token', token: TOKEN }] },
    });
    if (result.ok) expect(result.value.sources[0]).not.toBe(source);
  });

  it('項目が欠けると断られ、型の違う値（null・真偽値・配列・空のオブジェクト）も断られる。項目の名前が分かる', () => {
    for (const channel of OBJECT_CHANNELS) {
      const input = VALID[channel];
      if (!isRecord(input)) continue;
      for (const field of Object.keys(input)) {
        for (const value of [undefined, null, true, [], {}]) {
          const error = errorOf(channel, withField(channel, field, value));
          expect(error.detail.startsWith(`${field}:`), `${channel}.${field}: ${error.detail}`).toBe(
            true,
          );
        }
      }
    }
  });

  it('知らない項目と、__proto__ は、返す値に写らない', () => {
    for (const channel of OBJECT_CHANNELS) {
      const polluted: unknown = JSON.parse(
        `{"__proto__": {"polluted": true}, "extra": 1, ${JSON.stringify(VALID[channel]).slice(1)}`,
      );
      const result = parseIpcInput(channel, polluted);
      expect(result, channel).toStrictEqual({ ok: true, value: VALID[channel] });
      if (result.ok && isRecord(result.value)) {
        expect(Object.getPrototypeOf(result.value), channel).toBe(Object.prototype);
        expect(Reflect.get(result.value, 'polluted'), channel).toBeUndefined();
        expect(Reflect.get(result.value, 'extra'), channel).toBeUndefined();
      }
    }
  });

  it('継承した項目（プロトタイプの鎖の上）は、ないものとして扱い、断る', () => {
    for (const channel of OBJECT_CHANNELS) {
      const inheriting = Object.create(VALID[channel] as object) as unknown;
      expect(errorOf(channel, inheriting).code, channel).toBe('VALIDATION');
    }
  });

  it('不正な項目に、目印の文字列を入れても、detail に、その値が出ない', () => {
    let refused = 0;
    for (const channel of OBJECT_CHANNELS) {
      const input = VALID[channel];
      if (!isRecord(input)) continue;
      for (const [field, value] of Object.entries(input)) {
        // 目印を入れる形：そのまま、配列の中、token の項目つきの配列、入れ子の項目（position・target など）の 1 項目ずつ
        const candidates: unknown[] = [MARKER, [MARKER], [{ kind: MARKER, token: MARKER }]];
        if (isRecord(value)) {
          for (const key of Object.keys(value)) candidates.push({ ...value, [key]: MARKER });
        }
        for (const candidate of candidates) {
          const result = parseIpcInput(channel, withField(channel, field, candidate));
          // 自由な文字列の項目（text・label・note など）は、目印の文字列も、有効な値なので通る（長さの上限は、設計書にない）
          if (result.ok) continue;
          refused += 1;
          expect(result.error.detail, `${channel}.${field}`).not.toContain(MARKER);
        }
      }
    }
    // 何も断られなかったときに、通ってしまう試験にしない
    expect(refused).toBeGreaterThanOrEqual(MIN_REFUSED_CASES);
  });
});

describe('bookId を取る経路', () => {
  it('不正な bookId（大文字、63・65 文字、../x、改行つき、16進でない、数、配列、空）は、すべて断られる', () => {
    expect(bookIdChannels).toHaveLength(8);
    const invalidBookIds: unknown[] = [
      'A'.repeat(64),
      'a'.repeat(63),
      'a'.repeat(65),
      '../etc/passwd',
      `${'a'.repeat(63)}\n`,
      'g'.repeat(64),
      `${'a'.repeat(32)} ${'a'.repeat(31)}`,
      42,
      [BOOK_ID],
      '',
    ];
    for (const channel of bookIdChannels) {
      for (const bookId of invalidBookIds) {
        const error = errorOf(channel, withField(channel, 'bookId', bookId));
        expect(error.detail.startsWith('bookId:'), `${channel}: ${error.detail}`).toBe(true);
      }
    }
  });
});

describe('token を取る経路', () => {
  const tokenPaths: [IpcInvokeChannel, (token: unknown) => unknown][] = [
    ['import:run', (token) => withField('import:run', 'sources', [{ kind: 'token', token }])],
    ['backup:export', (token) => withField('backup:export', 'target', { kind: 'token', token })],
    ['backup:restore', (token) => withField('backup:restore', 'source', { kind: 'token', token })],
    ['file:writeText', (token) => withField('file:writeText', 'target', { kind: 'token', token })],
  ];

  it('形の違う token（大文字、31・33 文字、16進でない、改行つき、空、数、配列、null）は、断られる', () => {
    const invalidTokens: unknown[] = [
      TOKEN.toUpperCase(),
      TOKEN.slice(1),
      `${TOKEN}0`,
      'g'.repeat(32),
      `${TOKEN.slice(1)}\n`,
      '',
      42,
      [TOKEN],
      null,
      undefined,
    ];
    for (const [channel, build] of tokenPaths) {
      expect(parseIpcInput(channel, build(TOKEN)).ok, channel).toBe(true);
      for (const token of invalidTokens) {
        expect(errorOf(channel, build(token)).code, `${channel}: ${String(token)}`).toBe(
          'VALIDATION',
        );
      }
    }
    expect(TOKEN_PATTERN.test(TOKEN)).toBe(true);
  });

  it("kind が 'token' でない（path・大文字・欠け・数）、オブジェクトでない token は、断られる", () => {
    for (const [channel] of tokenPaths) {
      const withHandle = (handle: unknown): unknown => {
        if (channel === 'import:run') return withField(channel, 'sources', [handle]);
        if (channel === 'backup:restore') return withField(channel, 'source', handle);
        return withField(channel, 'target', handle);
      };
      for (const handle of [
        { kind: 'path', token: TOKEN },
        { kind: 'TOKEN', token: TOKEN },
        { token: TOKEN },
        { kind: 1, token: TOKEN },
        TOKEN,
        null,
        [],
      ]) {
        expect(
          errorOf(channel, withHandle(handle)).code,
          `${channel}: ${JSON.stringify(handle)}`,
        ).toBe('VALIDATION');
      }
    }
  });

  it('import:run の sources は、1 件以上の配列。途中の 1 件が不正でも、何番目かが分かって、断られる', () => {
    expect(errorOf('import:run', withField('import:run', 'sources', [])).detail).toMatch(
      /^sources:/,
    );
    expect(errorOf('import:run', withField('import:run', 'sources', 'x')).detail).toMatch(
      /^sources:/,
    );
    const sources = [
      { kind: 'token', token: TOKEN },
      { kind: 'token', token: 'bad' },
    ];
    expect(errorOf('import:run', withField('import:run', 'sources', sources)).detail).toMatch(
      /^sources: \[1\]/,
    );
  });

  it('parseImportSource・parseOpenSource・parseSaveTarget は、同じ形（token だけ）を、別の名前で受ける', () => {
    const handle = { kind: 'token', token: TOKEN, path: '/etc/passwd' };
    for (const parse of [parseImportSource, parseOpenSource, parseSaveTarget]) {
      expect(parse(handle)).toStrictEqual({ ok: true, value: { kind: 'token', token: TOKEN } });
      expect(parse({ kind: 'token', token: 'bad' }).ok).toBe(false);
      expect(parse(null).ok).toBe(false);
    }
  });
});

describe('import:fromPaths', () => {
  it('空の配列、配列でない値、空文字・相対パス・NUL を含む・文字列でない要素は、断られる', () => {
    for (const paths of [
      [],
      'x',
      null,
      [''],
      ['relative/a.epub'],
      ['/a\0b'],
      [42],
      ['/ok.epub', 'bad'],
    ]) {
      expect(
        errorOf('import:fromPaths', withField('import:fromPaths', 'paths', paths)).detail,
      ).toMatch(/^paths:/);
    }
    const detail = errorOf(
      'import:fromPaths',
      withField('import:fromPaths', 'paths', ['/ok.epub', 'bad']),
    ).detail;
    expect(detail).toMatch(/^paths: \[1\]/);
  });

  it('絶対パス（/ で始まる）は、日本語・空白を含んでも通る', () => {
    const paths = ['/Users/宮垣/本 のフォルダ/吾輩は猫である.epub'];
    expect(parseIpcInput('import:fromPaths', { paths })).toStrictEqual({
      ok: true,
      value: { paths },
    });
  });
});

describe('保存ダイアログの名前の候補', () => {
  const channels = ['backup:pickSave', 'file:pickSave'] as const;

  it('空、/ ・ \\ ・制御文字（改行・NUL・DEL）を含む名前、最大の長さを超える名前は、断られる', () => {
    const invalidNames: unknown[] = [
      '',
      'a/b',
      '../a',
      'a\\b',
      'a\0b',
      'a\nb',
      'a\tb',
      '\u007f',
      '\u0085',
      'a'.repeat(NAME_MAX_LENGTH + 1),
      42,
      null,
    ];
    for (const channel of channels) {
      for (const name of invalidNames) {
        const error = errorOf(channel, withField(channel, 'suggestedName', name));
        expect(error.detail.startsWith('suggestedName:'), `${channel}: ${error.detail}`).toBe(true);
      }
    }
  });

  it('最大の長さちょうど・日本語・空白つきは、通る', () => {
    for (const channel of channels) {
      for (const name of ['a'.repeat(NAME_MAX_LENGTH), '読書の記録 2026.zip', ' ']) {
        const input = withField(channel, 'suggestedName', name);
        expect(parseIpcInput(channel, input).ok, `${channel}: ${name}`).toBe(true);
      }
    }
  });

  it("file:pickSave の kind は 'markdown' だけ（backup・pdf・大文字・欠けは断られる）", () => {
    for (const kind of ['backup', 'pdf', 'Markdown', '', 1]) {
      expect(errorOf('file:pickSave', withField('file:pickSave', 'kind', kind)).detail).toMatch(
        /^kind:/,
      );
    }
  });
});

describe('shell:openExternal', () => {
  const urlInput = (url: unknown): unknown => withField('shell:openExternal', 'url', url);

  it('http と https は通り、返すのは URL.href（スキーム・ホストの大文字は小文字、改行・タブは取り除かれる）', () => {
    const cases: [string, string][] = [
      ['https://example.com/a?b=1#c', 'https://example.com/a?b=1#c'],
      ['http://example.com', 'http://example.com/'],
      ['HTTPS://EXAMPLE.COM/Path', 'https://example.com/Path'],
      ['https://exa\tmple.com/\n', 'https://example.com/'],
      ['  https://example.com/  ', 'https://example.com/'],
      ['https://日本語.example/パス', 'https://xn--wgv71a119e.example/%E3%83%91%E3%82%B9'],
    ];
    for (const [input, href] of cases) {
      expect(parseIpcInput('shell:openExternal', urlInput(input)), input).toStrictEqual({
        ok: true,
        value: { url: href },
      });
    }
  });

  it('file・javascript・data・ftp・app・mailto・相対・読めない文字列・空は、断られる', () => {
    const invalidUrls: unknown[] = [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'JavaScript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'ftp://example.com/',
      'app://ui/index.html',
      'mailto:someone@example.com',
      '/relative/path',
      'example.com',
      '//example.com/',
      'https://',
      '',
      42,
      null,
      ['https://example.com/'],
    ];
    for (const url of invalidUrls) {
      expect(errorOf('shell:openExternal', urlInput(url)).detail, String(url)).toMatch(/^url:/);
    }
  });

  it('長さは、最大（EXTERNAL_URL_MAX_LENGTH）ちょうどなら通り、1 文字超えると断られる', () => {
    const exact = URL_PREFIX + 'a'.repeat(URL_MAX_LENGTH - URL_PREFIX.length);
    expect(exact).toHaveLength(URL_MAX_LENGTH);
    expect(parseIpcInput('shell:openExternal', urlInput(exact)).ok).toBe(true);
    expect(errorOf('shell:openExternal', urlInput(`${exact}a`)).detail).toMatch(/^url:/);
  });
});

describe('lifecycle:flushDone', () => {
  it('requestId は、1 以上の整数だけが通る', () => {
    for (const requestId of [1, 2, 1000, Number.MAX_SAFE_INTEGER]) {
      expect(parseIpcInput('lifecycle:flushDone', { requestId }).ok, String(requestId)).toBe(true);
    }
    for (const requestId of [0, -1, 1.5, Number.NaN, Infinity, 2 ** 53, '1', null]) {
      expect(errorOf('lifecycle:flushDone', { requestId }).detail, String(requestId)).toMatch(
        /^requestId:/,
      );
    }
  });
});

describe('lifecycle:flushRequest（main から画面への通知。詳細設計§6.4）', () => {
  it('requestId は、1 以上の整数だけが通る。lifecycle:flushDone と同じ規則', () => {
    for (const requestId of [1, 2, 1000, Number.MAX_SAFE_INTEGER]) {
      expect(parseIpcPush('lifecycle:flushRequest', { requestId }).ok, String(requestId)).toBe(
        true,
      );
    }
    for (const requestId of [0, -1, 1.5, Number.NaN, Infinity, 2 ** 53, '1', null, undefined]) {
      const result = parseIpcPush('lifecycle:flushRequest', { requestId });
      expect(result.ok, String(requestId)).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('VALIDATION');
        expect(result.error.detail).toMatch(/^requestId:/);
      }
    }
  });

  it('通ったときは、requestId だけを写した、新しいオブジェクトを返す（知らない項目と __proto__ は写さない）', () => {
    const payload: unknown = JSON.parse(
      '{"requestId": 7, "extra": "x", "__proto__": {"polluted": true}}',
    );
    const result = parseIpcPush('lifecycle:flushRequest', payload);
    expect(result).toStrictEqual({ ok: true, value: { requestId: 7 } });
    if (!result.ok) return;
    expect(result.value).not.toBe(payload);
    expect(Object.getPrototypeOf(result.value)).toBe(Object.prototype);
  });

  it('オブジェクトでない値（null・undefined・配列・文字列・数）は、断られる。入力の値は detail に入らない', () => {
    for (const payload of [null, undefined, [], [1], 'SECRET-MARKER-91ab', 7, true]) {
      const result = parseIpcPush('lifecycle:flushRequest', payload);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('VALIDATION');
        expect(result.error.detail).toMatch(/^lifecycle:flushRequest の内容/);
        expect(result.error.detail).not.toContain(MARKER);
      }
    }
  });
});

describe('library:markOpened', () => {
  it('at は、タイムゾーンつきの日時だけが通る', () => {
    expect(
      parseIpcInput('library:markOpened', { bookId: BOOK_ID, at: '2026-12-11T10:00:00+09:00' }).ok,
    ).toBe(true);
    for (const at of ['yesterday', '2026-12-11', '2026-13-01T00:00:00Z', 20261211, null]) {
      expect(errorOf('library:markOpened', { bookId: BOOK_ID, at }).detail, String(at)).toMatch(
        /^at:/,
      );
    }
  });
});

describe('file:writeText', () => {
  it('text は、文字列だけが通る（空文字も、長い文字列も通る）', () => {
    const target = { kind: 'token', token: TOKEN };
    for (const text of ['', '本文'.repeat(100_000)]) {
      expect(parseIpcInput('file:writeText', { target, text }).ok).toBe(true);
    }
    for (const text of [1, null, [], {}, undefined]) {
      expect(errorOf('file:writeText', { target, text }).detail).toMatch(/^text:/);
    }
  });
});
