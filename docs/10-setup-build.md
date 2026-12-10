# EPUBリーダー 環境構築・ビルド手順書

| 項目 | 内容 |
|---|---|
| 版 | 0.1 |
| 作成日 | 2026-12-05 |
| 対象 | 開発者（本人）と Claude Code |
| 入力 | 基本設計書 v0.3（§3.3、§3.3.1、§3.5）、詳細設計書 v0.1、テスト計画書 v0.1 |

凡例：【推測】は作成者の判断、【要確認】は着手時に確かめる事項。版番号は2026-12-05の調査時点の値。着手時（M0-01）に最新の安定版を確認し、本書と `package.json` を同時に更新する。

---

## 1. 必要なもの

| もの | 版・条件 | 用途 |
|---|---|---|
| Mac | Apple Silicon、macOSの最新版または1つ前のメジャー版 | 開発、試験、ビルド |
| Xcode Command Line Tools | 最新 | `git`、`codesign` |
| Git | Command Line Tools に含まれるもの | サブモジュールを含む取得 |
| Node.js | 26 LTS（26.14.0、`.node-version` で固定） | 開発ツールの実行。アプリ本体はElectron同梱のNode.jsで動く |
| バージョン管理ツール | mise、fnm、nodenv のどれか（`.node-version` を読めるもの）。mise は、既定では `.node-version` を読まないので、§2 の手順2のとおり、有効にする | Node.jsの版をそろえる |
| pnpm | 12系（12.28.0、`package.json` の `packageManager` で固定） | パッケージ管理 |
| Java | 21（Temurin など） | EPUBCheck の実行 |
| unzip | macOS と Ubuntu に入っているもの | EPUBCheck の配布物の展開 |

pnpmは、`npm install -g pnpm@<固定した版>` で入れる。Node.js 25以降は、Corepackが同梱されない（Node.js 公式の資料に「Corepack will no longer be distributed starting with Node.js v25」とある。2026-12-10 に確認した）ので、`corepack enable` は使えない。Corepackを使いたいときは、先に `npm install -g corepack` で入れる（このリポジトリの手順では使わない）。

## 2. 初回のセットアップ

手順の要約は、`README.md` の「環境構築」と「起動」にもある。細部と、うまくいかないときの対処は、本書が正。版とコマンド名の食い違いは、`scripts/readme.test.ts` が見つける（README が挙げる `pnpm` のコマンドが `package.json` にあること、Node.js と pnpm の版が `.node-version` と `packageManager` に一致すること）。

```bash
# 1. サブモジュール（foliate-js）を含めて取得
git clone --recurse-submodules <リポジトリのURL> epub-reader
cd epub-reader

# 2. Node.js の版をそろえる（例：mise）
#    mise は、既定では .node-version を読まない。初回だけ、node について読むように設定する
mise settings add idiomatic_version_file_enable_tools node
mise install

# 3. 依存を入れる
pnpm install

# 4. Playwright のブラウザ（Chromium だけ）
pnpm exec playwright install chromium

# 5. 試験用EPUBを生成し、EPUBCheck で検査
pnpm fixtures

# 6. 動作確認（すべて自動試験）
pnpm typecheck && pnpm lint && pnpm test:unit && pnpm test:main
```

既存の取得物でサブモジュールが空のときは、`git submodule update --init --recursive` を実行する。

### 2.1 ビルドスクリプトの許可（pnpm 12）

pnpm 12 では、依存のインストール時に実行されるビルドスクリプトを、`pnpm-workspace.yaml` の `allowBuilds` で許可したものだけに限る。許可していないビルドスクリプトがあると、インストールが `ERR_PNPM_IGNORED_BUILDS` で失敗する（pnpm 12.28.0 と esbuild 0.28.0 で確認済み。許可すれば成功し、ビルドが実行される）。

