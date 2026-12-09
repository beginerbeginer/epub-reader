import { epubEntries } from './epub.ts';
import { f03Parts } from './f03.ts';
import { writeZip } from './zip.ts';

// 検査の対照にする、壊した本（docs/05 §3.2）。
//
// EPUBCheck の検査（scripts/epubcheck.ts）が「エラー0件」と言うとき、本が正しいのか、検査が何も
// 見ていないのかを、区別できなければならない。そこで、正常本（F-03）から1か所だけを壊した本を作り、
// 検査が、その本をエラーとして報告することを、毎回確かめる。
//
// あえてやらなかったこと：
// - 別の文書から、壊した本を作らない。F-03 の項目の一覧から、1つ抜くだけにする。ほかも違えば、
//   エラーの理由が「決めた1か所」のせいだと言えなくなる。
// - 壊した本の期待値（<ID>.expected.json）は作らない。壊した本の役目は、EPUBCheck がエラーにすることを
//   示す、ただ1つ。アプリが壊れた本を断る試験（F-11、F-15）は、別の本を使う。
// - 壊し方を、最初から何種類も用意しない。検査が何も見ていないことは、1つの壊し方で見破れる。
//   EPUBCheck が見落とす壊し方が見つかったら、そのときに足す。
// - 壊した本を、バイト列から解いて作らない。項目の一覧（epubEntries）に手を加えてから、同じ ZIP の
//   書き手（writeZip）で書く。

/** 検査の対照にする、壊した本。 */
export interface ControlBook {
  /** 壊した本の名前（`control-no-mimetype` など）。ファイル名の元になる。正常本の名前とは重ならない。 */
  readonly id: string;
  readonly epub: Uint8Array;
  /** 何を壊したか。検査の出力に示す。 */
  readonly defect: string;
  /** EPUBCheck が、エラーとして報告するはずのID（`PKG-006` など）。 */
  readonly expectedErrorId: string;
}

/** 壊した本の一覧。壊し方を足すときは、ここに足す。 */
export function buildControls(): ControlBook[] {
  const { spec } = f03Parts();
  return [
    {
      id: 'control-no-mimetype',
      epub: writeZip(epubEntries(spec).filter((entry) => entry.name !== 'mimetype')),
      defect: 'mimetype の項目がない',
      expectedErrorId: 'PKG-006',
    },
  ];
}
