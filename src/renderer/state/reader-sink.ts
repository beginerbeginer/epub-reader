import type { ReaderSink } from '../application/services/reader-service.ts';
import type { Stores } from './stores.ts';

// ReaderService の書き込み先（ReaderSink）を、readerStore と uiStore につなぐ（詳細設計§11.2、§11.3。M3-07a）。
// `application` は `state` を import できない（D-02）ので、つなぎは `state` に置く。

/** エンジンの失敗の通知の id。続けて失敗しても、通知は1件（同じ id は、置き換える）。 */
const ENGINE_NOTICE_ID = 'engine-error';
/** 位置の復元の失敗の通知の id。 */
const RESTORE_NOTICE_ID = 'position-restore-failed';
/** 位置の保存の失敗の通知の id。保存に成功すると、この通知を消す。 */
const SAVE_NOTICE_ID = 'position-save-failed';

export function createReaderSink(stores: Pick<Stores, 'reader' | 'ui'>): ReaderSink {
  return {
    opened: (book, toc) => {
      stores.reader.getState().open(book, toc);
    },
    closed: () => {
      stores.reader.getState().close();
    },
    relocated: (position) => {
      stores.reader.getState().setPosition(position);
    },
    sectionChanged: (section) => {
      stores.reader.getState().setSection(section);
    },
    failed: (error) => {
      stores.ui.getState().pushNotice({
        id: ENGINE_NOTICE_ID,
        code: error.code,
        ...(error.detail !== undefined && { detail: error.detail }),
        retryable: false,
        dismissible: true,
      });
    },
    restoreFailed: () => {
      stores.ui.getState().pushNotice({
        id: RESTORE_NOTICE_ID,
        code: 'POSITION_RESTORE_FAILED',
        retryable: false,
        dismissible: true,
      });
    },
    saveFailed: (error) => {
      // 消えるのは、保存が成功したときだけ（UI設計書§3.2）。［再試行］は、通知帯を作る M3-15 が、`flush` につなぐ
      stores.ui.getState().pushNotice({
        id: SAVE_NOTICE_ID,
        code: error.code,
        ...(error.detail !== undefined && { detail: error.detail }),
        retryable: true,
        dismissible: false,
      });
    },
    saved: () => {
      stores.ui.getState().dismissNotice(SAVE_NOTICE_ID);
    },
  };
}