2026-12-09時点（M0-02）では、実行が必要なビルドスクリプトを持つ依存はなく、`allowBuilds` は空（`{}`）。Electron 45 はインストール時のスクリプトを持たず、Viteは esbuild ではなく rolldown を使う。許可が必要な依存を足すときは、理由を書いて追加する（原則は拒否）。

Electronのバイナリは、初めて起動するときに取得される。先に取りたいときは `pnpm exec install-electron` を実行する。

Playwrightのブラウザは、インストールスクリプトではなく、§2 の手順4で明示的に入れる。

`.npmrc` には、レジストリと認証の設定以外を書かない（pnpm 12 では他の設定を `pnpm-workspace.yaml` に書く）。

## 3. 日々の開発

| やりたいこと | コマンド |
|---|---|
| Electronで起動 | `pnpm dev` |
| ビルド（`out/`。本番） | `pnpm build` |
| 実Electronの試験用のビルド（`out-e2e/`。詳細設計§7.1） | `pnpm build:e2e` |
| rendererだけをブラウザで起動（メモリ保存） | `pnpm dev:web` |
| foliate-js のパッチを `vendor/foliate-js` に当てる | `pnpm patches:apply`（`pnpm dev`・`pnpm dev:web`・`pnpm build`・`pnpm build:e2e` の前に、自動で動く。詳細設計§3.3） |
| 型検査・lint | `pnpm typecheck`、`pnpm lint`（ESLint と Prettier の検査。警告も0件）、整形は `pnpm format` |
| 1つのファイルの検査（Claude Code のフックと同じ） | `pnpm check:file <パス>`（Prettier、ESLint、型検査。テスト計画書§9.1） |
| 開発用スクリプトと、合成EPUBを作る部品の試験 | `pnpm test:scripts`（`node --test "scripts/*.test.ts" "tests/fixtures/build/*.test.ts"`） |
| 単体・mainの試験 | `pnpm test:unit`、`pnpm test:main` |
| UI・画像比較・エンジン契約 | `pnpm test:ui`、`pnpm test:vrt`、`pnpm test:engine` |
| 実Electronの試験 | `pnpm build:e2e && pnpm test:e2e` |
| すべての試験 | `pnpm test:all` |

`pnpm dev:web` は、パッチを当てたあと、Vite をそのまま起動する（設定は `vite.web.config.ts`、ポートは 5173 に固定）。`pnpm dev:web --bypass-lock` のように足した引数は、`&&` のあとの Vite に渡る。`electron-vite dev --rendererOnly` は、mainとpreloadのビルドを省くだけで Electron を起動するため使わない。Playwright の `ui`・`vrt`・`engine`・`e2e` は、どれを選んでもこの開発サーバーを自分で起動する。手元では起動済みのものを使い回し、CIでは毎回起動する。

### 3.1 データフォルダ

| 場面 | 場所 |
|---|---|
| 製品（`pnpm package` で作った `.app`） | `~/Library/Application Support/<productName>/ReaderData/` |
| 開発（`pnpm dev`） | 製品と分けるため、開発用の `productName`（例：末尾に `-dev`）を使う【推測】 |
| 実Electronの試験 | `READER_TEST_USER_DATA` で指定した一時フォルダ（試験用ビルドだけで有効。指定がないと起動しない。詳細設計§7.1）。起動の補助（`tests/e2e/support/reader-app.ts`）が、起動のたびに作って、終了のあとで消す |

開発中に製品のデータフォルダを壊さないよう、`pnpm dev` と製品で場所を分ける。

### 3.2 Linuxで実Electronの試験を動かすとき

E2Eは本来macOSで動かす（テスト計画書§9）。Linuxの開発用コンテナで確かめるときは、画面を持たないので `xvfb-run -a pnpm test:e2e` で動かす（先に `pnpm build:e2e`）。起動の補助は、Linuxのときだけ Chromium のサンドボックスを切る引数（`--no-sandbox`）を付ける。macOSでは付けない。

### 3.3 Claude Code の設定（`.claude/`）

