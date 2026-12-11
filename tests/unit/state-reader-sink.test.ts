import { describe, expect, it } from 'vitest';
import { createReaderSink } from '../../src/renderer/state/reader-sink.ts';
import { createStores } from '../../src/renderer/state/stores.ts';
import { bookIdOf, makeBook } from './support/memory-fixtures.ts';
import { makeRelocation, makeSection, makeToc } from './support/state-fixtures.ts';

// ReaderService が書く先（ReaderSink）を、readerStore と uiStore につなぐ部品（詳細設計§11.2、§11.3。M3-07a）。

const BOOK = makeBook(bookIdOf('a'));

const setup = () => {
  const stores = createStores();
  return { stores, sink: createReaderSink(stores) };
};

describe('createReaderSink：readerStore へのつなぎ', () => {
  it('opened は、本と目次を、readerStore に入れる', () => {
    const { stores, sink } = setup();
    const toc = makeToc();

    sink.opened(BOOK, toc);

    expect(stores.reader.getState().book).toBe(BOOK);
    expect(stores.reader.getState().toc).toBe(toc);
  });

  it('opened は、前の本の位置・組み方向を、初期値に戻す', () => {
    const { stores, sink } = setup();
    sink.opened(BOOK, makeToc());
    sink.relocated(makeRelocation(0.4));
    sink.sectionChanged(makeSection('vertical'));

    sink.opened(makeBook(bookIdOf('b'), '坊っちゃん'), []);

    expect(stores.reader.getState().position).toBeNull();
    expect(stores.reader.getState().section).toBeNull();
  });

  it('relocated は位置を、sectionChanged は組み方向を、readerStore に入れる', () => {
    const { stores, sink } = setup();
    const position = makeRelocation(0.4, 'jump');
    const section = makeSection('vertical');

    sink.relocated(position);
    sink.sectionChanged(section);

    expect(stores.reader.getState().position).toBe(position);
    expect(stores.reader.getState().section).toBe(section);
  });

  it('closed は、readerStore を、本を開いていない状態に戻す', () => {
    const { stores, sink } = setup();
    sink.opened(BOOK, makeToc());
    sink.relocated(makeRelocation(0.4));

    sink.closed();

    expect(stores.reader.getState().book).toBeNull();
    expect(stores.reader.getState().toc).toStrictEqual([]);
    expect(stores.reader.getState().position).toBeNull();
  });
});

describe('createReaderSink：通知へのつなぎ', () => {
  it('failed は、エンジンの失敗を、uiStore の通知にする（再試行はなし、閉じられる）', () => {
    const { stores, sink } = setup();

    sink.failed({ code: 'ENGINE', detail: '章の読み込みに失敗' });

    expect(stores.ui.getState().notices).toStrictEqual([
      {
        id: 'engine-error',
        code: 'ENGINE',
        detail: '章の読み込みに失敗',
        retryable: false,
        dismissible: true,
      },
    ]);
  });

  it('failed は、detail がなければ、detail のない通知にする', () => {
    const { stores, sink } = setup();

    sink.failed({ code: 'ENGINE' });

    expect(stores.ui.getState().notices).toStrictEqual([
      { id: 'engine-error', code: 'ENGINE', retryable: false, dismissible: true },
    ]);
  });

  it('failed を続けて呼んでも、エンジンの通知は1件（同じ id は、置き換える）', () => {
    const { stores, sink } = setup();

    sink.failed({ code: 'ENGINE', detail: '1回目' });
    sink.failed({ code: 'IO', detail: '2回目' });

    expect(stores.ui.getState().notices).toStrictEqual([
      { id: 'engine-error', code: 'IO', detail: '2回目', retryable: false, dismissible: true },
    ]);
  });
});
