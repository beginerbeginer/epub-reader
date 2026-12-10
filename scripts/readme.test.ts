import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, test } from 'node:test';

// README.md（環境構築と、起動までの流れ）の試験（イシュー #104）。
// 実行：node --test "scripts/*.test.ts"（pnpm test:scripts）。
//
// README は、初めに開く手順書。手順が実際と食い違うと、読んだ人は、動かないコマンドを打つことになる。
// 版は、依存を上げるたびに変わる（CLAUDE.md の規則13）。そこで、食い違いを機械で見つける。
//
// 確かめること：
//   1. 環境構築・起動・本を読むまでの流れの節がある（頼まれた中身が、あとで削られない）
//   2. README が挙げる `pnpm <名前>` が、package.json の scripts にある（pnpm install と pnpm exec は除く）
//   3. README の Node.js と pnpm の版が、.node-version と package.json の packageManager に一致する
//   4. 相対リンクの先が、実在する
//   5. 取得の手順が、サブモジュール（foliate-js）ごと取得する
//   6. 本を読む画面が、ないあいだは、ないと書いてある。画面ができたら、その文を直す
//   7. 手で確認させる手順を書かない（CLAUDE.md の規則1）
//
// 次のことは、あえてやらなかった。
// 手順を、実際に最初から動かして確かめること。新しい Mac での初回のセットアップは、CI では作れない
// （CI のランナーには、Node.js や Git が、すでに入っている）。コマンドの名前と版の食い違いだけを見る。
// 起動できることそのものは、実 Electron の試験（E2E）が見る。
// 画面ができたかを、ファイルがあるかどうかで決めること。`ui/` には、画面でない部品も入る（テーマを適用する処理の
// theme.ts、文言の messages.ts など）。画面の部品（React のコンポーネント。.tsx）があるかで見る。
// README の文章を、一字ずつ決めること。見るのは、節の名前と、目印の1文だけ。節の順も、見ない。
// docs/10 との照らし合わせ。README は docs/10 の要約で、細部は docs/10 へ案内する。食い違いは、レビューで見る。
// 存在しないコマンドを「予定」と書いて挙げること。`pnpm package` のように、まだ scripts にないものは、
// README に書かず、docs/10 へ案内する。ワークフローの約束 W-05 と同じ考え方で、書いたコマンドは、必ず動く。

const ROOT = resolve(import.meta.dirname, '..');

const read = (path: string): string =>
  readFileSync(resolve(ROOT, path), 'utf8').replaceAll('\r\n', '\n');

// pnpm のコマンドのうち、package.json の scripts になくてよいもの（W-05 と同じ）
const PNPM_BUILT_IN: ReadonlySet<string> = new Set(['install', 'exec']);

// 環境構築・起動・本を読むまでの流れが、読める節（利用者の依頼。イシュー #104）
const REQUIRED_HEADINGS: readonly string[] = [
  '## いまの状態',
  '## 必要なもの',
  '## 環境構築',
  '## 起動',
  '## 本を読むまでの流れ',
  '## 困ったとき',
  '## 設計書',
];

// 読む画面がないあいだ、「いまの状態」に置く1文。画面ができたら、この文ごと、書き直す
const NOT_YET_SENTENCE = '本を読む画面は、まだありません';
// 読む画面（React のコンポーネント。.tsx）を置く場所（詳細設計§2）。.tsx がなければ、画面はまだない
const UI_DIR = 'src/renderer/ui';

// 手で確認させる手順の言い回し（CLAUDE.md の規則1。合否は自動試験で決める）
const MANUAL_CHECK_PHRASES: readonly string[] = [
  '手で確認',
  '手動で確認',
  '目で確認',
  '目視で確認',
];

/** `pnpm <名前>` の名前（出てきた順。同じ名前は1つ）。版の数字で始まるもの（`pnpm 12.28.0`）と `pnpm@12.28.0` は、含めない */
function pnpmCommandsOf(markdown: string): string[] {
  const names = [...markdown.matchAll(/\bpnpm\s+([A-Za-z][A-Za-z0-9:_-]*)/g)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1]],
  );
  return [...new Set(names)];
}

/** 「Node.js 26.14.0」と書かれた版 */
function nodeVersionsOf(markdown: string): string[] {
  return [...markdown.matchAll(/Node\.js\s+(\d+\.\d+\.\d+)/g)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1]],
  );
}

/** 「pnpm 12.28.0」「pnpm@12.28.0」と書かれた版 */
function pnpmVersionsOf(markdown: string): string[] {
  return [...markdown.matchAll(/pnpm[@\s](\d+\.\d+\.\d+)/g)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1]],
  );
}

