import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { readZip, referenceCrc32 } from './readers.ts';
import { writeZip, type ZipEntry } from './zip.ts';

// tests/fixtures/build/zip.ts（合成EPUBを入れる ZIP の書き出し。docs/05 §3.2）の試験。
// 実行：node --test "tests/fixtures/build/*.test.ts"（pnpm test:scripts）。
//
// 書き出した結果は、readers.ts の独立した読み手で読み戻して確かめる。読み手そのものは、
// 先に、標準の確認値と、Python の zipfile が作った ZIP で確かめる（読み手が間違っていると、
// 書き出す側の間違いを見逃すため）。

const DOS_TIME = 0x0000;
// 1980-01-01。DOS形式の日付は、(年 - 1980) を7ビット、月を4ビット、日を5ビットで詰める
const DOS_DATE = (0 << 9) | (1 << 5) | 1;
// 通常のファイル、権限 0644。上位16ビットが Unix のモード
const UNIX_FILE_0644 = (0o100644 << 16) >>> 0;
const UTF8_FLAG = 0x0800;

function hex(text: string): Buffer {
  return Buffer.from(text.replaceAll(/\s+/g, ''), 'hex');
}

function le16(value: number): Buffer {
  const buffer = Buffer.alloc(2);
  buffer.writeUInt16LE(value);
  return buffer;
}

function le32(value: number): Buffer {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(value);
  return buffer;
}

describe('読み手の確認（書き出す側を確かめる前に、読み手を確かめる）', () => {
  test('CRC-32：標準の確認値（"123456789" は 0xCBF43926、空は 0）と合う', () => {
    assert.equal(referenceCrc32(Buffer.from('123456789')), 0xcbf43926);
    assert.equal(referenceCrc32(Buffer.alloc(0)), 0);
  });

  test('Python の zipfile が作った ZIP を、正しく読む', () => {
    // python3 -I -c "..." で作った。項目は mimetype と、名前が日本語の META-INF/日本語.txt（中身は「こんにちは」）。
    // 日時は 1980-01-01 00:00:00、圧縮なし。
    // 1行ずつ、局所ヘッダー、名前、中身、…の順（局所2つ、中央ディレクトリ2つ、終端レコード）。
    const bytes = hex(`
      504b0304140000000000000021006f61ab2c140000001400000008000000
      6d696d6574797065
      6170706c69636174696f6e2f657075622b7a6970
      504b030414000008000000002100e71b84b80f0000000f00000016000000
      4d4554412d494e462fe697a5e69cace8aa9e2e747874
      e38193e38293e381abe381a1e381af
      504b01021403140000000000000021006f61ab2c1400000014000000080000000000000000000000800100000000
      6d696d6574797065
      504b0102140314000008000000002100e71b84b80f0000000f00000016000000000000000000000080013a000000
      4d4554412d494e462fe697a5e69cace8aa9e2e747874
      504b050600000000020002007a0000007d0000000000
    `);
    const zip = readZip(bytes);

    assert.deepEqual(
      zip.entries.map((entry) => entry.name),
      ['mimetype', 'META-INF/日本語.txt'],
    );
    const [mimetype, japanese] = zip.entries;
    assert.ok(mimetype && japanese);
    assert.equal(mimetype.data.toString('utf8'), 'application/epub+zip');
    assert.equal(japanese.data.toString('utf8'), 'こんにちは');
    assert.equal(mimetype.central.crc, 0x2cab616f);
    assert.equal(japanese.central.crc, 0xb8841be7);
    assert.equal(mimetype.local.flags, 0);
    assert.equal(japanese.local.flags, UTF8_FLAG);
    assert.equal(japanese.central.localHeaderOffset, 0x3a);
    assert.equal(mimetype.central.versionMadeBy, 0x0314);
    assert.equal(mimetype.central.externalAttributes, 0o600 << 16);
    assert.equal(zip.end.totalEntries, 2);
    assert.equal(zip.end.centralDirectorySize, 0x7a);
    assert.equal(zip.end.centralDirectoryOffset, 0x7d);
  });

  test('壊れた並び（余りのバイト、欠けた終端、ずれた位置）は、読み飛ばさずに例外にする', () => {
    const good = writeZip([{ name: 'a', data: 'x' }]);
    assert.doesNotThrow(() => readZip(good));

    // 末尾に1バイト足す、または1バイト削る → 終端レコードが末尾から22バイトの位置にない
    assert.throws(() => readZip(Buffer.concat([good, Buffer.from([0])])), /終端レコード/);
    assert.throws(() => readZip(good.subarray(0, good.length - 1)), /終端レコード/);
    assert.throws(() => readZip(Buffer.alloc(0)), /終端レコード/);
    // 先頭に1バイト足す → 終端レコードの指す位置が、1バイトずれる
    assert.throws(() => readZip(Buffer.concat([Buffer.from([0]), good])), /署名/);

    // 中央ディレクトリの、局所ヘッダーの位置（46バイトのヘッダーの42バイト目）が、すき間なく並んだ位置でない
    const centralStart = good.length - 22 - (46 + 1);
    const wrongOffset = Buffer.from(good);
    wrongOffset.writeUInt32LE(5, centralStart + 42);
    assert.throws(() => readZip(wrongOffset), /すき間なく並んだ位置/);

    // 局所ヘッダーの後ろに、使われないバイトがある（局所ヘッダーの圧縮後の大きさを小さくして、中身の後ろを余らせる）
    const shortData = Buffer.from(good);
    shortData.writeUInt32LE(0, 18);
    shortData.writeUInt32LE(0, centralStart + 20);
    assert.throws(() => readZip(shortData), /すき間/);
  });
});

