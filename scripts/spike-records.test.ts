import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

// 技術スパイクの記録（docs/spikes/SP-xx.md）の形の試験。技術スパイク計画書§5のひな形に沿って、
// 結果が記録されていることを見張る。
//
// 見出しや行が欠けたり、結果が未実施のまま残ったり、根拠のない「合格」が書かれたりすると、スパイクの
// 記録として使えない。ここで見張るのは、記録の形だけ。合格かどうかは、記録が指す試験（SP-00 は
// pnpm test:engine、SP-07a は pnpm test:e2e）が決める。根拠の文章が、試験の中身と合っているかは、
// 機械では判定できないので、見ない（レビューで見る）。
//
// 実行：node --test "scripts/*.test.ts"（pnpm test:scripts）。
//
// あえてやらなかったこと：
// - CI の実行の番号が、本当に合格した実行かの確認。GitHub への問い合わせが要り、試験が、通信と認証に
//   頼ることになる。記録の形（番号と結果の行が、必要な数だけある）だけを見て、中身はレビューで見る。
// - SP-00 の、固定したコミットの SHA の一致（記録・サブモジュール・基本設計書）。これは foliate-js の
//   固定の話で、scripts/foliate-pin.test.ts が見る。
const root = fileURLToPath(new URL('..', import.meta.url));

const RESULTS = ['合格', '不合格', '一部合格'];

interface SpikeRecord {
  readonly file: string;
  /** 見出し（# の後）。 */
  readonly title: string;
  /** 技術スパイク計画書の「確かめること」の番号。合格条件ごとに、結果を書く行がある。 */
  readonly marks: readonly string[];
  /** 「CI で続けて合格した」と書くのに必要な、実行の行の数。0 なら、その節は求めない。 */
  readonly consecutiveCiPasses: number;
}

const RECORDS: readonly SpikeRecord[] = [
  {
    file: 'docs/spikes/SP-00.md',
    title: 'SP-00 foliate-jsのAPIを固定版で確定する',
    marks: ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧'],
    consecutiveCiPasses: 0,
  },
  {
    // 技術スパイク計画書 SP-01 の「合格」①〜⑥（M1-01c）と、「併せて記録すること」の⑦（本物の Electron・CSP の下でのルビ。M1-01d）。
    file: 'docs/spikes/SP-01.md',
    title: 'SP-01 縦書き・ルビ・縦中横・組み方向',
    marks: ['①', '②', '③', '④', '⑤', '⑥', '⑦'],
    consecutiveCiPasses: 0,
  },
  {
    // 技術スパイク計画書 SP-02 の「合格」①〜③と、「併せて記録すること」の⑥（M1-02a）。④⑤と⑦は M1-02b（#103）が確かめて、この記録に書き足す
    // （そのとき、ここの marks にも足す）。確かめていない番号を「未実施」の行で挙げないのは、SP-05 と同じ理由。
    file: 'docs/spikes/SP-02.md',
    title: 'SP-02 位置の保存と復元',
    marks: ['①', '②', '③', '⑥'],
    consecutiveCiPasses: 0,
  },
  {
    // 技術スパイク計画書 SP-07 の「合格」：SP-07a・SP-07b が CI で3回続けて合格する
    file: 'docs/spikes/SP-07a.md',
    title: 'SP-07a 実Electronの自動起動',
    marks: ['①', '②', '③', '④'],
    consecutiveCiPasses: 3,
  },
  {
    // 技術スパイク計画書 SP-05 の「合格」①〜⑥と、「併せて記録すること」⑦〜⑩。SP-05 は、M1-05c〜f の4つの作業で、少しずつ確かめるので、
    // 記録も、少しずつ書き足す。ここに挙げるのは、確かめ終えた番号だけ（M1-05e の時点で、①〜⑩。⑤は不合格のまま、M1-05f（#85）が
    // 通す）。確かめていない番号を「未実施」の行で挙げないのは、この試験が、未実施の行を認めないため（結果を、合格・不合格・
    // 一部合格のどれかに決めさせる）。
    file: 'docs/spikes/SP-05.md',
    title: 'SP-05 本文の隔離・CSP',
    marks: ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'],
    consecutiveCiPasses: 0,
  },
];

/** 先頭の表に、必ず書く項目（技術スパイク計画書§5のひな形）。 */
const TOP_ITEMS = [
  '実施日',
  '結果',
  'macOS',
  'Electron / Chromium',
  'Playwright',
  'foliate-js',
  '試験データ',
  '試験',
];
/** 先頭の表で、未記入のまま残してはならない項目（「結果」は、結果の表との食い違いも、別の試験で見る）。foliate-js は、使わないスパイクでは「使わない」と書く。 */
const FILLED_ITEMS = TOP_ITEMS.filter((item) => item !== '結果');

/** 表の1行を、セルに分ける。セルの中に | を書くと、数がずれる（各試験が、セルの数を確かめる） */
const cells = (row: string): string[] =>
  row
    .split('|')
    .slice(1, -1)
    .map((cell) => cell.trim());