`.claude/settings.json` は、リポジトリに入れる、Claude Code の共通の設定（M0-09）。個人の上書きは `.claude/settings.local.json` に書く（Git に入れない。`.gitignore` に書いてある）。許可（`permissions.allow`）は、共通の設定には入れない。個人の設定に書く。

共通の設定にあるのは、次のフックと、権限ルールだけ。試験 `scripts/claude-settings.test.ts` が、設定とこの節が食い違わないことを確かめる。**権限ルールを足すときは、ここに、根拠（CLAUDE.md の規則の番号）を書く。** 書かないと、試験が落ちる。根拠のないルールは、足さない。

**フック（`hooks.PostToolUse`）**

- `node "$CLAUDE_PROJECT_DIR/scripts/check-edited-file.ts"`：`Edit` か `Write` のあとに動かす（時間切れは120秒）。編集したファイルを Prettier・ESLint・型検査にかけて、問題を Claude に返す。動きは、テスト計画書§9.1。根拠：実装計画 M0-09 の完了条件（ファイルを編集するたびに、型検査と lint が走る）。

**禁止（`permissions.deny`）**

- `Edit(/vendor/foliate-js/**)`：`vendor/foliate-js/` の中の編集（`Write` も止まる）。根拠：CLAUDE.md の規則5。変更は `patches/foliate-js/` に置く。
- `Bash(*--update-snapshots*)`：`--update-snapshots` を含む命令。根拠：CLAUDE.md の規則2。基準画像は、CI の専用ジョブで作る。
- `Bash(git tag -d *)`、`Bash(git tag --delete *)`：タグの削除。根拠：CLAUDE.md の規則14。付けたタグは動かさない（リリース管理§3）。
- `Bash(git tag -f *)`、`Bash(git tag --force *)`：タグの上書き。根拠：CLAUDE.md の規則14。付けたタグは動かさない。

**確認（`permissions.ask`）**

- `Bash(gh release *)`：GitHub Release の操作。根拠：CLAUDE.md の規則14。公開は、利用者が頼んだときだけ。
- `Bash(gh pr merge *)`：プルリクエストのマージ。根拠：CLAUDE.md の作業の流れ5。CI がすべて合格してから、利用者がマージする。
- `Bash(git push *--delete*)`：リモートの、ブランチやタグの削除。根拠：CLAUDE.md の規則14。タグは動かさない。ブランチの掃除は、確認してから。

**補足**

- 権限ルールは、Claude が普段出す形の命令を止める、手すりであって、守りの境界ではない（別の書き方の命令は通る）。守りの本体は、CLAUDE.md の規則と、CI と、`main` ブランチの保護（リリース管理§9）。
- フックを手で試すには、`pnpm check:file <パス>`。標準入力を使う本物の呼び出しは、`echo '{"tool_input":{"file_path":"<絶対パス>"}}' | node scripts/check-edited-file.ts`。
- フックが動かないときは、終了コード1と、理由が、Claude Code の画面に出る。よくある理由：`node` が見つからない（Claude Code を起動したシェルの `PATH` に、`.node-version` の Node.js がない）、`pnpm install` をしていない（`node_modules` がない）。

## 4. ビルドとパッケージ

### 4.1 手順

```bash
pnpm build          # main・preload・renderer をビルド（out/。本番。試験用の仕掛けは入らない）
pnpm build:e2e      # 実Electronの試験用のビルド（out-e2e/。.app には使わない）
pnpm package        # .app を作る（dist/）
pnpm test:package   # 署名とヒューズを検査
```

### 4.2 electron-builder の主な設定

設定ファイルは `electron-builder.yml`。主な項目を次に示す。キーの綴りは着手時の版の資料で確かめる【要確認：版によって `mac.identity` と `mac.sign.identity` の表記が異なる】。