describe('writeZip：構造', () => {
  const entries: readonly ZipEntry[] = [
    { name: 'a.txt', data: 'hello' },
    { name: 'dir/b.bin', data: Uint8Array.of(0, 1, 2, 255) },
    { name: 'empty', data: '' },
  ];

  test('いちばん小さい例（名前 "a"、中身 "x"）を、仕様書どおりに手で組んだ見本と、バイト単位で比べる', () => {
    const crc = referenceCrc32(Buffer.from('x'));
    const local = Buffer.concat([
      hex('504b0304'), // 局所ヘッダーの署名
      le16(20), // 展開に必要な版（2.0）
      le16(0), // フラグ（名前は ASCII だけなので、UTF-8 の印は立てない。データ記述子もなし）
      le16(0), // 圧縮方式 0（圧縮なし）
      le16(DOS_TIME),
      le16(DOS_DATE),
      le32(crc),
      le32(1), // 圧縮後の大きさ
      le32(1), // 元の大きさ
      le16(1), // 名前の長さ
      le16(0), // 余分なフィールドの長さ
      Buffer.from('a'),
      Buffer.from('x'),
    ]);
    const central = Buffer.concat([
      hex('504b0102'), // 中央ディレクトリのヘッダーの署名
      le16(0x0314), // 作った環境（3 = Unix）と版（2.0）
      le16(20),
      le16(0),
      le16(0),
      le16(DOS_TIME),
      le16(DOS_DATE),
      le32(crc),
      le32(1),
      le32(1),
      le16(1),
      le16(0), // 余分なフィールド
      le16(0), // コメント
      le16(0), // 始まるディスク
      le16(0), // 内部の属性
      le32(UNIX_FILE_0644),
      le32(0), // 局所ヘッダーの位置
      Buffer.from('a'),
    ]);
    const end = Buffer.concat([
      hex('504b0506'), // 終端レコードの署名
      le16(0),
      le16(0),
      le16(1), // このディスクの項目数
      le16(1), // 全体の項目数
      le32(central.length),
      le32(local.length), // 中央ディレクトリの位置
      le16(0), // コメントの長さ
    ]);

    assert.equal(
      writeZip([{ name: 'a', data: 'x' }]).toString('hex'),
      Buffer.concat([local, central, end]).toString('hex'),
    );
  });

  test('項目の名前と中身を、読み戻せる。終端レコードの項目数と位置も合う', () => {
    const zip = readZip(writeZip(entries));
    assert.deepEqual(
      zip.entries.map((entry) => entry.name),
      ['a.txt', 'dir/b.bin', 'empty'],
    );
    assert.deepEqual(
      zip.entries.map((entry) => [...entry.data]),
      [[...Buffer.from('hello')], [0, 1, 2, 255], []],
    );
    assert.equal(zip.end.diskNumber, 0);
    assert.equal(zip.end.centralDirectoryDisk, 0);
    assert.equal(zip.end.entriesOnDisk, 3);
    assert.equal(zip.end.totalEntries, 3);
    assert.equal(zip.end.commentLength, 0);
  });

  test('すべての項目が、圧縮なし・余分なフィールドなし・データ記述子なし・コメントなし', () => {
    for (const entry of readZip(writeZip(entries)).entries) {
      for (const header of [entry.local, entry.central]) {
        assert.equal(header.method, 0, `${entry.name}：圧縮方式`);
        assert.equal(header.extraLength, 0, `${entry.name}：余分なフィールド`);
        assert.equal(header.flags & 0x0008, 0, `${entry.name}：データ記述子`);
      }
      assert.equal(entry.central.commentLength, 0, `${entry.name}：コメント`);
    }
  });

  test('CRC と大きさが、局所ヘッダーと中央ディレクトリの両方で、中身と合う', () => {
    for (const entry of readZip(writeZip(entries)).entries) {
      const crc = referenceCrc32(entry.data);
      for (const header of [entry.local, entry.central]) {
        assert.equal(header.crc, crc, `${entry.name}：CRC`);
        assert.equal(header.compressedSize, entry.data.length, `${entry.name}：圧縮後の大きさ`);
        assert.equal(header.size, entry.data.length, `${entry.name}：元の大きさ`);
      }
    }
  });

  test('日時は 1980-01-01 00:00:00 に固定する（今の時刻を使わない）', () => {
    for (const entry of readZip(writeZip(entries)).entries) {
      for (const header of [entry.local, entry.central]) {
        assert.equal(header.time, DOS_TIME);
        assert.equal(header.date, DOS_DATE);
      }
    }
  });

  test('版と属性は固定する：展開に必要な版 2.0、作った環境 Unix、通常のファイル 0644', () => {
    for (const entry of readZip(writeZip(entries)).entries) {
      assert.equal(entry.local.versionNeeded, 20);
      assert.equal(entry.central.versionNeeded, 20);
      assert.equal(entry.central.versionMadeBy, 0x0314);
      assert.equal(entry.central.diskStart, 0);
      assert.equal(entry.central.internalAttributes, 0);
      assert.equal(entry.central.externalAttributes, UNIX_FILE_0644);
    }
  });

  test('名前が日本語なら UTF-8 で書いて、印（ビット11）を立てる。ASCII だけなら立てない', () => {
    const zip = readZip(
      writeZip([
        { name: 'META-INF/日本語.txt', data: '' },
        { name: 'plain.txt', data: '' },
      ]),
    );
    const [japanese, plain] = zip.entries;
    assert.ok(japanese && plain);
    assert.equal(japanese.name, 'META-INF/日本語.txt');
    assert.equal(japanese.local.flags, UTF8_FLAG);
    assert.equal(japanese.central.flags, UTF8_FLAG);
    assert.equal(japanese.local.nameLength, Buffer.byteLength('META-INF/日本語.txt'));
    assert.equal(plain.local.flags, 0);
    assert.equal(plain.central.flags, 0);
  });

  test('文字列の中身は UTF-8 で書く。大きさは文字数ではなくバイト数', () => {
    const entry = readZip(writeZip([{ name: 'a', data: 'あい' }])).entries[0];
    assert.ok(entry);
    assert.equal(entry.data.toString('utf8'), 'あい');
    assert.equal(entry.local.size, 6);
    assert.equal(entry.central.size, 6);
  });

  test('バイト列の一部（subarray）を渡したら、その範囲だけを書く', () => {
    const whole = Uint8Array.of(9, 9, 1, 2, 3, 9);
    const entry = readZip(writeZip([{ name: 'a', data: whole.subarray(2, 5) }])).entries[0];
    assert.deepEqual([...(entry?.data ?? [])], [1, 2, 3]);
    assert.equal(entry?.central.crc, referenceCrc32(Uint8Array.of(1, 2, 3)));
  });

  test('項目の並びは、与えた順のまま（並べ替えない）', () => {
    const names = ['mimetype', 'z', 'META-INF/container.xml', 'a', 'EPUB/package.opf'];
    const zip = readZip(writeZip(names.map((name) => ({ name, data: name }))));
    assert.deepEqual(
      zip.entries.map((entry) => entry.name),
      names,
    );
  });

  test('項目が0個でも、終端レコードだけの正しい ZIP（22バイト）になる', () => {
    const bytes = writeZip([]);
    assert.equal(bytes.length, 22);
    const zip = readZip(bytes);
    assert.equal(zip.entries.length, 0);
    assert.equal(zip.end.totalEntries, 0);
    assert.equal(zip.end.centralDirectoryOffset, 0);
    assert.equal(zip.end.centralDirectorySize, 0);
  });

  test('名前は、そのまま書く。「../」・絶対パス・同じ名前の2つ目も、直さず、断らない', () => {
    // 不正な ZIP を取り込む側の拒否を試すため（F-11、F-15）。書き出す側が気を利かせると、試験が作れない
    const names = ['../evil.txt', '/abs.txt', 'a\\b.txt', 'dup', 'dup'];
    const zip = readZip(writeZip(names.map((name, index) => ({ name, data: String(index) }))));
    assert.deepEqual(
      zip.entries.map((entry) => entry.name),
      names,
    );
    assert.deepEqual(
      zip.entries.map((entry) => entry.data.toString()),
      ['0', '1', '2', '3', '4'],
    );
  });

  test('同じ入力から、同じバイト列になる', () => {
    assert.deepEqual(writeZip(entries), writeZip(entries));
  });
});

