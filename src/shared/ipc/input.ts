// 入力の検証（詳細設計§6.4。M2-05a）。経路ごとに、画面から届く値（信頼しない入力）を、型の付いた値に変える。
// main の受け口（M2-05b）が、処理の前に必ず通す。形だけを見る：token が有効か、送信元が自アプリの画面か、bookId が
// 蔵書にあるかは、ここでは見ない（§6.4「ここで見ないこと」）。
//
// あえてやらなかったこと：
// - zod などの記述ライブラリ。保存ファイルの検査（`data-files.ts`）と、書きかたをそろえる。失敗の `detail` に入力の値を入れない決まりを、
//   検証の側で保てる。経路ごとの検証関数と、入力の型（`IpcContract`）の食い違いは、`satisfies` で、コンパイル時に調べる。
// - 自由な文字列（本文の書き出しなど）の長さの上限。設計書に決まりがない（§6.4）。
// - 外部リンクの URL の、認証情報（`user:pass@`）の拒否。OS の既定のブラウザへ渡すだけで、設計書にない。
import { EXTERNAL_URL_MAX_LENGTH, FILE_NAME_MAX_LENGTH } from '../constants.ts';
import { err, ok } from '../result.ts';
import type { Result } from '../result.ts';
import type { ValidationError } from '../types/errors.ts';
import { parseBookId, parseBookmarkId, parseAnnotationId, parseIsoDateTime } from '../types/ids.ts';
import { parseImportSource, parseOpenSource, parseSaveTarget } from '../types/import.ts';
import { parseSettings } from '../types/settings.ts';
import { parseBookmark, parseHighlight, parseReadingPosition } from '../types/user-data.ts';
import { inField, invalid, parseFields } from '../validation.ts';
import type { FieldResult } from '../validation.ts';
import type { IpcInvokeChannel, IpcPushChannel } from './channels.ts';
import type { IpcInput, IpcPushPayload } from './contract.ts';

/** 経路 1 つぶんの検証関数。`payload` は、`ipcRenderer.invoke(channel, payload)` の、2 つ目の引数。 */
export type InputParser<T> = (payload: unknown) => Result<T, ValidationError>;

/** 入力のない経路：`undefined` だけを通す。 */
const parseNoInput: InputParser<undefined> = (payload) =>
  payload === undefined ? ok(undefined) : err(invalid('この経路は、入力を取らない'));

/** 1 件以上の配列。途中の 1 件が不正なら、何番目かが分かる名前つきで断る。 */
function parseNonEmptyArray<T>(
  parse: (value: unknown) => FieldResult<T>,
): (value: unknown) => FieldResult<T[]> {
  return (value) => {
    if (!Array.isArray(value)) return err(invalid('配列でなければならない'));
    const list: unknown[] = value;
    if (list.length === 0) return err(invalid('1 件以上の配列でなければならない'));
    const items: T[] = [];
    // `entries()` は、穴（疎な配列の抜け）も、undefined として渡す。穴は、各要素の検証が断る
    for (const [index, item] of list.entries()) {
      const parsed = parse(item);
      if (!parsed.ok) return err(inField(`[${String(index)}]`, parsed.error));
      items.push(parsed.value);
    }
    return ok(items);
  };
}

/** 取り込むファイルのパス。macOS 専用なので、`/` で始まる絶対パスだけ（NUL は、パスに入らない）。 */
function parseAbsolutePath(value: unknown): FieldResult<string> {
  if (typeof value !== 'string') return err(invalid('文字列でなければならない'));
  if (!value.startsWith('/')) return err(invalid('/ で始まる絶対パスでなければならない'));
  if (value.includes('\0')) return err(invalid('NUL を含んではならない'));
  return ok(value);
}

// ファイル名に入れない文字：区切り（/ と \）と、制御文字（Unicode の一般カテゴリ Cc。改行・タブ・NUL・DEL を含む）。
// フラグは `u` だけ（`g` や `y` を付けると、`test()` が前回の位置を覚え、同じ入力でも結果が変わる）。
const FILE_NAME_FORBIDDEN = /[/\\\p{Cc}]/u;

/** 保存ダイアログへ渡す、ファイル名の候補。 */
function parseSuggestedName(value: unknown): FieldResult<string> {
  if (typeof value !== 'string') return err(invalid('文字列でなければならない'));
  if (value === '') return err(invalid('空であってはならない'));
  if (value.length > FILE_NAME_MAX_LENGTH) return err(invalid('長すぎる'));
  if (FILE_NAME_FORBIDDEN.test(value)) {
    return err(invalid('/・\\・制御文字を含んではならない'));
  }
  return ok(value);
}

/** OS へ渡す外部リンク：http と https だけ。返すのは `URL.href`（改行・タブが取り除かれ、ホストが小文字になった形）。 */
function parseExternalUrl(value: unknown): FieldResult<string> {
  if (typeof value !== 'string') return err(invalid('文字列でなければならない'));
  // 長さを先に見る。巨大な文字列を、URL として解析しない
  if (value.length > EXTERNAL_URL_MAX_LENGTH) return err(invalid('長すぎる'));
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return err(invalid('URL として読めない'));
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return err(invalid('http か https の URL でなければならない'));
  }
  return ok(url.href);
}

function parseMarkdownKind(value: unknown): FieldResult<'markdown'> {
  return value === 'markdown' ? ok('markdown') : err(invalid("'markdown' でなければならない"));
}

/** 画面が、保存を終えたことを知らせる依頼の番号。main が数える（M2-06）ので、1 以上の整数。 */
function parseRequestId(value: unknown): FieldResult<number> {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    return err(invalid('1 以上の整数でなければならない'));
  }
  return ok(value);
}

