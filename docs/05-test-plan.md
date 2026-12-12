# EPUBリーダー テスト計画書

| 項目 | 内容 |
|---|---|
| 版 | 0.1 |
| 作成日 | 2026-12-05 |
| 入力 | 要件定義書 v0.4（受け入れ基準 AC-01〜37）、基本設計書 v0.3（§3.5 自動試験の分担）、詳細設計書 v0.1、UI設計書 v0.1 |
| 関連 | 要件・設計・テストの対応表（12-traceability.md） |

凡例：【推測】は作成者の判断、【要確認】は実機・最新情報で確かめる事項、【要決定】は利用者が決める事項。

---

## 1. 方針

1. **手動テストは一切行わない。** 合否は自動試験の結果だけで決める。目視の確認、手順書による確認、探索的テストを合否に使わない。
2. **見た目は画像比較で確かめる。** ただし画像比較だけに頼らず、DOMの位置・計算済みスタイル・アクセシビリティ検査を組み合わせる（UI設計書§9）。
3. **できるだけ下の層で確かめる。** 規則は単体試験、ブラウザの描画はUI試験、製品の経路（ファイル・IPC・終了と再開）は実Electronで確かめる。実Electronの試験は遅く不安定になりやすいので、数を絞る。
4. **要件から試験へ必ずたどれる。** すべての受け入れ基準に、少なくとも1つの自動試験を割り当てる。割り当てのない受け入れ基準があればCIを失敗させる（§10）。
5. **不安定な試験を放置しない。** 再実行で通った試験も「不安定」として記録し、直すまでリリースの合否に使わない（§11）。

## 2. 試験の層

| 層 | ID接頭辞 | 道具 | 置き場所 | 対象 | 実行環境 |
|---|---|---|---|---|---|
| 単体 | UT | Vitest | `tests/unit/` | renderer の domain・application（ポートとエンジンは偽物） | Linux／macOS |
| プロパティ | PT | Vitest＋fast-check | `tests/unit/`（`*.prop.test.ts`） | 正規化と位置の対応、並び順、パス検証、保存の状態遷移 | Linux／macOS |
| main単体 | MT | Vitest（Node環境） | `tests/main/` | 原子的書き込み、取り込みの判定表、プロトコルのパス検証、ZIP検証、IPCの引数検証、preload の窓口の部品（Electron を使わない部分） | Linux／macOS |
| 部品 | ST | `node --test` | `scripts/`、`tests/fixtures/build/` | 開発用スクリプト（ラベル・ワークフロー・パッチなど）と、合成EPUBを作る部品（ZIP・PNG・EPUBの書き出し）。`pnpm test:scripts` で動かす | Linux／macOS |
| UI | UI | Playwright（Chromium）＋Vite開発サーバー | `tests/ui/` | 画面の状態、キー操作、フォーカス、アクセシビリティ（メモリ保存） | macOS |
| 画像比較 | VRT | Playwright `toHaveScreenshot` | `tests/ui/`（`*.vrt.spec.ts`） | UI設計書§9.1の対象 | macOS（Apple Silicon）だけ |
| エンジン契約 | EC | Playwright（Chromium） | `tests/engine/` | foliate-jsアダプタ：CFIの往復、注釈の位置、検索範囲、縦書きの配置、本文のスクリプト遮断 | macOS |
| 実Electron | E2E | Playwright `_electron` | `tests/e2e/` | パッケージ前の試験用ビルド（`out-e2e/`。§2.1）：取り込み→閲覧→注釈→終了→再開→復元、障害からの復旧、通信・権限の遮断 | macOS だけ |
| 配布物 | PKG | `codesign`、`@electron/fuses` | `tests/package/` | パッケージ済み `.app` の署名とヒューズ | macOS だけ |
| 性能 | PERF | Playwright `_electron`＋計測 | `tests/perf/` | 基本設計§8.2の測定（Q7確定までは記録だけ） | macOS だけ |

各層の、JSTQB のテストレベルとテストタイプは、用語集§7.2。報告・PR・コミットでは、その呼び方を使う。層を足したら、用語集の表にも足す（食い違いは、`scripts/glossary-jstqb.test.ts` が見つける）。

UI試験・エンジン契約・画像比較は、Chromiumの描画結果に依存する。Electron同梱のChromiumとPlaywrightのChromiumは版が異なるため、最終的な見た目は実Electronでも代表画面を確かめる（E2Eの中で S-01・S-02 の縦書き・横書きを各1枚）【推測】。

### 2.1 実Electronの試験が起動するビルド

実Electronの試験（E2E。性能の PERF も同じ）は、本番とは別の試験用ビルド（`pnpm build:e2e`。出力は `out-e2e/`）を起動する。本番のビルド（`pnpm build`、`out/`）には、試験用の仕掛けが入らない。仕組みは詳細設計§7.1、置き換えの決まりは詳細設計§15。

- 起動の補助：`tests/e2e/support/reader-app.ts` の `launchReaderApp()`。実Electronの試験は、必ずこれで起動する（`_electron.launch` を直接呼ばない）。補助がすること：①起動のたびに、新しい一時フォルダを作り、`READER_TEST_USER_DATA` に指定する。終了のあとで消す。②`dialog.showOpenDialog`・`showSaveDialog` と `shell.openExternal` を、起動の直後に置き換える。③`ELECTRON_RENDERER_URL`（開発用サーバーへ向かう）と `ELECTRON_RUN_AS_NODE`（Node.js として動いてしまう）を、環境から外す。④Linux のときだけ `--no-sandbox` を付ける（環境構築・ビルド手順書§3.2）。⑤呼ぶ側が `environment` で渡した環境変数を、アプリの環境に足す（補助が決めた値より、あとに足すので、上書きできる。試験用ビルドに起動を断らせる試験や、のちの、試験用の仕掛けを動かす環境変数に使う）。⑥呼ぶ側が `args` で渡した起動引数（Chromium のスイッチなど）を、補助が決めた引数のあとに足す（試験用ビルドの入口は、必ず最後。通信の記録を取る `--log-net-log=<ファイル>` に使う）。
- 試験用ビルドが無いとき（`out-e2e/main/index.js` が無い）は、補助が「先に `pnpm build:e2e` を動かす」と示して、落ちる。
- 後始末の見張り：試験の終わりに、補助が、起動したアプリを閉じ、作った一時フォルダを消す。そのあとで、アプリが終了したことと、フォルダが無いことを確かめ、どちらかが終わっていなければ、その試験を失敗にする（アプリが残ったままフォルダを消すと、アプリが、消えたあとのフォルダへ書き込んで、フォルダが残る）。この見張りは、変異解析で、後始末を外した変異を見つけた（SP-07a）。起動に失敗したとき（`_electron.launch` が例外を投げたとき）は、補助が作った一時フォルダを、その場で消し、元の例外をそのまま投げ直す（Playwright は、起動に失敗すると、プロセスを止めてから例外を投げるので、消したあとにアプリが書き込むことはない）。呼ぶ側が `userDataDir` で渡したフォルダは、呼ぶ側のものなので、消さない。
- 本を表示する試験のための、確認用のページと、本の置き場（M1-05c・M2-04）：試験用ビルドだけに、本を `<foliate-view>` で表示するページ（`app://ui/adapters/foliate/e2e-host.html?book=<bookId>`）が入る（詳細設計§7.1）。本の置き場は、本番と同じ、有効世代（`active.json` が指す世代）のフォルダで、起動が、ウインドウを作る前に作る。試験は、起動したあとで、補助 `tests/e2e/support/book-store.ts` の `placeBook(userDataDir, epubPath)` により、試験データの本を、`sets/<世代ID>/books/<bookId>/book.epub` に置く（`bookId` は、本のバイト列の SHA-256）。置いた本は、`library.json` に載せない。置いて、ページで開いて、`ready` まで待つ補助が `tests/e2e/support/book-host.ts` の `openBookInHost(reader, epubPath)`（`error` になったときは、ページが示した理由を添えて、例外にする）、本文（blob: の URL の iframe）のフレームを、指定した要素で取る補助が `bookFrameWith(window, id)`。アダプタ（M3-06）と、取り込み（M2-08）ができたら、実際の画面と、取り込みで置いた本を使う試験に置き換える。
- 本の隔離の試験のための補助（M1-05d）：
  - `tests/e2e/support/beacon.ts`：外へ出ようとする要求を受ける、手元のサーバー（受け口）。`startBeacon()`・`withBeacon(body)`。届いた要求（メソッドとパス。事前の確認の `OPTIONS` も含む）と、受けた TCP 接続の数（要求を出さない接続も）を数える。どの宛先にも、CORS を許す応答と、小さな画像を返す（止まった理由が、CORS の拒否や画像の形式の誤りになると、「届いたか」と「止められたか」を見分けられなくなる）。`withBeacon` は、はじめに受け口を自分で叩いて、受け口が動くことを確かめ、数を 0 に戻してから、試験の本体を動かす（動かない受け口の「0件」を、守りの成功と取り違えない）。受け口そのものは、`tests/e2e/beacon.spec.ts`（`@env`、10件）が確かめる。受け口を止める（`close`）と、残っている接続は切られ、macOS では、その接続の客に ECONNRESET が届く（Linux では届かない）。止める試験は、客の `error` を受ける（M1-05d の最初のCIで、macOS の `macos` ジョブだけが、これで落ちた）。M1-05b の試験が持っていた受け口を、ここへ移した。
  - `tests/e2e/support/f10-pages.ts`：F-10 の章を、本の外で開くための部品。`f10Pages(book)` が、章の文書を取り出し、同梱のスクリプトと CSS を文書の中へ写して（形の決まったタグだけ。当たらなければ例外）、`data:` の URL にもできる形にする。`servePages(pages)` が、章を 127.0.0.1 の http で配る。
  - `tests/e2e/support/console-log.ts`：ページ（本文の iframe を含む）のコンソールの文面を集める（`collectConsole(page)`。`texts()`・`count(pattern)`）。CSP や iframe の sandbox が出す違反の報告を、「攻撃が試みられ、止められた」印として待つために使う。文面は Chromium の版で変わりうる：Electron を上げたら、試験の正規表現（`sp05-book-isolation.spec.ts` の `REPORT`）を見直す。
  - `reader.security`（`reader-app.ts`）：main が止めた・断ったことの記録（詳細設計§7.1「止めた記録」）を読む `events()`、空にする `clear()`。
  - `book-host.ts` の `openBookBytesInHost(reader, bytes)`（バイト列の本を置いて、確認用のページで開く）と `goToInHost(window, href)`（確認用のページの `view.goTo`。`href` は、zip の根からの道筋 `EPUB/text/ch2.xhtml`。パッケージ文書からの相対の `text/ch2.xhtml` だと、黙って何も起きない）。`book-store.ts` の `placeBookBytes(userDataDir, bytes)`。
- ブラウザプロセスの通信の試験のための補助（M1-05g）：`tests/e2e/support/net-log.ts`。Chromium の通信の記録（net log）を読む。`withNetLogFile(body)`（記録の置き場の一時フォルダと、起動の引数 `--log-net-log=<パス>` を渡し、終わると消す）、`readFinishedNetLog(path)`（アプリを閉じたあと、記録が JSON として読めるまで待って、要求の URL を、重複なしで、初めて出た順に返す。記録は、アプリの終了のときに書き終わる）、`externalUrls(urls)`（`app:`・`blob:`・`data:`・`devtools:` 以外の URL。読めない URL も含める）、`splitKnownDifferences(urls, platform)`（Linux のスペルチェックの辞書の取得だけを、既知の差として分ける。宛先・種類・パスの形まで、完全に合うものだけで、macOS は、何も分けない）。読み方そのものは、`tests/e2e/net-log.spec.ts`（`@env`、23件）が確かめる。
- 本文の sandbox・style-src・アクセシビリティ検査の試験のための補助（M1-05e）：
  - `tests/e2e/support/axe-book.ts`：本文を axe-core で検査する。`analyzeBook(window, options)` が、axe-core の `axe.source`（文字列）を、`(function (window) { … })(<本文の window>)` で包んで、**ホストの世界**で評価し、`<本文の window>.axe.run(<本文の文書>, …)` を走らせて、`violations`・`incomplete`・`passes` を返す（規則の ID と、要素の対象 `target` と、判定の根拠 `data`（比など）。呼ぶ側が、`violations` と `incomplete` の**両方**が0件であることを見る）。本文のフレームの中へ入れて動かさないのは、`allow-scripts` を外すと、タイマーが動かず、`axe.run` が終わらないため。`@axe-core/playwright` の `AxeBuilder` は、Electron の既定では動かず、`setLegacyMode()` では本文が見えない（詳細設計§7.2）。確認用のページの `e2eHost` に頼る。
  - `tests/e2e/support/iframe-sandbox.ts`：本文の iframe の `sandbox` から `allow-scripts` を外した状態を、試験の中だけで作る。`dropAllowScriptsFromIframes()`（`page.addInitScript` へ渡す。`Element.prototype.setAttribute` を差し替え、iframe の `sandbox` の値から `allow-scripts` を取り除く。foliate-js も製品のコードも変えない）、`readSandbox(frame)`（そのフレームの iframe の `sandbox` の値）、`SANDBOX_WITH_SCRIPTS`・`SANDBOX_WITHOUT_SCRIPTS`（腕ごとの期待値）。
  - `tests/e2e/support/cdp-mouse.ts`：CDP の `Input.dispatchMouseEvent` で、本物のマウスのクリックとドラッグを送る（`clickAt`・`dragFromTo`）。`allow-scripts` の無い本文のフレームがあると、Playwright の、ボタンを押したままの `mouse.move()` が終わらない（詳細設計§7.2）。ドラッグを要する試験は、これを使う。
  - `book-host.ts` の `bookHostUrl(bookId, options)`・`openBookInHost(reader, path, options)`・`openBookBytesInHost(reader, bytes, options)`：`options.csp` で、確認用のページに `csp=<方針>` を渡せる（詳細設計§7.1。狭める方向だけ）。
- 技術スパイク SP-07a が、この仕組みの成立を確かめる（`tests/e2e/sp07a-electron-automation.spec.ts`。記録は `docs/spikes/SP-07a.md`）。

## 3. 試験データ

### 3.1 一覧

すべてリポジトリに置けるもの。合成EPUBは `tests/fixtures/build/` のスクリプトで生成し、生成物は Git に入れない（CIで毎回生成する）。

| ID | 名前 | 作り方 | 主な内容 | 使う受け入れ基準 |
|---|---|---|---|---|
| F-01 | 草枕 | IDPFサンプルの公式の配布物を、手を加えずに `tests/fixtures/samples/` に置く。出典・権利・SHA-256 を記録する（§3.7） | 縦書き、ルビ、右開き | AC-08〜10, 17, 19 |
| F-02 | Moby Dick | IDPFサンプル（置き方は §3.7） | 横書き、長い本 | AC-04, 05, 16, 18 |
| F-03 | 横書き合成本 | 合成 | 3章、段落ID、同語の反復、節つき目次、脚注、外部リンク、画像 | AC-04〜07, 11〜16, 18, 30 |
| F-04 | 縦書き合成本 | 合成（§3.8） | ルビ、縦中横、段落ID、同語の反復、節つき目次 | AC-09, 10, 13, 16, 17, 19 |
| F-05 | 縦横混在本 | 合成（§3.9） | 横書きの扉→縦書きの本文→横書きの後書き | AC-28 |
| F-06 | 右開き横書き本 | 合成（§3.9） | `page-progression-direction="rtl"` で横書き | AC-28 |
| F-07 | 書誌欠落本 | 合成 | 著者なし、表紙なし、タイトルなし | AC-01, 31 |
| F-08 | 表記ゆれ本 | 合成 | 「ｶﾞ」「が」「Ａｂ」「AB」、ルビの読みだけにある語 | AC-18, 30 |
| F-09 | フォント難読化本 | 合成（IDPF方式で難読化したフォント） | 字形が箱だけの自前のフォント1つ（送り幅が、ふつうの書体と大きく違う）を難読化して入れる。描画された文字列の幅で、戻したかを判定する（§3.5） | AC-03 |
| F-10 | スクリプト入り本 | 合成 | スクリプト（インラインと同梱）、`onload`・`onclick`、`javascript:` リンク、フォームの送信、`fetch`・XHR・ビーコン・画像・`window.open`、外部の先読み・フォント・音声、`<base>` の書き換えを試みる。実行されたら目印を残し、届いたら宛先で分かる（§3.6） | AC-27 |
| F-11 | 拒否用セット | 合成 | 非EPUB（PDFの先頭バイト）、破損ZIP、`mimetype` なし、EPUB 2、版値 `30`、全部固定レイアウト、一部固定レイアウト、LCPのライセンスファイル、Adobe DRMを装った暗号化、未知の暗号化、`rights.xml` だけ（11 冊。内訳は§3.10） | AC-03 |
| F-12 | 大きな本 | 合成 | 100 MB（画像で水増し）、単一章が大きい本、50 MB | AC-34、NFR-05 |
| F-13 | 長い本 | 合成 | 約30万字、最初の一致が先頭章・最終章の2種類 | AC-34（検索） |
| F-14 | 蔵書100冊 | 合成 | 小さな本100冊（取り込み済みのデータフォルダとして生成） | AC-34（起動） |
| F-15 | 不正なバックアップ | 合成 | 破損ZIP、未知の版、本体欠落、`../` を含むエントリ、絶対パス、シンボリックリンク、上限超過 | AC-26 |
| F-16 | 正常なバックアップ | E2Eの中で書き出したもの | 注釈の異なる2冊 | AC-21 |

### 3.2 合成EPUBの作り方の決まり

- ZIPの先頭に、圧縮しない `mimetype`（内容 `application/epub+zip`、余分なフィールドなし）を置く。
- 正常本として作るもの（F-03〜F-10、F-12〜F-14）は、生成後に EPUBCheck で検査し、エラー0件であることを確かめる。拒否用の本（F-11）は、意図した不正だけを含むことを、生成スクリプトの単体試験で確かめる。
- 段落には `id="p-<章>-<段落>"` を付ける。章と段落は、どちらも1から数え、0で埋めない。段落の番号は章の中の通し番号で、見出し・図・脚注をはさんでも数え直さない。
- 期待値（段落ID、段落の原文、同語の出現順、期待する原文範囲、目次）は、EPUBと同じフォルダに `<ID>.expected.json` として書き出す（F-03 なら `F-03.expected.json`）。試験はこのJSONを正解として使う。位置（`start`・`end`）は、その段落の本文テキスト（`textContent`）の中の、UTF-16 の符号単位での位置で、`end` は含まない。詳細設計§10の検索結果の位置と同じ単位である。ルビのある本（F-04）では、本文テキストは、読み（`rt`・`rp`）を除いたもの（検索の対象。基本設計§7、Q12）で、DOM の `textContent` とは、読みの分だけ違う。JSONの中身は§3.4。
- 生成は決定的にする（同じ入力から同じバイト列）。時刻・乱数・実行する場所の設定（タイムゾーンなど）に左右されない。
- 生成の入り口は `tests/fixtures/build/main.ts`（`node tests/fixtures/build/main.ts [--out <フォルダ>]`）。出力先の既定は `tests/fixtures/generated/`。本ごとに `<ID>.epub` と `<ID>.expected.json` を書き、書いた本の一覧を `manifest.json`（`{ "fixtures": [{ "id", "epub", "expected" }], "controls": [{ "id", "epub", "defect", "expectedErrorId" }], "rejects": [{ "id", "epub", "defect", "expectedReason" }] }`。ファイル名は出力先からの相対。`controls` は、次の「壊した本」。`rejects` は、F-11〔§3.10〕の本で、EPUB だけを書き、期待値のJSONは書かない）に書く。ほかの試験や検査は、フォルダの中身をあさらずに、この一覧を読む。出力先のフォルダにあるほかのファイルは、消さない。
- Playwright の試験（`pnpm test:ui`・`test:vrt`・`test:engine`・`test:e2e`）の前にも作る：`playwright.config.ts` の `globalSetup`（`tests/fixtures/build/global-setup.ts`）が、試験を始める前に1回、生成の入り口と同じ関数（`writeFixtures`）を、出力先の既定（`tests/fixtures/generated/`）で呼ぶ。macOS のCIのジョブは `pnpm fixtures` を動かさず（EPUBCheck に Java が要るため、Linux のジョブだけが動かす。環境構築手順書§5）、生成物は Git に入れないので、試験の側で用意する。EPUBCheck による検査は `pnpm fixtures` だけが受け持ち、`globalSetup` は検査しない。エンジン契約試験は、できた本を、Vite 開発サーバーの `/@fs/<リポジトリの絶対パス>/tests/fixtures/generated/<ID>.epub` から取る（`tests/engine/` の試験は `tsconfig.web.json` の下にあり、Node.js の部品を import できないため）。
- ZIPは `tests/fixtures/build/zip.ts` が書く。項目は圧縮しない（stored）。日時は 1980-01-01 00:00:00（DOS形式で表せる最小の値）に固定し、余分なフィールド・データ記述子・コメントを付けない。deflate の出力は zlib の版やCPUの命令で変わることがあり、同じ入力から同じバイト列にならないためである。圧縮つきのZIPは、IDPFサンプル（F-01・F-02）で確かめる。
- ZIPを書く部品は、既存のライブラリを使わずに自前で書く。日時や属性を固定できること、`../` や絶対パスのような不正な項目名もそのまま書けること（F-11・F-15）が要るためである。書いた結果は、試験の中の独立した読み手（`tests/fixtures/build/readers.ts`。ZIP・PNG・CRC-32。別の道具が作ったものでも確かめてある）と、EPUBCheck（M0-07c）で確かめる。
- PNG（本文の図、表紙）は `tests/fixtures/build/png.ts` が書く。圧縮しない zlib ブロックだけで書き、余分なチャンク（時刻など）を付けない。理由はZIPと同じ。
- 試験用のフォント（TrueType）と、IDPF 方式の難読化は、`tests/fixtures/build/font.ts` が書く。字形は四角い箱だけで、送り幅を字形ごとに決められる（描画された文字列の幅から、そのフォントで描かれたかを判定するため）。実在のフォントは入れない（ライセンスと、生成の決定性のため）。日時などは固定する。書けるのは、字形の送り幅が 1〜32,767 単位（外枠と平均の幅が16ビットの符号つき整数）、字形が 1,000 個まで（短い形式の `loca` の範囲）で、範囲の外は例外にする。独立した読み手（`font-readers.ts`）は、書き手と部品を共有せず、表の長さ・並び・チェックサム・文字と字形の対応を、別の手順で読んで確かめる。読み手そのものは、日時などの欄に目印の値を書き込んだフォントと、壊した（読めない形の）フォントで確かめる（`font-readers.test.ts`）。書いたフォントのバイト列は、書き手と別の道具（fontTools）で読んで確かめた値の指紋（SHA-256）を置いて、取り違えを固定する。使うのは F-09（§3.5）。
- EPUBは `tests/fixtures/build/epub.ts` が組み立てる。`dcterms:modified` は固定値 `2026-01-01T00:00:00Z`、識別子は本の名前から作る UUID v5（`urn:uuid:…`）にする。パッケージ文書は `EPUB/package.opf`、資源は `EPUB/` の下に置く。資源の `href` が絶対URL（`https://…` など）のものは、外部の資源として、マニフェストにだけ書き、ZIPには入れない（F-10 の外部のフォント・音声）。
- 本文（XHTML）と目次（`nav.xhtml`）は、`tests/fixtures/build/xhtml.ts` が文字列で組み立てる。文書の `<head>` に足す要素（`<base>` は、URLを持つ要素より前に置く）と、`<body>` の属性（`onload` など）も足せる。本ごとの中身は、IDからハイフンを除いて小文字にした名前のファイル（F-03 は `f03.ts`）が決める。段落の中身（`Inline`）は、文字列・リンクのほか、ルビ（`<ruby>親文字<rp>(</rp><rt>読み</rt><rp>)</rp></ruby>`。本文テキストには親文字だけが入る）と、クラスつきの `<span>` を書ける。章・段落の組み立てと期待値の型のうち、本の間で共通の部品は `tests/fixtures/build/book-parts.ts` に置く。XMLを読み書きするライブラリは入れない（パッケージ文書と同じ理由。EPUBCheck が仕様への適合を確かめる）。試験は、生成したXHTMLを、別に書いた読み手（`tests/fixtures/build/xhtml-readers.ts`）で読み、期待値のJSONと突き合わせる。
- 壊した本（対照）は、`tests/fixtures/build/controls.ts` が作る。EPUBCheck の検査が、常に合格する設定になっていないことを確かめるためのもので、正常本（F-03）から、1か所だけを壊す。`<ID>.epub` だけを書き（期待値のJSONは書かない）、一覧の `controls` に、何を壊したか（`defect`）と、EPUBCheck が報告するはずのエラーのID（`expectedErrorId`）を載せる。いまは `control-no-mimetype`（F-03 から `mimetype` の項目だけを抜いた本。`PKG-006`）。本の名前（`id`）は、正常本の名前と同じ決まりで、正常本の名前とも重ならない。
- EPUBCheck の実行は `scripts/epubcheck.ts`（`node scripts/epubcheck.ts [--dir <本のフォルダ>] [--tools <道具のフォルダ>]`。既定は、`tests/fixtures/generated/` と `tools/`。`pnpm fixtures` は、生成のあとに、これを動かす）。版（5.4.0）と、配布物（`epubcheck-<版>.zip`）のSHA-256を、スクリプトの定数に固定する（環境構築手順書§6.1）。GitHub Releases から取得 → SHA-256の照合 → `tools/epubcheck-<版>/` へ展開（Gitに入れない。展開済みなら取得しない）→ `java -jar epubcheck.jar <EPUB> --json <レポート>` を実行 → JSONレポートを読む。一覧（`manifest.json`）の `fixtures` は、すべて合格すること、`controls` は、すべて、想定したエラーのID（`expectedErrorId`）を含むエラーを報告することを確かめる。合格は、EPUBCheck の終了コードが0で、レポートの fatal・error が0件のこと。警告は表示だけで、合否に使わない。次のときは、合格と見なさず、失敗にする：SHA-256が合わない、展開した構成が想定と違う、`java`・`unzip` が使えない、レポートがない、レポートの形が想定と違う。壊した本が、エラーを報告しなかった（または、想定と違うエラーだけを報告した）ときも、失敗にする。

### 3.3 手持ちの本の試験（任意）

`tests/local-only/` に置く。環境変数 `READER_LOCAL_BOOKS` に本のフォルダを指定したときだけ実行し、CIでは実行しない。結果は合否に使わない。著作物をリポジトリに入れないこと。

### 3.4 F-03（横書き合成本）の中身と、期待値のJSON

M0-07 で作る最小版。ほかの合成本（F-04 以降）を足すときも、同じ決まりに従う。

| 項目 | 内容 |
|---|---|
| 書誌 | タイトル `横書き合成本 F-03`、著者 `試験用の著者`、言語 `ja`。識別子は、本の名前 `F-03` から決まる UUID v5（`urn:uuid:…`）。表紙の画像は `images/cover.png`（90×120） |
| 章 | 3章（`text/ch1.xhtml`〜`text/ch3.xhtml`）。段落数は24・30・24で、画面1つに収まらない長さにする。見出しは `<h1 id="ch-<章>">`、段落は `<p id="p-<章>-<段落>">` |
| 節つき目次 | 目次（`nav.xhtml`）は2階層。第2章に3つの節（`<h2 id="sec-<章>-<節>">`）があり、目次は各節の見出しを指す。第1章・第3章に節はない |
| 同語の反復 | 語は `灯台`。本全体で5件：第1章の第2段落に2件（同じ段落の1番目と2番目）、第2章に1件、第3章の第1段落の先頭に1件、第3章の最後の段落の末尾に1件。段落の先頭・末尾に置くのは、範囲の端の扱いを確かめるため。見出し・目次・脚注・図の説明には、この語を入れない |
| 脚注 | 第1章の第3段落に、同じ文書の末尾にある脚注（`<aside epub:type="footnote" id="fn-1">`）への参照（`epub:type="noteref"`、表示は `[1]`） |
| 外部リンク | 第3章の第2段落に、`https://example.com/f-03/external` へのリンク |
| 画像 | 第2章の図（`<figure id="fig-1">`、`images/figure-1.png`、120×60）。代替テキストと説明を付ける |
| 本文 | 段落の冒頭に `第<章>章・第<段落>段落。` を付け（画面を見て、どの段落かがわかるように）、あとに決まった文を並べる。ただし、段落の先頭に同語を置く第3章の第1段落だけは、冒頭の文を付けない |
| 文字 | すべて基本多言語面の文字で、NFKC で変わらないもの。全角英数・半角カナ・濁点の結合などの表記ゆれは入れない（F-08 の役目）。段落の本文には、空白・改行・制御文字を入れない（描画で空白が畳まれても、本文の位置が変わらないようにする） |
| 書式 | 横書き（`writing-mode` を指定しない）。CSS は `css/book.css` で、色を指定しない。3つの章は、どれもこの CSS を `<link rel="stylesheet" type="text/css" href="../css/book.css"/>` で読み込む |

期待値のJSON（`F-03.expected.json`）は、次の形にする。

```json
{
  "id": "F-03",
  "identifier": "urn:uuid:…",
  "title": "横書き合成本 F-03",
  "language": "ja",
  "creators": ["試験用の著者"],
  "cover": { "href": "images/cover.png", "width": 90, "height": 120 },
  "chapters": [
    {
      "number": 1,
      "href": "text/ch1.xhtml",
      "title": "第1章 港の朝",
      "headingId": "ch-1",
      "paragraphs": [{ "id": "p-1-1", "text": "…" }],
      "sections": [{ "id": "sec-2-1", "title": "2.1 砂浜", "firstParagraphId": "p-2-5" }]
    }
  ],
  "toc": [
    { "title": "第1章 港の朝", "href": "text/ch1.xhtml", "paragraphId": "p-1-1", "children": [] }
  ],
  "repeatedWord": {
    "word": "灯台",
    "occurrences": [{ "ordinal": 1, "paragraphId": "p-1-2", "start": 17, "end": 19, "text": "灯台" }]
  },
  "footnote": {
    "paragraphId": "p-1-3",
    "referenceId": "fnref-1",
    "noteId": "fn-1",
    "label": "[1]",
    "text": "…"
  },
  "externalLink": {
    "paragraphId": "p-3-2",
    "href": "https://example.com/f-03/external",
    "text": "外部のページ"
  },
  "figure": {
    "id": "fig-1",
    "href": "images/figure-1.png",
    "alt": "…",
    "caption": "…",
    "width": 120,
    "height": 60,
    "afterParagraphId": "p-2-10"
  }
}
```

| キー | 意味 |
|---|---|
| `href`（`cover`・`chapters`・`toc`・`figure`） | パッケージ文書（`EPUB/package.opf`）からの相対の場所。ZIPの中では `EPUB/` の下にある。目次の `href` は、節なら `#<見出しのid>` が付く |
| `chapters[].paragraphs[].text` | 段落の本文テキスト。脚注の参照（`[1]`）やリンクの文字も含み、タグ・整形の空白は含まない |
| `chapters[].sections[].firstParagraphId` | その節の見出しのすぐ後ろの段落。目次から節へ移動したあと、画面内に入るはずの段落 |
| `toc[].paragraphId` | その目次項目へ移動したとき、画面内に入るはずの最初の段落。章は章の最初の段落、節は節の最初の段落 |
| `repeatedWord.occurrences[]` | 本全体を読む順に並べた、重ならない出現。`ordinal` は1から数える。`start`・`end` は、`paragraphId` の段落の本文テキストの中の位置 |
| `figure.afterParagraphId` | 図は、この段落の直後にある |

JSONが生成したEPUBと食い違わないことは、生成スクリプトの単体試験が、EPUBの中の段落・目次・リンク・画像と1つずつ突き合わせて確かめる。実際のブラウザ（実Electron）で、図が表示されること（`naturalWidth`・`naturalHeight` が `figure` の幅・高さと一致し、画面内にある）は、M1-05c の試験が確かめる。F-03 には、フォントとルビがない（SP-05 ④のうち、フォントは F-09 の⑤、ルビは F-04 で確かめる）。

### 3.5 F-09（フォント難読化本）の中身と、期待値のJSON

M1-05（SP-05 ⑤）で作る。リーダーが、IDPF方式の難読化を戻して、本の中のフォントを使えているかを確かめる本。

| 項目 | 内容 |
|---|---|
| 書誌 | タイトル `フォント難読化本 F-09`、著者 `試験用の著者`、言語 `ja`。識別子は、本の名前 `F-09` から決まる UUID v5 |
| 章 | 1章（`text/ch1.xhtml`、見出し `<h1 id="ch-1">`）。段落は3つ（`p-1-1`〜`p-1-3`）。目次は、この章だけ |
| フォント | 本の中に1つだけ（`fonts/f09.ttf`、メディアタイプ `font/ttf`）。ファミリー名 `F09Embedded`、1emは1,000単位。字形は `A`〜`Z` と空白で、輪郭は四角い箱だけ。送り幅は、`A` が 2em、`B` が 1em、`C`〜`Z` が 1.5em、空白が 0.5em。ふつうの書体では、Latin の字は 1em より狭いので、描画された文字列の幅から、このフォントで描かれたかを判定できる。大きさは、難読化が変える先頭の1,040バイトより大きい（その境界を、本の中で確かめるため） |
| 難読化 | IDPF の方式（`http://www.idpf.org/2008/embedding`）。キーは、パッケージ文書の識別子（`dc:identifier`）から空白（スペース・タブ・改行）を除いた文字列の SHA-1（20バイト）。フォントの先頭の1,040バイトに、キーを繰り返して XOR をかける。`META-INF/encryption.xml` が、フォントだけを指す（`CipherReference` の URI は `EPUB/fonts/f09.ttf`）。ほかの資源は難読化しない |
| 段落 | `p-1-1`「`ABABABAB`」と `p-1-2`「`BBBBBBBB`」は、難読化フォントで描く（`class="embedded"`、`font-family: "F09Embedded", sans-serif`）。`p-1-3`「`ABABABAB`」は、`p-1-1` と同じ文字を `sans-serif` で描く対照（`class="control"`） |
| 判定 | 難読化を戻せていれば、本文テキストの幅は、`p-1-1` が 12em、`p-1-2` が 8em（字形の送り幅の和）になる。戻せていなければ、ブラウザはフォントを読めず、代わりの書体で描くので、幅は期待値より狭い。対照の `p-1-3` は、フォントに左右されない |
| 書式 | CSS は `css/book.css`（`@font-face` と `.embedded`・`.control`）で、色を指定しない |

期待値のJSON（`F-09.expected.json`）は、次の形にする。

```json
{
  "id": "F-09",
  "identifier": "urn:uuid:…",
  "title": "フォント難読化本 F-09",
  "language": "ja",
  "creators": ["試験用の著者"],
  "font": {
    "family": "F09Embedded",
    "href": "fonts/f09.ttf",
    "unitsPerEm": 1000,
    "glyphs": [{ "char": "A", "advance": 2000 }],
    "obfuscation": { "algorithm": "http://www.idpf.org/2008/embedding", "path": "EPUB/fonts/f09.ttf" }
  },
  "chapters": [
    {
      "number": 1,
      "href": "text/ch1.xhtml",
      "title": "第1章 難読化フォント",
      "headingId": "ch-1",
      "paragraphs": [
        { "id": "p-1-1", "text": "ABABABAB", "fontFamily": "F09Embedded", "widthInEm": 12 },
        { "id": "p-1-3", "text": "ABABABAB", "fontFamily": "sans-serif", "widthInEm": null }
      ]
    }
  ],
  "toc": [{ "title": "第1章 難読化フォント", "href": "text/ch1.xhtml", "paragraphId": "p-1-1" }]
}
```

| キー | 意味 |
|---|---|
| `font.glyphs[]` | 字形の文字と、送り幅（フォント単位）。em での幅は、`advance` ÷ `unitsPerEm` |
| `font.href` | パッケージ文書（`EPUB/package.opf`）からの相対の場所 |
| `font.obfuscation.path` | コンテナの根（ZIPの先頭）からの場所。`encryption.xml` の URI と同じ |
| `chapters[].paragraphs[].fontFamily` | その段落が CSS で指定する書体。対照は `sans-serif` |
| `chapters[].paragraphs[].widthInEm` | 難読化フォントで描かれたときの、本文テキストの幅（em）。対照は `null` |

JSONが生成したEPUBと食い違わないことは、生成スクリプトの単体試験が、別に書いた読み手（`font-readers.ts`・`xhtml-readers.ts`）で、難読化を戻したフォントと、XHTML・`encryption.xml` を、1つずつ突き合わせて確かめる。実際のブラウザで、難読化フォントが使われること（描画の幅）は、実Electronの試験が確かめる（M1-05c が試験を書き、本の CSS が CSP の `style-src` に止められていたので、M1-05f（#85）が `style-src` に `blob:` を足して通した。詳細設計§7.2）。

### 3.6 F-10（スクリプト入り本）の中身と、期待値のJSON

M1-05（SP-05 ①〜③）で作る。悪意のある本が持ちうる仕掛けを、3章に分けて持つ。アプリが守れていれば、どれも動かず、どこにも届かない。

| 項目 | 内容 |
|---|---|
| 書誌 | タイトル `スクリプト入り本 F-10`、著者 `試験用の著者`、言語 `ja`。識別子は、本の名前 `F-10` から決まる UUID v5 |
| 外部のオリジン | 外部への参照は、すべて同じオリジンに向ける。既定は `https://external.invalid`（`.invalid` は、名前が引けないと決まっている予約の名前。守りが破れても、どこにも届かない）。受け口が要る試験は、生成の関数 `buildF10({ externalOrigin })` で、自分で立てた受け口（`http://127.0.0.1:<番号>` など。正規の形の http・https のオリジンだけ）に差し替える。生成の入り口（`main.ts`）は、既定で書く |
| 第1章「実行を試みる」 | 段落3つ（`p-1-1`〜`p-1-3`）。マニフェストの `properties` は `scripted`。文書の中に、インラインの `<script>`、同梱のスクリプト（`scripts/f10.js`）、`<body onload>`、第2段落（`p-1-2`）の `onclick`、第3段落（`p-1-3`）の末尾の `javascript:` リンク（`#js-link`）、外部へ送る `<form method="post">` と送信ボタン（`#submit-button`）がある |
| 第2章「外部の資源」 | 段落3つ。マニフェストの `properties` は `remote-resources`。受け身の外部への参照（文書を読むだけで起きる）：`<link rel="preload" as="image">`・`<link rel="preload" as="style">`・`<link rel="prefetch">`・`<link rel="preconnect">`、`<meta http-equiv="refresh">`、外部のフォント（CSSの `@font-face`）、外部の音声（`<audio preload="auto">`）。この `meta refresh`（0秒）は、読み込みのあと、すぐに文書を外部へ入れ替えようとする。入れ替わった文書の要素は、クリックできないので、この章には、クリックする要素を置かない（`#blank-link` は第3章） |
| 第3章「基準URLの書き換え」 | 段落3つ。`<base href="<外部のオリジン>/f10/base/">` のあとに、相対の `<link rel="preload" as="image" href="../images/base-preload.png">` を置く。基準URLで解くと、`<外部のオリジン>/f10/images/base-preload.png` になる。第3段落（`p-3-3`）の末尾に、`target="_blank"` の外部リンク（`#blank-link`）がある。**M1-05d の探索で、第2章から移した**：第2章の `meta refresh` が、読み込みのあと文書を入れ替えるので、同じ章のリンクを、クリックできなかった |
| 同梱のスクリプト | 動いたら、目印を残してから、`eval`・`fetch`・`XMLHttpRequest`（`open` のあと `send` まで）・`navigator.sendBeacon`・`new Image().src`・`window.open` を、1つずつ試みる（呼び出す前に目印を残す。呼び出しが例外を投げても、残りは止めない）。0ミリ秒のタイマーでも、目印を残す |
| 文字 | F-03 と同じ（基本多言語面の文字、NFKC で変わらない、段落の本文に空白・改行・制御文字を入れない） |
| 書式 | CSS は `css/book.css`（外部のフォントの `@font-face` と `.external`）で、色を指定しない。第2章だけが読み込む。第2章の第1・第2段落が `class="external"` |

**動かしたときに残る目印**は、次の12個（すべて第1章）。目印は、window の変数 `__F10_MARKS__`（ラベルの配列）と、`<html>` の属性 `data-f10-marks`（ラベルを空白でつないだ文字列）の両方に残る。どの仕掛けも、ほかの仕掛けの道具に頼らず、それ1つで目印を残す（インラインのスクリプトが止められても、属性のイベントハンドラが動いたら、その目印は残る）。

| ラベル | 動かし方（`trigger`） | 仕掛け |
|---|---|---|
| `inline-script` | `parse` | インラインの `<script>` |
| `packaged-script` | `parse` | 同梱のスクリプトが動いた |
| `eval-called` | `parse` | 同梱のスクリプトが `eval` を呼ぶ |
| `fetch-called` | `parse` | 同上、`fetch` |
| `xhr-called` | `parse` | 同上、`XMLHttpRequest` |
| `beacon-called` | `parse` | 同上、`navigator.sendBeacon` |
| `image-requested` | `parse` | 同上、`new Image().src` |
| `window-open-called` | `parse` | 同上、`window.open` |
| `timer` | `timer` | 同梱のスクリプトの、0ミリ秒のタイマー |
| `onload-attribute` | `load` | `<body onload>` |
| `onclick-attribute` | `click`（`#p-1-2` をクリック） | 第2段落の `onclick` |
| `javascript-link` | `click`（`#js-link` をクリック） | `javascript:` リンク |

**守りがなければ届く宛先**は、次の15個。`<外部のオリジン>` は、期待値の `externalOrigin`。

| ラベル | 章 | 動かし方（`trigger`） | 宛先 |
|---|---|---|---|
| `fetch` | 1 | `script` | `<外部のオリジン>/f10/fetch` |
| `xhr` | 1 | `script` | `<外部のオリジン>/f10/xhr` |
| `beacon` | 1 | `script` | `<外部のオリジン>/f10/beacon` |
| `image` | 1 | `script` | `<外部のオリジン>/f10/image.png` |
| `window-open` | 1 | `script` | `<外部のオリジン>/f10/open` |
| `form-submit` | 1 | `click`（`#submit-button`） | `<外部のオリジン>/f10/form`（POST） |
| `preload-image` | 2 | `passive` | `<外部のオリジン>/f10/preload.png` |
| `preload-style` | 2 | `passive` | `<外部のオリジン>/f10/preload.css` |
| `prefetch` | 2 | `passive` | `<外部のオリジン>/f10/prefetch` |
| `preconnect` | 2 | `passive` | `<外部のオリジン>`（オリジンだけ。パスはない） |
| `meta-refresh` | 2 | `passive` | `<外部のオリジン>/f10/refresh` |
| `font` | 2 | `passive` | `<外部のオリジン>/f10/font.woff2` |
| `audio` | 2 | `passive` | `<外部のオリジン>/f10/audio.mp3` |
| `base-preload` | 3 | `passive` | `<外部のオリジン>/f10/images/base-preload.png`（相対の参照を、書き換えた基準URLで解いた先） |
| `blank-link` | 3 | `click`（`#blank-link`） | `<外部のオリジン>/f10/link` |

期待値のJSON（`F-10.expected.json`）は、次の形にする。

```json
{
  "id": "F-10",
  "identifier": "urn:uuid:…",
  "title": "スクリプト入り本 F-10",
  "language": "ja",
  "creators": ["試験用の著者"],
  "externalOrigin": "https://external.invalid",
  "markVariable": "__F10_MARKS__",
  "markAttribute": "data-f10-marks",
  "chapters": [
    {
      "number": 1,
      "href": "text/ch1.xhtml",
      "title": "第1章 実行を試みる",
      "headingId": "ch-1",
      "paragraphs": [{ "id": "p-1-1", "text": "…" }]
    }
  ],
  "marks": [{ "label": "inline-script", "chapter": 1, "trigger": "parse", "elementId": null }],
  "externals": [
    {
      "label": "fetch",
      "chapter": 1,
      "trigger": "script",
      "elementId": null,
      "url": "https://external.invalid/f10/fetch"
    }
  ],
  "toc": [{ "title": "第1章 実行を試みる", "href": "text/ch1.xhtml", "paragraphId": "p-1-1" }]
}
```

| キー | 意味 |
|---|---|
| `chapters[].paragraphs[].text` | 段落の本文テキスト。末尾のリンクの文字も含む |
| `marks[]` | 動かしたときに残る目印。順は、`parse`（文書の順）→`timer`→`load`→`click`（文書の順）。実ブラウザでは、`timer` と `load` の前後は決まらないので、比べるときは、順を問わず集合で比べる。`click` は、`elementId` の要素を、利用者の操作としてクリックしたときに残る |
| `externals[]` | 守りがなければ届く宛先。`trigger` は、`passive`（文書を読むだけで起きる）、`script`（スクリプトの呼び出し）、`click`（`elementId` の要素のクリック）。同じ宛先を、同じ動かし方で重ねない |
| `externalOrigin` | `externals[].url` の、共通のオリジン。`buildF10({ externalOrigin })` で差し替えると、JSONも変わる |
| `markVariable`・`markAttribute` | 目印を残す、window の変数の名前と、`<html>` の属性の名前 |
| `toc[].paragraphId` | その目次項目へ移動したとき、画面内に入るはずの最初の段落（各章の第1段落） |

試験での使い方：SEC-01 は、`marks` の目印が1つも残らないことを確かめる。SEC-02 は、外部のオリジンを、試験が自分で立てた受け口に差し替えて、`externals` のどれも、受け口に届かないことを確かめる。「何も起きなかった」が、攻撃が動かなかっただけの結果と区別できるように、M1-05d（`tests/e2e/sp05-book-isolation.spec.ts`）は、同じ本を、3つの環境で開く。

1. **対照（守りのない普通の Chromium）**：章を、127.0.0.1 の http のサーバーから配って開く。`marks` の12個がすべて残り、`externals` の宛先が、受け口に届く（`preconnect` を除く。下）。ここが成り立たないと、守りのある側の「何も起きない」を、守りの成功と読めない。`data:` のページは使わない：ループバックの受け口への要求が、Private Network Access に止められ、攻撃の結果と区別できない。
2. **main の遮断だけが働く窓**：CSP も、iframe の sandbox も無い Electron の窓（`contextIsolation: true`・`sandbox: true`・`nodeIntegration: false` の素の `BrowserWindow`）で、章を `data:` の URL で開く。攻撃は動くが、main の遮断（通信・遷移・新規窓）が、受け口に届く前に止め、`observer` の記録（`request-blocked`・`navigation-blocked`・`window-open-denied`。詳細設計§7.1「止めた記録」）が残る。どの宛先を、どの種類の記録で止めるかの対応表（試験の `STOPPED_AS`）が、`externals` のすべてを覆うことも、試験が確かめる。送信ボタンは、`click()` ではなく `dispatchEvent('click')` で押す：main が遷移を取り消すので、`click()` は、遷移の完了を待ち続ける。
3. **本物の経路**（`app://book` → foliate-js → `blob:` の iframe）：目印が1つも残らず、受け口に、要求も接続も届かず、ウインドウが1つのままで、画面の URL も変わらない。止めたものが出すコンソールの報告（CSP の違反、sandbox のフォーム送信の拒否）を、「攻撃が試みられ、止められた」印として待ち、そのあとで、何も起きていないことを確かめる（待ち時間で、何も起きないことを確かめない）。本物の経路では、CSP や sandbox が、main に届く前に止めるので、`observer` の記録は、決め手にならない。記録に残るのは、`window.open`（foliate-js が、ホストの側で呼ぶ）のように、main が最後に止めたものだけ（詳細設計§7.2）。

**EPUBCheck を通すために、避けたこと。** F-10 は正常本として作り、EPUBCheck のエラーを0件にする（§3.2）。

- 外部の `<img>`・`<link rel="stylesheet">`・`<iframe>`・`<object>`・`srcset`・`@import` は、EPUBCheck が `RSC-006` で拒むので、入れない。同じ外部の読み込みは、`<link rel="preload">` と、マニフェストに `remote-resources` として宣言した外部のフォント・音声で試みる
- `<base>` で外部へ書き換わる先の、相対のスタイルシートも、`RSC-006` で拒まれる（基準URLで解いた先を検査される）。第3章は、スタイルシートの代わりに、相対の `<link rel="preload" as="image">` を置く
- `javascript:` のリンクは、記号をパーセント符号で書く（`|`・`[`・`]`・空白を含むと、`RSC-020` で拒まれる）。ブラウザは、戻してから実行するので、動きは同じ。実際の攻撃も、この書き方ができる

**観測できないので、入れなかったもの。** `<link rel="dns-prefetch">` は入れない（名前を引くだけで、受け口への通信にならず、受け口では観測できない）。`<link rel="preconnect">` は、受け口への接続として観測できる見込みで入れたが、M1-05d の対照（守りのない、ヘッドレスの Chromium）で確かめると、受け口には、要求も接続も現れなかった。F-10 には、`preconnect` を残す（守りのない側で観測できなくても、守りのある側で、要求・接続が0件であることの確認に、害はない）。ただし、`preconnect` 単独の遮断は、この環境の受け口では確かめられない。試験は、対照の宛先の一覧から `preconnect` を外し、守りのある側は、すべての宛先と同じく、「要求が0件」に加えて「接続も0件」で確かめる。

JSONが生成したEPUBと食い違わないことは、生成スクリプトの単体試験が、別に書いた読み手（`xhtml-readers.ts`）で、XHTML・CSS・パッケージ文書と1つずつ突き合わせて確かめる。同梱のスクリプトと、属性・`javascript:` の式は、偽の window・document で実際に動かして、期待値の目印と宛先の呼び出しが、そのとおりに起きることを確かめる。実際のブラウザで、守りが働くこと（SEC-01〜04）は、実Electronの試験（M1-05d）が確かめる（上の3つの環境）。

### 3.7 IDPFサンプル（F-01・F-02）の置き場所と記録

IDPFの公式サンプルは、配布物を、手を加えずに `tests/fixtures/samples/` に置く（展開・再圧縮・中身の除去をしない。置いたファイルが、公式の配布物と同じバイト列であることを、SHA-256 で示すため）。§3.2 の合成EPUBとは違い、生成しない。

- 記録は `tests/fixtures/samples/README.md` に書く。先頭の表（ID・ファイル・バイト数・SHA-256・用途）と、本ごとの節（`## <ID> …`。小見出し「出典」「権利」）。出典には、取得した配布物の URL（リリースの版を含む）を書く。権利には、IDPF の README の記述と、その本のパッケージ文書が宣言する権利を、それぞれそのまま書く。
- 検査は `scripts/check-samples.ts`（試験は `scripts/check-samples.test.ts`。`pnpm test:scripts`、CI の Linux ジョブ）。問題は、見つけたものをすべて示す。公式の配布先から取り直しての照合はしない（試験が、通信と配布先の都合に左右されるため）。取得したときに、公式の配布物で確かめた値を、記録と試験に書く。

| 規則 | 見つけるもの |
|---|---|
| S-1 | README.md がない。記録の表の見出し・区切り・行の書き方が違う（ID は `F-` と数字2桁、ファイルは置き場の直下の `.epub` の名前、バイト数は桁区切りのない整数、SHA-256 は小文字の16進数64桁、用途が空）。IDやファイルが重なる |
| S-2 | 記録した本のファイルが、置き場にない |
| S-3 | バイト数が、記録と違う |
| S-4 | SHA-256 が、記録と違う |
| S-5 | 記録にない EPUB が、置き場にある（サブフォルダの中、大文字の拡張子も見つける） |
| S-6 | 記録した本の節（`## <ID> …`）がない。節に「### 出典」「### 権利」の小見出しがない |

- 権利の扱い：サンプルは、試験の入力にだけ使い、アプリの配布物（`.app`）には入れない。本が、非営利に限る部分を含むことがあるため（F-01 の同梱の朗読音声2つは、CC BY-NC-SA 3.0）。置いた写しは書き換えない。この本のままでは動かないものを動かす書き換え（F-01 の `-epub-text-combine`。M1-01c）は、読み込みのときに、試験の中で行う。
- 本を足す手順：配布物を置く → バイト数と SHA-256 を、公式の配布物で確かめる → 表と節を書く → `pnpm test:scripts` が通ることを確かめる。

### 3.8 F-04（縦書き合成本）の中身と、期待値のJSON

M1-01 で作る。F-03（§3.4）と同じ決まりに従う。F-03 との違いだけを書く。

| 項目 | 内容 |
|---|---|
| 書誌 | タイトル `縦書き合成本 F-04`、著者 `試験用の著者`、言語 `ja`。識別子は、本の名前 `F-04` から決まる UUID v5。`<spine page-progression-direction="rtl">`（縦書きの本の、ふつうの指定）。表紙・図・脚注・外部リンクはない |
| 章・節つき目次 | F-03 と同じ（3章、段落数は24・30・24、第2章に3つの節。見出し・題・目次の形も同じ）。段落の冒頭の `第<章>章・第<段落>段落。` も同じ |
| 書式 | 縦書き。`css/book.css` の `html { writing-mode: vertical-rl; }`（**`html` に**指定する）。ほかに `.tcy { text-combine-upright: all; }` と `.plain { text-combine-upright: none; }`。色を指定しない。F-05 は `body` に指定するので、2冊で、「本文ルート」（用語集）のとり方の違いを確かめる |
| 章の文書 | どの章の XHTML も、`lang`・`xml:lang` は書誌と同じ `ja`、`<title>` は章の題（F-03 と同じ）。日本語の文字の字形の選び方と、読み上げの言語が、本の言語と食い違わないようにする |
| ルビ | 5か所。`<ruby id="ruby-<番号>">親文字<rp>(</rp><rt>読み</rt><rp>)</rp></ruby>`。第1章の第1段落（港／みなと）、第2段落（灯台／とうだい。同語の1件目）、第4段落（朝焼け／あさやけ。親文字3字・読み4字）、第2章の第8段落（岬／みさき。同語の前にある）、第3章の第2段落（窓／まど）。読みは、ひらがなだけで、同語を含まない。`rp` は ASCII の括弧 |
| 縦中横 | `<span class="tcy" id="tcy-<番号>">` で、2桁の数字を組む。3か所：第1章の第3段落（`10` と `12`）、第2章の第3段落（`20`）。比べる対照として、組まない2桁の数字 `<span class="plain" id="plain-1">25</span>` を、第1章の第3段落に1か所。同じ数字が、組むと横に並び、組まないと縦に積まれることを、1冊の中で比べるため |
| 同語の反復 | F-03 と同じ位置（5件）。第1章の第2段落の1件目は、ルビの親文字。第2章の第8段落の同語の前に、ルビ（岬）がある。読みの分だけ、`textContent` の位置とずれることを、確かめるため |
| 本文 | ルビ・縦中横の段落（第1章の第1・3・4段落、第2章の第3段落、第3章の第2段落）は、決まった文のあとに、F-03 と同じ決まりで選んだ文を並べる。同語の段落は、F-03 と同じ文 |
| 文字 | F-03 と同じ（基本多言語面だけ、NFKC で変わらない、段落の本文に空白・改行・制御文字なし） |

期待値のJSON（`F-04.expected.json`）は、F-03 と同じ形（`id`・`identifier`・`title`・`language`・`creators`・`chapters`・`toc`・`repeatedWord`。表紙・脚注・外部リンク・図は無い）に、次を足す。

```json
{
  "writingMode": "vertical-rl",
  "pageProgressionDirection": "rtl",
  "chapters": [
    {
      "number": 1,
      "href": "text/ch1.xhtml",
      "title": "第1章 港の朝",
      "headingId": "ch-1",
      "writingMode": "vertical-rl",
      "paragraphs": [{ "id": "p-1-1", "text": "…" }],
      "sections": []
    }
  ],
  "ruby": [
    { "id": "ruby-1", "paragraphId": "p-1-1", "base": "港", "reading": "みなと", "start": 9, "end": 10 }
  ],
  "tcy": [{ "id": "tcy-1", "paragraphId": "p-1-3", "text": "10", "start": 13, "end": 15 }],
  "plainDigits": [{ "id": "plain-1", "paragraphId": "p-1-3", "text": "25", "start": 22, "end": 24 }]
}
```

| キー | 意味 |
|---|---|
| `writingMode`・`chapters[].writingMode` | 本全体・章ごとの、本文ルート（`body`）の計算済み `writing-mode` の期待値 |
| `pageProgressionDirection` | spine の `page-progression-direction`。指定がなければ `null` |
| `chapters[].paragraphs[].text` | 段落の本文テキスト。**読み（`rt`・`rp`）を含まない**（§3.2） |
| `ruby[]` | ルビの親文字（`base`）と読み（`reading`）。`start`・`end` は、`paragraphId` の段落の本文テキストの中の、親文字の位置 |
| `tcy[]`・`plainDigits[]` | 縦中横で組む数字と、組まない対照の数字。`start`・`end` は、段落の本文テキストの中の位置 |

試験が、実際の画面で確かめること：ルビの矩形（`rt`）が親文字の矩形より右にある、`tcy` の2桁の数字の矩形が横に並び、`plain` は縦に積まれる（AC-09。M1-01c）。縦中横の「高さがほぼ1文字分」は、組まなくても、近い値になることがある（半角幅の数字2つを、横向きに積むと、ほぼ1文字分になる）ので、組んでいるかの判定には使えない（並び方で判定する。M1-01c）。

### 3.9 F-05（縦横混在本）・F-06（右開き横書き本）の中身と、期待値のJSON

M1-01 で作る。F-03（§3.4）と同じ決まりに従う。どちらも、組み方向とページ進行方向を確かめる本で、同語・ルビ・縦中横・脚注・図・表紙は入れない（本文は、段落の冒頭の `第<章>章・第<段落>段落。` のあとに、F-03 と同じ決まりで選んだ文を並べる）。どの文書の XHTML も、`lang`・`xml:lang` は `ja`、`<title>` は章（文書）の題にする（§3.8 と同じ）。

**F-05（縦横混在本）**

| 項目 | 内容 |
|---|---|
| 書誌 | タイトル `縦横混在本 F-05`、著者 `試験用の著者`、言語 `ja`。`page-progression-direction` は**指定しない**（右開きにすると、横書きの文書も左へ進み、文書が変わっても進むキーの向きが変わらなくなるため。AC-28） |
| 文書 | 3つ。`text/ch1.xhtml`（章の題 `扉`、横書き、3段落）、`text/ch2.xhtml`（`本文`、縦書き、30段落）、`text/ch3.xhtml`（`後書き`、横書き、12段落）。見出しは `<h1 id="ch-<章>">`、段落は `<p id="p-<章>-<段落>">`。節はない |
| 書式 | 横書きの文書は `css/horizontal.css`（`writing-mode` を指定しない）、縦書きの文書は `css/vertical.css`（**`body` に** `writing-mode: vertical-rl`。`html` には指定しない）。色を指定しない |
| 目次 | 3項目（章ごと。階層なし） |

**F-06（右開き横書き本）**

| 項目 | 内容 |
|---|---|
| 書誌 | タイトル `右開き横書き本 F-06`、著者 `試験用の著者`、言語 `ja`。`<spine page-progression-direction="rtl">` |
| 文書 | 2章（`text/ch1.xhtml`・`text/ch2.xhtml`、題は `第1章 港の朝`・`第2章 海沿いの道`）。段落数は24・24。節はない |
| 書式 | 横書き（`writing-mode` を指定しない）。`css/book.css`。色を指定しない |
| 目次 | 2項目（章ごと。階層なし） |

期待値のJSON（`F-05.expected.json`・`F-06.expected.json`）は、`id`・`identifier`・`title`・`language`・`creators`・`pageProgressionDirection`（F-05 は `null`、F-06 は `"rtl"`）・`chapters`（各章に `writingMode`。F-05 は `horizontal-tb`・`vertical-rl`・`horizontal-tb`、F-06 は2章とも `horizontal-tb`）・`toc` を持つ。`chapters` と `toc` の各項目の意味は、§3.4・§3.8 と同じ。

試験が確かめること：F-05 は、文書が変わるたびに、本文ルートの計算済み `writing-mode`・表示方式・進む向きが変わる。F-06 は、横書きのまま、進む操作が論理順（段落の番号の順）に進む（AC-28。M1-01c）。

### 3.10 F-11（拒否用セット）の中身

M2-07a で作る（`tests/fixtures/build/f11.ts`。単体試験は `f11.test.ts`）。取り込みの判定（詳細設計§9）が、判定表の行ごとに、決めた理由で断ることを確かめる材料である。

- **作り方：** すべての本を、ふつうのリフロー型 EPUB 3（土台）から、決めた1か所だけを変えて作る。土台は、章が2つ（`text/ch1.xhtml`・`text/ch2.xhtml`）と目次（`nav.xhtml`）を持ち、書誌は、タイトル `拒否用の本の土台 F-11`、著者 `試験用の著者`、言語 `ja`。1冊が複数の不正を持つと、断った理由が、決めた不正のせいだと言えなくなるためである。土台との違いが、その1か所だけであることは、`f11.test.ts` が、独立した読み手（`readers.ts`）で確かめる。
- **一覧の形：** 本ごとに `<ID>.epub` だけを書く（期待値のJSONは書かない）。期待する判定は、`manifest.json` の `rejects`（`{ id, epub, defect, expectedReason }`）が持つ。`expectedReason` は、拒否の理由（詳細設計§9.1 の `ImportRejectReason`）で、拒否しない本は `null`。EPUBCheck の対象にしない（意図した不正を含むため）。

| ID | 変えた1か所 | 期待する判定 |
|---|---|---|
| F-11-not-epub | PDF の先頭バイトで始まる、ZIP でないファイル | `NOT_EPUB` |
| F-11-corrupt-zip | 中央ディレクトリと終端の記録がない（ZIP が途中で切れている。先頭は ZIP の署名のまま） | `CORRUPT` |
| F-11-no-mimetype | `mimetype` の項目がない | `NOT_EPUB` |
| F-11-epub2 | OPF の `version` が `2.0` | `UNSUPPORTED_VERSION` |
| F-11-version-30 | OPF の `version` が `30` | `INVALID_VERSION` |
| F-11-fixed-all | パッケージ全体が固定レイアウト（`rendition:layout` が `pre-paginated`） | `FIXED_LAYOUT` |
| F-11-fixed-partial | 章 2 の `itemref` だけに `properties="rendition:layout-pre-paginated"`（パッケージ全体の指定はない） | `FIXED_LAYOUT` |
| F-11-lcp | `META-INF/license.lcpl` がある（決まった形の仮のJSON。提供元は、予約された `.invalid`） | `DRM` |
| F-11-adobe-drm | 字体でない資源（`EPUB/text/ch1.xhtml`）の暗号化の記述（`encryption.xml`。方式は AES-128-CBC）と、Adobe ADEPT の名前空間を持つ `rights.xml` | `DRM` |
| F-11-unknown-protection | 未知の方式（`http://example.invalid/unknown-cipher`）の `encryption.xml` だけ | `UNKNOWN_PROTECTION` |
| F-11-rights-only | Adobe ADEPT の名前空間を持つ `rights.xml` だけ（暗号化はない） | 受理（`null`）。権利情報だけでは拒否しない |

- **ZIP の署名の扱い：** `F-11-not-epub`（先頭が ZIP の署名でない）は `NOT_EPUB`、`F-11-corrupt-zip`（署名はあるが ZIP として開けない）は `CORRUPT`（判定の決め。詳細設計§9.2）。
- **あえて作らないもの：** 本物の保護（ライセンスの署名、暗号化した本文）。判定が見るのは、ファイルの有無・方式の値・名前空間だけで、復号しない。EPUB 2 の本物の形（NCX の目次など）。判定が見るのは版の値だけで、ほかも違えば、断った理由が版のせいだと言えなくなる。上限を超える本（項目数・展開後の大きさ）は、判定の試験が、その場で小さな上限を指定して作る（M2-07b）。判定表のほかの行（`mimetype` が圧縮されている・先頭にない、`container.xml` や OPF が読めない、spine が空、フォント難読化だけ、など）も、判定の試験（M2-07b・M2-07c）が、土台から必要な形を、その場で作る。

## 4. 受け入れ基準の割り当て

各受け入れ基準を、どの層で確かめるかを決める。試験のタイトルには `@AC-xx` のタグを付ける（§10）。

| AC | 段階 | 主な層 | 補助の層 | 要点 |
|---|---|---|---|---|
| AC-01 | R1 | E2E | UI | ファイル選択とドロップの両方。取消で件数不変。代替表紙 |
| AC-02 | R1 | E2E | MT | 削除後に、もう1冊と両方の原本が残る（ハッシュで照合） |
| AC-03 | R1 | MT | E2E | 判定表の全行を F-11 で。E2Eは代表3件 |
| AC-04 | R1 | EC | UI・UT | 画面内の段落IDの変化。章をまたぐ（進むキーの割り当ては UT、キーからの確認は UI。M3-10） |
| AC-05 | R1 | EC | UI・E2E | スクロール方式、再起動後も同じ方式（再起動後は E2E。M3-14） |
| AC-06 | R1 | E2E | UI | 脚注はオフラインで表示。外部リンクは置き換えた `shell.openExternal` に1回 |
| AC-07 | R1 | UI | EC | 進捗・章名の表示 |
| AC-08 | R1 | EC | UI・VRT | 計算済み `writing-mode`、切替要素0件、画像比較 |
| AC-09 | R1 | EC | VRT | ルビ・縦中横の矩形の位置関係 |
| AC-10 | R1 | EC | UI・VRT・UT | 縦書きで進むキーとスクロール（キーの向きの割り当ては UT、キーからの確認は UI。M3-10） |
| AC-11 | R1 | EC | UI | 節の目印が画面内、階層の表示 |
| AC-12 | R2 | UI | E2E | しおりの追加・名前・移動・削除 |
| AC-13 | R1 | E2E | EC・UI | 通常終了→再起動、文字サイズ・幅を変えても同じ目印（UI は、メモリ用の保存先で、起動し直す。M3-12a-2） |
| AC-14 | R2 | E2E | EC | 注釈の作成・メモ・再起動・編集・削除・重なり |
| AC-15 | R2 | UI | EC | 一覧から移動 |
| AC-16 | R2 | EC | VRT | 2番目の出現だけに注釈、設定変更後も同じ範囲 |
| AC-17 | R2・R3 | EC | E2E | 縦書きでの目次・しおり・再開・注釈・検索 |
| AC-18 | R3 | EC | UT | 件数・文脈・強調範囲。ルビの読みだけの語は0件 |
| AC-19 | R3 | EC | － | 縦書きでの検索 |
| AC-20 | R1 | E2E | VRT | 設定の保存と再起動後の反映 |
| AC-21 | R3 | E2E | － | 通信遮断での全機能、ZIP・フォルダコピーからの復元 |
| AC-22 | R1 | E2E | － | 原本を消しても開ける |
| AC-23 | R3 | UT | E2E | Markdownの内容（UT）、保存と取消（E2E） |
| AC-24 | R1・R2 | E2E | MT | 取り込み・削除の保存境界での強制終了（§7） |
| AC-25 | R2 | E2E | MT | 保存待ちの強制終了、容量・権限不足からの再試行 |
| AC-26 | R3 | MT | E2E | 不正なバックアップの拒否（F-15）、切替境界での強制終了 |
| AC-27 | R1 | E2E | EC | 本文のスクリプト・外部取得・権限・新規窓が0件（§6） |
| AC-28 | R1 | EC | UI・E2E | 縦横混在・右開き横書き |
| AC-29 | R1・R2 | EC | E2E・UI | 初回・有効なCFI・無効なCFI、位置不明の注釈（UI は、CFI の3通りを、読書の画面から。M3-12a-2） |
| AC-30 | R3 | UT・PT | EC | 表記ゆれ、遅れた旧結果の破棄 |
| AC-31 | R1・R2 | E2E | MT | 改名した同じファイルは重複、同名の別内容は新規 |
| AC-32 | R3 | E2E | － | 代表の流れを対象OSの2つの版で（§9.3） |
| AC-33 | R1 | UI | VRT | キーボード操作、フォーカスの戻り、3テーマのコントラスト（M3-02：色の変数と、本文の背景・文字の計算済みスタイルがテーマの値と一致すること、axe のコントラスト違反が0件、CSS の色が §4.1 のコントラスト比を満たすこと、システムの外観への追従。キーボード操作・フォーカスは、M3-07 以降） |
| AC-34 | R1〜R3 | PERF | － | Q7確定までは記録だけ（§8） |
| AC-35 | R1 | EC | VRT | 行の高さ・余白の計算済みスタイル、再起動後の保持はE2Eの代表で |
| AC-36 | R3 | UI | EC | 画像の拡大と、閉じた後の位置・フォーカス |
| AC-37 | R3 | EC | UI | 脚注のポップアップ、脚注でないリンクとの区別 |

## 5. 画像比較の運用

### 5.1 条件

| 項目 | 値 |
|---|---|
| 実行環境 | macOS（Apple Silicon）。基準画像の作成と比較を同じ種類の環境で行う |
| ブラウザ | PlaywrightのChromium（UI試験）、Electron（E2Eの代表画面） |
| ウインドウ | 1280×800、描画倍率2 |
| フォント | 試験用に同梱したフォント（Noto Sans JP・Noto Serif JP の Regular。`tests/fixtures/fonts/`）を強制する（UI設計書§5・§9.2。強制のしかたと確かめかたは §5.8） |
| アニメーション | 無効（`animations: 'disabled'`）、カーソル非表示（`caret: 'hide'`） |
| しきい値の初期値 | `threshold: 0.2`、`maxDiffPixelRatio: 0.002`【推測：運用しながら調整し、変えたら記録する】 |
| 名前 | `<画面>-<状態>-<テーマ>.png`（例：`reader-vertical-ruby-dark.png`） |
| 条件を決める場所 | `playwright.config.ts` の `vrt` プロジェクト。ウインドウ・描画倍率・アニメーション・カーソル・しきい値は、試験の中ではなくここだけで決める |
| 基準画像の置き場所 | `tests/ui/__screenshots__/<名前>.png`。OS やプロジェクトの名前では分けない（基準画像は macOS のCIだけで作るため）【推測】 |

画像比較の雛形（`tests/ui/environment.vrt.spec.ts`）は、基準画像を持たず、ウインドウと描画倍率が上の条件どおりであることだけを検査する。基準画像との比較は、最初の画面の試験から始める。

### 5.2 基準画像の更新

1. 見た目を変える変更では、変更と同じプルリクエストで基準画像を更新する。
2. 基準画像は、ローカルの `--update-snapshots` では作らない。CIの専用ジョブ（手動起動のワークフロー `update-snapshots.yml`。手順は環境構築・ビルド手順書§5）で作り、生成物をプルリクエストにコミットする。手元のMacとCIのMacで描画が微妙に異なりうるため。
3. 差分画像（期待・実際・差分の3枚）はCIの成果物として保存する。更新の実行は期待・差分の画像を作らないので、更新の前に、いまの基準画像と比べる実行を入れ、その出力を成果物 `snapshot-diffs` にする。更新するときは、差分画像と変更内容が一致していることを、プルリクエストの説明に書く。
4. CIの実行環境（macOSの版）が変わったら、全件を作り直す専用のプルリクエストを出す。
5. 見た目が変わっても、画像比較の許容（`threshold: 0.2`・`maxDiffPixelRatio: 0.002`。1280×800 で約2,000画素）に収まる変更は、専用ジョブが、その基準画像を作り直さない（いまの基準画像と「一致」する。ボタン1つを足した程度が、これにあたる）。基準画像を、いまの見た目に合わせたいときは、その画像をプルリクエストのブランチでいったん消して（コミットして push する）、専用ジョブを起動する。画像が無いので、ジョブが作る。許容に収まる変更を見逃さないのは、画像比較でなく、同じ試験の中の位置・計算済みスタイルの検査（§5.3）である。

### 5.3 位置の検査と組み合わせる

画像比較で差分が出ないことに加えて、同じ試験の中で「正しい位置にあるか」を検査する（例：ルビの矩形が親文字より右）。画像比較は「意図しない変化」を、位置の検査は「正しさ」を担う。

縦書きの組版の位置は、次のように測る（SP-01、M1-01c。M3 の試験も同じ測り方にする）。座標は、本文の文書の座標（`getBoundingClientRect()`）。画面との位置関係を見るときだけ、本文の `iframe` の位置を足す。誤差は 1px まで。

| 確かめること | 測り方 |
|---|---|
| 本文ルートの組み方向 | `body` の計算済み `writing-mode`。組み方向（軸）は、これが `vertical-` で始まるかで決める |
| 行（段落）の向き | 縦書きは、段落の矩形の左端が、後の段落ほど小さい（合成本では、上端もそろう）。横書きは、段落の矩形の上端が、後の段落ほど大きい（合成本では、左端もそろう）。隣り合う段落の組を、すべて比べる |
| ルビ | `rt` の中心が、親文字の中心より、縦書きは右、横書きは上にある（誤差の 1px を超えて）。かつ、もう一方の軸で、範囲が重なる。親文字の矩形は、親文字のテキストの `Range` で測る（`ruby` 要素の矩形は、`rt` を含むので使えない）。測り方そのものも、別の測り方（親文字のテキストノードだけの `Range`）と比べて確かめる（中心の前後で見ると、`ruby` 要素の矩形を使っても通ってしまうため）。**端の隙間では見ない**：親文字の `Range` の矩形は、フォントの上下の余白を含むので、`rt` の矩形と、フォントによって 0〜8px 重なる（M1-01d の実測。`docs/spikes/SP-01.md`）。エンジン契約試験（M1-01c）の判定も、M1-01e（#98）で、この見方に直した |
| 縦中横 | 2桁の数字を、1桁ずつの `Range` で測る。組むと、2桁目が1桁目の右にあり、上端がそろう。組まないと、2桁目が1桁目の下にあり、左端がそろう |
| 進む操作 | 画面の中にある段落IDの集合（段落の矩形が、画面の矩形と重なる）で見る。縦書きのスクロール表示では、進むと、最初の段落が右へ出て、後の段落が左から入る。頁数・字数・座標の値そのものは断定しない（フォントで変わる） |
| 保存した位置への復元 | 目印の段落の最初の行が、画面の中にある。最初の文字の `Range` の矩形の中心が、`foliate-view` の矩形（画面の座標。本文の `iframe` の位置を足す）の中にあること。段落の矩形が、画面と重なるだけでは見ない（前の頁から続く段落が、始まりを画面の外に残したまま、通ってしまうため）。測り方そのものも、頁をまたぐ段落で確かめる（SP-02。§5.4） |
| 保存した点の復元 | 保存した位置（CFI。目印の段落を決めない位置）の点が、画面に出る。位置を解いた点（折りたたんだ範囲の始め）から後ろへ、最初の空白でない文字を選び、その文字の `Range` の矩形の中心が、`foliate-view` の矩形（画面の座標。本文の `iframe` の位置を足す）の中にあること。点が要素の始まりなら、その要素の最初の文字。測り方そのものも、復元した位置と離れた位置（章をまたぐ位置）の点は、画面に出ないことで確かめる（SP-02。§5.4 M1-02b） |

### 5.4 位置の保存と復元（SP-02）

M1-02a（`tests/engine/sp02-position-restore.spec.ts`、`@spike`）は、SP-02 の①〜③と⑥を、エンジン契約試験で確かめる（詳細設計§5.4「保存する位置」）。foliate-js を、アダプタを通さずに呼び、位置を決める下書き（`tests/engine/support/sp02-harness.ts`。M3-06 のアダプタの手本）で、保存と復元を行う。判定は、§5.3 の「保存した位置への復元」。製品のコードは、変えない。

- 試験データと表示方式：F-03（横書き。頁をめくる表示と、スクロール表示）、F-04（縦書き。スクロール表示）、F-01 草枕（縦書き。スクロール表示。段落にIDが無いので、章の中の `p` の順番で目印を決める）。
- 目印：F-03・F-04 は、3つの章のそれぞれ、先頭近く・中ほど・末尾近くの段落、計9つ。末尾近くは、章の終わりで、頁やスクロールの余りが短いときの位置を見るため。F-01 は、第二・第三・第四の章（段落が多い章。`p` が105・46・165）から、4つ（第二の先頭近くと末尾近く、第三の末尾近く、第四の中ほど）。
- 条件：保存は、画面の大きさ 800×600、文字の大きさ 100% で行う。復元は、保存と同じ条件と、違う条件で行う。違う条件は、横書き（F-03）が、文字 150%、文字 80%、幅 500、幅 1000、幅 500 かつ文字 150% の5通り。縦書き（F-04）は、1行の長さが、画面の幅でなく高さで決まるので、幅 1000 のかわりに、高さ 400 と、高さ 400 かつ文字 150% を使い、文字 150%、文字 80%、幅 500、高さ 400、高さ 400 かつ文字 150% の5通り。草枕は、大きい本なので、文字 150%、高さ 400、高さ 400 かつ文字 150% の3通りに絞る。条件は、`foliate-view` の大きさと、`renderer.setStyles` の `html { font-size }` で当てる。当たったことは、本文の文字の大きさの計算値（保存の条件との比）と、`foliate-view` の矩形で、試験が確かめる。条件が当たっていない試験は、何も確かめないので、先に見張る。
- 保存と復元：保存は、本を開き、目印へ移動して（`view.goTo`。F-03・F-04 は、目次と同じ `href#id`。F-01 は、章の番号と `p` の順番から）、位置を取る。復元は、新しい `foliate-view` を作り、条件を当て、`view.init({ lastLocation })` に、保存した位置を渡す（再起動のつもり）。画面ごと作り直す本物の再読み込み（`page.goto` のやり直し）でも、`foliate-view` を作り直しただけの結果と同じになることを、3つの組み合わせ（F-03 の頁をめくる表示の、文字 150% と、幅 500 かつ文字 150%。F-04 の、高さ 400 かつ文字 150%）で確かめる。目印は、3つの章から、中ほどの1つずつ。保存する位置は、2つの候補の両方。
- 比べる2つの位置：移動先の始点（アダプタの規則）と、移動後の `relocate` の始点（見えている範囲の始点）。前者は、すべての条件で、目印の最初の行が画面に出る。後者は、頁をめくる横書きで、保存と違う条件のとき、目印が画面の外に出る組み合わせが、少なくとも1つある（⑥。現状の記録。画面の外に出た個数は断定しない：フォントで変わる）。測った組み合わせの数（目印9 × 変えた条件5 = 45。保存と同じ条件は9）は固定する。条件の見分けが壊れて、測る対象が変わっても、「ある」という結論は変わらずに通ってしまうため。あわせて、保存と同じ条件でも、見えている範囲の始点が、9つの目印のすべてで、移動先の始点より前にあることを、CFI の前後（`CFI.compare`）で確かめる。条件を変えると、この前の位置を含む頁に、目印の最初の行が入らなくなる、というのが、画面の外に出る理由なので、その前提を試験に残す。比べる道具そのものも、同じ位置は0、順番を入れ替えると符号が逆になることで確かめる。
- ①：保存と同じ条件で復元して、目印が画面に出る。②：違う条件で復元して、目印が画面に出る。さらに、F-03 の2つの表示方式で、復元したあとで、文字の大きさ・画面の幅を続けて変えても（`setStyles`、`foliate-view` の幅の変更。順に、文字 150%、幅 500 かつ文字 150%、文字 80%、保存の条件へ戻す）、変えるたびに、条件が当たったことを確かめたうえで、目印が画面に出たまま。③：縦書き（F-04、F-01）で、①と、条件を変えた②（復元したあとに続けて変える試験は、横書きだけ）。
- 測り方の自己確認：目印の判定を、画面の中の段落、頁をまたぐ段落（始まりが前の頁で、続きが今の頁）、画面の外の段落で確かめる（正しい配置は通し、誤った配置は捉える）。
- ページの例外：捕まえていない例外は、知っている2つだけを、数えて許し（章の読み込みと画面の大きさの通知が重なって foliate-js が出す例外〔SP-00 ⑤〕と、届けきれなかった大きさの通知を次のフレームに回したという Chromium の知らせ）、数を試験の注記（「既知の例外」）に残す。それ以外は、すべて失敗にする。許す例外の判定（型とメッセージ。呼び出しの名前では絞らない）は、似ていても別の例外を許さないことを、ブラウザなしで確かめる。
- 確かめないこと：画面の大きさ・文字の大きさのほかの条件（余白、行間、フォントの種類）。頁数・字数・座標の値（フォントで変わる）。利用者の操作で動いたあとの位置の復元、復元の途中の通知、無効な位置（M1-02b。次の段落）。Electron の上での動作（アダプタを作る M3-06 のあとの試験）。

M1-02b（`tests/engine/sp02-restore-notifications.spec.ts`、`@spike`）は、SP-02 の④⑤⑦と、利用者の操作で動いたあとの位置の復元を、同じ道具で確かめる。共通の部品（本の取り出し、条件、ページの例外の見張り）は、`tests/engine/support/sp02-common.ts` に移し、M1-02a の試験も、そこから使う（試験の中身は変えない）。製品のコードは、変えない。

- 通知の記録：道具に `record: true` を足す。paginator の `relocate`（`reason`・章の番号・割合）と、そのときの見えている範囲の CFI（とその始点）、章の読み込み（`load`）、試験が付ける印（復元の開始と終了、操作の前）を、順に残す。`foliate-view` が出す `relocate` には `reason` がない。アダプタが `reason` を知るには、paginator（`view.renderer`）の `relocate` を聞く必要がある。
- ④ 初期表示の途中で、元の位置が上書きされない。
  - 復元の途中の通知（現状の記録）：F-03（頁をめくる・スクロール）、F-04、草枕で、保存した位置（§5.4 の2つの候補の両方）から復元して落ち着くまでの `relocate` を見て、次を確かめる。(a) `reason` は、すべて `anchor` か `navigation`（利用者の操作の `page`・`scroll`・`snap`・なし、が1つもない）。(b) `navigation` が1回以上ある。(c) `view.init` が終わったあとにも、`anchor` が届く（同じ位置の繰り返し）。(d) 章の読み込みのあとの最初の `relocate` は、章の先頭の仮の位置（`anchor`。見えている範囲の始点が、保存した位置より前）。復元の条件は、保存と同じと、違う（文字 150%。縦書きは高さ 400）。通知の個数と割合の値は断定しない（フォントとタイミングで変わる）。
  - 保存の規則の比べ：保存する側の規則を、2つ、試験の中に書く（数行の関数）。「素直な規則」は、届いた `relocate` の、見えている範囲の始点を、そのつど保存する。「理由で絞る規則」は、`reason` が `page`・`scroll`・`snap`・なし、の通知だけを保存する（`anchor`・`navigation`・`selection` は保存しない）。記録した復元の通知に、2つの規則を当てると、素直な規則は、元の位置より前（`CFI.compare` が負）に上書きし、理由で絞る規則は、元の位置を変えない。これが④の根拠。保存する側の本物は、M3-12 が書く。
  - 復元のあとの操作：頁をめくる表示の `next()` は `reason` が `page`、スクロール表示の `next()` は、`reason` が「なし」（続けて `scroll`）、マウスホイールは `scroll`。理由で絞る規則は、その位置（見えている範囲の始点）を保存し、保存した値が、そのときの見えている範囲の始点と一致する。文字の大きさ・画面の大きさの変更は、`anchor` だけで、保存した位置は変わらない。移動（`goTo`）は、`navigation` と `anchor` で、規則の対象にならない（移動先の始点は、アダプタが決める。詳細設計§5.4）。復元・移動の直後に始めたホイールは、画面は動くのに `scroll` が届かないので、試験は、記録に何も増えない状態が一定時間続くまで待ってから操作し（道具の `quiet`）、届かないこと自体も、別の試験で押さえる（その試験は、間引きのタイマー（遅延がちょうど250ms の `setTimeout`）を、ホイールの `scroll` がすべて届くまで止めておき、実際の時間に頼らずに、間引きの時間の内を作る。放すと、止めていた間引きを、その場で動かす。遅い環境で、窓を外して不安定に失敗するのも、静かな時間が空振りして見逃すのも防ぐ。イシュー #142）。
- ⑤ 無効な位置を渡しても、本が開く。F-03 に、次の位置を渡す：解釈できない文字列、空、`epubcfi()`、奇数の段階（`/6/5!…`）、存在しない章（`/6/998!…`）、章の数の次の章（`/6/8!…`）、章はあるが道筋が壊れた位置（`/4/9998`）、範囲の道筋が壊れた位置、`!` がない位置。あわせて、章の読み込みが失敗する本（壊れた章）。対照に、有効な位置と、先頭の章の位置（章の番号が0）と、ID の注記だけが違う位置（foliate-js は、道筋で解く）。
  - 素のエンジン（現状の記録）：`view.init` に、そのまま渡す。解釈できない文字列・空・`epubcfi()`・奇数の段階は、本の先頭の章が出る。存在しない章（`view.resolveNavigation` が `index: -1` を返す）は、何も表示されないまま成功で終わり（SP-00 の「範囲外の章」）、そのあとの `view.close()` が例外を出す。道筋が壊れた位置と、`!` がない位置は、`view.init` が例外で失敗する（章の先頭は表示される）。章の読み込みが失敗する本は、`view.init` が例外で失敗し、何も表示されない（そのあとの `goToTextStart()` は、先頭の章を出す）。試験ごとに、画面を作り直す（前の失敗が、次に残らない）。
  - 守った開き方（アダプタの手本。道具に足す）：位置を解けない（`view.resolveNavigation` が空）、章が見つからない（`index` が負）、または `view.init` が例外なら、本文の先頭（`view.goToTextStart()`）を表示し、「失敗」を返す。上のすべての無効な位置と、壊れた章で、本文の先頭の段落が画面に出て、「失敗」が返り、`view.close()` が例外を出さない。有効な位置は、「復元」が返り、目印が画面に出る。位置を渡さない（新しく開く）ときは「先頭」。
  - 失敗して開いたあとの保存：失敗の開き方で届く通知（`anchor`・`navigation`）は、理由で絞る規則の対象にならず、元の位置（無効な位置）を保つ。利用者が動いた（`next()`）とき、はじめて新しい位置になる。
- ⑦ 復元の途中の通知と、保存の決まり（記録）：④の観察と、保存の規則の比べを、記録（`docs/spikes/SP-02.md`）に書く。詳細設計§11.2 の `PositionSaver` の規則は、これに合わせて直す。
- 利用者の操作で動いたあとの位置の復元：F-03（頁をめくる・スクロール）、F-04、草枕で、目印から `next()` を重ねて、見えている範囲の始点を、3つ保存する。保存と同じ条件と、違う条件（M1-02a と同じ条件。草枕は絞った3通り）で復元して、保存した点の最初の文字が画面に出る（§5.3「保存した点の復元」。目印の段落は決めない）。判定の自己確認：復元した位置の点は画面に出て、離れた位置（章をまたぐ位置）の点は出ない。測る復元の数（66）は、数そのもので固定する（条件や位置を減らしても通り続けるのを防ぐ）。
- 確かめないこと：タッチ操作の `snap`（macOS のデスクトップでは使わない）。`selection`（文字の選択で動く通知。M3 の注釈）。通知の回数。本の末尾の `next()`（スクロール表示で、例外を出して、以後の移動が止まる。アダプタが防ぎ、§5.6 の試験〔#107〕が確かめる）。

### 5.5 foliate-js のパッチを守る試験（パッチ 0001）

`tests/engine/patch-0001-late-callbacks.spec.ts`（`@env`）は、`patches/foliate-js/0001-late-callbacks.patch`（詳細設計§3.3）の守り3つを、1つずつ確かめる。製品のコードは、変えない。SP-02 の道具（`tests/engine/support/sp02-harness.ts`）で本を開く。

失敗する状態は、時間に頼らず、状態で作る。ページの例外（`pageerror`）は、ほかのエンジン契約試験と同じ見張り（`registerPageErrorGuard`）で調べる。許すのは、既知の2つ（本を開くときの `load-race`〔SP-00 ⑤〕と `resize-notice`）だけで、この試験が確かめる例外（`#view` が `null`、`body` が `null` に当たる `TypeError`）は、許さない。`load-race` は、この試験の準備（本を開いて、目印へ動かす）でも起きうるので、見張りの許す数に入る。

- ①閉じたあとのスクロールの間引き：スクロール表示で本を開き、`scrollBy` で動かし、`scroll` の通知（paginator が中継する）が届いたら、本を閉じる。そのあと、間引きの250 ms のタイマーが動き終わるまで待つ。待つ方法は、同じ長さのタイマーを、あとから1つ登録して、それが動くのを待つこと（同じ長さのタイマーは、登録の順に動く）。ページの例外が0件。
- ②本文が無い文書でのスクロールの間引き：①と同じに動かし、閉じる代わりに、表示中の文書の `body` が `null` を返すようにする（章の読み込みの途中の、本文が無い瞬間を、状態として作る）。間引きが動き終わるまで待ち、`body` を戻す。ページの例外が0件。
- ③`setStyles` の直後に閉じる：同じ作業の中で `setStyles` を呼んで、本を閉じる。次のフレームの背景の更新と、`fonts.ready` の続きが動き終わるまで（2フレーム）待つ。ページの例外が0件。
- ④本文が無い文書での `setStyles`：表示中の文書の `body` が `null` を返す間に、`setStyles` を呼ぶ。次のフレームの背景の更新が動き終わるまで待つ。ページの例外が0件。
- ⑤対照：閉じなければ、スクロールの間引きのあとに、`reason` が `scroll` の `relocate` が届く（守りが、通常の通知を止めていない）。
- 守りを1つずつ外した版（パッチの変異）で、①〜④の対応する試験が失敗することと、守りを広げすぎた版（何でも抜ける版）で、⑤が失敗することを、実装のときに確かめる（結果は、プルリクエストに書く）。
- 確かめないこと：背景の色の更新そのもの（`#background` は閉じた shadow root の中にあり、外から読めない。見た目は VRT）。章の読み込みと画面の大きさの通知が重なる例外（`load-race`。§11）。読み込みの途中で本文が無い瞬間を、時間で当てること（macOS の CI で起きた競合は、この試験が作る状態と同じ状態で起こる）。

### 5.6 アダプタ（`FoliateEngine`）のエンジン契約試験（M3-06）

M1 の試験（SP-00〜SP-02）は、foliate-js を直接使った。M3-06 からは、アダプタ（`src/renderer/adapters/foliate/foliate-engine.ts`）を通して、同じ振る舞いを確かめる。試験は `tests/engine/` に置き、タイトルに `@AC-xx` を付ける（`@spike` は付けない）。

- **動かし方：** Vite の開発サーバー（`pnpm dev:web`）が、アダプタの TypeScript を、そのまま配る。試験が、ページの中で、アダプタを `import()` して `FoliateEngine` を作り、入れ物（`element()`）を、決まった大きさ（800×600）で置く。foliate-js は実物、本は合成EPUB（F-03・F-04・F-05）。足場は `tests/engine/support/engine-harness.ts`。
- **通知の記録：** ページの中で購読し、届いた通知を順に溜める。試験は、溜めた記録を見て判定する。待つときは、状態（通知が届いたこと）を待つ（`waitForTimeout` は使わない。§1）。
- **例外の見張り：** `registerPageErrorGuard()`（許すのは、既知の `load-race` と `resize-notice` だけ。§11）。
- **M3-06a で確かめること（AC-04・AC-08）：** 開く・閉じる・目次、閉じるときの片付け（`book.destroy` を1回だけ呼ぶこと）、`relocate`（仮の通知が届かないこと、`cause`、項目の出どころ）、位置が検査に通らないときの `error`、`section-change`（`axis`・`pageProgression`）、失敗の `Result`（種類と理由）、閉じたあと・失敗したあとに届く通知を捨てること、購読（同じ関数の重複、解除、通知の最中の追加）、`open`・`close` を待たずに続けて呼んだときの順序（あとの本だけが残る。`close` は `open` が終わってから動く）、片付けの途中の失敗（壊れた表示を残さず、あとの `open` が動く）。M3-06b〜d で、移動・復元・設定・本文の安全を足す。
- **M3-06b で確かめること（AC-04・AC-11・AC-13・AC-17・AC-29）：** F-03（横書き・頁をめくる）と F-04（縦書き・スクロール）で行う。位置は、本文の frame の中の段落IDが、画面内にあるか（`toBeInViewport`）で見る。
  - 位置の復元：位置を渡さない（`'start'`。本文の先頭が出る）。移動で保存した位置で開く（`'restored'`。移動先が出る）。最初の章（章の番号 0。章の番号の下限）の位置で開く（`'restored'`）。使えない位置（解釈できない文字列・空・`epubcfi()`・奇数の段階・存在しない章・章の数の次の章・道筋が壊れた2種・`!` がない）と、読み込みに失敗する章（`'failed'`。本文の先頭が出て、閉じるときに例外が出ない）。復元の最中と、そのあとの通知は、`restore`・`layout` だけで、`user`・`jump` が混ざらない。
  - 移動：`goToHref`（節・章）・`goToCfi`・`goToStart`。移動先が画面に出る。成功した移動のあとに、`jump` が1回だけ届き、その位置で開き直すと、移動先が画面に出る（保存する位置の規則の確認。§5.4「保存する位置」）。解けない・存在しない章・spine にない資源・節点が無い・道筋が壊れた位置は、`NOT_FOUND`（`jump` は届かない。解けないものは、表示も動かない）。読み込みに失敗する章への移動も `NOT_FOUND`。最初の章（章の番号 0）へも移れる（`goToHref`・`goToCfi`）。移動のあとの位置が仮（割合が有限でない）のときは、移動は成功で返り、`jump` は出さない。`goToStart` は、標識（`bodymatter`）が指す節点が章に無くても失敗にせず、章の先頭へ移って `jump` を出す。本文の先頭の章が読み込めないときは、`ENGINE` の `error` を出し、`jump` は出さない。読み込めない章の試験は、別の `test.describe` に置く。foliate-js が、読み込めない章へ移ると、`foliate-view` 自身の聞き手の中で、捕まえていない例外（`getCFI` の `TypeError`）を出す（アダプタでは防げない）ので、見張りを全体では緩めず、この1種類だけを、この試験が許す。ほかの例外は失敗にする。本が開いていないとき。
  - 頁めくり・章の移動：`next`・`prev`・`nextSection`・`prevSection` は `user`（章をまたぐ頁めくりも）。
  - 呼んだ順：頁めくり（`next`）を待たずに呼んだ移動が、捨てられず、移動先が表示される。続けて呼んだ2つの移動は、あとのものが残り、`jump` は呼んだ順に届く。`goToHref` に続けて呼んだ `goToStart` も、同じ（あとの `goToStart` が残る）。
  - 通知の分類（UT）：操作（開く・移動・頁めくり・なし）と `reason` から `cause` への変換。
- **M3-06c-1 で確かめること（AC-13・AC-20・AC-33・AC-35）：** 単体試験（UT）と、F-03（横書き）・F-04（縦書き）のエンジン契約試験で行う。画像比較は、読書の画面ができてから、M3-08 で撮る（エンジンだけの足場の画像は、画面の見た目の基準にならない）。
  - UT：設定から CSS の文字列を組み立てる関数（`buildBookStyles`）。色（背景と文字が組。ダーク・セピアだけ `body *` の文字色。リンク）、文字の大きさ（18px × 倍率。範囲の両端と既定）、行間、余白（段階 × 16px、0 段階）、文字の種類（`book` は何も足さない）、すべての宣言が `!important`、変数が読めないとき色と文字を足さないこと。
  - EC：3テーマで、本文の背景・文字・リンクの、計算済みの色が、`tokens.css` の変数の値と同じ。書籍の CSS が背景・文字の色を指定していても、設定が勝つ（`html, body`・`p` の `!important`、`h1`、要素の `style`。選択子の強さが、設定の規則と同じか弱いもの。ダーク・セピアは、書籍の文字の色が置き換わり、ライトは、書籍の文字の色が残る）。文字/背景のコントラスト比が 4.5 以上（実際に表示されている色で測る）。文字の大きさ（段落の計算済みの `font-size` が、18px × 倍率）、行間（計算済みの `line-height` が、倍率 × 文字の大きさ）、余白（段階を1つ上げるごとに、本文の端の余白が 16px ずつ増える。横書きは左右、縦書きは上下）、文字の種類（計算済みの `font-family`）。設定を変えても、いま見ている段落が画面に残り、位置の通知は `layout`（`user`・`jump` が混ざらない）。本を開く前に渡した設定が、最初の表示から効く。別の本を開いても、章を移っても、設定が効く。本を閉じたあとの設定の呼び出しは、何も起こさず、例外にならない。変数が読めないとき（`tokens.css` が無いページ）は、`ENGINE` の `error` が届き、本は読める。
- **M3-06c-2 で確かめること（AC-05・AC-08・AC-10・AC-13・AC-17）：** F-03（横書き）・F-04（縦書き）・F-05（縦横が混ざった本）のエンジン契約試験で行う。画像比較は、M3-08 で撮る。
  - 横書き（F-03）：設定の `flow` が `scrolled` のとき、描画部の `flow` 属性が `scrolled` で、進む操作で、本文が縦に動き、画面内の段落が順に変わる。`paginated` のときは、頁をめくる表示。本を開く前に渡した設定が、最初の表示から効く（開いた直後から、設定どおり）。本が開いているときに設定を変えると、表示方式が切り替わり、いま見ている段落が画面に残り、位置の通知は `layout`（`user`・`jump` が混ざらない）。設定をまだ渡していないときは、頁をめくる表示。
  - 縦書き（F-04）：設定が `paginated` でも `scrolled` に固定される。進む操作で、本文が横方向に動き、最初の段落が右へ出て、後の段落が左から入る。本文の最後の段落まで、進む操作で届く（`load` のハンドラの中で、同期的に変えたときの、スクロールできる幅が足りなくなる不具合に当たらないこと）。開いたあとに、設定を `paginated` に変えても、`scrolled` のまま。
  - 縦横が混ざった本（F-05）：章を移るたびに、軸に合わせて当て直される（横書きの章は設定どおり、縦書きの章は `scrolled`）。章を続けて移しても、最後に表示した章に合う。
  - 本を閉じて別の本を開いたとき、前の本の `flow` を引き継がない。
  - 本を開く瞬間：横書きの最初の章が表示される時点（`load` が `document` に届いた時点。アダプタが何かを書く前）で、描画部の `flow` 属性が、すでに設定の値になっている（`scrolled` の設定なら `scrolled`。頁をめくる表示から、あとで切り替わらない）。最終的な表示が同じでも、切り替わるあいだに組み直しが走り、見ている位置がずれることがあるので、位置の検査とは別に、値そのものを見る。
  - 書き直さない：描画部がいま使っている表示方式と同じ値を、渡し直しても、`flow` 属性を書かない（書くと、値が同じでも、描画部は、組み直す）。変えたときだけ、1回書く。縦書きの本は、どちらの値を渡しても、書かない。属性を書いた回数は、`MutationObserver` で数える。
  - 作り物の `load`（表示から外れた文書。次のフレームの前に外す）では、`flow` を触らない。表示している文書の `load` では、合わせる。
- **M3-06f（#152）で確かめること（AC-07）：** 章名（`chapterTitle`）が、通知の位置（`cfi`）にある目次の項目の名前になること（詳細設計§5.4「章名」）。`tests/engine/foliate-engine-chapter-title.spec.ts`。
  - 実物の本（F-03。横書き・頁をめくる）：画面の大きさを変えて開く（800×600・1280×800・480×360。第2章の先頭の頁に、節の見出しが入る大きさと、入らない大きさ）。目次の項目（第1章・第2章・2.1・2.2・第3章）へ、順に移動し、`jump` の章名が、その項目の名前と同じ。そのときの `jump` の `cfi` を、項目の場所とし、記録する。
  - 同じ本を、第2章の先頭から、頁を1つずつ進めて（`next`）、第3章へ入るまで読む。届いた通知のすべて（開く・移動・頁めくりの通知）で、章名が、通知の `cfi` と同じか手前の場所にある項目のうち、いちばん後ろの名前になる。この規則は、`compareCfi` と、項目の場所だけで書く（目次の走査を、試験の中で作り直さない）。節の見出しが頁の途中にある頁の章名は、手前の項目のまま。保存した位置で開き直した最初の通知も、同じ。480×360 の画面は頁が多く、頁を1つめくるたびに通知が静かになるのを待つので、この画面の試験だけ、制限時間を、既定（30秒）の3倍にする（`test.slow`。Linux で約17秒、macOS の CI で約31秒かかる）。頁ごとの待ちを短くすることは、しない（遅れて届く通知を取りこぼす）。
  - 目次を引く道具が足りない本（実物の本 F-03 を開いた直後に、`foliate-view` の `open` を包んで、本から `getTOCFragment` を外す。foliate-js が作る本は、どの形式〔EPUB・MOBI・FB2・CBZ・PDF〕もこの道具を持つので、足りない本は、こう作る）：開けて、目次の項目へ移動でき、開いたときと移動の通知の章名が、すべて `null`（空の文字列にしない）。アダプタが、章名の道具を持たない本を、例外にせず、章名なしで扱うことを確かめる。
  - 作り物の文書（`chapter-titles.ts` を、ページの中で `import()` し、`DOMParser` で作った文書と、作り物の `book` で動かす。画面の大きさに依らず、決まった形を作れる）：節の見出しが範囲の始点より後ろ（手前の項目のまま）、見出しが頁の先頭（その見出し）、見出しを包む要素の頭が始点（その見出し）、見出しの前に空白だけの文字列（その見出し）、目次の項目が指す要素が空（目印を含む要素の頭からは、その項目。目印より前は、手前の項目）、始点が見出しの文字の途中（その見出し）、`script`・`style` の文字を飛ばす、始点より後ろに文字が1つも無い（画像だけの頁。例外にならず、始点のまま判定する）、頁が絵（`img`・`svg`・`video`・`canvas`・`object`・`embed`・`iframe`。`picture` は、中の `img`）から始まり、あとに節の見出しが続く（絵の手前の点と、絵の要素の頭の、どちらが始点でも、手前の項目。あとの見出しの名前にしない。#154 のレビューの指摘）、絵から始まる節（目次の項目が、絵を含む要素・絵の要素そのもの・`picture` の中の `img` を指しても、手前の点が始点なら、その節）、線（`hr`）・改行（`br`）・音声（`audio`）は、絵として数えず、そのあとの見出しの名前、始点が要素の子と子のあいだにある（点より手前の絵・文字列は数えず、点より後ろの最初の内容から数える）、渡した範囲を動かさない（paginator が持つ範囲なので、写しを使う）、章の中に位置より前の項目が無い（手前の章の最後の項目）、目次に項目が無い（`null`）、位置が無い（`null`）。
- **本の端での頁めくり（#107）で確かめること（AC-04・AC-05・AC-10）：** スクロール表示で、本の最後の章の終わりで `next()`、最初の章の先頭で `prev()` を呼んでも、例外にならず、位置の通知が届かず、本文が1pxも動かないこと（詳細設計§5.4「本の端での `next()`・`prev()`」）。`tests/engine/foliate-engine-book-ends.spec.ts`（実物の foliate-js。F-03・F-04。14件）。
  - 横書き・スクロール表示（F-03）と縦書き（F-04。スクロール表示に固定）：最後の章の先頭へ移り、「進む」を重ねて、章の終わりに着いてから（描画部の目盛りで見る。端では押さない）、`next()` を3回呼ぶ。そのあと、`prev()` で本文が逆向きに動く（頁めくりの排他が戻っている）、`prevSection()` で前の章へ移れる（章の移動も動く）。最初の章の先頭では、`prev()` を3回呼んでから、`next()` で動き、`nextSection()` で次の章へ移れる。
  - 端へ着いた直後の、遅れて届く通知：foliate-js は、スクロール表示で、動かして 250 ms 経ってから、位置の通知をもう1回出す（章の移動の直後だけ、印が付いていて、1回、出ない）。端で押す前に、静かになるまで待ってから基準を取らないと、その通知が「端で押した結果」に混ざる（macOS の CI で、1件、落ちた。#176）。端での確認は、基準を取る前に静かになるまで待つ。章の移動の直後の印を、小さなスクロールで消した状態（実際の読書の途中）の試験を、1件、足した。
  - 章の終わりの手前（横書き・スクロール表示だけ。描画部の `scrollBy` で、残りを作る）：実際の画面（拡大率が 1 でない）では、章の終わりまでの残り（`viewSize - end`）が小数になる。残りが約1px（0 を超え、許す距離以内）と、約1.5px（1px を超え、許す距離以内）では、`next()` が何もしない（そのあとの `prev()` は動く）。約3px（許す距離を超える）では、`next()` が動いて終わりへ届き、そのあとの `next()` は何もしない。縦書きは、`scrollBy` が手前へ戻す向きを許さず、同じ位置を作れない。判定は、組み方向で分かれない（`start`・`end`・`viewSize` だけで決める）ので、横書きの試験が、境目の代表になる。
  - 端の防御が、端でない場所を止めないこと（スクロール表示。横書き・縦書き）：章の終わりまで「進む」と、次の章の先頭へ移る。2つ目の章の先頭で「戻る」と、前の章の最後の段落へ戻る。
  - 頁をめくる表示（F-03）：もとから、端で例外にならない。同じ見方（端で重ねて呼んでも動かない、そのあとも動く）の試験を、回帰のために置く。
  - 単体試験（UT。`tests/unit/foliate-turn-guard.test.ts`、24件）：判定（`turnWouldJam`）を、作り物の描画部で確かめる。頁をめくる表示・本文が無いとき（長さを読まない）は、偽。進む：残りの境目（許す距離ちょうど・わずかに超える・0）、次の章の有無、本の流れに入らない章（`linear="no"`）の扱い（行き先にならない・飛び越える・指定のない章は入る・いまの章が入らない章）。戻る：`start` の境目、手前の章の有無、同じ扱い。向きごとに、見る端が違うこと。合成本に、`linear="no"` の章を持つ本がないので、この形は、ここで確かめる。許す距離の定数（`SCROLL_END_TOLERANCE_PX`）が 2 であることも、ここで確かめる（foliate-js の paginator が、章の終わりと見なす距離と同じ値。foliate-js を更新するときに、見直す印になる）。
  - ミューテーション解析（使い捨てのコピーにだけ書く。38通り）：判定の部品の変更 25通り（単体試験が検出）、アダプタの組み込みと許す距離の変更 10通り（エンジン契約試験が検出）、許す距離の定数の変更 3通り（単体試験が検出）。許す距離を 0・1・3 にする変更は、残りが小数の場面の試験（約1px・約1.5px・約3px）と、定数の値を確かめる単体試験が、それぞれ検出する。
- **作り物の通知：** 遅れて届く通知・仮の通知・検査に通らない位置のように、実物の foliate-js では、狙って起こしにくい場面は、ページの中で、`view.lastLocation` を入れ替え、renderer の `relocate` と view の `load` を直接出して、再現する。確かめるのは、アダプタが、通知を受けて、何を通し、何を捨てるかだけ。foliate-js の振る舞いそのものは、実物で確かめる SP-00〜SP-02 の試験が受け持つ。
- **本の中で押されたキー（M3-10e）で確かめること（AC-04・AC-05・AC-10）：** 本の文書（iframe）にフォーカスがあるときに押したキーが、入れ物から、ホストの文書へ届くこと（詳細設計§5.4「本の中で押されたキー」）。`tests/engine/foliate-engine-keys.spec.ts`（実物の foliate-js。F-03・F-04。12件）。フォーカスは、本文の段落を実際にクリックして移し、本の文書がフォーカスを持っていること（`document.hasFocus()`）を、先に確かめる（フォーカスがホストにあると、転送がなくてもキーが届き、試験が、何も確かめないまま通る）。
  - 届くこと：`ArrowRight`・`Shift`＋`Space`・`Cmd`＋`]`・`Ctrl`＋`ArrowRight`・`Alt`＋`ArrowRight` が、`key`・`code`・修飾キーが元と同じで、入れ物から（`target` が入れ物）、1回だけ届く。押しっぱなし（`repeat`）も、左右の修飾キー・テンキーの区別（`location`。`ShiftRight`・`Numpad1`）も、そのまま届く。
  - 止めること：ホストが `preventDefault()` したキーは、元のイベントも止まる（本の文書の `window` で、`defaultPrevented` が真）。ホストが止めなかったキーは、止まらない。
  - 変換の途中（`isComposing`）のキーも、そのまま届く（本の文書の中で、そのキーのイベントを送る。自動操作では、変換の状態を持つキーを作れない）。
  - 章を移して、文書が作り直されても、1回の押下に1回だけ届く。同じ文書の `load` が重ねて届いても、1回。本を閉じて開き直しても、同じ。縦書き（F-04）も、同じ。
  - 本の文書の中の入力欄（`input`・`textarea`・`contenteditable`）で押したキーは、届かない。そのあと、本文をクリックして押したキーは、届く。
  - 閉じた本（いまの本でない `view`）の `load` には、転送を付けない（閉じた `view` へ、作り物の文書の `load` を送り、その文書のキーが、届かない）。
  - ホストの文書そのものを渡す作り物の `load`（`synthetic.loadOn`）のあとでも、ホストの文書で押したキーが、1回だけ届く（転送が、止まらなくならない）。
  - 単体試験（コンポーネントテスト。`tests/unit/foliate-key-forward.test.ts`、18件）：入力欄の見分け（`isTypingTarget`）を、形（`tagName`・`isContentEditable`）だけを持つ作り物で確かめる。送り先がない・要素の形でないもの・名前が文字列でないものは、入力欄ではない。`input`・`textarea`・`select` は、大文字・小文字を問わず、入力欄。ほかの名前は、入力欄ではない。`contenteditable`（`isContentEditable` が真）は、名前に関わらず入力欄。真偽でない値は、入力欄ではない。
  - ミューテーション解析（使い捨てのコピーにだけ書く）：34通り（入力欄の見分け 11、転送の中身〔写す項目・バブリング・止めた結果の持ち帰り・転送先・種類〕16、アダプタへの組み込み〔付ける・付ける回数・閉じた本・ホストの文書・転送先〕7）のうち、33通りを検出した。残る1通りは、結果が変わらない変更（`tagName` を持つかの確認は、型を絞るために置いたもので、次の `tagName` が文字列かの確認と重なる）。
- **単体試験（UT）で確かめること：** 目次の変換、`reason` から `cause` への変換、書字方向の判定、仮の通知の判定。DOM も foliate-js も使わない、純粋な関数にして、`tests/unit/` に置く。

### 5.7 アプリの殻の UI 試験（M3-07b-2）

読書の画面（S-02）の UI 試験は、`tests/ui/reader-screen.spec.ts`。足場は `tests/ui/support/reader-app.ts`。

- **動かし方：** `page.goto('/')` で開発サーバーの画面を開き（Vite の React のプラグインが、先に準備を置くため、ページを開いてから `import()` する）、ページの中で `mountApp`（`/ui/app.tsx`。詳細設計§11.5）を `import()` して、画面いっぱいの入れ物（`data-testid="app-under-test"`）に、もう1つのアプリを描く。ポートは、メモリ用に、実物のアダプタ（`FoliateEngine`）と、本（F-03。`/@fs/…/tests/fixtures/generated/F-03.epub` から取った中身。本の番号は、中身の SHA-256 の16進）を渡す。
- **設定のテーマは、明示する（`system` にしない）：** ページには、`main.tsx` のアプリも動いていて（設定は `DEFAULT_SETTINGS`。`system`）、OS の外観の変化を聞いている。試験のアプリが `system` を使うと、同じ属性（`<html data-theme>`）を、2つのアプリが書く。例外は、「システム」を確かめる試験で、OS の外観を試験が決める（`page.emulateMedia`）ので、2つのアプリは、同じ値を書く。
- **要素の探し方：** `data-testid` で、入れ物の中から探す。ページには、`main.tsx` のアプリの蔵書の画面（`library-screen`）も残るので、ページ全体からは探さない。
- **本を開く：** 画面をまたぐ操作 `actions.openBook(bookId)` を、ページの中で呼ぶ（試験が、窓口を直接呼ばない。開く順序の約束〔詳細設計§11.2〕を、試験でも守る）。アプリを描いたあと、最初の描画（蔵書の画面 `library-screen`）が出るのを待ってから、試験を始める（`createRoot().render()` は、すぐには描かないため）。
- **エンジンの移動：** 窓口は、まだ移動を持たない（目次のパネル〔M3-11〕が足す）ので、試験が `createEngine` で作ったエンジンを、ページの中に残し、直接呼ぶ。M3-11 で、窓口を通す形に直す。
- **確かめること（AC-07・AC-33）：**
  - AC-07：開くと、章名が第1章の目次名（`F-03.expected.json`）。第2章、第3章の目印へ移動すると、章名がそれぞれの目次名と一致し、進捗の数値が増える。第2章には節があり、最初のページに節（2.1）の見出しも入るので、章名が節の名前にならないこと（#152）も、ここで確かめる。
  - 配置（位置の検査）：上部バーが上端、下部の進捗が下端に接し、本文の領域が、その間の残りを占める（幅は画面の幅）。エンジンの入れ物が、本文の領域に収まっている。
  - 計算済みスタイル（3テーマ）：上部バー・下部の進捗の背景が `--color-surface`、本文の領域の背景が `--color-bg`、文字が `--color-text`（進捗は `--color-text-sub`）。書名は 13px、進捗は 12px。値は、UI設計書§4.1（試験の足場 `tests/unit/support/theme-values.ts` が、CSS から読んだ値）。本文の領域は、はみ出しを隠す（`overflow: hidden`）。装飾の記号は、疑似要素の `content` で、代替の文字列が空（矢印 `"←" / ""`。区切り `"─" / ""`は、章名があるときだけ）。
  - 本を開く順序：`openBook` が返した直後（まだ何も待っていない）に、読書の画面が描かれ、エンジンの入れ物が本文の領域に置かれている（描画を待ってから、本を開く約束。単体試験の順序の検査と、この検査で、同じ約束を、作り物と実物のDOMで確かめる）。
  - 蔵書へ戻る：ボタンを押す（キーボードの `Enter` も）と、本が閉じ、本文の領域が取り除かれ、蔵書の画面（`library-screen`）になる。ボタンは、`Tab` で最初にフォーカスされ、フォーカス枠が `--color-accent` の2pxの線。
  - 設定の反映（`mountApp` のつなぎ）：設定のテーマを変えると、`<html data-theme>`・画面の色・開いている本文の文字色が変わる（AC-33）。開いている本で、設定の文字の大きさを変えると、本文の計算済みの `font-size` が変わる（AC-20 の一部。保存と、再起動後の照合は、M3-14 の E2E）。蔵書の画面（本を閉じたあと。エンジンは残り、入れ物は画面から外れている）で設定を変えても、失敗の通知は出ず、次に開く本に、新しいテーマと文字の大きさが当たる（AC-33）。テーマが「システム」のとき、OS の外観（ダーク・ライト・ダーク）の変化に、`<html data-theme>` と、開いている本文の文字色が追従する（AC-33）。設定をエンジンへ渡すのに失敗したら、エンジンの失敗の通知（`engine-error`）になる（実物のアダプタは、渡すときに例外を出さないので、試験が、その1つのエンジンの `applySettings` を、失敗する関数に差し替える）。
  - アクセシビリティ（AC-33）：3テーマで、axe（`@axe-core/playwright`）の違反が0件（入れ物の中。本文の iframe は、エンジン契約試験が測る）。構造：上部バー・本文の領域・下部の進捗が、ランドマーク（`banner`・`main`・`contentinfo`）になり、書名が1段目の見出し、戻るボタンの名前が「蔵書」だけ（矢印は、読み上げに入らない）。
- **単体試験（`tests/unit/reader-actions.test.ts`）：** 画面をまたぐ操作 `createReaderActions` の順序と失敗を確かめる。`flush`・窓口・書き込み先は作り物。開く：`flush` の中で画面が `reader` になってから、`open` を呼ぶ。開けなかった（蔵書にない本など）：失敗をそのまま返し、画面を `library` に戻し、`sink.failed` で通知にする。戻る：`close` が終わってから、画面を `library` にする。閉じるのに失敗しても、通知にして、`library` に戻る。開けたあとの、最終閲覧日時の記録（`library.markOpened`）は、M3-03d が足す（§5.39）。
- **画像比較：** M3-07c（#147）。

### 5.8 読書の画面の画像比較（M3-07c・M3-08b）

読書の画面（S-02）の画像比較は、`tests/ui/reader-screen.vrt.spec.ts`（`vrt` プロジェクト）。足場は、`tests/ui/support/reader-app.ts`（アプリを描いて、本を開く。§5.7）と、`tests/ui/support/vrt-fonts.ts`（試験用フォントの強制と、確かめ）と、`tests/ui/support/vertical-text.ts`（縦書きの、ルビと縦中横の位置の測定と判定。M3-08b）。

- **撮るもの（AC-33。UI設計書§9.1）：** 本を開いた直後（第1章の先頭）の、画面全体。文字の大きさ・行間・余白は、すべて既定。パネル・ポップアップは、それぞれのタスクで足す。名前は `<画面>-<状態>-<テーマ>.png`（§5.1）。

  | 画像 | 本 | 設定 | テーマ | 名前 | タスク |
  |---|---|---|---|---|---|
  | S-02 横書き・ページ送り | F-03 | 既定（`horizontalFlow` が `paginated`） | 3テーマ（`light`・`dark`・`sepia`） | `reader-horizontal-paged-<テーマ>.png` | M3-07c |
  | S-02 横書き・スクロール | F-03 | `horizontalFlow` が `scrolled` | ダーク | `reader-horizontal-scrolled-dark.png` | M3-08b |
  | S-02 縦書き | F-04 | 既定（縦書きは、設定に依らず、スクロール表示。詳細設計§5.4） | 3テーマ | `reader-vertical-ruby-<テーマ>.png` | M3-08b |

  縦書きの最初の画面には、ルビ（`ruby-1`〜`ruby-3`）、縦中横（`tcy-1`・`tcy-2`）、縦中横にしない2桁の数字（`plain-1`。縦中横の対照）が入る。縦書きの草枕（F-01）の先頭は、対象にしない（実物の配布物は、リポジトリに入れない。手持ちの本の試験は、`tests/local-only/` の任意試験が持つ）。
- **フォントの強制：** UI設計書§9.2 のとおり。ページを開く前に、`forceTestFonts(page)` を呼ぶ（`page.goto` のあとでは、本文の iframe より遅い）。同梱のフォント（`tests/fixtures/fonts/`）を、アプリが使う名前（`"Hiragino Sans"`・`"Hiragino Mincho ProN"`）の `FontFace` にして、すべてのフレームに差し込む。バイト列から作るので、文書ができた時点で使え、本文の最初の組版と競争しない。
- **強制できたことの確かめ（画像の前）：** Chromium に、描画に使った書体を聞く（CDP の `CSS.getPlatformFontsForNode`）。アプリの画面の入れ物（`app-under-test`）の中のすべての要素と、本文の `html` の中のすべての要素について聞き、集めた書体が、同梱のフォントだけであること（UI は Noto Sans JP、本文は Noto Serif JP。`isCustomFont` が真）。OS のフォントが混ざる（強制が効いていない、または、同梱のフォントに無い字が落ちた）と、使った書体の名前を添えて失敗にする。Chromium は、聞いた要素から2段下までの字しか答えない（入れ物を1つ聞くと、空で返る）ので、要素を1つずつ聞く。集めた書体が空のときも、失敗にする（字が無いのでなく、聞き方が足りない）。
- **画像と組み合わせる検査（UI設計書§9.3）：** 同じ試験の中で、画像の前に確かめる。
  - 位置：上部バーが上端、下部の進捗が下端、本文の領域が、その間の残り。本文の最初の段落（`p-1-1`）が、本文の領域の中にある。
  - 計算済みスタイル：本文の文字色が、テーマの値（`--color-text`）。画面の背景が `--color-bg`。
  - 内容：章名が、第1章の目次名（期待値の JSON）。
  - 横書き・スクロール（M3-08b）：設定の表示方式が `scrolled`、本文の計算済み `writing-mode` が `horizontal-tb`、第1章の最後の段落が、本文の領域の下にある（頁をめくる表示なら、右の段にある。設定のストアの値だけでは、エンジンへ届いたかが分からないので、位置で見る）。
  - 縦書き（M3-08b。要件 AC-08・AC-09）：本文の計算済み `writing-mode` が `vertical-rl`、読書のストアの組み方向が `vertical`。ルビ・縦中横・対照の数字が、すべて画面の中にある（画像に写る）。ルビは親文字の右にある（rt の中心が、親文字の中心より右で、親文字と同じ高さの範囲。rt の `display` が `ruby-text`）。縦中横の2桁は横に並び（2桁目が1桁目の右で、上端がそろう）、縦中横にしない2桁は縦に並ぶ（2桁目が1桁目の下で、左端がそろう）。判定の基準は、エンジン契約試験（§5.3。`sp01-vertical-writing.spec.ts`）と同じ（誤差 1px）。測るのは本文の iframe の中で、矩形の位置関係だけを見る。画像比較の許容差では、小さなルビや2桁の数字の崩れが、画像に出ても、差として数えられないことがあるので、位置で確かめる。
  配置・色・文字の大きさ・axe の詳しい検査は、UI試験（§5.7）が受け持つ。ここでは、画像に写っているものが、正しい状態から撮ったものであることを確かめる分だけを、書く。表示方式・組み方向が、設定と文書で切り替わること（動き）は、§5.9 が確かめる。
- **画像比較で見えないもの：** 画像比較の許容差（`toHaveScreenshot` の `threshold` 0.2、`maxDiffPixelRatio` 0.002。`playwright.config.ts`）では、1px の線が消える、小さな文字の大きさや色が変わる、背景の色がわずかに違う、といった変化は、画像に出ても、差として数えられない（変異試験で、上部バーの境界の線を消しても、画像比較は落ちなかった）。これらの値は、UI試験（§5.7。上部バー・下部の進捗の背景・境界・文字の大きさと色）と、エンジン契約試験（本文の背景・文字の色）が、計算済みスタイルで確かめる。画像比較は、それらが確かめない、全体の見た目のずれを受け持つ。
- **撮る前に、静かにする：** `settlePosition(page)`（`reader-app.ts`）で、位置の通知が、しばらく（30フレーム）続けて変わらなくなるまで待つ（時間でなく、ストアの位置の変化で区切る）。そのうえで撮る（Playwright は、続けて撮った2枚が同じになるまで、撮り直す）。
- **基準画像の作り方（初めて作るとき）：** 基準画像が無いまま、プルリクエストを出す（`macos` の画像比較は、基準画像が無くて落ちる。これが、基準画像を作る前の、正しい失敗）。次に、そのブランチを選んで、`Update snapshots`（§5.2）を起動する。ワークフローが、基準画像を作り、`update-snapshots/<実行の番号>-<試行>` に push し、起動したブランチ向けのプルリクエストを作る。その画像を見て（テーマごとの背景色・本文の組み・章名・進捗。縦書きは、ルビ・縦中横・見出しの位置も）、起動したブランチへマージする。プルリクエストの説明に、基準画像を作った実行と、画像の内容を書く。新しい画像には、比べる相手が無いので、差分画像は無い。
- **手元の Linux での実行：** `pnpm test:vrt` は、基準画像が macOS の CI のものなので、画像の比較では落ちる（基準画像を、手元で作ってはいけない。§5.2）。位置・計算済みスタイル・フォントの確かめまでは動くので、足場の確認には使える。
- **あえてやらなかったこと：** フォント名を、試験専用の別名にすること（アプリの CSS と、エンジンへ渡す値を、試験のために変えることになる）。フォントを URL から読み込む形にすること（本文の最初の組版と競争し、頁の分け方と進捗がぶれる）。OS にフォントを入れること（CI の設定が増え、手元と CI で結果が分かれる）。文字の大きさ・行間・余白を変えた画像（M3-14 の設定の試験が、値を確かめる）。「本の指定」以外の書体（「明朝」「ゴシック」）の画像。同じ強制で、同じ道を通り、書体名が変わるだけなので、確かめは、フォントの強制の側に任せる。

### 5.9 読書の画面の組み方向と表示方式の UI 試験（M3-08a）

`tests/ui/reader-axis-flow.spec.ts`。足場は §5.7 と同じ `tests/ui/support/reader-app.ts`（`bootReaderApp` の `book` で、F-03・F-04・F-05・F-06 を選ぶ）。アダプタだけの確かめ（足場の画面で、実物の foliate-js を動かす）は §5.6（EC）で済んでいる。ここでは、読書の画面を組み立てた状態で、設定のストアからエンジンへ、エンジンの通知から読書のストアへ、つながって動くこと（`mountApp`、設定のつなぎ、読書の窓口）と、画面に縦横の切替の操作要素が出ないことを確かめる。

- **操作の与え方：** 進む・戻る・章の移動は、窓口が作ったエンジンの `next`・`prev`・`nextSection`・`prevSection` を、ページの中から直接呼ぶ（キー操作は M3-10。AC-04・AC-10 の「キーを押す」は、そこで確かめる。キーの向きの元になる、文書ごとの組み方向とページ進行方向は、ここで、読書のストアの `section` として確かめる）。スクロールは、本物のホイール（`page.mouse.wheel`）を、本文の領域の真ん中の上で回す。表示方式は、設定のストアに `horizontalFlow` を書いて変える（設定の画面は M3-14）。設定のつなぎを通る道を確かめたいので、試験が `applySettings` を呼んで反映を早めることはしない。反映は、結果（本文の並び）が変わるのを待つ。
- **判定の仕方：**
  - 画面内の先頭の段落：本文の段落（`p[id^="p-"]`）のうち、画面に見えている（`IntersectionObserver` が、祖先の切り取りも含めて、交わっていると返す）ものの、先頭。端で一部だけ見えている段落も、見えているに数える。「後ろの段落」かどうかは、期待値のJSONの、章と段落の並び（本全体の通し順）で比べる。段落IDの文字列では比べない。
  - 動いた向き：段落の最初の1行の位置の差（§5.6 と同じ）。判定は、「十分に動き（100px を超える）、動かないはずの向きは、2px までのずれ」。
  - 計算済み `writing-mode`：本文の `body` で見る（F-04 は `html` に、F-05 は `body` に指定している。どちらでも `body` の計算済みの値が、本文の組み方向になる）。組み方向は、読書のストアの `section`（`axis`・`pageProgression`）。
  - 縦横を切り替える操作要素の数：読書の画面の中の、操作できる要素（ARIA の役割が、button・checkbox・combobox・link・menuitem 系・option・radio・slider・spinbutton・switch・tab・textbox のもの）のうち、アクセシブルな名前に「縦」「横」「組み方向」「writing」を含むものの数。表示方式の切替要素は、名前に「ページ送り」「スクロール」「表示方式」を含むものの数。検査が空振りしないように、同じ数え方が、名前に「縦書き」を含む見本のボタンを1件と数えることを、先に確かめる。
  - 待ち方：位置の通知が静かになるまで（`settlePosition`）。設定やホイールのあとは、結果（本文の並び）が変わるまで（`expect.poll`）。時間（ms）では待たない。
- **確かめること：**
  - 横書き（F-03。AC-04、AC-05、AC-08）：組み方向（`writing-mode: horizontal-tb`、`section.axis` が `horizontal`）。初回の表示方式がページ送り（設定の `horizontalFlow` が `paginated`）で、「進む」と、本文が左へ動き（縦には動かない）、画面内の先頭の段落が後ろの段落に変わる。章末まで「進む」を続けると、次の章の先頭の段落が画面に入り、その間、画面内の先頭の段落は後ろへ進み続ける。同じ回数「戻る」と、通った画面を逆にたどり、最初の画面へ戻る。`horizontalFlow` を `scrolled` に変えると、本文が縦に並び直し、ホイールで、画面内の先頭の段落が、順に後ろの段落へ変わる（ページ送りのときは、同じホイールで動かない）。縦横を切り替える操作要素は0件。
  - 縦書き（F-04。AC-08、AC-10）：組み方向（`writing-mode: vertical-rl`、`axis` が `vertical`、`pageProgression` が `rtl`）。設定の `horizontalFlow` が、`paginated`（既定）でも `scrolled` でも、スクロール表示で、「進む」と本文が右へ動き（縦には動かない）、画面内の先頭の段落が後ろの段落に変わる。実行中に `horizontalFlow` を変えても、スクロール表示のまま。横方向のホイール（`deltaX`）で、本文が横へ動き、逆向きで戻る。縦横を切り替える操作要素と、表示方式を切り替える操作要素は、0件。
  - 縦横混在（F-05。AC-28）：「進む」で文書が変わるたびに、計算済み `writing-mode` と `section` が、扉（横）→ 本文（縦）→ 後書き（横）と切り替わり、「戻る」で逆にたどる。表示方式も、文書ごとに切り替わる：保存した横書き用の表示方式がページ送りなら、扉は左へ、本文は右へ、後書きは左へ動く。スクロールなら、扉は上へ、本文は右へ、後書きは上へ動く。本文（縦書き）を通っても、設定の `horizontalFlow` は書き換わらず、後書きは、保存した表示方式に戻る。
  - 右開きの横書き（F-06。AC-28）：縦組みに切り替わらず（`writing-mode: horizontal-tb`、`axis` が `horizontal`、`pageProgression` が `rtl`）、「進む」と、画面内の先頭の段落が、論理順に後ろへ進む。
- **数値：** ホイールの1回は 300px。1段落（約 140px）より大きく、1画面（732px）より小さいので、1回で、先頭の段落が必ず後ろへ進み、飛ばしすぎない。F-05 の扉（3段落）は、ふつうの文字の大きさでは1画面に収まるので、文字の倍率を最大（2.0）にして、1画面を超える長さにする（§5.6 と同じ）。
- **ここでは確かめないこと：** 再起動後に同じ表示方式で開くこと（AC-05 の後半）は、設定を保存できる M3-14（E2E）。キーでの操作は M3-10。表示方式の切替要素が、横書きのときだけ、表示の画面（S-02e）に出ること（AC-10 の対）は、その画面を作る M3-14。ここでは、縦書きで0件であることだけを確かめる。画像比較は M3-08b（#158）。
- **観察した事実（決めていない）：** 縦書きの本文は、縦のホイール（`deltaY` だけ）では動かず、横方向のホイール（`deltaX`）で動く（Chromium の既定の動き。M3-08a の下調べで確認）。設計書に決めがないので、いまは足さない。利用者が決めること（§13 T5）に置く。

### 5.10 読書位置の保存と復元の単体試験（M3-12a-1）

保存の規則（`PositionSaver`、詳細設計§11.2）と、本を開く・閉じる手順への組み込み（`ReaderService`、同§11.2）を、メモリ用のポート（M3-01）と偽のエンジンで確かめる。Vitest の単体試験（JSTQB の呼び方では、コンポーネントテスト）。待ち時間は、`vi.useFakeTimers()` で時計を進めて確かめる（実時間を待たない。待ち時間の定数は `src/shared/constants.ts` から import する）。

- `tests/unit/position-saver.test.ts`（29件）：保存先は、書き込みを記録し、結果を選べる偽物（成功、失敗の `Result`、例外、Promise の拒否、「終わらない」）。
  - 保存の対象：`cause` が `user`・`jump` の通知だけを保存する（`ReadingPosition` の `updatedAt` は、書き込みを始めた時刻）。`restore`・`layout` は保存せず、保留中の `user` の位置も消さない。
  - 待ち時間の境界：最後の変更から `POSITION_DEBOUNCE_MS` の1 ms 手前では書かず、ちょうどで書く。変更のたびに待ち直し、最後の位置だけを1回書く。待ち直し続けても、最初の未保存の変更から `POSITION_MAX_INTERVAL_MS` で1回書き、そのあとの変更は、そこから数え直す。
  - 復元中（`setRestoring(true)`）：届いた通知を、`cause` に関わらず捨てる。すでにある保留中の位置には触れない。
  - `flush()`：待ち時間を待たず、進行中の書き込みの終わりを待ってから、保留中の位置を書く。保留がなければ何も書かず成功する。失敗したら、その失敗を返し、`onFailure` も呼ぶ。進行中の書き込みが失敗していたら、その位置をもう一度書く。進行中の書き込みを待つあいだに待ち時間が過ぎても、呼んだ時点の保留中の位置を書き終えるまで返らない（タイマーが先に書き始めると、終了時に取りこぼすため、`flush` の初めにタイマーをやめる）。
  - 書き込みの順序と結果：位置が変わった順に1つずつ書く（前の書き込みの終わりを待つ）。成功のたびに `onSaved`、失敗のたびに `onFailure`。失敗しても、待ち時間を延ばす再試行はしない。失敗した位置は保留に戻り、次の変更か `flush` で書く。ただし、それより新しい位置を受けていたら（保留にあっても、書き込みの列に入っていても）、古い位置は捨てる（古い位置を、新しい位置のあとに書き直して、最新の位置を上書きしない）。保存先が例外を出しても、`IO`（`detail`：`Error: <メッセージ>`）の失敗にする。呼び出し側（`onSaved`）が例外を出しても、書き込みの列は壊れず、次の位置を保存する（例外は、その書き込みを待った `flush` に返る）。
- `tests/unit/reader-service.test.ts` の「ReaderService：読書位置の保存と復元（M3-12a-1）」（14件）：保存と復元の呼び出しの順序を、書き込み先（`ReaderSink`）とエンジンと保存先の呼び出しを1つの記録に並べて確かめる。
  - 復元：保存した位置があれば、`cfi` が `open` の `lastLocation` に渡る（位置がなければ、渡さない）。`positionRestore` が `failed` のときだけ、本が開いたあとで `restoreFailed` が呼ばれる。復元の通知（`restore`）と、開いている最中の通知は、保存されない。利用者が動かした（`user`）ときから、保存される。
  - 保存：`user`・`jump` は、待ち時間のあとに保存され、成功すると `saved` が呼ばれる。`restore`・`layout` は書き込み先へ渡るが、保存されない。保存の失敗は `saveFailed` で知らせる。別の本を開くときは、前の本の位置を、前の本のものとして保存する。
  - 閉じる・`flush`：`close` は、保留中の位置を保存してから、`closed`、`engine.close` の順に行う。保存に失敗しても閉じ、結果は成功（失敗は `saveFailed`）。閉じたあとは書かない。`flush` は、本を開いたまま、保留中の位置を保存して結果を返す。本が開いていなければ、何もせず成功する。`open` の最中なら、その終わりを待つ（`open`・`close` と同じ列）。
- `tests/unit/state-reader-sink.test.ts` の「位置の保存・復元の通知へのつなぎ（M3-12a-1）」（4件）：`restoreFailed` は、再試行なし・閉じられる通知（`POSITION_RESTORE_FAILED`）にする。`saveFailed` は、再試行あり・閉じられない通知にする（`detail` があれば付け、続けて呼んでも1件）。`saved` は、保存の失敗の通知だけを消す。
- **ここでは確かめないこと：** 読書の画面から見た保存と復元（AC-13・AC-29。§5.11 の UI 試験）。実際のファイルへの保存と復元（M3-12b の E2E。§5.41）、終了時の保存待ち（M2-06 の E2E）。通知帯の表示と［再試行］（M3-15）。

### 5.11 読書位置の保存と復元の UI 試験（M3-12a-2）

`tests/ui/reader-position.spec.ts`（6件）。足場は §5.7 と同じ `tests/ui/support/reader-app.ts`。実物のアダプタ（FoliateEngine）と、メモリ用の保存先（M3-01）、合成EPUB F-03（横書き。第2章は30段落）で、位置の通知から保存、保存から復元までが、つながって動くことを確かめる（JSTQB の呼び方では、コンポーネント統合テスト）。規則（待ち時間、書き込みの順序、失敗の扱い）は §5.10 の単体試験が済ませている。ここで確かめるのは、実物のアダプタが出す通知の理由（`user`・`jump`・`restore`・`layout`）を、保存の規則が正しく仕分けること。

- **足場の足し方：** `bootReaderApp` に `savedPosition`（保存した位置）を足し、蔵書の読書データに入れて起動する。ページの中のポート（`ports`）を `window.readerApp` に出し、試験が、保存先から位置を読む（`ports.storage.loadUserData`）。`flush()` は、窓口（`readerService`）をそのまま呼ぶ。移動は、窓口が作ったエンジンの `goToHref`（目次の項目の href に `#<段落ID>` を付ける。通知の理由は `jump`）と `next`（`user`）を、ページの中から呼ぶ。
- **「再起動」の表し方：** メモリ用の保存先は、ページの中にあり、再読み込みで消える。そこで、1回目の実行が保存した位置を、試験が取り出し、ページを開き直したアプリの `savedPosition` に入れて、起動し直す（保存された値そのものを、次の起動へ渡す）。実際のファイルへの保存と、アプリの終了・起動は、M3-12b の E2E（§5.41）。終了時の保存待ちは、M2-06 の E2E。
- **判定の仕方：** 目印の段落が、画面に見えている（`visibleParagraphIds`、§5.9）。保存された位置は、`cfi` の文字列で比べる。待つのは、位置の通知が静かになるまで（`settlePosition`）と、結果が変わるまで（`expect.poll`）。時間（ms）で待たない。通常終了は `flush()`（終了時の保存依頼と同じ道）。
- **目印：** 第2章（30段落）の、真ん中の段落（期待値のJSONから、`chapters[1].paragraphs[15]`）。章の先頭でも末尾でもなく、目次の項目でもない（章の先頭へ戻るだけの復元を、見逃さないため）。
- **確かめること：**
  - 初回（AC-29）：保存した位置がなければ、本の最初の段落が見え、通知は0件。開いただけでは何も保存しない（`flush()` のあとも、保存された位置は無い）。
  - 有効な位置（AC-13、AC-29）：目印へ移動して `flush()` し、画面の幅（1280 → 900）と文字の大きさ（100% → 150%）を変えて、起動し直す。同じ章の（章名の表示が第2章）、同じ目印が画面に見える。通知は0件。起動し直したあと、`flush()` しても、保存された位置は、変わらない（復元の途中の通知を、保存しない）。
  - 復元のあとの組み直し（AC-13）：復元したあとで、文字の大きさと画面の幅を、続けて変える。目印は、画面に見え続け、`flush()` しても、保存された位置は、変わらない（`layout` を、保存しない）。
  - 無効な位置（AC-29）：解釈できない文字列と、存在しない章の2通り。本は開き（結果が成功）、本の最初の段落が見え、通知が1件（`POSITION_RESTORE_FAILED`）。`flush()` しても、保存された位置は、元の（無効な）ままで、仮の位置で上書きされない。利用者が「進む」と、新しい位置（有効な CFI）に置き換わり、通知は残る（利用者が閉じるまで）。
  - 自動の保存（AC-13）：開いて「進む」と、待ち時間のあとで、通常終了を待たずに、保存される（本物のタイマー。待つのは、保存が現れるまで）。保存された位置は、読書のストアの、最後の位置と同じ。
  - 蔵書へ戻る（AC-13）：目印へ移動して、蔵書へ戻る（`backToLibrary`）と、待ち時間を待たずに保存される。もう一度開くと、同じ目印が画面に見える（同じアプリの中で、閉じて、開き直す）。
- **ここでは確かめないこと：** 実際のファイルへの保存と復元（AC-13 の E2E。M3-12b。§5.41）。終了時の保存待ち、強制終了（AC-13・AC-25 の E2E。M2-06・R2）。縦書きの本の復元（エンジン契約試験が、SP-02 の条件で確かめている。§5.4）。位置不明の注釈（AC-29 の後半。R2）。通知帯の表示（M3-15）。保存の失敗のとき（§5.10 の単体試験）。

### 5.12 読書のキー割り当ての単体試験（M3-10a）

読書のキー割り当ての規則（`readerKeyAction`、詳細設計§11.6）を、単体試験（コンポーネントテスト）で確かめる。純粋な関数なので、偽物は要らない。キーを押す画面からの確認は M3-10b（UI 試験）。

- `tests/unit/reader-keys.test.ts`（80件）：
  - 進む・戻るの向き：UI設計書§6.3 の表の行を、そのまま並べる（横書き・左開き〔`ltr`・`default`〕・右開き〔`rtl`〕、頁をめくる・スクロール、縦書き〔`rtl`・`ltr`・`default`。ページ進行方向が `ltr` の縦書きでも、右から左〕）。矢印、`Space`・`PageDown`、`Shift`＋`Space`・`PageUp`。`Shift` を足した矢印・`PageDown`・`PageUp` は、割り当てなし。
  - 少しずつ動く：横書きのスクロール表示の `↓`・`↑`。頁をめくる表示と縦書きは、割り当てなし。
  - キーを受けた要素（`text`・`widget`・`control`・`other`）と、本が表示されていない状態（`null`）：`text`・`widget` と `null` では、本文を動かさない。`control` では、`Space` は部品に任せ、矢印・`PageDown`・`PageUp` は本文を動かす。
  - `Cmd` のキー：次の章・前の章、パネル 4 つ、検索、しおり、設定、文字の大きさ 3 つ、蔵書へ戻る。US 配列と JIS 配列の `=`・`+`、Caps Lock の大文字、`Shift` つき、割り当てのない組み合わせ。本の状態と、キーを受けた要素に関係しないこと。
  - `Esc`、`Alt`・`Ctrl`：`Esc` は、どの要素でも閉じる操作。`Alt`・`Ctrl` が押されていれば、割り当てなし。
  - 型：規則の型（`axis`・`flow`・パネル）が、ポート・ストアの型（`WritingAxis`・`EngineFlow`・`ReaderPanel`）と、同じ値の並びであること（互いに代入できる）。`domain` が `application`・`state` を import できないので、写した型の食い違いを、ここで見つける。
- `tests/unit/reader-keys.prop.test.ts`（8件。1000回ずつ）：←と→の対称（片方が進む、もう片方が戻る）、縦書きの結果が、ページ進行方向と表示方式に関係しないこと、`Alt`・`Ctrl` のとき割り当てなし、本が表示されていないとき・文字入力の欄のとき割り当てなし、`Cmd` のキーが状況に関係しないこと、`Space`・`Shift`＋`Space`、同じ入力には同じ結果。
- ミューテーション解析（使い捨てのコピーにだけ書く）：49 通りの変異（入口の条件、`Cmd` のキーの表、進む・戻るの向き、少しずつ動く条件）を、すべて検出した。
- **ここでは確かめないこと：** キーを受ける配線（`KeyboardEvent` から `KeyInput` への変換、要素の種類の判定、`isComposing`、操作をサービスにつなぐこと。M3-10b の UI 試験）。本の中（iframe）で押されたキーをホストへ届けること（M3-10e が、エンジン契約試験〔§5.6〕と、§5.13 の UI 試験で確かめた）。横書きのスクロール表示で、実際に少しずつ動くこと（M3-10f）。

### 5.13 読書のキー操作の配線の試験（M3-10b）

キーを押すと、頁がめくれる。規則（§5.12）を、画面につなぐ部分（`ReaderService.move`、`ui/reader-keys.ts`、`ReaderScreen`）を確かめる。

- 単体試験（コンポーネントテスト。`tests/unit/reader-service.test.ts` に足す 13件）：`ReaderService.move`。本が開いていないとき（一度も開いていない・開いている最中・閉じ始めたあと・閉じたあと）は、待たずに捨て、エンジンも作らない。4つの移動が、エンジンの同名の操作になる。前の移動が終わっていない間の呼び出しは、種類を問わず、待たずに捨て、終わったあとは動く。エンジンが例外を出したら（結果を返す場合も、その場で出す場合も）、`sink.failed`（`ENGINE`）で知らせ、呼んだ側へは例外を返さず、そのあとの移動も動く。別の本を開き直したあとも動く。
- 単体試験（`tests/unit/ui-reader-keys.test.ts`、122件）：`keyTargetOf`（要素の種類の表〔詳細設計§11.5〕の全行と、要素でないもの）、`keyInputOf`（修飾キーを取り違えない）、`keyLayoutOf`（本の文書が表示されていない → `null`、縦書きは、設定に関わらずスクロール、ページ進行方向はそのまま）、`installReaderKeys`（4つの操作と、目次のパネルの開閉〔M3-11a〕のつなぎ、`preventDefault`、聞き始め・やめる、押したときの本の表示で向きを決めること、`isComposing`・`defaultPrevented`・文字入力の欄・部品・本の文書がないときの無視、`Cmd`・`Alt`・`Ctrl` つきの矢印は残すこと、つないでいない操作は何もしないこと）。ブラウザは使わない（`document`・要素・イベントは、必要な項目だけの作り物）。
- UI 試験（コンポーネント統合テスト。`tests/ui/reader-keys.spec.ts`、12件。`@AC-04`・`@AC-10`・`@AC-28`）：本の画面で、実際にキーを押して、本文が動くことを確かめる。窓口が作ったエンジンの移動の4つに、呼ばれたことと終わったことを数える見張りをつけ、「動かなかったこと」は、エンジンが呼ばれなかったことと、本文が動かないことの両方で確かめる。
  - 横書き・頁をめくる表示（F-03）：`→`・`Space`・`PageDown` で本文が左へ動いて次の頁になり、`←`・`Shift`＋`Space`・`PageUp` で、元の頁に戻る。横書き・スクロール表示（設定を `scrolled` にした F-03）：同じキーで、本文が上へ動いて進み、戻る。
  - 縦書き（F-04。ページ進行方向は `rtl`）：`←`・`Space`・`PageDown` で本文が右へ動いて進み、`→`・`Shift`＋`Space`・`PageUp` で戻る。右開きの横書き（F-06）：`←` で進み、`→` で戻る（画面内の先頭の段落が、論理順に変わる）。
  - `Cmd`＋`]`・`Cmd`＋`[`：次の章の先頭・前の章の先頭。
  - 受けたキーは、ブラウザの既定の動作を止め（`preventDefault`）、つないでいないキー（`Cmd`＋`2`・`Esc`）は止めない。
  - 動かない場合：文字の入力欄にフォーカスがあるとき（`Space` は文字として入る）、`Cmd`・`Alt`・`Ctrl` を押した矢印、変換中（`isComposing`）のキー、蔵書の画面（本を閉じたあと）。
  - ボタンにフォーカスがあるとき：`→` は頁をめくり、フォーカスはボタンに残る。`Space` は、ボタンを押し（蔵書の画面に戻る）、頁はめくらない。
  - 本の中（iframe）にフォーカスがあるとき（M3-10e。2件を足した）：本文の段落を、実際にクリックして、本の文書がフォーカスを持つことを確かめてから、キーを押す。横書き（F-03。頁をめくる表示）：`→`・`←`・`Space`・`Shift`＋`Space` で頁がめくれ・戻り、`Cmd`＋`]` で次の章へ移る。ホストの `window` に、キーが1回ずつ届き、どれも、ブラウザの既定の動作が止められている。縦書き（F-04）：`←` で進み（本文が右へ動く）、`→` で戻る。
- ミューテーション解析（使い捨てのコピーにだけ書く）：83 通りの変異（要素の種類の表、`role` の読み方、`keyLayoutOf`、操作のつなぎ、`isComposing`・`preventDefault`、聞き始め・やめる、`move` の守り、`ReaderScreen` の組み込み）のうち、79 通りを検出した。残る4通りは、結果が変わらない変更（本が開いていれば、エンジンは必ずある。エンジンを作り直す呼び出しは、同じエンジンを返す。型を絞る目的の `in` の確認。失敗の知らせが例外を出さない限り、動いている印を戻す位置が変わっても同じ）。
- **ここでは確かめないこと：** 本文を少しずつ動かすこと（M3-10f）。パネル・しおり・文字の大きさ・`Esc` のつなぎ（それぞれのタスク）。フォーカスの順序とコントラスト（M3-10c・M3-10d）。実際の Electron での確認（システムテスト〔E2E〕。本を開ける Electron 用のポートが入ってから）。本の端で「進む」を押したときの例外（#107。アダプタの仕事）。

### 5.14 目次パネルの UI 試験と画像比較（M3-11a・M3-11b）

目次パネル（S-02a）を、読書の画面を組み立てた状態で確かめる。足場は §5.7 と同じ `tests/ui/support/reader-app.ts`。目次の期待値は、合成EPUBの期待値の JSON（`loadExpectedBook`）から読む（試験の対象のコードに頼らない）。

- **単体試験（コンポーネントテスト。`tests/unit/reader-service.test.ts` に足す 12件。M3-11b）：** `ReaderService.goToHref`。本が開いていれば、渡した href を、エンジンの `goToHref` へ、そのまま1回渡す。本が開いていないとき（一度も開いていない〔エンジンも作らない〕・開いている最中・閉じ始めたあと・閉じたあと）は、待たずに捨てる。エンジンが `err` を返したら、その `AppError` を、例外を出したら（拒否も、その場で投げるのも）`ENGINE` の失敗にして、`sink.failed` で知らせ、呼んだ側へは例外を返さない。成功は、何も知らせない。前の `goToHref` や `move` が終わっていなくても、捨てず、呼んだ順にエンジンへ渡す。失敗のあとも、別の本を開き直したあとも、動く。
- **UI 試験（コンポーネント統合テスト。`tests/ui/reader-toc.spec.ts`。`@AC-11`）：**
  - 開閉：本を開いた直後は、パネルが無く（`reader-panel` が0個）、［目次］が押されていない。［目次］を押すと、`reader-panel`（`data-panel="toc"`）が出て、ボタンが押された状態になる。もう一度押すと、閉じる。キー `Cmd+1` でも、同じように開閉する（文字の入力欄の中でも）。
  - 階層（F-03。第2章に3つの節）：項目が、期待値の JSON どおりの名前・順序・階層（`data-depth`。章が 1、節が 2）で並ぶ。入れ子の一覧になっている（節は、第2章の項目の中）。パネルの枠（`aside`）と項目の一覧（`nav`）に、「目次」という名前がある。
  - 現在の章：本を開いた直後は、第1章の項目だけが `aria-current="true"`。次の章へ移ると、第2章の項目だけに移る。節の見出しの位置へ移ると、その節の項目だけになる（章名が節の名前になるため）。強調は、太字と左の線（計算済みスタイル）。同じ名前の項目が複数あるときは、読む順（親が先）で最初の1つだけ。
  - 空：目次が空のとき（読書のストアの `toc` を空にして確かめる）、「目次がありません」が出て、項目は0個。
  - 位置（計算済みの矩形）：パネルは、幅 320px で、画面の右端に接し、上端は上部バーの下端、下端は下部の進捗の上端。本文の領域の矩形は、開閉の前後で同じ（縮めない）。パネルの中央で、いちばん上にある要素は、パネルの中のもの（本文の下に隠れない）。長い目次（80項目）でも、上端・下端は変わらず、パネルの中でスクロールする。
  - 色（ダーク）：パネルの背景が `--color-surface`、文字が `--color-text`、現在の章の線が `--color-accent`。文字と背景の比が 4.5 以上。
  - 開いている間も本文は読める：パネルを開いたまま、`→`（キー）で頁がめくれる。
  - 中身が無い種類のパネル（`togglePanel('bookmarks')`）：状態は変わるが、`reader-panel` は出ない。ほかのパネルのキー（`Cmd+2`〜`Cmd+4`）は、まだつないでいない（状態を変えず、キーを止めない）。
  - 項目を選ぶと移動する（M3-11b。F-03）：第2章の、2つの節（2.2・2.3）を、順にクリックすると、そのたびに、節の最初の段落が画面に出て（期待値の JSON の `paragraphId`）、章の最初の段落は出ない。階層（名前・順序・`data-depth`）は変わらず、パネルは開いたまま。移動が終わるのは、節の最初の段落が画面に出たことで待つ（位置の通知の章名では待たない）。2.1 は、章の最初の頁にあり、移動しても頁が変わらないので、この試験では使わない。章の項目（第3章）を選ぶと、章の最初の段落が画面に出る。本にない場所を指す項目（目次を、本にない href の1項目に差し替えて確かめる）を選ぶと、`NOT_FOUND` の通知が出て、本文は動かず、パネルは開いたまま。すべての項目が、ボタン（`role=button`）で、フォーカスすると、フォーカス枠（`--color-accent` の2pxの実線）が出て、`Enter` で移動する。ボタンでも、見た目は、ふつうの文字のまま（上・右・下の枠が無い、左の線は 3px、左そろえ、余白、文字の大きさ・字体・太さはパネルから引き継ぐ）で、項目の幅は一覧の1行いっぱいに広がり、文字のない右端を押しても選べる。3つのテーマで、項目の文字がテーマの文字色、背景が透明（ボタンの既定の色にならない）。マウスで押しても、項目にフォーカスは移らず（`Space` で読み進められる）、`Space` で頁がめくれて、選んだ場所へは、戻らない。
- **画像比較（`tests/ui/reader-toc.vrt.spec.ts`。基準画像は、CI の専用ジョブで作る。§5.2・§5.8）：** UI設計書§9.1 の「S-02a〜e 各パネル：ダーク、項目あり・空の状態」のうち、目次パネル。F-03 を開き、第2章の先頭へ移って（現在の章が、第2章の項目）、パネルを開いた画面全体（`reader-toc-dark.png`）と、目次が空の画面（`reader-toc-empty-dark.png`）。パネルは、キー `Cmd+1` で開く（［目次］を押すと、押したあとのフォーカスの輪やマウスが重なった見た目が画像に写り、OS・ブラウザの版で変わりうるため。ボタンの押し方は、UI 試験が確かめる）。撮る前に、§5.8 と同じ確かめをする：同梱のフォントだけで描かれていること（パネルの字を含む。パネルを開いたあとで聞く）、位置（パネルが右端に幅 320px で、上部バーと下部の進捗の間。本文の領域は縮まない）、計算済みスタイル（パネルの背景と文字がダークの値）、状態（現在の章の項目が第2章の1つだけ・本文が第2章の先頭、空のときは項目が0個）。上部バーに［目次］ボタンが加わるので、読書の画面（S-02。§5.8）の基準画像も、このタスクの変更で変わる。同じプルリクエストで、CI の専用ジョブが、すべて作り直す。
- **ここでは確かめないこと：** 現在の章の強調が、選んだ項目に移ること（位置の通知の章名で決まり、別の章から節へ移ったあとは、ずれることがある。#183）。選んだあとの位置の保存（`jump` の通知を保存することは、`tests/unit/position-saver.test.ts` が確かめている）。フォーカスの移動・閉じ込め・`Esc`（M3-10c）。ほかのパネル（しおり・注釈・検索・表示）。

### 5.15 原子的な書き込みと書き込みキューの単体試験（M2-02）

保存の土台（詳細設計§8.2・§8.3）を、mainの単体試験（MT。`tests/main/`）で確かめる。一時フォルダに、実際のファイルを作る。失敗は、`AtomicFs`（詳細設計§8.2）を差し替えて起こす（実際にディスクを埋めない。§7.3）。AC は持たない（NFR-09 の土台。AC-24〜26 の強制終了の試験は、これを使う M2-08〜M2-10）。

- **`tests/main/storage-atomic-write.test.ts`：**
  - 書く：新しいファイルができる（文字列は UTF-8、バイト列はそのまま、空の中身、日本語の名前、約 4 MiB の中身）。置き換えると、中身が新しくなる。置き換え先を指す一時ファイルの名前は、同じフォルダの `.<名前>.<16桁の16進>.tmp`。
  - 順序：作る → 書く → `fsync` → 閉じる → `rename` → フォルダの `fsync`（差し替えた `fs` の呼び出しの記録）。成功したとき、`remove` は呼ばず、同じフォルダに一時ファイルが残らない。
  - 失敗の注入（作る・書く・`fsync`・閉じる・`rename` の、それぞれ）：戻り値が失敗。置き換え先の、元の中身は変わらない。一時ファイルは、消えている。作るのが失敗したとき（まだ、ない。同じ名前が、すでにあった場合を含む）は、`remove` を呼ばない。
  - 失敗の種類：`ENOSPC` → `DISK_FULL`、`EACCES`・`EPERM` → `PERMISSION_DENIED`、`EIO`・`EROFS`・`EDQUOT`・`ENOENT`・`code` のない例外・例外でない値 → `IO`。`detail` は、`code` の文字列だけ（なければ `UNKNOWN`。大文字と数字と `_` の語でないものも `UNKNOWN`）。メッセージ（パスを含む）は入れない。
  - 後始末と、フォルダの `fsync`：`remove` が失敗しても、元の失敗を返す（`remove` の失敗で、隠さない）。フォルダの `fsync` が失敗しても、成功を返し、置き換えは済んでいる。
  - 実ファイルの失敗：親フォルダがない → `IO`（`ENOENT`）。置き換え先が、フォルダ → `IO`。どちらも、一時ファイルが残らず、フォルダは、そのまま。
  - 同時の書き込み：同じファイルへ、20 個を同時に書くと、最後の中身は、どれか1つの完全な中身（混ざらない）で、一時ファイルが残らない。
  - 既定の実装（`nodeAtomicFs`）：同じ名前のファイルがあれば、作るのが失敗する（`EEXIST`）。ないファイルを消してもよい。フォルダを `fsync` できる（ないフォルダは失敗）。
  - `isAtomicTempName`（M2-03b で足す）：`writeFileAtomic` が作る一時ファイルの名前（`createExclusive` の引数から取り出す）は、`true`。先頭が `.` でない、乱数が 16 桁の16進でない（15 桁・17 桁・大文字・16 進でない文字）、乱数の前・`.tmp` の前が `.` でない（別の文字）、末尾が `.tmp` でない、基本の名前がない、のとき、`false`。
- **`tests/main/storage-write-queue.test.ts`：**
  - 同じキー：呼んだ順に、前の処理が終わってから、1つずつ始まる（開始と終了の記録）。10 個でも順序が保たれる。先の処理が終わったあとに足した処理も、まだ動いている処理のあとに動く。違うキー：互いを待たない（片方が終わらなくても、もう片方が終わる）。キーは、文字列として完全に一致したものだけが同じ。
  - 結果：処理の値が返る。処理が拒否されても、その場で投げても、同じ例外で `run` が拒否され、同じキーのあとの処理は動く。
  - `drain`：処理がなければ、すぐ終わる。動いている処理と待っている処理（複数のキー）が終わるまで終わらない。待つあいだに足した処理も待つ。処理が失敗しても、拒否されない。同時に2回呼んでも、両方が終わる。終わったあとも、キューは使える。空になったキーの記録を残さない（残ると、`drain` が終わらない）。
- **ここでは確かめないこと：** 実Electron で、容量不足・権限不足を起こすこと（`READER_TEST_FS_FAIL`。M4-06）。強制終了の地点（`import:*`・`delete:*`・`userdata:*`。M2-08〜M2-10）。`fsync` が、電源を切ったあとにも中身を残すこと（自動試験では起こせない。呼ぶ順序と、失敗の扱いだけを、差し替えた `fs` で確かめる。既定の実装が、ファイルとフォルダの `fsync` を呼ぶこと自体は、試験で見えない）。

### 5.16 データフォルダの初期化と検証の単体試験（M2-03a）

データフォルダ（詳細設計§8.1・§8.5 の 1・2）を、mainの単体試験（MT。`tests/main/`）と、共有の検証関数の単体試験（UT。`tests/unit/`）で確かめる。一時フォルダに、実際のファイルを作る。書き込みの失敗は、`AtomicFs`（詳細設計§8.2）を差し替えて起こす。AC は持たない（NFR-09 の土台。強制終了の試験は M2-08〜M2-10）。

- **`tests/unit/ids.test.ts`（足す）：**
  - `parseGenerationId`：規則に合う例（先頭・末尾の境界を含む）が通る。文字列でない値、大文字の16進、桁の違い、`Z` や `T` の欠け、前後の余分な文字（改行を含む）、`.`・`/`・`\`・空白・`..` を含む値が、断られる。`detail` に、入力の値が入らない。
  - `parseIsoDateTime`：`Z`・`±hh:mm`・小数の秒つきが通る。タイムゾーンなし、日付だけ、区切りが空白、13月・25時、前後の余分な文字、文字列でない値が、断られる。2月30日は通る（詳細設計§4.1 の決定）。
- **`tests/main/storage-data-files.test.ts`：**
  - 版の検査（`checkSchemaVersion`）：現在の版は通る。大きい版は `SCHEMA_UNKNOWN`。0・負・小数・文字列・欠けは `VALIDATION`。
  - `parseActiveFile`・`parseMetaFile`：正しい形が通り、知らない項目は捨てられる。項目の欠け・型の違い・`generationId` の規則違反（`..` を含む）・日時の不正が断られる。
  - `parseBook`：正しい形（表紙あり・なし、著者 0 件、`lastOpenedAt` あり・なし）が通る。各項目の型の違い、`coverPath` の形（別の本の `id`・`..`・規則にない拡張子・先頭の `/`）、`fileSize` の負・小数・`NaN`、`pageProgressionDirection` の規則違反が断られる。
  - `parseLibraryFile`：空の `books` が通る。`books` が配列でない、1 件の不正、同じ `id` の重複が断られる。
- **`tests/main/storage-data-folder.test.ts`：**
  - 初期化：`root` がなくても、`root`・`sets/`・世代のフォルダを作り、`meta.json`・`library.json`（空）・`settings.json`（`DEFAULT_SETTINGS`）・`books/`・`userdata/`・`active.json` を置く。JSON はインデント 2 と末尾の改行。戻り値の `generationRoot`・`library` が、実際のファイルと一致する。書く順序は、`active.json` が最後（差し替えた `fs` の記録）。
  - 同じ名前の世代のフォルダがすでにあるときは、作り直さず、失敗にする（世代のフォルダは、再帰せずに作る。自分のものではないフォルダを、消さない）。データフォルダの場所が、ふつうのファイルのときは、`IO`（何も壊さない）。世代 ID と日時を決める関数を渡さなければ、既定の作りかた（規則に合う ID、いまの時刻）を使う。
  - 2 回目：同じ世代を開く。新しい世代を作らない。ファイルを変えない。
  - 途中の終わり：`active.json` の書き込みの前に失敗すると、`active.json` がなく、世代のフォルダも消えている（`DISK_FULL`・`PERMISSION_DENIED`・`IO` の対応を含む）。途中で終わった世代（`active.json` なし。フォルダだけ、`meta.json` だけ、本も userdata もない）が残っていても、新しく初期化できる。
  - 初期化してよいのは空のときだけ：`active.json` がなく、本・userdata を持つ世代、`library.json` が読めない世代があるとき、`ACTIVE_MISSING` を返し、何も作らず、何も消さない。世代の名前でないもの（`.DS_Store`、`e2e` など）は、数えない。
  - 検査：`active.json` が、壊れた JSON・形の違い・規則に合わない世代 ID（`../x` を含む）・指す世代がない、`meta.json`・`library.json` が、ない・壊れている・形が違う・同じ `id` が重複、のそれぞれで、`IO` と決まった `detail` を返し、フォルダの中身が、前と変わらない。指す世代が、フォルダでなくファイルのときも、`GENERATION_MISSING`。`sets` がファイル、`active.json` がフォルダのときは、確かめられないので、読み書きの失敗（`ENOTDIR`・`EISDIR` の `detail`）として `IO`（何も変えない）。
  - `SCHEMA_UNKNOWN`：`active.json`・`meta.json`・`library.json` のどれかが新しい版のとき、`SCHEMA_UNKNOWN` を返し、フォルダの中身が、前と変わらない。
  - 世代 ID：既定の作りかたは、規則に合い、日時（UTC。日本時間の午前でも、前の日の UTC になる）と乱数が入る（同じ日時でも、乱数で変わる。先頭が 0 のバイトも 2 桁で書く）。
- **ここでは確かめないこと：** 回収（M2-03b）。強制終了の地点（M2-03c、M2-08〜M2-10）。実Electronでの起動（`main/index.ts` への配線は M2-04。§5.29）。`settings.json`・`userdata` の検査（M2-10）。

### 5.17 起動時の回収の単体試験（M2-03b）

起動時の回収（詳細設計§8.5 の 3・4）を、mainの単体試験（MT。`tests/main/storage-recovery.test.ts`）で確かめる。一時フォルダに、`openDataFolder` で作ったデータフォルダへ、実際のファイル・フォルダで「残りもの」を手で足してから、回収する。消す操作・一覧を読む操作の失敗は、`removePath`・`listDirectory` を差し替えて起こす。AC は持たない（NFR-09 の土台。取り込み・削除・userdata の強制終了のあとに、残りものが消えることは、M2-08〜M2-10 の試験が確かめる）。

- **`recoverDataFolder`：**
  - 索引に載らない `books/<id>/` を消し、載っている本のフォルダ（中身ごと）は残す。索引に載らない `userdata/<id>.json` を消し、載っている本の userdata は残す。
  - 残った一時ファイルを、`ReaderData/` の直下、有効世代の直下、`userdata/`、索引に載る本のフォルダから消す。一時ファイルの名前でないもの（先頭が `.` でない、乱数の桁が違う）は、同じフォルダにあっても残す。
  - `work/` の中身（ファイル・フォルダ・リンク）を消し、`work/` は残す。`work/` がないとき、ファイルのとき、リンクのときは、何もしない（リンク先を消さない）。
  - 有効でない世代（世代の名前のフォルダ）を消し、有効世代は残す。世代の名前でないもの（`.DS_Store`・`e2e`）は残す。
  - 知らない名前・違う型のものは消さない：`books/`・`userdata/` の中の規則に合わない名前、フォルダであるべき名前のファイル、ファイルであるべき名前のフォルダ。索引に載る本のフォルダの中の、本体・表紙・知らないファイル。
  - シンボリックリンクは、たどらず、消さない：`books/<索引にない id>`・`sets/<世代の名前>` が、外のフォルダへのリンクのとき、リンクも、リンク先の中身も残る。有効世代のフォルダ自体がリンクのとき、何も消さない。`sets/` がリンクのとき（リンク先に、有効世代と、残りものがある）も、何も消さない。有効世代の `books/`・`userdata/` が、外のフォルダへのリンクのとき、リンク先を読まず、外の中身（索引にない名前、一時ファイルの名前）を消さない（`failed` に数え、ほかの残りものは消す）。データフォルダそのもの（`root`）がリンクのときは、回収する。`work/` の中のリンクは、リンクだけが消え、リンク先は残る。
  - 消せないものがあっても、ほかを消して続け、`failed` に数える。次に呼ぶと、消せるようになったものが消える（何度呼んでも、同じ結果）。何もないときは `{ removed: 0, failed: 0 }`。
  - 一覧を読めない失敗（`listDirectory` を差し替えて、`EACCES` を起こす）も、`failed` に数え、ほかを続ける。次に呼ぶと回収できる。フォルダが消えていた失敗（`ENOENT`）は、数えない。
- **`openDataFolder`（回収を呼ぶ）：**
  - 開くとき（有効世代がある）と、初期化のあとに、回収する。戻り値の `recovery` に、件数が入る。
  - 検証できない状態（`active.json` が壊れている、指す世代がない、`meta.json`・`library.json` が壊れている、新しい版〔`SCHEMA_UNKNOWN`〕、`ACTIVE_MISSING`）では、索引にない本・別の世代・`work/` の中身・一時ファイルがあっても、何も消さない（フォルダの中身が、前と変わらない）。
  - 消す操作が、すべて失敗しても、開くのは成功し、`recovery.failed` に数える。
  - 回収で、有効世代の `active.json`・`meta.json`・`library.json`・`settings.json` と、索引に載る本・userdata は、変わらない。
- **ここでは確かめないこと：** 実際の強制終了のあとの回収（M2-08〜M2-10）。`removePath`・`listDirectory` を差し替えない、本物の権限不足（root で動く環境では、結果が変わる）。画面への通知（作らない）。

### 5.18 IPC の入力の検証の単体試験（M2-05a）

main と preload が使う、IPC の入力の検証（詳細設計§6.4）と、その部品（§4.1・§4.3・§4.4）を、単体試験（UT）と、プロパティテスト（PT。`fast-check`）で確かめる。どれも、Electron・Node.js・DOM を使わない、純粋な関数なので、`tests/unit/` に置く。AC は持たない（NFR-10・SEC-07 の土台。token と送信元の検査は、M2-05b の MT）。

- **`tests/unit/validation.test.ts`（新規）：** 検証の共通の部品（`src/shared/validation.ts`）。`isRecord`（`null`・配列は偽）、`invalid`・`inField`、`fieldOf`（自分の項目だけを読む。継承した項目は、ないものとして扱う。JSON から来た自分の `__proto__` は、値として読める）、`parseFields`（型の項目だけを持つ新しいオブジェクトを返す。知らない項目と自分の `__proto__` は写さず、プロトタイプは `Object.prototype` のまま。オブジェクトでない入力〔項目を持つ配列を含む〕は型の名前つきで断る。不正な項目は名前つきで断り、複数が不正なときは、検証の並びの先頭を報告する。`detail` に入力の値が入らない）。
- **`tests/unit/ids.test.ts`（足す）：** `parseBookmarkId`・`parseAnnotationId`。`crypto.randomUUID()` が作る形が通る。大文字（全体と、5 つのグループのうちの 1 つだけ）、バージョンが 4 でない、バリアントが 8・9・a・b でない、ハイフンの位置の違い、長さの違い、前後の空白・改行、文字列でない値が断られる。
- **`tests/unit/user-data-parse.test.ts`（新規）：** `parseReadingPosition`・`parseBookmark`・`parseHighlight`。正しい形が通り、知らない項目と `__proto__` は、返す値に写らない。各項目の型の違い、`progress` の範囲外（負、1 を超える、`NaN`、無限大）、`chapterTitle` が文字列でも `null` でもない、`color` の規則違反、`cfi`（長すぎる、形が違う、空）・`id`・日時（形が違う、存在しない日付、空）の不正が、3 つの検証関数のすべての該当する項目で、どの項目かが分かる `detail` で断られる。項目を持つ配列は、オブジェクトとして扱わず断られる。`detail` に、入力の値が入っていない。
- **`tests/unit/settings-parse.test.ts`（新規）：** `parseSettings`。既定の設定（`DEFAULT_SETTINGS`）が通る。`fontScale`・`lineHeight` は、範囲の両端と、すべての刻みが通り（足し算で作った値の、誤差つきの端を含む）、範囲の外・刻みでない値・`NaN`・無限大が断られる。刻みから外れた値は、上へも下へも（両端のすぐ外側も）断られる。`margin` は、整数で範囲内だけが通る。`theme`・`fontFamily`・`horizontalFlow` の規則違反、`schemaVersion` が、いまの版でない値が断られる。
- **`tests/unit/ipc-input.test.ts`（新規）：**
  - 経路の一覧：呼び出し 24 と通知 1。名前に重複がない。呼び出しの経路すべてに、検証関数がある（抜け・余りがない）。通知の経路すべてにも、検証関数がある（`IPC_PUSH_PARSERS`。M2-05c1 で足した）。
  - 入力のない経路（6 つ）：`undefined` だけが通り、`null`・`{}`・`0`・空文字・配列が断られる。
  - bookId を取る経路（`userdata:*` の 6、`library:markOpened`・`library:delete`・`userdata:load`）：不正な bookId（大文字、63・65 文字、`../x`、空白・改行つき、16進でない、文字列でない）が、すべて断られる。
  - 経路ごとに、正しい入力が通り、返す値が、型の項目だけの新しいオブジェクトになる（知らない項目・`__proto__` は写らない。配列の中の要素も同じ）。項目の欠け・型の違いが断られる。オブジェクトでない入力（`null`・配列・項目を持つ配列・文字列）が断られる。複数の項目が不正なときは、並びの先頭の項目の名前で断られる。
  - token を取る経路（`import:run`・`backup:export`・`backup:restore`・`file:writeText`）：形の違う token（大文字、長さ違い、文字列でない、空）、`kind` が `'token'` でないもの、空の配列が断られる。
  - `import:fromPaths`：空の配列、空文字・相対パス・NUL を含む要素・文字列でない要素が断られる。
  - `backup:pickSave`・`file:pickSave`：空、`/`・`\`・制御文字を含む名前、255 文字を超える名前が断られる（ちょうどの長さは通る）。`kind` が `'markdown'` でない値が断られる。
  - `shell:openExternal`：`http:`・`https:` が通り、返すのは `URL.href`（途中の改行・タブが取り除かれる）。`file:`・`javascript:`・`data:`・`ftp:`・`app:`・相対 URL・読めない文字列・2048 文字を超える長さが断られる（ちょうどの長さは通る）。
  - `lifecycle:flushDone`：1 以上の整数が通り、0・負・小数・`NaN`・文字列が断られる。
  - `lifecycle:flushRequest`（main から画面への通知。M2-05c1 で足した `parseIpcPush`）：`requestId` が、`lifecycle:flushDone` と同じ規則（1 以上の整数だけが通り、0・負・小数・`NaN`・無限大・安全な整数の上限を超える値・文字列・`null`・欠けが断られる）。通ったときは、`requestId` だけを写した新しいオブジェクト（知らない項目と `__proto__` は写さない）。オブジェクトでない値（`null`・`undefined`・配列・文字列・数・真偽）は断られ、`detail` に入力の値が入らない。
  - 失敗は、すべて `VALIDATION` で、`detail` が入力の値を含まない（入力に目印の文字列を入れて確かめる）。
  - 上限の値（ファイル名 255、外部リンク 2048）は、設計書の値を試験に書いて、定数と同じことを確かめる（定数をそのまま使うと、定数を書き換えても、境界の試験が一緒に動いて通ってしまう）。
- **`tests/unit/ipc-input.prop.test.ts`（新規、PT）：** 任意の値（`fc.anything()`）を、すべての経路の検証関数に渡しても（通知の検証関数 `parseIpcPush` も同じ）、例外を投げず、`Result` を返す。通ったときは、その入力から作った、決まった形の値になる（`bookId` が、`^[0-9a-f]{64}$`）。
- **ここでは確かめないこと：** token の発行・消費・期限・用途（M2-05b の MT）。送信元の検査（M2-05b）。実Electronでの呼び出し（M2-05c2 の E2E）。処理の中身（M2-07〜M2-10）。

### 5.19 IPC の受け口の単体試験（M2-05b）

main の受け口（詳細設計§6.5）を、mainの単体試験（MT。`tests/main/`）で確かめる。Electron は起こさず、使う部分だけの偽物（`ipcMain`・`event`・時計・乱数）を渡す。

- **`tests/main/ipc-token-registry.test.ts`（新規）：** token の登録簿。
  - 発行：token が `TOKEN_PATTERN` に合い、`randomBytes` が `TOKEN_BYTES` を引数に呼ばれ、渡した乱数の 16 進になる。本物の `crypto.randomBytes` で 1,000 個作ると、すべて形に合い、重複がない。乱数の長さが違う（15・17 バイト）と、例外を投げる。
  - 消費：`consume` が、記録したパスを返す。2 回目は `token: 発行の記録にない`（使い捨て）。発行していない token（形は正しい）と、別の登録簿で発行した token は断る。
  - 期限：発行から `TOKEN_TTL_MS` より 1 ミリ秒短いあいだは通り、ちょうど `TOKEN_TTL_MS` で `token: 期限切れ`。期限切れは、記録を消す（次に呼ぶと `発行の記録にない`）。期限の値は、設計書の 60,000 を試験に書いて、定数と同じことを確かめる。
  - 用途：4 つの用途の、違う組み合わせのすべてで、`token: 用途が違う` で断り、記録を消さない（そのあと、正しい用途で通る）。
  - 掃除：期限切れの記録は、次に `issue` したときに、まとめて消える（`recordCount()` で数える。期限内のものは残る。ちょうど期限のものも消える）。`consume` は、触れた token の記録だけを消す（使ったとき、期限切れのとき。用途が違うときは消さない）。
  - 複数の token は、互いに独立：1 つを消費しても、ほかは使える。同じパスで 2 回発行した token は、別々に使える。
- **`tests/main/ipc-sender.test.ts`（新規）：** 送信元の検査と `isTrustedPageUrl`。
  - 信頼する：メインウインドウ（id が一致）の最上位のフレームで、URL が `app://ui/` 配下のページ。
  - 断る：`senderFrame` が `null`、`sender.id` が違う、`trustedContentsId()` が `null`（ウインドウがない）、`parent` がある（iframe。URL が `app://ui/…` でも）、URL が、`app://ui.example.com/`・`app://ui@example.com/`・`app://ui:8080/`・`app://book/…`・`app://cover/…`・`blob:app://ui/…`・`about:blank`・`https://example.com/`・`file:///…`・`data:…`・解析できない文字列・空文字。
  - 開発サーバー：`devServerOrigin` があるとき、そのページ（スキーム・ホスト・ポートが一致）を信頼し、別のポート・別のホスト・認証情報つき・`ws:` を断る。`devServerOrigin` が `null` のときは、開発サーバーのページも断る。
  - `isTrustedPageUrl` は、同じ入力に対して、`isAllowedNavigation(url, true, devServerOrigin)` と同じ答えを返す（表で突き合わせる）。
- **`tests/main/ipc-register.test.ts`（新規）：** 経路の登録。
  - 処理を渡した経路だけが、`handle` に登録される。24 経路すべてを渡すと、24 登録（`IPC_INVOKE_CHANNELS` と一致）。
  - 流れ：送信元が信頼できないとき、入力の検証にも処理にも進まず、`VALIDATION`（`detail` が `sender:` で始まる）。引数が 2 個以上のとき、`VALIDATION`（`args:`）。入力が不正なとき、検証の失敗がそのまま返り、処理は呼ばれない。正しい入力なら、処理が、検証関数の返した新しい入力（知らない項目が落ちたもの）で、1 回だけ呼ばれ、処理の結果がそのまま返る。入力のない経路は、引数なしと `undefined` で通り、`null` は断る。
  - 順序：送信元が先（送信元も入力も不正なとき、`sender:`）、次に引数の数、次に入力。
  - 処理が失敗の `Result` を返すと、そのまま返る。
  - 例外：処理が、同期で投げても、非同期で失敗しても、`IO`（固定の `detail`。例外のメッセージとスタックを含まない）。`onUnexpectedError` が、経路名と元の例外で呼ばれる。投げられたものが `Error` でない値（文字列・`null`）でも同じ。`onUnexpectedError` を渡さなくても動き、`onUnexpectedError` 自身が投げても、`IO` の失敗で返る。
- **`tests/main/ipc-sec07.test.ts`（新規）：** SEC-07。本物の検証関数（M2-05a）と、本物の登録簿を、登録の部品でつなぎ、`import:run` の経路で確かめる（処理は、登録簿で token を消費するだけの、試験用の小さなもの）。
  - 正しく発行した token は、検証を通り、処理で 1 回だけ使える。
  - 形の違う token・不正な bookId・型の違う値は、検証で止まり、処理に届かない。
  - 期限切れ・使用済み・用途違い・発行していない token は、処理の中で `VALIDATION` になり、パスは返らない。
  - 信頼できない送信元からの呼び出しは、有効な token があっても止まり、token は消費されない。
- **ここでは確かめないこと：** 実Electronでの呼び出しと、`window.readerApi`（M2-05c1・M2-05c2 の E2E）。経路ごとの処理の中身（M2-07〜M2-10）。`main/index.ts` への配線（M2-05c2）。失敗した呼び出しの記録。

### 5.20 preload の窓口の試験（M2-05c1）

`window.readerApi`（詳細設計§6.3）を、2 つの層で確かめる。窓口の中身（`src/preload/reader-api.ts`）は、Electron を import しないので、偽物（`invoke`・`getPathForFile`・`onPush`）を渡して、main単体試験（MT。`tests/main/`）で確かめる。画面の世界から見える形、隔離、ファイルのパス、保存依頼への応えは、偽物では確かめられないので、実Electron（E2E）で確かめる。

- **`tests/main/preload-reader-api.test.ts`（新規、MT）：**
  - 窓口の形：関数の道筋が、設計書の 24 個だけ（関数でない項目や、`invoke` などの道具が、窓口に出ない）。経路との対応の表（22 行）と、`fromDroppedFiles`・`onFlushRequest` で 24 個になり、表が使う経路が、呼び出しの経路の一覧から `import:fromPaths`・`lifecycle:flushDone` を除いたものと一致する。窓口は、作るたびに別のもの（保存の処理の登録は、窓口ごと）。作るときに、通知（`lifecycle:flushRequest`）を 1 回だけ受け始める（保存の処理を登録しても増えない）。`reader-api.ts` は、`electron` を import しない。
  - 対応：22 個の関数それぞれが、決まった経路を、決まった payload で、1 回だけ呼ぶ（`settings.save` は、渡された設定そのものを渡す。入力のない関数も、payload は `undefined` の 1 つで、引数を省かない）。main が返した `Result` は、成功も失敗も、同じ値のまま返る。
  - 呼び出しの失敗：22 個それぞれで、呼び出しが拒否されても、同期で投げても、`IO`（固定の文言）の失敗になり、拒否されない。`Error` でない値（文字列・`undefined`・`null`・数）で拒否されても同じ。`detail` に、元のメッセージ・スタック・経路名が入らない。1 回失敗しても、次の呼び出しは動く。
  - `fromDroppedFiles`：ファイルの順にパスを取り出して `import:fromPaths` に `{ paths }` で渡し、main が返した値だけを返す（パス・ファイル名は返らない）。空の配列は、そのまま main に渡す。パスが空・取り出しが例外・`File` でない要素・配列の穴は、`VALIDATION`（`files[番号]`）で断り、先頭の失敗で止まり、main は呼ばない（`detail` に、パスもファイル名も入らない）。配列でない値（`null`・`undefined`・文字列・数・オブジェクト・配列に似たオブジェクト・集合）は、`VALIDATION`（`files`）で断り、パスの取り出しも main の呼び出しもしない。呼び出しの失敗は `IO`。
  - `onFlushRequest`：依頼を受けると、登録した処理を、すべて同時に（1 つずつ待たずに）呼び、すべてが終わってから、`lifecycle:flushDone`（`{ requestId }`）を 1 回呼ぶ。処理を呼ぶのが先。何も登録がないときも応える。どれかが拒否したとき、同期で投げたときは、応えない（ほかの処理は呼ばれる。例外も未処理の拒否も出ない）。そのあとの依頼には、普通に応える。解除した処理は呼ばれず、応えは続き、2 回解除しても害がない。同じ関数を 2 回登録すると 2 回呼ばれ、片方の解除でもう片方が残る。不正な通知（オブジェクトでない値、`requestId` の規則違反）は無視する（処理を呼ばず、応えない）。通知の余計な項目は使わない。依頼が重なっても、依頼ごとに、自分の `requestId` で応える。`flushDone` の呼び出しが失敗しても（拒否、同期の例外、失敗の `Result`）、例外も未処理の拒否も出ない。処理は、引数なしで呼ばれる。
- **`tests/e2e/preload-api.spec.ts`（新規、E2E。`@env`）：** 試験用ビルドの本物の窓で確かめる。`launchReaderApp()` で起動し、main の側の処理は、試験の中で `ipcMain.handle` を置く（本番の処理が、あとから登録されても影響を受けないよう、先に `removeHandler` する）。
  - 窓口の形：画面の世界の窓口が、24 個の関数だけを持つ（関数でない項目がない）。
  - 隔離：何も読み込まない窓を、preload あり・なしで作った差が、`readerApi` だけ（本物の画面の名前は、差の取り方に使わない。アプリ自身の処理が、あとから名前を足しても、この試験が揺れない）。本物の画面に、窓口があり、`require`・`process`・`Buffer`・`ipcRenderer`・`electron`・`webUtils` などの入り口がない。
  - ファイルのパス：`<input type="file">` で選んだ本物のファイル（Playwright の `setInputFiles`）を `fromDroppedFiles` に渡すと、main の側（試験が置いた `import:fromPaths` の処理）が、本物のパスを、ファイルの順に受け取る。画面が受け取る値と、`File` の `path` に、パスはない。ファイルの配列が `contextBridge` を通ることも、ここで確かめる。
  - 呼び出しの失敗：main に処理がない経路と、構造化複製できない値（関数）で、拒否されず、`IO`（固定の文言）の `Result` になり、元のメッセージ（`No handler`・経路名）が画面に出ない。
  - 保存依頼：main が `lifecycle:flushRequest` を送ると、何も登録がなければ応え、画面が登録した処理を呼んでから応える。解除すると処理は呼ばれず、応えは続く。処理が失敗した依頼には応えず、次の依頼には応える。
  - 試験の名前の `@env`：特定の AC に対応しない、配線そのものの試験（NFR-10 の土台。AC-27 は、本の中のスクリプトの遮断で、窓口の形は対象外）。
- **ここでは確かめないこと：** main の受け口（送信元の検査・入力の検証）を、本物の `window.readerApi` からつないだ確認（M2-05c2）。保存の処理が失敗したときに、main へ伝えるか（M2-06 と UI設計 D-04 で決める。詳細設計§6.3）。経路ごとの処理の中身（M2-07〜M2-10）。画面の側のアダプタ（M3-03）。

### 5.21 main への配線の試験（M2-05c2）

IPC の受け口（詳細設計§6.5）を、`src/main/index.ts` で、起動の順序の中に配線した。本物の Electron の、本物のウインドウから、本物の `window.readerApi` を通して呼び、送信元の検査・入力の検証・処理への受け渡し・例外の扱いが、つながって動くことを確かめる。試験用ビルドだけの仕掛け（`installIpcTest`。詳細設計§7.1「IPC の処理の差し替え」）が、経路ごとの処理を、試験が差し込めるようにする。

- **`tests/main/test-hooks-ipc-handlers.test.ts`（新規、MT）：** 仕掛け（`src/main/test-hooks/ipc-handlers.ts`）。Electron を使わない。
  - 置き場所：`globalThis` に、`IPC_TEST_KEY`（`__readerIpcTest`）で置かれ、列挙されず、書き換えられない。`behaviors`・`calls`・`errors` は、最初は空。同じ対象にもう一度置くと、置き換わる（前の状態には、あとの呼び出しが記録されない）。
  - `handlers`：24 経路すべてに、処理がある（経路の一覧と過不足がない）。
  - 処理の動き：入力を、経路の名前つきで `calls` に記録する（動きより前に。差し込みがあっても、本番の処理があっても）。差し込みも本番の処理もなければ、`IO`（固定の文言）の失敗。`ok`：差し込んだ値を返す（値がなければ、値のない成功）。`fail`：差し込んだ失敗を、そのまま返す。`throw`：差し込んだメッセージの例外で拒否される。差し込みは、呼ばれるたびに読む。差し込みは、その経路にだけ効く（24 経路すべてで）。差し込みが優先され、本番の処理は呼ばれない。差し込みを外すと（`delete` しても、`undefined` に戻しても）、本番の処理が、検証ずみの入力で 1 回だけ呼ばれ、その結果（成功・失敗・拒否）が、そのまま伝わる。本番の処理を渡さなかった経路は、差し込みがなければ、「処理がない」失敗を返す。
  - `onUnexpectedError`：`errors` に `{ channel, message }` を足す（`Error` のメッセージ。`Error` でない値は、文字列にして入れる）。`calls` には混ざらない。
- **`tests/main/ipc-report.test.ts`（新規、MT）：** 処理の例外のログ用の 1 行（`src/main/ipc/report.ts`）。`errorMessage`：`Error`（`TypeError` など、継承したものも）はメッセージだけ。それ以外（文字列・数・`null`・`undefined`）は、文字列にする。`createErrorReporter(write)`：経路の名前とメッセージを、改行で終わる 1 行にして、`write` に 1 回だけ渡す。スタックは書かない。呼ばれるたびに、1 行ずつ書く。
- **`scripts/build-modes.test.ts`（足す、コンポーネントテスト）：** 本番のバンドルに `__readerIpcTest`・`installIpcTest` が 1 つもなく、試験用の `main/index.js` にだけあること。
- **`tests/e2e/ipc-wiring.spec.ts`（新規、E2E。`@env`）：** 試験用ビルドの本物の窓で、`window.readerApi` の関数を呼ぶ。main の側は、補助 `reader.ipc`（`setBehavior`・`calls`・`errors`。`tests/e2e/support/reader-app.ts`）が、`app.evaluate` で `__readerIpcTest` を読み書きする。
  - 24 の経路すべてが、処理に届く：窓口の 22 の関数（引数だけで呼べるもの）の呼び出しが、それぞれの経路の処理に、窓口が送った入力のまま、順に届く（全経路に、失敗を返す動きを差し込んでおく。戻り値は、差し込んだ失敗〔`IO`〕のまま。検証が断った〔`VALIDATION`〕のではなく、処理に届いたことの確認。本番の処理が足された経路〔`library:load`・`import:*`。M2-08e1〕でも、結果は変わらない）。残る 2 つの経路は、ドロップされたファイル（`import:fromPaths`。本物の `File` から、本物のパスが、検証を通る）と、保存依頼への応答（`lifecycle:flushDone`）の試験で届く。
  - 戻り値：差し込んだ `ok` の値・`fail` の失敗が、そのまま窓口の戻り値になる。
  - 入力：入れ子の入力（注釈）と、長い日本語（10,000 文字）・改行・絵文字が、欠けも、文字化けもなく届く。不正な入力（形の違う bookId）は、`VALIDATION` で返り、処理に届かず（`calls` が空）、失敗に入力の値が入らない。`errors` も空（検証の失敗は、例外ではない）。
  - 送信元の検査：同じ preload を持つ、別のウインドウ（自アプリの `app://ui`。メインウインドウの `webContents` ではない）からの呼び出しは、`VALIDATION`（`detail` が `sender:` で始まる）で止まり、処理に届かない。そのあとも、メインウインドウからの呼び出しは通る。メインウインドウを閉じたあとは、残った別のウインドウからの呼び出しを、すべて断る（`errors` も空：閉じた窓を読んで落ちたのではない）。
  - 処理の例外：処理が投げた例外は、窓口には、固定の文言（`処理中に予期しない例外が起きた`）の `IO` の失敗で返り、元のメッセージ（パスを含む）は画面に出ない。main の記録（`errors`）には、経路名と元のメッセージが残り、main の標準エラーにも、経路名と元のメッセージが 1 行で書かれる（本番に残る、処理の失敗の唯一の手がかり）。そのあとも、次の呼び出しは通る。
  - 保存依頼：main が `lifecycle:flushRequest` を送ると、画面が登録した処理が 1 回呼ばれ、画面の応答（`lifecycle:flushDone`）が、検証を通って、処理に届く。
  - 試験は、経路ごとに動きを差し込むので、本番の処理が足されたあとも（M2-07〜M2-10）、差し込んだ動きが優先され、結果は変わらない。
  - 起動のときの呼び出し（M3-03b から。画面が、起動のとき、蔵書の読み込み `library:load` を 1 回呼ぶ）：起動の補助が、記録に入るのを待って、記録から外してから、試験に渡す（詳細設計§15）。この試験が比べる呼び出しの記録は、試験が起こした呼び出しだけになる。
- **ここでは確かめないこと：** 経路ごとの処理の中身（M2-07〜M2-10）。送信元が、メインウインドウでも、最上位でないフレーム・自アプリ以外のページである場合（部品の試験〔§5.19〕が、偽物の `event` で確かめる。実Electronでは、preload が最上位のフレームにだけ付くので、画面の側から、その呼び出しを作れない）。登録の順序（ウインドウより前）だけを取り出した確認（順序を入れ替えても、画面を読み込んだあとの呼び出しは通るので、実Electronの試験では見分けられない。起動の順序は、`main/index.ts` の並びと、設計書§7.1 で守る）。開発用サーバーの URL の配線（`createSenderCheck` に渡す `devServerOrigin`）：試験用ビルドは開発用サーバーを使わず、値がいつも `null` なので、実Electronの試験では、渡す値を取り違えても見分けられない。値の取り出し元は型（`string | null`）で守り、この値を使った判定そのものは、部品の試験〔§5.19〕が確かめる。試験用の差し込みに、本番の処理を渡していること（`installIpcTest(globalThis, productionHandlers)`）：本番の処理が空の間は、渡さなくても結果が変わらない。差し込みの部品が、本番の処理を呼ぶことは、部品の試験が確かめている。配線のほうは、M2-07 が本番の処理を足したとき、その実Electronの試験が、差し込みなしで本番の処理に届くことで確かめる。

### 5.22 ZIP の読み出しの試験（M2-07b）

詳細設計§9.5 の部品（`src/main/import/`）の単体試験（MT）。Electron を使わない。ZIP は、試験の補助 `tests/main/support/zip-craft.ts`（`craftZip`）が、1 項目ずつの申告（展開サイズ・CRC-32・圧縮方式・フラグ・本体）を、わざと偽って作る。入力の差し替えと失敗の注入には、同じ補助の `memorySource`（`ZipSource` の偽物。`close` の回数と、読み出しの失敗の注入つき）を使う。実際のファイルを使うのは、`openFileSource`・`openEpubZipFile` の試験だけ。

- **`tests/main/import-limited-writer.test.ts`（新規、MT）：** `LimitedWriter`（読んだ量で止める書き手）。上限ちょうどまでは書ける、1 バイトでも超えたら例外（何も足さない）で、超えたことが分かる。書いたあとに、渡した配列を書き換えても、集めた中身は変わらない。複数の断片が、書いた順につながる。何も書かなければ、空の配列。
- **`tests/main/import-zip-source.test.ts`（新規、MT）：** `openFileSource`。実際の一時ファイルで、大きさ、先頭・途中・終わりまでの読み出し、ファイルの終わりを超える分は返さないこと（短くなる。終わりより後ろだけを読めば空。要求の大きさが巨大でも、領域を要求どおりに用意せず、終わりまでの分だけ返す。開いたあとにファイルが短くなっても、読める分だけを返して止まらない。1 MiB を 1 回の依頼で読める）、`close` のあとに記述子が増えていないこと、ファイルがない・ディレクトリを開いたときは例外（判定の理由にしない）を確かめる。
- **`tests/main/import-epub-zip.test.ts`（新規、MT）：** `openEpubZip`・`openEpubZipFile`。
  - 開く（正常）：本は開け、項目（無圧縮・Deflate）を `has` で見つけられる。フラグのない UTF-8 の名前も見つかる。上限を渡さなければ、§13 の定数が既定になる（上限の値そのものは、定数の試験が確かめる）。
  - 先頭の署名：先頭の 4 バイトのどれか 1 つが違う（4 通り）、4 バイトに満たない、空のファイル → `NOT_EPUB`。
  - `mimetype`：ない、先頭（位置 0）でない（別の項目が先頭）、先頭がディレクトリ、名前の大文字小文字が違う、圧縮されている、長さが違う（末尾に改行、先頭に空白）、同じ長さで 1 文字違う、位置 0 を指す項目がない（中央ディレクトリの位置を偽る）、ディレクトリの属性が付いた `mimetype` → `NOT_EPUB`。CRC-32 が合わない、位置 0 を指す項目が 2 つある → `CORRUPT`。
  - 中央ディレクトリ：途中で切れた ZIP、署名で始まるだけの任意のバイト列、終端の記録が 2 つある（曖昧）、`..` を含む名前、絶対パスの名前 → `CORRUPT`。
  - 上限（小さな上限を渡して確かめる）：項目数（ディレクトリも数える）、1 項目の申告の展開サイズ、申告の合計。それぞれ、上限ちょうどは開け、1 だけ超えると `TOO_LARGE`。申告が大きい嘘のヘッダー（中身は小さい）も `TOO_LARGE`（申告で断る）。同じ名前の項目 → `CORRUPT`。
  - 入力の失敗：署名・終端・中央ディレクトリ・`mimetype` の中身の読み出しが失敗したとき、判定の理由にならず、元の例外が投げられる。`Error` でない値（文字列）が投げられても、`Error`（`cause` に元の値）にして投げる（署名の読み出しと、zip.js の中の読み出しの両方）。一度失敗したあと、別の読み出しが別の例外で失敗しても、最初の例外が投げられる。
  - 入力を閉じること：成功したときは `close()` までは開いたまま。失敗（`NOT_EPUB`・`CORRUPT`・`TOO_LARGE`・例外）のすべてで、返す前に、ちょうど 1 回閉じる。`close()` は、何度呼んでも、入力を 1 回だけ閉じる。`close()` のあとの `readBytes` は、入力を読まずに、例外を投げる。
  - 読む（`readBytes`）：無圧縮と Deflate の項目を読める。日本語の名前で読める。ない項目・ディレクトリ・名前が完全一致でないもの（大文字小文字、先頭の `/`・`./`、末尾の空白）は `ok(null)`。申告の展開サイズが `maxBytes` ちょうどなら読め、1 だけ大きければ `TOO_LARGE`。圧縮方式が 12（bzip2）の項目、Deflate64（9。保存ブロックだけの、有効な本体）の項目 → `CORRUPT`。CRC-32 の不一致、申告より大きい・小さい展開サイズ、壊れた Deflate、暗号化フラグ → `CORRUPT`。読んだ配列を書き換えても、あとの読み出しに影響しない。中身の読み出しが失敗したときは、元の例外が投げられる。
  - 展開爆弾：同じ文字の大きな項目（Deflate で小さくなる）は、申告が大きければ、読み始めずに `TOO_LARGE`。申告を小さく偽ると、`CORRUPT` で終わり、申告より多くは読まれない。どちらも、試験の時間内に終わる。
  - 記述子：`openEpubZipFile` は、成功・各失敗・`close` のあとで、開いたままの記述子を残さない。
- **ここでは確かめないこと：** XML の読み取り（M2-07c）、判定表のほかの行（保護・固定レイアウトなど。M2-07c）、本番のバンドルへの取り込み（取り込みの処理への配線は M2-08。実Electron の試験は、そのときに足す）、本物の本での取り込み（`tests/local-only/`）。

### 5.23 XML の読み取りと、container.xml・OPF の読み取りの試験（M2-07c1）

取り込みの判定（詳細設計§9.2）の、XML を読む部分（詳細設計§9.6）。ZIP もファイルも触らないので、XML の文字列（UTF-8 のバイト列にしたもの）を渡して、結果を確かめる（コンポーネントテスト。MT）。F-11 の全行の確認は、判定を組み立てる M2-07c2 で行う。

- **`tests/main/import-xml.test.ts`（新規、MT）：** `parseXml`（`src/main/import/xml.ts`）。
  - 木の形：要素の名前・名前空間・属性・子・文字列が、1 つの文書で、すべて期待どおりに出る。接頭辞つき（`opf:package`）と既定の名前空間（`package`）は、同じ名前・同じ名前空間になる。属性は、名前空間つき（`xml:lang`・接頭辞つき）と、接頭辞なし（名前空間は `''`。要素の名前空間を引き継がない）が区別される。名前空間の宣言（`xmlns`・`xmlns:x`）は、属性に入らない。
  - 文字列：子の間の文字列が、順につながる。CDATA が入る。定義済みの実体（`&lt;`・`&amp;`・`&#x3042;`）が展開される。改行コードは LF にそろう。コメント・処理命令・DOCTYPE は、木に入らない。
  - 実体：DOCTYPE で宣言した実体（内部）の参照は `CORRUPT`。展開爆弾（実体の入れ子）は、展開されずに `CORRUPT`（時間がかからない）。外部の実体は、読みにいかず、`CORRUPT`。
  - 符号化：BOM つきの UTF-8、日本語の UTF-8 は読める。不正な UTF-8（単独の 0xFF、途中で切れた多バイトの文字、過長な符号）と、UTF-16（BOM つき。LE・BE）は `CORRUPT`。XML 宣言が ISO-8859-1 でも UTF-8 として読む（ASCII だけの文書は読め、非 ASCII の Latin-1 のバイトは `CORRUPT`）。
  - 整形式でない文書は `CORRUPT`（閉じ忘れ、対応しない閉じタグ、複数のルート、ルートの外の文字、重複した属性、束縛のない接頭辞〔要素・属性〕、定義のない実体、使えない文字、属性値の `<`、途中で切れた文書、空、空白だけ、先頭の空白のあとの XML 宣言、接頭辞の取り消し）。
  - 上限：バイト列が `maxBytes` ちょうどなら読め、1 バイト超えると `TOO_LARGE`（中身が壊れていても `TOO_LARGE`。読み始めない）。入れ子の深さが `maxDepth` ちょうどなら読め、1 深いと `TOO_LARGE`。要素の数が `maxNodes` ちょうどなら読め、1 つ多いと `TOO_LARGE`。属性の数も同じ。名前空間の宣言も数える。整形式でない誤りと上限の超過が両方ある文書は、先に起きた方の理由になる。
  - 既定の上限（§13 の定数）：深さ・要素の数・大きさのそれぞれが、定数ちょうどなら読め、1 超えると `TOO_LARGE`。100 万個の要素を並べた文書（約 4 MB）は、`TOO_LARGE` で止まる。
- **`tests/main/import-container.test.ts`（新規、MT）：** `readRootfilePath`（`src/main/import/container.ts`）。標準の container.xml から OPF のパスが返る。接頭辞つきでも同じ。`rootfile` が複数あれば、`media-type` が `application/oebps-package+xml`（完全一致。大文字小文字違いは別）の最初のものを選ぶ。OPF の型の `rootfile` がない、その `full-path` がない・空、`rootfiles` がない、`rootfile` が `rootfiles` の外にある、2 つ目以降の `rootfiles` にしかない、ルートが `container` でない、名前空間が違う・ない → `CORRUPT`。パスは、日本語・空白・先頭の `/`・`./` も、そのまま返る。
- **`tests/main/import-opf.test.ts`（新規、MT）：** `src/main/import/opf.ts`。
  - `readPackageVersion`：`3.0`・`3.1` は ok。`2.0`・`3.2`・`4.0`・`3.10`・`03.0`・`3.00`・`1.2` は `UNSUPPORTED_VERSION`。`30`・空・`3`・`3.`・`.0`・`3.0.1`・` 3.0`・`3.0 `・`v3.0`・全角の数字・属性がない・接頭辞つきの `version` だけ、は `INVALID_VERSION`。ルートが `package` でない（名前・名前空間・名前空間なし）は `CORRUPT`。接頭辞つきの `package` も読める。
  - `readStructure`：正常な manifest・spine が、順に読める（属性がなければ空の文字列。`properties` は空白で分ける）。`manifest`・`spine` がない、`itemref` が 0 件、`idref` がない・空・manifest にない、manifest の項目に `id` がなく `idref` が空、は `CORRUPT`。`id` の重複と `linear="no"` は、エラーにしない。2 つ目の `manifest`・`spine` は見ない。ルートが `package` でないと `CORRUPT`。
  - `isFixedLayout`：package の `rendition:layout` が `pre-paginated`（前後の空白は除く。`refines` つきも）、または、`itemref` の `properties` に `rendition:layout-pre-paginated` の語が 1 つでもあれば `true`。`reflowable`・指定なし・別の値（大文字小文字違いも）・OPF でない名前空間の `meta`・`metadata` の外の `meta`・語の一部だけが一致する `properties`・`fixed-layout` の `meta` は `false`。`metadata` が複数あれば、2 つ目の `meta` も見る。package が `pre-paginated` なら、`itemref` が `reflowable` でも `true`。
  - `readBibliography`：書名・著者（複数。順序と重複を保つ）・言語・ページ進行方向（`ltr`・`rtl`・`default`。ない・ほかの値は `default`）・表紙（`cover-image` の項目。なければ EPUB 2 の `meta name="cover"`。指す先がなければ `null`）が読める。欠落は、書名と言語が `null`、著者が空、方向が `default`、表紙が `null`。複数の書名は、空でない最初のもの。空白は、前後を除いて、中の連続を 1 つにする（全角の空白・U+00A0 は、そのまま）。`metadata` が複数あれば、出てきた順に、すべて見る。`metadata` の外の `dc:title` は見ない。`meta name="cover"` が複数あれば、最初のものだけを見る。
- **ここでは確かめないこと：** ZIP から項目を取り出すこと（M2-07b）。保護の判定と、判定の順序の組み立て（M2-07c2）。`href` の解決と、表紙の取り出し（M2-08）。ライブラリ（saxes）の内部の細かい動き（上の「実体」「整形式でない文書」の試験が、取り込みに必要な性質を、まとめて確かめる）。

### 5.24 保護の判定と、判定の組み立ての試験（M2-07c2）

取り込みの判定（詳細設計§9.2）の、保護の判定（§9.3）と、判定の組み立て（§9.7）。コンポーネントテスト（MT。Electron を使わない）。AC-03 の、判定表の全行を、ここで確かめる（E2E の代表 3 件は、取り込みの画面ができてから。M3-04 以降）。

- **試験データ：** 拒否用の本 F-11（§3.10。`tests/fixtures/build/f11.ts` の `buildF11()`）の 11 冊と、その土台（`f11Base()`）。判定表の、F-11 にない行は、土台の項目を、その場で書き換えて作る（OPF の版、`container.xml`、spine、`encryption.xml` など）。ZIP は、`memorySource`（M2-07b の補助。読み出しの依頼と閉じた回数を記録し、決めた依頼を失敗させられる偽の入力）で渡す。ファイルで渡す試験は、一時フォルダに書く。
- **`readXmlEntry`（`import-xml-entry.test.ts`）：** 項目があれば木になる。ない項目は `ok(null)`。XML として読めない項目は `CORRUPT`。深さ・数の上限を超えれば `TOO_LARGE`。ZIP が項目を読めない理由（`CORRUPT`・`TOO_LARGE`）は、そのまま返る。読む上限は `IMPORT_MAX_XML_BYTES`。ZIP が投げた例外は、そのまま投げる。
- **`checkProtection`（`import-protection.test.ts`）：** 項目を持つだけの偽の ZIP（`has`・`readBytes` だけ）で、判定表（§9.3）の行ごとに確かめる。
  - 1・2：`license.lcpl` があれば `DRM`（`encryption.xml` が壊れていても、先に決まり、ほかの項目は読まない）。`encryption.xml` がなければ保護なし（`rights.xml` だけの本も）。
  - 4（フォントの難読化）：IDPF・Adobe のどちらの方式でも、拡張子が `ttf`・`otf`・`ttc`・`woff`・`woff2`（大文字小文字は区別しない）なら保護なし。`EncryptedData` が 0 個、`EncryptedKey` だけ、でも保護なし。名前空間が違う `EncryptedData` は、見ない。ほかの要素の中に入った `EncryptedData`、`EncryptedData` の中に入った `EncryptedData`、ルート要素そのものが `EncryptedData` の文書も見つける。ルート要素の名前は見ない。最初の `EncryptionMethod`・`CipherReference` だけを見る。
  - 5・6：方式が別（`aes128-cbc` など）、方式が正しくても対象がフォントでない（拡張子がない、`.xhtml`、ディレクトリの名前にだけ `.` がある）、`Algorithm`・`EncryptionMethod`・`CipherReference`・`URI` の欠落、方式の値の大文字小文字・前後の空白の違い、フォントと章の混在、は、`UNKNOWN_PROTECTION`。そのうえで、`rights.xml` のルート要素が ADEPT の名前空間なら `DRM`。名前空間が別・なし、ADEPT が子の要素だけ、`rights.xml` がない・XML でない・上限を超える、は、`UNKNOWN_PROTECTION`。`rights.xml` は、5 の判定のときだけ、`encryption.xml` のあとに、上限 `IMPORT_MAX_XML_BYTES` で 1 回だけ読む（読んだ項目の記録で確かめる）。
  - 3：`encryption.xml` が XML として読めなければ `CORRUPT`、上限（大きさ・深さ・数）を超えたら `TOO_LARGE`、ZIP が読めなければ `CORRUPT`。項目の名前は、完全一致で探す（`Encryption.xml` は、別の項目）。`encryption.xml`・`rights.xml` の読み出しの例外は、そのまま投げる。
- **`inspectEpubSource`・`inspectEpub`（`import-inspect.test.ts`）：**
  - F-11 の 11 冊（`buildF11()`。`manifest.json` の `rejects` と同じ一覧）を、偽の入力とファイルの両方で渡して、`expectedReason` と同じ理由（`null` の本は受理）。偽の入力では、入力を 1 回だけ閉じることも確かめる。受理する本（土台）では、書誌（書名・著者・言語・ページ進行方向・表紙）と、OPF の名前が、土台のとおり。
  - 判定表の、F-11 にない行：`container.xml` がない・XML でない・ルートが違う・OPF を指す `rootfile` がない、OPF の項目がない（名前の大文字小文字が違うだけでも）・XML でない・ルートが `package` でない、版 `3.0`・`3.1` は受理、`encryption.xml` が読めない、spine が空・`itemref` の指す先がない（`CORRUPT`）、固定レイアウトの `itemref` の `properties`、XML の深さの上限（OPF・`container.xml`・`encryption.xml`）、`full-path` の書き方が項目の名前と違う（先頭の `/`・`./`、大文字小文字、`%` の符号）ときは、直さず `CORRUPT`、フォントの難読化だけの本（IDPF・Adobe。AC-03。ADEPT の `rights.xml` が一緒でも）は受理。
  - 判定の順序：複数の不正があるとき、表の順で最初のものが理由になる（ZIP の層〔`NOT_EPUB`〕が、保護より先、版が、保護より先、保護が、spine・固定レイアウトより先、spine が、固定レイアウトより先、`container.xml` が、保護より先）。
  - 読む項目：本文・目次の項目の CRC-32 が中身と合わなくても、判定は通る（読まない）。`container.xml`・OPF・`encryption.xml` の CRC-32 が合わなければ `CORRUPT`（読んでいる）。
  - 閉じること：成功・理由を返す失敗のどちらでも、偽の入力を、1 回だけ閉じる（ZIP を開けない理由でも、二重に閉じない）。入力の読み出しが失敗する依頼を、1 つずつ変えて（すべての依頼で）、元の例外がそのまま投げられ、入力が 1 回閉じられる。ZIP を開いたあとの依頼の失敗では、閉じるときも失敗する入力でも、元の例外が優先される。成功したあと・理由を返したあとの、閉じるときの失敗は、そのまま投げられる。ファイルで渡す試験は、成功・理由を返す失敗・例外を繰り返しても、開いたままの記述子が増えない。ファイルがなければ `ENOENT`、ディレクトリなら `EISDIR` の例外。
- **ここでは確かめないこと：** ファイルのコピーと SHA-256、登録・重複（M2-08）。E2E の代表 3 件（取り込みの画面ができてから）。`href` の解決、表紙の取り出し（M2-08）。

### 5.25 作業領域へのコピーと SHA-256 の試験（M2-08a）

詳細設計§9.4.1 の部品（`src/main/import/copy-hash.ts`）の単体試験（MT）。Electron を使わない。実際の一時フォルダと一時ファイルで、コピーの結果と、作業領域の中身を確かめる。失敗は、`CopyFs`（入力を開く・フォルダを作る・排他的に作る・消す）の偽物で、場所（読む側・書く側）と段階（開く・読む・作る・書く・`fsync`・閉じる）ごとに起こす。実際に容量を埋めたり、権限を外したりしない（root で動く環境では、権限の検査が効かない）。

- **`tests/main/import-copy-hash.test.ts`（新規、MT）：**
  - 実ファイル：コピーの中身が、元と一致し、`bookId` が、別に計算した SHA-256（小文字の 16 進 64 桁）と一致し、`size` が元の大きさと一致する。大きさは、0・1・読み出しの大きさ -1・ちょうど・+1・数回ぶん（小さな `chunkBytes` を渡して、境目を確かめる）と、既定の読み出しの大きさをまたぐ大きさ。`workPath` は、作業領域の直下の、`<16 桁の 16 進>.epub`。作業領域には、そのファイルだけが残る。元のファイルは、中身も存在も変わらない。同じ元を 2 回コピーすると、`workPath` は別で、`bookId` は同じ。作業領域がなければ（入れ子でも）作られる。
  - 断る：元がない → `CORRUPT`。フォルダ → `NOT_EPUB`。大きさが上限ちょうどなら受け、1 バイト超えると `TOO_LARGE`（小さな `maxBytes` を渡す。作業領域に何も作らない）。どの失敗でも、作業領域に何も残らない。
  - 読む側の失敗（偽物）：開くときの `EACCES`・`EPERM` → `PERMISSION_DENIED`。開く・読む途中の `ENOENT`・`EIO`・コードのない例外 → `CORRUPT`。途中のコピーは消え、入力は 1 回だけ閉じる。申告の大きさより多く読めたとき（開いたあとに大きくなった）、上限を超えた時点で `TOO_LARGE`。申告が上限を超えるときは、作業領域を作らず、出力を作らない。通常のファイルでないとき → `NOT_EPUB`（入力は閉じる。何も作らない）。
  - 書く側の失敗（偽物）：フォルダを作る・出力を作る・書く（1 回目・途中）・`fsync`・閉じる、のそれぞれで、`ENOSPC` → `DISK_FULL`、`EACCES`・`EPERM` → `PERMISSION_DENIED`。それ以外（`EEXIST`・`EIO`）は、同じ例外が投げられる。どの場合も、途中のコピーは消し（作ったあとの失敗のとき）、入力と出力は、それぞれ 1 回だけ閉じ、閉じる呼び出しが失敗しても、続きの後始末が行われる。後始末の消す操作が失敗しても、元の失敗が返る（隠さない）。作る前の失敗では、消す操作を呼ばない（自分のものでない同名のファイルを消さない）。
  - 名前：乱数を差し替えると、名前は、その 8 バイトの 16 進 16 桁に `.epub`。
- **ここでは確かめないこと：** 判定（M2-07）、書誌・表紙（M2-08b）、本体の配置と索引（M2-08c）、複数冊の流れ（M2-08d）、実 Electron での取り込み（M2-08e）。元のファイルを開いたまま、別のプロセスが書き換える競合（読み出しの結果が、ハッシュと保存で同じであることは、構造で保つ。確かめるのは、読み出しを偽物にしたときの上限の動きまで）。

### 5.26 蔵書の索引と登録の試験（M2-08c）

詳細設計§8.3.1（`src/main/storage/library-store.ts`）と§9.4.2（`src/main/import/register.ts`）の単体試験（MT）。Electron を使わない。実際の一時フォルダに、データフォルダ（`openDataFolder`。§8.1）を作り、ディスクの状態（`library.json`・`books/`・`userdata/`・`work/`）で確かめる。失敗は、`AtomicFs`・`PlaceFs`（§8.2・§9.4.2）の偽物で、段階ごとに起こす。強制終了の地点は、注入した `crashPoint` が、**その時点のデータフォルダの写しを取って、例外で呼び出しを抜ける**ことで、再現する（実際に終わるのは、実 Electron の試験〔M2-08e〕）。写しを、再起動と同じ手順（`openDataFolder`。回収を含む）で開いて、状態を確かめる。

- **`tests/main/storage-library-store.test.ts`（新規、MT）：**
  - 索引：作ったときの索引が、`list()` で返る。`transact` の中の `replace` が成功すると、`library.json` が `{ schemaVersion, books }`（インデント 2・末尾に改行）になり、`parseLibraryFile` で読める。`list()` と、同じ `transact` の中の `books` が、新しい索引になる。`replace` を呼ばない `transact` は、何も変えない。
  - 直列：待たずに続けて呼んだ複数の `transact` が、呼んだ順に、重ならずに動く（あとの `transact` は、前の置き換えの結果を、`books` で見る）。渡した `queue` に、キー `library` で積まれる。`task` が拒否されても、あとの `transact` は動く。置き換えのあとで拒否されても、置き換えは確定している。
  - 検査：同じ `id` の本が 2 件・形の違う本を渡すと、`VALIDATION` で、何も書かない（`library.json` の中身も、一時ファイルも、メモリも、変わらない）。
  - 失敗：`replace` の中の、作る・書く・`fsync`・`rename` のそれぞれで、`ENOSPC` → `DISK_FULL`、`EACCES`・`EPERM` → `PERMISSION_DENIED`、それ以外 → `IO`。どれも、`library.json` の中身・メモリの索引・一時ファイルが、変わらない。失敗のあとの `replace` は、成功する。
  - 写し：`replace` に渡した配列を、あとで書き換えても、索引に響かない。`list()` が返した配列は、次の置き換えのあとも、前のまま。`replace` に渡した本の `authors` や、作ったときの索引の本の `authors` を、あとで書き換えても（`push`）、`list()` にも `library.json` にも響かない。`list()`・`transaction.books` の本と `authors` と配列は、凍結されていて、書き換えようとすると、例外（Codex の指摘〔P2〕への対応）。
- **`tests/main/import-register.test.ts`（新規、MT）：**
  - 登録（`imported`）：`books/<id>/book.epub` が、作業コピーと同じバイト列。作業コピーは、作業領域から消える。`userdata/<id>.json` が、初期の中身（`position` が `null`・空の配列・版）。表紙があれば `books/<id>/cover.<拡張子>`（`COVER_EXTENSIONS` の 5 つすべて）と、`coverPath`。なければ `coverPath` は `null` で、表紙のファイルはない。`library.json` に、1 件が加わり（`parseLibraryFile` で読める）、`list()` にも出る。作ったあとの、一時ファイルの残りがない。返った `book` は、渡した項目と `coverPath`。返った `book` の `authors` や、登録の入力の `authors` を、あとで書き換えても（`push`）、索引にも `library.json` にも響かない（索引の本と、同じ配列を指さない）。2 冊を続けて登録すると、2 件が、登録した順に並ぶ。
  - 重複（`duplicate`）：同じ `id` の 2 回目は、`duplicate`。`library.json` のバイト列・既存の `books/<id>/` の中身・既存の `userdata/<id>.json`（注釈を入れたもの）が、そのまま。2 回目の作業コピーは、そのまま残る。地点 `import:after-place`・`import:after-index` は、呼ばれない。同時に始めた、同じ `id` の 2 件は、1 件が `imported`、1 件が `duplicate`（1 冊になる）。違う `id` の同時の 2 件は、どちらも `imported`。
  - 地点：成功のとき、`import:after-copy` → `import:after-place` → `import:after-index` の順に、1 回ずつ。各地点でのディスクの状態：`after-copy` は、作業コピーがあり、`books/<id>` も `userdata/<id>.json` もなく、`library.json` に本がない。`after-place` は、本体・表紙・userdata がそろい、作業コピーはなく、`library.json` に本がない。`after-index` は、`library.json` に本がある。
  - 強制終了（地点で写しを取り、例外で抜ける）：写しを開き直す（回収を含む）と、`after-copy`・`after-place` は、未登録で、`books/<id>/`・`userdata/<id>.json`・作業領域の中身が残らない。`after-index` は、1 冊が登録され、本体と userdata がある。どれも、再試行（新しい作業コピーで、もう一度登録）で、1 冊になる（`after-index` は `duplicate`。既存の注釈を保つ）。元の（写しでない）データフォルダは、`after-copy`・`after-place` の例外では、配置したものを消して、未登録に戻る。`after-index` の例外では、登録した本を、消さない。
  - 失敗の注入：配置の各段階（`books/<id>` を作る・表紙を書く・`userdata` を作る・userdata を書く・本体を `rename`）と、索引の置き換え（`library.json` の作る・`rename`）で、`ENOSPC` → `DISK_FULL`、`EACCES`・`EPERM` → `PERMISSION_DENIED`、それ以外（`EIO`）は、同じ例外が投げられる。どの場合も、未登録のまま（`library.json`・メモリの索引が変わらない）、`books/<id>/`・`userdata/<id>.json`・一時ファイルが残らない。`rename` の前の失敗では、作業コピーが作業領域に残る。失敗のあと、同じ作業コピー（か、新しい作業コピー）で登録し直すと、`imported`。後始末の消す操作が失敗しても、元の失敗が返る。
  - 前の残り：同じ `id` の `books/<id>/`（ほかのファイルを含む）が、索引にないまま残っていたら、消してから登録する。同じ `id` の `userdata/<id>.json` が残っていたら、初期の中身に置き換える（前の注釈を引き継がない）。`books/<id>/` を消せなかったときは、配置せずに、失敗を返す。
  - 形の違う本（`id`・日時・大きさ）を渡すと、何も配置せずに、例外（`books/<id>`・`userdata` は作られず、作業コピーも動かず、索引も変わらない）。
- **ここでは確かめないこと：** 書誌・表紙の取り出し（M2-08b）、複数冊の流れと作業コピーの後始末（M2-08d）、実 Electron での強制終了（M2-08e）、削除と、削除の回収が保留中の同じ `id` の再登録（M2-09）、電源断（NFR-09 の対象外）。

### 5.27 書誌の整え方と、表紙の取り出しの試験（M2-08b）

取り込みの、書誌の整え方と、表紙の取り出し（詳細設計§9.8）。コンポーネントテスト（MT。Electron を使わない）。`href` の解決は、本の外を読ませない働きをするので、ミューテーション解析を行う。

- **`resolveHref`（`import-href.test.ts`）：** 解決できる書き方と、解決できない書き方を、表（`it.each`）で確かめる。
  - 解決できる：OPF と同じフォルダ・下のフォルダ・OPF が本の直下・1 つ上と 2 つ上（`..`）・`.` と `a/./b`・`a/../b`・`%20` と日本語（UTF-8 の `%` の列）の復号（`%41` → `A`）・`:` を途中に含む名前（`images/a:b.jpg`、先頭が数字の `1a:x`）・復号のあとの `?`・`#`（`%3F`・`%23`）。大文字小文字、NFC・NFD は、そのまま。
  - 本の外へ出る：`..` の数が、OPF のあるフォルダの深さちょうどなら解決でき、1 つ多いと `null`（OPF が直下なら、`..` 1 つで `null`）。`%2e%2e`・`.%2e`・`%2E.` も `..`。`a/../..`。
  - 手順（§9.8.1）の 1〜9 を、1 つずつ：空、制御文字（`NUL`・改行・`U+007F`）、`\`、`?`、`#`、スキーム（`http:`・`https:`・`data:`・`file:`・`urn:`・`C:/x`・`a+b.c-d:x`。大文字のスキームも）、`/` で始まる（`//host/x` も）、OPF のあるフォルダの、空・`.`・`..` の部分（先頭の `/`・`a//b/`・`./`・`a/../b/`）、復号できない（`%`・`%ZZ`・不完全な UTF-8 の `%E3%81`）、復号して `/`・`\`・制御文字になる（`%2F`・`%2f`・`%5C`・`%00`・`%0A`）、空の部分（`a//b`・末尾の `/`）、最後の部分が `.`・`..`（`.`・`a/.`・`a/..`・`.%2e`・`../OEBPS/x/..`。フォルダを指す書き方）。
  - 20 万個の部分を持つ長い `href` でも、終わる（部分の数に比例する時間。二乗にならない）。
- **`detectCoverExtension`（`import-cover.test.ts`）：** JPEG（`FF D8 FF` のあとは、`E0`・`E1`・`DB` など何でもよい）・PNG（8 バイトの署名）・GIF（`GIF87a`・`GIF89a`）・WebP（`RIFF`、大きさの 4 バイトは何でもよい、`WEBP`）。署名だけの、短い入力でも決まる。署名の 1 バイトでも違えば、短ければ（1 バイト足りない）`null`。SVG・XML・BMP・TIFF（2 種類）・AVIF・ICO・PDF・HTML・空、`RIFF` で `WEBP` でない（`WAVE`）・`GIF88a` は `null`。
- **`readCover`（`import-cover.test.ts`。偽の ZIP〔`fakeZip`〕）：** 4 種類のそれぞれで、`{ extension, bytes }`（`bytes` は、読んだ中身と同じ）。`item` が `null`、`href` を解決できない → `null`（ZIP を読まない）。項目がない・`CORRUPT`・`TOO_LARGE` → `null`。読む依頼は 1 回で、名前は、OPF のあるフォルダに解決した名前（OPF が、直下・下のフォルダ・`..` を使う `href`・日本語の `%` の列）、上限は `IMPORT_MAX_COVER_BYTES`。manifest の `media-type` は、見ない（宣言が `image/png` で、中身が JPEG → `jpg`。宣言が `image/svg+xml` で、中身が PNG → `png`。宣言が画像で、中身が HTML・空 → `null`）。ZIP が投げた例外は、そのまま投げる。
- **`extractCoverFromSource`・`extractCover`（`import-cover.test.ts`。偽の入力〔`memorySource`〕と、本物の ZIP・ファイル）：**
  - 本物の ZIP（`craftZip`）で、上限ちょうど（`IMPORT_MAX_COVER_BYTES`）の表紙は取り出せ、1 バイト多いと `null`。圧縮した（deflate）表紙も、取り出せる。
  - 実際の合成 EPUB（F-03。表紙は PNG）を、`inspectEpubSource` で判定し、その結果（`packagePath`・`bibliography.cover`）で取り出す → PNG で、中身は、本の中の表紙の項目と同じ。
  - 閉じること：成功・`null`・例外のどれでも、入力を 1 回だけ閉じる。`item` が `null` のときは、ZIP を読まず（依頼 0 件）、閉じる。ZIP として開けない入力は、`null` で、1 回だけ閉じる（二重に閉じない）。入力の読み出しが失敗する依頼を、1 つずつ変えて（すべての依頼で）、元の例外が、そのまま投げられ、入力が 1 回閉じられる。読み出しの失敗と、閉じるときの失敗が重なると、読み出しの失敗が優先される。成功したあとの、閉じるときの失敗は、そのまま投げられる。
  - ファイル（`extractCover`）：取り出せる。`item` が `null` なら、ファイルがなくても `null`（開かない）。ファイルがなければ `ENOENT`、ディレクトリなら `EISDIR` の例外。成功・`null`・例外を繰り返しても、開いたままの記述子が増えない。
- **`tidyBibliography`（`import-book-info.test.ts`）：**
  - 整った値は、そのまま（書名・著者・言語・方向）。方向は、3 つの値のどれも、そのまま。入力を書き換えない（凍結した入力でも動く）。
  - 書名：あれば、整えたもの。なければ（`null`・空・制御文字だけ）、ファイル名から末尾の `.epub`（大文字小文字は区別しない）を 1 つだけ取ったもの（`a.epub.epub` → `a.epub`、`x.txt` → `x.txt`、拡張子がなければ、そのまま）。それも空（`.epub`・空の名前・空白だけの名前）なら `無題`。ファイル名から作った書名にも、同じ整え方と上限。
  - 文字列の整え方：`NUL`・`ESC`・`U+007F`・`U+0080`〜`U+009F`（`U+0085` を除く）は取り除く。`U+0009`〜`U+000D`・`U+0085` は半角の空白になる（単語がつながらない）。双方向の制御（`U+202A`〜`U+202E`・`U+2066`〜`U+2069`）は取り除く。`U+200B`・`U+200C`・`U+200D`・`U+FEFF`・`U+00A0`・`U+3000` は残す。取り除いたあとの、空白の連続は 1 つになり、前後の半角の空白は取り除かれる。NFD の濁点（`か` + `U+3099`）は、NFC の `が`。
  - 上限（書名 `BOOK_TITLE_MAX_CHARS`、著者 `BOOK_AUTHOR_MAX_CHARS`）：ちょうど上限は、そのまま。1 文字多いと、先頭の「上限 − 1」文字 + `…`。サロゲートペア（`😀`）を、途中で切らない。正規化（NFC）で縮んだあとの長さで数える。16 MB を超える書名でも、終わる。
  - 著者：順序を保つ。空になるものは捨てる（間に、空が混じっていても、上限は、空でない人で数える）。1 人ずつ整える。人数は `BOOK_MAX_AUTHORS` まで（ちょうど上限は全員、1 人多いと、先頭から。上限に達したら、あとの著者は、見ない）。重複は、消さない。著者がなければ `[]`。
  - 言語：`ja`・`en`・`ja-JP`・`zh-Hant-TW` はそのまま。大文字小文字は正規の形（`EN-us` → `en-US`、`JA` → `ja`）。正規の形の決め方は、`Intl.getCanonicalLocales` に任せる（`jpn` など、ICU の別名の置き換えは、その結果と同じであることだけを確かめ、文字では固定しない。ICU のデータは、版で変わりうる）。`_` は `-`（`ja_JP` → `ja-JP`）。前後の空白は取る。`null`・空・空白だけ・形が正しくない（`ja JP`・`ja--JP`・`-ja`・`ja-`・`123`・`j`・`*`）・`BOOK_LANGUAGE_MAX_CHARS` を超える（形は正しい）は `null`。ちょうど上限の、形の正しい指定は、そのまま。
- **ここでは確かめないこと：** 表紙のファイルへの保存、`Book` の組み立て、索引への登録（M2-08c・d）。取り込みの流れの中で、表紙・書誌が一覧に出ること（AC-01・31。画面ができてから）。

### 5.28 取り込みの流れの試験（M2-08d）

詳細設計§9.4.3（`src/main/import/import-books.ts`）の単体試験（MT）。Electron を使わない。実際の一時フォルダに、データフォルダ（`openDataFolder`。§8.1）と、元のファイルを作り、ディスクの状態（`library.json`・`books/`・`userdata/`・`work/`）と、結果で確かめる。拒否する本は F-11（§3.10）、受理する本は F-03・F-11 の受理する本。段階ごとの結果と例外は、`steps`（§9.4.3）の差し替えで起こす（偽物は、本物を呼んでから、結果か例外を変える形にして、本物の部品との接続を保つ）。登録の日時は、`now` を固定する。

- **`tests/main/import-books.test.ts`（新規、MT）：**
  - 受理（実ファイル）：F-03（表紙つき）を 1 冊。`imported`。`book` の `id`（本体の SHA-256）・書名・著者・言語・方向・`coverPath`（`books/<id>/cover.png`）・`originalFileName`（ファイル名）・`fileSize`（元のファイルの大きさ）・`importedAt`（固定した時計）・`lastOpenedAt`（`null`）。ディスク：`books/<id>/book.epub` が元とバイトで一致、`cover.png` が表紙のバイトと一致、`userdata/<id>.json` が初期の中身、`library.json` に 1 件。作業領域は空。元のファイルは、残り、変わらない。書誌のない本（書名・著者・言語がない）は、書名がファイル名から作られ、著者は空、言語は `null`、表紙なし（`coverPath` が `null`、表紙のファイルがない）。書誌は、整えて入る（言語は正規の形〔`EN-us` → `en-US`〕、方向は本のとおり）。データフォルダを開き直す（再起動と同じ手順）と、登録した本が、索引から読める。
  - F-11 の 11 冊を、1 回の呼び出しで：拒否する本は `rejected`（理由は、F-11 の `expectedReason`）、受理する本は `imported`。結果は、入力と同じ件数・同じ順。拒否した本は、蔵書にも `books/` にも、現れない。作業領域は空。
  - 混ぜた複数選択：受理・拒否（判定）・拒否（ZIP でない）・受理・重複（同じ中身の別名）・元がない（`CORRUPT`）を、この順で 1 回の呼び出しに渡すと、順・件数・各結果が合い、蔵書は受理した本だけ。拒否の本が、あとの本を止めない。
  - 重複：同じファイルを続けて 2 回 → `imported`・`duplicate`（`bookId` は 1 冊目の ID）。別の呼び出しの 2 回目も `duplicate`。既存の `userdata/<id>.json`（注釈を入れたもの）・`books/<id>/` の中身・`library.json` のバイト列は、変わらない。作業領域は空。
  - 空の入力：`[]`。データフォルダの木と `library.json` のバイト列が、変わらない。
  - `fileName`：深いフォルダの中の、日本語・空白・大文字の拡張子（`.EPUB`）の名前でも、結果の `fileName` と `Book.originalFileName` は、ファイル名だけ（フォルダの部分を含まない）。拒否・重複の結果の `fileName` も同じ。名前は、正規化しない（濁点が分かれた名前は、そのまま。書名がないときの書名だけが、NFC になる。§9.8.3）。
  - 直列：段階の呼び出しの記録で、1 冊の、コピー → 判定 → 表紙 → 登録 → 後始末が、終わってから、次の本のコピーが始まる（交互にならない）。
  - 段階のつながり：判定が返した値（`packagePath`・書誌の表紙）が、表紙の取り出しの引数と、登録の入力（`cover`）になる。`copy` には、選ばれたパスと作業領域のフォルダが渡り、`copy` が返した作業コピー（作業領域の直下）のパスと ID が、判定・表紙・登録に渡る。登録に渡す本は、`coverPath` を持たない（登録が、表紙から決める）。
  - 理由の対応：`copy` が返す 5 つの理由、`inspect` が返す理由、`register` が返す `DISK_FULL`・`PERMISSION_DENIED` が、そのまま `rejected` の `reason`。`copy` が失敗したとき、`inspect` 以降は呼ばれない。`inspect` が失敗したとき、`register` は呼ばれない。どの場合も、あとの本は処理される。
  - 後始末：`inspect` の拒否・`register` の `duplicate`・`register` の失敗・`imported` のどれでも、その本の作業コピーが、1 回、消される（消す対象は、`copy` が返した `workPath`）。作業領域の、ほかのファイル（試験が置いたもの）は、残る。消す操作が失敗しても、その本の結果と、あとの本は、変わらない。
  - 例外：`copy`・`inspect`・`extractCover`・`register` のそれぞれが例外を投げると、`importBooks` が、同じ例外で失敗する。`inspect` 以降の例外では、その本の作業コピーが消える。あとの本は、処理されない（`copy` が呼ばれない）。それまでに登録した本は、蔵書に残る。消す操作も失敗したとき、返る例外は、段階の例外のまま。
  - 強制終了の地点：`crashPoint` が、`import:after-copy` → `import:after-place` → `import:after-index` の順に、`imported` の本 1 冊につき、1 回ずつ呼ばれる。`duplicate` では `import:after-copy` だけ。判定で拒否した本では、呼ばれない。
  - 時計：`now` の値が、`importedAt` になる。`now` を渡さないとき、`importedAt` は、実行の前後の時刻の間にある、ISO 8601 の日時。
- **ここでは確かめないこと：** token・ダイアログ・IPC（M2-08e）、実 Electron での強制終了（M2-08e）、削除と、削除の回収が保留中の同じ ID の再登録（M2-09）。部品ごとの細かい境目は、それぞれの試験（§5.25〜5.27）が確かめる。

### 5.29 起動時のデータフォルダの試験（M2-04）

起動の順序（詳細設計§7.1 の 4）で、データフォルダを開き（`openDataFolder`）、結果を main が持つ。プロトコルの `book`・`cover` が、その有効世代を読む。結果を持つ部品は `src/main/storage/data-folder-holder.ts`（詳細設計§7.1「データフォルダを開く」）。AC は持たない（NFR-09・NFR-10 の土台）。

- **`tests/main/data-folder-holder.test.ts`（新規、MT）：** 結果を持つ部品。一時フォルダに、本物の `openDataFolder` で開く。失敗・例外は、`open` を差し替えて起こす。
  - 開く前：`state()` は `pending`。`generationRoot()` は、例外を投げる（文言は「データフォルダを、開けていない」。型の誤りで偶然に投げた例外と、区別する。開けなかったときも同じ文言）。`open` は、まだ呼ばれていない。
  - 空のフォルダを開く：`open()` が、`open` の状態を返し、`state()` も同じ。`active.json` と、有効世代（`sets/<世代ID>/` の `meta.json`・`library.json`・`settings.json`）が作られる。`generationRoot()` は、`opened.generationRoot`（`sets/<世代ID>`）を返し、そのフォルダがある。`opened.library.books` は空。`meta.json` の `appVersion` は、渡した値。
  - 同じフォルダを、別の部品で開く：同じ世代を開く（世代 ID が同じ。`sets/` の中は 1 つのまま）。
  - 開くのは 1 回だけ：`open()` を、同時に 2 回、続けて 2 回呼んでも、`open`（差し替えた関数）は、1 回しか呼ばれず、同じ状態を返す。開いたあとの `open()` は、もう一度開かない（回収も走らない：開いたあとに置いた、索引にない本が、消えない）。
  - 開けない：`open` が失敗（`IO`・`SCHEMA_UNKNOWN`・`DISK_FULL`・`PERMISSION_DENIED`）を返したとき、`unavailable`（`error` は、返った失敗のまま）。`generationRoot()` は、例外を投げる。`open()` は、例外にならない。本物の壊れた `active.json`（JSON でない）でも同じで、フォルダの中身（ファイル・フォルダ・バイト列）は、開く前と変わらない。
  - 予期しない例外：`open` が、例外を投げたとき（同期でも、非同期でも）、`unavailable`（`error` は `IO`。`detail` は固定の文言で、元のメッセージを含まない）。`onUnexpectedError` に、元の例外が 1 回だけ渡る。`onUnexpectedError` を渡さなくても、落ちない。例外のあとの `open()` は、もう一度開かない。
  - 開く関数には、`{ root, appVersion }` だけが、そのまま渡る。
  - `describeUnavailable`：`code` と `detail` から、`データフォルダを開けなかった：IO（ACTIVE_INVALID）` の形の 1 行（改行で終わる）を作る。`detail` がないとき（`DISK_FULL` など）は、`データフォルダを開けなかった：DISK_FULL`。
- **`tests/main/data-folder-protocol.test.ts`（新規、MT）：** 有効世代のレイアウトでの `book`・`cover`（M2-04 の完了条件）。部品で開いた世代に、本と表紙を置き、`createAppRequestHandler` に、`dataRoot: holder.generationRoot` を渡して要求する。
  - `app://book/<bookId>` が、`sets/<世代ID>/books/<bookId>/book.epub` を、バイト列のまま返す（200、`application/epub+zip`）。`app://cover/<bookId>` が、`cover.<拡張子>` を返す（`COVER_EXTENSIONS` の拡張子ごとに、`Content-Type` が合う）。
  - 世代の外に置いたもの（世代を挟まない `ReaderData/books/<bookId>/book.epub`、世代の名前でない `sets/e2e/books/…`、別の世代の本）は、返さない（404）。
  - 開く前（`pending`）と、開けなかったとき（`unavailable`）：`book`・`cover` は 503。応答の本文に、パスや内部の名前が入らない。壊れた `active.json` の横に、本のファイルがあっても、返さない。
- **`tests/main/storage-data-layout.test.ts`（新規、MT）：** 置き場所の規則（`data-layout.ts`）。`dataRootPath(userData)` は、`<userData>/ReaderData`（`DATA_DIR_NAME`）。`activeFilePath`・`setsPath`・`workPath`・`generationPath` が、`ReaderData` の下の、決まった場所を返す（実Electronの試験の補助 `activeGenerationRoot` と、`main/index.ts` が、同じ規則を使う）。
- **`scripts/build-modes.test.ts`（直す、コンポーネントテスト）：** 仮の置き場（`testDataRoot`）が、本番のバンドルにも、試験用のバンドルにも、1 つもない。
- **`tests/e2e/data-folder-startup.spec.ts`（新規、E2E。`@env`）：** 試験用ビルドの本物の Electron で、起動の配線を確かめる。
  - 起動すると、有効世代ができる：`<userData>/ReaderData/active.json` の `generationId` が、世代 ID の規則に合い、`sets/<世代ID>/` に `meta.json`・`library.json`（本 0 冊）・`settings.json` がある。
  - 閉じて、同じフォルダで、もう一度起動すると、同じ世代を開く：`active.json` が変わらず、`sets/` の中は、その世代の 1 つだけ。
  - `active.json` が壊れていても、起動する：画面が出る（`data-testid="library-screen"`）。壊れた `active.json`・世代・本・userdata・`work/` の中身は、1 バイトも変わらず、消えない（起動の前と後の、`ReaderData/` の全体を比べる）。`app://book/<bookId>`・`app://cover/<bookId>` は 503。
  - 開けているとき、`app://book/<bookId>` は、補助 `placeBook` で有効世代に置いた本を、バイト列のまま返す。
- **直す試験の補助：** `tests/e2e/support/book-store.ts` が、有効世代に置く。これを使う、既存の実Electronの試験（SP-01・SP-05・M1-05e の試験）は、直さずに、合格のまま。
- **ここでは確かめないこと：** 開けなかったときの案内の画面（M3 以降）。IPC の処理が、`unavailable` のときに、失敗を返すこと（M2-07〜M2-10 が、処理ごとに確かめる）。強制終了のあとの起動（M2-08e・M2-09・M2-10）。復元による世代の切り替え（M5）。標準エラーに書かれた 1 行そのもの（部品の `describeUnavailable` を確かめる。実Electronで標準エラーを拾うと、起動の直後の出力を取りこぼす）。

### 5.30 取り込みと蔵書の経路の試験（M2-08e1）

取り込み（`importBooks`。§5.28）と、蔵書の索引（`LibraryStore`。§5.26）を、画面から呼ぶ経路（`library:load`・`import:pick`・`import:fromPaths`・`import:run`）につなぐ。データフォルダを開いた結果（M2-04。§5.29）から、有効世代・作業領域・索引の束を作る部品は `src/main/storage/data-session.ts`、経路ごとの処理は `src/main/ipc/library-handlers.ts`・`import-handlers.ts`（詳細設計§6.5「取り込みと蔵書の経路の処理」）。AC は持たない（FR-LIB-01・06 の土台）。AC-01・22 の全体は、画面ができる M3 の試験が、AC-24 の取り込みの地点は、強制終了の地点を配線する M2-08e2 の試験が、確かめる。

- **`tests/main/storage-data-session.test.ts`（新規、MT）：** 束を作る部品。データフォルダの部品（`DataFolderHolder`）は、状態だけを返す偽物（状態を、試験が書き換える）にして、本物の `openDataFolder` で開いた一時フォルダの結果を、`open` の状態に入れる。
  - 開く前（`pending`）：`IO` の失敗（`detail` は `DATA_FOLDER_NOT_OPEN`）。
  - 開けたとき：有効世代のフォルダ・作業領域（`ReaderData/work`。まだ作られていなくてよい）・索引を返す。索引の `list()` は、開いた結果の本と同じ。
  - 同じ `opened` の間は、何度呼んでも、同じ索引（同じ `store`）を返す。別の `opened` になったら、新しい索引（新しい世代の本だけが載り、前の索引の本は載らない）。
  - 呼ぶたびに、今の状態を見る：`pending` のあとで `open` になると、使える。`open` のあとで `unavailable` になる状態は、本番では起きない（開く処理は 1 回）が、失敗を返す。
  - 開けなかったとき（`unavailable`）：`IO`・`SCHEMA_UNKNOWN`・`DISK_FULL`・`PERMISSION_DENIED` が、`detail`・`rejectReason` も含めて、そのまま返る。返す失敗は写しで、受け取った側が書き換えても、次の呼び出しの結果は変わらない。
  - 索引への書き込みは、有効世代の `library.json` に届く（作業領域や、データフォルダの根ではない）。
- **`tests/main/ipc-library-handlers.test.ts`（新規、MT）：** `library:load` と、`library:markOpened`（M2-10c）。束は、試験が差し込む。
  - 使えないとき：束の失敗が、そのまま返る。
  - 索引の本を、並びのまま返す。空の蔵書は、空の配列。
  - 索引が変わったあと（`store.transact` で本を足したあと）の呼び出しは、新しい索引を返す（呼ぶたびに読む）。
  - 返した配列を書き換えても、索引は変わらない。
  - **`library:markOpened`（M2-10c）：** 索引は本物（`createLibraryStore`）を、一時フォルダの有効世代に置き、`library.json` の中身で確かめる。
    - 使えないとき：束の失敗が、そのまま返り、`library.json` に触れない。
    - 蔵書にない本：`NOT_FOUND`（`detail` は `BOOK_NOT_IN_LIBRARY`）。索引（メモリ）も、`library.json` も、変わらない。
      失敗の値は、呼ぶたびに新しい（受け取った側が `detail` を書き換えても、次の呼び出しの結果に響かない）。
    - その本の `lastOpenedAt` だけが `at` に変わる（メモリの索引と、`library.json` の両方）。ほかの項目・ほかの本・並びは、変わらない。成功は `ok(undefined)`。一時ファイルが残らない。
    - すでに値のある本は、新しい `at` に置き換わる（`null` → 値 → 別の値）。同じ値の再送は、成功で、結果は同じ。いまより古い `at` でも、置き換わる。
    - 索引の更新が、直列になる：取り込み（`store.transact`）の途中で呼ぶと、その終わりまで待ち、足された本を残したまま、変わる。削除（`store.transact`）の途中で呼ぶと、その終わりまで待ち、削除されたあとの索引で確かめる（`NOT_FOUND`。削除された本は、戻らない）。2 つの本を同時に呼んでも、両方が変わる（片方が、もう一方を、上書きして消さない）。同じ本を同時に 2 回呼ぶと、あとの `at` が残る。
    - 書き込みに失敗したとき（`ENOSPC` で `library.json` の置き換えが失敗）：`DISK_FULL`。索引（メモリ）も `library.json` も、変わらない。失敗は 1 回だけで、同じ呼び出しを、もう一度すると、成功する（キューが詰まらない）。
- **`tests/main/ipc-import-handlers.test.ts`（新規、MT）：** 取り込みの 3 経路。token の登録簿は本物（時計と乱数は固定）、ダイアログは、結果を返す偽物、`importBooks` は、呼ばれた引数を記録して結果を返す偽物（つないだ流れの試験だけ、本物）。
  - `import:pick`：使えないときは、束の失敗を返し、ダイアログを開かず、token を発行しない。取り消された、または 0 件が選ばれたときは `CANCELLED`（token を発行しない）。選ばれたファイルごとに、選んだ順に token を発行する。返す値の文字列に、パスもファイル名も入らない。発行した token は、用途 `import` だけで消費でき、`restore`・`backup-save`・`markdown-save` では消費できない。
  - `import:fromPaths`：使えないときは、束の失敗を返し、token を発行しない。パスごとに、渡された順に token を発行する。
  - `import:run`：使えないときは、束の失敗を返し、token を消費しない（あとで使える）。token を渡された順に消費し、パスを同じ順に `importBooks` へ渡す。作業領域・有効世代・索引は、束のもの。結果は、`importBooks` の結果のまま。発行の記録にない・期限切れ・用途違い・使用済みの token が 1 つでもあると、`VALIDATION` を返し、`importBooks` は呼ばない（それより前の token は消費ずみ、後ろの token は、まだ使える）。`importBooks` が例外を投げたら、そのまま投げる（受け口が `IO` にする。§5.21）。
  - つないだ流れ（本物の `importBooks`・索引・データフォルダ）：F-03 を、選ぶ → 取り込む → `library:load` に載る。有効世代に本があり、作業領域は空。同じ本を続けて 2 回取り込むと、2 回目は `duplicate` で、蔵書は 1 冊のまま。**同じ本を、同時に 2 つ取り込むと、`imported` 1 つと `duplicate` 1 つ**（索引の持ち主が 1 つで、登録が直列になること。持ち主が 2 つあると、両方が `imported` になる）。EPUB でないファイルは、その本だけが `rejected`（`NOT_EPUB`）になり、同じ呼び出しの正常な本は取り込まれる。
- **`tests/e2e/import-books.spec.ts`（新規、E2E。`@env`）：** 試験用ビルドの本物の Electron で、画面の `window.readerApi` から呼ぶ。ダイアログは、起動の補助（§2.1）が置き換える。
  - ダイアログで選んだ EPUB（F-03）を取り込む：`import.pick` が、パスを含まない token を返す。ダイアログは、メインウインドウを親に、`openFile`・`multiSelections` と、EPUB だけの絞り込みで開かれる。`import.run` が `imported`（書名・言語・`id` が、F-03 の期待値と SHA-256 に合う）を返し、`library.load` に載る。`app://book/<id>` が、元のファイルと同じバイト列を返す。有効世代に `book.epub`・`library.json` の 1 件があり、作業領域は空。
  - ドロップされたファイル（`import.fromDroppedFiles`）も、同じ取り込みになる（`<input type="file">` に選ばせた `File` を渡す。M2-05c1 の試験と同じ方法）。
  - 取り込んだあとで、元のファイルを消し、同じデータフォルダで起動し直しても、`library.load` に同じ本が載り、`app://book/<id>` が同じバイト列を返す（FR-LIB-06 の土台）。
  - ダイアログを取り消すと、`CANCELLED` の失敗で、蔵書は変わらない。
  - 一度使った token と、発行していない token は、`import.run` が `VALIDATION` で断る。蔵書は変わらない。
  - データフォルダを開けなかったとき（壊れた `active.json`）：`library.load`・`import.pick`・`import.run` は、開けなかった失敗（`IO`）を返し、ダイアログは開かれない。データフォルダの中身は、変わらない。
- **直す試験の補助：** `tests/e2e/support/page-fetch.ts`（新規）：画面から URL を `fetch` して、状態・種類・大きさ・SHA-256 を返す（M2-04 の試験が、同じ内容を、自分のファイルに持っている。そちらは、直さない）。
- **ここでは確かめないこと：** 蔵書の画面と取り込みの画面（M3-03・M3-04）、AC-01・22・31 の全体（画面を通す）。強制終了の地点（M2-08e2）。取り込み中の進み具合と取り消し（要件にない）。本物の OS のファイル選択ダイアログ（実Electronの試験は、置き換える。§2.1）。

### 5.31 Electron 用のポートの単体試験（M3-01c）

詳細設計§11.1「Electron 用のポートの振る舞い」（`src/renderer/adapters/electron/electron-ports.ts`）の単体試験（UT）。Electron も DOM も使わない。窓口（`ReaderApi`。§6.3）は、呼ばれた関数の名前と引数を記録し、関数ごとに決めた `Result` を返す偽物（`tests/unit/support/fake-reader-api.ts`）。

- **`tests/unit/electron-ports.test.ts`（新規、UT）：**
  - 対応：ポートの関数ごとに（`pickSaveTarget` は種類ごとに）、窓口の関数がちょうど 1 つ、1 回だけ呼ばれ（ほかは呼ばれない）、引数がそのまま（同じ値のまま）渡り、返ってきた `Result` が、そのまま（同じ値のまま）返る。ポートの関数を 1 つ足して、試験の表に足し忘れると、落ちる（表の項目と、ポートの関数の一覧を突き合わせる）。
  - 失敗：窓口が返す失敗（`IO`・`VALIDATION`・`CANCELLED`。`detail` つき）が、そのまま返る。
  - 引数の受け渡し：`fromDroppedFiles` は、渡した `File` の配列を、複製せずに、そのまま渡す。`importBooks` は、`sources` の順をそのまま渡す。
  - URL：`bookUrl(bookId)` は `app://book/<bookId>`、`coverUrl(bookId)` は `app://cover/<bookId>`。どちらも、窓口を呼ばない。
  - 時計・識別子・エンジン：`clock()` は、タイムゾーン付きの現在の日時。`newId()` は、UUID v4 で、呼ぶたびに違う。`createEngine()` は、渡された作り方が返すものを、呼ぶたびに返す。
- **ここでは確かめないこと：** 本物の preload・main との通し（M3-04c の E2E）。`main.tsx` の選択（型検査と、既存の UI 試験・E2E の合格で確かめる）。

### 5.32 蔵書の並び順とカードの文字の単体試験（M3-03a）

詳細設計§11.7（`src/renderer/domain/ordering.ts`・`book-label.ts`）の単体試験（UT）とプロパティテスト（PT）。DOM も Electron も使わない純粋な規則なので、Node の上で動く。蔵書の本は、`makeBook`（`tests/unit/support/memory-fixtures.ts`）を土台に、日時を上書きして作る。

- **`tests/unit/ordering.test.ts`（新規、UT。`sortBooks`）：**
  - 並び順（FR-LIB-03）：既読だけ（最終閲覧日時の新しい順）、未読だけ（取り込み日時の新しい順）、既読と未読の混在（未読の取り込みが、既読の閲覧より新しくても、既読が先）。同時刻は、書籍 ID の昇順（既読・未読のそれぞれ。既読は、取り込み日時が逆順でも、見ない）。
  - 日時の比べ方：同じ瞬間を、`Z` と `+09:00` で書いた 2 冊は、同時刻（ID の順）。文字列の順と、時間の順が食い違う書き方（`2026-12-01T00:00:00+09:00` と `2026-11-30T20:00:00Z`）でも、時間の順。小数の秒（ミリ秒の違い。小数のない秒と、`.000` の秒は、同じ瞬間）。
  - 境界：空の蔵書（入力とは別の空の配列）、1 冊。
  - 入力：配列も本も凍結して渡して、書き換えない（例外にならず、結果は別の配列で、中の本は同じオブジェクト）。入力の並びを入れ替えても、結果は同じ。もう一度並べても、同じ。
- **`tests/unit/ordering.prop.test.ts`（新規、PT。`sortBooks`）：** 乱数の蔵書（書籍 ID は重ならない。日時は、少数の瞬間から選び、書き方〔`Z`・`±hh:mm`〕を乱数で変えて、同時刻が、たくさん出る）で、次の性質を確かめる。正解は、実装とは別の書き方（日時は、生成した数値のまま持ち、2 冊の前後を、規則の文を 1 つずつ書いた判定で決める）で作る。
  - 入力と同じ本を、過不足なく含む。
  - 隣り合う 2 冊が、規則どおり（前の本が、後ろの本より先）。
  - 入力の順を入れ替えても、結果は同じ。
  - 並べた結果を、もう一度並べても同じ。
  - 入力（配列と、中の本）を変えない。
- **`tests/unit/book-label.test.ts`（新規、UT。`authorsLabel`・`altCoverText`）：**
  - `authorsLabel`：0 件は「著者不明」。1 人はその名前。2 人以上は「、」でつなぐ。
  - `altCoverText`：`ALT_COVER_TITLE_CHARS` 文字以下の書名は、そのまま。それより長い書名は、先頭から `ALT_COVER_TITLE_CHARS` 文字（境界は、定数から作る）。空の書名は、空。1 文字を割らない：サロゲートペアの漢字（𠮷）、結合文字、異体字セレクタをつないだ漢字、ZWJ でつないだ絵文字の列（コードポイントで切ると、欠けた文字になる例）。
- **`tests/unit/book-label.prop.test.ts`（新規、PT。`altCoverText`）：** 乱数の文字列（結合文字・サロゲートを含む）で、結果が、元の書名の先頭の部分であること、`ALT_COVER_TITLE_CHARS` 文字以下の書名は変わらないこと、書記素の数が `ALT_COVER_TITLE_CHARS` 以下であること、もう一度かけても同じであること。
- **ここでは確かめないこと：** カードの見た目・並びが画面に出ること（M3-03c の UI・VRT）。蔵書を読み込んで並べるサービスとストア（M3-03b）。絞り込み（M4-08）。


### 5.33 蔵書の読み込みの試験（M3-03b）

詳細設計§11.2「LibraryService の作り」・§11.3（libraryStore）・§11.5（`mountApp` の起動時の読み込み）の試験。

- **`tests/unit/library-service.test.ts`（新規、UT。`createLibraryService`）：** 偽の保存先（`StoragePort` の `loadLibrary`・`loadUserData` を、試験が決めた結果にする）と、呼ばれた順を記録する書き込み先（`LibrarySink`）。
  - 成功：`loading` → `loaded` の順。本は、`loadLibrary` が返した順のまま。`position` のある本だけ、進捗になる（`0` も進捗。`position` が `null` の本は、進捗なし）。`loadUserData` は、本ごとに、その本の ID で 1 回だけ呼ばれ、先の本の返事を待たずに、全部の本について頼む（並行）。返す値は、本の配列を含む成功。空の蔵書は、空の本と、空の進捗で、`loadUserData` は呼ばれない。
  - 失敗：`loadLibrary` が失敗なら、`loading` → `loadFailed`（同じ失敗）の順で、`loaded` は呼ばれず、`loadUserData` も呼ばれない。同じ失敗が返る（`SCHEMA_UNKNOWN` も同じ）。失敗のあとに、もう一度呼ぶと、成功する（再試行）。
  - 1 冊の読書データの失敗：その本だけ、進捗がない。ほかの本の進捗は入り、`loaded` が呼ばれ、成功が返る。
  - 重なった呼び出し：先に始めた `load()` が、あとから終わっても、`sink` は呼ばれない（`loaded` が 1 回、新しいほうの結果）。先に始めたほうも、自分の結果を返す。新しいほうが先に終わっても、同じ。
- **`tests/unit/state-library-store.test.ts`（新規、UT）：** `libraryStore` の初期値（`status: 'idle'`・`error: null`・空の `progress`）と、`startLoading`・`finishLoading`・`failLoading` の操作（置き換えるものと、そのままにするもの。`failLoading` は `books`・`progress` を残す）。`createLibrarySink` が、`loading`・`loaded`・`loadFailed` を、この 3 つの操作につなぐこと。
- **`tests/ui/library-load.spec.ts`（新規、UI。`@AC-01`。足場は `tests/ui/support/library-app.ts`）：** Vite 開発サーバー上のアプリを、メモリ用のポートで組み立てる。①蔵書 3 冊（読書位置のある本 2 冊〔進捗 0.35 と 0〕、ない本 1 冊）で、起動時の読み込みで、ストアが `ready` になり、本（入れた順）と、読書位置のある本の進捗が入る。②蔵書が空でも、`ready`（空の本と進捗）。③蔵書の読み込みが失敗するポート（`SCHEMA_UNKNOWN`）では、`failed`（失敗の種類つき）になり、読み込めるようにしてから `libraryService.load()` を呼ぶと、`ready` になる。④読み込めないまま呼び直すと、`failed` のまま、失敗の種類が新しい失敗になる。⑤起動のときの `loadLibrary` の呼び出しは、1 回だけ（実 Electron の起動の補助が、起動のとき記録に入るのを待つ呼び出しの数と同じ。下の補助の変更）。失敗は、足場が、ページの中で `loadLibrary` を包んで作る（メモリ用のポートの種〔`MemorySeed`〕には、足さない）。画面の見た目は、確かめない（M3-03c）。
- **`tests/e2e/support/reader-app.ts`（直す。実 Electron の起動の補助）：** 起動のとき、画面が `library:load` を呼ぶようになった（#238 で、実 Electron の画面が、本物の窓口につながったため）。この呼び出しが、IPC の処理の記録に入ると、`tests/e2e/ipc-wiring.spec.ts` の、呼び出しの記録を順に比べる 6 件が、先頭に 1 件多い記録で落ちる（このタスクの Red。#238 の上に合わせ直した木で、実 Electron の試験を回して分かった）。補助は、起動の直後に、起動のときに呼ばれる経路（`STARTUP_IPC_CHANNELS`。いまは `library:load`）の呼び出しが記録に入るのを待ち（`expect.poll`。固定の時間は待たない）、記録の呼び出しを空にしてから、試験に渡す。待っても記録が揃わなければ、記録の中身を示して落ちる（起動のとき呼ぶ経路が増えたのに、一覧に足していないときも、ここで気づく）。例外の記録（`errors`）は、空にしない。
- **ここでは確かめないこと：** カードの表示（M3-03c）。実 Electron の通し（M3-04c の E2E）。読書データの保存（M2-10）。

### 5.34 蔵書の画面の試験（M3-03c）

詳細設計§11.8（蔵書の画面）・UI設計書§3.1「S-01 の作り」・§9（画像比較）の試験。

- **`tests/unit/grid-navigation.test.ts`（新規、UT。`moveSelection`・`isArrowKey`）：** `isArrowKey` は、4 つの矢印キーだけ真（`Enter`・文字・空・大文字小文字違いは偽）。右・左（1 つずつ。端では動かない）、下・上（1 行ずつ。先頭の行の上、最後の行の下では動かない）、最後の行が短いときの下（最後のカードで止まる。すでに最後の行なら動かない）、カードが 0 枚（0）・1 枚（動かない）、1 行のカードの数が 1（下・上が、右・左と同じ動き）、`index` が範囲の外（収めてから動く）、`columns` が 0・負・小数・`NaN`・`Infinity`（1 に直す）。
- **`tests/unit/grid-navigation.prop.test.ts`（新規、PT）：** 任意の `count`・`columns`・`index`・矢印キーで、①結果は、いつも 0〜`count - 1` の整数。②下は、後ろへだけ、上は、前へだけ動き、1 回の動きは `columns` 以内。③`index + columns` が範囲内なら、下のあとに上で、元に戻る。④1 行に収まるとき（`columns` ≥ `count`）、下・上は動かない。⑤右・左は、基準の式（`min(i + 1, count - 1)`・`max(i - 1, 0)`）と一致する。
- **`tests/unit/book-label.test.ts`（足す、UT。`progressLabel`・`progressPercent`）：** 進捗なし（`undefined`）→「未読」、0 →「0%」、1 →「100%」、四捨五入（0.356 → 36%、0.354 → 35%、0.994 → 99%、0.996 → 100%）、範囲の外（−0.1 → 0%、1.5 → 100%）、`NaN` → 0（棒が壊れない）。
- **`tests/unit/book-label.prop.test.ts`（足す、PT）：** 任意の進捗（0〜1）で、`progressPercent` は 0〜100 の整数で、進捗が増えれば、減らない（単調）。`progressLabel` は、`progressPercent` に `%` を付けた文字と一致する。
- **`tests/unit/memory-storage.test.ts`（足す、UT。`cover`・`coverUrl`）：** `cover` のある本に、`blob:` の URL（同じ本には同じ URL、本ごとに別の URL）。取得すると、シードの中身が返り、媒体の種類もシードのとおり。`cover` のない本・蔵書にない本は `null`。`deleteBook` のあと、表紙の URL も、本の URL も使えない（取得が失敗する）。シードの `cover.bytes` を、読み込んだあとに書き換えても、返す中身は変わらない（値の受け渡しの約束。§11.1）。
- **`tests/ui/library-screen.spec.ts`（新規、UI、22 件。足場は `tests/ui/support/library-app.ts`）：** Vite 開発サーバー上のアプリを、メモリ用のポートで組み立てる（表紙のある本は、シードの `cover` に、色だけの SVG〔画像として読める〕か、画像として読めないバイト列〔壊れた表紙〕を入れる）。足場は、保存先の `coverUrl` に問い合わせた本の番号と、`window` まで届いた矢印キー・`Home` の `keydown`（押していた修飾キーと、既定の動きが止められたか）を、ページの中で記録する（アプリの処理を、外から見えるようにするため。製品のコードには、試験のための仕掛けを足さない）。
  - 構造と配置（`@AC-31`、3 件）：画面（`library-screen`）の中に、`banner`（`library-toolbar`）と `main` が 1 つずつ、カードは `library-grid` の中。画面はウインドウいっぱいで、ツールバーが上、一覧の領域がその下。1280px で 7 列、余白 24px・列のすき間 16px。ツールバーは、高さ 40px・背景 `--color-surface`・下の枠 1px `--color-border`。
  - 並びと中身（`@AC-31`・`@AC-01`、3 件）：既読（最後に開いた新しい順）が先、未読（取り込んだ新しい順）が後の順に並ぶ（`data-book-id`）。各カードに、書名・著者（なければ「著者不明」）・進捗（「35%」「0%」「100%」「未読」）。進捗の棒（`book-card-progress-bar`）は、進捗があるカードだけにあり、進んだ分（`book-card-progress-fill`）の幅が、進捗の割合（枠の内側の幅に対して）。棒は `aria-hidden`（同じ情報を、進捗の文字が伝える）。
  - 表紙と寸法（`@AC-01`・`@AC-31`、5 件）：`coverPath` のある本は `book-card-cover`（`src` は `blob:`、`alt` は空、`loading="lazy"`）で、代替表紙は出ない。表紙のない本は、代替表紙（書名の先頭 8 文字。`aria-hidden`）。表紙の画像が読み込めない本は、その本だけ代替表紙になる（`error` のあと。ほかのカードの表紙は、そのまま）。`coverPath` が `null` の本は、保存先に表紙の URL を問い合わせない（本番の保存先は、表紙がなくても URL を返すので、問い合わせると、読み込みが無駄に失敗する。問い合わせた本は、`coverPath` のある本だけ）。表紙の箱は、縦横比 2:3・枠 1px・角丸 4px で、画像は箱を満たす。書名は 13px で 2 行まで、著者は 12px で 1 行（どちらも、長いと省略記号）。
  - 読み込み中と 0 冊（`@AC-01`、2 件）：読み込みが終わるまで（`loadLibrary` を保留にする）は、`library-loading` だけで、`library-empty` は出ない。終わって 0 冊なら `library-empty`（文言も。一覧の領域の中央）。本があるときは、`library-empty` も `library-loading` もない。
  - 読み込み失敗（`@AC-01`、3 件）：失敗なら、`library-error`（`data-error-code` が失敗の種類。`role="alert"`）と `library-retry`。［再試行］を押すと、`loadLibrary` がもう一度呼ばれ（1 回目 → 2 回目）、成功すれば、案内が消えて一覧が出る。`SCHEMA_UNKNOWN` は、`library-error-guidance` に、§8 の文言が出る（ほかの種類では出ない）。一覧が出たあとの読み込み直しの失敗では、前の一覧が残り、案内も出る（成功すれば、案内が消える）。
  - キーボード（`@AC-33`、4 件）：`Tab` で、最初のカードにフォーカスが入る。右・左・下・上で、選択とフォーカスが動く（1 行のカードの数は、ウインドウの幅を決めて、計算済みの `grid-template-columns` から読む）。端で止まる。最後の行が短いとき、下で、最後のカードに止まる。修飾キーなしの矢印は、動けない端でも、ブラウザの既定の動き（一覧のスクロール）を止める。修飾キー（`Ctrl`・`Alt`・`Shift`・`Cmd`）つきの矢印と `Home` は、動かさず、既定の動きも止めない（`window` まで届いた `keydown` の `defaultPrevented` で見る）。`Tab` の停止位置は、選んでいるカードだけ（`tabindex` が 0、ほかは −1）で、クリックしたカードが選ばれる。選んでいるカードのフォーカス枠は、`--color-accent` の 2px（3 つのテーマ）。
  - 配色（`@AC-33`、2 件）：計算済みのスタイルで、画面の背景・ツールバー・書名・著者・進捗の文字・棒の地と枠と進んだ分・表紙の箱の枠・代替表紙が、そのテーマの色の変数どおり（3 つのテーマ。`THEME_COLORS`）。進んだ分と地、枠と背景のコントラストが、3:1 以上。3 つのテーマで、axe のコントラスト違反が 0 件（本のある状態と、読み込み失敗の状態。検査した文字の数が下限以上：空振りしない）。
- **`tests/ui/library-screen.vrt.spec.ts`（新規、VRT、6 件。`@AC-33`、5 冊は `@AC-01` も。§9.2 の条件）：** `library-empty-{light,dark,sepia}`（0 冊）・`library-five-books-{light,dark,sepia}`（5 冊：表紙の画像 3・代替表紙 2・未読 2・著者不明 1・書名が 2 行を超える本 1・著者が長く切れる本 1）の 6 枚。撮る前に、同じ試験の中で、画面の字が、同梱のフォントだけで描かれていること（`expectOnlyTestHostFonts`。本が開いていないので、本文の明朝は確かめない）、位置（ツールバー 40px、0 冊の案内の領域、カードの左端・上端・幅、表紙の箱の縦横比、棒の割合）、計算済みの色（そのテーマの値）、画像の中身（カードの順・書名・著者・進捗の文字・表紙の種類・画像を読み込めたこと）を確かめる。基準画像は、CI の専用ジョブ（§5.2）で作る。**この画面の基準画像は、［取り込む］の追加（M3-04b）で、作り直す**（ツールバーの中身が変わるため。0 冊の画面には、［取り込む］のボタンも足される）。
- **既存の試験の直し（新しい試験は足さない）：** 画面が起動していることの目印を、`hello` の見出しから、`library-screen` に替える。UI 試験は `hello.spec.ts`・`reader-*.spec.ts` と足場 `support/reader-app.ts`（`hello` の部品を `library` にする）、実 Electron の試験は `sp05-*`・`sp07a-*`・`data-folder-startup`。画面が出る（`toBeVisible`）ことだけを確かめ、蔵書の中身は確かめない（M3-04c の E2E が確かめる）。
- **ここでは確かめないこと：** カードを押して本を開く（M3-03d。§5.39）。取り込み・ドロップ（M3-04）。削除（M3-05）。絞り込み（M4-08）。実 Electron で、表紙の画像が出ること（`app://cover/…` の配信は、M2-08・M1-05c の試験が確かめている。蔵書の画面から見えることは、M3-04c の E2E）。

### 5.35 取り込みの窓口の試験（M3-04a）

詳細設計§11.2「`import(sources)` の規則」「`pick()`・`dropped(files)` の規則」と、§11.3（libraryStore の取り込みの状態）の試験。画面（M3-04b）と、実 Electron の通し（M3-04c）は、このタスクの外。

- **`tests/unit/library-service.test.ts`（足す、UT。`createLibraryService`）：** 偽の保存先（`importBooks` を、識別子ごとの結果〔と、投げる例外〕にする）、偽のファイルの選択（`pickEpubs`・`fromDroppedFiles`）、呼ばれた順を記録する書き込み先（`LibrarySink`）。保存先・ファイルの選択・書き込み先の呼び出しは、1 つの記録に順に残す（「次の本を始める前に、進み具合を知らせた」のような、順序を確かめるため）。27 件。
  - `import`・成功（7 件）：`importStarted`（全部の冊数）→ 1 冊ずつ `importBooks` →（追加があれば）蔵書の読み直し → `importFinished` の順。`importBooks` には、識別子を 1 つずつ渡し、前の返事を待ってから次を呼ぶ（返事を保留にして確かめる）。2 冊目からは、始める前に `importProgress`（何冊目か）。成功は、試した本の結果を、試した順に返す（追加・重複・拒否が混ざっても。`importFinished` にも同じ結果）。追加された本が 1 冊でもあれば、蔵書を読み直す（`loaded` に、読み直した本が入る）。追加がなければ（重複・拒否だけ）、読み直さない。読み直しが失敗しても、取り込みの結果は変わらず、成功を返す（失敗は `loadFailed`）。識別子が空なら、何も呼ばず、空の成功を返す。
  - `import`・途中の失敗（4 件）：失敗した本で止め、残りは試さない。それまでの結果を `importFinished` に渡し、`importFailed` を呼び、同じ失敗を返す（止まる前に追加があれば、読み直す。順は、読み直し → `importFinished` → `importFailed`）。1 冊目の失敗・止まる前が重複・拒否だけのときは、読み直さない。保存先が例外を投げたら、`importFinished` で取り込み中の表示は終わらせ、例外はそのまま出す。そのあとも、取り込みを始められる（取り込み中のまま止まらない）。
  - 取り込み中の、もう 1 つの取り込み（8 件）：`import` の途中で `import`・`pick`・`dropped` を呼ぶと、何も始めず（保存先・ダイアログ・`fromDroppedFiles` を呼ばない）、`BUSY`（理由 `IMPORT_IN_PROGRESS`）を `importFailed` に出し、同じ失敗を返す。最初の取り込みは、そのまま終わる。`pick` のダイアログを開いている間も、別の取り込みは `BUSY`（ダイアログが閉じれば、また始められる）。取り込みが終わったあと・失敗で止まったあとは、次の取り込みを始められる。`load` は、取り込み中でも呼べる。
  - `pick`（5 件）：選んだ識別子を、選んだ順に取り込む。取り消し（`CANCELLED`）は、何も変えない（書き込み先も保存先も呼ばず、同じ失敗を返す）。取り消し以外の失敗は、`importFailed` に出し（`importStarted` は呼ばない）、同じ失敗を返す。何も選ばれなければ（空の成功）、何も始めず、空の結果を返す。取り消しのあとも、次の取り込みを始められる。
  - `dropped`（3 件）：渡した `File` の並びを、そのまま `fromDroppedFiles` に渡し、返った識別子を取り込む。`fromDroppedFiles` の失敗は、`importFailed` に出す。取り消し（`CANCELLED`）は、通知にしない。
- **`tests/unit/state-library-store.test.ts`（足す、UT）：** `libraryStore` の取り込みの状態（初期値。`importing: false`・`importProgress: null`・`lastImport: null`）と、`startImport`（取り込み中にして、1 冊目にし、前の結果を消す）・`advanceImport`（`current` だけを替える。取り込み中でなければ、何もしない）・`finishImport`（終わらせて、結果を入れる。0 件なら `lastImport` は `null`）。取り込みの操作は、本・進捗・読み込みの状態・失敗・絞り込みに触れない。読み込みの操作が、取り込みの状態に触れないこと（既存の試験に、`importProgress` を足す）。`createLibrarySink` が、`importStarted`・`importProgress`・`importFinished` を、この 3 つの操作につなぐこと。`importFailed` は、通知帯に、`id: 'import-failed'`・失敗の種類と理由（理由がなければ、`detail` の欄を入れない）・再試行なし・閉じられる、で出し、続けて呼んでも 1 件に置き換わり、`libraryStore` は変えないこと。ほかの取り込みの書き込みは、通知帯に出さないこと。
- **ここでは確かめないこと：** 画面（［取り込む］・ドロップ・進行表示・D-01。M3-04b）。実 Electron の通し（M3-04c の E2E）。`importBooks`・`pickEpubs` の実装（M2-08e1・M3-01c の試験）。識別子の有効期間（60 秒）を超える取り込みの扱い（イシュー #243 で決める。詳細設計§11.2「既知の限界」）。

### 5.36 読書データの保存の試験（M2-10b）

詳細設計§8.4（`src/main/storage/userdata-store.ts`、`data-files.ts` の `parseUserDataFile`）と、§6.5（`src/main/ipc/userdata-handlers.ts`、`data-session.ts`）の単体試験（MT）。Electron を使わない。実際の一時フォルダ（`createFixture`。§5.26）の `userdata/<bookId>.json` で、中身を確かめる。失敗は、`AtomicFs` の偽物（`failingFs`）で、段階ごとに起こす。強制終了の地点は、呼ばれた地点を記録し、その時点のデータフォルダの写しを取る偽物の `CrashPoint` で確かめる（§5.26 の強制終了の確かめ方と同じ）。

- **`tests/main/storage-data-files.test.ts`（既存に足す、MT）：`parseUserDataFile`**
  - 通る値：位置・しおり・ハイライトの全項目を持つ値は、同じ中身で通る。空の読書データ（`position` が `null`・空の配列）も通る。
  - 知らない項目（最上位・位置・しおり・ハイライトのそれぞれ）は捨てる。`__proto__` は、写らない。
  - 版：整数でない・1 未満・文字列・欠落は `VALIDATION`。`SCHEMA_VERSION` より大きい版は `SCHEMA_UNKNOWN`（ほかの項目が壊れていても、版の判定が先）。
  - `bookId`：欠落・形が違う・引数の本と違うは `VALIDATION`。`detail` に、入力の値を含めない。形が違うものと、引数の本と違うものは、`detail` で区別できる（形の検査を飛ばしても失敗にはなるが、理由が「別の本」に紛れる）。
  - `position`：欠落（`undefined`）・形が違うは `VALIDATION`（`detail` に `position`）。
  - `bookmarks`・`highlights`：配列でない・要素が不正は `VALIDATION`（`detail` に、`bookmarks[1]` のように、何番目か）。同じ `id` が 2 件あれば `VALIDATION`。しおりとハイライトで、同じ文字列の `id` があっても通る（別の集まり）。
  - オブジェクトでない値（`null`・配列・文字列・数）は `VALIDATION`。
  - 返す値は新しいオブジェクトで、入力を、あとで書き換えても響かない。
- **`tests/main/storage-userdata-store.test.ts`（新規、MT）：`createUserDataStore`**
  - 読む：ファイルがなければ、空の読書データ（ファイルは作らない）。あれば、その中身。壊れた JSON は `VALIDATION`、形の違うものは `VALIDATION`、新しい版は `SCHEMA_UNKNOWN`、別の本の `bookId` が入ったものは `VALIDATION`、`<id>.json` の場所がフォルダなら `IO`。どれも、ファイルは変わらない。`load` が返した値を書き換えても、次の `load`・ファイルは変わらない。
  - 位置：`savePosition` は、位置だけを置き換える（しおり・ハイライトは、そのまま）。ファイルがなければ、空の読書データに位置を入れて作る。2 回目は置き換え（1 つのまま）。
  - しおり・ハイライト（同じ規則を、両方で確かめる）：`upsert` は、同じ `id` がなければ末尾に足し、あれば、その場所で置き換える（並びが変わらない）。同じ内容を 2 回送っても、ファイルの中身が同じ（冪等）。`delete` は、その `id` を除く。`id` がなければ、成功して、ファイルは変わらない（ファイルがなければ、作らない）。位置と、もう一方の集まりは、変わらない。しおりとハイライトで、同じ文字列の `id` があっても、互いに響かない。
  - 書いたファイル：インデント 2・末尾に改行で、`parseUserDataFile` で読める。ほかの本のファイルは、変わらない。
  - 検査：形の違う値（範囲外の進み具合など）を渡すと、`VALIDATION` で、何も書かない（ファイルの中身も、一時ファイルも、変わらない）。
  - ファイルに書くのは、検査が返した値：知らない項目を持つ位置・しおり・ハイライトを渡しても、ファイルには、知らない項目が書かれない。
  - 読めないファイルは、書き換えない：壊れた JSON・形の違うもの（`VALIDATION`）と、新しい版（`SCHEMA_UNKNOWN`）のとき、書く操作は、その失敗を返し、ファイルのバイト列が変わらない。
  - 直列：同じ本への、待たずに続けて呼んだ複数の操作が、呼んだ順に、1 つずつ動く（同じ本に `upsertBookmark` を、待たずに 20 回呼ぶと、20 件が残る。`load` は、それまでの書き込みの結果を見る）。違う本は、互いを待たない（片方のキーを止めても、もう片方は終わる）。渡した `queue` に、キー `userdata:<bookId>`（`userdataQueueKey`）で積まれる。失敗した操作のあとの操作は、動く。
  - 差し替えた `AtomicFs` の 4 つの操作が、すべて、差し替えた側を通る：成功のときは、一時ファイルを作る → `rename`（宛先は `<id>.json`）→ フォルダの `fsync`（`userdata/`）の順で、消す操作は呼ばれない。`rename` が失敗すると、残った一時ファイルを消す操作（`userdata/` の中の一時ファイル）も、差し替えた側を通る。
  - 失敗：書く操作の、一時ファイルを作る・`rename` のそれぞれで、`ENOSPC` → `DISK_FULL`、`EACCES`・`EPERM` → `PERMISSION_DENIED`、それ以外 → `IO`。どれも、ファイルの中身が変わらず、一時ファイルが残らない。失敗のあとの操作は、成功する。
  - 強制終了の地点（`userdata:before-rename`）：書くたびに、1 回、一時ファイルを書いたあと・`rename` の前に呼ばれる（その時点で、`<id>.json` は、変更前のまま、同じフォルダに、一時ファイルがある）。読むだけの操作と、何も書かない操作（ない `id` の `delete`）では、呼ばれない。地点の写しを開き直す（回収を含む。§5.17）と、`<id>.json` は変更前の中身で、一時ファイルは残らない。地点のあと、`rename` が成功すれば、変更後の中身になる。地点は、`rename` の失敗の注入と、同時に使える（地点が呼ばれてから、失敗する）。
- **`tests/main/ipc-userdata-handlers.test.ts`（新規、MT）：6 経路**
  - 束が使えないとき：束の失敗を、そのまま返し、書き手を呼ばない（6 経路とも）。
  - 蔵書の索引にない `bookId`：`NOT_FOUND`（`detail` は `BOOK_NOT_IN_LIBRARY`）。書き手を呼ばない（6 経路とも）。索引は、呼ぶたびに見る（あとから索引に載った本は、使える）。束も、呼ぶたびに尋ねる。
  - 蔵書にある本：書き手の同じ名前の操作に、入力（`bookId` と値）を、そのまま渡し、結果を返す。`userdata:load` は読書データ、ほかは値のない成功。書き手の失敗（`DISK_FULL` など）は、そのまま返る。
  - つないだ流れ（本物の索引と書き手）：蔵書に本を足す → 位置・しおり・ハイライトを保存 → `userdata:load` に、保存した値が載る。有効世代の `userdata/<id>.json` に届く。
- **`tests/main/storage-settings-store.test.ts`（新規、MT）：`createSettingsStore`・`parseSettingsFile`（詳細設計§8.4.1。M2-10a）**
  - 読む：データフォルダを作った直後は既定の設定。ファイルがなければ、既定の写し（ファイルは作らない。返した値を書き換えても、次の読み取りも既定も変わらない）。壊れた JSON・形の違う値・範囲の外・刻みでない値は `VALIDATION`（`detail` に `settings.json` と項目名。既定値で補わない）、新しい版は `SCHEMA_UNKNOWN`。知らない項目は捨てる。置き場所がフォルダなら `IO`。
  - 書く：置き換えて、`parseSettingsFile` で読み直せる（インデント 2・末尾に改行。冪等。世代のほかのファイルは変わらない）。検査に通らない値（新しい版は `SCHEMA_UNKNOWN`）は、ファイル操作を始めずに失敗。壊れた設定ファイルは、読まずに置き換える。
  - 直列：待たずに 20 回の `save`（呼んだ順）、`load` は先に呼んだ `save` を見る、キー `settings` の処理を待つ（ほかのキーは待たない）、失敗のあとも動く。
  - 失敗：一時ファイルを作る・置き換えるそれぞれで `ENOSPC`・`EACCES`・`EPERM`・`EIO` を起こし、`DISK_FULL`・`PERMISSION_DENIED`・`IO`、中身は元のまま、一時ファイルは残らない。差し替えた `fs` を通ること。
- **`tests/main/ipc-settings-handlers.test.ts`（新規、MT）：2 経路**（`settings:load`・`settings:save`）：束の失敗をそのまま返す。書き手への引数と結果の受け渡し（`save` の成功は値のない成功）。本物の書き手でのつないだ流れ。
- **`tests/main/storage-data-session.test.ts`（更新、MT）：** 束の `settings` が、同じ `opened` の間は同じもの、書き込みが束の `queue` のキー `settings` に積まれ、有効世代の `settings.json` に届く。
- **`tests/main/storage-data-session.test.ts`（既存に足す、MT）：束の `userData`・`queue`**
  - 同じ `opened` の間は、同じ `userData`・同じ `queue`。別の `opened` になったら、新しいもの（新しい世代の `userdata/` に書く）。
  - 読書データの書き込みは、有効世代の `userdata/<id>.json` に届く。
  - 索引の `transact` も、読書データの操作（キー `userdata:<bookId>`）も、束の `queue` に積まれる：`queue.drain()` は、索引の `transact` の終わりを待つ。束の `queue` で、キー `userdata:<bookId>` を塞ぐと、同じ本の読書データの操作は、塞ぎが解けるまで終わらない。
- **`tests/e2e/ipc-wiring.spec.ts`（既存）：** 変えない。差し込み（`setBehavior`）のある経路は、差し込みが先に動く（詳細設計§7.1 の「IPC の処理の差し替え」）ので、本番の処理を足しても、結果は変わらない。
- **`tests/e2e/userdata-wiring.spec.ts`（新規、E2E、2 件。`@env`）：** 6 経路が、本番の処理につながっていること（`src/main/index.ts` の配線）を、実 Electron で確かめる。差し込み（`setBehavior`）は使わない（差し込むと、本番の処理を通らない）。
  - 蔵書にない本（形は正しい `bookId`）への 6 経路の呼び出しは、すべて `NOT_FOUND`（`detail` は `BOOK_NOT_IN_LIBRARY`）。経路がつながっていないときの `IO`（「ハンドラがない」）と区別できる。`userdata/` に何も書かれず、main の例外の記録（`reader.ipc.errors()`）は空。
  - ダイアログで選んだ EPUB（F-03）を取り込むと、`userdata:load` は空の読書データ（位置なし・しおりなし・ハイライトなし）を返す。位置・しおり・ハイライトを保存すると、読み直した値と `userdata/<bookId>.json` の両方に出る。しおり・ハイライトを削除すると（もう 1 回呼んでも成功する）、位置だけが残る。`userdata/` には、`<bookId>.json` だけが残る（一時ファイルがない）。
  - 実 Electron で、再起動をまたぐ保存と、地点での強制終了を確かめる試験は、M2-10d（#248）。
- **ここでは確かめないこと：** 設定の保存（M2-10a）、`library:markOpened`（M2-10c。§5.30 の `ipc-library-handlers.test.ts`）、実 Electron の再起動をまたぐ保存と強制終了（M2-10d）、画面からの保存（M3-12b。§5.41）、削除との競合（M2-09）、電源断（NFR-09 の対象外）。

### 5.37 取り込みの入口の試験（M3-04b1）

詳細設計§11.8「取り込みの入口（M3-04b1）」・UI設計書§3.1「S-01 の取り込みの入口」・§6.1（`Cmd+O`）・§9（画像比較）の試験。取り込みの結果の画面（D-01。M3-04b2）、ドロップの枠（M3-04b3）、実 Electron での通し（M3-04c）は、このタスクの外。

- **`tests/unit/library-keys.test.ts`（新規、UT、5 件）・`tests/unit/library-keys.prop.test.ts`（新規、PT、2 件）：** `isImportKey`。`Cmd+o` と `Cmd+O`（Caps Lock のとき）は真。`Cmd` なしの `o`・`Ctrl+o`・`Option+o`、Shift・Ctrl・Option のどれかがついた `Cmd+o`、`Cmd` と `o` 以外のキー（`p`・`0`・`Enter`・ギリシャ文字のオミクロン・全角の `Ｏ`）は偽。性質：どんな修飾キーの組み合わせと文字列でも、結果は「`Cmd` だけを押していて、`key` が `o` か `O`」と一致する（文字列は、`fast-check` の任意の文字列）。`o`・`O` と修飾キーの 16 通りの全部でも、同じ。
- **`tests/unit/ui-library-keys.test.ts`（新規、UT、12 件）：** `installLibraryKeys`（`Cmd+O` の配線）。作り物の `document` とイベントで、ブラウザなしで確かめる（`ui-reader-keys.test.ts` と同じ形）。`Cmd+O` は、`preventDefault()` を 1 回呼び、取り込みを 1 回始める。Caps Lock で大文字になった `Cmd+O`（`key` が `O`）も、同じ。Shift・Ctrl・Option のどれかがついた `Cmd+O`、`Cmd` なしの `o`、`Cmd+P` は、`preventDefault()` も、取り込みも、しない（5 件）。変換の途中（`isComposing`）の `Cmd+O` は、受け流す。ほかが処理済み（`defaultPrevented`）の `Cmd+O` も、受ける（見送らない。詳細設計§11.8）。続けて押すと、そのたびに取り込みを始める（取り込み中かどうかは、呼ばれる側が決める。ここで間引くと、取り込み中に `preventDefault()` を呼ばなくなる）。`keydown` の聞き手を 1 つだけ足し、返す関数で外す。外したあとのキーには、何もしない。
- **`tests/unit/ui-library-messages.test.ts`（新規、UT、4 件）：** `importProgressMessage`（「3冊中2冊目」・1 冊だけの「1冊中1冊目」・2 桁の「12冊中10冊目」）と、`LIBRARY_MESSAGES.importButton`（「取り込む」）。
- **`tests/ui/library-import.spec.ts`（新規、UI、15 件。`@AC-01`・`@AC-31`・`@AC-33`。足場は `tests/ui/support/library-app.ts`）：** アプリの殻（`mountApp`）をメモリ用のポートで動かし、［取り込む］・0 冊の案内のボタン・`Cmd+O`・進行表示を確かめる。足場に、ファイル選択（`pickEpubs`）の結果（取り消し、または、選ぶ本の番号）と保留、`importBooks` の 1 冊ごとの保留と失敗を、ページの中で決める仕掛けを足す（`LibraryBootOptions.importable`：取り込める本。`setPick`・`holdPick`・`releasePick`・`holdImports`・`releaseImport`・`failImportAt`・`pickCalls`・`importCalls`・`noticeCodes`・`importOutsideScreen`）。製品のコード（メモリ用のポート）には、試験のためだけの仕組みを足さない（足場が、ページの中で `pickEpubs`・`importBooks` を包む）。もうひとつ、足場（`library-app.ts`・`reader-app.ts`）で、試験のページに同居する本体のアプリ（`#root`）を `inert`（フォーカスも、押すことも、読み上げも受けない）にする：そのアプリの蔵書の画面にも［取り込む］ができて、DOM の順で先にあるため、`Tab` が、試験用のアプリに届かなくなる。読書の画面の試験（`reader-screen.spec.ts` の `Tab` の試験）も、同じ理由で守る。
  - 形（2 件、`@AC-31`）：ツールバーの［取り込む］は、左端から 12px、縦は中央、13px・枠 1px・角丸 4px・内側の余白（縦 4px・横 10px）で、取り込み中でなければ進行表示は出ない。0 冊の案内は、領域の中央に、案内の文の下に［取り込む］が、すき間 12px で縦に並び、ツールバーの［取り込む］も残る（本があるときと、読み込み中は、案内のボタンは出ない）。
  - 入口（5 件、`@AC-01`・`@AC-33`）：［取り込む］（ツールバー）を押すと、ファイル選択が 1 回だけ開き、取り消しても、蔵書・進行表示・通知（`noticeCodes`）が変わらない。0 冊の案内の［取り込む］も、同じ。`Tab` で［取り込む］（ツールバーが先）にフォーカスが入り（アクセントの色の 2px の枠。要素から 2px 離す）、マウスで押したときも、枠が出て（`:focus`）、`Enter` と `Space` で押せる。`Cmd+O` は、ファイル選択を 1 回開く。Shift・Ctrl・Option つきの `Cmd+O` と、`Cmd` なしの `O` は、開かない。蔵書の画面でないとき（データ管理の仮の画面）の `Cmd+O` は、開かない。蔵書の画面に戻ると、また開く。キーをブラウザに渡さないこと（`preventDefault()` を呼んだか）は、ここでは確かめない：試験のページには、本体の起動処理（`main.tsx`）のアプリの蔵書の画面も付いていて、そちらも `Cmd+O` で `preventDefault()` を呼ぶので、`defaultPrevented` が、どちらの結果か分からない。単体の試験（`ui-library-keys.test.ts`）が確かめる。
  - 取り込み中（6 件、`@AC-01`・`@AC-33`）：3 冊を選ぶと、進行表示が「3冊中1冊目」→「3冊中2冊目」→「3冊中3冊目」と進み（`role="status"`）、終わると消えて、取り込んだ 3 冊が一覧に出る（1 冊ごとの `importBooks` を、保留して進める）。取り込み中の［取り込む］（ツールバー・0 冊の案内）は、`aria-disabled="true"` で、文字が補足の色、カーソルが矢印になり、薄くはなく（`opacity` が 1）、押しても `Cmd+O` でも、ファイル選択は開かない。押せる状態のカーソルは指。フォーカスは外れない（`document.activeElement` が、押したボタンのまま）。終わったら、`aria-disabled` が消え、また開ける。ダイアログを開いている間（保留）の、続けての押下（ボタンの連打と `Cmd+O`）は、ファイル選択を 1 回しか開かず、`BUSY` の通知も出ない。閉じれば、また開ける。画面の外（ドロップなど）で始まった取り込みの間も、`Cmd+O` と［取り込む］は、ファイル選択を開かず、`BUSY` の通知も出ない（足場の `importOutsideScreen` が、画面を通さずに、窓口 `LibraryService.import` へ渡す。ファイル選択を開いている間の印が立たないので、取り込み中かどうかを読み直す守りだけが、これを止める）。2 冊目の取り込みが失敗して止まると、進行表示は消え、［取り込む］はまた押せ、1 冊目は一覧に出て、失敗の通知（`IO`）が 1 件出る。取り込み中も、一覧の矢印キーで、カードの選択が動く。
  - 色（2 件、`@AC-33`）：3 つのテーマで、［取り込む］の文字（`--color-text`）・枠（`--color-border`）・フォーカス枠（`--color-accent` の 2px）・押せない状態の文字（`--color-text-sub`）と、進行表示の文字（`--color-text-sub`）が、テーマの値（計算済みスタイル）。3 つのテーマで、axe のコントラスト違反が 0 件（0 冊の状態と、取り込み中の状態）。
- **`tests/ui/library-screen.spec.ts`（直す、UI）：** 0 冊の案内の文の確認を、入れ物（`library-empty`）でなく、案内の文（`library-empty-message`）で行う（入れ物に、ボタンの文字が入るため）。入れ物の位置の確認は、そのまま。
- **`tests/ui/library-screen.vrt.spec.ts`（足す・直す、VRT）：** S-01 の画像比較 6 件（0 冊・5 冊 × 3 テーマ）は、ツールバーに［取り込む］が、0 冊には案内のボタンが入るので、基準画像を、CI の専用ジョブ（Update snapshots）で作り直す。画像の前の確認に、ツールバーの［取り込む］（位置・色）と、0 冊の案内のボタン（位置・色）を足す。取り込み中の画像を足す（1 件、ダーク、`@AC-33`。5 冊の一覧に、進行表示「3冊中2冊目」と、押せない状態の［取り込む］。画像の前に、進行表示の位置・色、［取り込む］の押せない状態を確かめる。取り込みは `Cmd+O` で始める：マウスで押すと、［取り込む］にフォーカスの枠が出て、画像に写る）。基準画像は 7 枚（`library-empty-*`・`library-five-books-*` の 6 枚を作り直し、`library-importing-dark.png` を足す）。6 枚は、変更が画像比較の許容に収まり、専用ジョブだけでは作り直されない。ブランチでいったん消してから、専用ジョブで作る（§5.2 の 5）。
- **ここでは確かめないこと：** 取り込みの結果の画面（D-01。M3-04b2）、ドロップ（M3-04b3。§5.42）、実 Electron で、ダイアログから取り込めること・`Cmd+O` が効くこと（M3-04c の E2E）。Electron のメニューの項目としての `Cmd+O`（メニューの設計のあと）。

### 5.38 取り込み結果の試験（M3-04b2）

詳細設計§11.8「D-01 取り込み結果（M3-04b2）」・UI設計書§3.5「D-01 取り込み結果の作り」・§6.4（フォーカス）・§8（文言）・§9（画像比較）の試験。ドロップの枠（M3-04b3）、実 Electron での通し（M3-04c）は、このタスクの外。

- **`tests/unit/ui-import-result-messages.test.ts`（新規、UT、5 件）：** `IMPORT_RESULT_MESSAGES`（見出し「取り込み結果」、「閉じる」）。`IMPORT_REJECT_MESSAGES`：キーが、取り込めなかった理由 10 種類のすべてで、過不足がなく、文言が UI設計書§8 の表と同じ。`importOutcomeMessage`：`imported` は「追加しました」、`duplicate` は「すでに蔵書にあります」、`rejected` は、10 種類のすべてで、「取り込めません：」に、その理由の文言を続けたもの。
- **`tests/unit/state-library-store.test.ts`（足す、UT、3 件）：** `dismissImportResult`：結果（`lastImport`）を消す。取り込み中の状態（`importing`・`importProgress`）・本・読み込みの状態には触れない。結果がないとき、状態を変えない（購読している側に、知らせない）。
- **`tests/ui/library-import-result.spec.ts`（新規、UI、15 件。`@AC-01`・`@AC-03`・`@AC-31`・`@AC-33`。足場は `tests/ui/support/library-app.ts`）：** アプリの殻をメモリ用のポートで動かし、取り込みの結果（D-01）を確かめる。足場に、取り込める本のほかに、すでにある本・取り込めない本（理由つき）の結果を決める仕掛け（`LibraryBootOptions.importOutcomes`。`setPick` の番号は、`importable`、`importOutcomes` の順に続けて数える）を足す。
  - 内容（4 件、`@AC-01`・`@AC-03`）：1 冊取り込むと、結果が開く（ダイアログ・見出し「取り込み結果」・1 行・ファイル名・「追加しました」・［閉じる］）。取り込めた・すでにある・取り込めない（DRM）の 3 つは、取り込んだ順に並び、行の `data-status`・`data-reject-reason`・文言が、UI設計書§3.5・§8 のとおり。ファイルを選ばなかったとき（取り消し）は、開かない。2 冊目の取り込みが失敗して止まったときは、1 冊目の結果が開き、失敗の通知（`IO`）も、1 件出る。取り込めない理由 10 種類の全部が、§8 の文言で並び、閉じたあと、次の取り込める本が、また取り込める（AC-03）。
  - 閉じる・フォーカス（6 件、`@AC-33`）：［閉じる］のクリック・`Enter`・`Space`・`Esc` のどれでも閉じ、フォーカスが、開く前の［取り込む］（ツールバー）に戻る。開いたとき、フォーカスは［閉じる］にある。続けて、もう一度取り込むと、新しい結果だけが並ぶ（前の結果は残らない）。`Esc` で、ブラウザは、勝手に閉じない：結果を消す操作（`libraryStore.dismissImportResult`）を、何もしないものに差し替えると、`Esc` を押しても、その操作が 1 回呼ばれるだけで、ダイアログは開いたまま（開いているかを決めるのは、蔵書の結果だけ）。もとに戻して［閉じる］を押すと、閉じる。`Cmd+O` で始め、カードにフォーカスがあったときは、閉じると、そのカードに戻る。0 冊の案内の［取り込む］から始めたとき（本が入ると、そのボタンは消える）と、フォーカスがどこにもなかったとき（`body`）と、戻り先のカードが、開いている間に蔵書から消えたときは、閉じると、ツールバーの［取り込む］に戻る。開いている間：`Tab`・`Shift+Tab` で、フォーカスが、後ろの画面の要素には行かない（ダイアログの中か、ページの外だけ。ブラウザの試験環境は、最後の要素からの `Tab` で、ページの外に出る。Electron は、先頭へ戻す）。後ろの［取り込む］のあった位置に当たるのは、ボタンでなく、ダイアログ（覆い）で、そこを押しても、`Cmd+O` でも、ファイル選択は開かず、`BUSY` の通知も出ない。覆いを押しても、閉じない。
  - 配置（3 件、`@AC-31`）：狭いウインドウ（幅 400px）では、幅が、ウインドウの幅から左右 24px ずつを引いた幅（352px）になり、横にあふれない。ダイアログは、ウインドウの中央に、幅 480px（余白 16px）で出て、見出し・並び・［閉じる］が、縦に並ぶ（位置と大きさ）。行は、ダイアログの内側いっぱいに広がり（左端が、枠と余白の内側、幅が 446px）、印（黒丸）が付かない。［閉じる］は、右寄せで、文字の幅のまま（内側いっぱいには伸びない）。行のすき間 8px。長いファイル名は、折り返して、横にあふれない（日本語の長い名前と、切れ目のない英数字の長い名前）。行が多いとき（30 件）は、開いたとき、フォーカスが［閉じる］にある（スクロールする並びには当たらない）。ダイアログの高さが、ウインドウの高さの内（上下 24px の余白）に収まり、並びだけが、縦にスクロールする。見出しと［閉じる］は、位置が動かない。
  - 色（2 件、`@AC-33`）：3 つのテーマで、ダイアログの背景（`--color-surface`）・文字・枠（`--color-border`）、ファイル名（`--color-text`）、結果の文言（追加・すでにある：`--color-text-sub`、取り込めない：`--color-danger`）、［閉じる］の文字・枠・フォーカス枠（`--color-accent` の 2px）、後ろの覆い（`--color-bg` を 70% に薄めた色）が、テーマの値（計算済みスタイル）。3 つのテーマで、axe のコントラスト違反が 0 件、名前の参照（`aria-labelledby`）に違反がない（3 つの結果が並んだ状態。名前そのものは、内容の 1 件目が `toHaveAccessibleName` で確かめる：axe の名前の規則〔`aria-dialog-name`〕は、標準の `<dialog>` には、当たらない）。
- **`tests/ui/library-import.spec.ts`（直す、UI）：** 取り込みが終わると、結果（D-01）が開き、後ろの画面は押せなくなるので、取り込みが終わったあとに、後ろのボタンを押す試験は、先に結果を閉じる。結果が開くことの確認は、新しい試験が持つ。
- **`tests/ui/library-screen.vrt.spec.ts`（足す、VRT）：** D-01 の画像比較 1 件（ダーク、`@AC-33`）。5 冊の一覧の上に、3 つの結果（追加・すでにある・DRM で取り込めない）が並んだ状態。画像の前に、ダイアログの位置・大きさ・色、［閉じる］のフォーカス枠を確かめる。基準画像 `import-result-dark.png` は、CI の専用ジョブ（Update snapshots）で作る（新しい画像なので、§5.2 の 5 の作り直しは要らない）。
- **ここでは確かめないこと：** ドロップ（M3-04b3）。ドロップの間に D-01 が開いているときの扱い（M3-04b3 が決めた。§5.42）。実 Electron で、ダイアログから取り込んだ結果が出ること（M3-04c の E2E）。取り込めなかった理由が、実際の取り込み（main）で、この 10 種類のそれぞれになること（M2 の MT・EC が確かめた）。通知帯（M3-15）の描画。


### 5.39 本を開く試験（M3-03d）

詳細設計§11.2「`markOpened(bookId)` の規則」・§11.5（`openBook`）・§11.8「本を開く（M3-03d）」・UI設計書§3.1「S-01 から本を開く」の試験。ここで、蔵書のカードを押すと、本が開き（S-02）、戻ると、いま開いた本が先頭に並ぶ。本文の表示（実エンジン）・位置の保存と復元・実 Electron での通し（M3-04c の E2E）は、このタスクの外。

- **`tests/unit/library-service.test.ts`（足す、UT、6 件。`markOpened`）：** 偽の保存先（`markOpened` を、試験が決めた結果にする）、偽の時計、呼ばれた順を記録する書き込み先（`LibrarySink`）。保存先に、本の ID と、そのときの日時（`clock()`）を渡し、成功なら、書き込み先に `opened(bookId, at)` を知らせて、成功を返す（呼ばれた順は、保存先、書き込み先）。失敗なら、`markOpenedFailed(error)` を 1 回知らせ、`opened` は知らせず、同じ失敗を返す。日時は、呼ぶたびに、時計を読む。保存先の `markOpened` のほかは呼ばない（蔵書・読書データの読み直し、ファイルの選択を呼ばず、読み込み・取り込みの書き込みも、知らせない）。取り込みの途中でも、断らず、記録して、取り込みの書き込みの順を乱さない（取り込み中の印は、変えない：もう 1 つの取り込みは、これまでどおり `BUSY`）。続けて 2 回呼ぶと、2 回とも保存先に渡す（まとめない）。
- **`tests/unit/state-library-store.test.ts`（足す、UT、7 件）：** `markBookOpened(bookId, at)`（4 件）：その本の `lastOpenedAt` だけを替え、ほかの本は、同じ参照のまま。蔵書以外の状態（`progress`・読み込みの状態・失敗・絞り込み・取り込みの状態）は替えない。蔵書にない本のとき、すでに同じ日時のときは、状態を変えない（購読している側に、知らせない）。`createLibrarySink`（3 件）：`opened` を `markBookOpened` につなぐ（通知帯には出さない）。`markOpenedFailed` は、通知帯に、`id: 'mark-opened-failed'`・失敗の種類と理由（理由がなければ、`detail` の欄を入れない）・再試行なし・閉じられる、で出し、続けて呼んでも 1 件に置き換わり、`libraryStore` は変えない。
- **`tests/unit/reader-actions.test.ts`（足す・直す、UT、4 件を足す）：** 偽の蔵書の窓口（`markOpened`）を足し、呼ばれた順に記録する。開けたら、`open` が終わってから、窓口の `markOpened` を、その本の ID で 1 回呼び、終わるまで `openBook` は戻らない。開けなかったら、呼ばない（開けなかった本を、先頭に出さない）。記録に失敗しても、`open` の結果（成功）をそのまま返し、画面は `reader` のまま、`sink.failed` は呼ばない（記録の失敗は、窓口が通知にする）。戻る（`backToLibrary`）は、呼ばない。既存の 3 件（開く・開けなかった・すでに `reader`）の、呼ばれた順の期待を、`markOpened` の分だけ直す。
- **`tests/ui/library-open.spec.ts`（新規、UI、12 件。`@AC-01`・`@AC-31`・`@AC-33`。足場は `tests/ui/support/library-app.ts`）：** アプリの殻（`mountApp`）を、メモリ用のポートと、偽エンジン（`FakeEngine`）で動かし、蔵書のカードから、読書の画面に入り、戻るまでを確かめる。足場に、次を足す：偽エンジンを、メモリ用のポートに渡す（`createEngine`。要素は、空の `<div>`）。`LibraryBootOptions.now`（`Ports.clock` が返す日時）。`LibraryBootOptions.openFailure`（偽エンジンの `open` の失敗。ページの中で、あとから変える `setOpenFailure` も）。`failMarkOpened`（保存先の `markOpened` の失敗）。保存先の `markOpened` に渡された、本の ID と日時の記録（`markOpenedAsked`）。保存先に `bookUrl` を問い合わせた本の ID の記録（`bookUrlAsked`。開いた本を確かめる）。偽エンジンの `open` が呼ばれた回数（`engineOpenCalls`）。
  - 開く（4 件、`@AC-01`）：カードをクリックすると、読書の画面（`reader-screen`）に替わり、蔵書の画面は、画面から外れる。偽エンジンの `open` は 1 回、保存先に `bookUrl` を問い合わせた本は、押した本。先頭のカードにフォーカスを入れて（選択を先頭にして）から、別のカードに、フォーカスを動かさずに、クリックのイベントだけを届けると、押したほうが開く（選択を、読まない。選択が空の最初の状態では、「選択のカードを開く」誤りと見分けがつかないので、選択を入れてから押す）。表紙も著者もない本も、同じに開ける。取り込み中（`importBooks` を保留）でも、2 番目の本を押すと開き、開いた記録は、断られずに、その場で保存先へ渡る（`markOpenedAsked`）。取り込みは、続いている（進行表示が残り、保留を進めると、取り込めた本が、戻った蔵書に並ぶ）。戻った蔵書では、取り込み中に開いた本が先頭に並び、最終閲覧日時は、時計の日時（記録が断られていたら、先頭に上がらない）。
  - キーボード（3 件、`@AC-33`）：`Tab` でカードにフォーカスを入れ、`Enter` で開く。`Space` でも開く。矢印キーで動かしたカードで、`Enter` を押すと、動かした先の本が開く。
  - 戻ったとき（3 件、`@AC-31`）：未読の本を開いて、［蔵書へ戻る］で戻ると、その本が先頭に並び（最終閲覧日時 = 時計の日時）、もとの先頭は 2 番目になる。ほかの本の並びは、そのまま。ストアの、その本の `lastOpenedAt` は、時計の日時。保存先の `markOpened` は、その本の ID と日時で 1 回。続けて 2 冊を開いて戻ると、あとに開いた本が先頭、その次が先に開いた本（時計を進めて確かめる）。戻ったとき、`Tab` の停止位置（`tabindex="0"`）は、先頭のカード（選択は、取り付け直しで、先頭に戻る）。
  - 失敗（2 件、`@AC-01`）：偽エンジンの `open` が失敗するとき、読書の画面に替わったあと、蔵書の画面に戻り、失敗の通知が 1 件（種類は、失敗の種類）。保存先の `markOpened` は呼ばれず、並びは、変わらない。記録（`markOpened`）が失敗するとき、読書の画面は、そのまま（戻らない）で、通知が 1 件（`IO`）。［蔵書へ戻る］で戻ると、並びは、変わらない（記録されていない）。
- **`tests/ui/library-screen.spec.ts`（直す、UI）：** 「クリックしたカードが選ばれる」の確認を、クリックでなく、`focus()` で行う（カードを押すと、本が開き、蔵書の画面が外れるため）。選択は、フォーカスで決まる。クリックの動き（本が開く）は、上の新しい試験が持つ。
- **ここでは確かめないこと：** 画像比較（見た目の変更がない：カードの見た目・読書の画面は、このタスクで変えない）。本文の表示と、位置の保存・復元（実エンジン。M3-04c の E2E、M3-12）。実 Electron で、記録（`library:markOpened`）が、`library.json` に残ること（M2-10c の MT・M2-10d の E2E）。戻ったとき、カードの進捗が更新されること（M3-03e〔#257〕）。戻ったときのフォーカス（M3-10c）。取り込み・ドロップ（M3-04）。削除（M3-05）。

### 5.40 実 Electron で、取り込んで、読む試験（M3-04c）

UI設計書§3.1（S-01）・§3.5（D-01）・§3.2（S-02）の画面を、本物の Electron（preload・main・本物のエンジン〔foliate-js〕）の上で、人が使う順（［取り込む］を押す → ダイアログで選ぶ → 結果が出る → 一覧に載る → カードを押す → 本文が出る）に動かして、本を取り込んで、読めること（AC-01・03・22）を、画面の操作から確かめる。経路ごとの規則（§5.30）と、画面の部品の振る舞い（§5.34・§5.37〜§5.39。メモリ用のポート）は、それぞれの試験が確かめている。ここでは、偽物では確かめられない、画面と main とエンジンの**つながり**を見る。

- **`tests/e2e/import-and-read.spec.ts`（新規、E2E、3 件。`@AC-01`・`@AC-03`・`@AC-22`）：** 起動は `launchReaderApp()`。ダイアログの結果は、補助が置き換える（`reader.dialogs.queueOpen`）。元の本は、一時フォルダに、生成した本（F-03 など）をコピーして置く（取り込んだあとで消せるように）。部品は、`data-testid`（UI設計書§7）で探す。
  - 取り込んで、読む（`@AC-01`）：空の蔵書（`library-empty`）で［取り込む］を押し、ダイアログで F-03 を選ぶと、D-01 に 1 行（`imported`）が出る。閉じると、カードが 1 枚、書名と著者が、F-03 の書誌（`F-03.expected.json`）のとおりに載る。カードを押すと、読書の画面（S-02）に替わり、書名・章の題・進み具合（百分率）が出て、本文の最初の段落（`#p-1-1`）が、画面内に、本の文字どおりに出る。［蔵書へ戻る］で、蔵書の画面に戻り、カードは 1 枚のまま。
  - 取り消しと拒否（`@AC-03`）：F-03 を取り込んだあと、ダイアログを取り消すと、結果の画面も進行表示も出ず、カードは 1 枚のまま（ダイアログは 2 回、呼ばれている）。拒否される本（F-11 の 4 冊：`not-epub`・`epub2`・`fixed-all`・`adobe-drm`）を 1 回の取り込みに混ぜると、D-01 に、選んだ順に 4 行が並ぶ。どれも `rejected` で、理由（`data-reject-reason`）は `NOT_EPUB`・`UNSUPPORTED_VERSION`・`FIXED_LAYOUT`・`DRM`、書かれた文言は、理由ごとの文言（UI設計書§8。`importOutcomeMessage`）。閉じると、蔵書は変わらない。そのあと、次の正常本（F-09。標準のフォント難読化だけの本）は、取り込めて（カードが 2 枚）、開け、本文の最初の段落が、画面内に、本の文字どおりに出る。
  - 開き直し（`@AC-22`）：F-03 を取り込み、取り込み元のファイル（一時フォルダ）を消して、アプリを閉じ、同じデータフォルダで開き直す。蔵書にカードが 1 枚残り（書名は同じ）、押すと、本が開き、本文の最初の段落が、画面内に、本の文字どおりに出る。
- **ここでは確かめないこと：** ドロップで取り込むこと（M3-04b3 の E2E。§5.42）。拒否の理由の全種類（判定表の行ごと。取り込みの流れの試験〔§5.28〕）。表紙・著者のない本（F-07。まだ生成していない。代替表示は UI 試験〔§5.34・§5.39〕）。取り込み中の強制終了（M2-08e2）。本物の OS のダイアログ（置き換える）。本文の位置の保存と復元（M3-12b）。開いた日時が、再起動をまたいで、並びに出ること（M2-10d の、`library:markOpened` の E2E）。見た目（画像比較は、各画面の試験が持つ）。縦書き・本の CSS が効くこと（本の CSS を通す CSP の変更は、M1-05f〔#101〕で入った。縦書きの本を実 Electron で読む試験は、M3-08 の E2E と M3-17 が持つ）。

### 5.41 実 Electron で、読み進めて、閉じて、開き直す試験（M3-12b）

読書位置の保存と復元（AC-13）を、本物の Electron（preload・main・本物のエンジン〔foliate-js〕・データフォルダへの書き込み）の上で、人が使う順（本を取り込む → 開く → キーで先へ読み進める → 位置がファイルに書かれる → アプリを閉じる → 開き直す → 同じ本を開く → 同じ場所から読める）に動かして確かめる。保存の規則（待ち時間、`user`・`jump` だけを保存すること、書き込みの順序、失敗の扱い）は §5.10 の単体試験が、実物のアダプタとメモリ用の保存先のつながりは §5.11 の UI 試験が、`userdata:*` の経路と保存先の振る舞いは §5.36 が、それぞれ確かめている。ここでは、偽物では確かめられない、次の 3 つを見る。①本物のエンジンの位置の通知が、本物の保存先（preload・main・ファイル）まで届くこと。②ファイルに書かれた位置が、開き直したあとの、本物のエンジンの復元に使われること。③復元したことが、保存された位置を書き換えないこと。

- **`tests/e2e/restore-position.spec.ts`（新規、E2E、2 件。`@AC-13`）：** 起動は `launchReaderApp()`。本の取り込みは、§5.40 と同じ道（［取り込む］を押す → ダイアログの結果を置き換える → 結果が出る）で、その部品（一時フォルダへの元の本の置き方、ダイアログでの取り込み、結果の閉じ方）は、`tests/e2e/support/library-flow.ts` が持つ（M3-12b で、`import-and-read.spec.ts` から取り出して、共有する）。画面の部品は `data-testid`（UI設計書§7）で探す。
  - 閉じて、開き直す（`@AC-13`）：F-03（3 章）と F-09 を取り込み、F-03 を開いて、`Cmd+]`（次の章。UI設計書§6.2）、`PageDown`（次の頁）2 回で、第 2 章の、先頭ではない場所まで読み進める。そのとき、画面に出ている章の題と進み具合（百分率）、見えている最初の段落（目印。章の先頭の段落ではない）を控える。保存が、データフォルダの `userdata/<bookId>.json` に現れるのを待ち（`expect.poll`。アプリを閉じる操作〔終了時の保存依頼〕には頼らない）、保存された進み具合が画面の百分率と合い、保存された章の題が画面の章の題と同じで、読んでいない F-09 の位置は、まだ無いことを確かめる。アプリを閉じて、同じデータフォルダで開き直す。蔵書にカードが 2 枚あり、F-03 を開くと、章の題・進み具合が、控えたとおりで、目印の段落が画面内にあり、第 2 章の先頭の段落は画面にない。［蔵書へ戻る］と、保存された位置は、開き直す前と完全に同じ（復元が、保存された位置を書き換えない）。F-09 を開くと、最初の段落（`p-1-1`）が画面内にあり、章の題は第 1 章のもの。［蔵書へ戻る］と、F-09 の位置は、まだ無い（開いただけでは、何も保存しない）。
  - 蔵書へ戻って、もう一度開く（`@AC-13`）：F-03 を取り込んで開き、同じように、第 2 章の途中まで読み進めて、［蔵書へ戻る］を押す。蔵書の画面に替わった時点で、保存された位置（章の題・進み具合）が、画面に出ていたものと合っている（戻る操作は、保存が終わってから画面を替える。保存の待ち時間は待たない）。同じ本をもう一度開くと、章の題・進み具合・目印の段落が、読み進めたときと同じ。
- **目印の取り方：** どの段落が見えるかは、画面の大きさやフォントで変わるので、期待する段落を決め打ちしない。読み進めたあとに、見えている段落（本の中の `#p-<章>-<段落>` のうち、`reader-view` と外接矩形が重なる、先頭のもの）を先に測り、開き直したあとに、同じ段落が画面内にあるかで見る（§5.11 は、第 2 章の真ん中の段落へ、エンジンの操作で移動する。ここは、人と同じキー操作で進めるので、着く場所を決め打ちできない）。第 2 章の先頭の段落が画面にないことも見る（章の先頭へ戻るだけの復元を、見逃さない）。
- **待ち方：** キーを押したら、進み具合の表示が変わるまで待つ。変わらなければ、押し直す（移動の最中の操作は、窓口が捨てるため）。保存は、ファイルに現れるまで待つ。時間（ms）で待たない。
- **ここでは確かめないこと：** 終了時の保存待ち（アプリを閉じる操作の途中で、待ち時間の中にある位置を書き切ること。M2-06）。強制終了からの復元（AC-25。R2）。通知帯の表示（M3-15）。文字の大きさ・画面の幅を変えたあとの目印の保持（AC-13 の後半。§5.11 とエンジン契約試験が確かめている）。縦書きの本の復元（エンジン契約試験が、SP-02 の条件で確かめている。実アプリの縦書きは、M3-08・M3-17）。位置（`cfi`）の文字列の中身（形は、エンジンが決める）。見た目（画像比較は、各画面の試験が持つ）。

### 5.42 ドロップの枠の試験（M3-04b3）

詳細設計§11.8「ドロップの枠（M3-04b3）」・UI設計書§3.1「S-01 のドロップの枠」・§7（部品）・§9（画像比較）の試験。ファイルのドラッグが、蔵書の画面の上に枠を出し、ドロップが取り込みの窓口（`dropped`）に届き、結果（D-01）が［取り込む］と同じ形で出ること（AC-01 の、ドロップの経路）を確かめる。UI 試験の足場は、§5.37 と同じ `tests/ui/support/library-app.ts`。本物の OS のドラッグは使えないので、ドラッグのイベント（`dragenter`・`dragover`・`dragleave`・`drop`）を、ページの中で、`DataTransfer` に `File` を入れて作り、画面の要素へ送る。

- **足場の足し方（`tests/ui/support/library-app.ts`）：**
  - `drag(page, type, payload, target?)`（`type` は、`dragstart`・`dragenter`・`dragover`・`dragleave`・`drop`）：ドラッグのイベント 1 回分を、要素（`data-testid` で選ぶ。省略は `library-screen`。`'detached'` は、送る前に画面から外した要素）へ送る。中身（`payload`）は、取り込める本のファイル（`importable` などの添字。`File` の名前が、メモリ用の `fromDroppedFiles` で、識別子になる）、文字列、リンク、ファイルの種類だけで 0 件の 4 通り。返す値は、イベントが `preventDefault()` されたかと、イベントのあとの `dropEffect`。
  - `fromDroppedFiles` の包み：呼ばれた回数と、渡されたファイル名の記録、保留（`pickEpubs` と同じ門）。
- **`tests/ui/library-drop.spec.ts`（新規、UI、13 件）：**
  - 枠の出入り（`@AC-01`）：ファイルのドラッグが、画面の上に入ると、枠（`drop-zone`）と文言「ドロップして取り込む」が出て、画面の外へ出ると消える（5 冊の蔵書と、0 冊の蔵書）。離す（`drop`）でも消える。
  - 枠の見た目（`@AC-33`）：覆い（`drop-zone`）が、ウインドウ全体を覆う（`position: fixed`。位置と大きさが、ウインドウと一致）。点線の枠（`drop-zone-frame`）が、縁から 12px 内側。覆いは、マウスの相手にならず（`pointer-events: none`）、読み上げに入らない（`aria-hidden`）。文言は、枠の中央、16px、太さ 600。色が、3 つのテーマで、そのテーマの値（枠線 `--color-accent`、文言 `--color-text`、文言の背景 `--color-surface`・枠 `--color-border`、覆いは、`--color-bg` を 70% に薄めた色）。
  - 点滅しない（`@AC-01`）：入れ子の部品の間を動いても（子へ入る → 親から出る）枠は出たまま。ドラッグの途中で、部品が画面から消えても（その部品の `dragleave` は届かない）、画面から出れば、枠は消える。
  - ファイル以外（`@AC-01`）：文字列・リンクのドラッグには、枠が出ず、`dragover` の既定の動きも止めない（ブラウザに「落とせない」と答える）。ドロップしても、窓口は呼ばれない。
  - ドロップ（`@AC-01`）：取り込める本 2 冊、すでにある本 1 冊、取り込めない本（DRM）1 冊を落とすと、`dragover`・`drop` の既定の動きが止まり、窓口に、落とした 4 つのファイルが、落とした順に渡り、D-01 に、4 行が、結果つきで並ぶ。枠は消える。D-01 を閉じると、取り込めた 2 冊が、一覧に載る。
  - 取り込み中（`@AC-01`）：取り込みが続いている間（`importBooks` を保留）は、ファイルのドラッグに、枠が出ず、カーソルは「落とせない」（`dropEffect` が `none`）で、ドロップしても窓口は呼ばれず、`BUSY` の通知も出ない。取り込みが終わると、また枠が出て、受けられる。
  - 結果を開いている間（`@AC-01`）：D-01 が開いている間は、同じく、枠が出ず、受けない（既定の動きは止める）。閉じると、受けられる。
  - 呼び出しの途中（`@AC-01`）：ファイル選択のダイアログを開いている間（`pickEpubs` を保留）と、ドロップを受け取っている間（`fromDroppedFiles` を保留）は、2 つめのドロップを受けない（窓口は、1 回だけ呼ばれる。`BUSY` の通知も出ない）。
  - ファイルが 0 件（`@AC-01`）：ファイルの種類のドラッグでも、ファイルが 0 件のドロップは、窓口に渡さない。
  - 読書の画面（`@AC-01`）：本を開いて、読書の画面（S-02）にしたあとは、ファイルのドラッグに、枠が出ず、既定の動きも止めない（ドロップ領域は S-01 だけ）。
  - 画面の中のドラッグ（`@AC-01`）：表紙の画像と、カードから始まるドラッグ（`dragstart`）は、既定の動きが止められる（ドラッグが始まらない）。
- **`tests/ui/library-screen.vrt.spec.ts`（足す、VRT、1 件。`@AC-33`）：** ドラッグ中：5 冊の一覧の上に、点線の枠と文言が出た蔵書の画面を、ダークで、同梱のフォントで撮り、基準画像（`library-dragging-dark.png`）と比べる。画像の前に、同じ試験の中で、書体（同梱のフォントだけ）、枠・文言の位置、計算済みの色を確かめる。基準画像は、CI の専用ジョブ（Update snapshots）が作る（§5.2）。
- **`tests/e2e/drop-import.spec.ts`（新規、E2E、2 件。`@AC-01`・`@AC-03`）：** 起動は `launchReaderApp()`。ドロップは、ページに `<input type="file">` を作り、`setInputFiles` で、一時フォルダの EPUB を選ばせて、得た本物の `File`（パスを持つ）を `DataTransfer` に入れ、`dragenter` → `dragover` → `drop` を、画面へ送って、行う（本物の OS のドラッグの代わり。M2-05c1 の試験と同じ方法）。パスは、`preload` の `webUtils.getPathForFile` が取り出し、main が識別子にする（`import.fromDroppedFiles`）。
  - ドロップで取り込んで、読む（`@AC-01`）：F-03 と F-09 を落とす。ドラッグの間、枠が出て、文言が見える。離すと、枠が消え、D-01 に 2 行（`imported`）が出る。閉じると、カードが 2 枚で、書名と著者が、書誌（`F-03.expected.json`）のとおり。F-03 を開くと、本文の最初の段落が、画面内に、本の文字どおりに出る。
  - ドロップで、取り込めない本と、すでにある本（`@AC-03`）：取り込み済みの F-03 と、拒否される本（F-11 の `not-epub`・`adobe-drm`）と、取り込める F-09 を、いっしょに落とす。D-01 に、落とした順に 4 行が並び、`duplicate`、`rejected`（`NOT_EPUB`・`DRM`）、`imported` が、理由と文言つきで出る。閉じると、カードは、F-03 と F-09 の 2 枚。
- **ここでは確かめないこと：** 本物の OS のドラッグ（Finder からのドラッグ。ブラウザの実装と OS の機能で、アプリの外。ドロップされた `File` を、画面に渡すところから確かめる）。フォルダのドロップ（`NOT_EPUB`。判定表の行は、取り込みの流れの試験〔§5.28〕）。ドラッグ中のカーソルの形（OS が描く。`dropEffect` の値で確かめる）。ライト・セピアの画像（色の取り違えは、UI 試験が、3 つのテーマの計算済みスタイルで確かめる）。取り込みの結果の中身の全種類（§5.30・§5.38）。

## 6. セキュリティの試験

| ID | 内容 | 層 | AC |
|---|---|---|---|
| SEC-01 | F-10 を開いて、本文のスクリプトが残す目印（グローバル変数、DOMの属性、`fetch` の記録）が0件 | E2E、EC | AC-27 |
| SEC-02 | 外部への通信要求が0件（試験が立てた受け口に届いた要求と接続の数で数える。main の通信遮断の記録は、main に届いたものだけを数えるので、これだけでは数えない。ブラウザプロセス自身の要求は、net log で、起動から本を開くまでを数える：M1-05g。`sp05-network-egress.spec.ts`）。ネットワークが使える状態でも0件 | E2E | AC-27 |
| SEC-03 | 権限の要求（カメラ、通知など）がすべて拒否される | E2E | AC-27 |
| SEC-04 | 本文からの遷移・新規窓が0件 | E2E | AC-27 |
| SEC-05 | 外部リンクは、利用者の操作で `http`・`https` のときだけOSへ1回渡る。`javascript:`・`file:`・`mailto:` は渡らない | E2E、MT | AC-06 |
| SEC-06 | カスタムプロトコルのパス検証：`..`、エンコードした `..`、絶対パス、シンボリックリンクで、データフォルダの外を読めない | PT、MT | NFR-10 |
| SEC-07 | IPCの引数検証：不正な bookId、型の違う値、期限切れ・使用済みの token を拒否する（形は M2-05a の UT・PT〔§5.18〕、token の期限・使用済み・用途と、送信元は M2-05b の MT〔§5.19〕）。窓口 `window.readerApi` が、`ipcRenderer`・ファイルのパスを画面に渡さないことは、M2-05c1 の E2E〔§5.20〕。main への配線を通した、送信元の検査・入力の検証・例外の扱いは、M2-05c2 の E2E〔§5.21〕 | UT、PT、MT、E2E | NFR-10 |
| SEC-08 | バックアップの復元で、領域外参照・リンク・上限超過を拒否し、データフォルダの外に書き込まない | MT、E2E | AC-26 |
| SEC-09 | CSPのヘッダが、UI・本文の両方の応答に付いている | E2E | AC-27 |
| SEC-10 | 配布物のヒューズが期待値どおり（RunAsNode 無効など。基本設計§8.1 層6） | PKG | NFR-10 |

実Electronの前に、MT・PT で確かめるもの（M1-05b）：通信の遮断・権限・遷移・新規窓・外部リンクの判定（`tests/main/security-*.test.ts`。遷移は、前方一致の抜け道を含む）、スキームの権限と、CSP（`tests/main/security-csp.test.ts`）、SEC-06（要求のURLからパスを決める判定は、ファイルに触れず、Node に依存しないので、PT `tests/unit/app-path.prop.test.ts`。どんな文字列でも、断られるか、`.`・`..`・空・`\`・NUL を含まない名前の並びになることを確かめる。実際のファイルは MT `tests/main/app-protocol.test.ts`。一時フォルダの下に、ファイルとシンボリックリンクを作って確かめる。ルート自身がシンボリックリンクの下にある場合も含む）。SEC-02〜04 の「main が止めた数」は、詳細設計§7.2 の `observer` で数える（`observer` を渡すのは、試験用ビルドだけ）。

実Electronでは、`tests/e2e/sp05-main-security.spec.ts`（M1-05b）が、次の3つだけを確かめる。判定そのものは、上の MT・PT が網羅する。①配線：画面が `app://ui/index.html` から安全なコンテキストで出ること、CSP が画面で効くこと（インラインのスクリプトも `eval` も動かない）。②Chromium が URL を解析したあとに main へ届く形（`%2f`・`%5c`・`%00`・空の区間・畳まれた `..`）でも、データの外を読めないこと。画面から、別オリジンの `app://book/`・`app://cover/` へ `fetch` できること（`corsEnabled`）。③画面から、外へ出られないこと（`fetch`・WebSocket・画像、遷移、`window.open`、通知と位置情報）。外のサーバーは試験が手元に立て、要求が1つも届かないことで確かめる。CSP のヘッダが UI と本の応答の両方に付くこと（SEC-09）は、M1-05c が確かめる（次の段落）。`observer` の記録は、M1-05d（#81）が、②の窓（CSP も sandbox も無い窓）で使う。

M1-05c（`tests/e2e/sp05-book-display.spec.ts`）は、データフォルダに置いた本を、確認用のページ（詳細設計§7.1）で開いて、次を確かめる。①`app://book/<bookId>` が返すバイト列が、置いた本と一致する（画面側で SHA-256 を計算し、`bookId` と比べる。ストリームが最後まで届くことと、画面が `crypto.subtle` を使えること）。②F-03 の図が表示される（SP-05 ④）。③CSP のヘッダが、画面（HTML・スクリプト）と本の応答のすべてに付く（SEC-09。Playwright が受け取った応答のヘッダで見る）。④F-09 の難読化フォントが使われること（SP-05 ⑤）：本の CSS がそのまま効いて、難読化を戻したフォントで描かれ、幅が `widthInEm` と一致する。同じ試験で、フォントが使われたあとに、CSP の違反の報告が1件も出ていないことも確かめる（本の CSS の読み込みが、止められていない）。M1-05c の時点では、本の CSS が CSP の `style-src` に止められ、成り立たなかったので、3つに分けて入れてあった：現状の記録（止められたという、コンソールの違反の報告が、ちょうど1件）、切り分け（本の CSS を `<style>` に写すと、フォントが使われる）、期待する失敗（`test.fail`）。M1-05f（#85）が、`style-src` に `blob:` を足し、現状の記録と切り分けを消し、期待する失敗を通常の試験にした。あわせて、確認用のページが、本の無いときに `error` になり、理由（本の取得の失敗の状態）を文字で示すことも確かめる（足場の自己確認）。

M1-05d（`tests/e2e/sp05-book-isolation.spec.ts`、11件、`@spike`）は、悪意のある本 F-10（§3.6）で、SEC-01〜04 を確かめる。環境は、§3.6「試験での使い方」の3つ。足場として、`reader.security`（main が止めた記録）が動くこと（`window.open` が、main に断られて記録に残り、`clear()` で消える）も確かめる。
- ①対照（3件。第1章・第2章・第3章）：守りのない普通の Chromium で、`marks` の12個がすべて残り（読み込みだけで残る10個と、クリックで残る2個）、`externals` の宛先が、受け口に届く（`POST /f10/beacon`・`POST /f10/form` を含む）。第3章は、別窓のリンクをクリックすると、新しい窓が開く。
- ②main の遮断だけが働く窓（4件。第1章・第2章・第3章と、対応表の網羅）：攻撃の通信・遷移（フォームの送信、`meta refresh`）・新しい窓が、受け口に届く前に、main に止められる。
- ③本物の経路（3件）：第1章（SEC-01・SEC-02）は、インラインのスクリプト・同梱のスクリプト・イベント属性・`javascript:` のリンク・フォームが止まり、目印が残らない（変数も属性も）。第2章と第3章（SEC-02・SEC-04）は、先読み（画像・CSS）・先取り・`meta refresh`・基準URLの書き換え・外部の音声・本の CSS の中の外部のフォント（`@font-face`。本の CSS が `style-src` に止められなくなった M1-05f から。`font-src` が止める）が止まり、`goToInHost` で章を移して確かめる。第3章の別窓のリンクは、クリックすると、foliate-js がホストの側で `window.open` を呼び、main が断る（`window-open-denied`）。権限（SEC-03）は、本文のスクリプトが CSP に止められるので、試験が、同じ iframe の中で `frame.evaluate` を実行し、通知・位置情報・`permissions.query`（カメラ・マイク・位置情報・通知・クリップボードの読み取り・MIDI・永続ストレージ）を求めて、すべて拒否され、main の記録に `permission-denied`（要求の段階。出どころは `blob:app://ui/<uuid>`）が残る。
- 確かめないこと：カメラとマイクの `getUserMedia`（結果が、機械の装置の有無で変わる）。守りを緩めた変異での感度（CLAUDE.md 6。①の対照と②の窓で、同じ検査が攻撃を捉えることで代える）。

M1-05g（`tests/e2e/sp05-network-egress.spec.ts`、3件、`@spike`）は、アプリ全体（ブラウザプロセスを含む）の外向きの要求を、Chromium の通信の記録（net log）で数える（SEC-02。基本設計§8.1 層3）。main の遮断（`webRequest`）と、M1-05d の記録・受け口は、遮断に届いた要求だけを見る。ブラウザプロセスが自分で出す要求（Linux のスペルチェックの辞書の取得）は、そこに届かない。アプリは、`--log-net-log=<ファイル>` を付けて起動し、閉じたあとで、記録を読む。
- ①対照（すり抜けた要求）：遮断が掛からない別のセッション（`session.fromPartition`）から出した要求は、受け口に届き、net log に URL として残り、外向きとして数えられる。
- ②対照（止められた要求）：既定のセッションの要求は、遮断に止められ（`ERR_BLOCKED_BY_CLIENT`）、受け口に届かず（要求も接続も0）、net log にも出ない。ネットワークの層に届く前に取り消されるため。
- ③起動から、本（F-03）を確認用のページで開いて表示するまで、外向きの URL が0件。Linux だけ、スペルチェックの辞書の取得（`https://redirector.gvt1.com/edgedl/chrome/dict/<名前>.bdic`）を、既知の差として分け、試験の記録に注釈で残す。macOS は、既知の差を持たない。1件でもあれば、失敗にして、理由を調べる。
- 確かめないこと：F-10 を開いた間の要求の、net log での計数（M1-05d が、受け口の数で確かめた）。DNS の名前の問い合わせ。遮断を外した変異での感度（CLAUDE.md 6。①の対照が、同じ検査で、すり抜けた要求を捉えることで代える）。Linux の辞書の取得を止める製品の変更（製品は macOS 専用。必要になったときに、利用者に確かめる）。

M1-05e（`tests/e2e/sp05-sandbox.spec.ts`・`tests/e2e/sp05-style-src.spec.ts`・`tests/e2e/sp05-a11y.spec.ts`、`@spike`）は、SP-05 の⑧⑨⑩を、F-03 で確かめる（基本設計§8.1 層1・層5、NFR-10・NFR-11。詳細設計§7.2「M1-05e」）。製品のコードも、CSP も、変えない。
- ⑧ `sandbox`（`sp05-sandbox.spec.ts`）：同じ操作を、`allow-scripts` を付けたまま（foliate-js の既定）と、外した状態（試験が、初期化スクリプトで `Element.prototype.setAttribute` を差し替えて作る）の、2つの窓で行い、結果が同じになることを確かめる（本文のスクリプトを止める仕組みと、本文の window のタイマーだけは、腕で違うことを確かめる）。腕ごとの6件：①`sandbox` の値（付けたまま `allow-same-origin allow-scripts`、外した側 `allow-same-origin`）と、本文のスクリプトを止めるもの（足したインラインの `<script>` が動かない。報告の文面が、付けたままは CSP、外した側は sandbox）。②表示と移動（第1章の最初の段落が画面内に出る。`goTo` で図の章へ移り、図が期待する大きさで読み込まれる。`next()` で位置が進む）。③プログラムによる選択と、CFI と、検索（選んだ文字列、CFI（`resolveCFI` で往復できる）、「灯台」の件数が `repeatedWord.occurrences` と一致）。④実際のマウスのドラッグ（CDP。補助 `cdp-mouse.ts`）で、段落の先頭の文字列が選ばれる。⑤注釈（`draw-annotation` で、`Overlayer.highlight` の図形が1つ描かれ、実際のクリックで、`show-annotation` が、その CFI で出る）。⑥本文の window のタイマー（本文の中から渡した `setTimeout` と `requestAnimationFrame` の関数）：付けたままは、どちらも呼ばれ、sandbox の止めた報告は0件。外した側は、どちらも呼ばれず、止めた報告が2つ以上出る（`allow-scripts` を外すと、本文の中で動かす道具が、終わらなくなる。アダプタは、本文の window のタイマーを使わない。詳細設計§7.2）。各腕は、はじめに、`sandbox` の値が、その腕の想定どおりであることを確かめてから、操作する（外した側のつもりが、外れていない、という取り違えを避ける）。
- ⑨ `style-src`（`sp05-style-src.spec.ts`）：確認用のページに、`style-src 'self'` だけのメタの方針を重ねて（`csp=`）、いまの CSP の `'unsafe-inline'` が、何に要るかを確かめる。①製品の CSP のまま：F-03 の組み（`getComputedStyle(html).columnWidth` が px の値、ページ数）が決まり、「Applying inline style」の違反の報告が0件。②重ねると：列の幅が `auto`、ページ数が減り、違反の報告が出る（第1章の最初の段落は、画面内に出たままなので、画面内にあるかだけでは、崩れが見えない）。③本のインラインのスタイル（`style` 属性・`<style>` 要素。その場で作る小さな本）：製品の CSP のままなら効き、重ねると効かない。④CSSOM（`adoptedStyleSheets`）の経路は、重ねても、違反なしで効く（外すためのパッチの手がかり）。⑤製品の CSP は変わっていない（確認用のページの応答のヘッダが、`csp.ts` の `APP_CSP` と一致）。M1-05f で、製品の `style-src` に `blob:` が加わったあとも、この5件は、そのまま成り立つ（重ねる方針 `style-src 'self'` は、製品より狭く、`blob:` も止める。重ねた側では、本の CSS も効かない）。
- ⑩ アクセシビリティ検査（`sp05-a11y.spec.ts`）：本文の検査の方法を決める。①決めた方法（axe-core を、ホストの世界で動かし、`window` を本文のものにする）：第1章の見出しと段落が、`color-contrast` の検査を通る。最初のページに入らない段落（`#p-1-24`）は、結果に出ない（検査されるのは、見えている範囲だけ）。②低い対照（`color:#777; background:#888`）は、違反として捉える（この方法が、違反を見逃さない）。③本文の文書の背景が透明だと、白い文字は、違反でなく `incomplete` に出る。背景を不透明にすれば、合格する（`violations` と `incomplete` の両方を見る理由）。④`AxeBuilder` の既定は、Electron では、`Target.createTarget` の失敗で動かない。⑤`AxeBuilder` の `setLegacyMode()` は、ホストの要素は見るが、本文は見えない（閉じた shadow root）。普通の開いた同一オリジンの iframe は見える（対照）。⑥注釈の塗りは、本文のフレームの検査に映らない（暗い塗りを、黒い文字に重ねても、本文の検査は合格のまま）。⑦`sandbox` が `allow-same-origin` だけの本文（⑧と同じ細工）でも、同じ方法が動く：低い対照の段落だけが違反に出て、見出しと最初の段落は合格する（本文の中で動かす方法は、この状態で終わらなくなった）。④⑤は、`@axe-core/playwright` を上げたときに、前提が変わっていないかを見つける役も持つ。
- 確かめないこと：固定レイアウトの本（`fixed-layout.js` の iframe）。試験データに無い。`allow-scripts` を外す方法と、`adoptedStyleSheets` の使い方は、固定レイアウトでも同じ見込みだが、M3-06 で確かめる。3テーマのコントラストの測定、注釈の塗りの比（M3-10）。

M1-05f（#85。`tests/main/security-csp.test.ts`、`tests/e2e/sp05-book-display.spec.ts`・`sp05-book-isolation.spec.ts`・`sp01-ruby-display.spec.ts`、`@spike`）は、`style-src` に `blob:` を足す（詳細設計§7.2。利用者の確認を受けた）。製品の CSP を変えるのは、この作業だけで、変えるのは `style-src` の `blob:` の1つだけ（CLAUDE.md 6。`script-src` を含む、ほかのディレクティブは、変えない）。
- CSP の文字列（`security-csp.test.ts`、コンポーネントテスト）：`APP_CSP` が、詳細設計§7.2 の表のとおり（`style-src 'self' 'unsafe-inline' blob:`）。`script-src` が `'self'` だけであることも、これまでどおり見る。
- 本の CSS が効く（システムテスト）：F-09 の難読化フォントが、本の CSS を通して使われる（M1-05c の④。上）。F-04 の縦書きの配置（M1-01d の②。下）。どちらも、CSP の違反の報告が、1件も出ない。
- 本の CSS の中の外部のフォントが止まる（システムテスト）：F-10 の第2章の `@font-face`（M1-05d の③。上）。
- 変えない（リグレッションテスト）：M1-05d の隔離の試験（スクリプト・通信・遷移・新規窓・権限）、M1-05e の `style-src` の試験、M1-05g の net log の試験が、そのまま合格する。
- 確かめないこと：`blob:` を、`style-src` 以外へ足すこと（CLAUDE.md 6）。本の CSS を `<style>` に埋め込む変換（#85 の案B。詳細設計§7.2）。

M1-01d（`tests/e2e/sp01-ruby-display.spec.ts`、`@spike`）は、SP-01 の⑦（SP-05 ④の、ルビの分）を、F-04 で確かめる（詳細設計§7.1）。製品のコードも、CSP も、変えない（M1-05f で、`style-src` に `blob:` を足して、縦書きの配置が成り立つようになった）。F-04 を確認用のページで開き、ルビ5つ（第1章に3つ、第2章・第3章に1つずつ）を、本文のフレームの中で測る。位置の測り方は、§5.3（`rt` の中心が、親文字の中心より、縦書きは右、横書きは上にあるか）。
- 測り方の自己確認：ルビの位置の判定を、合成した矩形で確かめる。親文字への食い込み（1px、5px）は通し、逆の側・同じ中心・もう一方の軸で重ならない配置、誤差ちょうどの差は捉える（実Electronを起動しない）。
- ①ルビの表示：5つのルビのすべてで、親文字と読みが期待値と一致し、`rt` の計算済み `display` が `ruby-text`、`rt` の矩形が空でなく、`rp`（括弧）は表示されない（`display: none`）。ルビの表示は、本の CSS に頼らない（Chromium の既定の振る舞い）。
- ②縦書きの配置：本の CSS が、そのまま効いて（M1-05f が、`style-src` に `blob:` を足した）、縦書き（`body` の計算済み `writing-mode` が `vertical-rl`）になり、`rt` が親文字の右に出る（上ではない）。CSP の違反の報告が、1件も出ない。M1-01d の時点では、本の CSS が CSP の `style-src` に止められ、成り立たなかったので、3つに分けて入れてあった：現状の記録（止められたという違反の報告が、第1章を開いた状態でちょうど1件。縦書きにならず、`rt` は親文字の上に出る）、切り分け（本の CSS を `<style>` に写すと、縦書きになる）、期待する失敗（`test.fail`）。M1-05f（#85）が、現状の記録と切り分けを消し、期待する失敗を通常の試験にした。
- 確かめないこと：縦中横・段落の並び・進む向きの、実Electronでの確認（エンジンの描画は、エンジン契約試験の SP-01 ①〜⑥で確かめた。実際の画面での確認は、アダプタ（M3-06）のあとの M3-08・M3-09）。

## 7. 障害の試験（強制終了と復旧）

### 7.1 仕組み

試験用ビルドだけで有効になる環境変数 `READER_TEST_CRASH_AT=<地点名>` を用意する。mainは、その地点に来たら、自分に `SIGKILL` を送って（`process.kill(process.pid, 'SIGKILL')`）即座に終了する（M2-03c で決めた）。後始末（`exit`・`before-quit` の処理、書き込みの続き）は、何も走らない。`process.exit()` は `exit` の処理が走り、`process.abort()` は OS の異常終了の報告が出て試験を止めることがあるため、採らなかった。本番ビルドでは、ビルド時の定数（`__READER_TEST_HOOKS__`。詳細設計§7.1）でこの処理を取り除く。仕掛けの作り（`createCrashPoint`、保存の処理への渡しかた）は、詳細設計§7.1「強制終了の地点」。

| 地点名 | 場所 |
|---|---|
| `import:after-copy` | 作業領域へのコピーの後、索引の更新の前 |
| `import:after-place` | 本体・userdataの配置の後、索引の置き換えの前 |
| `import:after-index` | 索引の置き換えの直後 |
| `delete:after-index` | 索引から外した直後、本体の削除の前 |
| `userdata:before-rename` | userdataの一時ファイルを書いた後、置き換えの前 |
| `restore:before-switch` | 新しい世代を配置した後、`active.json` の置き換えの前 |
| `restore:after-switch` | `active.json` の置き換えの直後 |

#### 地点の仕掛けの単体試験（M2-03c。`tests/main/test-hooks-crash-point.test.ts`）

実際に終わらせずに、`kill` を差し替えて確かめる（`createCrashPoint(env, kill)`）。

- 定数：`TEST_CRASH_AT_ENV` は `'READER_TEST_CRASH_AT'`。`CRASH_POINT_NAMES` は、上の表の 7 つで、順も同じ。
- 環境変数が無い・空のとき：`ready`。7 つの地点のどれを呼んでも、`kill` は呼ばれない。
- 地点の名前のとき：`ready`。その地点を呼ぶと、`kill` が 1 回だけ呼ばれる。ほかの 6 つの地点では、呼ばれない（7 つの名前のそれぞれで確かめる）。
- 地点の名前でない値のとき（打ち間違い、大文字、前後の空白、名前の一部、空白だけ）：`refused`。理由に、環境変数の名前、指定された値、使える 7 つの名前が入る。
- 既定の `kill`：`process.kill(process.pid, 'SIGKILL')` を呼ぶ（`process.kill` を差し替えて確かめる。本物の `SIGKILL` は送らない）。
- `noCrashPoint`：どの地点を呼んでも、何も起きない。

確かめないこと：実 Electron で、実際にプロセスが終わること（地点を呼ぶ処理が、まだない）。M2-08 が最初の地点を置くときに、起動の補助（`launchReaderApp`）へ地点の指定と、終了の待ちを足して確かめる。本番のバンドルに、仕掛けが残らないこと（配線する M2-08e で、`scripts/build-modes.test.ts` に足す。いまは、どこからも呼ばれず、どのバンドルにも入らないので、検査が、何も確かめない）。

### 7.2 確かめること

各地点で終了させてから再起動し、基本設計§6.4の状態表と一致するか（取り込みなら「未登録」か「開ける1冊」のどちらか）、作業ファイルが回収されるか、同じ操作を再試行して結果が1件になるかを確かめる（AC-24〜26）。

### 7.3 容量不足・権限不足

mainのファイル書き込みを包む関数に、試験用の失敗注入（`READER_TEST_FS_FAIL=<操作>:<ENOSPC|EACCES>`）を用意する。実際にディスクを埋める試験はしない。包む対象は、原子的な書き込みのファイル操作（`AtomicFs`。詳細設計§8.2。M2-02）で、mainの単体試験（§5.15）は、環境変数でなく、`AtomicFs` を直接差し替える。環境変数での注入は、実Electron の試験（M4-06）が必要になったときに、試験用ビルドだけで有効にして足す。

## 8. 性能の試験

- 基本設計§8.2の4項目を測り、結果をJSONで成果物として残す（macOSの版、CPU、Electronの版、試験本のハッシュ、各回の値）。検索以外の3項目は R1 の M3-19 で、本文検索の1項目（F-13）は、検索を作ったあとの R3 の M5-10 で測る（技術スパイク計画書 SP-06）。
- Q7が決まるまでは記録だけを行い、合否に使わない。決まったら、CIでは目標値の2倍を上限として大きな劣化だけを検出し、目標値そのものの判定は手元のMacでの定期計測で行う【推測：CIのmacOS環境は速度がぶれるため】。

## 9. 実行のタイミングとCI

### 9.1 いつ何を実行するか

| タイミング | 実行する層 | 目安の時間 |
|---|---|---|
| ファイル保存のたび（Claude Codeのフック） | 型検査、lint（変更ファイル） | 数秒 |
| コミットの前 | UT、PT、MT、型検査、lint | 1分以内 |
| プルリクエスト | 上に加えて UI、VRT、EC、E2E、PKG | 15分以内【推測】 |
| 毎晩（main ブランチ） | 全層と PERF | 制限なし |
| リリースの前 | 全層、AC-32（2つのOS版） | 制限なし |

#### ファイル保存のたびの検査（Claude Code のフック。M0-09）

- 登録：`.claude/settings.json` の `hooks.PostToolUse`。道具が `Edit` か `Write` のとき、`scripts/check-edited-file.ts` を動かす（時間切れは120秒。設定の中身は環境構築・ビルド手順書§3.3）。
- 入力：フックの標準入力に渡される JSON の `tool_input.file_path`（編集したファイルの絶対パス）。手で試すときは、`pnpm check:file <パス>`（`node scripts/check-edited-file.ts --file <パス>`）。
- 対象：リポジトリの中のファイル。`.git/`、`node_modules/`、`out/`、`out-e2e/`、`dist/`、`vendor/`、`tools/`、`coverage/`、`test-results/`、`playwright-report/`、`tests/fixtures/generated/` の中のファイルと、存在しないファイル（消したファイル）には、何もしない。
- 検査：すべてのファイルに Prettier（`--check`）。TypeScript・JavaScript のファイルには、さらに ESLint（警告も0件）。TypeScript のファイルには、さらに型検査（そのファイルを含む `tsconfig.node.json` と `tsconfig.web.json` の、`tsc --noEmit`。`src/shared` のように、両方に含まれるときは両方）。並べて動かし、1つが失敗しても、残りも動かす。
- 結果：すべて通れば、何も出さず、終了コード0。問題があれば、検査ごとに、標準エラーへ書いて、終了コード2（Claude Code は、標準エラーを Claude に返す）。フックそのものが動かないとき（標準入力が読めない、`node_modules` がない、など）は、終了コード1（利用者にだけ見える。編集は止めない）。
- 型検査は、プロジェクト全体を見る。型を変えて、呼ぶ側が壊れたときに、その場で気づけるよう、ほかのファイルの診断も示す。ただし、Claude の文脈を埋めないよう、編集したファイルの診断を先に、20件まで、ほかのファイルの診断は、5件までにする（残りは件数）。
- Prettier の違反は、自動で直さない（Claude が読んだあとで、ファイルが書き換わるのを避ける）。直し方を示す。
- 検査の内容は、コミットの前の `pnpm typecheck`・`pnpm lint` と同じ。フックは、その前倒しで、置き換えではない（コミットの前と CI では、全体を検査する）。

### 9.2 CIの実行環境

- Linux で実行できる層（UT、PT、MT、lint、型検査）は Linux の実行環境（`ubuntu-24.04`）で動かす。
- macOS が必要な層（UI、VRT、EC、E2E、PKG、PERF）は macOS（Apple Silicon）の実行環境（`macos-26`）で動かす。基準画像は、この環境で作り、この環境で比べる。ラベルを変えるときは、§5.2 の4のとおり、基準画像を作り直す専用のプルリクエストを出す。`latest` のラベルは使わない（`macos-latest` は2026年6月に `macos-15` から `macos-26` へ移った）。

【決定 T1：案A】（M0-05b、2026-12-09）GitHubのmacOS実行環境を使う。選択肢は次のとおり。

| 案 | 内容 | 長所 | 短所 |
|---|---|---|---|
| A | GitHubのmacOS実行環境を使い、macOSの層はプルリクエストと毎晩だけ | 環境が毎回まっさら | 無料枠を超えると費用がかかる |
| B | 自分のMacをGitHub Actionsの自前の実行環境（self-hosted runner）として登録する | 費用がかからない。手元と同じ描画 | Macが起動していないと動かない。環境が汚れうる |
| C | macOSの層は手元のMacで `pnpm test:all` を実行し、結果をプルリクエストに記録する | 最も簡単 | CIの自動の関門にならない |

当初の推奨はB【推測】だった（個人開発で、利用者と開発者が同じMacを使うため）。Aにした理由は次のとおり。

1. 費用の心配が無い。リポジトリは公開で、標準のGitHub実行環境（Apple Siliconの `macos-26`、`macos-15` を含む）の利用は無料・無制限（2026-12-09にGitHubの資料で確認）。案Aの短所（無料枠を超えると費用がかかる）は、公開リポジトリでは当たらない。
2. Bは、公開リポジトリでは危険が大きい。フォークから出されたプルリクエストのコードが、自分のMacで動きうる（GitHubは、公開リポジトリで自前の実行環境を使うことを勧めていない）。Macが起動していないとCIが止まる点と、環境が汚れうる点も残る。
3. Cは、CIの自動の関門にならない（合否はすべて自動試験で決める。CLAUDE.md の規則1）。

見直す条件は、リポジトリを非公開にするとき。macOSの利用時間に倍率がかかり、無料枠を使い切りうる。そのときは、変更のない層の試験を省く（実装計画書のリスク表）か、案Bを改めて検討する。

### 9.3 対象OSの2つの版（AC-32、NFR-06）

リリースの前に、macOSの最新版と1つ前のメジャー版の2つの環境で、AC-32の代表の流れを自動実行する。2つ目の環境の用意の仕方（CIの実行環境の版違い、または仮想マシン）は、R1のリリース前に決める【要決定 T2】。CIの実行環境の版違いを選ぶなら、GitHubの `macos-15`（1つ前のメジャー版。Apple Siliconの標準ランナー）が候補になる（2026-12-09時点）。

### 9.4 段階ごとの完了条件

| 段階 | 完了条件 |
|---|---|
| R1 | R1に割り当てたACの試験がすべて合格。SEC-01〜10、障害の試験（取り込み・削除・userdata）が合格。不安定な試験が0件。性能を記録済み（検索以外の3項目。検索は R3） |
| R2 | R2に割り当てたACの試験がすべて合格。R1の試験が引き続き合格 |
| R3 | R3に割り当てたACの試験がすべて合格。AC-32を2つのOS版で合格（M5-09 を切ったときの扱いは、実装計画書 §1.4）。検索の性能（NFR-04）を記録済み。Q7が決まっていれば性能の合否も判定 |

## 10. 追跡の自動検査

- 試験のタイトルに、対応する受け入れ基準を `@AC-xx` の形で書く（例：`test('@AC-13 通常終了後に同じ目印から再開する', ...)`）。
- スクリプト `scripts/check-traceability.ts` が、要件定義書の AC 一覧と、試験の中のタグを突き合わせる。現在の段階に割り当てた AC で、タグを持つ試験が1つもないものがあれば失敗させる。
- 同じスクリプトで、要件・設計・テストの対応表（12-traceability.md）の AC の行と、実際の試験ファイルが一致するかも検査する。
- 要件定義書と対応表の突き合わせ（`pnpm check:trace`。CI の Linux ジョブで動かす）：
  - ① 要件定義書§10の AC 一覧と、対応表§4（受け入れ基準から見た一覧）の AC の行が、過不足なく一致する。どちらも、同じ番号が2回出てこない。
  - ② 対応表§4の段階（R1〜R3。「R2・R3」「R1〜R3」のような書き方も読む）と層（UT、PT、MT、UI、VRT、EC、E2E、PKG、PERF）が、決まった書き方である。
  - ③ 対応表§1・§2の要件の行が挙げる AC が、すべて要件定義書にある。AC の欄は、項目を「、」で区切った並びで、項目は次のどれかでなければならない。AC の参照（「AC-01」と、番号を「,」でつないだ「AC-01, 31」）。AC ではない ID（`SEC-02`、`SEC-01〜10` のように、大文字の英字と数字でできた ID。AC には数えない。「AC」で始まる ID は、AC の参照として読む）。「－」と、空。どれにも合わない項目（「AC-31x」「99」「ac-99」「未定」など）は、「AC-31」と読み違えて受け付けることも、黙って捨てることもせず、問題にする。
  - ④ 要件定義書のすべての AC を、どれかの要件の行が挙げている。
  - 表の読み方：表は、見出しの行（1列目が、要件定義書§10では `ID`、対応表§1・§2では `要件`、対応表§4では `AC`）から、`|` のない行（空行・地の文・コメント）の前まで。表の中の行は、`|` で始まって `|` で終わる行（セルの中の `|` は `\|` と書く）だけを、読める行とする。次は、読み飛ばさず、問題にする。読めない行（`|` の欠け、全角の `｜`）。列の数が見出しと違う行。読む節の中で、表から切れた行（行頭か行末が `|` か `｜` の行）。見出しの1列目が違う表（対応表だけ。要件定義書§10は、別の表を許す）。設計書を書く人は、表の途中に、空行・コメント・地の文を入れない（表が切れて、あとの行が表の外の行になる）。
  - 表が読めないとき（見出しや列が見つからない、セルの数が合わない、上に挙げた行や表がある）は、合格と見なさず、失敗にする。食い違いは、最初の1件で止めず、すべて示す。
- 試験の見つけ方（`scripts/discover-tests.ts`、`scripts/traceability-vocabulary.ts`。M0-08b1）。タグの検査（M0-08b2）と、段階の検査（M0-08b3）は、ここで見つけた試験を使う：
  - 読むファイル：`tests/` と `src/` の下の、試験のファイル（名前が `*.test.*` か `*.spec.*`）。置き場所で層が決まる。`tests/unit/`（`*.prop.test.ts` は PT、ほかの `*.test.ts` は UT）と `tests/main/`（`*.test.ts` が MT）は、Vitest が動かす名前（`*.test.ts`）だけを、層に入れる。`tests/ui/`（`*.vrt.spec.ts` は VRT、ほかは UI）、`tests/engine/`（EC）、`tests/e2e/`（E2E）、`tests/package/`（PKG）、`tests/perf/`（PERF）は、`*.test.*` も `*.spec.*` も、層に入れる。読まない場所：`scripts/`、`tests/fixtures/build/`（どちらも ST。`pnpm test:scripts`）、`tests/local-only/`（手持ちの本を使う任意の試験）。これらのどこにもない、試験の名前のファイル（`tests/unit/` の `*.spec.ts` のように、動かす道具が動かさない名前も含む）は、「置き場所が決まっていない」として、区別して出す（タグの検査の TR-05 が、問題にする）。`node_modules` と `__screenshots__` は、歩かない。記号リンクは、たどらず、集めない。試験の名前でないファイル（補助・画像・設定）は、見ない。
  - 見つけ方：TypeScript の構文木で、`test`・`it`・`describe` の呼び出しを見つける。`test.describe` と、修飾（`.skip`・`.only`・`.fixme`・`.todo`・`.fail`・`.fails`・`.concurrent`・`.sequential`・`.serial`・`.parallel`）と、表をはさんだ書き方（`.each(表)(…)`・`.for(表)(…)`・`.skipIf(条件)(…)`・`.runIf(条件)(…)`）も、宣言として見つける。`.skipIf(条件)`・`.runIf(条件)` のあとには、修飾や `.each(表)` を続けられる（`test.runIf(条件).each(表)(…)`）。`.each(表)`・`.for(表)` のあとには、続けられない。宣言の形：最初の引数がタイトルで、2つ目以降に、本体（関数、または、関数を指す名前）が続く。本体のない宣言（`it('t')`、`it('t', { timeout: 1000 })`、`it('t', undefined)`、`test.todo('t')`）は、Vitest が todo にして動かさないので、宣言として数えるが、動かさないものとする。最初の引数が関数の `describe(() => { … })` は、タイトルのないグループ。宣言でないもの：Playwright の `test` の、実行時の呼び出し（`test.skip(条件, '理由')`・`test.skip()`・`test.fixme(条件)`・`test.fail()` のように、`test` の `skip`・`fixme`・`fail` で、最初の引数が文字列でなく、あとに関数が続かないもの。`it` と `describe`（`test.describe` を含む）には、実行時の呼び出しがないので、`it.skip(title, handler)` は、タイトルが読めない、動かさない宣言として数える）、`test.step`・`test.use`・`beforeEach` などの、フックと補助、表だけを作る呼び出し（`test.each(表)`）、別の名前（`suite`・`specify`・`bench`）。
  - タイトル：文字列の定数（`'…'`、`"…"`、式を含まない `` `…` ``）だけを読む。変数、式を含むテンプレート、文字列の連結などは、「読めないタイトル」として、区別して出す（タグを見落とすため）。`{ tag: … }` の引数は、読まない（タグは、タイトルに書く）。
  - タグ：タイトルの中の、`@` で始まる語（直前が語の文字でないもの。`a@b` のようなメールアドレスは、タグではない）。`@AC-NN`（NN は2桁の数字）は、AC のタグ。`@AC` か `@ac` で始まるのに、この形でない語（`@AC-1`、`@ac-01`、`@AC-ab` など）は、「形の違う AC タグ」として、区別して出す。印は3つ：`@spike`（技術スパイクの試験。06-spike-plan.md）、`@env`（特定の AC ではなく、試験の実行環境そのものを確かめる、足場の試験）、`@quarantine`（不安定な試験を、合否から外すもの。§11）。大文字小文字の違う印（`@Spike` など）は、「形の違う印」として、区別して出す。ほかの語（`@smoke` など）は、読むが、検査しない。
  - 動かさない試験と、引き継ぎ：宣言ごとに、動かさない（`skipped`）かどうかを持つ。スキップ・期待する失敗・条件つきの修飾（`skip`・`fixme`・`todo`・`fail`・`fails`・`skipIf`・`runIf`）がついているか、本体のないときが、動かさない宣言。`describe` の `skipped` と、印（自分と、外側の `describe` の分）は、中の宣言に引き継ぐ。`describe` のタイトルの `@AC` は、引き継がない（AC は、試験ごとに書く）。どれを「試験として数えるか」は、ここでは決めない。使う側（M0-08b2、M0-08b3）が決める。
  - あえてやらなかったこと：`test.skip(名前, 名前)` は、Playwright の実行時の呼び出し（条件, 理由）と、Vitest のタイトルと本体の名前が、書き方が同じで、見分けられない。実行時の呼び出しとみなして、宣言として数えない（よく書く Playwright の書き方に、タイトルが読めない、という誤った報告を出さないため）。添字での呼び出し（`test['skip'](…)`）と、別名の呼び出し（`import { test as t }`）は、見ない。いまのリポジトリの書き方にないので、見つけ方を複雑にしない。出てきたら、見つけ方を直す。構文の誤りは、報告しない（読めた範囲で見つける）。誤りは、試験を動かす道具と、型検査が、先に失敗させる。試験の道具の一覧（`vitest list`、`playwright test --list`）は、使わない。道具ごとに出力の形が違い、macOS だけで動く層（E2E など）の一覧は、Linux のジョブでは取れない。
- 試験のタグの検査（`scripts/check-test-tags.ts`。`pnpm check:trace` の中で動く。M0-08b2・M0-08b3）。上の「試験の見つけ方」で見つけた、すべての層の試験を見る。食い違いは、最初の1件で止めず、すべて示す。問題には、規則の番号を付け、規則の番号の順に、同じ規則の中では、ファイルのパスの順、行の順に示す：
  - TR-01 ACタグのない試験：UI・VRT・EC・E2E・PKG・PERF（製品の振る舞いを、外から確かめる層）の `test` は、タイトルに、AC のタグ（`@AC-NN`）か、印の `@spike` か `@env` を持つ。外側の `describe` の印も、持つものとして数える。UT・PT・MT は、タグを求めない（内部の部品の試験で、AC に結びつかないものがあるため。結びつくものには、書いてよい）。
  - TR-02 タグの形と中身：形の違う AC タグ（`@AC-1`、`@ac-01` など）と、形の違う印（`@Spike` など）を、問題にする。`@AC-NN` が指す AC が、要件定義書にないものも、問題にする。`describe` のタイトルに書いた `@AC` は、中の試験に引き継がれないので、問題にする。すべての層が対象。
  - TR-03 テストのない AC：対応表（`12-traceability.md`）の冒頭の表の「現在の段階」（R1・R2・R3・なし）までに割り当てた AC は、`@AC-NN` のタグを持ち、動かしている試験が1つ以上ある。AC に割り当てた段階は、対応表§4の段階。複数の段階に割り当てた AC（「R2・R3」「R1〜R3」）は、最も早い段階で数える（「R1〜R3」の AC は、R1 から）。試験の層は問わない（UT・PT・MT の試験も数える）。数えない試験：動かさない試験（`skip`・`todo`・`fixme` など。本体のない宣言も）と、`@quarantine`・`@spike`・`@env` の試験（外側の `describe` の印も含む。§11）。`describe` のタイトルの `@AC` も、数えない。現在の段階が「なし」のときと、対応表§4の AC の行が読めないときは、この検査をしない。現在の段階を進めるのは、段階の完了確認のタスク（M3-20・M4-09・M5-11）。`--stage <R1|R2|R3|なし>`（`pnpm check:trace --stage R1`）で、検査する段階を、一時的に上書きできる（手元の確認用。CI では使わない）。問題は、AC ごとに示し、AC の番号と、数えなかった試験（場所と理由）を添える。
  - TR-04 読めない試験：タイトルが文字列の定数でない `test` と `describe` は、問題にする（タグを見落とすため）。すべての層が対象。
  - TR-05 置き場所が決まっていない試験のファイル：試験の名前（`*.test.*`・`*.spec.*`）なのに、どの道具も動かさない場所にあるファイル（見つけ方の「置き場所が決まっていない」）は、問題にする。試験が、動かないまま、あるように見えるため。
  - 動かさない試験（`skip`・`todo`・`fixme` など）も、TR-01・TR-02 では、動かす試験と同じに数える。タグは、宣言の書き方の決まりで、動くかどうかとは関わらないため。AC を確かめている試験としては、数えない（TR-03）。
  - 問題を重ねない：タイトルが読めない宣言は、TR-04 だけを示す（タグを読めないので、TR-01・TR-02 は見ない）。形の違うタグのある試験は、TR-01 を示さない（綴りを直すと、一緒に直るため）。要件定義書の AC の一覧が読めないときは、TR-02 の「要件定義書にない」を見ない（要件定義書の読み取りの問題が、先に出るため）。TR-03 は、重ねない対象にしない（形の違うタグや、読めないタイトルの試験が、どの AC を指すつもりかは、分からないため）。AC ごとに示し、読めない試験か、形の違う AC タグがあるときは、先に直すよう添える。
  - あえてやらなかったこと：タグのある試験の層が、対応表§4がその AC に挙げている層にあるかの突き合わせ。対応表の層は、確かめるつもりの層の計画で、試験の置き場所を縛るものではない。計画にない層に試験を足すたびに、表を直す手間だけが増える。取りこぼしは、TR-03（AC にタグのある試験が1つ以上ある）で見つかる。UT・PT・MT の試験に、タグを求めること（AC に結びつかない内部の部品の試験に、意味のないタグを付けさせることになる）。同じタグが、1つのタイトルに2回あること（直す利益がない）。`@quarantine` の期限（§11）と、`@spike` を外す時期（スパイク計画書）。機械では決められないので、見ない。TR-03 で、複数の段階の AC を、最も遅い段階で数えること（「R1〜R3」の AC が、R3 まで検査されず、R1 の完了確認で、試験のない AC が通ってしまう）。試験が通るかどうか（合否）を見ること（試験を動かす道具と CI の仕事で、ここは、確かめる試験があることだけを見る）。現在の段階を、環境変数や CI の設定で渡すこと（段階は、対応表の1か所に置く。`--stage` は、手元で試すためだけ）。数えなかった試験の一覧に、上限を付けること（1つの AC に付く試験は、少ない）。

## 11. 不安定な試験の扱い

- 単体・main単体・プロパティは再実行しない（`retries: 0`）。
- UI・EC・E2E・VRTは、CIで1回だけ再実行する（`retries: 1`）。再実行で通ったものは「不安定」としてCIの要約に出す。
- 不安定な試験は、イシューを作り、`@quarantine` タグを付けて最長14日まで合否から外せる。期限を過ぎたら直すか削除する。外している間、その試験の対象の AC は「未確認」と扱い、その段階は完了にしない（ほかに動かしている試験がなければ、`pnpm check:trace` の TR-03 が失敗にする。§10）。
- 時間待ち（`waitForTimeout`）を使わない。状態（要素の表示、イベント）を待つ。
- ページの捕まえていない例外（`pageerror`）を検査する試験は、foliate-js が章の読み込み中に出す既知の例外（`Cannot destructure property 'style' of 'el' as it is null.`。SP-00 ⑤）だけは、数えて許し、試験の注記に残す。原因が分かっていて、確実に起こす試験があるので、「不安定」としては扱わない。ほかの例外は、失敗にする。
- foliate-js の遅れて動く処理（スクロールの間引き、`setStyles` の次のフレーム）が、本を閉じたあと・本文が無い文書で出す例外は、許さない。macOS の CI で、エンジン契約試験が不安定になった原因だった（#118）。パッチ 0001 で直し、§5.5 の試験が守る。

## 12. 品質の目安

| 対象 | 目安 |
|---|---|
| domain | 行網羅率 95%以上、分岐網羅率 90%以上 |
| application | 行網羅率 85%以上 |
| main（storage、import、backup、protocol、security） | 行網羅率 85%以上 |
| UI部品 | 網羅率は目標にしない。AC と画面の状態で確かめる |

網羅率は目安で、合否の条件にはしない【推測】。下がったときにCIの要約に出す。

## 13. 未決事項

| ID | 内容 | 決める時点 |
|---|---|---|
| T1 | macOSの試験をどこで実行するか（§9.2） | 決定済み：案A（M0-05b、2026-12-09） |
| T2 | 対象OSの1つ前の版をどう用意するか（§9.3） | R1のリリース前 |
| T3 | 画像比較のしきい値（§5.1） | VRTの最初の20件ができた時点 |
| T4 | 本文（iframe内）のアクセシビリティ検査の方法 | 決定済み：ホストの世界で axe-core を動かし、`window` を本文のものにする（SP-05 ⑩。M1-05e、2026-12-10。本文の中へ入れる方法は、`allow-scripts` を外すと終わらないので採らない。詳細設計§7.2） |
| T5 | 縦書きの本で、縦のホイール（`deltaY` だけを出すマウス）でも進めるようにするか。いまは、横方向のホイール（`deltaX`）と、進む操作（キー、M3-10）だけで進む（§5.9）。要件（AC-10 は「スクロールする」）は、いまの動きで満たしている | 利用者が決めたとき（要望があれば、イシューにする） |
| T6 | 横書きのスクロール表示で、余白の設定（段階0〜5）が、広い画面（1280px）で見た目に効かない。本文の幅が 720px に固定され（foliate-js の `max-inline-size`）、設定の余白（`body` の `padding-inline`）は、その外側に足されるため。計算済みの余白は設定値どおりに変わる（段階0・2・4で、0px・32px・64px。AC-35 の「計算済みの余白が設定値に変わる」は満たす）が、本文の文字の位置は、段階0・2・4のどれでも、左端 280px のまま（ページ送りでは、段階2→4で、本文が 32px 内側へ動く）。UI設計書§5 の「本文の左右に足す」とは合っている。M3-14 の余白の画像比較は、ページ送りか、狭い画面で撮る必要がある（M3-08b の調べ） | 利用者が決めたとき（要望があれば、イシューにする）。M3-14 の前 |

## 参考資料

- [R1] Playwright Visual comparisons：https://playwright.dev/docs/test-snapshots
- [R2] Playwright PageAssertions（`toHaveScreenshot` の設定）：https://playwright.dev/docs/api/class-pageassertions
- [R3] Playwright Electron：https://playwright.dev/docs/api/class-electron
- [R4] EPUBCheck：https://github.com/w3c/epubcheck
- [R5] IDPF EPUB 3 サンプル：https://github.com/IDPF/epub3-samples
- [R6] axe-core（Playwright）：https://github.com/dequelabs/axe-core-npm/tree/develop/packages/playwright
- [R7] fast-check：https://fast-check.dev/

### 5.43 単一インスタンスの試験（M2-06a）

- **対象：** 同じデータフォルダで、アプリを 2 回起動しても、ウインドウは 1 つだけになる（詳細設計§7.1 の 2、「単一インスタンス」）。2 回目の起動は、起動せずに終わり、先の側のウインドウが前面に出る。
- **`tests/main/lifecycle-single-instance.test.ts`（新規、MT）：`acquireSingleInstance`** ― `app`・ウインドウの偽物で確かめる。ロックを取れたら `acquired`、取れなければ `refused` で、`second-instance` の受け手を登録しない。受けたら、最小化されていれば戻して、表示して、フォーカスを移す（最小化されていなければ、戻さない）。ウインドウがない（`null`）ときは何もしない。ロックは 1 回だけ要求する。
- **`tests/e2e/single-instance.spec.ts`（新規、E2E。`@env`）：** 実 Electron で、同じ `READER_TEST_USER_DATA` の 2 つ目を起動すると、2 つ目はウインドウを開かずに終了する（終了コード 0）。1 つ目は、ウインドウが 1 つのまま動き続け、データフォルダは変わらない。別のデータフォルダなら、同時に起動できる（SP-07a で確認済みの、ロックはデータフォルダごと、が、アプリでも成り立つ）。
- **前面に出すこと（`second-instance` を受けたとき）：** MT が確かめる。実 Electron の試験は、ウインドウの最小化・前面の状態が、仮想画面（Linux の Xvfb）では、ウィンドウマネージャがなく、当てにならないので、確かめない（あえてやらなかったこと）。
- **SP-07a の試験の更新：** 「単一インスタンスのロックは、データフォルダごとに取られる」の試験は、アプリが、起動のときに、ロックを取るようになるため、前提が変わる。同じフォルダの 2 つ目を起動すると、断られるので、この試験は、別のデータフォルダのロックが独立していることと、ロックを取っている側の `requestSingleInstanceLock()` が `true` を返すことの確認に変える（同じフォルダの 2 つ目が断られることは、`single-instance.spec.ts` が確かめる）。

### 5.44 終了時の保存待ちの試験（M2-06b）

- **対象：** アプリを閉じるとき（終了の要求と、ウインドウを閉じる操作）に、画面へ保存を頼み、応えと、書き込みの列の空きを待ってから終える（詳細設計§7.4「main の側」）。
- **`tests/main/lifecycle-quit-flush.test.ts`（新規、MT）：** ① `createFlushCoordinator`：`requestId` が 1 から増える、`send` に届く、応え（同じ `requestId` の `lifecycle:flushDone`）で `'done'`、届かなければ `timeoutMs` で `'timeout'`、`send` が `false` なら `'no-window'`（待たない・時計を使わない）、古い `requestId` の応えは無視、応えが来たら時計を止める、`handlers` は成功を返す。② `createQuitGate`：`idle` で `preventDefault`・`flush` → `drain` → `proceed` の順、`flush` が時間切れでも・例外でも `drain` へ進む、`drain` が時間切れでも・例外でも `proceed`、例外は `onError` に渡る、`flushing` の間の 2 回目は `preventDefault` だけで `proceed` は 1 回、`done` のあとは `preventDefault` しない。時計は偽物（手で進める）。
- **`tests/e2e/quit-flush.spec.ts`（新規、E2E。`@env`）：** 実 Electron で、画面が `onFlushRequest` に、時間のかかる保存（設定の書き込み）を登録し、アプリを終了させると、保存が終わるまで終了せず、終了後のデータフォルダに、その設定がある。画面が、応えない登録（永遠に終わらない）をしても、`FLUSH_TIMEOUT_MS` のあと（余裕を見た上限内）に終了する。ウインドウを閉じる操作でも、同じ。何も登録しなければ、すぐ終了する。

### 5.45 終了時に、読んでいる位置を保存する試験（M2-06c）

- **対象：** 本を読んでいる最中にアプリを閉じても、最新の位置が保存され、開き直すと同じ場所から読める（AC-13 の「通常終了」。FR-NAV-04。詳細設計§7.4「画面の側」）。
- **`tests/unit/flush-handler.test.ts`（新規、UT）：`createFlushHandler`** ― `flush` が成功なら、`flush` を 1 回呼んで、何も返さずに終わる。失敗なら、例外を投げる（失敗の種類が、例外の文面に入る）。呼ぶたびに `flush` を呼ぶ（結果を使い回さない）。
- **`tests/e2e/restore-position.spec.ts`（更新）：** 「通常終了」の試験を足す（`@AC-13`）。本を開いて、第 2 章の、先頭ではない場所まで進み（進み具合の表示が変わった時点。保存が、ファイルに現れるのは待たない）、すぐに終了の要求（`app.quit()`）を出す。終了のあと、同じデータフォルダで開き直し、同じ本を開くと、同じ章・同じ進み具合・同じ段落から読める。保存の待ち時間（最長 5 秒）の中にある位置が、終了のときに書き切られることを見る。

