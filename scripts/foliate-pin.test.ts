import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

// foliate-js の固定（基本設計§3.2・§3.3.1、詳細設計§3.3、環境構築・ビルド手順書§6.3）の試験。
// 実行：node --test "scripts/*.test.ts"（pnpm test:scripts）。
//
// 固定したコミットの SHA は、3か所に出てくる。サブモジュールの指すコミット（これが正）、
// docs/spikes/SP-00.md（技術スパイク計画書§5のひな形）、基本設計書§3.3.1 の版の表。SHA を上げるとき、
// 記録の更新を忘れると、どれを信じてよいか分からなくなる。ここで、3つの一致を見張る。
const root = fileURLToPath(new URL('..', import.meta.url));
const SUBMODULE = 'vendor/foliate-js';
const UPSTREAM = 'https://github.com/johnfactotum/foliate-js';

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

/** インデックスに記録された、サブモジュールの指すコミット（`160000 <sha> 0<タブ><パス>`） */
function pinnedSha(): string {
  const line = git('ls-files', '-s', '--', SUBMODULE);
  const match = /^160000 ([0-9a-f]{40}) 0\t/.exec(line);
  assert.ok(
    match?.[1],
    `${SUBMODULE} がサブモジュール（mode 160000）として登録されていない：${line || '（空）'}`,
  );
  return match[1];
}

function lines(path: string): string[] {
  return readFileSync(`${root}${path}`, 'utf-8').split('\n');
}

describe('foliate-js の固定', () => {
  test('.gitmodules が、上流 johnfactotum/foliate-js を vendor/foliate-js として指す（フォークではない）', () => {
    const url = git('config', '-f', '.gitmodules', '--get', `submodule.${SUBMODULE}.url`);
    assert.ok(url === UPSTREAM || url === `${UPSTREAM}.git`, url);
    assert.equal(
      git('config', '-f', '.gitmodules', '--get', `submodule.${SUBMODULE}.path`),
      SUBMODULE,
    );
  });

  // main を追う設定（submodule.<名前>.branch）を書くと、git submodule update --remote で、
  // 固定したコミットが黙って動く。基本設計§3.2：main の追従はしない
  test('コミットで固定し、ブランチは追わない', () => {
    assert.match(pinnedSha(), /^[0-9a-f]{40}$/);
    assert.throws(() =>
      execFileSync(
        'git',
        ['config', '-f', '.gitmodules', '--get', `submodule.${SUBMODULE}.branch`],
        {
          cwd: root,
          stdio: 'pipe',
        },
      ),
    );
  });

  test('固定した SHA が、docs/spikes/SP-00.md の雛形に記録されている', () => {
    const row = lines('docs/spikes/SP-00.md').find((line) => line.startsWith('| foliate-js |'));
    assert.ok(row, '「| foliate-js |」の行が無い');
    assert.ok(row.includes(pinnedSha()), `行に ${pinnedSha()} が無い：${row}`);
  });

  // 基本設計書には、| foliate-js | で始まる行が3つある（比較の表、実績の表、版の表）。版の表の行は、
  // 「サブモジュールで固定」と書いてある行
  test('基本設計書§3.3.1 の版の表に、同じ SHA が記録されている', () => {
    const row = lines('docs/02-basic-design.md').find(
      (line) => line.startsWith('| foliate-js |') && line.includes('サブモジュールで固定'),
    );
    assert.ok(row, '版の表の foliate-js の行が無い');
    assert.ok(row.includes(pinnedSha()), `行に ${pinnedSha()} が無い：${row}`);
  });
});

// 技術スパイク計画書§5のひな形。M1-00（SP-00）が、この雛形を埋める。見出しや行が欠けていると、
// 埋めるときに、ひな形から外れた文書になる
describe('docs/spikes/SP-00.md は、技術スパイク計画書§5のひな形に沿っている', () => {
  const text = readFileSync(`${root}docs/spikes/SP-00.md`, 'utf-8');

  test('見出し', () => {
    assert.match(text, /^# SP-00 foliate-jsのAPIを固定版で確定する$/m);
    for (const heading of ['## 結果', '## 分かったこと', '## 設計への反映']) {
      assert.ok(text.includes(`\n${heading}\n`), `${heading} が無い`);
    }
  });

  test('先頭の表の項目', () => {
    for (const item of [
      '実施日',
      '結果',
      'macOS',
      'Electron / Chromium',
      'Playwright',
      'foliate-js',
      '試験データ',
      '試験',
    ]) {
      assert.ok(text.includes(`\n| ${item} |`), `「| ${item} |」の行が無い`);
    }
  });

  // 技術スパイク計画書 SP-00 の「確かめること」①〜⑧。合格条件ごとに、結果を書く行を用意しておく
  test('結果の表に、確かめること①〜⑧の行がある（どれも未実施）', () => {
    const results = text.slice(text.indexOf('\n## 結果\n'), text.indexOf('\n## 分かったこと\n'));
    for (const mark of ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧']) {
      const row = results.split('\n').find((line) => line.startsWith(`| ${mark}`));
      assert.ok(row, `${mark} の行が無い`);
      assert.ok(row.includes('未実施'), `${mark} が未実施になっていない：${row}`);
    }
  });
});
