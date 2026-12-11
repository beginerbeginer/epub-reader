import type { ReaderSink } from '../application/services/reader-service.ts';
import type { Stores } from './stores.ts';

// ReaderService の書き込み先（ReaderSink）を、readerStore と uiStore につなぐ（詳細設計§11.2、§11.3。M3-07a）。
// `application` は `state` を import できない（D-02）ので、つなぎは `state` に置く。

/** エンジンの失敗の通知の id。続けて失敗しても、通知は1件（同じ id は、置き換える）。 */
const ENGINE_NOTICE_ID = 'engine-error';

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
  };
}
