import { describe, expect, it } from 'vitest';
import { APP_CSP, CSP_HEADER_NAME, withAppCsp } from '../../src/main/security/csp.ts';

// アプリの文書に付ける CSP（詳細設計§7.2）。文字列そのものを、設計書の表のとおりに固定する。
// 1つでも緩めると（'unsafe-eval' を足す、script-src を広げる、など）、この試験が失敗する（CLAUDE.md 6）。
//
// あえてやらなかったこと：CSP を、実際のブラウザで解釈して確かめること。実Electronで、スクリプトが動かないこと、
// 外へ出られないことは、M1-05c・M1-05d の試験が確かめる。ここは、ヘッダの文字列と、付け方（既存のヘッダの置き換え）を確かめる。

describe('APP_CSP', () => {
  it('詳細設計§7.2 の表のとおりの文字列', () => {
    expect(APP_CSP).toBe(
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline' blob:",
        "img-src 'self' blob: data: app:",
        "font-src 'self' blob: data: app:",
        "connect-src 'self' app: blob:",
        "media-src 'none'",
        "object-src 'none'",
        "frame-src 'self' blob:",
        "base-uri 'none'",
        "form-action 'none'",
      ].join('; '),
    );
  });

  it('スクリプトは自分のオリジンのものだけ（unsafe-inline・unsafe-eval・データ・外部を許さない）', () => {
    const scriptSrc = APP_CSP.split('; ').find((directive) => directive.startsWith('script-src '));
    expect(scriptSrc).toBe("script-src 'self'");
    expect(APP_CSP).not.toContain('unsafe-eval');
    expect(APP_CSP).not.toMatch(/https?:|wss?:|\*/);
  });

  it('blob: を許すのは、style-src のほか、img-src・font-src・connect-src・frame-src だけ（スクリプトなどには足さない）', () => {
    // 本の CSS は blob: の URL の <link> で読み込まれる（#85）。足したのは style-src の1つだけで、ほかは足さない（CLAUDE.md 6）
    const withBlob = APP_CSP.split('; ')
      .filter((directive) => directive.split(' ').includes('blob:'))
      .map((directive) => directive.split(' ')[0]);
    expect(withBlob).toEqual(['style-src', 'img-src', 'font-src', 'connect-src', 'frame-src']);
  });

  it('同じディレクティブを2回書かない（2つ目は無視され、読み違えの元になる）', () => {
    const names = APP_CSP.split('; ').map((directive) => directive.split(' ')[0]);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('withAppCsp：応答のヘッダに、アプリの CSP を付ける', () => {
  it('ヘッダの名前は Content-Security-Policy', () => {
    expect(CSP_HEADER_NAME).toBe('Content-Security-Policy');
  });

  it('ヘッダがないときは、CSP だけを持つ表を返す', () => {
    expect(withAppCsp(undefined)).toEqual({ 'Content-Security-Policy': [APP_CSP] });
    expect(withAppCsp({})).toEqual({ 'Content-Security-Policy': [APP_CSP] });
  });

  it('ほかのヘッダは、そのまま残す', () => {
    const headers = {
      'Content-Type': ['text/html; charset=utf-8'],
      'X-Content-Type-Options': ['nosniff'],
    };

    expect(withAppCsp(headers)).toEqual({
      'Content-Type': ['text/html; charset=utf-8'],
      'X-Content-Type-Options': ['nosniff'],
      'Content-Security-Policy': [APP_CSP],
    });
  });

  it.each([
    'Content-Security-Policy',
    'content-security-policy',
    'CONTENT-SECURITY-POLICY',
    'Content-security-Policy',
  ])(
    '応答がすでに持つ CSP（名前の大文字小文字を問わない：%s）は取り除き、アプリの CSP だけにする',
    (name) => {
      const result = withAppCsp({
        [name]: ["default-src *; script-src 'unsafe-inline'"],
        'Content-Type': ['text/html'],
      });

      expect(result).toEqual({
        'Content-Type': ['text/html'],
        'Content-Security-Policy': [APP_CSP],
      });
      const cspNames = Object.keys(result).filter(
        (key) => key.toLowerCase() === 'content-security-policy',
      );
      expect(cspNames).toEqual(['Content-Security-Policy']);
    },
  );

  it('名前の大文字小文字だけが違う CSP が複数あっても、すべて取り除く', () => {
    const result = withAppCsp({
      'content-security-policy': ['a'],
      'Content-Security-Policy': ['b'],
      'CONTENT-SECURITY-POLICY-REPORT-ONLY': ['c'],
    });

    expect(result['Content-Security-Policy']).toEqual([APP_CSP]);
    expect(
      Object.keys(result).filter((key) => key.toLowerCase() === 'content-security-policy'),
    ).toEqual(['Content-Security-Policy']);
    // Report-Only は別のヘッダ（強制しない）。CSP と取り違えて消さない
    expect(result['CONTENT-SECURITY-POLICY-REPORT-ONLY']).toEqual(['c']);
  });

  it('渡された表を書き換えない', () => {
    const headers = { 'Content-Type': ['text/html'], 'content-security-policy': ['x'] };
    const snapshot = structuredClone(headers);

    withAppCsp(headers);

    expect(headers).toEqual(snapshot);
  });

  it('返す表の値の配列は、渡された配列と別物（あとから書き換えても、元に響かない）', () => {
    const contentType = ['text/html'];

    const result = withAppCsp({ 'Content-Type': contentType });
    result['Content-Type']?.push('x');

    expect(contentType).toEqual(['text/html']);
  });
});
