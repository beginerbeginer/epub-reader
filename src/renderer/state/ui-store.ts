// uiStore（詳細設計§11.3）：いまの画面と、通知帯。
// ダイアログ（D-01〜D-04）とフォーカスの戻り先は、作るタスクで足す（M3-04・M3-05・M3-10）。
import { createStore } from 'zustand/vanilla';
import type { StoreApi } from 'zustand/vanilla';
import type { AppErrorCode } from '../../shared/types/errors.ts';

/** S-01 蔵書、S-02 リーダー、S-03 データ管理（UI設計書§2）。 */
export type Screen = 'library' | 'reader' | 'data';

/** 通知帯の種類。文言は、コードから `ui/messages.ts` が引く（UI設計書§8）。 */
export type NoticeCode =
  AppErrorCode | 'POSITION_RESTORE_FAILED' | 'LINK_NOT_FOUND' | 'EXTERNAL_OPEN_FAILED';

export interface Notice {
  /** 通知を区別する。同じ id の通知は、置き換える（同じ失敗が重ならない）。 */
  id: string;
  code: NoticeCode;
  /** 理由。 */
  detail?: string;
  /** ［再試行］を出す。 */
  retryable: boolean;
  dismissible: boolean;
}

export interface UiState {
  screen: Screen;
  notices: Notice[];

  showScreen: (screen: Screen) => void;
  /** 同じ id があれば、同じ位置で置き換える。なければ、末尾に足す。 */
  pushNotice: (notice: Notice) => void;
  /** id がなければ、何もしない。 */
  dismissNotice: (id: string) => void;
}

export interface UiStoreInitial {
  screen?: Screen;
}

export function createUiStore(initial: UiStoreInitial = {}): StoreApi<UiState> {
  return createStore<UiState>()((set) => ({
    screen: initial.screen ?? 'library',
    notices: [],
    showScreen: (screen) => {
      set({ screen });
    },
    pushNotice: (notice) => {
      set((state) => {
        const index = state.notices.findIndex((existing) => existing.id === notice.id);
        if (index < 0) return { notices: [...state.notices, notice] };
        return { notices: state.notices.map((existing, i) => (i === index ? notice : existing)) };
      });
    },
    dismissNotice: (id) => {
      set((state) =>
        state.notices.some((notice) => notice.id === id)
          ? { notices: state.notices.filter((notice) => notice.id !== id) }
          : state,
      );
    },
  }));
}
