import { DEFAULT_SETTINGS } from '../shared/constants.ts';
import { FoliateEngine } from './adapters/foliate/foliate-engine.ts';
import { createMemoryPorts } from './adapters/memory/memory-ports.ts';
import './styles/index.css';
import { mountApp } from './ui/app.tsx';
import { DARK_APPEARANCE_QUERY } from './ui/theme.ts';

// 組み立ての根（詳細設計§11.4・§11.5）。ここだけが、アダプタを import してよい（D-03。`ui/` からは import できない）。
//
// あえてやらなかったこと：
// - `window.readerApi` の有無で、ポートを選ぶこと。Electron 用のポート（`createElectronPorts`）が、まだない（M2）。
//   ないものを選ぶ分岐を、先に書かない。それまでは、メモリ用（蔵書は空）で動く。
// - 保存した設定を読むこと。設定の画面と一緒に、M3-14 で作る。いまは既定の設定（テーマはシステム）。

const container = document.getElementById('root');
if (container === null) {
  throw new Error('#root が見つからない');
}

mountApp(container, {
  ports: createMemoryPorts({ createEngine: () => new FoliateEngine() }),
  settings: { ...DEFAULT_SETTINGS },
  root: document.documentElement,
  appearance: window.matchMedia(DARK_APPEARANCE_QUERY),
});
