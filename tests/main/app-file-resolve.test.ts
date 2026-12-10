import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse, relative, sep } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findFileUnderRoot } from '../../src/main/protocol/file-resolve.ts';

// ルートの下のファイルを探す部分（詳細設計§7.3 の 6〜7）：シンボリックリンクを解決したあとが、ルートの下にあるか。
// 一時フォルダの下に、ファイルとリンクを実際に作って確かめる（SEC-06 の MT）。
//
// 並びの意味：
//   <base>/root/…          探す先のルート
//   <base>/outside/…       ルートの外（外へ出られたら、ここの中身が読める）
//   <base>/root-evil/…     名前が、ルートの名前で始まる兄弟のフォルダ（前方一致だけの検査だと、通ってしまう）
//   <base>/via/root-link   ルートへのリンク（ルート自身が、リンクの下にある場合。macOS の /var → /private/var と同じ形）

let base: string;
let root: string;
let realRoot: string;

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'app-resolve-'));
  root = join(base, 'root');
  const outside = join(base, 'outside');
  const evil = join(base, 'root-evil');

  mkdirSync(join(root, 'sub', 'dir'), { recursive: true });
  mkdirSync(join(outside, 'dir'), { recursive: true });
  mkdirSync(evil);
  mkdirSync(join(base, 'via'));

  writeFileSync(join(root, 'a.txt'), 'hello\n');
  writeFileSync(join(root, 'empty.txt'), '');
  writeFileSync(join(root, 'sub', 'b.txt'), 'bbb');
  writeFileSync(join(root, 'sub', 'あ い.txt'), 'unicode');
  writeFileSync(join(outside, 'secret.txt'), 'SECRET');
  writeFileSync(join(outside, 'dir', 'inner.txt'), 'INNER');
  writeFileSync(join(evil, 'x.txt'), 'EVIL');

  // ルートの中だけを指すリンク（通る）
  symlinkSync('a.txt', join(root, 'link-in'));
  symlinkSync('sub', join(root, 'link-dir-in'));
  symlinkSync('..', join(root, 'sub', 'link-up'));
  // 外を指すリンク（止める）
  symlinkSync(join('..', 'outside', 'secret.txt'), join(root, 'link-out'));
  symlinkSync(join(outside, 'secret.txt'), join(root, 'link-abs-out'));
  symlinkSync(join('..', 'outside', 'dir'), join(root, 'link-dir-out'));
  symlinkSync(join('..', 'root-evil', 'x.txt'), join(root, 'link-evil'));
  symlinkSync('..', join(root, 'link-parent'));
  // 壊れたリンクと、輪になったリンク
  symlinkSync('no-such-file', join(root, 'dangling'));
  symlinkSync('loop-b', join(root, 'loop-a'));
  symlinkSync('loop-a', join(root, 'loop-b'));
  // ルート自身が、リンクの下にある
  symlinkSync(root, join(base, 'via', 'root-link'));

  realRoot = realpathSync(root);
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('ルートの下のファイル', () => {
  it('ファイルを見つけて、解決したあとのパスと大きさを返す', async () => {
    const found = await findFileUnderRoot(root, ['a.txt']);

    expect(found).toStrictEqual({ kind: 'file', path: join(realRoot, 'a.txt'), size: 6 });
  });

  it('入れ子のファイル、日本語と空白を含む名前、空のファイル', async () => {
    expect(await findFileUnderRoot(root, ['sub', 'b.txt'])).toStrictEqual({
      kind: 'file',
      path: join(realRoot, 'sub', 'b.txt'),
      size: 3,
    });
    expect(await findFileUnderRoot(root, ['sub', 'あ い.txt'])).toStrictEqual({
      kind: 'file',
      path: join(realRoot, 'sub', 'あ い.txt'),
      size: 7,
    });
    expect(await findFileUnderRoot(root, ['empty.txt'])).toStrictEqual({
      kind: 'file',
      path: join(realRoot, 'empty.txt'),
      size: 0,
    });
  });

  it('ルートが、ファイルシステムの根（/）でも、下のファイルを返す。根の末尾の区切りに、区切りを重ねて足さない', async () => {
    // 根の下の、すべてのファイルが通る。重ねて足す（`//`）と、どのパスも前方一致せず、全部が 403 になる
    const systemRoot = parse(base).root;
    const segments = relative(systemRoot, join(root, 'a.txt')).split(sep);

    expect(await findFileUnderRoot(systemRoot, segments)).toStrictEqual({
      kind: 'file',
      path: join(realRoot, 'a.txt'),
      size: 6,
    });
  });

  it('ルートの中だけを指すリンクは通す。返すのは、リンクを解決したあとのパス', async () => {
    expect(await findFileUnderRoot(root, ['link-in'])).toStrictEqual({
      kind: 'file',
      path: join(realRoot, 'a.txt'),
      size: 6,
    });
    expect(await findFileUnderRoot(root, ['link-dir-in', 'b.txt'])).toStrictEqual({
      kind: 'file',
      path: join(realRoot, 'sub', 'b.txt'),
      size: 3,
    });
  });

  it('いったん外の階層へ上がるリンクでも、解決したあとがルートの下なら通す', async () => {
    // sub/link-up → root。root/sub/link-up/a.txt は、解決すると root/a.txt
    expect(await findFileUnderRoot(root, ['sub', 'link-up', 'a.txt'])).toStrictEqual({
      kind: 'file',
      path: join(realRoot, 'a.txt'),
      size: 6,
    });
    // link-parent → <base>。<base>/root/a.txt は、ルートの下に戻ってくる
    expect(await findFileUnderRoot(root, ['link-parent', 'root', 'a.txt'])).toStrictEqual({
      kind: 'file',
      path: join(realRoot, 'a.txt'),
      size: 6,
    });
  });
});

