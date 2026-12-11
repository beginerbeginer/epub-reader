import { POSITION_DEBOUNCE_MS, POSITION_MAX_INTERVAL_MS } from '../../../shared/constants.ts';
import { err, ok } from '../../../shared/result.ts';
import type { Result } from '../../../shared/result.ts';
import type { AppError } from '../../../shared/types/errors.ts';
import type { BookId, IsoDateTime } from '../../../shared/types/ids.ts';
import type { ReadingPosition } from '../../../shared/types/user-data.ts';
import type { Relocation } from '../ports/reader-engine.ts';
import type { StoragePort } from '../ports/storage-port.ts';

// 読書位置の保存の規則（詳細設計§11.2「PositionSaver の規則」。M3-12a-1）。本を開くたびに、その本のために1つ作る。
// エンジンの位置の通知（`Relocation`）のうち、利用者が動かしたもの（`user`・`jump`）だけを、待ち時間をおいて保存する。
//
// あえてやらなかったこと：
// - 待ち時間を、時刻（`Date.now()` など）の差で数えること。「最後の変更から」と「最初の未保存の変更から」を、
//   別々のタイマーに任せれば、時刻を読む場所がなくなり、偽のタイマーだけで試験できる。
// - 保存に失敗したあとの、自動の再試行（待ち時間を延ばしながらの再試行）。再試行の機会は、利用者の操作（位置の変更）と
//   終了（`flush`）で足りる。タイマーを増やすと、失敗が続くときに書き込みが続き、試験も時間に頼る。
// - 直前に保存した位置と同じなら書かない、という比較。同じ位置が続けて来るのは、利用者が行き来したときだけで、
//   書き込みは数秒に1回に収まる。比べる仕事のほうが多い。
// - 閉じたあとの通知を、ここで断ること。`ReaderService` が、閉じる前にエンジンの通知を聞くのをやめるので、届かない。

export interface PositionSaver {
  /** エンジンの位置変更を受ける。復元中は無視する。 */
  onRelocate(relocation: Relocation): void;
  /** 復元中は、通知を捨てる（`cause` に関わらず）。保留中の位置には、触れない。 */
  setRestoring(restoring: boolean): void;
  /** 待ち時間を待たずに、保留中の位置を保存する。進行中の書き込みの終わりも待つ。 */
  flush(): Promise<Result<void, AppError>>;
}

export interface PositionSaverDeps {
  bookId: BookId;
  storage: Pick<StoragePort, 'savePosition'>;
  /** `ReadingPosition.updatedAt` に入れる日時。保存を始めるときに読む。 */
  clock: () => IsoDateTime;
  /** 保存に成功するたびに呼ぶ。 */
  onSaved: () => void;
  /** 保存に失敗するたびに呼ぶ（`flush` の失敗も）。 */
  onFailure: (error: AppError) => void;
}

type Timer = ReturnType<typeof setTimeout>;

/** 保存先が出した例外を、`IO` の失敗にする。`detail` は、ログ用（画面には出さない）。 */
function storageFailure(error: unknown): AppError {
  const kind = error instanceof Error ? error.name : 'Error';
  const message = error instanceof Error ? error.message : String(error);
  return { code: 'IO', detail: `${kind}: ${message}` };
}

export function createPositionSaver({
  bookId,
  storage,
  clock,
  onSaved,
  onFailure,
}: PositionSaverDeps): PositionSaver {
  /** まだ保存していない、いちばん新しい位置。 */
  let pending: Relocation | null = null;
  let restoring = false;
  /** 最後の変更から `POSITION_DEBOUNCE_MS`。変わるたびに、数え直す。 */
  let debounceTimer: Timer | null = null;
  /** 最初の未保存の変更から `POSITION_MAX_INTERVAL_MS`。保存するまで、数え直さない。 */
  let maxTimer: Timer | null = null;
  /** 書き込みを、位置が変わった順に1つずつ行うための列。末尾は、最後に頼んだ書き込みが終わる約束。 */
  let chain: Promise<void> = Promise.resolve();

  function clearTimers(): void {
    if (debounceTimer !== null) clearTimeout(debounceTimer);
    if (maxTimer !== null) clearTimeout(maxTimer);
    debounceTimer = null;
    maxTimer = null;
  }

  function takePending(): Relocation | null {
    const taken = pending;
    pending = null;
    return taken;
  }

  /** 書き込みを1回行う。失敗しても、例外にはしない（列を止めない）。 */
  async function persist(relocation: Relocation): Promise<Result<void, AppError>> {
    const position: ReadingPosition = {
      cfi: relocation.cfi,
      progress: relocation.progress,
      chapterTitle: relocation.chapterTitle,
      updatedAt: clock(),
    };
    let result: Result<void, AppError>;
    try {
      result = await storage.savePosition(bookId, position);
    } catch (error) {
      result = err(storageFailure(error));
    }
    if (result.ok) {
      onSaved();
      return result;
    }
    // 書き込みの最中に、もっと新しい位置が来ていたら、そちらを残す（古い位置で、上書きしない）
    pending ??= relocation;
    onFailure(result.error);
    return result;
  }

  function enqueue(relocation: Relocation): Promise<Result<void, AppError>> {
    const written = chain.then(() => persist(relocation));
    // 呼び出し側の例外（`onSaved`・`onFailure`）で、列が壊れたままにならないようにする
    chain = written.then(
      () => undefined,
      () => undefined,
    );
    return written;
  }

  function saveNow(): void {
    clearTimers();
    const relocation = takePending();
    if (relocation !== null) void enqueue(relocation);
  }

  return {
    onRelocate: (relocation) => {
      if (restoring) return;
      if (relocation.cause !== 'user' && relocation.cause !== 'jump') return;
      pending = relocation;
      if (debounceTimer !== null) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(saveNow, POSITION_DEBOUNCE_MS);
      maxTimer ??= setTimeout(saveNow, POSITION_MAX_INTERVAL_MS);
    },
    setRestoring: (value) => {
      restoring = value;
    },
    flush: async () => {
      clearTimers();
      // 進行中の書き込みが失敗すると、その位置が保留に戻る。待ったあとで取り出せば、もう一度書ける
      await chain;
      clearTimers();
      const relocation = takePending();
      if (relocation === null) return ok(undefined);
      return enqueue(relocation);
    },
  };
}
