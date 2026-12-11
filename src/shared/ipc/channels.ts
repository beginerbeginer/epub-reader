// IPC の経路名（詳細設計§6.2、§6.4）。main と preload が、同じ一覧を使う。経路名は、ここにだけ書く。
//
// あえてやらなかったこと：経路名を、`{ libraryLoad: 'library:load' }` のような、名前つきのオブジェクトにすること。
// 呼ぶ側は、`invoke('library:load')` と、経路名そのものを書く（型が、一覧にない名前を断る）。名前を2つ持つと、
// 食い違いの置き場が増える。

/** 画面から main への呼び出し（`ipcRenderer.invoke` → `ipcMain.handle`）。 */
export const IPC_INVOKE_CHANNELS = [
  'library:load',
  'library:markOpened',
  'library:delete',
  'settings:load',
  'settings:save',
  'userdata:load',
  'userdata:savePosition',
  'userdata:upsertBookmark',
  'userdata:deleteBookmark',
  'userdata:upsertHighlight',
  'userdata:deleteHighlight',
  'import:pick',
  'import:fromPaths',
  'import:run',
  'backup:pickZip',
  'backup:pickSave',
  'backup:export',
  'backup:restore',
  'file:pickSave',
  'file:writeText',
  'shell:openExternal',
  'shell:showDataFolder',
  'app:dataFolderPath',
  'lifecycle:flushDone',
] as const;

/** main から画面への通知。終了時の保存依頼（詳細設計§7.4）だけ。 */
export const IPC_PUSH_CHANNELS = ['lifecycle:flushRequest'] as const;

export type IpcInvokeChannel = (typeof IPC_INVOKE_CHANNELS)[number];
export type IpcPushChannel = (typeof IPC_PUSH_CHANNELS)[number];