describe('ルートの外を指すものは 403（forbidden）', () => {
  it.each([
    ['外のファイルへのリンク（相対）', ['link-out']],
    ['外のファイルへのリンク（絶対パス）', ['link-abs-out']],
    ['外のフォルダへのリンクの中のファイル', ['link-dir-out', 'inner.txt']],
    ['名前がルートの名前で始まる、兄弟のフォルダ（前方一致だけの検査だと、通る）', ['link-evil']],
    ['親フォルダへのリンクから、外のファイルへ', ['link-parent', 'outside', 'secret.txt']],
  ])('%s', async (_label, segments) => {
    expect(await findFileUnderRoot(root, segments)).toStrictEqual({ kind: 'forbidden' });
  });

  it('組み立てた名前に `..` が残っていても（判定の取りこぼしがあっても）、外のファイルは読めない', async () => {
    expect(await findFileUnderRoot(root, ['..', 'outside', 'secret.txt'])).toStrictEqual({
      kind: 'forbidden',
    });
    expect(await findFileUnderRoot(root, ['sub', '..', '..', 'root-evil', 'x.txt'])).toStrictEqual({
      kind: 'forbidden',
    });
  });

  it('外にあるファイルが、存在しないときは、存在しないとして 404（外の存在を教えない）', async () => {
    expect(await findFileUnderRoot(root, ['..', 'outside', 'no-such.txt'])).toStrictEqual({
      kind: 'not-found',
    });
  });
});

describe('ファイルでないもの、ないものは 404（not-found）', () => {
  it.each([
    ['ない', ['no-such.txt']],
    ['ないフォルダの下', ['no-dir', 'a.txt']],
    ['フォルダ', ['sub']],
    ['入れ子のフォルダ', ['sub', 'dir']],
    ['リンクの先が、フォルダ', ['link-dir-in']],
    ['リンクの先が、ない（壊れたリンク）', ['dangling']],
    ['輪になったリンク', ['loop-a']],
    ['ファイルの下を、フォルダとして辿る', ['a.txt', 'x']],
    ['名前が長すぎる', ['x'.repeat(5000)]],
  ])('%s', async (_label, segments) => {
    expect(await findFileUnderRoot(root, segments)).toStrictEqual({ kind: 'not-found' });
  });

  it('名前の並びが空（ルート自身）は、ファイルではないので 404', async () => {
    expect(await findFileUnderRoot(root, [])).toStrictEqual({ kind: 'not-found' });
  });

  it('ルートがない、ルートがファイルのときも 404', async () => {
    expect(await findFileUnderRoot(join(base, 'no-such-root'), ['a.txt'])).toStrictEqual({
      kind: 'not-found',
    });
    expect(await findFileUnderRoot(join(root, 'a.txt'), ['x'])).toStrictEqual({
      kind: 'not-found',
    });
  });
});

describe('ルート自身がシンボリックリンクの下にある', () => {
  const viaRoot = (): string => join(base, 'via', 'root-link');

  it('ルートの下のファイルは、通す（解決していないルートと比べると、正しい要求を断ってしまう）', async () => {
    const found = await findFileUnderRoot(viaRoot(), ['a.txt']);

    expect(found).toStrictEqual({ kind: 'file', path: join(realRoot, 'a.txt'), size: 6 });
  });

  it('外を指すリンクは、そのときも止める', async () => {
    expect(await findFileUnderRoot(viaRoot(), ['link-out'])).toStrictEqual({ kind: 'forbidden' });
    expect(await findFileUnderRoot(viaRoot(), ['link-dir-out', 'inner.txt'])).toStrictEqual({
      kind: 'forbidden',
    });
    expect(await findFileUnderRoot(viaRoot(), ['link-evil'])).toStrictEqual({ kind: 'forbidden' });
  });
});

describe('想定外のエラーは、握りつぶさない', () => {
  it('ルートが相対パスなら、拒む（カレントフォルダからの解決に、すり替わらない）', async () => {
    await expect(findFileUnderRoot('relative/root', ['a.txt'])).rejects.toThrow(/absolute/);
  });

  it('NUL を含む名前は、「ない」ではなく、エラーとして返す', async () => {
    await expect(findFileUnderRoot(root, ['a\0b'])).rejects.toThrow();
  });
});
