import { APP_HOST_BOOK, APP_HOST_COVER, APP_SCHEME } from '../../../shared/constants.ts';
import type { ReaderApi } from '../../../shared/ipc/reader-api.ts';
import type { IsoDateTime } from '../../../shared/types/ids.ts';
import type { FilePort } from '../../application/ports/file-port.ts';
import type { Ports } from '../../application/ports/ports.ts';
import type { ReaderEngine } from '../../application/ports/reader-engine.ts';
import type { ShellPort } from '../../application/ports/shell-port.ts';
import type { StoragePort } from '../../application/ports/storage-port.ts';

// Electron 用の Ports（詳細設計§11.1「Electron 用のポートの振る舞い」。M3-01c）。
// preload が公開する窓口（`window.readerApi`。§6.3）を、`Ports` につなぐだけの薄い層。規則は持たない：ポートの関数 1 つが、
// 窓口の関数を 1 つ、1 回だけ呼び、引数をそのまま渡し、返ってきた `Result` をそのまま返す。
//
// 窓口の関数は、`loadLibrary: api.library.load` と、そのまま渡さずに、`() => api.library.load()` と包む。そのまま渡すと、
// 呼ぶ側が付けた余分な引数が、窓口に届く（窓口の引数は、設計書の形だけにする）。
//
// あえてやらなかったこと：
// - `coverUrl` が、蔵書を覚えて、表紙のない本に `null` を返すこと。覚えた蔵書が、取り込み・削除のあとで古くなる（状態を持つ層に
//   なる）。表紙の有無は、`Book.coverPath` が、すでに持っている（画面が、表紙のない本には呼ばない）。
// - 失敗の再試行・通知・変換（`IO` を別の失敗にするなど）。`Result` を見て決めるのは、画面の側。
// - 窓口に渡す前の、値の検証。検証は、main の受け口が持つ（§6.3・§6.5）。ここでもすると、2 か所になって、食い違う。
// - `createEngine` を、この層が持つこと。foliate-js を import してよい場所は、`adapters/foliate` だけ（D-04）。
//   組み立ての根（`main.tsx`）が、作り方を渡す。
// - 時計・識別子の差し替え（`now`）。固定は、メモリ用のポートの役目（UI試験。§15）。実 Electron の試験は、いま、固定する必要がない。

export interface ElectronPortsOptions {
  /** エンジンの作り方。 */
  createEngine: () => ReaderEngine;
}

const createElectronStorage = (api: ReaderApi): StoragePort => ({
  loadLibrary: () => api.library.load(),
  loadSettings: () => api.settings.load(),
  saveSettings: (settings) => api.settings.save(settings),
  loadUserData: (bookId) => api.userdata.load(bookId),
  savePosition: (bookId, position) => api.userdata.savePosition(bookId, position),
  upsertBookmark: (bookId, bookmark) => api.userdata.upsertBookmark(bookId, bookmark),
  deleteBookmark: (bookId, id) => api.userdata.deleteBookmark(bookId, id),
  upsertHighlight: (bookId, highlight) => api.userdata.upsertHighlight(bookId, highlight),
  deleteHighlight: (bookId, id) => api.userdata.deleteHighlight(bookId, id),
  markOpened: (bookId, at) => api.library.markOpened(bookId, at),
  importBooks: (sources) => api.import.run(sources),
  deleteBook: (bookId) => api.library.delete(bookId),
  bookUrl: (bookId) => `${APP_SCHEME}://${APP_HOST_BOOK}/${bookId}`,
  coverUrl: (bookId) => `${APP_SCHEME}://${APP_HOST_COVER}/${bookId}`,
  exportBackup: (target) => api.backup.export(target),
  restoreBackup: (source) => api.backup.restore(source),
  dataFolderPath: () => api.app.dataFolderPath(),
});

const createElectronFile = (api: ReaderApi): FilePort => ({
  pickEpubs: () => api.import.pick(),
  fromDroppedFiles: (files) => api.import.fromDroppedFiles(files),
  pickBackupZip: () => api.backup.pickZip(),
  pickSaveTarget: (kind, suggestedName) =>
    kind === 'backup' ? api.backup.pickSave(suggestedName) : api.file.pickSave(kind, suggestedName),
  writeText: (target, text) => api.file.writeText(target, text),
});

const createElectronShell = (api: ReaderApi): ShellPort => ({
  openExternal: (url) => api.shell.openExternal(url),
  showDataFolder: () => api.shell.showDataFolder(),
});

export function createElectronPorts(api: ReaderApi, options: ElectronPortsOptions): Ports {
  return {
    storage: createElectronStorage(api),
    file: createElectronFile(api),
    shell: createElectronShell(api),
    createEngine: () => options.createEngine(),
    clock: () => new Date().toISOString() as IsoDateTime,
    newId: () => crypto.randomUUID(),
  };
}
