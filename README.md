# epub-reader

macOS 専用・個人用の EPUB リーダーです（利用者は1人）。縦書き・横書きの日本語の本を読めるようにします。Electron・React・TypeScript で作り、本文の表示には [foliate-js](https://github.com/johnfactotum/foliate-js) を使います。

このファイルは、環境を作り、アプリを起動し、本を読むところまでの入口です。仕様と設計の細部は、[設計書](#設計書)にあります。

## いまの状態

2026-12-11 時点です。

**読む画面の骨組み（上部バー・本文の領域・下部の進捗）は、できました。** ただし、本を選ぶ蔵書の画面と、EPUB を取り込む仕組みが、まだありません。そのため、`pnpm dev` で起動して出るのは、まだ仮の画面（「Hello」の1行）です。読む画面は、自動試験の中で、試験用の EPUB を開いて確かめています。

| できていること | まだできていないこと |
| --- | --- |
| 開発の土台（ビルド、自動試験、CI）、起動、Electron のセキュリティ設定、foliate-js での縦書き・ルビなどの技術確認、読む画面の骨組み（蔵書へ戻る・書名・本文・章名と進捗）、設定（テーマ・文字の大きさ）を本文へ反映する部分 | 蔵書一覧、EPUB の取り込み、読書位置の保存、目次やキー操作など読む画面の残り。取り込んだ本の置き場所（データフォルダ）も、まだ使えません |

読む画面の残りと蔵書は、計画では M2（殻と保存）と M3（閲覧）で作ります。M3 が終わると、R1（取り込む → 蔵書に並ぶ → 読む → 続きから再開する）が使えます。進み具合は、[実装計画書](docs/07-implementation-plan.md)と、GitHub のイシューで見られます。

蔵書の画面と取り込みができるまでは、「[環境構築](#環境構築)」と「[起動](#起動)」までが使えます。「[本を読むまでの流れ](#本を読むまでの流れ)」は、R1 が完成したときの操作（設計）です。

## 必要なもの

| もの                     | 版・条件                                              | 何に使うか                                                      |
| ------------------------ | ----------------------------------------------------- | --------------------------------------------------------------- |
| Mac                      | Apple Silicon。macOS は、最新版か、1つ前のメジャー版  | 動かす、作る                                                    |
| Xcode Command Line Tools | 最新（`xcode-select --install`）                      | `git` など                                                      |
| Node.js 26.14.0          | `.node-version` で固定してある                        | 開発ツールの実行（アプリ本体は、Electron 同梱の Node.js で動く） |
| pnpm 12.28.0             | `package.json` の `packageManager` で固定してある     | 依存の管理                                                      |
| Java 21                  | Temurin など。試験用の本を作るときだけ                | EPUBCheck（`pnpm fixtures`）                                    |

アプリを起動するだけなら、Java は要りません。

## 環境構築

新しい Mac から、順に進めます。詳しい説明と、うまくいかないときの対処は、[環境構築・ビルド手順書](docs/10-setup-build.md)にあります。

### 1. 取得する

foliate-js は、Git のサブモジュールです。`--recurse-submodules` を付けて取得します。

```bash
git clone --recurse-submodules https://github.com/beginerbeginer/epub-reader.git
cd epub-reader
```

`vendor/foliate-js` が空のときは、次を実行します。

```bash
git submodule update --init --recursive
```

### 2. Node.js 26.14.0 を入れる

版は、`.node-version` で決めてあります。`.node-version` を読めるツール（mise、fnm、nodenv など）で入れます。mise の例です。

```bash
mise settings add idiomatic_version_file_enable_tools node   # 初回だけ。mise は、既定では .node-version を読みません
mise install
node -v   # v26.14.0 と出る
```

mise は、シェルに組み込んでおきます（`~/.zshrc` に `eval "$(mise activate zsh)"` を書く）。

### 3. pnpm 12.28.0 を入れる

```bash
npm install -g pnpm@12.28.0
pnpm -v   # 12.28.0 と出る
```

Node.js 25 以降は、Corepack が同梱されません。そのため、`corepack enable` ではなく、npm で入れます。

### 4. 依存を入れる

```bash
pnpm install
```

Electron 本体は、初めて起動するときにダウンロードされます。先に取っておくときは、`pnpm exec install-electron` を実行します。

### 5. 試験の道具を用意する（試験を動かすときだけ）

アプリを起動するだけなら、要りません。

```bash
pnpm exec playwright install chromium   # UI・エンジン契約の試験が使う Chromium
pnpm fixtures                           # 試験用の EPUB を作り、EPUBCheck で検査する（Java 21 が要る）
```

### 6. 環境を確かめる

```bash
pnpm typecheck && pnpm lint && pnpm test:unit && pnpm test:main
```

すべて通れば、環境構築は終わりです。合否は、すべて自動試験で決まります。

## 起動

```bash
pnpm dev
```

foliate-js のパッチを当て、main と preload をビルドし、開発用のサーバー（`http://localhost:5173/`）を立てて、Electron のウインドウを開きます。初回は、Electron 本体のダウンロードで、時間がかかります。

いまは、仮の画面（「Hello」）が出ます。終了するには、ウインドウを閉じます（ターミナルでは `Ctrl+C` でも止められます）。

ブラウザだけで画面を動かしたいときは、次を使います。Electron は起動せず、保存はメモリの中だけです。

```bash
pnpm dev:web   # http://127.0.0.1:5173/
```

5173 番のポートが使われていると、別のポートへ逃げずに失敗します。UI・エンジン契約の試験が、このポートにつなぐためです。

本番用のビルドは、`pnpm build` です（`out/` に出ます）。`.app` を作る手順は、M3-18 で足します（[環境構築・ビルド手順書](docs/10-setup-build.md) §4）。

## 本を読むまでの流れ

R1（M3 の完了）が完成したときの操作です。画面は [UI設計書](docs/04-ui-design.md)、要件は[要件定義書](docs/01-requirements.md)のとおりです。**いまあるのは、手順3の読む画面の骨組みだけで、手順1・2の画面（蔵書一覧・取り込み）と、読んだ位置の保存は、まだありません**。

1. **起動する。** `pnpm dev` で、蔵書一覧（S-01）が開きます。蔵書が0冊のときは、「EPUBファイルをここにドロップするか、［取り込む］を選んでください」と出ます。
2. **本を取り込む。** ［取り込む］（`Cmd+O`）でファイルを選ぶか、ウインドウに EPUB をドロップします。取り込んだ本は、アプリが管理する場所へコピーされるので、元のファイルを動かしても読めます。EPUB 3 のリフロー型だけを取り込めます。固定レイアウト、DRM つき、壊れたファイルなどは、理由を示して断ります。
3. **本を開く。** 蔵書一覧で表紙を選び、`Enter` で開くと、リーダー（S-02）になります。縦書きの本は、右から左へスクロールして読みます。横書きの本は、ページ送りが既定です。
4. **読む。** 進む・戻るは、次のキーです。向きは、本の組み方向で決まります。
5. **蔵書へ戻る。** `Cmd+W` で戻ります。読んでいた位置は自動で保存され、次に開くと、続きから表示されます。

| 操作                   | キー                                                                                                     |
| ---------------------- | -------------------------------------------------------------------------------------------------------- |
| 進む（横書き・左開き） | `→`、`Space`、`PageDown`                                                                                 |
| 戻る（横書き・左開き） | `←`、`Shift+Space`、`PageUp`                                                                             |
| 進む・戻る（縦書き・右開き） | 向きが逆です。進むは `←`、`Space`、`PageDown`。戻るは `→`、`Shift+Space`、`PageUp`                 |
| 次の章・前の章         | `Cmd+]`、`Cmd+[`                                                                                         |
| 目次                   | `Cmd+1`                                                                                                  |
| 表示設定               | `Cmd+,`                                                                                                  |
| 文字の大きさ           | `Cmd+=`（大きく）、`Cmd+-`（小さく）、`Cmd+0`（標準）                                                    |

しおり・ハイライト・メモは R2、検索・書き出し・バックアップは R3 で足します（[要件定義書](docs/01-requirements.md) §3.3）。すべてのキーは、[UI設計書](docs/04-ui-design.md) §6 にあります。

## 試験

合否は、すべて自動試験で決めます。層ごとに、次のコマンドで動かします。

```bash
pnpm test:unit               # 単体・プロパティ（Vitest）
pnpm test:main               # main プロセス（Vitest、Node 環境）
pnpm test:scripts            # 開発用スクリプト、設計書との食い違いの検査
pnpm test:ui                 # UI（Playwright、Vite 開発サーバー）
pnpm test:engine             # foliate-js アダプタの契約（Playwright）
pnpm test:vrt                # 画像比較（macOS だけ）
pnpm build:e2e && pnpm test:e2e   # 実際の Electron（先に試験用のビルドが要る）
```

画像比較の基準画像は、手元では作りません。CI の専用ジョブで作ります（[テスト計画書](docs/05-test-plan.md) §5.2）。

## 困ったとき

| 症状                                                       | 対処                                                                                                                          |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `vendor/foliate-js` が空                                   | `git submodule update --init --recursive`                                                                                     |
| `node -v` が `v26.14.0` にならない                         | 「2. Node.js 26.14.0 を入れる」の mise の設定と、シェルへの組み込みを確かめる                                                 |
| `pnpm install` が `ERR_PNPM_IGNORED_BUILDS` で失敗する     | [環境構築・ビルド手順書](docs/10-setup-build.md) §2.1                                                                         |
| `pnpm dev` が「パッチ … が、vendor/foliate-js に当たりません」で止まる | [環境構築・ビルド手順書](docs/10-setup-build.md) §6.3 と §7                                                      |
| `pnpm fixtures` が「java が見つかりません」で止まる        | Java 21 を入れ、`java -version` で確かめる                                                                                    |
| `pnpm dev:web` が、ポートが使われていると言って失敗する   | 5173 番を使っているほかのサーバーを止める                                                                                     |

ほかの症状は、[環境構築・ビルド手順書](docs/10-setup-build.md) §7 の表にあります。

## 設計書

仕様と設計は、`docs/` にあります。開発のルール（イシューを先に作る、試験を先に書く、など）は、[CLAUDE.md](CLAUDE.md) にあります。

| 知りたいこと                         | 資料                                                  |
| ------------------------------------ | ----------------------------------------------------- |
| 何を作るか、受け入れ基準             | [要件定義書](docs/01-requirements.md)                 |
| 全体の構成、セキュリティ、保存       | [基本設計書](docs/02-basic-design.md)                 |
| 型、シグネチャ、ファイルの置き場所   | [詳細設計書](docs/03-detailed-design.md)              |
| 画面、色、キー操作                   | [UI設計書](docs/04-ui-design.md)                      |
| 試験の層、試験データ                 | [テスト計画書](docs/05-test-plan.md)                  |
| 技術スパイク                         | [技術スパイク計画書](docs/06-spike-plan.md)           |
| タスクと完了条件、進み具合           | [実装計画書](docs/07-implementation-plan.md)          |
| 版、タグ、変更履歴、リリースの手順   | [リリース管理設計書](docs/09-release-management.md)   |
| セットアップ、ビルド、版の固定       | [環境構築・ビルド手順書](docs/10-setup-build.md)      |
| 用語                                 | [用語集](docs/11-glossary.md)                         |
| 要件と試験の対応                     | [トレーサビリティ](docs/12-traceability.md)           |
