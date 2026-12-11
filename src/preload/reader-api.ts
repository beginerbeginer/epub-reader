// preload の窓口 `window.readerApi` の中身（詳細設計§6.3。M2-05c1）。Electron とつなぐ部分（`index.ts`）と分けて、
// Electron を import せずに、部品として試験できるようにしてある。Electron の三つの働きは、`deps` で受ける。
//
// 窓口の関数は、経路を 1 つ呼んで、main が返した `Result` を、そのまま返す。値の検証は、ここではしない（検証は main の仕事。§6.4）。
// 呼び出しそのものが失敗したとき（main に処理がない、値が複製できない、…）は、拒否される Promise にせず、`IO` の失敗の
// `Result` にそろえる。元の例外のメッセージ・スタック・経路名は、画面に渡さない（固定の文言）。
//
// あえてやらなかったこと：
// - preload の側で、値を検証すること。二重に書くと、規則が 2 か所に分かれて食い違う。main は、画面の検証を信用せず、
//   必ず自分で検証する（基本設計§セキュリティ）ので、ここで検証しても、守りは増えない。
// - 呼び出しの失敗の種類（main に処理がない・値が複製できない・ウインドウが閉じた）を、画面に見分けさせること。
//   画面が取れる行動は、どれも「失敗として表示する」で同じ。種類を渡すと、経路名や内部の状態が、画面に漏れる。
// - 保存の処理が失敗したときに、main へ「失敗した」と応えること。応えを足すかどうかは、終了の処理（M2-06）と、
//   画面の側の呼び出し（UI設計 D-04）を決めるときに、一緒に決める。いまは、応えず、main の時間切れ（FLUSH_TIMEOUT_MS）に任せる。
// - 最初の `onFlushRequest` の呼び出しまで、通知を受け始めるのを遅らせること。登録がない間も応えないと、main が、
//   毎回、時間切れまで待つ。作るときに 1 回だけ受け始めるほうが、単純で、取りこぼしもない。
// - 窓口を、経路の一覧から自動で作ること。関数ごとの引数の名前と型を、ここで 1 つずつ書くほうが、画面に見える型（`ReaderApi`）と
//   経路の内容（`IpcContract`）の食い違いを、型検査が見つけてくれる。
import type { IpcInvokeChannel, IpcPushChannel } from '../shared/ipc/channels.ts';
import type { IpcInput, IpcOutput } from '../shared/ipc/contract.ts';
import { parseIpcPush } from '../shared/ipc/input.ts';
import type { ReaderApi } from '../shared/ipc/reader-api.ts';
import { err } from '../shared/result.ts';
import type { Result } from '../shared/result.ts';
import type { AppError } from '../shared/types/errors.ts';
import type { ImportSource } from '../shared/types/import.ts';

/** Electron の三つの働き。`index.ts` が、本物（`ipcRenderer`・`webUtils`）を渡す。 */
export interface ReaderApiDeps {
  /** main の処理を呼ぶ（`ipcRenderer.invoke`）。 */
  readonly invoke: (channel: IpcInvokeChannel, payload: unknown) => Promise<unknown>;
  /** 画面から渡された `File` の、ディスク上のパス（`webUtils.getPathForFile`）。`File` でないものには、例外を投げる。 */
  readonly getPathForFile: (file: File) => string;
  /** main からの通知を受け始める（`ipcRenderer.on`）。受けるのをやめる手段は、持たない（窓口は、画面が閉じるまで生きる）。 */
  readonly onPush: (channel: IpcPushChannel, listener: (payload: unknown) => void) => void;
}

/** 呼び出しの失敗の、固定の文言（詳細設計§6.3）。元の例外の中身は、入れない。 */
const CALL_FAILED: AppError = { code: 'IO', detail: 'main への呼び出しに失敗した' };

