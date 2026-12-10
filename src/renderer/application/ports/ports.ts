// アプリケーション層が使う、ポートのまとめ（詳細設計§11.1）。
// `main.tsx` が、Electron 用かメモリ用かを組み立てて、サービスに渡す。ui と state は、アダプタを直接 import しない（D-03）。
import type { IsoDateTime } from '../../../shared/types/ids.ts';
import type { FilePort } from './file-port.ts';
import type { ReaderEngine } from './reader-engine.ts';
import type { ShellPort } from './shell-port.ts';
import type { StoragePort } from './storage-port.ts';

// 関数は、設計書のとおりメソッドの形で宣言する。取り出して単独で呼ぶ書き方（`const { clock } = ports`）は、
// this を使う実装（クラス）が混ざると壊れる。呼ぶ側は、`ports.clock()` と、ポートごと呼ぶ。
export interface Ports {
  storage: StoragePort;
  file: FilePort;
  shell: ShellPort;
  createEngine(): ReaderEngine;
  clock(): IsoDateTime;
  /** UUID v4。 */
  newId(): string;
}
