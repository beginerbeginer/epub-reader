import type { AppError } from '../../shared/types/errors.ts';

// 蔵書の索引にない本への呼び出しの失敗（詳細設計§5.2 の契約）。読書データの経路（userdata-handlers.ts）と、最終閲覧日時の経路
// （library-handlers.ts の `library:markOpened`）が、同じ失敗を返す。受け取った側が書き換えても、次の結果に響かないよう、
// 呼ぶたびに作る。
//
// あえてやらなかったこと：
// - 2 つの処理に、同じ 1 行を書き写すこと。`detail` の文字列は、2 つの経路が守る契約で、片方だけを直すと、食い違いに気づけない。
export const notInLibrary = (): AppError => ({ code: 'NOT_FOUND', detail: 'BOOK_NOT_IN_LIBRARY' });
