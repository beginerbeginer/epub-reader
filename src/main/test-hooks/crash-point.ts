import { CRASH_POINT_NAMES, TEST_CRASH_AT_ENV } from '../../shared/constants.ts';
import { noCrashPoint } from '../storage/crash-point.ts';
import type { CrashPoint, CrashPointName } from '../storage/crash-point.ts';

// 試験用ビルドだけの、強制終了の地点（詳細設計§7.1「強制終了の地点」、テスト計画書§7.1）。呼ぶのは、src/main/index.ts の
// `if (__READER_TEST_HOOKS__)` の中だけ（配線は M2-04）。本番ビルドでは、ここは呼ばれず、バンドルから消える。
//
// あえてやらなかったこと：
// - 終わらせる方法に `process.exit()` を使うこと。`exit` の処理が走り、本物の強制終了（電源断・kill）と違うものを試すことになる。
// - 終わらせる方法に `process.abort()` を使うこと。OS の異常終了の報告が出て、自動の試験を止めることがある（macOS）。
//   `SIGKILL` は、報告が出ず、後始末が走らないことが確実。
// - 地点の名前でない値を、黙って無効（地点なし）にすること。打ち間違いのまま起動すると、強制終了が起きず、試験が
//   「終わらなかった」ことに気づかないまま、別の結果を確かめてしまう。起動の時点で、理由つきで断る。
// - この関数の中での、定数 __READER_TEST_HOOKS__ の判定。判定は呼ぶ側の1か所に置く（prepareTestBuild と同じ）。
// - `kill` が戻ってきたときの後始末（例外を投げるなど）。`SIGKILL` は、受けたプロセスを、続きの処理を走らせずに終える。

/** 準備の結果。`refused` のときは、アプリを始めずに終了する。 */
export type CrashPointStart =
  | { readonly kind: 'ready'; readonly crashPoint: CrashPoint }
  | { readonly kind: 'refused'; readonly message: string };

/** 自分に `SIGKILL` を送る。`exit` の処理も、`before-quit` も、書き込みの続きも、何も走らない。 */
function killSelf(): void {
  process.kill(process.pid, 'SIGKILL');
}

function isCrashPointName(value: string): value is CrashPointName {
  return (CRASH_POINT_NAMES as readonly string[]).includes(value);
}

/**
 * 環境変数 READER_TEST_CRASH_AT から、強制終了の地点を作る。無い・空なら、何もしない地点。地点の名前なら、
 * その地点に来たときだけ、`kill` を呼ぶ関数。地点の名前でないなら、断る。`kill` は、試験が差し替える。
 */
export function createCrashPoint(
  env: Readonly<Record<string, string | undefined>>,
  kill: () => void = killSelf,
): CrashPointStart {
  const target = env[TEST_CRASH_AT_ENV];
  if (target === undefined || target === '') return { kind: 'ready', crashPoint: noCrashPoint };
  if (!isCrashPointName(target)) {
    return {
      kind: 'refused',
      message:
        `${TEST_CRASH_AT_ENV} は、強制終了の地点の名前でなければなりません（指定された値：${target}）。` +
        `使える名前：${CRASH_POINT_NAMES.join('、')}。`,
    };
  }
  return {
    kind: 'ready',
    crashPoint: (name) => {
      if (name === target) kill();
    },
  };
}
