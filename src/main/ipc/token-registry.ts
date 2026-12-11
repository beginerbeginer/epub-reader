import { TOKEN_BYTES, TOKEN_PATTERN, TOKEN_TTL_MS } from '../../shared/constants.ts';
import { err, ok } from '../../shared/result.ts';
import type { Result } from '../../shared/result.ts';
import type { ValidationError } from '../../shared/types/errors.ts';
import { invalid } from '../../shared/validation.ts';

// ファイル選択の識別子（token）の登録簿（詳細設計§5.3、§6.5）。main のメモリの中だけで、発行と消費をする。
// Electron にも、時計にも、乱数にも直接は依存しない（`now`・`randomBytes` を受ける）。試験が、時間と乱数を差し替えるため。
//
// あえてやらなかったこと：
// - token に、パス・用途・期限を詰めて、署名や暗号で守ること。main のメモリの登録簿で足りる。token は乱数だけで中身がなく、
//   偽造や解析の余地がない。再起動をまたぐ token は要らない（期限は 60 秒）。
// - 使用済みと未発行を、別の失敗にすること。区別するには、使用済みの token を覚え続けることになる。
// - 用途が違う token を、使ったことにして消すこと。使われていない token を失うだけで、安全は増えない。
// - 未使用の token の件数の上限。token は、利用者の操作（ファイルの選択・ドロップ）でだけ発行され、60 秒で消える。
//   `issue` を失敗しうる形にすると、すべての呼び出し側が、起きない失敗を扱うことになる。
// - 同じ token が、すでに記録にあったときの、作り直し。16 バイトの乱数が、同時に有効な 1 万個の中で衝突する確率は、
//   約 10⁻³¹ で、無視できる。

/** token の用途。発行したときの用途と、使うときの用途が、同じでなければ通らない。 */
export const TOKEN_PURPOSES = ['import', 'restore', 'backup-save', 'markdown-save'] as const;
export type TokenPurpose = (typeof TOKEN_PURPOSES)[number];

interface TokenRecord {
  readonly purpose: TokenPurpose;
  readonly path: string;
  /** この時刻（`now()` と同じ単位。ミリ秒）になったら、無効。 */
  readonly expiresAt: number;
}

export interface TokenRegistryDeps {
  /** 単調に増える時計（ミリ秒）。システムの時計を変えられても、期限が伸び縮みしないように、本番は `performance.now()`。 */
  readonly now: () => number;
  readonly randomBytes: (size: number) => Uint8Array;
}

export interface TokenRegistry {
  /** token を発行して、パスと用途を記録する。 */
  readonly issue: (purpose: TokenPurpose, path: string) => string;
  /** token を使う。通れば、記録したパスを返して、記録を消す（使い捨て）。 */
  readonly consume: (token: string, purpose: TokenPurpose) => Result<string, ValidationError>;
  /** いま持っている記録の数。期限切れで、まだ掃除していないものを含む（掃除が働くことを、試験が確かめるための窓口）。 */
  readonly recordCount: () => number;
}

export function createTokenRegistry(deps: TokenRegistryDeps): TokenRegistry {
  const records = new Map<string, TokenRecord>();

  function newToken(): string {
    const token = Buffer.from(deps.randomBytes(TOKEN_BYTES)).toString('hex');
    // 受ける側の検証（M2-05a）を、発行した token が通らなくなるのを防ぐ。乱数の長さの誤りは、内部の不整合なので、例外にする
    if (!TOKEN_PATTERN.test(token)) {
      throw new Error('発行した token の形が TOKEN_PATTERN に合わない（randomBytes の長さの誤り）');
    }
    return token;
  }

  /** 期限切れの記録を、すべて消す。 */
  function sweepExpired(now: number): void {
    for (const [token, record] of records) {
      if (now >= record.expiresAt) records.delete(token);
    }
  }

  return {
    issue: (purpose, path) => {
      const now = deps.now();
      sweepExpired(now);
      const token = newToken();
      records.set(token, { purpose, path, expiresAt: now + TOKEN_TTL_MS });
      return token;
    },
    consume: (token, purpose) => {
      const record = records.get(token);
      if (record === undefined) return err(invalid('token: 発行の記録にない'));
      if (deps.now() >= record.expiresAt) {
        records.delete(token);
        return err(invalid('token: 期限切れ'));
      }
      if (record.purpose !== purpose) return err(invalid('token: 用途が違う'));
      records.delete(token);
      return ok(record.path);
    },
    recordCount: () => records.size,
  };
}