| 項目 | 値 | 理由 |
|---|---|---|
| `appId` | 例：`local.<名前>.epubreader` | 自分用 |
| `productName` | アプリ名 | データフォルダの名前にもなる |
| `mac.target` | `dir`（必要なら `zip`）、`arch: arm64` | 自分のMacで使うだけなので、インストーラ（dmg）は作らない |
| 署名のID | `-`（アドホック署名） | Apple Developer の証明書を使わない。Apple Siliconでは署名のない実行ファイルは動かないため、少なくともアドホック署名が要る |
| `hardenedRuntime` | `false` | アドホック署名とHardened Runtimeを組み合わせると、追加のエンタイトルメントが要るため【推測】 |
| 公証（notarize） | しない | 配布しないため |
| `electronFuses` | §4.3 | 基本設計§8.1 層6 |
| `asar` | `true` | ヒューズ `onlyLoadAppFromAsar` と組み合わせる |

### 4.3 ヒューズ

| ヒューズ | 値 | 意味 |
|---|---|---|
| `runAsNode` | `false` | `ELECTRON_RUN_AS_NODE` でNode.jsとして動かせないようにする |
| `enableCookieEncryption` | `true` | Cookieの保存を暗号化する |
| `enableNodeOptionsEnvironmentVariable` | `false` | `NODE_OPTIONS` を無視する |
| `enableNodeCliInspectArguments` | `false` | `--inspect` などのデバッグ用引数を無視する |
| `enableEmbeddedAsarIntegrityValidation` | `true` | `app.asar` の改ざんを検知する |
| `onlyLoadAppFromAsar` | `true` | `app.asar` 以外からアプリのコードを読まない |
| `grantFileProtocolExtraPrivileges` | `false` | `file://` に特別な権限を与えない |

`enableNodeCliInspectArguments: false` にすると、Playwrightの `_electron` から起動できなくなる（Playwrightの資料の既知の問題）。そのため、実Electronの試験はパッケージ前の試験用ビルド（`out-e2e/`。`pnpm build:e2e`）に対して行い、パッケージ済みの `.app` は `pnpm test:package` で署名とヒューズの値だけを検査する（基本設計§3.5）。

### 4.4 自分のMacへの導入

1. `pnpm package` で作った `dist/mac-arm64/<アプリ名>.app` を `/Applications` に移す。
2. 自分のMacでビルドした `.app` には、通常は隔離属性（`com.apple.quarantine`）が付かないため、そのまま起動できる見込み【要確認】。
3. 別の経路（ダウンロード、AirDrop）で受け取った場合だけ、隔離属性を外す：`xattr -dr com.apple.quarantine /Applications/<アプリ名>.app`。
4. アドホック署名のため、`spctl --assess` の検査は不合格になる。これは正常。

更新するときは、アプリを終了してから `.app` を置き換える。データフォルダは `.app` の外にあるので消えない。念のため、置き換える前にS-03からバックアップを書き出す（R3以降）。

## 5. CI

テスト計画書§9に従う。設定の要点：

