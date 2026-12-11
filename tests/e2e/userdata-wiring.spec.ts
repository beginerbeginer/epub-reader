import { readdir, readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { userdataDirPath, userdataFilePath } from '../../src/main/storage/data-layout.ts';
import { SCHEMA_VERSION } from '../../src/shared/constants.ts';
import type { BookId } from '../../src/shared/types/ids.ts';
import { activeGenerationRoot, generatedBook } from './support/book-store.ts';
import { expect, test, type ReaderApp } from './support/reader-app.ts';

// 読書データの 6 経路（`userdata:load`・`savePosition`・`upsertBookmark`・`deleteBookmark`・`upsertHighlight`・`deleteHighlight`。
// 詳細設計§6.5「読書データの経路の処理」。M2-10b）が、本番の処理につながっていることを、実Electronで確かめる。
// 本物のウインドウの、本物の `window.readerApi` から呼び、送信元の検査・入力の検証・蔵書の確認・書き手・ファイルまでが、
// つながって動くことを見る。処理の規則（部分更新・冪等・直列・壊れたファイル・強制終了の地点）は、コンポーネントテスト
// （tests/main/storage-userdata-store.test.ts、ipc-userdata-handlers.test.ts）が、Electron なしで確かめている。
// ここでは、偽物では確かめられない、次の 2 つを見る：①経路が、本番の処理につながっていること（つながっていないと、呼ぶと
// 「ハンドラがない」で `IO` の失敗になる。蔵書にない本の `NOT_FOUND` で見分ける）、②取り込んだ本について、
// 画面から呼んだ保存が、`userdata/<bookId>.json` に書かれ、読み直した値に出ること。
//
// この試験は、試験が差し込んだ動き（`reader.ipc.setBehavior`。詳細設計§7.1「IPC の処理の差し替え」）を使わない。差し込むと、
// 本番の処理を通らないので、つながっていることが確かめられない。
//
// 試験の名前の `@env` は、特定の AC でなく、経路の配線そのものを確かめる、足場の試験（docs/05 §5.36）。
// 位置・しおり・ハイライトが、再起動のあとも残ることと、強制終了の地点（`userdata:before-rename`）の実機での確認は、M2-10d。
//
// あえてやらなかったこと：
// - 再起動をまたぐ確認。M2-10d が、強制終了の地点の配線と一緒に確かめる。
// - 入力が壊れているときの失敗。入力の検証の配線は、ipc-wiring.spec.ts が、窓口の 24 の経路について確かめている。
// - 本の削除に伴う読書データの削除（M2-09）。

const CFI = 'epubcfi(/6/4!/4/2/1:0)';
const AT = '2026-12-11T09:30:00.000Z';
const BOOKMARK_ID = '3b241101-e2bb-4255-8caf-4136c566a962';
const ANNOTATION_ID = '9b2c6d7e-0f43-4a8f-bd1a-5c0f6a2e7d11';
/** 形は正しいが、蔵書にない本の ID。 */
const UNKNOWN_BOOK_ID = 'c'.repeat(64);

const POSITION = { cfi: CFI, progress: 0.25, chapterTitle: '第一章', updatedAt: AT };
const BOOKMARK = { id: BOOKMARK_ID, cfi: CFI, label: '', chapterTitle: '一', createdAt: AT };
const HIGHLIGHT = {
  id: ANNOTATION_ID,
  cfi: CFI,
  text: '吾輩は猫である。',
  color: 'pink',
  note: '',
  chapterTitle: null,
  createdAt: AT,
  updatedAt: AT,
};

type PageFunction = (...args: unknown[]) => Promise<unknown>;

/** 画面の世界の、窓口を、名前（`userdata.load` など）で呼ぶための見方。このフォルダの型検査は DOM を持たない。 */
interface PageDynamicGlobals {
  readonly readerApi: Readonly<
    Record<string, Readonly<Record<string, PageFunction | undefined>> | undefined>
  >;
}

/** 窓口の関数を、名前で呼ぶ。拒否されない（失敗は `Result`）ので、返ってきた値を、そのまま返す。 */
function callWindowFunction(page: Page, name: string, args: readonly unknown[]): Promise<unknown> {
  return page.evaluate(
    ({ functionName, functionArgs }) => {
      const [group, member] = functionName.split('.');
      const target =
        group === undefined || member === undefined
          ? undefined
          : (globalThis as unknown as PageDynamicGlobals).readerApi[group]?.[member];
      if (target === undefined) throw new Error(`窓口に ${functionName} が、ない`);
      return target(...functionArgs);
    },
    { functionName: name, functionArgs: args },
  );
}

/** 成功（`{ ok: true, value }`）の値を取り出す。失敗なら、試験の失敗にする。 */
function successValue(result: unknown): unknown {
  const found = result as { ok?: boolean; value?: unknown };
  if (found.ok !== true) throw new Error(`成功のはず：${JSON.stringify(result)}`);
  return found.value;
}

/** ダイアログで EPUB を選んで取り込み、取り込んだ本の ID を返す。 */
async function importBook(reader: ReaderApp, path: string): Promise<BookId> {
  await reader.dialogs.queueOpen({ selected: [path] });
  const sources = successValue(await callWindowFunction(reader.window, 'import.pick', []));
  const outcomes = successValue(
    await callWindowFunction(reader.window, 'import.run', [sources]),
  ) as { status: string; book?: { id: string } }[];
  const book = outcomes[0]?.book;
  if (outcomes[0]?.status !== 'imported' || book === undefined) {
    throw new Error(`取り込めたはず：${JSON.stringify(outcomes)}`);
  }
  return book.id as BookId;
}

/** 6 経路を、蔵書にない本に対して呼ぶときの、窓口の関数と引数（入力は、main の検証を通る形）。 */
const CALLS_FOR_UNKNOWN_BOOK: readonly (readonly [string, readonly unknown[]])[] = [
  ['userdata.load', [UNKNOWN_BOOK_ID]],
  ['userdata.savePosition', [UNKNOWN_BOOK_ID, POSITION]],
  ['userdata.upsertBookmark', [UNKNOWN_BOOK_ID, BOOKMARK]],
  ['userdata.deleteBookmark', [UNKNOWN_BOOK_ID, BOOKMARK_ID]],
  ['userdata.upsertHighlight', [UNKNOWN_BOOK_ID, HIGHLIGHT]],
  ['userdata.deleteHighlight', [UNKNOWN_BOOK_ID, ANNOTATION_ID]],
];

test.describe('読書データの経路（実Electron） @env', () => {
  test('蔵書にない本への 6 経路の呼び出しは、NOT_FOUND（BOOK_NOT_IN_LIBRARY）で断られ、何も書かれない。経路がつながっていないとき（IO）とは区別できる', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();

    for (const [name, args] of CALLS_FOR_UNKNOWN_BOOK) {
      expect(await callWindowFunction(reader.window, name, args), name).toStrictEqual({
        ok: false,
        error: { code: 'NOT_FOUND', detail: 'BOOK_NOT_IN_LIBRARY' },
      });
    }

    const generation = await activeGenerationRoot(reader.userDataDir);
    expect(await readdir(userdataDirPath(generation))).toEqual([]);
    expect(await reader.ipc.errors()).toStrictEqual([]);
  });

  test('取り込んだ本は、読書データが空で読め、位置・しおり・ハイライトの保存と削除が、読み直した値と userdata/<bookId>.json に出る', async ({
    launchReaderApp,
  }) => {
    const reader = await launchReaderApp();
    const bookId = await importBook(reader, generatedBook('F-03'));
    const generation = await activeGenerationRoot(reader.userDataDir);
    const load = async (): Promise<unknown> =>
      successValue(await callWindowFunction(reader.window, 'userdata.load', [bookId]));
    const call = async (name: string, ...args: unknown[]): Promise<unknown> =>
      callWindowFunction(reader.window, name, [bookId, ...args]);
    const saved = { ok: true, value: undefined };

    // 取り込んだ直後：位置なし・しおりなし・ハイライトなし
    const empty = {
      schemaVersion: SCHEMA_VERSION,
      bookId,
      position: null,
      bookmarks: [],
      highlights: [],
    };
    expect(await load()).toStrictEqual(empty);

    // 保存（位置・しおり・ハイライト）：読み直した値と、ファイルの両方に出る
    expect(await call('userdata.savePosition', POSITION)).toStrictEqual(saved);
    expect(await call('userdata.upsertBookmark', BOOKMARK)).toStrictEqual(saved);
    expect(await call('userdata.upsertHighlight', HIGHLIGHT)).toStrictEqual(saved);
    const full = { ...empty, position: POSITION, bookmarks: [BOOKMARK], highlights: [HIGHLIGHT] };
    expect(await load()).toStrictEqual(full);
    const file = userdataFilePath(generation, bookId);
    expect(JSON.parse(await readFile(file, 'utf8'))).toStrictEqual(full);

    // 削除（しおり・ハイライト）：位置は残る。同じ削除をもう 1 回呼んでも成功する（冪等）
    expect(await call('userdata.deleteBookmark', BOOKMARK_ID)).toStrictEqual(saved);
    expect(await call('userdata.deleteHighlight', ANNOTATION_ID)).toStrictEqual(saved);
    expect(await call('userdata.deleteBookmark', BOOKMARK_ID)).toStrictEqual(saved);
    const afterDelete = { ...empty, position: POSITION };
    expect(await load()).toStrictEqual(afterDelete);
    expect(JSON.parse(await readFile(file, 'utf8'))).toStrictEqual(afterDelete);

    // 一時ファイルは、残らない
    expect(await readdir(userdataDirPath(generation))).toEqual([`${bookId}.json`]);
    expect(await reader.ipc.errors()).toStrictEqual([]);
  });
});
