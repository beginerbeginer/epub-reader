# 試験用フォント

画像比較（`tests/ui/*.vrt.spec.ts`）が、OS のフォントの差でぶれないように、強制して使うフォントです。アプリには入れません。強制のしかたは、UI設計書§9.2 とテスト計画書§5.8、差し込む部品は `tests/ui/support/vrt-fonts.ts` です。

| ファイル                           | 元のフォント                    | 使うところ                                                       |
| ---------------------------------- | ------------------------------- | ---------------------------------------------------------------- |
| `NotoSansJP-Regular.subset.woff2`  | Noto Sans JP（Regular）         | ゴシック。UI の文字と、設定の「ゴシック」                        |
| `NotoSerifJP-Regular.subset.woff2` | Noto Serif JP（Regular）        | 明朝。設定の「明朝」と、書籍が書体を指定しないときの本文         |
| `make-subset.py`                   | なし                            | 上の2つを、元の TTF から作り直す script                          |
| `OFL-NotoSansJP.txt`               | Noto Sans JP のライセンスの全文 | SIL Open Font License 1.1。著作権表示を含む                      |
| `OFL-NotoSerifJP.txt`              | Noto Serif JP のライセンスの全文 | SIL Open Font License 1.1。著作権表示を含む                      |

## ライセンス

どちらも SIL Open Font License 1.1（OFL）です。OFL は、同梱・再配布を認めています。条件は、著作権表示とライセンスの全文を付けることと、改変した版に、予約フォント名を使わないことです。ライセンスの全文は、上の `OFL-*.txt`（元のフォントの `LICENSE_FONT` そのまま）。フォントの内部の名前の記録（著作権・ライセンスの欄を含む）は、削らずに残しています。

加工は、文字の絞り込み（下）と、WOFF2 への変換だけです。字形は、変えていません。書体名（Noto Sans JP・Noto Serif JP）も、変えていません。

## 中身

- 文字：ASCII、Latin-1、一般句読点、矢印・数学記号・囲み英数・図形・雑記号、CJK の記号と句読点、ひらがな、カタカナ（拡張を含む）、全角・半角、JIS X 0208 の全体（記号と、第1・第2水準の漢字）。8,200 字。字の一覧は、`make-subset.py` が作る。
- 文字を絞るのは、容量のため（元の TTF は、ゴシックが 5.7MB、明朝が 8.0MB。絞ると、1.1MB と 1.5MB）。絞った字から外れた字は、OS のフォントに落ちるので、画像比較の試験が、描画に使った書体を確かめて（テスト計画書§5.8）、気づける。
- ヒンティングは落とした。レイアウトの機能（`vert` など）は、すべて残した。太字・斜体の版は、入れていない（Chromium が、Regular から合成する）。

## 元のフォントの出どころ

npm の `@expo-google-fonts/noto-sans-jp@0.4.4` と `@expo-google-fonts/noto-serif-jp@0.4.4` の、`400Regular/` の TTF（Google Fonts の、Regular の静的な版）。

| 元の TTF                      | SHA-256                                                            |
| ----------------------------- | ------------------------------------------------------------------ |
| `NotoSansJP_400Regular.ttf`   | `6255ea4692e97ef27330304fb96fd650f9111f868cd585fcf2802d42823930e5` |
| `NotoSerifJP_400Regular.ttf`  | `92e9887a892942b992ee77ad60c1e747e0116575c2720492e4f2ea4dff9146e2` |

置いてある WOFF2 の SHA-256（fonttools 4.67.0、brotli 1.2.1 で作ったもの）：

| ファイル                           | SHA-256                                                            |
| ---------------------------------- | ------------------------------------------------------------------ |
| `NotoSansJP-Regular.subset.woff2`  | `6ecbe5614aacab4ca7c108fa5a01445bef461c1e4c25896787f0b0597959f6a1` |
| `NotoSerifJP-Regular.subset.woff2` | `8d9aacb2c25e02be3d5d93c2769aae928a45e279c0ee992dab3a82b1c12f4538` |

## 作り直すとき

フォントを変える（文字を足す、版を上げる）ときだけです。作り直すと、画像比較の基準画像が、すべて変わります。基準画像を作り直す専用のプルリクエスト（テスト計画書§5.2 の4）と、同じ扱いにしてください。

```sh
# 1. 元の TTF を取る（作業用の空のフォルダで）
npm pack @expo-google-fonts/noto-sans-jp@0.4.4 @expo-google-fonts/noto-serif-jp@0.4.4
mkdir sans serif
tar -xzf expo-google-fonts-noto-sans-jp-0.4.4.tgz -C sans package/400Regular package/LICENSE_FONT
tar -xzf expo-google-fonts-noto-serif-jp-0.4.4.tgz -C serif package/400Regular package/LICENSE_FONT

# 2. 道具を入れる（fonttools と、WOFF2 に要る brotli）
pip install fonttools brotli

# 3. 作る
python3 -I tests/fixtures/fonts/make-subset.py \
  sans/package/400Regular/NotoSansJP_400Regular.ttf \
  serif/package/400Regular/NotoSerifJP_400Regular.ttf \
  tests/fixtures/fonts
```

道具の版が違うと、WOFF2 のバイト列は、同じにならないことがあります（字形は同じ）。変わったら、上の SHA-256 も書き換えます。
