import { Writer } from '@zip.js/zip.js/lib/zip-core-native.js';

// 読んだ量で止める書き手（詳細設計§9.5。M2-07b）。zip.js が展開した中身を受け取り、合計が上限を超えたら、
// その場で例外を投げて、展開を止める。
//
// あえてやらなかったこと：
// - zip.js が提供する `Uint8ArrayWriter` を使うこと。展開前に、ヘッダーの申告の大きさ（偽れる）で、配列を
//   まるごと用意してしまう。この書き手は、申告を使わず、届いた分だけを集める（`init` を上書きせず、
//   ライブラリの既定の `init`〔申告の大きさを無視する〕のままにする）。
// - 上限を超えた断片の、上限までの部分だけを集めること。超えたら、中身は使わないので、集めない。
// - 例外の種類で「上限を超えた」を伝えること。ライブラリが、書き手の例外を、別の例外に包んで投げ直しても、
//   伝わるように、`exceeded` の旗を、書き手自身が持つ。

export class LimitedWriter extends Writer<Uint8Array> {
  private readonly limit: number;
  private readonly chunks: Uint8Array[] = [];
  private total = 0;
  private overLimit = false;

  constructor(limit: number) {
    super();
    this.limit = limit;
  }

  /** 書かれた量が、上限を超えたか。 */
  get exceeded(): boolean {
    return this.overLimit;
  }

  override writeUint8Array(array: Uint8Array): void {
    if (this.total + array.length > this.limit) {
      this.overLimit = true;
      throw new Error(`読んだ量が、上限（${String(this.limit)} バイト）を超えました`);
    }
    // ライブラリは、同じ領域を使い回して渡すことがある。あとで書き換えられないよう、写して持つ
    this.chunks.push(array.slice());
    this.total += array.length;
  }

  override getData(): Uint8Array {
    const data = new Uint8Array(this.total);
    let offset = 0;
    for (const chunk of this.chunks) {
      data.set(chunk, offset);
      offset += chunk.length;
    }
    return data;
  }
}