| 項目 | 内容 |
|---|---|
| 起動 | `pull_request` と、`main` への `push`。同じPRの古い実行は取り消す。`main` の実行は、コミットごとに別のグループにして、互いに取り消さない（同じグループでは、待っている実行が新しい実行に置き換えられて消えるため） |
| Linuxのジョブ | Node.jsとpnpmの版をそろえ、Java（Temurin 21。`actions/setup-java`）を用意する → `pnpm install --frozen-lockfile` → `typecheck`・`lint`・`test:scripts`・`test:unit`・`test:main` → `check:trace`（要件定義書と対応表の食い違い、試験のタグ、「現在の段階」までの AC の試験の有無の検査。引数なし。テスト計画書§10）→ `check:version`（版の検査。リリース管理設計書§8.1）→ `pnpm fixtures`（試験用EPUBを生成し、EPUBCheck で検査する。EPUBCheck は GitHub Releases から取得し、SHA-256を照合する）。まだ無いスクリプトは呼ばない（W-05） |
| macOSのジョブ | `macos-26`（Apple Silicon）。Linuxと同じ準備のあと、`pnpm exec playwright install chromium` と `pnpm exec install-electron` → `test:ui`・`test:vrt`・`test:engine` → `build:e2e` → `test:e2e`。`package`・`test:package` は、スクリプトができたタスクで足す。`pnpm fixtures` は動かさない（EPUBCheck に Java が要るため、Linuxのジョブだけ）。試験が使う合成EPUBは、Playwright の `globalSetup` が、試験の前に生成する（テスト計画書§3.2）。Linuxのジョブの完了は待たず、並べて動かす |
| 基準画像の更新 | 手動起動（`workflow_dispatch`）だけの `update-snapshots.yml`。更新したいブランチを選んで起動する。`macos-26`（`ci.yml` の macOS のジョブと同じ）で、①いまの基準画像と比べる（`pnpm test:vrt`。差分が出ても続ける）→ 差分画像（期待・実際・差分の3枚）を成果物 `snapshot-diffs` に14日間保存、②`pnpm test:vrt --update-snapshots` で更新、③`scripts/snapshots-pr.ts` が、`tests/ui/__screenshots__/` の変更だけを新しいブランチ `update-snapshots/<実行ID>-<試行>` にコミットして push し、起動したブランチ向けのプルリクエストを作る。変更が無ければ、プルリクエストを作らず正常終了する（テスト計画書§5.2）。書き込みの権限（`contents`、`pull-requests`）を持つのは、このワークフローの1つのジョブだけ。トークンを渡すのは、最後のステップだけ |
| ラベルの検査 | `labels.yml`。`pull_request` の、開く・再オープン・コミットの追加・説明の編集・ラベルの貼り外しで動く。`scripts/check-labels.ts` が、PRのラベルと、PRの説明の `Closes #<番号>` が指すイシューのラベルを、実装計画書§1.2の規則に照らす（種別は1つ、エピックとタスクは段階も1つ）。`ubuntu-24.04`で、Node.js だけ用意する（依存は入れない）。権限は読み取りだけ。同じPRの古い実行は取り消す |
| 成果物 | 失敗したときだけ、HTMLのレポート（`playwright-report/`）と試験の出力（`test-results/`。画像比較の期待・実際・差分の3枚を含む）を `playwright-results` として14日間保存する。HTMLのレポートはリポジトリにはコミットしない。性能の記録は、PERF のタスクで足す |
| キャッシュ | pnpmのストア（`actions/setup-node`）、Playwrightのブラウザ（`~/Library/Caches/ms-playwright`）、Electronのバイナリ（`~/Library/Caches/electron`）。後ろの2つは `actions/cache` で、ロックファイルのハッシュをキーにする |
| サブモジュール | チェックアウトで `submodules: recursive` |

macOSのジョブをどこで実行するか（T1）は、GitHubの実行環境（案A）に決めた。理由と見直す条件は、テスト計画書§9.2。

基準画像の更新のワークフローには、次の注意がある。

- 更新は `pnpm test:vrt --update-snapshots` と書く。`pnpm test:vrt -- --update-snapshots` は、pnpm が `--` ごと Playwright に渡すため、フラグが効かず、基準画像が更新されないまま落ちる。
- `--update-snapshots` の実行は、実際の画像を書くだけで、期待・差分の画像を作らない。そのため、更新の前に、いまの基準画像と比べる実行を1回入れて、差分画像を出している。
- リポジトリの設定（Settings › Actions › General › Workflow permissions）で、「Allow GitHub Actions to create and approve pull requests」がオンである必要がある。オフだと、ブランチの push までは進み、プルリクエストの作成で失敗する（失敗の注釈で、この設定を案内する）。
- GitHub Actions が作ったプルリクエストでは、ほかのワークフロー（CI）が自動では動かない（GitHub の仕様）。CIの結果が要るときは、プルリクエストを閉じて開き直す。機能ブランチから起動して、そのブランチ向けのプルリクエストをマージすれば、元のプルリクエストのCIが動く。

