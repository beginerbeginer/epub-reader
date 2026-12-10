// readerStore（詳細設計§11.3）：開いている本と、読書中の表示の状態。
// 持つのは表示用の状態だけで、保存とエンジンの呼び出しは、サービス（ReaderService。§11.2）の仕事。
// エンジンのインスタンスも入れない。
import { createStore } from 'zustand/vanilla';
import type { StoreApi } from 'zustand/vanilla';
import type { Book } from '../../shared/types/book.ts';
import type { AnnotationId } from '../../shared/types/ids.ts';
import type {
  EngineSelection,
  Relocation,
  SectionInfo,
  TocItem,
} from '../application/ports/reader-engine.ts';

/** 同時に開くパネルは1つ。S-02a〜e（UI設計書§3.2）。 */
export type ReaderPanel = 'toc' | 'bookmarks' | 'annotations' | 'search' | 'settings';

export interface ReaderState {
  /** 開いている本。リーダーを開いていなければ null。 */
  book: Book | null;
  toc: TocItem[];
  /** 最後に届いた位置の通知。保存の対象かどうかは、`cause` で決まる（§5.4）。 */
  position: Relocation | null;
  /** 表示中の文書の組み方向とページ進行方向。 */
  section: SectionInfo | null;
  selection: EngineSelection | null;
  panel: ReaderPanel | null;
  /** 位置不明の注釈（本を開いたとき、エンジンで解決できなかったもの。§11.2）。 */
  unresolvedHighlightIds: AnnotationId[];

  /** 本と目次を入れ、前の本の状態（位置・組み方向・選択・パネル・位置不明の注釈）を初期値に戻す。 */
  open: (book: Book, toc: TocItem[]) => void;
  close: () => void;
  setPosition: (position: Relocation) => void;
  setSection: (section: SectionInfo) => void;
  setSelection: (selection: EngineSelection | null) => void;
  setUnresolvedHighlightIds: (ids: AnnotationId[]) => void;
  /** 別のパネルが開いていれば、置き換える。 */
  openPanel: (panel: ReaderPanel) => void;
  closePanel: () => void;
  /** 開いているパネルと同じなら閉じ、違えば開く。 */
  togglePanel: (panel: ReaderPanel) => void;
}

type ReaderValues = Pick<
  ReaderState,
  'book' | 'toc' | 'position' | 'section' | 'selection' | 'panel' | 'unresolvedHighlightIds'
>;

// 初期値は、使うたびに作る。配列を共有すると、どこかが配列を書き換えたとき（規則では禁じているが、型では防げない）、
// すべてのストアの初期値が変わってしまう。
const initialValues = (): ReaderValues => ({
  book: null,
  toc: [],
  position: null,
  section: null,
  selection: null,
  panel: null,
  unresolvedHighlightIds: [],
});

export function createReaderStore(): StoreApi<ReaderState> {
  return createStore<ReaderState>()((set) => ({
    ...initialValues(),
    open: (book, toc) => {
      set({ ...initialValues(), book, toc });
    },
    close: () => {
      set(initialValues());
    },
    setPosition: (position) => {
      set({ position });
    },
    setSection: (section) => {
      set({ section });
    },
    setSelection: (selection) => {
      set({ selection });
    },
    setUnresolvedHighlightIds: (unresolvedHighlightIds) => {
      set({ unresolvedHighlightIds });
    },
    openPanel: (panel) => {
      set({ panel });
    },
    // 閉じているときに呼ばれても、状態を作り直さない（購読している側に、変化を知らせない）
    closePanel: () => {
      set((state) => (state.panel === null ? state : { panel: null }));
    },
    togglePanel: (panel) => {
      set((state) => ({ panel: state.panel === panel ? null : panel }));
    },
  }));
}