describe('writeZip：書けない大きさ（ZIP64 は書かない）', () => {
  // 0xFFFF と 0xFFFFFFFF は、「この欄では足りない（ZIP64 を見よ）」の印として予約されている。
  // 印と同じ値の ZIP を書くと、読み手が ZIP64 の記録を探しに行くので、その1つ手前までにする
  const manyEntries = (count: number): ZipEntry[] =>
    Array.from({ length: count }, (_, index) => ({ name: String(index), data: '' }));

  test('項目は 65534 個まで書ける', () => {
    const zip = readZip(writeZip(manyEntries(0xfffe)));
    assert.equal(zip.entries.length, 0xfffe);
    assert.equal(zip.end.totalEntries, 0xfffe);
  });

  test('項目が 65535 個以上だと、例外にする', () => {
    assert.throws(() => writeZip(manyEntries(0xffff)), {
      name: 'RangeError',
      message: /項目が多すぎる.*65534/,
    });
  });

  test('名前は 65535 バイトまで書ける。それを超えると、例外にする', () => {
    const zip = readZip(writeZip([{ name: 'a'.repeat(0xffff), data: '' }]));
    assert.equal(zip.entries[0]?.name.length, 0xffff);
    assert.throws(() => writeZip([{ name: 'a'.repeat(0x10000), data: '' }]), {
      name: 'RangeError',
      message: /項目の名前が長すぎる.*65535/,
    });
    // 長さは文字数ではなくバイト数で数える：「あ」は3バイトなので、21846文字で 65538 バイトになる
    assert.throws(() => writeZip([{ name: 'あ'.repeat(21846), data: '' }]), /項目の名前が長すぎる/);
  });
});
