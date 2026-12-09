import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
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

  test('固定した SHA が、docs/spikes/SP-00.md の先頭の表に記録されている', () => {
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

// 技術スパイク計画書§5のひな形。M0-06a で雛形を作り、M1-00（SP-00）が、結果を記録した。
// 見出しや行が欠けたり、結果が未実施のまま残ったり、根拠のない「合格」が書かれたりすると、スパイクの
// 記録として使えない。ここで見張るのは、記録の形だけ。合格かどうかは、記録が指す試験（pnpm test:engine）が
// 決める。根拠の文章が、試験の中身と合っているかは、機械では判定できないので、見ない（レビューで見る）。
const RESULTS = ['合格', '不合格', '一部合格'];
// 技術スパイク計画書 SP-00 の「確かめること」①〜⑧。合格条件ごとに、結果を書く行がある
const MARKS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧'];

describe('docs/spikes/SP-00.md は、技術スパイク計画書§5のひな形に沿って、結果が記録されている', () => {
  const text = readFileSync(`${root}docs/spikes/SP-00.md`, 'utf-8');

  /** 表の1行を、セルに分ける。セルの中に | を書くと、数がずれる（各試験が、セルの数を確かめる） */
  const cells = (row: string): string[] =>
    row
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());

  /** 先頭の表の、項目の行のセル（項目名、値） */
  const topRow = (item: string): string[] => {
    const row = text.split('\n').find((line) => line.startsWith(`| ${item} |`));
    assert.ok(row, `「| ${item} |」の行が無い`);
    const columns = cells(row);
    assert.equal(columns.length, 2, `「${item}」の行のセルが2つでない：${row}`);
    return columns;
  };

  /** 結果の表の、確かめること①〜⑧の行（合格条件、結果、根拠） */
  const resultRows = (): { mark: string; result: string; evidence: string }[] => {
    const section = text.slice(text.indexOf('\n## 結果\n'), text.indexOf('\n## 分かったこと\n'));
    return MARKS.map((mark) => {
      const row = section.split('\n').find((line) => line.startsWith(`| ${mark}`));
      assert.ok(row, `${mark} の行が無い`);
      const columns = cells(row);
      assert.equal(columns.length, 3, `${mark} の行のセルが3つでない：${row}`);
      const [, result = '', evidence = ''] = columns;
      return { mark, result, evidence };
    });
  };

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

  test('結果の表に、確かめること①〜⑧の行があり、結果は合格・不合格・一部合格のどれかで、根拠が書いてある', () => {
    for (const { mark, result, evidence } of resultRows()) {
      assert.ok(
        RESULTS.includes(result),
        `${mark} の結果が、${RESULTS.join('・')} のどれでもない：${result}`,
      );
      assert.notEqual(evidence, '', `${mark} の根拠が空`);
    }
  });

  test('先頭の表の「結果」は、①〜⑧の結果と矛盾しない（すべて合格のときだけ、合格）', () => {
    const [, top = ''] = topRow('結果');
    assert.ok(
      RESULTS.includes(top),
      `先頭の表の結果が、${RESULTS.join('・')} のどれでもない：${top}`,
    );
    const results = resultRows().map(({ result }) => result);
    assert.equal(
      top === '合格',
      results.every((result) => result === '合格'),
      `先頭の表の結果が「${top}」で、①〜⑧の結果（${results.join('、')}）と合わない`,
    );
  });

  test('先頭の表に、未記入の項目が残っていない。実施日は日付', () => {
    for (const item of [
      '実施日',
      'macOS',
      'Electron / Chromium',
      'Playwright',
      '試験データ',
      '試験',
    ]) {
      const [, value = ''] = topRow(item);
      assert.ok(value !== '' && !value.includes('未実施'), `「${item}」が未記入：${value}`);
    }
    const [, date = ''] = topRow('実施日');
    assert.match(date, /^\d{4}-\d{2}-\d{2}$/);
  });

  // 試験を動かす場所の名前を変えて、記録が古い名前のまま残るのを防ぐ
  test('試験の行に書いた試験ファイルが、実在する', () => {
    const [, value = ''] = topRow('試験');
    const paths = [...value.matchAll(/`(tests\/[^`]+\.spec\.ts)`/g)].flatMap((match) =>
      match[1] ? [match[1]] : [],
    );
    assert.ok(paths.length > 0, `試験のファイル（tests/…spec.ts）が書いていない：${value}`);
    for (const path of paths) assert.ok(existsSync(`${root}${path}`), `${path} が無い`);
  });
});