function parseText(value: unknown): FieldResult<string> {
  return typeof value === 'string' ? ok(value) : err(invalid('文字列でなければならない'));
}

/** 経路 → 検証関数。型が、経路の抜けと、入力の型の食い違いを、コンパイル時に止める。 */
export const IPC_INPUT_PARSERS = {
  'library:load': parseNoInput,
  'library:markOpened': (payload) =>
    parseFields<IpcInput<'library:markOpened'>>(payload, 'library:markOpened の入力', {
      bookId: parseBookId,
      at: parseIsoDateTime,
    }),
  'library:delete': (payload) =>
    parseFields<IpcInput<'library:delete'>>(payload, 'library:delete の入力', {
      bookId: parseBookId,
    }),
  'settings:load': parseNoInput,
  'settings:save': parseSettings,
  'userdata:load': (payload) =>
    parseFields<IpcInput<'userdata:load'>>(payload, 'userdata:load の入力', {
      bookId: parseBookId,
    }),
  'userdata:savePosition': (payload) =>
    parseFields<IpcInput<'userdata:savePosition'>>(payload, 'userdata:savePosition の入力', {
      bookId: parseBookId,
      position: parseReadingPosition,
    }),
  'userdata:upsertBookmark': (payload) =>
    parseFields<IpcInput<'userdata:upsertBookmark'>>(payload, 'userdata:upsertBookmark の入力', {
      bookId: parseBookId,
      bookmark: parseBookmark,
    }),
  'userdata:deleteBookmark': (payload) =>
    parseFields<IpcInput<'userdata:deleteBookmark'>>(payload, 'userdata:deleteBookmark の入力', {
      bookId: parseBookId,
      id: parseBookmarkId,
    }),
  'userdata:upsertHighlight': (payload) =>
    parseFields<IpcInput<'userdata:upsertHighlight'>>(payload, 'userdata:upsertHighlight の入力', {
      bookId: parseBookId,
      highlight: parseHighlight,
    }),
  'userdata:deleteHighlight': (payload) =>
    parseFields<IpcInput<'userdata:deleteHighlight'>>(payload, 'userdata:deleteHighlight の入力', {
      bookId: parseBookId,
      id: parseAnnotationId,
    }),
  'import:pick': parseNoInput,
  'import:fromPaths': (payload) =>
    parseFields<IpcInput<'import:fromPaths'>>(payload, 'import:fromPaths の入力', {
      paths: parseNonEmptyArray(parseAbsolutePath),
    }),
  'import:run': (payload) =>
    parseFields<IpcInput<'import:run'>>(payload, 'import:run の入力', {
      sources: parseNonEmptyArray(parseImportSource),
    }),
  'backup:pickZip': parseNoInput,
  'backup:pickSave': (payload) =>
    parseFields<IpcInput<'backup:pickSave'>>(payload, 'backup:pickSave の入力', {
      suggestedName: parseSuggestedName,
    }),
  'backup:export': (payload) =>
    parseFields<IpcInput<'backup:export'>>(payload, 'backup:export の入力', {
      target: parseSaveTarget,
    }),
  'backup:restore': (payload) =>
    parseFields<IpcInput<'backup:restore'>>(payload, 'backup:restore の入力', {
      source: parseOpenSource,
    }),
  'file:pickSave': (payload) =>
    parseFields<IpcInput<'file:pickSave'>>(payload, 'file:pickSave の入力', {
      kind: parseMarkdownKind,
      suggestedName: parseSuggestedName,
    }),
  'file:writeText': (payload) =>
    parseFields<IpcInput<'file:writeText'>>(payload, 'file:writeText の入力', {
      target: parseSaveTarget,
      text: parseText,
    }),
  'shell:openExternal': (payload) =>
    parseFields<IpcInput<'shell:openExternal'>>(payload, 'shell:openExternal の入力', {
      url: parseExternalUrl,
    }),
  'shell:showDataFolder': parseNoInput,
  'app:dataFolderPath': parseNoInput,
  'lifecycle:flushDone': (payload) =>
    parseFields<IpcInput<'lifecycle:flushDone'>>(payload, 'lifecycle:flushDone の入力', {
      requestId: parseRequestId,
    }),
} satisfies { readonly [C in IpcInvokeChannel]: InputParser<IpcInput<C>> };

/** 経路の入力を検証する。例外を投げない（不正は `VALIDATION` の失敗）。 */
export function parseIpcInput<C extends IpcInvokeChannel>(
  channel: C,
  payload: unknown,
): Result<IpcInput<C>, ValidationError> {
  return IPC_INPUT_PARSERS[channel](payload);
}

/**
 * main から画面への通知の、経路ごとの検証（詳細設計§6.4）。通知を受けるのは preload（M2-05c1）。
 * 通知も、信頼できる送り手（main）からだが、受ける側で、形を確かめてから使う。形が崩れた通知で、窓口が落ちない・
 * 誤った応えを返さないため。`lifecycle:flushRequest` の `requestId` は、`lifecycle:flushDone` と同じ規則にそろえる。
 */
export const IPC_PUSH_PARSERS = {
  'lifecycle:flushRequest': (payload) =>
    parseFields<IpcPushPayload<'lifecycle:flushRequest'>>(
      payload,
      'lifecycle:flushRequest の内容',
      { requestId: parseRequestId },
    ),
} satisfies { readonly [C in IpcPushChannel]: InputParser<IpcPushPayload<C>> };

/** 通知の内容を検証する。例外を投げない（不正は `VALIDATION` の失敗）。 */
export function parseIpcPush<C extends IpcPushChannel>(
  channel: C,
  payload: unknown,
): Result<IpcPushPayload<C>, ValidationError> {
  return IPC_PUSH_PARSERS[channel](payload);
}
