// preload：画面（renderer）に、`window.readerApi` だけを公開する（詳細設計§6.3、基本設計§セキュリティ）。
// このファイルは、Electron とつなぐ部分だけ。窓口の中身は `reader-api.ts`（Electron を import しないので、部品として試験できる）。
//
// あえてやらなかったこと：
// - `ipcRenderer` や `webUtils` そのものを、画面に渡すこと。渡すと、画面が、どの経路でも、どんなパスでも扱える。
//   画面に見えるのは、`window.readerApi` の関数だけ（経路名もパスも、窓口の中に閉じる）。
// - 通知（`ipcRenderer.on`）の `event` を、窓口の中に渡すこと。`event` は、送り手の情報（`sender`）を持つ。
//   窓口が必要なのは、通知の内容だけ。
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { createReaderApi } from './reader-api.ts';

contextBridge.exposeInMainWorld(
  'readerApi',
  createReaderApi({
    invoke: (channel, payload) => ipcRenderer.invoke(channel, payload),
    getPathForFile: (file) => webUtils.getPathForFile(file),
    onPush: (channel, listener) => {
      ipcRenderer.on(channel, (_event, payload: unknown) => {
        listener(payload);
      });
    },
  }),
);
