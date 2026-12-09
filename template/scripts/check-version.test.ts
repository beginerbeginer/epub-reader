// 実行：node --test "scripts/*.test.ts"
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkVersion } from './check-version.ts';

const changelog = (latest: string) => `# 変更履歴

## [Unreleased]

- 追加：何か

## [${latest}] - 2026-01-01

- 初回
`;

test('版が一致していれば、エラーなし', () => {
  assert.deepEqual(checkVersion({ packageVersion: '0.1.0', changelog: changelog('0.1.0') }), []);
});

test('package.json と CHANGELOG.md の版が違えば失敗する', () => {
  const errors = checkVersion({ packageVersion: '0.2.0', changelog: changelog('0.1.0') });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /0\.2\.0.*0\.1\.0/);
});

test('[Unreleased] は最新の版として数えない', () => {
  assert.deepEqual(checkVersion({ packageVersion: '1.0.0', changelog: changelog('1.0.0') }), []);
});

test('タグが一致していればエラーなし、違えば失敗する', () => {
  const base = { packageVersion: '0.1.0', changelog: changelog('0.1.0') };
  assert.deepEqual(checkVersion({ ...base, tag: 'v0.1.0' }), []);
  assert.equal(checkVersion({ ...base, tag: 'v0.1.1' }).length, 1);
  assert.equal(checkVersion({ ...base, tag: '0.1.0' }).length, 1);
});

test('rc 版も扱える', () => {
  assert.deepEqual(
    checkVersion({ packageVersion: '0.2.0-rc.1', changelog: changelog('0.2.0-rc.1'), tag: 'v0.2.0-rc.1' }),
    [],
  );
});

test('版の形式でない値、見出しなしは失敗する', () => {
  assert.ok(checkVersion({ packageVersion: undefined, changelog: changelog('0.1.0') }).length > 0);
  assert.ok(checkVersion({ packageVersion: '0.1.0', changelog: '# 変更履歴\n\n## [Unreleased]\n' }).length > 0);
});