### 5.1 ワークフローの約束

ワークフロー（`.github/workflows/*.yml`）は、次を守る。検査は `scripts/workflow-rules.ts`、試験は `scripts/workflow-rules.test.ts`（違反する見本と守る見本、実際のワークフローへの適用）。`pnpm test:scripts` で動く。

| ID | 約束 | 理由 |
|---|---|---|
| W-01 | `runs-on` に、版つきの名前を書く（`ubuntu-24.04` など）。`-latest` を使わない | 実行環境が知らないうちに変わると、結果と基準画像（テスト計画書§5.2）が変わる |
| W-02 | `uses` は、完全な40桁のコミットSHAで固定し、同じ行のコメントに版（`# v7.0.1`）を書く。ローカルのアクション（`./`）は除く | タグの付け替えで、知らないコードが動くのを防ぐ。§6.1 の「完全に固定する」と同じ方針 |
| W-03 | 最上位の `permissions` を書き、`contents: read` だけにする。書き込みが要るジョブは、そのジョブの `permissions` に必要なものだけを書く | 権限を最小にする |
| W-04 | `pull_request_target` を使わない | フォークからのPRのコードが、書き込み権限つきで動くのを防ぐ |
| W-05 | `pnpm <名前>` で呼ぶスクリプトは、`package.json` の `scripts` にある。例外は `pnpm install` と `pnpm exec` | まだ無いスクリプトを呼ぶと、CIが常に落ちる。スクリプトができたタスクで足す |
| W-06 | すべてのジョブに `timeout-minutes` を書く | 止まったジョブが長時間居座るのを防ぐ |
| W-07 | Node.js の版は `.node-version`（`node-version-file`）、pnpm の版は `packageManager` から読む。ワークフローに版を直書きしない（`node-version`、`pnpm/action-setup` の `version` を使わない） | 版の置き場所を §6.1 の1か所にする |
| W-08 | macOS の `runs-on` は、Apple Silicon の標準ランナー（`macos-<主版>`、14以上。`macos-26` など）。`-intel`・`-large`・`-xlarge` を使わない | 基準画像と描画は Apple Silicon の環境でそろえる（テスト計画書§9.2）。`-intel`・`-large` は Intel、`-xlarge` は有料の大きなランナー |

アクションを新しい版へ上げるときは、依存と同じく（§6.2）、1回に1つ、専用のプルリクエストで行う。

## 6. 版の管理

### 6.1 固定する場所

| 対象 | 場所 |
|---|---|
| Node.js | `.node-version` |
| pnpm | `package.json` の `packageManager` |
| 依存（Electron、Playwright、electron-vite、electron-builder など） | `package.json` で範囲指定なし（`^` や `~` を付けない）＋ `pnpm-lock.yaml` |
| foliate-js | サブモジュールのコミット |
| EPUBCheck | `scripts/epubcheck.ts` の `EPUBCHECK_VERSION` と `EPUBCHECK_SHA256` |
| Java（CI） | ワークフローの `distribution`（temurin）と `java-version`（21） |
| CIの実行環境 | ワークフローの `runs-on` に版つきの名前を書く（`latest` を使わない。W-01） |
| GitHub Actions のアクション | コミットの完全なSHAで固定し、版をコメントに書く（W-02） |

### 6.2 依存を上げる手順

pnpm 12 は、公開から日の浅い版の導入を止める（サプライチェーン対策の既定の設定）。最新の版が新しすぎて止まったときは、pnpm が `pnpm-workspace.yaml` の `minimumReleaseAgeExclude` に、その版（完全な版の指定）を書く。書かれた版は、公開元と版を確かめたうえで、プルリクエストの説明に記録する（M0-02：electron 45.6.2、vite 8.4.2）。

**基本の方針（利用者の決定）：** 設計書に版が書いてあっても、最新の安定版を使えるなら最新を採用し、同じプルリクエストで設計書を更新する。互換性（ほかの依存の対応範囲など）で最新にできないときだけ、理由を設計書に書いて1つ前に留める。