/** `[表示](先)` の、リポジトリの中の「先」（ファイルの部分だけ。`#` 以降と、http・mailto・ページ内だけのリンクは除く） */
function relativeLinksOf(markdown: string): string[] {
  return [...markdown.matchAll(/\]\(([^)\s]+)\)/g)].flatMap((match) => {
    const target = match[1];
    if (target === undefined || /^(https?:|mailto:|#)/.test(target)) return [];
    return [target.split('#')[0] ?? target];
  });
}

describe('README の読み取り方（自己確認）', () => {
  test('pnpm のコマンド名を、1行に複数あっても拾い、版は拾わない', () => {
    const sample = [
      'pnpm typecheck && pnpm lint',
      'pnpm 12.28.0 を、npm install -g pnpm@12.28.0 で入れる',
      '`pnpm test:unit` と `pnpm test:unit`',
    ].join('\n');
    assert.deepEqual(pnpmCommandsOf(sample), ['typecheck', 'lint', 'test:unit']);
  });

  test('版は、「Node.js 26.14.0」「pnpm 12.28.0」「pnpm@12.28.0」の3つの書き方を拾う', () => {
    const sample =
      'Node.js 26.14.0 と pnpm 12.28.0（pnpm@12.28.0）。Node.js 26 とだけ書いたものは拾わない';
    assert.deepEqual(nodeVersionsOf(sample), ['26.14.0']);
    assert.deepEqual(pnpmVersionsOf(sample), ['12.28.0', '12.28.0']);
  });

  test('リンクは、リポジトリの中のファイルだけを拾い、# 以降を落とす', () => {
    const sample =
      '[設計](docs/10-setup-build.md#2-初回のセットアップ) [外](https://example.com/a) [内](#中) [規則](CLAUDE.md)';
    assert.deepEqual(relativeLinksOf(sample), ['docs/10-setup-build.md', 'CLAUDE.md']);
  });
});

describe('README.md', () => {
  const readme = read('README.md');
  const packageJson = JSON.parse(read('package.json')) as {
    scripts: Record<string, string>;
    packageManager: string;
  };

  test('環境構築・起動・本を読むまでの流れの節がある', () => {
    const headings = readme.split('\n').filter((line) => line.startsWith('## '));
    const missing = REQUIRED_HEADINGS.filter(
      (required) => !headings.some((heading) => heading.startsWith(required)),
    );
    assert.deepEqual(missing, [], `README に、次の節がありません：${missing.join('、')}`);
  });

  test('挙げた pnpm のコマンドは、package.json の scripts にある', () => {
    const names = pnpmCommandsOf(readme);
    assert.ok(
      names.length >= 5,
      `README に pnpm のコマンドが少なすぎます（${String(names.length)} 個）。手順が書かれていません`,
    );
    const missing = names.filter(
      (name) => !PNPM_BUILT_IN.has(name) && !Object.hasOwn(packageJson.scripts, name),
    );
    assert.deepEqual(
      missing,
      [],
      `README が挙げた次のコマンドは、package.json の scripts にありません：${missing.join('、')}。` +
        'まだないスクリプトは、README に書かず、docs/10 へ案内する',
    );
  });

  test('Node.js の版は、.node-version と一致する', () => {
    const pinned = read('.node-version').trim();
    const versions = nodeVersionsOf(readme);
    assert.ok(versions.length > 0, 'README に「Node.js <版>」の記述がありません');
    assert.deepEqual(
      versions.filter((version) => version !== pinned),
      [],
      `README の Node.js の版が、.node-version（${pinned}）と違います`,
    );
  });

  test('pnpm の版は、package.json の packageManager と一致する', () => {
    const pinned = packageJson.packageManager.replace(/^pnpm@/, '');
    const versions = pnpmVersionsOf(readme);
    assert.ok(versions.length > 0, 'README に「pnpm <版>」の記述がありません');
    assert.deepEqual(
      versions.filter((version) => version !== pinned),
      [],
      `README の pnpm の版が、packageManager（${pinned}）と違います`,
    );
  });

  test('相対リンクの先が、リポジトリに実在する', () => {
    const links = relativeLinksOf(readme);
    assert.ok(links.length >= 5, `README の相対リンクが少なすぎます（${String(links.length)} 個）`);
    const missing = links.filter((link) => !existsSync(resolve(ROOT, link)));
    assert.deepEqual(missing, [], `README のリンク先がありません：${missing.join('、')}`);
  });

  test('取得は、サブモジュール（foliate-js）ごと行い、空だったときの手当ても書いてある', () => {
    assert.ok(
      readme.includes('git clone --recurse-submodules'),
      'git clone --recurse-submodules がありません',
    );
    assert.ok(
      readme.includes('git submodule update --init --recursive'),
      'サブモジュールが空だったときの git submodule update --init --recursive がありません',
    );
  });

  test('本を読む画面がないあいだは、ないと書いてある。画面ができたら、その文を直す', () => {
    const uiStarted = readdirSync(resolve(ROOT, UI_DIR), {
      encoding: 'utf8',
      recursive: true,
    }).some((name) => name.endsWith('.tsx'));
    if (uiStarted) {
      assert.ok(
        !readme.includes(NOT_YET_SENTENCE),
        `${UI_DIR} に画面ができました。README の「いまの状態」と「本を読むまでの流れ」を、できたことに合わせて直し、` +
          `「${NOT_YET_SENTENCE}」の文を消してください`,
      );
    } else {
      assert.ok(
        readme.includes(NOT_YET_SENTENCE),
        `${UI_DIR} にはまだ画面がありません。README の「いまの状態」に「${NOT_YET_SENTENCE}」と書いてください`,
      );
    }
  });

  test('手で確認させる手順を書かない', () => {
    const found = MANUAL_CHECK_PHRASES.filter((phrase) => readme.includes(phrase));
    assert.deepEqual(found, [], `README に、手で確認させる言い回しがあります：${found.join('、')}`);
  });
});
