import type { CRASH_POINT_NAMES } from '../../shared/constants.ts';

// 強制終了の地点（詳細設計§7.1「強制終了の地点」、テスト計画書§7.1）。保存の処理が、地点に来たところで呼ぶ関数の型と、
// 何もしない既定。ここは、本番のバンドルにも入るが、型と空の関数だけで、環境変数は見ない。終わらせる中身は、
// 試験用ビルドだけの `src/main/test-hooks/crash-point.ts`。
//
// あえてやらなかったこと：
// - ここで環境変数を読むこと。本番のアプリが、環境変数ひとつで、プロセスを終えられてしまう。読むのは、
//   `__READER_TEST_HOOKS__` が真のときだけ呼ばれる、試験用の仕掛けの側に限る。

/** 強制終了の地点の名前（`CRASH_POINT_NAMES` のどれか）。 */
export type CrashPointName = (typeof CRASH_POINT_NAMES)[number];

/** 地点に来たことを知らせる関数。その地点が指定されているときだけ、プロセスを終える。 */
export type CrashPoint = (name: CrashPointName) => void;

/** 何もしない地点。本番のビルドと、地点を使わない試験が渡す。 */
export const noCrashPoint: CrashPoint = () => undefined;
