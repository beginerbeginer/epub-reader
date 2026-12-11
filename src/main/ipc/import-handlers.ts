import { err, ok } from '../../shared/result.ts';
import type { ImportSource } from '../../shared/types/import.ts';
import { importBooks as importBooksFromDisk } from '../import/import-books.ts';
import type { importBooks } from '../import/import-books.ts';
import type { DataSessionSource } from '../storage/data-session.ts';
import type { IpcHandlers } from './register.ts';
import type { TokenRegistry } from './token-registry.ts';

// 取り込みの 3 経路 `import:pick`・`import:fromPaths`・`import:run` の処理（詳細設計§6.5「取り込みと蔵書の経路の処理」。M2-08e1）。
// 選んだ・ドロップされたファイルのパスは、token の登録簿の中だけに置き、画面には token だけを返す（CLAUDE.md 7）。`import:run` が、
// token を消費して、パスを取り戻し、取り込み（`importBooks`。§9.4.3）に渡す。Electron に依存しない：ファイル選択のダイアログは、
// 関数として受ける（`main/index.ts` が、本物のダイアログを呼ぶ関数を渡す）。
//
// あえてやらなかったこと：
// - データフォルダが使えないのに、ダイアログを開いたり、token を発行したりすること。利用者に選ばせても、取り込めない。
//   3 経路とも、はじめに束（`DataSession`）を見て、使えなければ、その失敗を返す。
// - `import:run` で、先に消費した token を、取り消して戻すこと。登録簿に、戻す操作はない。token が使えないのは、画面の作りの
//   誤りか、期限切れ（60 秒）で、選び直せば足りる。そのため、1 つでも消費に失敗したら、そこで止め、取り込みは始めない。
// - `import:run` を、同時に 2 つ呼ばれたとき、全体を直列にすること。本の登録は、索引のキューで直列になる（§8.3）。同じ本の
//   2 つ目は、`duplicate` になる。コピーと判定は、並んでよい。
// - `importBooks` の例外を、ここで別の失敗にすること。受け口（`registerIpc`）が、固定の文言の `IO` の失敗にそろえる（§6.5）。
//   元の例外は、受け口が main のログに残す。
// - ファイルが本当にあるか、EPUB かを、先に確かめること。判定（§9.2）が、取り込むときに、1 冊ずつ行い、その本の拒否になる。
//   選んだあとで消されたファイルも、同じ扱いになる。
// - 取り込みの進み具合の通知と、取り消し。要件にない（FR-LIB-01 は、取り込めること）。

/** ファイル選択のダイアログの結果（Electron の `showOpenDialog` の結果の、使う部分）。 */
export interface PickedFiles {
  /** 利用者が、選ばずに閉じた。 */
  readonly canceled: boolean;
  readonly filePaths: readonly string[];
}

export interface ImportHandlerDeps {
  /** ファイルのパスを預け、token で受け取る登録簿（起動のときに 1 つ作る。ほかの経路〔復元・保存〕と共有する）。 */
  readonly tokens: Pick<TokenRegistry, 'issue' | 'consume'>;
  /** データフォルダの束。使えないときは、その失敗を、そのまま画面に返す。 */
  readonly session: DataSessionSource;
  /** EPUB を選ぶダイアログを開く（複数選べる）。 */
  readonly pickEpubFiles: () => Promise<PickedFiles>;
  /** 取り込みの流れ。既定は本物（§9.4.3）。試験が、呼ばれた引数を見るために、差し替える。 */
  readonly importBooks?: typeof importBooks;
}

export function createImportHandlers(
  deps: ImportHandlerDeps,
): Pick<IpcHandlers, 'import:pick' | 'import:fromPaths' | 'import:run'> {
  const runImport = deps.importBooks ?? importBooksFromDisk;

  /** パスごとに、用途 `import` の token を発行する。パスの順を保つ。 */
  const issueTokens = (paths: readonly string[]): ImportSource[] =>
    paths.map((path): ImportSource => ({
      kind: 'token',
      token: deps.tokens.issue('import', path),
    }));

  return {
    'import:pick': async () => {
      const session = deps.session();
      if (!session.ok) return session;
      const picked = await deps.pickEpubFiles();
      if (picked.canceled || picked.filePaths.length === 0) return err({ code: 'CANCELLED' });
      return ok(issueTokens(picked.filePaths));
    },

    'import:fromPaths': ({ paths }) => {
      const session = deps.session();
      if (!session.ok) return Promise.resolve(session);
      return Promise.resolve(ok(issueTokens(paths)));
    },

    'import:run': async ({ sources }) => {
      const session = deps.session();
      if (!session.ok) return session;
      const paths: string[] = [];
      for (const source of sources) {
        const used = deps.tokens.consume(source.token, 'import');
        if (!used.ok) return err(used.error);
        paths.push(used.value);
      }
      const { workDir, generationRoot, store } = session.value;
      return ok(await runImport(paths, { workDir, generationRoot, store }));
    },
  };
}
