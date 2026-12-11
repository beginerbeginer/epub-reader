// 経路ごとの、入力と出力の型（詳細設計§6.2）。出力は、`Result<出力, AppError>` に包んで返す（§6.1）。
// 入力も出力も、値のない経路は `undefined`（`ipcRenderer.invoke(channel)` の引数なし／`ok(undefined)`）。
import type { Book } from '../types/book.ts';
import type { AnnotationId, BookId, BookmarkId, IsoDateTime } from '../types/ids.ts';
import type { ImportOutcome, ImportSource, OpenSource, SaveTarget } from '../types/import.ts';
import type { Settings } from '../types/settings.ts';
import type { Bookmark, BookUserData, Highlight, ReadingPosition } from '../types/user-data.ts';
import type { IpcInvokeChannel, IpcPushChannel } from './channels.ts';

export interface IpcContract {
  'library:load': { input: undefined; output: Book[] };
  'library:markOpened': { input: { bookId: BookId; at: IsoDateTime }; output: undefined };
  'library:delete': { input: { bookId: BookId }; output: undefined };
  'settings:load': { input: undefined; output: Settings };
  'settings:save': { input: Settings; output: undefined };
  'userdata:load': { input: { bookId: BookId }; output: BookUserData };
  'userdata:savePosition': {
    input: { bookId: BookId; position: ReadingPosition };
    output: undefined;
  };
  'userdata:upsertBookmark': { input: { bookId: BookId; bookmark: Bookmark }; output: undefined };
  'userdata:deleteBookmark': { input: { bookId: BookId; id: BookmarkId }; output: undefined };
  'userdata:upsertHighlight': {
    input: { bookId: BookId; highlight: Highlight };
    output: undefined;
  };
  'userdata:deleteHighlight': { input: { bookId: BookId; id: AnnotationId }; output: undefined };
  'import:pick': { input: undefined; output: ImportSource[] };
  /** preload の中だけが呼ぶ（画面は、パスを持たない。詳細設計§6.3）。 */
  'import:fromPaths': { input: { paths: string[] }; output: ImportSource[] };
  'import:run': { input: { sources: ImportSource[] }; output: ImportOutcome[] };
  'backup:pickZip': { input: undefined; output: OpenSource };
  'backup:pickSave': { input: { suggestedName: string }; output: SaveTarget };
  'backup:export': { input: { target: SaveTarget }; output: undefined };
  'backup:restore': { input: { source: OpenSource }; output: undefined };
  'file:pickSave': { input: { kind: 'markdown'; suggestedName: string }; output: SaveTarget };
  'file:writeText': { input: { target: SaveTarget; text: string }; output: undefined };
  'shell:openExternal': { input: { url: string }; output: undefined };
  'shell:showDataFolder': { input: undefined; output: undefined };
  'app:dataFolderPath': { input: undefined; output: string };
  'lifecycle:flushDone': { input: { requestId: number }; output: undefined };
}

export type IpcInput<C extends IpcInvokeChannel> = IpcContract[C]['input'];
export type IpcOutput<C extends IpcInvokeChannel> = IpcContract[C]['output'];

/** main から画面への通知の、経路ごとの内容（詳細設計§6.2、§6.4）。 */
export interface IpcPushContract {
  'lifecycle:flushRequest': { payload: { requestId: number } };
}

export type IpcPushPayload<C extends IpcPushChannel> = IpcPushContract[C]['payload'];
