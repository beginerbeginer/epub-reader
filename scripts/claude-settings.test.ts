import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, test } from 'node:test';
import { CHECK_TIMEOUT_MS, TSCONFIGS } from './check-edited-file.ts';

// .claude/settings.json（リポジトリに入れる、Claude Code の共通の設定。M0-09）の試験。
// 実行：node --test "scripts/*.test.ts"（pnpm test:scripts）。
//
// 確かめること：
//   1. 設定の中身が、環境構築・ビルド手順書§3.3 と食い違わない（根拠を書かずに、ルールを足せない）
//   2. フックが動かす道具が実在し、pnpm の命令（check:file、typecheck）と、同じ検査をする
//   3. 個人用の上書き（settings.local.json）が、Git に入らない
//
// 次のことは、あえてやらなかった。Claude Code を実際に動かして、フックが呼ばれることを確かめる試験は、書かなかった。
// Claude Code の実行環境は、CI にない。代わりに、設定が指す道具を、フックの標準入力の形で動かす試験を、
// check-edited-file.test.ts に置いた。呼ぶ側（Claude Code）の仕様は、設定の書き方の公式の資料に従う。

const ROOT = resolve(import.meta.dirname, '..');

const read = (path: string): string => readFileSync(resolve(ROOT, path), 'utf8');

const settings = (): unknown => JSON.parse(read('.claude/settings.json'));

function asRecord(value: unknown, what: string): Record<string, unknown> {
  assert.ok(
    typeof value === 'object' && value !== null && !Array.isArray(value),
    `${what} は、オブジェクトのはず`,
  );
  return value as Record<string, unknown>;
}

// ---------------------------------------------------------------------------------------------
// 環境構築・ビルド手順書§3.3 の読み取り
// ---------------------------------------------------------------------------------------------

/** §3.3 の、太字の見出し（**…（`キー`）**）ごとの、箇条書きの行（先頭の「- 」は取る）。 */
function documentedGroups(markdown: string): Map<string, string[]> {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith('### 3.3 '));
  assert.notEqual(start, -1, 'docs/10-setup-build.md に、§3.3 の見出しがありません');
  const groups = new Map<string, string[]>();
  let current: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,3} /.test(line)) {
      break;
    }
    if (/^\*\*.*\*\*$/.test(line)) {
      current = [];
      const key = /`([^`]+)`/.exec(line)?.[1];
      if (key !== undefined) {
        groups.set(key, current);
      }
    } else if (line.startsWith('- ')) {
      current.push(line.slice('- '.length));
    }
  }
  return groups;
}

function bulletsOf(groups: Map<string, string[]>, key: string): string[] {
  const bullets = groups.get(key);
  assert.ok(bullets !== undefined && bullets.length > 0, `§3.3 に、${key} の項目がありません`);
  return bullets;
}

/** 項目の、「：」より前にある、`…` の中身（1つの項目に、ルールが2つあってもよい）。 */
function rulesOf(bullet: string): string[] {
  const colon = bullet.indexOf('：');
  assert.notEqual(colon, -1, `§3.3 の項目に「：」がありません：${bullet}`);
  return [...bullet.slice(0, colon).matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? '');
}

const documented = () => {
  const groups = documentedGroups(read('docs/10-setup-build.md'));
  const deny = bulletsOf(groups, 'permissions.deny');
  const ask = bulletsOf(groups, 'permissions.ask');
  const hookBullet = bulletsOf(groups, 'hooks.PostToolUse')[0] ?? '';
  const hookTimeout = /時間切れは(\d+)秒/.exec(hookBullet)?.[1];
  assert.notEqual(hookTimeout, undefined, 'フックの項目に、「時間切れは◯秒」がありません');
  return {
    denyBullets: deny,
    askBullets: ask,
    deny: deny.flatMap(rulesOf),
    ask: ask.flatMap(rulesOf),
    hookBullet,
    hookCommand: rulesOf(hookBullet)[0] ?? '',
    hookTimeoutSeconds: Number(hookTimeout),
  };
};

/** CLAUDE.md の節にある、番号つきの項目の番号。 */
function numberedItems(markdown: string, heading: string): Set<number> {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((line) => line === `## ${heading}`);
  assert.notEqual(start, -1, `CLAUDE.md に、「${heading}」の節がありません`);
  const numbers = new Set<number>();
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('## ')) {
      break;
    }
    const number = /^(\d+)\. /.exec(line)?.[1];
    if (number !== undefined) {
      numbers.add(Number(number));
    }
  }
  return numbers;
}

// ---------------------------------------------------------------------------------------------
// 設定と、設計書
// ---------------------------------------------------------------------------------------------

