// 書き込みの直列化（詳細設計§8.3。M2-02）：同じキー（`library`・`userdata:<bookId>` など）の処理を、呼んだ順に、
// 1つずつ実行する。違うキーの処理は、互いを待たない。
//
// あえてやらなかったこと：
// - 処理の中から、同じキーに処理を足して、終わりを待つこと。足した処理は、いまの処理が終わってから動くので、いまの処理が
//   終わらず、止まる。検出はしない。呼ぶ側が避ける。
// - 全キーを止めて、`BUSY` を返す仕組み。バックアップの書き出し・復元（M5-05・M5-06）が、必要になったときに足す。
// - 処理の時間切れ。終了時の待ちの時間切れは、呼ぶ側が `FLUSH_TIMEOUT_MS` でかける（詳細設計§7.4）。
// - 失敗した処理の再試行。失敗は、その処理を呼んだ側へ、そのまま返す。
// - `drain` を、処理の残りを繰り返し確かめる作り（ループ）にすること。確かめる側が止まらなくなったとき、約束を待つ
//   だけの繰り返しは、プロセスを占有し、時間切れ（タイマー）も動けなくなる。処理がなくなったときに、待っている人へ知らせる。

export interface WriteQueue {
  /** 同じキーの処理を、順番に実行する。処理の結果（値、または例外）を、そのまま返す。 */
  run<T>(key: string, task: () => Promise<T>): Promise<T>;
  /** 全キーの処理が終わるのを待つ（終了・バックアップの前）。待つあいだに足された処理も待つ。拒否されない。 */
  drain(): Promise<void>;
}

export function createWriteQueue(): WriteQueue {
  // キーごとの、いちばん後ろの処理が終わったら、解決する約束。拒否されない（失敗は、呼んだ側が受け取る）。
  // 処理がなくなったキーは、消す（本ごとのキーが、使い終わっても、残り続けない）。空であることが、「処理がない」印
  const tails = new Map<string, Promise<void>>();
  // `drain` を呼んで、処理がなくなるのを待っている人たち
  let idleWaiters: (() => void)[] = [];

  return {
    run<T>(key: string, task: () => Promise<T>): Promise<T> {
      const previous = tails.get(key) ?? Promise.resolve();
      // `task` は、前の処理が終わってから呼ぶ。その場で投げても、拒否と同じになる（`then` が、拒否に変える）
      const result = previous.then(() => task());
      const tail = result.then(
        () => undefined,
        () => undefined,
      );
      tails.set(key, tail);
      void tail.then(() => {
        // あとに足された処理があれば、そちらが終わったときに、片づける
        if (tails.get(key) !== tail) return;
        tails.delete(key);
        if (tails.size > 0) return;
        const waiters = idleWaiters;
        idleWaiters = [];
        for (const resolve of waiters) resolve();
      });
      return result;
    },

    drain(): Promise<void> {
      if (tails.size === 0) return Promise.resolve();
      return new Promise<void>((resolve) => {
        idleWaiters.push(resolve);
      });
    },
  };
}
