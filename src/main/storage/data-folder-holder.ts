import type { AppError } from '../../shared/types/errors.ts';
import { openDataFolder } from './data-folder.ts';
import type { OpenedDataFolder } from './data-folder.ts';

// 起動時に開いたデータフォルダの結果を持つ（詳細設計§7.1「データフォルダを開く」。M2-04）。
// Electron に依存しない（試験は、Electron なしで動かす）。`main/index.ts` が、起動の順序の 4 で、`open()` を呼び、
// プロトコルの `dataRoot`（§7.3）には、`generationRoot` を渡す。IPC の処理（M2-08e 以降）は、`state()` から、
// 索引の内容（`opened.library`）や、開けなかった失敗（`error`）を読む。
//
// あえてやらなかったこと：
// - 開けなかったあとの、開き直し（再試行）。同じ壊れた状態を、何度も読むだけで、直らない。復元（M5）が、世代を替えるとき
//   必要な形（開き直し、世代の切り替え）で、足す。
// - `open` の差し替えのほかに、`now`・`fs`・世代 ID の乱数を、開く関数へ渡せるようにすること。部品が渡すのは、場所と版だけ。
//   失敗や例外は、`open` ごと差し替えて起こす。書き込みの失敗の注入は、`openDataFolder` の試験（M2-03a）が持つ。
// - 状態を、呼ぶ側（`index.ts`）の変数にして、部品を作らないこと。開けなかったときの扱い（`book`・`cover` は 503、IPC は
//   失敗を返す）が、呼ぶ側に散らばり、試験が、Electron を起動しないと、できなくなる。
// - 開けていないときの `generationRoot()` が、空の文字列や、仮のパスを返すこと。プロトコルが、別の場所のファイルを、
//   読んでしまうかもしれない。例外にすれば、プロトコルは 503 で断る（§7.3）。

export type DataFolderState =
  /** まだ開いていない（開いている途中も）。 */
  | { readonly kind: 'pending' }
  /** 開けた（検証が通り、回収もすんだ）。 */
  | { readonly kind: 'open'; readonly opened: OpenedDataFolder }
  /** 開けなかった。データには、何も書かず、何も消していない（`openDataFolder` の決まり。詳細設計§8.5）。 */
  | { readonly kind: 'unavailable'; readonly error: AppError };

export interface DataFolderHolder {
  /** いまの状態。 */
  readonly state: () => DataFolderState;
  /**
   * 有効世代のフォルダ（`OpenedDataFolder.generationRoot`）。`open` でないとき（開く前・開けなかったとき）は、例外を投げる。
   * プロトコルの `dataRoot` に、そのまま渡す（例外は、プロトコルが 503 にする）。
   */
  readonly generationRoot: () => string;
  /**
   * データフォルダを開き（`openDataFolder`。詳細設計§8.1・§8.5）、結果を持つ。何度呼んでも、開くのは 1 回だけ（同時に呼んでも）。
   * 失敗は、例外にせず、`unavailable` にする。
   */
  readonly open: () => Promise<DataFolderState>;
}

export interface DataFolderHolderOptions {
  /** `<userData>/ReaderData`。 */
  readonly root: string;
  /** `meta.json` の `appVersion` に入れる。 */
  readonly appVersion: string;
  /** 開く関数。既定は `openDataFolder`。試験が、失敗と例外を起こすために差し替える。 */
  readonly open?: typeof openDataFolder;
  /** `open` が例外を投げたとき、元の例外を渡す（main が、標準エラーへ書く）。 */
  readonly onUnexpectedError?: (error: unknown) => void;
}

/** 予期しない例外のとき、`error.detail` に入れる固定の文言。元のメッセージ（パスを含みうる）は、入れない。 */
const UNEXPECTED_DETAIL = 'データフォルダを開く処理で、予期しない例外が起きた';

/** 記録の失敗で、起動を止めない。ほかに、知らせる先がない。 */
function reportQuietly(report: ((error: unknown) => void) | undefined, error: unknown): void {
  try {
    report?.(error);
  } catch {
    // 記録の失敗は、握りつぶす（状態は、記録の前に、決めてある）
  }
}

export function createDataFolderHolder(options: DataFolderHolderOptions): DataFolderHolder {
  const openFolder = options.open ?? openDataFolder;
  let state: DataFolderState = { kind: 'pending' };
  let opening: Promise<DataFolderState> | undefined;

  const run = async (): Promise<DataFolderState> => {
    try {
      const result = await openFolder({ root: options.root, appVersion: options.appVersion });
      state = result.ok
        ? { kind: 'open', opened: result.value }
        : { kind: 'unavailable', error: result.error };
    } catch (error) {
      state = { kind: 'unavailable', error: { code: 'IO', detail: UNEXPECTED_DETAIL } };
      reportQuietly(options.onUnexpectedError, error);
    }
    return state;
  };

  return {
    state: () => state,
    generationRoot: () => {
      if (state.kind !== 'open') throw new Error('データフォルダを、開けていない');
      return state.opened.generationRoot;
    },
    open: () => {
      opening ??= run();
      return opening;
    },
  };
}

/** 開けなかったことの、標準エラーへ書く 1 行（改行で終わる）。`code` と `detail` だけで、パスは入らない。 */
export function describeUnavailable(error: AppError): string {
  const detail = error.detail === undefined || error.detail === '' ? '' : `（${error.detail}）`;
  return `データフォルダを開けなかった：${error.code}${detail}\n`;
}
