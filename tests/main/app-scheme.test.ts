import { describe, expect, it, vi } from 'vitest';
import { registerAppScheme } from '../../src/main/protocol/scheme.ts';
import { APP_SCHEME } from '../../src/shared/constants.ts';

// app: スキームの権限（詳細設計§7.3）。権限は、増やすほど、本文のスクリプトが使える道が増える。
// 設計書の4つだけを、過不足なく固定する。1つ足す・外すと、この試験が落ちる（足すときは、設計書を先に直す）。
//
// 実Electronで、画面（app://ui）から app://book/<bookId> を fetch できること（corsEnabled の効き）は、
// tests/e2e/sp05-app-protocol.spec.ts が確かめる。

describe('registerAppScheme', () => {
  it('app スキームを、standard・secure・supportFetchAPI・corsEnabled で登録する（bypassCSP など、ほかの権限は付けない）', () => {
    const registerSchemesAsPrivileged = vi.fn();

    registerAppScheme({ registerSchemesAsPrivileged });

    expect(registerSchemesAsPrivileged).toHaveBeenCalledTimes(1);
    expect(registerSchemesAsPrivileged).toHaveBeenCalledWith([
      {
        scheme: 'app',
        privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
      },
    ]);
    // toHaveBeenCalledWith は、undefined の項目を同じとみなすので、キーの過不足は、別に確かめる
    const [schemes] = registerSchemesAsPrivileged.mock.calls[0] as [
      { scheme: string; privileges: object }[],
    ];
    expect(schemes).toHaveLength(1);
    expect(Object.keys(schemes[0]?.privileges ?? {}).sort()).toStrictEqual([
      'corsEnabled',
      'secure',
      'standard',
      'supportFetchAPI',
    ]);
  });

  it('スキーム名は、定数 APP_SCHEME', () => {
    expect(APP_SCHEME).toBe('app');
  });
});
