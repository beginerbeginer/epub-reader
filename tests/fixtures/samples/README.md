# 試験データ：IDPFサンプル

IDPF（International Digital Publishing Forum）の公式サンプル集 [epub3-samples](https://github.com/IDPF/epub3-samples) の配布物を、**手を加えずに**置いたフォルダです。試験の入力にだけ使います（`docs/05-test-plan.md` §3.1・§3.7）。アプリの配布物（`.app`）には入れません。

置いた本の記録は、次の表です。表と実物の食い違い（バイト数・SHA-256）、記録にない EPUB、本ごとの出典・権利の欠落は、`pnpm test:scripts`（`scripts/check-samples.test.ts`）が見つけます。本を足す・差し替えるときは、表と、本の節（`## <ID> …`）を、同じ変更で書き換えます。

## 置いた本

| ID | ファイル | バイト数 | SHA-256 | 用途 |
|---|---|---|---|---|
| F-01 | `kusamakura-japanese-vertical-writing.epub` | 17940673 | `6d4d4ed5eda3f612e3263c54fa0f74ccfa87260f43e81bb58ea658636e52eeb7` | 縦書き・ルビ・縦中横・右開き。SP-01（M1-01）、AC-08〜10, 17, 19 |

## F-01 草枕（縦書き）

夏目漱石「草枕」の縦書きの EPUB。縦書き、ルビ、右開き（`page-progression-direction="rtl"`）、メディアオーバーレイ（朗読音声つき）、非 ASCII のファイル名などを含む実在の本。

### 出典

- 配布物：<https://github.com/IDPF/epub3-samples/releases/download/20230704/kusamakura-japanese-vertical-writing.epub>（リリース `20230704`。ファイル名のとおりに置いた）。
- ソース：<https://github.com/IDPF/epub3-samples>（`30/kusamakura-japanese-vertical-writing/`）。
- 本文：青空文庫の夏目漱石「草枕」（<http://www.aozora.gr.jp/cards/000148/card776.html>）。入力は柴田卓治、校正は伊藤時也。本の底本は、筑摩書房のちくま文庫『夏目漱石全集 3』（1987年）。
- EPUB にしたのは、EPUB日本語拡張仕様策定プロジェクト。パッケージ文書の更新日（`dcterms:modified`）は 2012-04-24。

### 権利

IDPF の記述と、この本のパッケージ文書（`OPS/package.opf`）の宣言を、それぞれそのまま書く。

- IDPF の README：サンプルの一覧で別に指定がなければ、サンプルはすべて CC BY-SA 3.0（<http://creativecommons.org/licenses/by-sa/3.0/>）。
- パッケージ文書の宣言（パッケージ全体）：権利者「EPUB日本語拡張仕様策定プロジェクト」、ライセンス CC0 1.0（<http://creativecommons.org/publicdomain/zero/1.0/>）。
- パッケージ文書の宣言（朗読音声2つ。`OPS/audio/fmse004b.mp3`・`OPS/audio/ulnr0036.mp3`。合わせて約 17.8 MB）：権利者「Assistive Technology Development Organization」、ライセンス CC BY-NC-SA 3.0（<http://creativecommons.org/licenses/by-nc-sa/3.0/>）。**非営利に限る**。朗読は持田怜香。
- 原作者の夏目漱石は 1916 年に亡くなっている。

このリポジトリでの扱い。

- 試験の入力にだけ使う。手を加えない（展開・再圧縮・音声の除去もしない）。公式の配布物と同じものであることは、上の表の SHA-256 で確かめる。
- 音声が非営利に限るため、アプリの配布物には入れない。
- 縦中横の CSS（`-epub-text-combine`）のように、この本のままでは動かないものを動かす書き換えは、試験の中で、読み込みのときだけ行う（この本の写しは書き換えない）。