export function createReaderApi(deps: ReaderApiDeps): ReaderApi {
  /** 経路を 1 つ呼ぶ。main が返した `Result` はそのまま返し、呼び出しの失敗（拒否・同期の例外）は `IO` の失敗にそろえる。 */
  const call = async <C extends IpcInvokeChannel>(
    channel: C,
    input: IpcInput<C>,
  ): Promise<Result<IpcOutput<C>, AppError>> => {
    try {
      // 返ってくる値の形は、main の側が保証する（受け口が、必ず `Result` で返す。§6.1）。ここでは確かめない
      return (await deps.invoke(channel, input)) as Result<IpcOutput<C>, AppError>;
    } catch {
      return err(CALL_FAILED);
    }
  };

  const fromDroppedFiles = async (
    files: readonly File[],
  ): Promise<Result<ImportSource[], AppError>> => {
    // 型は配列だが、画面から来る値は、何でもありえる。配列でなければ、取り出しも main の呼び出しもしない
    // （`Array.isArray` の絞り込みで、要素の型が `any` になるので、要素を読むための型は、先に別の名前で持つ）
    const list: readonly (File | undefined)[] = files;
    if (!Array.isArray(files)) {
      return err({ code: 'VALIDATION', detail: 'files: 配列でなければならない' });
    }
    const paths: string[] = [];
    for (let index = 0; index < list.length; index += 1) {
      const path = pathOf(list[index]);
      if (path === undefined) {
        // 取り出せなかったファイルの名前・取り出せたパスは、detail に入れない（番号だけ）
        return err({ code: 'VALIDATION', detail: `files[${String(index)}]: パスを取り出せない` });
      }
      paths.push(path);
    }
    return call('import:fromPaths', { paths });
  };

  /** ファイルのパス。取り出せない（`File` でない・実体がない）ときは `undefined`。 */
  const pathOf = (file: File | undefined): string | undefined => {
    if (file === undefined) return undefined;
    try {
      const path = deps.getPathForFile(file);
      return path !== '' ? path : undefined;
    } catch {
      return undefined;
    }
  };

  // 終了時の保存依頼（詳細設計§7.4）。登録は、1 回の登録ごとに、別の記録にする（同じ関数を 2 回登録したら、2 回呼ぶ）
  const flushHandlers = new Set<{ readonly handler: () => Promise<void> }>();

  const answerFlushRequest = async (payload: unknown): Promise<void> => {
    const parsed = parseIpcPush('lifecycle:flushRequest', payload);
    if (!parsed.ok) return; // 形の崩れた通知は、無視する（応えない）
    // 依頼を受けた時点の登録を、すべて同時に呼ぶ。同期で投げる処理も、拒否として扱う（async の中で呼ぶ）
    const outcomes = await Promise.allSettled(
      [...flushHandlers].map(async (entry) => {
        await entry.handler();
      }),
    );
    // 1 つでも失敗したら、応えない。保存できていないのに、終わったと伝えないため（main は、時間切れで気づく）
    if (outcomes.some((outcome) => outcome.status === 'rejected')) return;
    await call('lifecycle:flushDone', { requestId: parsed.value.requestId });
  };

  // 作るときに 1 回だけ受け始める
  deps.onPush('lifecycle:flushRequest', (payload) => {
    void answerFlushRequest(payload);
  });

  return {
    library: {
      load: () => call('library:load', undefined),
      markOpened: (bookId, at) => call('library:markOpened', { bookId, at }),
      delete: (bookId) => call('library:delete', { bookId }),
    },
    settings: {
      load: () => call('settings:load', undefined),
      save: (settings) => call('settings:save', settings),
    },
    userdata: {
      load: (bookId) => call('userdata:load', { bookId }),
      savePosition: (bookId, position) => call('userdata:savePosition', { bookId, position }),
      upsertBookmark: (bookId, bookmark) => call('userdata:upsertBookmark', { bookId, bookmark }),
      deleteBookmark: (bookId, id) => call('userdata:deleteBookmark', { bookId, id }),
      upsertHighlight: (bookId, highlight) =>
        call('userdata:upsertHighlight', { bookId, highlight }),
      deleteHighlight: (bookId, id) => call('userdata:deleteHighlight', { bookId, id }),
    },
    import: {
      pick: () => call('import:pick', undefined),
      fromDroppedFiles,
      run: (sources) => call('import:run', { sources }),
    },
    backup: {
      pickZip: () => call('backup:pickZip', undefined),
      pickSave: (suggestedName) => call('backup:pickSave', { suggestedName }),
      export: (target) => call('backup:export', { target }),
      restore: (source) => call('backup:restore', { source }),
    },
    file: {
      pickSave: (kind, suggestedName) => call('file:pickSave', { kind, suggestedName }),
      writeText: (target, text) => call('file:writeText', { target, text }),
    },
    shell: {
      openExternal: (url) => call('shell:openExternal', { url }),
      showDataFolder: () => call('shell:showDataFolder', undefined),
    },
    app: {
      dataFolderPath: () => call('app:dataFolderPath', undefined),
    },
    lifecycle: {
      onFlushRequest: (handler) => {
        const entry = { handler };
        flushHandlers.add(entry);
        return () => {
          flushHandlers.delete(entry);
        };
      },
    },
  };
}