describe('.claude/settings.json は、環境構築・ビルド手順書§3.3 と同じ', () => {
  test('キーは、$schema・permissions・hooks だけ（足すときは、設計書に書いて、この試験も直す）', () => {
    assert.deepEqual(Object.keys(asRecord(settings(), 'settings.json')).sort(), [
      '$schema',
      'hooks',
      'permissions',
    ]);
  });

  test('$schema は、公式の JSON Schema（編集するときに、キーの書き間違いが分かる）', () => {
    assert.equal(
      asRecord(settings(), 'settings.json').$schema,
      'https://json.schemastore.org/claude-code-settings.json',
    );
  });

  test('permissions は、deny と ask だけ（allow は、共通の設定に入れない）', () => {
    const permissions = asRecord(asRecord(settings(), 'settings.json').permissions, 'permissions');
    assert.deepEqual(Object.keys(permissions).sort(), ['ask', 'deny']);
  });

  test('deny は、§3.3 の「禁止」と同じ（順番も）', () => {
    const permissions = asRecord(asRecord(settings(), 'settings.json').permissions, 'permissions');
    assert.notEqual(documented().deny.length, 0);
    assert.deepEqual(permissions.deny, documented().deny);
  });

  test('ask は、§3.3 の「確認」と同じ（順番も）', () => {
    const permissions = asRecord(asRecord(settings(), 'settings.json').permissions, 'permissions');
    assert.notEqual(documented().ask.length, 0);
    assert.deepEqual(permissions.ask, documented().ask);
  });

  test('禁止と確認の項目は、どれも、根拠に、CLAUDE.md の番号を書いている（根拠のないルールは、足さない）', () => {
    const { denyBullets, askBullets } = documented();
    for (const bullet of [...denyBullets, ...askBullets]) {
      assert.match(bullet, /根拠：CLAUDE\.md の(?:規則|作業の流れ)\d+/, bullet);
    }
  });

  test('根拠の番号は、CLAUDE.md に実在する（規則は「必ず守ること」、作業の流れは「作業の流れ」の番号）', () => {
    const claudeMd = read('CLAUDE.md');
    const rules = numberedItems(claudeMd, '必ず守ること');
    const steps = numberedItems(claudeMd, '作業の流れ');
    assert.ok(rules.has(1) && rules.has(16), '「必ず守ること」の番号が読めていない');
    assert.ok(steps.has(1) && steps.has(6), '「作業の流れ」の番号が読めていない');
    const { denyBullets, askBullets } = documented();
    for (const bullet of [...denyBullets, ...askBullets]) {
      const cited = /根拠：CLAUDE\.md の(規則|作業の流れ)(\d+)/.exec(bullet);
      assert.ok(cited !== null, bullet);
      const numbers = cited[1] === '規則' ? rules : steps;
      assert.ok(numbers.has(Number(cited[2])), `${cited[0]} が、CLAUDE.md にありません：${bullet}`);
    }
  });

  test('hooks は、Edit と Write のあとに、§3.3 のコマンドを、§3.3 の時間切れで動かす、1つだけ', () => {
    const { hookCommand, hookTimeoutSeconds, hookBullet } = documented();
    assert.match(hookBullet, /根拠：実装計画 M0-09/);
    assert.deepEqual(asRecord(settings(), 'settings.json').hooks, {
      PostToolUse: [
        {
          matcher: 'Edit|Write',
          hooks: [{ type: 'command', command: hookCommand, timeout: hookTimeoutSeconds }],
        },
      ],
    });
  });
});

// ---------------------------------------------------------------------------------------------
// フックが動かす道具
// ---------------------------------------------------------------------------------------------

describe('フックが動かす道具', () => {
  test('コマンドは、scripts/ にある、実在する .ts を、プロジェクトの根から動かす', () => {
    const match = /^node "\$CLAUDE_PROJECT_DIR\/(scripts\/[\w-]+\.ts)"$/.exec(
      documented().hookCommand,
    );
    assert.ok(match !== null, documented().hookCommand);
    assert.equal(existsSync(resolve(ROOT, match[1] ?? '')), true, match[1]);
  });

  test('フックの時間切れ（秒）は、道具自身の時間切れより長い（道具が、時間切れを報告できる）', () => {
    const { hookTimeoutSeconds } = documented();
    assert.ok(Number.isInteger(hookTimeoutSeconds));
    assert.ok(
      hookTimeoutSeconds * 1000 > CHECK_TIMEOUT_MS,
      `${String(hookTimeoutSeconds)} 秒 ≦ ${String(CHECK_TIMEOUT_MS)} ミリ秒`,
    );
  });

  test('package.json の check:file は、同じ道具を、--file つきで動かす（手で試すときの入口）', () => {
    const scripts = asRecord(
      asRecord(JSON.parse(read('package.json')), 'package.json').scripts,
      'scripts',
    );
    const match = /^node "\$CLAUDE_PROJECT_DIR\/(.+)"$/.exec(documented().hookCommand);
    assert.equal(scripts['check:file'], `node ${match?.[1] ?? ''} --file`);
  });

  test('package.json の typecheck は、フックが使う tsconfig を、同じ順に、すべて動かす', () => {
    const scripts = asRecord(
      asRecord(JSON.parse(read('package.json')), 'package.json').scripts,
      'scripts',
    );
    assert.equal(
      scripts.typecheck,
      TSCONFIGS.map((name) => `tsc --noEmit -p ${name}`).join(' && '),
    );
  });
});

describe('個人用の上書き', () => {
  test('.gitignore に、.claude/settings.local.json がある（Git に入れない）', () => {
    assert.ok(read('.gitignore').split(/\r?\n/).includes('.claude/settings.local.json'));
  });
});