以下は、すでに入っている依存を上げるときの手順。

1. 1回に1つの依存だけを上げる。専用のブランチとプルリクエストを使う。
2. 変更履歴（リリースノート）で、破壊的な変更を確かめる。
3. 全試験（`pnpm test:all`）を通す。画像比較の差分が出たら、差分が依存の変更によるものかを確かめてから基準画像を更新する。
4. 本書の版の表（基本設計§3.3.1）を更新する。

Electronは、サポートされる最新3系列から外れる前に上げる。Electronのメジャー版を上げるときは、Playwrightの `_electron` の対応も確かめる。

### 6.3 foliate-js を更新する手順

1. パッチを当てた状態のサブモジュールは、変更が残っていて、別のコミットへ動かせない。先に、当てたパッチを捨てる。`git -C vendor/foliate-js checkout -- .`（パッチが新しいファイルを足していたときは、`git -C vendor/foliate-js clean -fd` も。未追跡のファイルが消える）。`vendor/foliate-js` には、パッチ以外の変更があってはならない（`CLAUDE.md` の規則5）。
2. `vendor/foliate-js` で上流の新しいコミットを取得し、サブモジュールの指すコミットを変える。
3. `pnpm patches:apply` で、`patches/foliate-js/` のパッチがすべて当たるか確かめる。当たらないパッチは、名前を示して失敗する。作り直す（詳細設計§3.3）。
4. エンジン契約試験（CFIの往復、注釈の位置、検索の範囲、縦書きの配置、スクリプトの遮断。SP-00 の試験 `tests/engine/sp00-foliate-api.spec.ts` を含む）と画像比較を全件通す。
5. SP-00 の試験が通らなければ、foliate-js のAPIが変わった印。`docs/spikes/SP-00.md`（特に「ReaderEngine と foliate-js の対応」）を更新し、アダプタを直す。
6. 新しいSHAを、プルリクエストの説明、基本設計§3.3.1、`docs/spikes/SP-00.md`（foliate-js の行と「固定したコミット」の節）に記録する。3つとサブモジュールの指すコミットの一致は、`pnpm test:scripts` が確かめる。

### 6.4 EPUBCheck を更新する手順

1. 公式のリリース（w3c/epubcheck の Releases）で、新しい版と、配布物 `epubcheck-<版>.zip` を確かめる。
2. 配布物のSHA-256を、公式のリリースページに出ている値と、別の配布元（Homebrew の formula など）の値で、突き合わせる。取得して自分で計算しただけでは、その配布物が正しいかは確かめられない。
3. `scripts/epubcheck.ts` の `EPUBCHECK_VERSION` と `EPUBCHECK_SHA256` を更新し、本書の版の記述を直す。
4. `pnpm fixtures` で、正常本がエラー0件、壊した本がエラー報告になることを確かめる。新しい版が新しいエラーを出したら、生成する本を直す。
5. 依存と同じく（§6.2）、1回に1つ、専用のプルリクエストで行う。

## 7. 困ったとき