for (const record of RECORDS) {
  const first = record.marks.at(0) ?? '';
  const last = record.marks.at(-1) ?? '';

  describe(`${record.file} は、技術スパイク計画書§5のひな形に沿って、結果が記録されている`, () => {
    const text = readFileSync(`${root}${record.file}`, 'utf-8');

    /** 先頭の表の、項目の行のセル（項目名、値） */
    const topRow = (item: string): string[] => {
      const row = text.split('\n').find((line) => line.startsWith(`| ${item} |`));
      assert.ok(row, `「| ${item} |」の行が無い`);
      const columns = cells(row);
      assert.equal(columns.length, 2, `「${item}」の行のセルが2つでない：${row}`);
      return columns;
    };

    /** 結果の表の、確かめること（①〜）の行（合格条件、結果、根拠） */
    const resultRows = (): { mark: string; result: string; evidence: string }[] => {
      const section = text.slice(text.indexOf('\n## 結果\n'), text.indexOf('\n## 分かったこと\n'));
      return record.marks.map((mark) => {
        const row = section.split('\n').find((line) => line.startsWith(`| ${mark}`));
        assert.ok(row, `${mark} の行が無い`);
        const columns = cells(row);
        assert.equal(columns.length, 3, `${mark} の行のセルが3つでない：${row}`);
        const [, result = '', evidence = ''] = columns;
        return { mark, result, evidence };
      });
    };

    test('見出し', () => {
      assert.equal(text.split('\n', 1)[0], `# ${record.title}`);
      for (const heading of ['## 結果', '## 分かったこと', '## 設計への反映']) {
        assert.ok(text.includes(`\n${heading}\n`), `${heading} が無い`);
      }
    });

    test('先頭の表の項目', () => {
      for (const item of TOP_ITEMS) {
        assert.ok(text.includes(`\n| ${item} |`), `「| ${item} |」の行が無い`);
      }
    });

    test(`結果の表に、確かめること${first}〜${last}の行があり、結果は合格・不合格・一部合格のどれかで、根拠が書いてある`, () => {
      for (const { mark, result, evidence } of resultRows()) {
        assert.ok(
          RESULTS.includes(result),
          `${mark} の結果が、${RESULTS.join('・')} のどれでもない：${result}`,
        );
        assert.notEqual(evidence, '', `${mark} の根拠が空`);
      }
    });

    test(`先頭の表の「結果」は、${first}〜${last}の結果と矛盾しない（すべて合格のときだけ、合格）`, () => {
      const [, top = ''] = topRow('結果');
      assert.ok(
        RESULTS.includes(top),
        `先頭の表の結果が、${RESULTS.join('・')} のどれでもない：${top}`,
      );
      const results = resultRows().map(({ result }) => result);
      assert.equal(
        top === '合格',
        results.every((result) => result === '合格'),
        `先頭の表の結果が「${top}」で、${first}〜${last}の結果（${results.join('、')}）と合わない`,
      );
    });

    test('先頭の表に、未記入の項目が残っていない。実施日は日付', () => {
      for (const item of FILLED_ITEMS) {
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

    if (record.consecutiveCiPasses > 0) {
      // 完了の条件が「CI で N 回続けて合格する」のスパイクは、その実行を、記録に残す。
      // 表の1行が、1回の実行（macos ジョブの番号と、結果）。上から、実行した順に書く。
      test(`「CI での確認」の表に、合格が ${String(record.consecutiveCiPasses)} 回続いた実行の行がある`, () => {
        const start = text.indexOf('\n## CI での確認\n');
        assert.ok(start >= 0, '## CI での確認 が無い');
        const next = text.indexOf('\n## ', start + 1);
        const section = text.slice(start, next < 0 ? undefined : next);
        const runs = section
          .split('\n')
          .filter((line) => /^\| \d+ /.test(line))
          .map((line) => cells(line));
        for (const columns of runs) {
          assert.ok(columns.length >= 3, `実行の行のセルが足りない：${columns.join('|')}`);
          const [, result = ''] = columns;
          assert.ok(
            RESULTS.includes(result),
            `実行の結果が、${RESULTS.join('・')} のどれでもない：${result}`,
          );
        }
        assert.equal(
          new Set(runs.map(([run]) => run)).size,
          runs.length,
          '同じ実行の番号が、2回書いてある',
        );
        // 「続けて」：途中に、合格でない実行が挟まると、そこで数え直す
        let streak = 0;
        let longest = 0;
        for (const [, result] of runs) {
          streak = result === '合格' ? streak + 1 : 0;
          longest = Math.max(longest, streak);
        }
        assert.ok(
          longest >= record.consecutiveCiPasses,
          `合格が続いた実行が ${String(longest)} 回分しかない（必要：${String(record.consecutiveCiPasses)}）`,
        );
      });
    }
  });
}
