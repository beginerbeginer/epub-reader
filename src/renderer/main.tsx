import { DEFAULT_SETTINGS } from '../shared/constants.ts';
import { createElectronPorts } from './adapters/electron/electron-ports.ts';
import { createFlushHandler } from './application/services/flush-handler.ts';
import { FoliateEngine } from './adapters/foliate/foliate-engine.ts';
import { createMemoryPorts } from './adapters/memory/memory-ports.ts';
import './styles/index.css';
import { mountApp } from './ui/app.tsx';
import { DARK_APPEARANCE_QUERY } from './ui/theme.ts';

// 組み立ての根（詳細設計§11.4・§11.5）。ここだけが、アダプタを import してよい（D-03。`ui/` からは import できない）。
// `window.readerApi`（preload が公開する窓口。§6.3）があれば Electron 用のポート、なければメモリ用（Vite 開発サーバー上の
// UI 試験と、`pnpm dev:web`。蔵書は空）を組み立てる（§11.1）。
//
// あえてやらなかったこと：
// - 保存した設定を読むこと。設定の画面と一緒に、M3-14 で作る。いまは既定の設定（テーマはシステム）。
// - メモリ用のポートに、窓口の偽物を渡して、経路を 1 つにすること。メモリ用は、試験が初期データ（`MemorySeed`）を渡せる
//   ことが役目で、窓口の形に縛ると、その自由を失う。

const container = document.getElementById('root');
if (container === null) {
  throw new Error('#root が見つからない');
}

const createEngine = (): FoliateEngine => new FoliateEngine();
const readerApi = window.readerApi;

const mounted = mountApp(container, {
  ports:
    readerApi === undefined
      ? createMemoryPorts({ createEngine })
      : createElectronPorts(readerApi, { createEngine }),
  settings: { ...DEFAULT_SETTINGS },
  root: document.documentElement,
  appearance: window.matchMedia(DARK_APPEARANCE_QUERY),
});

// 終了時の保存依頼（詳細設計§7.4「画面の側」）：アプリを閉じるとき、main が頼む。読んでいる本の位置は、保存の待ち時間（最長 5 秒）の
// 中にありうるので、ここで書き切らせる。窓口がない（Vite 開発サーバー上の UI 試験・`pnpm dev:web`）ときは、頼まれないので、登録しない。
readerApi?.lifecycle.onFlushRequest(createFlushHandler(mounted.readerService));
