import type { Result } from '../../../shared/result.ts';
import type { AppError } from '../../../shared/types/errors.ts';

// 終了時の保存依頼（`readerApi.lifecycle.onFlushRequest`。詳細設計§7.4「画面の側」。M2-06c）に登録する処理を作る。
// 登録は、組み立ての根（`main.tsx`）が行う：窓口（`window.readerApi`）は、ここから見えない（D-01。application は、窓口を知らない）。
//
// あえてやらなかったこと：
// - 失敗を、成功として返すこと。保存できていないのに、「終わった」と、main に伝えることになる。投げれば、preload は応えず、
//   main は、時間切れ（`FLUSH_TIMEOUT_MS`）で終える。
// - 失敗を、`lifecycle:flushDone` の内容で main に伝えること。未保存の選択肢（基本設計§6.4）は M5。
// - 保存のほかに、入力中の注釈の確定を足すこと。注釈は M4。

/** 位置の保存を確定する窓口（`ReaderService`）のうち、ここで使う部分。 */
export interface Flushable {
  flush(): Promise<Result<void, AppError>>;
}

/** 依頼を受けるたびに、保存を確定する。失敗なら、例外を投げる。 */
export function createFlushHandler(service: Flushable): () => Promise<void> {
  return async () => {
    const result = await service.flush();
    if (!result.ok) throw new Error(`終了時の保存に失敗した（${result.error.code}）`);
  };
}
