import type { ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { useStore } from 'zustand';
import type { Settings } from '../../shared/types/settings.ts';
import { toRenderSettings } from '../application/render-settings.ts';
import type { Ports } from '../application/ports/ports.ts';
import type { RenderSettings } from '../application/ports/reader-engine.ts';
import { createReaderService } from '../application/services/reader-service.ts';
import type { ReaderService } from '../application/services/reader-service.ts';
import { createReaderSink } from '../state/reader-sink.ts';
import { createStores } from '../state/stores.ts';
import type { Stores } from '../state/stores.ts';
import { createReaderActions } from './reader-actions.ts';
import type { ReaderActions } from './reader-actions.ts';
import { ReaderScreen } from './reader-screen.tsx';
import { startSettingsEffects } from './settings-effects.ts';
import type { SystemAppearance } from './theme.ts';

// アプリの殻（詳細設計§11.5。M3-07b-2）：ストア・読書の窓口・設定の反映を組み立て、React の根を作って、画面を描く。
//
// あえてやらなかったこと：
// - ストアやサービスを、React の Context で渡すこと。画面が1つで、props で足りる。画面が増え、受け渡しが深くなったら足す。
// - `mountApp` が、根を取り外す関数（`unmount`）を返すこと。使う試験も、使う場面もない。
// - 蔵書の画面（S-01）・データ管理（S-03）の仮の表示を、作り込むこと。M3-03・M3-16 が置き換える。
//   既存の試験・E2E が目印にしている `hello` の見出しを、仮の表示として残す。
// - 通知帯（`notice`）を、この画面に出すこと（M3-15）。失敗の通知は、`uiStore` に入るが、描画はまだない。

/** 起動時に渡すもの。 */
export interface AppDeps {
  ports: Ports;
  /** 起動時の設定。 */
  settings: Settings;
  /** `<html>`。`data-theme` を入れる先。 */
  root: Pick<HTMLElement, 'dataset'>;
  /** `matchMedia(DARK_APPEARANCE_QUERY)`。 */
  appearance: SystemAppearance;
}

/** 組み立てたものの、試験や呼び出し側が使う部分。 */
export interface MountedApp {
  stores: Stores;
  readerService: ReaderService;
  actions: ReaderActions;
}

interface AppProps {
  stores: Stores;
  readerService: ReaderService;
  actions: ReaderActions;
}

function App({ stores, readerService, actions }: AppProps): ReactElement {
  const screen = useStore(stores.ui, (state) => state.screen);
  if (screen === 'reader') {
    return <ReaderScreen stores={stores} readerService={readerService} actions={actions} />;
  }
  return <h1 data-testid="hello">Hello</h1>;
}

/** 組み立てて、`container` に描く。 */
export function mountApp(container: HTMLElement, deps: AppDeps): MountedApp {
  const stores = createStores({ settings: deps.settings });
  const sink = createReaderSink(stores);
  // いまの設定と OS の外観から、そのつど作る（起動時の設定を、握ったままにしない）
  const renderSettings = (): RenderSettings => {
    const { settings, appearance } = stores.settings.getState();
    return toRenderSettings(settings, appearance === 'dark');
  };
  const readerService = createReaderService({ ports: deps.ports, sink, renderSettings });
  startSettingsEffects({
    stores,
    readerService,
    root: deps.root,
    appearance: deps.appearance,
    onFailure: (error) => {
      sink.failed(error);
    },
  });
  const actions = createReaderActions({ stores, readerService, sink, flush: flushSync });
  createRoot(container).render(
    <App stores={stores} readerService={readerService} actions={actions} />,
  );
  return { stores, readerService, actions };
}
