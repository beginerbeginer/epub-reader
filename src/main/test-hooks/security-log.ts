import type { SecurityEvent } from '../security/types.ts';

// 試験用ビルドだけの、止めた・断ったことの記録（詳細設計§7.2 の `observer`、テスト計画書§6）。
// 呼ぶのは、src/main/index.ts の `if (__READER_TEST_HOOKS__)` の中だけ。本番ビルドでは、ここは呼ばれず、バンドルから消える。
// SEC-02〜04 の「main が止めた数」は、この記録で数える。実Electronの試験は、`app.evaluate` で、main の globalThis に
// 置いたこの記録を読む。
//
// あえてやらなかったこと：
// - 記録の数の上限。上限を超えた分を捨てると、「0件」を確かめる試験が、黙って少なく数えて通ってしまう。
//   試験用ビルドが動く時間は短く、1つの記録は小さいので、上限のない配列で足りる。
// - 記録を、ファイルや画面（renderer）へ送ること。送り先が増えるほど、本番に残る仕掛け（IPC など）が増える。
//   記録は、main の中の配列だけに置き、試験が `app.evaluate` で読む。
// - 記録の置き場所の名前を、`READER_TEST_` で始めること。その接頭辞は、環境変数の名前の決まりで、本番に出てはならない名前の
//   目印（scripts/build-modes.test.ts）。ここは globalThis のキーで、試験用ビルドにしか入らない。

/** 試験が読む、記録の置き場所（main の globalThis のキー）。試験の補助 `tests/e2e/support/reader-app.ts` が、同じ名前で読む。 */
export const SECURITY_LOG_KEY = '__readerSecurityLog';

export interface SecurityLog {
  /** `installSecurity`・`guardWebContents` の `observer` に渡す受け口。 */
  readonly observer: (event: SecurityEvent) => void;
  /** これまでの記録（古い順）の写し。返した配列を書き換えても、記録は変わらない。 */
  events(): SecurityEvent[];
  /** 記録を空にする。 */
  clear(): void;
}

/** 記録を1つ作る。 */
export function createSecurityLog(): SecurityLog {
  let recorded: SecurityEvent[] = [];
  return {
    observer: (event) => {
      // 渡された値の写しを積む：あとで元の値が書き換わっても、記録は変わらない。
      recorded.push({ ...event });
    },
    events: () => recorded.map((event) => ({ ...event })),
    clear: () => {
      recorded = [];
    },
  };
}

/**
 * 記録を作り、`target`（main では globalThis）の `SECURITY_LOG_KEY` に置いて、`observer` を返す。
 * 置いた記録は、列挙されない（globalThis の持ち物を数える処理に混ざらない）。
 * 同じ対象にもう一度置くと、置き換わる（前の記録は、読めなくなる）。
 */
export function installSecurityLog(target: object): (event: SecurityEvent) => void {
  const log = createSecurityLog();
  Object.defineProperty(target, SECURITY_LOG_KEY, {
    value: log,
    enumerable: false,
    writable: false,
    configurable: true,
  });
  return log.observer;
}