| 症状 | 原因と対処 |
|---|---|
| `pnpm install` がビルドスクリプトの未許可で失敗する | `pnpm-workspace.yaml` の `allowBuilds` に追加するか拒否するかを決める。理由を書いて追加する |
| `vendor/foliate-js` が空 | `git submodule update --init --recursive`（パッチがあるときは、`pnpm dev`・`pnpm build`・`pnpm build:e2e` もこれを案内して止まる） |
| `pnpm dev`・`pnpm build`・`pnpm build:e2e` が「パッチ … が、vendor/foliate-js に当たりません」で止まる | foliate-js のコミットを上げたか、パッチを変えたか確かめる。名前を示されたパッチを作り直す（§6.3）。手前のパッチは当て済みなので、直して動かし直せば、続きから進む |
| `pnpm dev`・`pnpm build`・`pnpm build:e2e` が「vendor/foliate-js の状態が、…どの段階とも一致しません」で止まる | `vendor/foliate-js` に、パッチ以外の変更が残っているか、当てたあとでパッチを変えたか、手前のパッチが当たっていないのにあとのパッチだけが当たっている。示されたファイルを `git -C vendor/foliate-js diff` で確かめ、捨ててよければ `git -C vendor/foliate-js checkout -- .`（パッチが新しいファイルを足していたときは、`git -C vendor/foliate-js clean -fd` も。未追跡のファイルが消える）で捨てて、動かし直す。何も当てずに止まるので、手の変更は消えていない |
| `pnpm dev`・`pnpm build`・`pnpm build:e2e` が「パッチに不備があります」で止まる | 示された名前と記録（`理由:`、`試験:`）を直す。書き方は詳細設計§3.3。何も当てていないので、直して動かし直す |
| `pnpm fixtures` が「SHA-256が合いません」で止まる | 取得した配布物が、`scripts/epubcheck.ts` に固定した値と違う。通信の途中で壊れたことがあるので、もう一度動かす。続けて同じなら、配布物が差し替わった可能性があるので、使わずに、公式のリリースページの値と照らす（§6.4）。何も展開せずに止まる |
| `pnpm fixtures` が「java が見つかりません」で止まる | Java 21 を入れ、`java -version` で確かめる（§1）。生成した本は残っている |
| Playwrightの `_electron.launch` がタイムアウトする | パッケージ済みのアプリを起動していないか確かめる（ヒューズで起動できない）。試験用ビルド（`out-e2e/main/index.js`）を起動する |
| 実Electronの試験が「試験用ビルドがありません」と言って落ちる | `pnpm build:e2e` を先に動かす（`pnpm build` の出力 `out/` には、試験用の仕掛けが入らないので、試験は使わない） |
| 試験用ビルドが「READER_TEST_USER_DATA」と言って、終了コード 64 で終了する | 試験用ビルドを、試験の補助（`launchReaderApp()`）を通さずに起動した。手で動かすときは、`READER_TEST_USER_DATA=<絶対パスの空のフォルダ>` を付ける（詳細設計§7.1） |
| 画像比較が手元では通り、CIで落ちる（またはその逆） | 基準画像はCIの環境で作る決まり（テスト計画書§5.2）。手元で作った基準画像をコミットしていないか確かめる |
| CIでだけ `scripts/lint.test.ts` の「待たない Promise」の試験が落ちる | typescript-eslint は `CI=true` のとき、型情報を最初の内容のまま使い回す。試験の冒頭で `TSESTREE_SINGLE_RUN=false` にしてあるか確かめる。手元の再現は `CI=true pnpm test:scripts` |
| `.app` が起動しない | `codesign --verify --deep --strict <アプリ>.app` で署名を確かめる。ヒューズを書き換えた後に署名し直しているか確かめる |
| 開発中に製品のデータが変わった | `pnpm dev` が製品と同じデータフォルダを使っていないか確かめる（§3.1） |
| 起動時に「新しい版のアプリで作られています」と出る | 古い版のアプリで新しいデータを開いた。データは変更されていない。新しい版のアプリを使う |

## 参考資料

- [R1] electron-vite：https://electron-vite.org/guide/
- [R2] electron-builder（macOSの署名）：https://www.electron.build/docs/features/code-signing/code-signing-mac
- [R3] electron-builder（ヒューズ）：https://www.electron.build/docs/tutorials/adding-electron-fuses/
- [R4] Electron Fuses：https://www.electronjs.org/docs/latest/tutorial/fuses
- [R5] Electron Releases：https://releases.electronjs.org/
- [R6] pnpm approve-builds：https://pnpm.io/cli/approve-builds
- [R7] Node.js Releases：https://nodejs.org/en/about/previous-releases
- [R8] Playwright Electron：https://playwright.dev/docs/api/class-electron
- [R9] EPUBCheck：https://github.com/w3c/epubcheck
