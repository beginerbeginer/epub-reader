import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildControls, type ControlBook } from './controls.ts';
import { buildF03 } from './f03.ts';
import { readZip } from './readers.ts';

// tests/fixtures/build/controls.ts（検査の対照にする、壊した本。docs/05 §3.2）の試験。
// 実行：node --test "tests/fixtures/build/*.test.ts"（pnpm test:scripts）。
//
// 壊した本が、EPUBCheck でエラーになることは、CI の `pnpm fixtures` が確かめる（scripts/epubcheck.ts）。
// ここでは、壊した本が「正常本から、決めた1か所だけを壊したもの」であることを確かめる。
// 1か所以外も違えば、エラーの理由が、決めた1か所のせいだと言えなくなる。

const controls = buildControls();

function control(id: string): ControlBook {
  const found = controls.find((candidate) => candidate.id === id);
  assert.ok(found, `${id} がない`);
  return found;
}

describe('buildControls（壊した本の一覧）', () => {
  test('いまは control-no-mimetype だけ。名前は重ならず、ファイル名にそのまま使える', () => {
    assert.deepEqual(
      controls.map((entry) => entry.id),
      ['control-no-mimetype'],
    );
    for (const entry of controls) {
      assert.match(entry.id, /^[A-Za-z0-9][A-Za-z0-9-]*$/);
    }
  });

  test('何を壊したか（defect）と、EPUBCheck が報告するはずのエラーのID（PKG-006）を持つ', () => {
    const entry = control('control-no-mimetype');
    assert.equal(entry.defect, 'mimetype の項目がない');
    assert.equal(entry.expectedErrorId, 'PKG-006');
    for (const each of controls) {
      assert.match(each.expectedErrorId, /^[A-Z]{3}-\d{3}$/);
      assert.ok(each.defect.length > 0);
    }
  });
});

describe('control-no-mimetype', () => {
  const original = readZip(buildF03().epub).entries;
  const broken = readZip(control('control-no-mimetype').epub).entries;

  test('もとの本（F-03）の先頭は mimetype。壊した本には、mimetype がない', () => {
    assert.equal(original[0]?.name, 'mimetype');
    assert.ok(!broken.some((entry) => entry.name === 'mimetype'));
  });

  test('mimetype 以外は、項目の名前・並び・中身とも、もとの本と同じ（壊したのは、1か所だけ）', () => {
    assert.deepEqual(
      broken.map((entry) => entry.name),
      original.map((entry) => entry.name).filter((name) => name !== 'mimetype'),
    );
    for (const entry of broken) {
      const same = original.find((candidate) => candidate.name === entry.name);
      assert.ok(same, entry.name);
      assert.ok(
        Buffer.from(entry.data).equals(Buffer.from(same.data)),
        `${entry.name} の中身が違う`,
      );
    }
  });

  test('2回作っても、同じバイト列', () => {
    const again = buildControls();
    assert.equal(again.length, controls.length);
    for (const [index, entry] of controls.entries()) {
      const other = again[index];
      assert.ok(other);
      assert.ok(Buffer.from(other.epub).equals(Buffer.from(entry.epub)), entry.id);
    }
  });
});
