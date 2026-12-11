import type { Result } from '../../../src/shared/result.ts';
import { ok } from '../../../src/shared/result.ts';
import { DEFAULT_SETTINGS, SCHEMA_VERSION } from '../../../src/shared/constants.ts';
import type { ReaderApi } from '../../../src/shared/ipc/reader-api.ts';
import type { Book } from '../../../src/shared/types/book.ts';
import type { AppError } from '../../../src/shared/types/errors.ts';
import type {
  ImportOutcome,
  ImportSource,
  OpenSource,
  SaveTarget,
} from '../../../src/shared/types/import.ts';
import type { Settings } from '../../../src/shared/types/settings.ts';
import type { BookUserData } from '../../../src/shared/types/user-data.ts';
import { bookIdOf, makeBook } from './memory-fixtures.ts';

// 窓口（`ReaderApi`。詳細設計§6.3）の偽物。呼ばれた関数の名前と引数を、呼ばれた順に記録し、関数ごとに決めた `Result` を返す。
// 返す `Result` は、関数ごとに別のオブジェクト（試験が、同じ値がそのまま返ることを、`toBe` で確かめるため）。
//
// あえてやらなかったこと：関数ごとの返し方を、試験の中で、1 つずつ書くこと。窓口は 22 個の関数があり、
// 試験ごとに書くと、足し忘れと食い違いが出る。名前と引数の記録、返す値の表を、1 か所に置く。

/** 窓口の関数の名前（`<グループ>.<関数>`）。`lifecycle.onFlushRequest` は、ポートが呼ばないので、含めない。 */
export interface FakeResults {
  'library.load': Result<Book[], AppError>;
  'library.markOpened': Result<void, AppError>;
  'library.delete': Result<void, AppError>;
  'settings.load': Result<Settings, AppError>;
  'settings.save': Result<void, AppError>;
  'userdata.load': Result<BookUserData, AppError>;
  'userdata.savePosition': Result<void, AppError>;
  'userdata.upsertBookmark': Result<void, AppError>;
  'userdata.deleteBookmark': Result<void, AppError>;
  'userdata.upsertHighlight': Result<void, AppError>;
  'userdata.deleteHighlight': Result<void, AppError>;
  'import.pick': Result<ImportSource[], AppError>;
  'import.fromDroppedFiles': Result<ImportSource[], AppError>;
  'import.run': Result<ImportOutcome[], AppError>;
  'backup.pickZip': Result<OpenSource, AppError>;
  'backup.pickSave': Result<SaveTarget, AppError>;
  'backup.export': Result<void, AppError>;
  'backup.restore': Result<void, AppError>;
  'file.pickSave': Result<SaveTarget, AppError>;
  'file.writeText': Result<void, AppError>;
  'shell.openExternal': Result<void, AppError>;
  'shell.showDataFolder': Result<void, AppError>;
  'app.dataFolderPath': Result<string, AppError>;
}

export type ApiName = keyof FakeResults;

export interface ApiCall {
  readonly name: ApiName;
  readonly args: readonly unknown[];
}

export interface FakeReaderApi {
  readonly api: ReaderApi;
  /** 呼ばれた順の記録。 */
  readonly calls: ApiCall[];
  /** 関数ごとに返す `Result`。 */
  readonly results: FakeResults;
}

const emptyUserData = (): BookUserData => ({
  schemaVersion: SCHEMA_VERSION,
  bookId: bookIdOf('a'),
  position: null,
  bookmarks: [],
  highlights: [],
});

const defaultResults = (): FakeResults => ({
  'library.load': ok([makeBook(bookIdOf('a'))]),
  'library.markOpened': ok(undefined),
  'library.delete': ok(undefined),
  'settings.load': ok({ ...DEFAULT_SETTINGS }),
  'settings.save': ok(undefined),
  'userdata.load': ok(emptyUserData()),
  'userdata.savePosition': ok(undefined),
  'userdata.upsertBookmark': ok(undefined),
  'userdata.deleteBookmark': ok(undefined),
  'userdata.upsertHighlight': ok(undefined),
  'userdata.deleteHighlight': ok(undefined),
  'import.pick': ok([{ kind: 'token', token: 'picked' }]),
  'import.fromDroppedFiles': ok([{ kind: 'token', token: 'dropped' }]),
  'import.run': ok([]),
  'backup.pickZip': ok({ kind: 'token', token: 'zip' }),
  'backup.pickSave': ok({ kind: 'token', token: 'backup-save' }),
  'backup.export': ok(undefined),
  'backup.restore': ok(undefined),
  'file.pickSave': ok({ kind: 'token', token: 'markdown-save' }),
  'file.writeText': ok(undefined),
  'shell.openExternal': ok(undefined),
  'shell.showDataFolder': ok(undefined),
  'app.dataFolderPath': ok('/data/ReaderData'),
});

export function createFakeReaderApi(overrides: Partial<FakeResults> = {}): FakeReaderApi {
  const calls: ApiCall[] = [];
  const results: FakeResults = { ...defaultResults(), ...overrides };
  const respond = <K extends ApiName>(
    name: K,
    args: readonly unknown[],
  ): Promise<FakeResults[K]> => {
    calls.push({ name, args });
    return Promise.resolve(results[name]);
  };
  const api: ReaderApi = {
    library: {
      load: () => respond('library.load', []),
      markOpened: (bookId, at) => respond('library.markOpened', [bookId, at]),
      delete: (bookId) => respond('library.delete', [bookId]),
    },
    settings: {
      load: () => respond('settings.load', []),
      save: (settings) => respond('settings.save', [settings]),
    },
    userdata: {
      load: (bookId) => respond('userdata.load', [bookId]),
      savePosition: (bookId, position) => respond('userdata.savePosition', [bookId, position]),
      upsertBookmark: (bookId, bookmark) => respond('userdata.upsertBookmark', [bookId, bookmark]),
      deleteBookmark: (bookId, id) => respond('userdata.deleteBookmark', [bookId, id]),
      upsertHighlight: (bookId, highlight) =>
        respond('userdata.upsertHighlight', [bookId, highlight]),
      deleteHighlight: (bookId, id) => respond('userdata.deleteHighlight', [bookId, id]),
    },
    import: {
      pick: () => respond('import.pick', []),
      fromDroppedFiles: (files) => respond('import.fromDroppedFiles', [files]),
      run: (sources) => respond('import.run', [sources]),
    },
    backup: {
      pickZip: () => respond('backup.pickZip', []),
      pickSave: (suggestedName) => respond('backup.pickSave', [suggestedName]),
      export: (target) => respond('backup.export', [target]),
      restore: (source) => respond('backup.restore', [source]),
    },
    file: {
      pickSave: (kind, suggestedName) => respond('file.pickSave', [kind, suggestedName]),
      writeText: (target, text) => respond('file.writeText', [target, text]),
    },
    shell: {
      openExternal: (url) => respond('shell.openExternal', [url]),
      showDataFolder: () => respond('shell.showDataFolder', []),
    },
    app: {
      dataFolderPath: () => respond('app.dataFolderPath', []),
    },
    lifecycle: {
      onFlushRequest: () => () => undefined,
    },
  };
  return { api, calls, results };
}
