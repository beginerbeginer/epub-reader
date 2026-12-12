import type { ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { useStore } from 'zustand';
import type { BookId } from '../../shared/types/ids.ts';
import type { Settings } from '../../shared/types/settings.ts';
import { toRenderSettings } from '../application/render-settings.ts';
import type { Ports } from '../application/ports/ports.ts';
import type { RenderSettings } from '../application/ports/reader-engine.ts';
import { createLibraryService } from '../application/services/library-service.ts';
import type { LibraryService } from '../application/services/library-service.ts';
import { createReaderService } from '../application/services/reader-service.ts';
import type { ReaderService } from '../application/services/reader-service.ts';
import { createLibrarySink } from '../state/library-sink.ts';
import { createReaderSink } from '../state/reader-sink.ts';
import { createStores } from '../state/stores.ts';
import type { Stores } from '../state/stores.ts';
import { LibraryScreen } from './library-screen.tsx';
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
// - データ管理（S-03）の仮の表示を、作り込むこと。M3-16 が置き換える。見出しだけを置く。
// - 通知帯（`notice`）を、この画面に出すこと（M3-15）。失敗の通知は、`uiStore` に入るが、描画はまだない。
// - 起動時の蔵書の読み込みが終わるのを待ってから、描くこと。待つあいだ、画面が空になる。読み込み中の表示は、蔵書の画面
//   画面（M3-03c）が、ストアの `status` を見て出す。失敗して、読み込みの結果が例外で終わることはない（`Result` で返る）ので、
//   呼び出しは、待たずに任せる。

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
  libraryService: LibraryService;
  actions: ReaderActions;
}

interface AppProps {
  stores: Stores;
  readerService: ReaderService;
  libraryService: LibraryService;
  actions: ReaderActions;
  coverUrl: (bookId: BookId) => string | null;
}

function App({ stores, readerService, libraryService, actions, coverUrl }: AppProps): ReactElement {
  const screen = useStore(stores.ui, (state) => state.screen);
  if (screen === 'reader') {
    return <ReaderScreen stores={stores} readerService={readerService} actions={actions} />;
  }
  if (screen === 'library') {
    return (
      <LibraryScreen
        stores={stores}
        libraryService={libraryService}
        coverUrl={coverUrl}
        onOpenBook={(bookId) => {
          // 結果は読まない：開けなかったときの失敗は、`openBook` が、通知にする
          void actions.openBook(bookId);
        }}
      />
    );
  }
  // データ管理（S-03）は、M3-16 が作る
  return <h1 data-testid="data-placeholder">データ管理</h1>;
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
  // 蔵書の窓口を、先に作る：本を開いたときの記録（`markOpened`）を、画面をまたぐ操作が呼ぶ（M3-03d）。
  // 時計は、関数で包む（メソッドを、そのまま渡すと、`this` が外れる）
  const libraryService = createLibraryService({
    storage: deps.ports.storage,
    file: deps.ports.file,
    sink: createLibrarySink(stores),
    clock: () => deps.ports.clock(),
  });
  const actions = createReaderActions({
    stores,
    readerService,
    library: libraryService,
    sink,
    flush: flushSync,
  });
  // 起動時に、蔵書を1回読み込む。結果は、ストアに入る（描画は、ストアの `status` に従う）
  void libraryService.load();
  // 関数で包む：メソッドを、そのまま渡すと、`this` が外れる（ポートは、オブジェクトのメソッドとして作られうる）
  const coverUrl = (bookId: BookId): string | null => deps.ports.storage.coverUrl(bookId);
  createRoot(container).render(
    <App
      stores={stores}
      readerService={readerService}
      libraryService={libraryService}
      actions={actions}
      coverUrl={coverUrl}
    />,
  );
  return { stores, readerService, libraryService, actions };
}
