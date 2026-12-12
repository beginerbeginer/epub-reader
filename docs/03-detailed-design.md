# EPUBリーダー 詳細設計書

| 項目 | 内容 |
|---|---|
| 版 | 0.1 |
| 作成日 | 2026-12-05 |
| 入力 | 要件定義書 v0.4、基本設計書 v0.3 |
| 次工程 | UI設計書、テスト計画書、技術スパイク、実装 |

凡例：【推測】は作成者の判断、【要確認】は実機・固定版で確かめる事項（主に技術スパイクで確定する）。本書は実装コードを含まない。型とシグネチャだけを示す。名前・パスは、実装で変える場合は本書を先に直す。

---

## 1. この資料の読み方

- 実装者（Claude Code）は、本書の型・名前・ファイル配置をそのまま使う。
- 本書に書いていない振る舞いは、要件定義書・基本設計書に従う。それでも決まらない場合は、実装前に質問する（推測で埋めない）。
- 「決める値」（上限値など）は §13 の定数表に集める。コードに数値を直接書かない。

## 2. リポジトリ構成

```text
epub-reader/
├─ CLAUDE.md
├─ AGENTS.md                    Codex 向けの入口。CLAUDE.md への案内と、禁止事項だけ（Codex連携ハーネス設計書§5）
├─ README.md                    入口。環境構築、起動、本を読むまでの流れ。手順と package.json・.node-version の食い違いは scripts/readme.test.ts が見つける（環境構築・ビルド手順書§2）
├─ CHANGELOG.md                 変更履歴（Keep a Changelog。リリース管理設計書§4）。見出しの形は pnpm check:version が検査する
├─ package.json                 packageManager で pnpm を固定
├─ pnpm-workspace.yaml          allowBuilds（ビルドスクリプトの許可）
├─ .node-version
├─ electron.vite.config.ts
├─ vite.web.config.ts           pnpm dev:web（rendererだけをブラウザで起動）。UI試験・画像比較・エンジン契約も使う
├─ electron-builder.yml
├─ tsconfig.json                全体の基本設定（strict）
├─ tsconfig.node.json           main・preload・scripts 用
├─ tsconfig.web.json            renderer 用
├─ eslint.config.js             依存の向きの規則を含む（§3）
├─ playwright.config.ts         UI試験・画像比較・エンジン契約・E2Eのプロジェクト定義
├─ vitest.config.ts             単体・main単体
├─ .claude/
│  └─ settings.json             Claude Code の共通の設定（保存のたびの検査のフック、禁止・確認の規則）。個人用の settings.local.json は Git に入れない。環境構築・ビルド手順書§3.3
├─ .github/
│  ├─ PULL_REQUEST_TEMPLATE.md  PRの説明の欄（リリース管理書§5.1）。画面から作るPRに入る
│  └─ workflows/                CI（ci.yml）、基準画像の更新（update-snapshots.yml）、ラベルの検査（labels.yml）。約束は環境構築・ビルド手順書§5.1
├─ vendor/
│  └─ foliate-js/               Gitサブモジュール（直接編集しない）
├─ patches/
│  └─ foliate-js/               foliate-jsへの変更が必要な場合のパッチ（§3.3）
├─ src/
│  ├─ shared/                   main と renderer の両方が使う型・定数・検証スキーマ
│  │  ├─ ipc/                   IPCの経路名（channels.ts）・入出力の型（contract.ts）・入力の検証（input.ts）・窓口の型（reader-api.ts）（§6）
│  │  ├─ types/                 ドメインの型と、その形の検証（§4）
│  │  ├─ constants.ts           §13 の定数
│  │  ├─ result.ts              Result型（§5.1）
│  │  └─ validation.ts          検証の共通の部品（isRecord・fieldOf・parseFields など。§4.1、§6.4）
│  ├─ main/                     Electronのmainプロセス
│  │  ├─ index.ts               起動処理（§7.1）
│  │  ├─ security/              CSP、通信遮断、権限、遷移・新規窓、外部リンクのURL検査、開発サーバーのオリジン（§7.2）
│  │  ├─ protocol/              カスタムプロトコル：スキームの登録、パスの解決、ハンドラ（§7.3）
│  │  ├─ ipc/                   IPCの受け口：送信元の検査（sender.ts）・token の登録簿（token-registry.ts）・経路の登録（register.ts）（§6.5）、蔵書・取り込みの経路の処理（library-handlers.ts・import-handlers.ts。§6.5「取り込みと蔵書の経路の処理」）、読書データの経路の処理（userdata-handlers.ts。§6.5「読書データの経路の処理」）
│  │  ├─ storage/               データフォルダ、原子的書き込み、世代（§8）。起動時に開いた結果を持つ部品（data-folder-holder.ts。§7.1）、開いたあとの書き手の束（data-session.ts。§6.5）、本ごとの読書データの書き手（userdata-store.ts。§8.4）
│  │  ├─ import/                取り込み：ZIPの読み出し（zip-source.ts・epub-zip.ts・limited-writer.ts。§9.5）、判定表（§9）、作業領域へのコピー（copy-hash.ts。§9.4.1）、登録（register.ts。§9.4.2）、取り込みの流れ（import-books.ts。§9.4.3）、書誌の整え方・表紙の取り出し（book-info.ts・href.ts・cover.ts。§9.8）
│  │  ├─ backup/                ZIPの書き出し・復元（§8.6）
│  │  ├─ lifecycle/             単一インスタンス、終了時の保存待ち（§7.4）
│  │  └─ test-hooks/            試験用ビルドだけで有効な仕掛け（データフォルダの切り替え、強制終了の地点、IPC の処理の差し替え。§7.1。書き込み失敗の注入は、テスト計画書§7）
│  ├─ preload/
│  │  ├─ index.ts               `window.readerApi` を公開する（contextBridge。Electron とつなぐ部分だけ。§6.3）
│  │  └─ reader-api.ts          窓口の中身 `createReaderApi(deps)`（Electron を import しない。§6.3）
│  └─ renderer/
│     ├─ index.html
│     ├─ main.tsx
│     ├─ domain/                ドメインの規則（純粋関数）
│     │  ├─ search/             正規化・照合・位置対応（§10）
│     │  ├─ ordering.ts         並び順（蔵書、注釈）。蔵書は §11.7
│     │  ├─ book-label.ts       蔵書のカードの文字（著者の行、代替表紙の文字。§11.7）
│     │  ├─ grid-navigation.ts  カードの並びでの、矢印キーによる選択の移動（§11.8）
│     │  ├─ markdown.ts         Markdown整形（§12）
│     │  └─ validation.ts
│     ├─ application/           ユースケース（§11）
│     │  ├─ ports/              StoragePort, FilePort, ShellPort, ReaderEngine（§5）
│     │  └─ services/
│     ├─ adapters/
│     │  ├─ electron/           ポートのElectron実装（preloadの窓口を呼ぶ。electron-ports.ts。§11.1）
│     │  ├─ memory/             UI試験用のメモリ実装
│     │  ├─ foliate/            ReaderEngineのfoliate-js実装
│     │  └─ fake-engine/        単体試験用の偽エンジン
│     ├─ state/                 Zustandのストア（§11.3）
│     ├─ ui/                    Reactのコンポーネント（UI設計書の部品一覧に対応）
│     └─ styles/                テーマのCSS変数（UI設計書）
├─ tests/
│  ├─ unit/                     Vitest（renderer の domain・application。Node に依存しない main の判定の PT も置く。この層の型検査は Node の型を持たない）
│  ├─ main/                     Vitest（Node環境、main と preload のモジュール。両方とも、型検査は tsconfig.node.json）
│  ├─ ui/                       Playwright（Vite開発サーバー＋メモリ保存）
│  ├─ engine/                   Playwright（foliate-jsアダプタの契約試験。SP-00 の試験もここ。support/ に、試験が使う型の定義など）
│  ├─ e2e/                      Playwright _electron（パッケージ前の試験用ビルド。support/ に、起動とダイアログ・外部ブラウザの置き換えの補助。§15）
│  ├─ package/                  配布物の検査（署名、ヒューズ）
│  ├─ fixtures/
│  │  ├─ build/                 合成EPUBを作る部品（zip.ts、png.ts、epub.ts、xhtml.ts、試験用フォントと難読化の font.ts）、本ごとの生成（f03.ts、f04.ts〜f06.ts、f09.ts、f10.ts など）、本の間で共通の部品（book-parts.ts）、検査の対照にする壊した本（controls.ts）、生成の入り口（main.ts）と、Playwright の試験の前に生成する global-setup.ts、それらの試験（*.test.ts。global-setup.ts は scripts/playwright-config.test.ts）、試験の中でだけ使う独立した読み手（readers.ts、xhtml-readers.ts、font-readers.ts）
│  │  ├─ generated/             生成物（Gitに入れない。CIで毎回生成。Playwright の試験は、前に global-setup.ts が書き直す）
│  │  └─ samples/               IDPFサンプル（配布物のまま。README.md に、出典・権利・SHA-256 を記録。docs/05 §3.7）
│  └─ local-only/               手持ちの本を使う任意試験（CIで実行しない）
├─ scripts/                     開発用スクリプトと、その試験（*.test.ts）。依存の向き・ワークフローの約束の検査、基準画像のPR作成（snapshots-pr.ts）、ラベルの検査（check-labels.ts）、タグの作成（make-tag.ts）、編集したファイルの検査（check-edited-file.ts。Claude Code のフックから動く）、foliate-js のパッチの適用（apply-foliate-patches.ts）、EPUBCheck の取得と実行（epubcheck.ts）、トレーサビリティ検査と、試験の見つけ方・試験のタグ・試験のない AC の検査（check-traceability.ts、discover-tests.ts、check-test-tags.ts）、版の検査（check-version.ts。package.json・CHANGELOG.md・タグ名の食い違い）、IDPFサンプルの記録の検査（check-samples.ts。置いた EPUB と README.md の記録の食い違い）、PRテンプレートと設計書の食い違いの検査（pr-template.test.ts）、AGENTS.md と設計書の食い違いの検査（agents-md.test.ts）、README.md と package.json・.node-version の食い違いの検査（readme.test.ts）など
└─ docs/                        設計書一式
```

## 3. 依存の向き

### 3.1 規則

```mermaid
flowchart LR
    ui["renderer/ui"] --> state["renderer/state"]
    ui --> application["renderer/application"]
    state --> application
    application --> domain["renderer/domain"]
    application --> ports["application/ports"]
    adapters["renderer/adapters"] --> ports
    adapters --> domain
    domain --> shared["shared"]
    ports --> shared
    main["main"] --> shared
    preload["preload"] --> shared
```

| 規則 | 内容 |
|---|---|
| D-01 | `domain` は `shared` 以外を import しない。DOM・Electron・foliate-js を使わない |
| D-02 | `application` は `domain`・`ports`・`shared` だけを import する |
| D-03 | `ui` と `state` は `adapters` を直接 import しない。アダプタは起動時に組み立てて注入する（§11.1） |
| D-04 | `vendor/foliate-js` を import してよいのは `adapters/foliate` だけ |
| D-05 | `main` は `renderer` を import しない。両者の共有物は `shared` に置く |
| D-06 | `shared` はNode.jsとDOMのどちらにも依存しない |

### 3.2 規則の強制

D-01〜D-06 は、自前のESLint規則 `epub-reader/layer-imports`（import の行き先の層を検査）と、標準の `no-restricted-globals`（DOM・Node.js の全域変数の禁止）で検査し、違反は `pnpm lint` とCIで失敗にする（M0-03b で確定）。規則は `scripts/dependency-rules.ts`、試験は `scripts/dependency-rules.test.ts`（違反する見本と守る見本、抜け道の再現、設定への組み込みの確認）。

| 項目 | 内容 |
|---|---|
| 行き先の決め方 | import の指定文字列を、import 元のファイルからの相対パスとして解決し、リポジトリのルートからのパスで層（`shared`、`domain`、`application`、`adapters`、`adapters/foliate`、`state`、`ui`、それ以外の `renderer`、`main`、`preload`、`vendor`）を決める。外部パッケージは、Node.js の組み込み、`electron`、`react`・`react-dom`、`foliate-js`（`vendor` と同じ扱い）、その他に分ける |
| 許可リストと禁止リスト | `domain` と `application` は許可リスト（自層と、`domain` は `shared`、`application` は `domain`・`shared` だけ。ports は `application` の中）。許可リストにない場所は、新しいディレクトリやエントリーポイント（`src/renderer/main.tsx`）、`styles` を含めて、既定で禁止になる。`src` の未知のディレクトリ（層が決まっていない場所）も許可リストで、`shared` と外部パッケージだけを import できる。ここを経由すると、禁止している依存を1つ挟んで回避できてしまうため。新しいディレクトリを作るときは、この表と `scripts/dependency-rules.ts` に層を足す。それ以外の層は禁止リスト（決めた層だけを禁止） |
| 対象のファイル | `.ts`・`.tsx`・`.mts`・`.cts` と `.js`・`.jsx`・`.mjs`・`.cjs`。拡張子を変えるだけで規則を回避できないようにする。`src` に JavaScript を置く予定はないが、置かれたときに検査の外になるほうが危険なため |
| 検査する書き方 | `import`、`import type`、`export ... from`、`export * from`、動的 `import('...')`、型の import 式（`typeof import('...')`、`import('...').Type`）、`import x = require('...')`、`require('...')`。1か所のハンドラーで集める |
| 検査できない書き方は禁止 | 指定が文字列リテラルでない `import(name)`・`require(name)`・テンプレートリテラルと、`import.meta.glob` は、行き先を検査できないので `src/**` で禁止する |
| 取りこぼしの防止 | どのゾーンにも当たらない場所でも、`src/**` には上の未知のディレクトリの規則（D-04 を含む）、`src/renderer/**` には D-04・D-05 を効かせる。広いゾーンを先に、狭いゾーンを後に置き、後のゾーンが優先される。ESLint は同じファイルに複数のブロックが当たると規則の設定を合成せず置き換えるため、各ゾーンが必要な検査をすべて持つ |
| 採らなかった方式 | (1) 標準の `no-restricted-imports` の gitignore 形式の指定。文字列の見た目で判定するので、相対パスの深さが分からず許可リストを書けない。`import()` や型の import 式は別の仕組みが要り、書き方が増えるたびに抜け道が見つかった。(2) `eslint-plugin-boundaries` 7.4.5。型情報なしの仮ファイルと実ファイルの両方で試したが、違反を検出できず、動きを読み切れなかった。再挑戦するなら、設定の書き方（`boundaries/dependencies` の方針）を公式の資料で確かめてから。(3) `eslint-plugin-import` 系の `no-restricted-paths`。パスの解決のためにリゾルバーなどの依存が増える。必要な解決は `path.resolve` だけなので、自前の規則にした。(4) TypeScript のモジュール解決で行き先を決める方式。型情報つきの検査になり遅い |
| 表にない検査 | 図にあって表にない辺のうち、プロセスをまたぐもの（renderer→main・preload、preload→main・renderer、main→preload、shared→main・preload・renderer）を禁止にした。層の内側の辺（ui→domain など）は禁止にしていない |
| DOM・Node.js の全域変数 | `domain`・`application`・`shared` で、DOM にだけある全域変数（`window`、`document`、`DOMParser`、`MutationObserver` など）と Node.js にだけある全域変数（`process`、`Buffer`、`require` など）の使用を禁止する（D-01、D-06。application は D-02 の趣旨から）。一覧は、手で並べず `globals` パッケージの `browser` と `node` の差から作る（手で並べた一覧は `DOMParser` を取りこぼした）。ブラウザーと Node.js の両方にあるもの（`URL`、`TextEncoder`、`structuredClone`、`console`、`setTimeout` など）は禁止しない。`globalThis`・`self`・`global` を経由すると、名前を書かずに同じものを取り出せてしまうため、これらの使用自体も禁止する |
| 限界 | パス別名（alias）と、ファイルの実在の確認（`index.ts` の補完、拡張子の補完）は扱わない。別名を導入するときは、規則と試験を見直す。三スラッシュ指令（`/// <reference path>`）と、`eval`・`new Function` による読み込みは検査しない。型のレベルでの強制（DOMもNode.jsも型に無い tsconfig で `shared`・`domain`・`application` を検査する）は、未実施の強化案 |

### 3.3 foliate-js の扱い

- `vendor/foliate-js` はGitサブモジュールで、固定したコミットを指す。サブモジュール内のファイルを直接編集しない。
- 変更が必要な場合は、`patches/foliate-js/` にパッチを置く。パッチ1つにつき、理由と対応する試験を記録する。`scripts/apply-foliate-patches.ts`（`pnpm patches:apply`）が、`pnpm dev`・`pnpm dev:web`・`pnpm build`・`pnpm build:e2e` の前に、パッチを `vendor/foliate-js` へ当てる。パッチが無い間は、何もせず、何も出力しない。
- アダプタは、foliate-js の公開している要素とメソッドだけを使う。内部の変数・非公開の関数に触れない。

#### パッチの決まりと、適用スクリプトの振る舞い

| 項目 | 決まり |
|---|---|
| 名前 | `NNNN-<名前>.patch`。NNNN は4桁の番号で、当てる順になる（重複させない）。`<名前>` は半角の小文字・数字・ハイフン。例：`0001-vertical-scroll.patch` |
| 作り方 | `vendor/foliate-js` で変更し、`git -C vendor/foliate-js diff` の出力を、パッチのファイルにする。あとのパッチは、前のパッチを当てた結果が土台になる。パッチにしたら、`vendor/foliate-js` の変更は捨てる（変更を持つのはパッチだけ。環境構築・ビルド手順書§6.3） |
| 記録 | パッチの先頭（最初の `diff ` の行より前）に、`理由:`（なぜ foliate-js を変える必要があるか）と `試験:`（このパッチを守る試験のファイル。リポジトリのルートからのパス。複数の行でもよい）を書く。コロンは全角でもよい。記録の前に、自由な説明を書いてよい |
| 検査 | 名前の形、番号の重複、記録の不備（理由・試験が無い、試験のファイルが無い、リポジトリの外を指す）を、何も当てる前に調べ、不備をすべてまとめて示して失敗する。試験の中身は見ない（ファイルがあることだけ） |
| 適用 | 名前の順に当てる。`git apply` を使い、1つのパッチは、すべて当たるか、何も変わらないか、のどちらかになる。`--reject` と `--3way` は使わない（`.rej` や衝突の印を残さない）。当て済みのパッチは飛ばす（次の行）ので、何度動かしても同じ結果になる |
| 当て済みの見分け | 固定したコミットに、パッチを先頭から順に、使い捨ての索引（`GIT_INDEX_FILE` で指す別のファイル）の上だけで当てて、各段階（パッチを k 個当てた状態）の、パッチが触るファイルの中身と実行権限を作る。それを作業ツリーと比べ、一致する一番先の段階までを、当て済みとして飛ばす（中身は、`git hash-object` と同じ形のハッシュで比べる。実行権限は、git と同じく、所有者の実行ビットだけを見る。git が記録するのはファイルとリンクだけなので、パスにフォルダがあるときは、そのパスにファイルが無いのと同じに数える。ファイルとフォルダを入れ替えるパッチも、そのまま動く）。作業ツリーにも、サブモジュールの索引にも触れない。逆向きに当たるか（`git apply --check --reverse`）では見分けない。あとのパッチが同じ行を変えていると、手前のパッチが当て済みと分からず、2回目の実行が止まる。実行権限だけを変えるパッチは、当てる前でも、git が警告を出すだけで「逆向きに当たる」ので、当て済みに見えてしまう |
| どの段階とも一致しない | パッチ以外の変更が残っているか、当てたあとでパッチを変えたか、手前のパッチが当たっていないのにあとのパッチだけが当たっているとき。何も当てずに失敗し、違うファイルと、一番近い段階と、確かめる方法（`git -C vendor/foliate-js diff`）と、捨てる方法（`git -C vendor/foliate-js checkout -- .`。パッチが新しいファイルを足していたときは、`git -C vendor/foliate-js clean -fd` も）を示す。手の変更は消さない。パッチが触らないファイルと、未追跡のファイルは見ない |
| 当たらないとき | そのパッチの名前と git の説明を示して失敗する。手前のパッチは当て済みのまま、あとのパッチには触れない。何も元に戻さず、何も消さない。foliate-js のコミットを上げたあとなら、パッチを作り直す（環境構築・ビルド手順書§6.3） |
| サブモジュールが空 | パッチがあるのに `vendor/foliate-js` が取得されていない（中に `.git` が無い）ときは、`git submodule update --init --recursive` を案内して失敗する。取得していないサブモジュールの空のフォルダは親のリポジトリの中にあり、そこで `git apply` を動かすと親のファイルに当たりかねないため。パッチが無ければ、空でも何もしない |
| git の設定 | `apply.whitespace` の設定（`fix` は、当てるときに行末の空白を削る）に左右されないよう、`--whitespace=nowarn` を付ける（段階を作るときも、本当に当てるときも）。改行の変換（`.gitattributes` の `eol`、`core.autocrlf`）は、`git hash-object` が戻した形で比べるので、設定があっても、checkout の直後から一致する |
| 「変更あり」の表示 | パッチを当てると、親のリポジトリの `git status` で `vendor/foliate-js` が「変更あり（modified content）」と出る。これは正常で、親に記録されるのは、サブモジュールの指すコミットだけ。`.gitmodules` の `ignore = dirty` で隠すことはしない（パッチ以外の直接編集に気づけなくなる） |

#### 適用しているパッチ

| 番号と名前 | 理由 | 試験 |
|---|---|---|
| `0001-late-callbacks` | paginator が、本を閉じたあと（`destroy()` が `#view` を `null` にする）や、本文がまだ無い文書（章の読み込み中）に対して、遅れて動く処理で、空の参照を読んで例外を出す。(1) スクロールの間引き（250 ms）のあとの `#afterScroll` が、`#view.document` を読む。(2) `setStyles()` が次のフレームに回す背景の更新が、`getBackground(#view.document)` を呼ぶ。(3) 同じ関数の `fonts.ready` の続きが、`#view.expand()` を呼ぶ。macOS の CI で、エンジン契約試験が不安定になった原因（#118）。本を閉じる操作は、実際の利用でも、スクロールの直後に起こりうる | `tests/engine/patch-0001-late-callbacks.spec.ts` |

- 直し方：遅れて動く処理の入り口で、閉じたあと（`#view` が `null`）か、文書に `body` が無いときは、何もせずに抜ける。
- あえてやらなかったこと：(a) `try/catch` で例外を握りつぶすこと（本物の不具合まで隠れる）。(b) 試験の側で、この例外を許すこと（原因が残り、本番の画面でも出る）。(c) 観測していない遅れた処理（`View` の `fonts.ready` など）への、先回りの守り。(d) 章の読み込みと画面の大きさの通知が重なる例外（SP-00 ⑤。§16）の修正。原因の場所が別で、直すかどうかが未決定。
- 外す条件：foliate-js のコミットを上げて、上流が同じ守りを入れたとき。パッチを外し、試験は、素の振る舞いの確認に直す（環境構築・ビルド手順書§6.3）。

## 4. ドメインの型

場所：`src/shared/types/`。日時はすべて ISO 8601 の文字列（タイムゾーン付き）。

ファイルは、`ids.ts`（§4.1）、`book.ts`（§4.2）、`user-data.ts`（§4.3）、`settings.ts`（§4.4）、`errors.ts`（§5.1 の `AppError` など）、`import.ts`（§5.3 と §9.1 の、取り込みと保存先の型）。main と renderer の両方が使う型は、すべてここに置く。`Result` と、それを作る `ok`・`err` は `src/shared/result.ts`（§5.1）。

### 4.1 識別子

```ts
/** EPUBファイル内容のSHA-256（小文字の16進64文字） */
type BookId = string & { readonly __brand: 'BookId' };

/** 注釈・しおりの識別子（UUID v4） */
type AnnotationId = string & { readonly __brand: 'AnnotationId' };
type BookmarkId = string & { readonly __brand: 'BookmarkId' };

/** バックアップ世代の識別子（作成日時＋乱数。ファイル名に使える文字だけ） */
type GenerationId = string & { readonly __brand: 'GenerationId' };

/** EPUB CFI（`epubcfi(...)` を含む完全な文字列） */
type Cfi = string & { readonly __brand: 'Cfi' };

type IsoDateTime = string & { readonly __brand: 'IsoDateTime' };

declare function parseBookId(value: unknown): Result<BookId, ValidationError>;
declare function parseCfi(value: unknown): Result<Cfi, ValidationError>;
declare function parseGenerationId(value: unknown): Result<GenerationId, ValidationError>;
declare function parseIsoDateTime(value: unknown): Result<IsoDateTime, ValidationError>;
declare function parseBookmarkId(value: unknown): Result<BookmarkId, ValidationError>;
declare function parseAnnotationId(value: unknown): Result<AnnotationId, ValidationError>;
```

`BookId` の検証は正規表現 `^[0-9a-f]{64}$`（`BOOK_ID_PATTERN`。§13）。mainは、パスを組み立てる前に必ずこの検証を通す。

`Cfi` の検証（`parseCfi`）は、構文の入り口だけを見る。次の4つをすべて満たすときに通す：①文字列である。②長さが `CFI_MAX_LENGTH`（§13。UTF-16 の単位）以下。③`epubcfi(/` で始まり、`)` で終わる。④制御文字（Unicode の一般カテゴリ Cc）を含まない。CFI の段の数、角括弧の対応、章が存在するかは調べない。位置が解けるかは、エンジンが決める（§5.4）。

`GenerationId` の検証（`parseGenerationId`。M2-03a）は、正規表現 `GENERATION_ID_PATTERN`（§13）で見る。形は `<作成日時（UTC）>-<乱数>`：`yyyyMMddTHHmmssZ`（数字8桁、`T`、数字6桁、`Z`）、`-`、小文字の16進8桁（例：`20261211T093000Z-3fa9c2d1`）。ファイル名・フォルダ名にそのまま使え、`.`・`/`・空白を含まない。mainは、世代のフォルダのパスを組み立てる前に、必ずこの検証を通す（`active.json` の中身は、信頼できない入力）。

`IsoDateTime` の検証（`parseIsoDateTime`。M2-03a）は、次の2つを満たすときに通す：①`yyyy-MM-ddTHH:mm:ss`、小数の秒（あれば）、`Z` または `±hh:mm` の形である（タイムゾーンが必須）。②`Date.parse` が数値を返す（13月・25時などを断る）。存在しない日（2月30日など）は、`Date.parse` が翌月の日として受けるので、断らない（【決定（M2-03a）：日付の暦の検査は、保存ファイルの破損を見つける目的に、釣り合わない】）。

`BookmarkId`・`AnnotationId` の検証（`parseBookmarkId`・`parseAnnotationId`。M2-05a）は、正規表現 `UUID_V4_PATTERN`（§13）で見る：小文字の16進、バージョン 4、バリアントが 8・9・a・b の UUID（`crypto.randomUUID()` が作る形）。IPC の削除の入力（`userdata:deleteBookmark`・`userdata:deleteHighlight`）と、保存する注釈の `id` に使う。

どの関数も、信頼できない入力を受けるので、引数は `unknown` とする。文字列でない値（数値、`null`、配列、`toString` を持つオブジェクト）は、文字列に直さずに、不正とする。通った値は、そのまま（正規化も、切り詰めもせずに）返す。失敗は `ValidationError`（§5.1）で、`detail` には、何が不正かの種類だけを書き、入力の値は入れない（長い入力や、書名・本文の一部を、ログに残さないため）。

### 4.2 書籍

```ts
type PageProgressionDirection = 'ltr' | 'rtl' | 'default';

interface Book {
  id: BookId;
  title: string;
  authors: string[];                 // 0件可。表示時に「著者不明」
  language: string | null;           // BCP 47。取得できなければ null
  pageProgressionDirection: PageProgressionDirection;
  coverPath: string | null;          // 世代フォルダからの相対パス
  originalFileName: string;          // 表示用。パスは保存しない
  fileSize: number;                  // バイト
  importedAt: IsoDateTime;
  lastOpenedAt: IsoDateTime | null;  // 未読は null
}
```

### 4.3 読書データ（本ごと）

```ts
interface ReadingPosition {
  cfi: Cfi;
  progress: number;                  // 0〜1
  chapterTitle: string | null;
  updatedAt: IsoDateTime;
}

interface Bookmark {
  id: BookmarkId;
  cfi: Cfi;
  label: string;                     // 空文字可
  chapterTitle: string | null;
  createdAt: IsoDateTime;
}

type HighlightColor = 'yellow' | 'green' | 'blue' | 'pink' | 'purple';

interface Highlight {
  id: AnnotationId;
  cfi: Cfi;                          // 範囲CFI
  text: string;                      // 選択した原文（正規化しない）
  color: HighlightColor;
  note: string;                      // 空文字可
  chapterTitle: string | null;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

interface BookUserData {
  schemaVersion: number;
  bookId: BookId;
  position: ReadingPosition | null;  // 初回は null
  bookmarks: Bookmark[];
  highlights: Highlight[];
}
```

位置不明かどうかは保存しない。本を開いたときにエンジンで解決できたかで、その都度決める（§11.2）。

形の検証（`parseReadingPosition`・`parseBookmark`・`parseHighlight`。`src/shared/types/user-data.ts`。M2-05a）：どれも `unknown` を受け、`Result<…, ValidationError>` を返す。IPC の入力（§6.4）と、userdata ファイルの検査（`parseUserDataFile`。M2-10b。§8.4）が、同じものを使う。
- オブジェクトでなければ（`null`・配列・文字列など）断る。知らない項目は捨てる（返すのは、型の項目だけを写した、新しいオブジェクト。`__proto__` などの余計な名前は、写らない）。
- `cfi` は `parseCfi`、`id` は `parseBookmarkId`・`parseAnnotationId`、日時は `parseIsoDateTime`。`progress` は、有限の数で、0 以上 1 以下。`chapterTitle` は、文字列か `null`。`label`・`text`・`note` は、文字列（空文字可。長さの上限は決めない）。`color` は `HighlightColor` の 5 つのどれか。
- 失敗の `detail` は、どの項目が、どう不正かの種類だけ（`position.progress は、…`）。入力の値は入れない。

### 4.4 設定

```ts
type Theme = 'light' | 'dark' | 'sepia';
type ThemePreference = Theme | 'system';
type FontFamily = 'mincho' | 'gothic' | 'book';    // book＝本の指定に従う
type HorizontalFlow = 'paginated' | 'scrolled';

interface Settings {
  schemaVersion: number;
  theme: ThemePreference;            // 既定 'system'
  fontFamily: FontFamily;            // 既定 'book'
  fontScale: number;                 // 既定 1.0。範囲は §13
  lineHeight: number;                // 既定 1.7。範囲は §13
  margin: number;                    // 既定 2（段階値）。範囲は §13
  horizontalFlow: HorizontalFlow;    // 既定 'paginated'。横書きにだけ効く
}
```

形の検証（`parseSettings`。`src/shared/types/settings.ts`。M2-05a）：`unknown` を受け、`Result<Settings, ValidationError>` を返す。IPC の入力（`settings:save`。§6.4）が使う。知らない項目は捨てる。`schemaVersion` は `SCHEMA_VERSION` と等しい整数（画面が書く設定は、いまの版だけ。ファイルを読むときの、古い版の扱いは、M2-10）。`theme`・`fontFamily`・`horizontalFlow` は、上の型の値のどれか。`fontScale`・`lineHeight` は、有限の数で、`FONT_SCALE_RANGE`・`LINE_HEIGHT_RANGE`（§13）の、最小値から刻みの整数倍で、最大値まで（「最小から何刻み目か」で、範囲と刻みを同時に見る。浮動小数点の誤差は、刻みの 1e-9 倍まで許す：足し算で作った値は誤差を持ち、1.2 から 0.1 ずつ足した最大の行間は、2.4000000000000004 になる。数の大小で範囲を比べると、この値を断ってしまうので、範囲の端も、同じ誤差を許す）。`margin` は、整数で、`MARGIN_RANGE` の範囲内。範囲の外・刻みでない値は、丸めずに断る（画面が、決まった刻みで作る値だけが届く）。

### 4.5 保存ファイルの形

| ファイル | 型 |
|---|---|
| `ReaderData/active.json` | `{ schemaVersion: number; generationId: GenerationId; switchedAt: IsoDateTime }` |
| `sets/<世代>/meta.json` | `{ schemaVersion: number; createdAt: IsoDateTime; appVersion: string }` |
| `sets/<世代>/library.json` | `{ schemaVersion: number; books: Book[] }` |
| `sets/<世代>/settings.json` | `Settings` |
| `sets/<世代>/userdata/<bookId>.json` | `BookUserData` |

形式の版は `SCHEMA_VERSION`（§13）で一元管理する。初版は `1`。

## 5. ポート（アプリケーション層のインターフェース）

場所：`src/renderer/application/ports/`。すべて非同期で、失敗は例外ではなく `Result` で返す。

ファイルは、`storage-port.ts`（§5.2）、`file-port.ts`・`shell-port.ts`（§5.3）、`reader-engine.ts`（§5.4。エンジンの型もここ）、`ports.ts`（`Ports`。§11.1）。

### 5.1 共通の型

```ts
type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

/** Result を作る。場所：`src/shared/result.ts`。値のない成功は `ok(undefined)`（`Result<void, E>`） */
declare function ok<T>(value: T): Result<T, never>;
declare function err<E>(error: E): Result<never, E>;

/** 利用者に見せる失敗の種類。表示文言は UI設計書 §「メッセージ一覧」 */
type AppErrorCode =
  | 'VALIDATION'            // 入力値が不正
  | 'NOT_FOUND'             // 対象の本がない、位置を解決できない（§5.2、§5.4）
  | 'DISK_FULL'
  | 'PERMISSION_DENIED'
  | 'IO'                    // その他の読み書き失敗
  | 'IMPORT_REJECTED'       // §9 の判定で拒否
  | 'BACKUP_INVALID'        // 復元するZIPが不正
  | 'SCHEMA_UNKNOWN'        // 未知の保存形式の版
  | 'CANCELLED'             // 利用者がダイアログで取消
  | 'BUSY'                  // 排他中（復元中など）
  | 'ENGINE';               // 描画エンジンの失敗

interface AppError {
  code: AppErrorCode;
  detail?: string;          // ログ用。画面には出さない
  rejectReason?: ImportRejectReason;
}

/** 入力値の検証の失敗（§4.1）。AppError の1つなので、そのまま AppError として返せる */
interface ValidationError extends AppError {
  code: 'VALIDATION';
  detail: string;           // 何が不正か（ログ用）。入力の値は入れない
}
```

### 5.2 StoragePort

```ts
interface StoragePort {
  loadLibrary(): Promise<Result<Book[], AppError>>;
  loadSettings(): Promise<Result<Settings, AppError>>;
  saveSettings(settings: Settings): Promise<Result<void, AppError>>;

  loadUserData(bookId: BookId): Promise<Result<BookUserData, AppError>>;
  /** 読書位置だけを更新する。他の項目は置き換えない */
  savePosition(bookId: BookId, position: ReadingPosition): Promise<Result<void, AppError>>;
  /** しおり・注釈を1件追加・更新する。同じIDの再送は1件として扱う（冪等） */
  upsertBookmark(bookId: BookId, bookmark: Bookmark): Promise<Result<void, AppError>>;
  deleteBookmark(bookId: BookId, id: BookmarkId): Promise<Result<void, AppError>>;
  upsertHighlight(bookId: BookId, highlight: Highlight): Promise<Result<void, AppError>>;
  deleteHighlight(bookId: BookId, id: AnnotationId): Promise<Result<void, AppError>>;
  markOpened(bookId: BookId, at: IsoDateTime): Promise<Result<void, AppError>>;

  importBooks(sources: ImportSource[]): Promise<Result<ImportOutcome[], AppError>>;
  deleteBook(bookId: BookId): Promise<Result<void, AppError>>;

  /** 書籍本体を取得するURL（カスタムプロトコル）。メモリ実装では blob: URL */
  bookUrl(bookId: BookId): string;
  coverUrl(bookId: BookId): string | null;

  exportBackup(target: SaveTarget): Promise<Result<void, AppError>>;
  restoreBackup(source: OpenSource): Promise<Result<void, AppError>>;
  dataFolderPath(): Promise<Result<string, AppError>>;
}
```

**StoragePort の契約**（メモリ用も、main につなぐ実装も、同じ規則を守る。メモリ用は、M3-01a の単体試験で確かめる）：

- 蔵書にない `bookId` への、`loadUserData`・`savePosition`・`upsertBookmark`・`deleteBookmark`・`upsertHighlight`・`deleteHighlight`・`markOpened`・`deleteBook` は、`NOT_FOUND`。
- `upsertBookmark`・`upsertHighlight` は、同じ ID なら置き換える（冪等）。同じ内容を2回送っても、1件のまま。
- `deleteBookmark`・`deleteHighlight` は、その ID がなくても成功する。再送しても、結果が変わらない（注釈の保存の再試行と同じ考え方。§11.2）。
- `savePosition` は、読書位置だけを変える。しおり・注釈・ほかの本は、変えない。`markOpened` は、その本の `lastOpenedAt` だけを変える。
- `deleteBook` は、その本と、その読書データを消す。ほかの本は、変えない。
- 返す値は複製で、呼び出し側が変えても、保存している内容は変わらない（IPC を通る実装と同じ）。渡した値を、あとから変えても、同じ。

### 5.3 FilePort・ShellPort

```ts
/** ファイル選択の結果。中身のパスは renderer では扱わず、main が持つ不透明な識別子で受け渡す */
interface ImportSource { kind: 'token'; token: string }
interface OpenSource { kind: 'token'; token: string }
interface SaveTarget { kind: 'token'; token: string }

interface FilePort {
  pickEpubs(): Promise<Result<ImportSource[], AppError>>;              // 取消は CANCELLED
  /** ドロップされた File を main が扱える識別子に変える（preload で webUtils.getPathForFile を使う） */
  fromDroppedFiles(files: File[]): Promise<Result<ImportSource[], AppError>>;
  pickBackupZip(): Promise<Result<OpenSource, AppError>>;
  pickSaveTarget(kind: 'markdown' | 'backup', suggestedName: string): Promise<Result<SaveTarget, AppError>>;
  writeText(target: SaveTarget, text: string): Promise<Result<void, AppError>>;
}

interface ShellPort {
  /** 利用者が明示的に選んだ外部リンク。main で http/https を再検証してからOSへ渡す */
  openExternal(url: string): Promise<Result<void, AppError>>;
  showDataFolder(): Promise<Result<void, AppError>>;
}
```

ファイルのパスを renderer に渡さない（基本設計§8.1）。ダイアログとドロップの結果は、mainが発行する使い捨ての識別子（`token`）にする。tokenは発行から一定時間（§13）で無効になり、1回使うと無効になる。
token の形は、乱数 16 バイト（`TOKEN_BYTES`）の小文字の16進 32 文字（`TOKEN_PATTERN`。§13）。推測できない値にして、main が発行するときに `crypto.randomBytes(16)` で作る（M2-05b）。受ける側は、形を先に調べてから（§6.4）、発行の記録と照らす（§6.5）。token は、発行したときの用途（取り込み元・復元元・バックアップの書き出し先・Markdown の保存先）に結びつき、別の用途には使えない。

### 5.4 ReaderEngine

```ts
type WritingAxis = 'horizontal' | 'vertical';
type EngineFlow = 'paginated' | 'scrolled';

interface TocItem {
  label: string;
  href: string;
  children: TocItem[];
}

interface Relocation {
  cfi: Cfi;                             // 保存する位置。アダプタが、下の「保存する位置」の規則で決める（見えている範囲の始点とは限らない）
  cause: RelocationCause;               // 位置が変わった理由。保存の対象かどうかを決める（§5.4「通知の種類と、保存の対象」、§11.2）
  progress: number;                     // 0〜1（本全体）
  chapterTitle: string | null;          // 目次の項目の名前。その通知の cfi（保存する位置）にある項目（下の「章名」）
  sectionIndex: number;
}

type RelocationCause =
  | 'user'                              // 利用者の操作（頁めくり、スクロール、next・prev）。見えている範囲の始点を保存する
  | 'jump'                              // 移動（goToCfi・goToHref・目次・しおり・検索結果・本の先頭）。移動先の始点を保存する
  | 'restore'                           // 位置の復元の途中と直後。保存しない（元の位置を保つ）
  | 'layout';                           // 組み直し（文字の大きさ・画面の大きさ・表示方式の変更、章の読み込み）。保存しない

interface SectionInfo {
  sectionIndex: number;
  axis: WritingAxis;                    // 表示中の本文文書の実効 writing-mode から判定
  pageProgression: PageProgressionDirection;
}

interface EngineSelection {
  cfi: Cfi;
  text: string;
  rect: DOMRectReadOnly;                // ポップアップの位置決め用（画面座標）
}

interface RenderSettings {
  theme: Theme;
  fontFamily: FontFamily;
  fontScale: number;
  lineHeight: number;
  margin: number;
  flow: EngineFlow;                     // 縦書きの文書ではアダプタが 'scrolled' に固定する
}

/** 検索用の本文テキスト。照合はアプリ側（§10）が行う */
interface SectionText {
  sectionIndex: number;
  chapterTitle: string | null;
  text: string;                         // rt・rp を除いた本文の連結
}

interface TextRange { sectionIndex: number; start: number; end: number }  // SectionText.text 上の位置

type EngineEvent =
  | { type: 'relocate'; relocation: Relocation }
  | { type: 'section-change'; section: SectionInfo }
  | { type: 'selection'; selection: EngineSelection | null }
  | { type: 'annotation-click'; id: AnnotationId; rect: DOMRectReadOnly }
  | { type: 'internal-link'; href: string; isFootnote: boolean }
  | { type: 'external-link'; url: string }
  | { type: 'error'; error: AppError };

/** 前回の位置を渡すときの指定（`open` の2つ目の引数）。省略すると、本文の先頭から開く */
interface OpenOptions {
  lastLocation?: Cfi;                   // 保存した位置。検査と復元は、アダプタが受け持つ（§5.4「位置の復元」）
}

/** `'start'`：位置を渡さず、本文の先頭で開いた。`'restored'`：渡した位置で開いた。`'failed'`：位置が使えず、本文の先頭で開いた */
type PositionRestore = 'start' | 'restored' | 'failed';

interface EngineOpened {
  toc: TocItem[];
  positionRestore: PositionRestore;     // ReaderService（§11.2）が、そのまま OpenedBook に渡す
}

/** 頁めくり・章の移動の操作の名前（`ReaderEngine` の同名の4つ。`ReaderService.move` が使う。§11.2。M3-10b） */
type EngineMove = 'next' | 'prev' | 'nextSection' | 'prevSection';

interface ReaderEngine {
  /** 本文を表示する要素を返す。UI層がこれを配置する */
  element(): HTMLElement;
  open(bookUrl: string, options?: OpenOptions): Promise<Result<EngineOpened, AppError>>;
  close(): Promise<void>;

  goToCfi(cfi: Cfi): Promise<Result<void, AppError>>;      // 解決できなければ NOT_FOUND（§5.4「移動」）
  goToHref(href: string): Promise<Result<void, AppError>>;
  goToStart(): Promise<void>;
  next(): Promise<void>;
  prev(): Promise<void>;
  nextSection(): Promise<void>;
  prevSection(): Promise<void>;

  applySettings(settings: RenderSettings): Promise<void>;

  /** 注釈を描画する。解決できなかった注釈のIDを返す（位置不明） */
  drawAnnotations(items: Array<{ id: AnnotationId; cfi: Cfi; color: HighlightColor }>): Promise<AnnotationId[]>;
  removeAnnotation(id: AnnotationId): Promise<void>;

  /** 検索用：本文テキストを章ごとに順に返す。signal で中止できる */
  sectionTexts(signal: AbortSignal): AsyncIterable<SectionText>;
  /** 検索用：テキスト上の範囲を CFI に変える */
  textRangeToCfi(range: TextRange): Promise<Result<Cfi, AppError>>;
  highlightSearchResult(cfi: Cfi): Promise<void>;
  clearSearchHighlight(): Promise<void>;

  /** 範囲CFIの並び順（文書順）を比較する。負・0・正を返す */
  compareCfi(a: Cfi, b: Cfi): number;

  subscribe(listener: (event: EngineEvent) => void): () => void;
}
```

`sectionTexts` は、表示していない章の文書も読み込む必要がある。foliate-js の book インターフェースの `sections[i].createDocument()` を使う（SP-00 ⑧で、画面に出さずに文書を作れること、全章の全段落の本文が期待値と一致することを確認した）。`textRangeToCfi` は、`createDocument()` で作った文書上で範囲を作り、foliate-js の CFI 変換（`view.getCFI(index, range)`）を使う（SP-00 ④で、表示中の文書で作ったCFIと同じ値になることを確認した）。ルビの読み（`rt`・`rp`）を除いた本文になるか、検索の範囲変換の全体は、SP-04 で確かめる【要確認：SP-04】。

ReaderEngine の各操作に対応する foliate-js の手段と、アダプタが吸収する振る舞い（失敗が例外にならないこと、同じ章の中のリンクの移動、`close` の扱いなど）は、`docs/spikes/SP-00.md` の「ReaderEngine と foliate-js の対応」に確定した。アダプタは、これに従う。章の読み込みと画面の大きさの通知が重なると、foliate-js が、本文がまだ無い文書を描こうとして、捕まえられない例外を出すことがある。表示は、読み込みの終わりに整う（SP-00 ⑤）。

**アダプタの作り：入れ物・開く・閉じる・通知（M3-06a。`src/renderer/adapters/foliate/foliate-engine.ts`）**

- **`element()` は、入れ物を返す。** 入れ物は、アダプタが作る `<div>` で、アダプタが生きているあいだ、同じもの。UI層は、これを1回だけ置けばよい。本を開くたびに、入れ物の中へ新しい `<foliate-view>` を作り、閉じるときに外す（SP-00「本の開閉」。同じ要素に別の本を開くと、前の本の表示が残るため）。
- **`open(bookUrl, options?)`：** 前の本が開いたままなら、先に閉じる。`<foliate-view>` を入れ物に置いてから、`view.open(bookUrl)` を呼び、そのあと、位置を渡されなければ、`view.init({ showTextStart: true })` を呼ぶ（`showTextStart` は、目次の標識〔`bodymatter`〕の本文の先頭を開く。無ければ最初の章の先頭。`positionRestore` は `'start'`）。位置（`options.lastLocation`）を渡されたら、下の「位置の復元」の手順で開く。取得の失敗（`ResponseError`）、空（`NotFoundError`）、EPUB でないもの（`UnsupportedTypeError`）、章の読み込みの失敗は、どれも `ENGINE` の `Result` で返し、`detail` に、例外のクラス名とメッセージを入れる（画面には出さない）。章の読み込みの失敗は、foliate-js が例外にせず（`view.goTo` は、失敗を握って、何も返さない）、何も表示されないまま成功で終わることがあるので、`view.init` のあとに、表示している章があること（`view.renderer.getContents()` が空でないこと）を確かめ、無ければ、`ENGINE`（`detail`：「本文が表示されなかった」）にする。作りかけの `<foliate-view>` は片付ける。本があるかどうかは、呼ぶ側（`ReaderService`）が、`open` の前に調べる。目次は、`{ label, href, subitems }` を `TocItem` に直す（`subitems` が無い項目は `children: []`）。
- **`close()`：** 何かを表示しているとき（`view.renderer.getContents()` が空でないとき）だけ、`view.close()` を呼ぶ。表示していない `view.close()` は TypeError になる（SP-00）。続けて `book.destroy()` を呼び、`<foliate-view>` を入れ物から外す。何も開いていないとき、二度目は、何もしない。
- **`open`・`close` と、移動（`goToCfi`・`goToHref`・`goToStart`・`next`・`prev`・`nextSection`・`prevSection`）は、呼んだ順に、1つずつ処理する。** 同時に呼ばれても（`open` を待たずに続けて呼ぶ、`open` の途中で `close` を呼ぶ、頁をめくる `next` を待たずに `goToHref` を呼ぶ）、表示が重ならず、片付けが取りこぼされない。あとの呼び出しは、前の呼び出しが終わってから動く（`close` は、動いている `open` が終わってから閉じる）。移動も同じ列に並べるのは、foliate-js の paginator が、頁めくりの最中（動きの終わりと、そのあとの約 100 ms。`#locked`）に呼ばれた `goTo` を、何も言わずに捨てるため。捨てられると、`Result` は成功なのに、表示が動かない。2つの移動が重なったときも、最後に表示されるのが、読み込みの終わる順で決まり、呼んだ順と合わなくなる。あえてやらなかったこと：あとの呼び出しが、前の `open` を取り消すこと。foliate-js の読み込みは、途中で止められない。頁めくりを、動いている間は捨てること（キーを押し続けて、離したあとも動き続けるのを防ぐため）。アダプタは、呼ばれたものを、順に、すべて行う。押し続けの間引きは、キーを受ける側（UI。M3-12）が、前の操作が終わるまで次を呼ばないことで行う。重ねて呼ばない責任は、呼ぶ側（読書の窓口。M3-07）にもあるが、アダプタは、重ねて呼ばれても壊れないようにする。
- **片付けの途中で例外が出ても、`<foliate-view>` は、必ず入れ物から取り除く。** 例外は、握りつぶさず、`close` の呼び出し側に渡す（列は止まらず、あとの `open`・`close` は動く）。残った表示は、次に開く本の表示と重なるため。
- **通知を聞くとき：** `open` の中で、`view.init` を呼ぶ前に、聞き始める。章名を決める道具も、同じ時機（`view.open` のあと・`view.init` の前）に作る（下の「章名」）。位置は、`view.renderer` の `relocate`（`reason` を持つ）を聞き、そのとき `view.lastLocation` から読む。`lastLocation` の `fraction` が有限でない仮の通知は、捨てる（SP-00）。`navigation`・`anchor` の `cause` は、いま動いている操作で決める。`open` の最中は、どちらも `restore`（本を開くことも、位置の復元の一部。保存しない）。移動（`goToCfi`・`goToHref`・`goToStart`）の最中は、`navigation`・`anchor` とも `layout`（保存しない。進捗の表示は、これで更新される）。移動の `jump` は、移動が終わったあとに、別に1回出す（下の「移動の通知」）。頁めくり・章の移動（`next`・`prev`・`nextSection`・`prevSection`）の最中は、`navigation` は `user`（章をまたぐ頁めくりは、`navigation` で届く。利用者の操作として、見えている範囲の始点を保存する）、`anchor` は `layout`。どの操作も動いていないときは、どちらも `layout`（組み直し。保存しない）。上の表にない `reason`（foliate-js の更新で増えたもの）は、`layout`（保存しない側）にする。閉じた `view` から届いた通知は、捨てる。
- **移動：本が開いていないとき。** `goToCfi`・`goToHref` は、`NOT_FOUND`（`detail`：「本が開かれていない」。`NOT_FOUND` の意味に、対象の本がない、を含む）。`goToStart`・`next`・`prev`・`nextSection`・`prevSection` は、何もしない（本を閉じる途中に、キーの押下が届いても、例外にしない）。
- **`goToCfi(cfi)`・`goToHref(href)`：** 表示を動かす前に、`view.resolveNavigation(target)` で、移動先を解く。何も返らない（解釈できない・本にない）、または章の番号が負（EPUB は、spine にない章や資源を `-1` にする）ときは、表示を動かさずに、`NOT_FOUND`。解けたら、`view.goTo(target)` を呼ぶ。`view.goTo` は、失敗を握って、何も返さないので、何も返らなかったとき（移動先の道筋が壊れている）も、`NOT_FOUND`。返ってきても、移動先の章が表示されていないとき（章の読み込みに失敗した。`view.renderer.getContents()` に、その章の番号がない）も、`NOT_FOUND`。移動したあと、表示した文書の中に、移動先の節点が無いとき（`href` の `#id` が、文書に無い）も、`NOT_FOUND`（章の先頭が表示される）。失敗した移動は、`jump` の通知を出さない。あえてやらなかったこと：失敗したときに、元の位置へ戻すこと。壊れた位置への移動は、保存した位置が壊れているときだけ起きる。章の先頭が表示されても、保存済みの位置は、通知が出ない（出ても `layout`）ので、書き換わらない。章の読み込みに失敗した移動では、foliate-js の paginator が、章の番号を失い（`undefined`）、表示は移動前の章のままになる。`foliate-view` 自身の聞き手が、捕まえていない例外を出す（`getCFI` の `TypeError`。アダプタでは防げない）。位置の通知は、出なくなる（移動前の章の中の頁めくりは、できる）。目次などで、別の章へ移ると、元に戻る。章の文書だけが壊れた本は、取り込みの検査（§9。ZIP・container.xml・OPF・spine の構造）では見つからない。この場合の手当ては、ここでは `NOT_FOUND` を返すところまでにして、元の章へ戻す処理は作らない（作ると、移動の失敗ごとに、元の位置を覚えて戻す仕組みが要る）。
- **`goToStart()`：** `view.goToTextStart()`（目次の標識〔`bodymatter`〕の本文の先頭。無ければ最初の章の先頭）。通知は `jump`。移動先の節点が無くても、失敗にはしない（章の先頭を、移動先の始点にする）。`view.goToTextStart()` が何も返さないとき（本文の先頭へ移れなかった）は、`ENGINE` の `error` の通知を出す（戻り値に、失敗を表す場所がないため）。このとき `jump` は出さない。
- **`next()`・`prev()`・`nextSection()`・`prevSection()`：** `view.next()`・`view.prev()`・`view.renderer.nextSection()`・`view.renderer.prevSection()`。通知の `cause` は `user`。最後の章の先の `nextSection`、最初の章の手前の `prevSection` は、行き先がないので、何も起きない（foliate-js が、何もしない）。本の端での `next()`・`prev()` は、次の項目。
- **本の端での `next()`・`prev()`（#107。見分ける部品は `src/renderer/adapters/foliate/turn-guard.ts`）：** スクロール表示で、本の最後の章の終わり、または最初の章の先頭にいるときは、`view.next()`・`view.prev()` を、foliate-js へ渡さず、何もしない（通知も届かず、本文も動かない。端では何も起きない、という約束どおり）。foliate-js は、スクロール表示で、章の端に着いたあとの頁めくりが、隣の章へ移る呼び出しをする。隣の章がないと、章の番号が `undefined` のまま呼んで、例外になり、頁めくりの排他（foliate-js の内側にあり、外から戻せない）が取り残される。そのあとは、頁めくりも、章の移動・目次・位置の移動も、何も起きなくなる（本を閉じるまで）。頁をめくる表示は、端で、foliate-js が何もせずに戻る（例外も、取り残しもない）。判定は、頁めくりを呼ぶ直前に、同じ呼び出しの中で行い、次の3つが重なるとき、渡さない。①描画部が、スクロール表示で、本文を表示している（縦書きの本は、アダプタが、常にスクロール表示にする）。②進む：章の終わりまでの残り（`viewSize - end`）が `SCROLL_END_TOLERANCE_PX`（2px。foliate-js が、章の終わりと見なす距離と同じ）以下。戻る：表示範囲の始まり（`start`）が 0。③その向きに、本の流れに入る章（`linear` が `no` でない章）がない（いまの章が、最後・最初の章であるか、その向きの章が、すべて `linear="no"`）。`nextSection`・`prevSection` は、端で、foliate-js が何もしないので、見分けない。
  - あえてやらなかったこと：描画部の `atStart`・`atEnd` で見分けること（スクロール表示では、章の端でなくても、最後の1画面の手前から真になり、最後の1画面を「進む」で読めなくなる）。例外を捕まえて済ませること（排他は、捕まえても、戻らない）。`vendor/foliate-js/` を直すこと、パッチを置くこと（まず、アダプタで防ぐ。CLAUDE.md の決まり。防げなくなったら、`patches/foliate-js/` に、`#turnPage` が、隣の章があるかを確かめてから移る修正を置く）。端に着いたことを知らせる通知（端では、何も起きない約束）。
  - foliate-js を更新するときは、`#turnPage`・`#scrollNext`・`#scrollPrev`・`#adjacentIndex` を読み直し、判定を合わせる。端での動きは、エンジン契約試験（`tests/engine/foliate-engine-book-ends.spec.ts`）が確かめる。`SCROLL_END_TOLERANCE_PX` が 2 であることは、単体試験（`tests/unit/foliate-turn-guard.test.ts`）が確かめる（値を変えるときは、この試験も、foliate-js の側の値に合わせて直す）。
- **移動の通知（`jump`）：** 成功した移動のあとに、`relocate` を、**1回だけ**出す。`cause` は `jump`、`cfi` は、移動先の始点。進捗・章の番号は、移動が終わったあとの `view.lastLocation` から読む（仮の値のとき〔`fraction` が有限でない〕は、出さない）。章名は、移動先の始点で決める（下の「章名」）。移動の最中に paginator が出す `navigation` は、`layout`（保存しない）で、そのまま届く。保存する位置は、移動が終わったあとの、この1回だけが運ぶ（`view.goTo` が返す、解いた移動先〔`index` と `anchor`〕が、そのときに要るため）。移動先の始点は、表示している文書の中で、移動先の始まりに、折りたたんだ範囲を作り、`view.getCFI(index, range)` で CFI にする。移動先は、解いた `anchor`（表示した文書を渡すと、範囲・要素・数・何も無い、のどれかを返す）で決める。範囲なら、その始まり。要素なら、その要素の始まり（`range.setStart(要素, 0)`）。数（`href` に `#` がない、章の先頭）、何も無い、または `anchor` 自体が無い（章の番号だけの移動）ときは、本文（`body`）の始まり。この CFI で復元すると、移動先が画面に出ることは、F-03・F-04 で確かめる。あえてやらなかったこと：`view.lastLocation.cfi`（見えている範囲）を、そのまま保存すること（上の「保存する位置」）。移動の最中の `navigation` を、`jump` にすること。最中の通知の位置は、移動先が決まる前のもの（章の先頭の仮の位置など）で、移動先の始点ではない。保存の対象に混ざると、移動先でなく、手前の位置が残る。
- **位置の復元（`open` の `options.lastLocation`）：** 保存した位置を、検査せずに `view.init({ lastLocation })` へ渡さない（SP-02 ⑤）。①`view.resolveNavigation(lastLocation)` が、何も返さない、または `index` が負（章が見つからない）なら、`view.init` を呼ばずに、失敗とする（呼ぶと、何も表示されないまま、見ていない位置が履歴に入る）。②`view.init({ lastLocation })` が、例外を出したら、失敗とする。③どちらでもなければ、`'restored'`。失敗のときは、`view.goToTextStart()` で、本文の先頭を表示し、`'failed'`。どちらのときも、このあと、表示している章があることを確かめる（上の `open` の項）。復元の最中と、そのあとに届く `anchor` は、`restore`・`layout` なので、保存する位置は書き換わらない（上の通知の項）。あえてやらなかったこと：復元の失敗を、`ENGINE` のエラーにすること。本は開け、先頭から読める。位置が使えなかったことは、`positionRestore: 'failed'` で、呼ぶ側（ReaderService）が、利用者に知らせる（`POSITION_RESTORE_FAILED`。§11.3）。復元の終わりを、時間や `view.init` の完了で区切ること（下の「通知の種類と、保存の対象」）。
- **本の中で押されたキー（M3-10e。#171）：** 本の文書（iframe）にフォーカスがあるとき（本文をクリック・選択したあと）に押したキーの `keydown` は、ホストの文書へは届かない（別の文書のイベントは、外へ出ない）。そのままでは、本文を読んでいる間、キー操作（§11.5）が止まる。アダプタが、本の文書が表示される（`load`）たびに、その文書の `keydown` を受け、入れ物（`element()`）へ、同じ内容のイベントを転送する。
  - 転送するイベント：`keydown`（`bubbles`・`cancelable` とも真）。写す項目：`key`・`code`・`location`・`repeat`・`isComposing`・`shiftKey`・`ctrlKey`・`altKey`・`metaKey`。入れ物から、ホストの `document` まで、バブリングで届く。受け側は、§11.5 の `installReaderKeys`（`target` は、入れ物になるので、要素の種類は `other`）。
  - 転送先で `preventDefault()` された（転送したイベントの `defaultPrevented` が真）ときは、元のイベントにも `preventDefault()` を呼ぶ（`Space` で、本の文書が、自分でスクロールしない）。止められなかったときは、元のイベントに触らない。
  - 変換中（`isComposing` が真）のキーも、そのまま転送する。捨てるかは、受ける側が決める（§11.5）。
  - 本の文書の中の入力欄（`input`・`textarea`・`select`・`contenteditable`）で押されたキーは、転送しない。UI設計書§6.3「入力欄にフォーカスがある間は、文字入力を優先する」を、本の中の入力欄にも当てる（転送すると、受け側から見える `target` が入れ物になり、入力欄だと分からないので、アダプタが、送る前に見分ける）。
  - 付けるのは、表示された本の文書ごとに1回（章を移して、文書が作り直されても、新しい文書に1回。同じ文書の `load` が重ねて届いても、1回）。受けるのをやめる処理は、持たない（文書といっしょに無くなる）。閉じた本（`view` が、いまの本でない）の `load` では、付けない。ホストの文書そのものを渡す作り物の `load`（試験）にも、付けない（転送先が、同じ文書になり、転送が止まらなくなる）。
  - あえてやらなかったこと：キーの意味をアダプタが決めること（意味は、規則〔§11.6〕が決める。アダプタは、届けるだけ）。`keyup`・`keypress` の転送（受け側は `keydown` だけを使う）。転送先を、入れ物でなく `document` にすること（入れ物が画面に無いとき、キーを、画面の外へ漏らさない。入れ物が文書に入っていなければ、届かないのが正しい）。転送したキーを、アダプタが数えて間引くこと（繰り返しの間引きは、窓口の `move` が、すでにしている。§11.2）。本の中のボタン・リンクで押したキーを、転送しないこと（本の中のボタンは、スクリプトが動かないので、押しても何も起きない。リンクの `Enter` は、規則が使わないキー）。
- **`applySettings(settings)`：本文の見た目（M3-06c-1）と、表示方式（M3-06c-2）。** 設定（`RenderSettings`）は、アダプタが覚える（本ごとに作り直さない）。本が開いていないときは、覚えるだけ。本を開くときは、`view.open()` のあと・`view.init` の前に当てる（最初の表示から、設定どおりに出す）。本が開いているときは、すぐ当てる。`open`・`close`・移動と同じ列に並べる（`open` の最中に呼ばれても、`open` が終わってから当てる）。当てかたは、`view.renderer.setStyles(css)` に、文字列を1つ渡す（SP-00 ⑤。書籍の CSS のあとに足されるので、書籍の CSS に勝つ。指定は、章を移っても残る）。`css` の宣言は、すべて `!important`。書籍の CSS の `!important` の規則にも、選択子の強さが同じか弱ければ勝つ（書籍の CSS のあとに足されるので、強さが同じなら、あとのものが勝つ）。
  | 設定 | 当てる CSS |
  |---|---|
  | テーマの色 | `html, body`：背景 `--color-bg` と文字 `--color-text` を、**組で**指定する（片方だけを書籍の CSS が上書きして、読めなくなるのを避ける。UI設計書§4.3）。ダーク・セピアは、`body *` の文字色も `--color-text`（書籍の色〔見出しなど〕を置き換える。UI設計書§4.3 の【推測】）。ライトは、書籍の色を残す。リンク（`a:any-link`）は `--color-accent` |
  | 文字の大きさ | `html { font-size: (BODY_BASE_FONT_SIZE_PX × fontScale)px }`（基準 18px。UI設計書§5） |
  | 行間 | `html, body, body * { line-height: lineHeight }`（単位なしの倍率） |
  | 余白 | `body { padding-inline: (margin × MARGIN_STEP_PX)px }`。`padding-inline` は、文書の組み方向に従う（横書きは左右、縦書きは上下。UI設計書§5） |
  | 文字の種類 | `html, body, body * { font-family: … }`。`mincho` は `--font-body-mincho`、`gothic` は `--font-body-gothic`。`book` は、何も足さない（書籍の指定のまま） |

  色と文字の値は、`tokens.css` の変数から、**実行時に読む**。入れ物（`element()`）の中に、`data-theme` に `settings.theme` を入れた、画面に出さない要素（`hidden`）を一時的に作り、その計算済みの変数（`--color-bg`・`--color-text`・`--color-accent`・`--font-body-mincho`・`--font-body-gothic`）を読んで、取り除く。読んだ値を、CSS の文字列に入れる（本文の iframe は、別の文書で、ホストの変数を継げない）。画面全体の `<html data-theme>` とは、関係なく決まる（設定を当てる順序に、依らない）。このため、`tokens.css` のテーマの規則は、`<html>` に限らず、`data-theme` を持つ要素に効く（§11.4）。変数が1つでも読めない（空）とき：色と文字の指定を足さず、`ENGINE` の `error` を通知する（`detail`：「テーマの変数が読めなかった」）。大きさ・行間・余白は、変数に依らないので、そのまま当てる。設定を変えても、利用者の位置は動かない（foliate-js が、組み直しのあと、見ていた位置へ戻す。通知は `anchor`〔`layout`〕で、保存の対象にならない）。
  **表示方式（`flow`。M3-06c-2）：** CSS ではなく、`view.renderer` の `flow` 属性（`paginated`・`scrolled`）で当てる。文書ごとに、組み方向で決める。**縦書きの文書は、設定に依らず、常に `scrolled`。** 横書きの文書は、設定の `flow`（設定をまだ渡されていないときは、`DEFAULT_SETTINGS.horizontalFlow`）。縦書きを固定する理由は、下の「縦書きを `scrolled` に固定する理由」。当てる時機は3つ。
  1. **本を開くとき：** `view.open()` のあと・`view.init` の前に、横書き用の値（設定の `flow`）を書く。まだ文書が無いので、組み直しは起きない。最初の章が横書きなら、最初の表示から、設定どおりに出る（頁をめくる表示から、スクロールへ、あとから切り替わらない）。
  2. **本文の文書が表示されるたび（`load`）：** その文書の組み方向（`doc.body` の計算済み `writing-mode`）に合わせて、**次のフレーム**（アプリの `window` の `requestAnimationFrame`）で書く。`load` のハンドラの中では、同期的に書かない（SP-01）。次のフレームの時点で、その文書が、もう表示から外れていたら（章を続けて移したとき）、触らない。新しい文書の `load` が、自分で合わせる。本を閉じていたら、何もしない。縦横が混ざった本は、章を移るたびに、軸に合わせて当て直す。
  3. **本が開いているときに `applySettings` が呼ばれたとき：** いま表示している文書の組み方向に合わせて、すぐ書く（`load` のハンドラの中ではないので、同期的でよい）。

  書く値が、描画部がいま使っている値と同じときは、書かない（`flow` の属性が無いときは、頁をめくる表示と同じ。同じ値でも、書くと組み直しが走る）。設定を変えても、位置は動かない（foliate-js が、組み直しのあと、見ていた位置へ戻す。通知は `anchor`〔`layout`〕）。本を閉じたあとに、別の本を開くと、描画部が作り直されるので、前の本の `flow` は引き継がない（開くときの値と、`load` が決める）。縦書きの本のために、利用者の保存した `flow`（`horizontalFlow`）は、書き換えない（アダプタは、設定を読むだけ）。
  あえてやらなかったこと：`load` のハンドラの中で、同期的に `flow` を書くこと（縦書きの章の、スクロールできる幅が、本文の幅よりずっと小さくなり、本文の大半に届かなくなる。SP-01）。本文の `window` の `setTimeout`・`requestAnimationFrame` で、次のフレームを待つこと（M3-06d のパッチで、本文の iframe の `sandbox` から `allow-scripts` を外すと、動かなくなる。アプリの `window` のものを使う）。縦書きの文書を、頁をめくる表示のまま開くこと。縦書きを、設定の画面で選べるようにすること（縦横を切り替える操作要素は、画面に出さない。AC-08・AC-10）。
  あえてやらなかったこと：色の値を、TypeScript の定数にも持つこと（`tokens.css` との2か所になり、食い違う）。変数が読めないときに、既定の色を、アダプタに書くこと（CLAUDE.md の必ず守ること10）。foliate-js の属性（`gap`・`margin`・`max-inline-size`）で、余白を作ること。`gap` は、画面の幅に対する割合なので、余白の px を決めるには、画面の幅を測って、割合を計算し直し続ける必要がある。`margin` は、頁を組む向きの余白（横書きの上下）で、左右ではない。本の指定する絶対値の大きさ（px・pt）を書き換えること（`html` の `font-size` は、`em`・`rem`・`%` で指定された大きさに効く。絶対値で指定した本は、文字の大きさの設定が効かない）。ルビ（`rt`・`rp`）だけ、行間を変えないこと（ルビの表示は、M3-09 で確かめる。ずれたら、そこで直す）。画像の色を変えること（`color` は、画像に効かない）。選択子の強さを上げて、クラスや id を使う書籍の `!important` の規則にも勝たせること（`:not(#x)` を重ねる細工になり、読みにくい。実際の本で、そこまでの指定は少ないと見て、強さが同じか弱い規則に勝つことを、まず確かめる）。ダーク・セピアで、書籍の要素が持つ背景色（表や囲みの背景など）を消すこと。文字の色だけを置き換えるので、書籍が背景を持つ要素の中では、文字と背景が近い色になり、読めないことがある（本の作りを残すことを優先した。実際の本で見つかったら、そのときに、イシューを立てて直す）。
- **注釈・検索：** `drawAnnotations`・`removeAnnotation`・`sectionTexts`・`textRangeToCfi`・`highlightSearchResult`・`clearSearchHighlight` と、`selection`・`annotation-click` の通知は、R2・R3（M4・M5）で作る。それまでは、呼ぶと例外を投げる（黙って空を返すと、作り忘れに気づけない）。

組み方向（`SectionInfo.axis`）は、本文文書が表示されるたびに、`view` の `load` イベントの `doc` で決める。`doc.body`（本文ルート。用語集）の計算済み `writing-mode` が `vertical-` で始まれば `vertical`、そうでなければ `horizontal`。foliate-js の paginator が、`body` の計算済みの値を読むのと同じ見方で、`html` に指定しても、`body` に指定しても、同じ値になる（`-epub-writing-mode` も、foliate-js が接頭辞を外すので、効く）。`pageProgression` は、`view.book.dir`（spine の `page-progression-direction`。`null` は `default`）で、文書が変わっても変わらない。SP-01 で確かめた、アダプタの決まり：

- **表示方式（`flow`）は、`load` のハンドラの中で、同期的に変えない。** 同期的に変えると、縦書きの章の、スクロールできる幅が、本文の幅よりずっと小さくなり（頁数が1になる）、本文の大半に届かなくなる。`load` の次のフレーム（`requestAnimationFrame`）以降に変える。縦書きの文書は `scrolled`、横書きの文書は、保存した横書き用の表示方式に戻す。
- **縦書きを `scrolled` に固定する理由：** 頁をめくる表示のまま縦書きの文書を開くと、頁が縦に並び、進むと本文が上へ動く（横へ動かない）。
- **縦中横：** 本の CSS の `-epub-text-combine: horizontal`（F-01）は、foliate-js が接頭辞（`-epub-`）を外すと `text-combine: horizontal` になり、Chromium が解釈しない（数字が縦に積まれる）。アダプタは、book の `transformTarget` の `data` イベント（`type` が `text/css`）で、`text-combine-upright: all` に書き換える。foliate-js の接頭辞外しのあとに働くよう、`view.open()` のあとで、リスナーを足す。
- **進む操作：** `view.next()`・`view.prev()`（縦書きのスクロール表示では、進むと、最初の段落が右へ出て、後の段落が左から入る）。`goLeft()`・`goRight()` は使わない。この2つは、`book.dir` だけで向きを決め、文書の組み方向を見ない（F-05 の縦書きの章では、`goLeft()` が「戻る」になる）。キーの向きは、UI設計書§6.3 の表のとおり、`axis` と `pageProgression` から、UI が決める。

**保存する位置（SP-02 ①〜③・⑥。M1-02a〔#102〕の試験で確かめた。記録は `docs/spikes/SP-02.md`）**：アダプタが `Relocation.cfi` に入れる位置は、foliate-js の `relocate` が運ぶ `cfi`（`view.lastLocation.cfi`）を、そのままは使わない。これは、いま見えている範囲（頁の始まりから終わり）の範囲CFIで、その始点は、移動先の段落より前にあることが多い（頁をめくる表示では、前の段落の終わりが、同じ頁の先頭に入るため）。文字サイズや画面幅が違う条件で開き直すと、頁の割れ方が変わり、この始点を含む頁に、目印の段落が入らないことがある。試験（F-03、目印9つ、保存と違う条件5通り、Linux の Chromium 158）では、頁をめくる横書きで、見えている範囲の始点を保存すると、45通りのうち14通りで、目印の段落の最初の行が画面の外に出た（文字 150% で6、幅 500 で3、幅 500 かつ文字 150% で5。文字 80% と幅 1000 は0。値は、この環境の一例で、フォントで変わる）。移動先の始点を保存すると、同じ45通りで、すべて画面に出た。縦書き（F-04、草枕）は、移動先の始点で、すべての条件で画面に出た。アダプタは、位置を次の規則で決める。

- **移動先が決まる移動のあと**（`goToCfi`・`goToHref`・目次・しおり・検索結果・位置の復元・本の先頭）：移動先の始点。表示している文書の中で、移動先の要素（または範囲）の始まりに、折りたたんだ範囲を作り、`view.getCFI(index, range)` で CFI にする。
- **利用者の操作で動いたあと**（頁めくり、スクロール、`next`・`prev`・章の移動）：見えている範囲の始点（`CFI.collapse(relocate の cfi)`）。
- 復元は、この位置を `view.init({ lastLocation })` に渡す。

**通知の種類と、保存の対象（SP-02 ④⑦。M1-02b〔#103〕の試験で確かめた。記録は `docs/spikes/SP-02.md`）**：foliate-js の paginator は、位置が変わるたびに `relocate` を出し、`detail.reason` に理由を入れる。`foliate-view` が出す `relocate` には `reason` がないので、アダプタは、`view.renderer`（paginator）の `relocate` を聞き、`reason` を `RelocationCause` に変える。位置は、そのとき `view.lastLocation` から読む（`view` 自身の聞き手が、paginator に先に登録されているので、先に更新される）。

| `reason` | 届くとき | `cause` | 保存する位置 |
|---|---|---|---|
| `page` | 頁をめくる表示の `next`・`prev` | `user` | 見えている範囲の始点 |
| なし（`null`）・`scroll` | スクロール表示の `next`・`prev`（なし。続けて `scroll`）と、利用者のスクロール（`scroll`。止まってから約250ms後） | `user` | 見えている範囲の始点 |
| `snap` | タッチの頁めくりの位置合わせ（macOS のデスクトップでは使わない） | `user` | 見えている範囲の始点 |
| `navigation` | 位置の復元。章をまたぐ頁めくり・章の移動（`next`・`nextSection` など）。移動（`goTo`）の最中にも届く | 復元は `restore`、頁めくり・章の移動は `user`、移動は `layout`（移動が終わったあとに、別に `jump` を出す） | `user` は見えている範囲の始点。`restore`・`layout` は保存しない。`jump` は移動先の始点（アダプタが決める。§5.4「移動の通知」） |
| `anchor` | 組み直し：章の読み込み、文字の大きさ・画面の大きさ・表示方式の変更。復元の途中の章の先頭の仮の位置と、復元のあとの同じ位置の繰り返しも、これ | `layout`（復元の最中は `restore`） | 保存しない |
| `selection` | 選択を見える位置へ動かす | `layout` | 保存しない |

**既知の限界**：プログラムによる移動（復元、移動）の直後、約250ms 以内に始めた利用者のスクロールは、画面は動くのに、`scroll` の通知が届かない（foliate-js が、移動の直後の最初の `scroll` を捨てる）。次のスクロールの通知は、位置の全体を運ぶので、アダプタは回避しない（保存が次の通知まで遅れるだけで、読む位置は失われない）。`next()`・`prev()` の通知（理由なし）は、捨てられない。

位置の復元（`view.init({ lastLocation })`）の間と、そのあとに届く通知は、`anchor` か `navigation` だけだった。順番は、章の読み込み → 章の先頭の仮の位置（`anchor`。割合は0）→ 移動（`navigation`。割合が仮の値のことがある）→ `view.init` が終わったあとの、同じ位置の `anchor`（数回）。`view.init` が終わったときに復元が済んだと見なすと、そのあとの `anchor` を保存してしまい、見えている範囲の始点（保存した位置より前にある）で、元の位置が上書きされる。だから、復元かどうかを、時間で区切らずに、`reason` で絞る。

**位置の復元に失敗するとき（SP-02 ⑤）**：保存した位置を、`view.init` に、そのまま渡してはいけない。解釈できない文字列・空・`epubcfi()`・奇数の段階は、本の先頭の章が出るが、存在しない章（`view.resolveNavigation` が `index: -1` を返す。EPUB は、無い章を `-1` にする）は、何も表示されないまま成功で終わり（`view.close()` も例外を出す）、章はあるが道筋が壊れた位置や `!` がない位置は、`view.init` が例外で失敗する。章の読み込みが失敗する本も、`view.init` が例外で失敗し、何も表示されない。アダプタは、`view.resolveNavigation(cfi)` が空、`index` が負（章が見つからない）、または `view.init` が例外のときは、`view.goToTextStart()` で本文の先頭を表示し、`positionRestore: 'failed'` を返す。保存済みの位置は、利用者が動くまで書き換えない（§11.2）。

利用者の操作で動いたあとの位置（見えている範囲の始点）を、条件を変えて復元したとき、保存した点の最初の文字が画面に出ることは、M1-02b の試験で確かめた（66通り。目印の段落は決めない。§5.3「保存した点の復元」。記録は `docs/spikes/SP-02.md`）。

あえてやらなかったこと：`relocate` の `cfi` を、そのまま保存して、復元のときに頁の中の位置を補うこと。保存する値だけで決まる規則のほうが、試験でき、設定を変えたあとの再実行でも、同じ位置に戻れる。文字サイズなどを変えて foliate-js が位置を直すときの `relocate` と、復元の途中で届く仮の位置の `relocate`（章の先頭の頁）を、「いつまで」保存しないかという、時間の区切りで決めること。復元が済んだあとにも `anchor` が届くので、時間でなく、`reason`（`RelocationCause`）で決める（上の表。`PositionSaver` は §11.2）。

**章名（M3-06f〔#152〕。`src/renderer/adapters/foliate/chapter-titles.ts`）**：`Relocation.chapterTitle` は、その通知の `cfi`（保存する位置）にある、目次の項目の名前にする。読書位置としおりは、位置と章名を組で保存するので、章名は、保存する位置で決める。

- **決める規則：** 位置にある項目は、項目の場所が、位置の最初の内容より前か、同じ場所のものの、読む順で、いちばん後ろ。目次の項目が章の中の節を指すとき（`href` の `#id`）は、その `id` の要素の頭が、項目の場所。位置は、`jump` は移動先の始点、ほかは、見えている範囲（paginator の `relocate` の `detail.range`）の始点。位置の最初の内容は、始点から数えて最初の、文字列（空白だけの文字列と、`script`・`style` の中の文字列を除く）か、描かれる要素（`img`・`svg`・`video`・`canvas`・`object`・`embed`・`iframe`。文字を持たなくても、頁に描かれるもの）の頭。線（`hr`）・改行（`br`）・音声（`audio`。操作の部品が無いと描かれない）は、内容として数えない。始点が、文字列・描かれる要素の中なら、その場所のまま。始点より後ろに内容が1つも無い（画像だけの頁など）ときも、始点のまま。渡された範囲は動かさない（写しを使う）。その章の中に、位置より前の項目が無いときは、手前の章の最後の項目を引き継ぐ（目次の最初の項目より前の章など、引き継ぐ項目も無いときは `null`）。位置が無いとき（表示している文書が無い作り物の通知）も `null`。
- **決める道具：** 本を開くとき（`view.open` のあと・`view.init` の前）に、foliate-js の `TOCProgress`（`progress.js`）を、アダプタ用に1つ作る。入力は、`foliate-view` が内部に持つものと同じ（`book.toc`・`book.sections` の `id`・`book.splitTOCHref`・`book.getTOCFragment`）。違うのは、`getProgress(章の番号, 範囲)` に渡す範囲だけで、見えている範囲の全体でなく、始点を最初の内容の場所にそろえた、折りたたんだ範囲にする。入力が足りない本（`splitTOCHref`・`getTOCFragment`・`sections` が無い）は、章名を `null` にする。本ごとに作り、`<foliate-view>` に結びつけて持つ（本を閉じたあとに、前の本の目次が残らない）。
- **始点を、最初の内容の場所にそろえる理由：** 見出しを包む要素（`<section>` など）が、頁の先頭に来ると、範囲の始点は、その要素の頭（`section`, 0）で、見出しの頭（`h2`, 0）は、文書の上で、それより後ろの別の点になる。点どうしを、そのまま比べると、頁の先頭にある見出しが、頁の始点より後ろに数えられ、前の項目の名前が出る（短い章は、手前の章の名前が出る）。見出しの前の改行・インデント（空白だけの文字列）も同じ。始点を最初の内容の場所にそろえると、頁の先頭の見出しは、見出しの文字の頭になり、見出しの頭（要素の頭）は、それより前か、同じ場所になる。内容に、文字列だけでなく、描かれる要素を入れるのは、頁が絵から始まるとき、絵を飛ばして、あとの節の見出しの文字へ始点が動き、あとの頁の節の名前が、絵の頁の章名になるのを防ぐため（#154 のレビューの指摘）。絵に当たったら、そこで止める。動かす先は、文字列も絵も、その頭（中の0番目）。絵の手前にすると、目次の項目が絵の要素そのもの（`<img id="…">`）を指すとき、項目の場所（要素の頭）が、始点より後ろに数えられる。描かれているか（`display`・レイアウト）は、調べない。見出しの要素の側は、そろえない（`foliate-view` と同じ入力のまま）：始点が最初の内容の場所にあれば、要素の頭が始点より後ろかどうかは、要素の最初の内容に置き換えても、変わらないため（始点より後ろの内容が、要素の頭と、要素の最初の内容の間に入ることは、ない）。
- **`view.lastLocation.tocItem` を使わない理由：** foliate-js の `tocItem` は、見えている範囲の**終わり**までに現れた、いちばん深い項目。章の先頭の頁に、節の見出しが入ると、章名が節の名前になる（1280×800・本文18px で、F-03 の第2章の先頭の頁が「2.1 砂浜」になった。AC-07 は、第2章の目印へ移動したとき、章名が第2章の目次名と一致することを求める）。
- **結果：** 章の先頭の頁は、章の名前。節の見出しが頁の途中にあるあいだは、その頁の章名は、手前の項目のままで、見出しが頁の先頭に来る頁から、節の名前になる。目次から節へ移動（`jump`）したときは、移動先が見出しの始まりなので、移動した直後から、節の名前になる。

あえてやらなかったこと：`view.lastLocation.tocItem` を使い続けて、章の先頭の頁だけ直すこと（節の変わり目の頁が、1頁早く、節の名前になる問題が残る）。`jump` のときだけ、移動先から決め直すこと（開き直しと頁めくりに、同じ不具合が残る）。foliate-js の `progress.js` を、パッチで変えること（`vendor/` は、パッチ経由でしか変えない。道具の入力を差し替えるだけで済む）。範囲の始点を、そろえずに、そのまま比べること（上のとおり、包む要素で、1頁ずれる）。見出しの要素の側も、最初の内容の場所にそろえること（そろえても、結果が変わらない）。始点を、絵を飛ばして、最初の文字へそろえること（絵から始まる頁に、あとの頁の節の名前が出る）。線・改行・音声で、探すのを止めること（頁の先頭の飾りの線や空行のあとに、見出しが続く頁は、見出しの頁）。描かれているかどうか（`display`・レイアウト）を調べて、止める場所を決めること（文書を作っただけの試験が、レイアウトを持たず、確かめられない。隠れた絵は、まれ）。目次の走査を、アダプタが自分で書くこと（章に項目が無いときの引き継ぎや、同じ章の中の並びの規則を、foliate-js と二重に持つことになる）。章の先頭の頁だけ、章の名前に固定すること（見出しの階層の深さは、本によって違う）。

## 6. IPC

### 6.1 方針

- renderer から main への呼び出しは `ipcRenderer.invoke` / `ipcMain.handle` だけを使う。main から renderer への通知は、終了時の保存依頼（§7.4）だけ。
- 経路名と入出力は `src/shared/ipc/` に1か所で定義し、main と preload の両方がそれを使う。
- main は、すべての呼び出しで次を検証する。①送信元が自アプリのメインウインドウの最上位フレームであること、②引数が定義に合うこと（実行時検証。手書きの検証関数で行い、Zod は使わない。理由は§6.4）、③bookId・token が有効であること（token は、§6.5 の登録簿で調べる）。
- 失敗は `Result` で返す。main の例外は捕まえて `IO` などに変換し、スタックトレースを renderer に渡さない。

### 6.2 経路一覧

| 経路名 | 入力 | 出力 |
|---|---|---|
| `library:load` | なし | `Book[]` |
| `settings:load` / `settings:save` | なし／`Settings` | `Settings`／なし |
| `userdata:load` | `{ bookId }` | `BookUserData` |
| `userdata:savePosition` | `{ bookId, position }` | なし |
| `userdata:upsertBookmark` / `userdata:deleteBookmark` | `{ bookId, bookmark }`／`{ bookId, id }` | なし |
| `userdata:upsertHighlight` / `userdata:deleteHighlight` | `{ bookId, highlight }`／`{ bookId, id }` | なし |
| `library:markOpened` | `{ bookId, at }` | なし |
| `import:pick` | なし | `ImportSource[]` |
| `import:fromPaths` | `{ paths: string[] }`（preload 内部からのみ） | `ImportSource[]` |
| `import:run` | `{ sources }` | `ImportOutcome[]` |
| `library:delete` | `{ bookId }` | なし |
| `backup:pickZip` / `backup:pickSave` | なし／`{ suggestedName }` | `OpenSource`／`SaveTarget` |
| `backup:export` / `backup:restore` | `{ target }`／`{ source }` | なし |
| `file:pickSave` / `file:writeText` | `{ kind, suggestedName }`／`{ target, text }` | `SaveTarget`／なし |
| `shell:openExternal` | `{ url }` | なし |
| `shell:showDataFolder` | なし | なし |
| `app:dataFolderPath` | なし | `string` |
| `lifecycle:flushRequest`（main→renderer） | `{ requestId }` | renderer が `lifecycle:flushDone` で応答 |

### 6.3 preload の公開窓口

```ts
/** window.readerApi として公開する。経路名を renderer に直接渡さない */
interface ReaderApi {
  library: {
    load(): Promise<Result<Book[], AppError>>;
    markOpened(bookId: BookId, at: IsoDateTime): Promise<Result<void, AppError>>;
    delete(bookId: BookId): Promise<Result<void, AppError>>;
  };
  settings: { load(): Promise<Result<Settings, AppError>>; save(s: Settings): Promise<Result<void, AppError>> };
  userdata: {
    load(bookId: BookId): Promise<Result<BookUserData, AppError>>;
    savePosition(bookId: BookId, p: ReadingPosition): Promise<Result<void, AppError>>;
    upsertBookmark(bookId: BookId, b: Bookmark): Promise<Result<void, AppError>>;
    deleteBookmark(bookId: BookId, id: BookmarkId): Promise<Result<void, AppError>>;
    upsertHighlight(bookId: BookId, h: Highlight): Promise<Result<void, AppError>>;
    deleteHighlight(bookId: BookId, id: AnnotationId): Promise<Result<void, AppError>>;
  };
  import: {
    pick(): Promise<Result<ImportSource[], AppError>>;
    fromDroppedFiles(files: readonly File[]): Promise<Result<ImportSource[], AppError>>;
    run(sources: ImportSource[]): Promise<Result<ImportOutcome[], AppError>>;
  };
  backup: {
    pickZip(): Promise<Result<OpenSource, AppError>>;
    pickSave(suggestedName: string): Promise<Result<SaveTarget, AppError>>;
    export(target: SaveTarget): Promise<Result<void, AppError>>;
    restore(source: OpenSource): Promise<Result<void, AppError>>;
  };
  file: {
    pickSave(kind: 'markdown', suggestedName: string): Promise<Result<SaveTarget, AppError>>;
    writeText(target: SaveTarget, text: string): Promise<Result<void, AppError>>;
  };
  shell: { openExternal(url: string): Promise<Result<void, AppError>>; showDataFolder(): Promise<Result<void, AppError>> };
  app: { dataFolderPath(): Promise<Result<string, AppError>> };
  lifecycle: { onFlushRequest(handler: () => Promise<void>): () => void };
}
```

`fromDroppedFiles` は preload の中で `webUtils.getPathForFile(file)` を呼び、得たパスを `import:fromPaths` に渡す。renderer はパスを受け取らない。Electron 32 で `File.path` は削除されている。

**実装の決まり（M2-05c1）：** 場所は、`src/shared/ipc/reader-api.ts`（窓口の型 `ReaderApi`。上の定義。preload が作り、画面側のアダプタ〔M3-01c。§11.1〕が使う。関数は、`load(): …` でなく `readonly load: () => …` の形で書く。分割代入しても `this` を失わない形にし、`unbound-method` の検査に当たらないようにするため）、`src/preload/reader-api.ts`（`createReaderApi(deps)`。窓口の中身）、`src/preload/index.ts`（Electron とつなぐ部分だけ）。`createReaderApi` は、Electron を import せず、次の 3 つを受け取る（`ReaderApiDeps`）。試験が、本物の Electron なしに、偽物を渡して動かせる（§6.5 と同じ作り）。

| 受け取るもの | 本物（`index.ts` が渡す） | 役目 |
|---|---|---|
| `invoke(channel, payload)` | `ipcRenderer.invoke` | 経路を 1 回呼ぶ。引数は、経路名と、1 つの `payload`（§6.4） |
| `getPathForFile(file)` | `webUtils.getPathForFile` | ドロップされた `File` の、パスを返す |
| `onPush(channel, listener)` | `ipcRenderer.on` | main からの通知を、受け始める。受けるのをやめる手段は、持たない（窓口は、画面が閉じるまで生きる） |

- **窓口 → 経路：** 窓口の関数 1 つは、経路 1 つを、1 回だけ呼ぶ（`fromDroppedFiles` と `onFlushRequest` を除く）。`payload` は、§6.2 の「入力」の形の、1 つの値。引数が 2 つ以上の関数は、項目名をつけた 1 つのオブジェクトにまとめる。

  | 窓口の関数 | 経路 | `payload` |
  |---|---|---|
  | `library.load()` | `library:load` | `undefined` |
  | `library.markOpened(bookId, at)` | `library:markOpened` | `{ bookId, at }` |
  | `library.delete(bookId)` | `library:delete` | `{ bookId }` |
  | `settings.load()` | `settings:load` | `undefined` |
  | `settings.save(s)` | `settings:save` | `s`（`Settings` そのもの） |
  | `userdata.load(bookId)` | `userdata:load` | `{ bookId }` |
  | `userdata.savePosition(bookId, p)` | `userdata:savePosition` | `{ bookId, position: p }` |
  | `userdata.upsertBookmark(bookId, b)` | `userdata:upsertBookmark` | `{ bookId, bookmark: b }` |
  | `userdata.deleteBookmark(bookId, id)` | `userdata:deleteBookmark` | `{ bookId, id }` |
  | `userdata.upsertHighlight(bookId, h)` | `userdata:upsertHighlight` | `{ bookId, highlight: h }` |
  | `userdata.deleteHighlight(bookId, id)` | `userdata:deleteHighlight` | `{ bookId, id }` |
  | `import.pick()` | `import:pick` | `undefined` |
  | `import.run(sources)` | `import:run` | `{ sources }` |
  | `backup.pickZip()` | `backup:pickZip` | `undefined` |
  | `backup.pickSave(suggestedName)` | `backup:pickSave` | `{ suggestedName }` |
  | `backup.export(target)` | `backup:export` | `{ target }` |
  | `backup.restore(source)` | `backup:restore` | `{ source }` |
  | `file.pickSave(kind, suggestedName)` | `file:pickSave` | `{ kind, suggestedName }` |
  | `file.writeText(target, text)` | `file:writeText` | `{ target, text }` |
  | `shell.openExternal(url)` | `shell:openExternal` | `{ url }` |
  | `shell.showDataFolder()` | `shell:showDataFolder` | `undefined` |
  | `app.dataFolderPath()` | `app:dataFolderPath` | `undefined` |

  `import.fromDroppedFiles(files)` と `lifecycle.onFlushRequest(handler)` は、下に書く。画面の値は、検証せずに送る（検証は main の受け口。§6.5。preload で検証しても、画面が preload を通らずに main へ送る道はないが、検証が 2 か所になり、食い違いの置き場が増える）。
- **戻り値：** main が返した `Result` を、そのまま返す（main が作る値なので、形を検査しない。§6.4）。`invoke` が失敗したとき（登録のない経路を呼んだ〔Electron が「ハンドラがない」で失敗させる。§6.5〕、main が応じない、複製できない値を渡した）も、例外にせず、`IO` の失敗にそろえる。`detail` は固定の文言（`main への呼び出しに失敗した`）で、元のメッセージ・スタック・経路名は入れない（§6.1）。窓口の関数は、どんなときも、拒否される Promise を返さない。
- **`import.fromDroppedFiles(files)`：** `files` の先頭から順に、`getPathForFile(file)` を呼ぶ。パスを取り出せないとき（例外が出る、または空の文字列。ブラウザから落としたファイルなど、ディスク上の実体がないもの。配列でないもの、`File` でない要素も同じ）は、そこで止めて、`VALIDATION`（`detail`：`files[<番号>]: パスを取り出せない`。配列でないときは `files: 配列でなければならない`）を返し、main は呼ばない。全部取り出せたら、パスの配列を `import:fromPaths`（`{ paths }`）に渡し、その `Result` を返す（`ImportSource[]`。token だけで、パスは入らない）。0 件の配列は、そのまま main に渡し、main の検証が断る（§6.4）。パスは、preload の外へ出ない。
- **`lifecycle.onFlushRequest(handler)`：** main からの終了時の保存依頼（`lifecycle:flushRequest`。`{ requestId }`）を受ける。登録した `handler` の一覧を、`createReaderApi` が持つ。`createReaderApi` が、作られたときに 1 回だけ、通知を受け始める（`onPush`）。依頼を受けたら、内容を検証し（`parseIpcPush`。§6.4。不正なら、応えようがないので、何もしない）、そのとき登録されている `handler` を、すべて同時に呼び、すべてが終わるのを待つ。**すべて成功したとき（何も登録されていないときも）、`lifecycle:flushDone`（`{ requestId }`）で応える。**どれかが失敗した（例外・拒否）ときは、応えない（保存できていないのに、終わったと伝えないため。main は、時間切れ〔`FLUSH_TIMEOUT_MS`。§7.4〕で、終了を続ける）。戻り値は、登録を解除する関数（2 回呼んでも、害はない）。同じ関数を 2 回登録したら、2 回呼ぶ（登録ごとに、別のもの）。依頼が重なったら、依頼ごとに、別に処理する。
- **窓口の形：** `createReaderApi` が返すのは、上の `ReaderApi` が持つ関数だけ（呼ぶたびに、新しいオブジェクト）。`index.ts` は、これを `contextBridge.exposeInMainWorld('readerApi', …)` で公開する。`ipcRenderer`・`webUtils`・経路名・`createReaderApi` の `deps` は、公開しない。preload は、最上位のフレームにだけ付く（§6.5）。
- **あえてやらなかったこと：**
  - 画面の値を、preload で検証すること：上に書いたとおり。検証は main の 1 か所（§6.5）。
  - `invoke` の失敗の種類を見分けること（「ハンドラがない」と、複製できない値など）：メッセージの文面で見分けることになり、Electron の版で変わる。画面が知りたいのは「呼べなかった」ことだけ。
  - 保存に失敗したときも `lifecycle:flushDone` で応えること：保存できていないのに、終わったと伝えることになる。失敗を main に伝える必要は、main の終了処理（M2-06）と、未保存の確認（UI設計書 D-04）を作るときに決める（要るなら、`flushDone` の内容を足して、§6.4 を直す）。
  - 保存依頼の通知を、`onFlushRequest` が呼ばれてから受け始めること：何も登録がない画面にも、応える必要がある（応えないと、main が、毎回、時間切れまで待つ）。
  - 窓口の関数を、経路の一覧から自動で作ること：経路名と引数の対応は、上の表のとおり、1 つずつ決めてある。自動で作ると、引数の名前と順序が、型から消える。

### 6.4 入力の検証（M2-05a）

場所：`src/shared/ipc/`（main と preload が、同じものを使う）。`channels.ts`（経路名の一覧と、経路名の型 `IpcChannel`）、`contract.ts`（経路名ごとの入力・出力の型 `IpcContract`・`IpcInput<C>`・`IpcOutput<C>`）、`input.ts`（経路名ごとの検証関数 `IPC_INPUT_PARSERS` と、`parseIpcInput(channel, payload)`）、`reader-api.ts`（窓口の型 `ReaderApi`。§6.3）。

- **経路：** 呼び出し（`invoke`）が 24、main から画面への通知が 1（`lifecycle:flushRequest`。§7.4）。§6.2 の表のほかに、`lifecycle:flushDone`（`{ requestId }`。画面が、保存を終えたことを知らせる。`invoke`。§6.1 の「`invoke` だけを使う」に合わせた）。`requestId` は、1 以上の整数（main が数える。M2-06）。通知の内容の型は `IpcPushContract`・`IpcPushPayload<C>`（`contract.ts`）、検証は `parseIpcPush(channel, payload)`（`input.ts`。preload が、受けた通知を使う前に通す。M2-05c1）。いまある通知は、`lifecycle:flushRequest`（`{ requestId }`）だけで、`requestId` の規則は `lifecycle:flushDone` と同じ。
- **入力は 1 つの値：** `ipcRenderer.invoke(channel, payload)` の `payload` だけ。入力のない経路は、`undefined` だけを通し、それ以外（`null`・`{}`・数・文字列）は断る。
- **検証関数の形：** `(payload: unknown) => Result<入力の型, ValidationError>`。通ったときは、型の項目だけを写した、新しいオブジェクトを返す（知らない項目と、`__proto__` などの余計な名前は、捨てる）。文字列でない値は、文字列に直さずに断る。例外を投げない。`detail` は、どの項目が、どう不正かの種類だけで、入力の値は入れない（長い入力や、書名・本文の一部が、ログに残らない）。
- **経路ごとの規則：**

| 経路 | 入力の検証 |
|---|---|
| `library:load`・`settings:load`・`import:pick`・`backup:pickZip`・`shell:showDataFolder`・`app:dataFolderPath` | 入力なし（`undefined`） |
| `settings:save` | `Settings`（`parseSettings`。§4.4） |
| `userdata:load`・`library:delete` | `{ bookId }`（`parseBookId`） |
| `userdata:savePosition` | `{ bookId, position }`（`parseReadingPosition`。§4.3） |
| `userdata:upsertBookmark`・`userdata:upsertHighlight` | `{ bookId, bookmark }`・`{ bookId, highlight }`（`parseBookmark`・`parseHighlight`） |
| `userdata:deleteBookmark`・`userdata:deleteHighlight` | `{ bookId, id }`（`parseBookmarkId`・`parseAnnotationId`） |
| `library:markOpened` | `{ bookId, at }`（`parseIsoDateTime`） |
| `import:fromPaths` | `{ paths }`：1 件以上の配列。各要素は、`/` で始まり、NUL を含まない、空でない文字列（macOS 専用なので、`\` の経路は考えない）。画面からは呼べない（preload の中だけ。§6.3）が、main は、ほかの経路と同じに検証する |
| `import:run` | `{ sources }`：1 件以上の配列。各要素は `{ kind: 'token', token }`（`token` は `TOKEN_PATTERN`） |
| `backup:export` | `{ target }`（`SaveTarget`。`{ kind: 'token', token }`） |
| `backup:restore` | `{ source }`（`OpenSource`） |
| `backup:pickSave` | `{ suggestedName }`：`FILE_NAME_MAX_LENGTH` 以下で、空でなく、`/`・`\`・制御文字（Cc）を含まない文字列 |
| `file:pickSave` | `{ kind, suggestedName }`：`kind` は `'markdown'`、`suggestedName` は上と同じ |
| `file:writeText` | `{ target, text }`：`target` は `SaveTarget`、`text` は文字列（長さの上限は決めない） |
| `shell:openExternal` | `{ url }`：`EXTERNAL_URL_MAX_LENGTH` 以下の文字列で、`new URL()` が読め、スキームが `http:`・`https:`。返すのは、`URL.href`（改行やタブなどが取り除かれた形） |
| `lifecycle:flushDone` | `{ requestId }`（1 以上の整数） |

- **ここで見ないこと：** token が有効か（発行の記録にあるか、期限内か、使用済みでないか、用途が合うか）、送信元が自アプリの画面か、bookId が蔵書にあるか、位置の CFI が本の中で解けるか。これらは、main の受け口（M2-05b）と、処理の側が決める。形だけを、ここで見る。
- **採った方法：Zod を使わず、手書きの検証関数。** 理由：①保存ファイルの検査（`parse*File`。§8.5）と書きかたをそろえる（呼ぶ側が、2 通りの書きかたを覚えない）。②実行時の依存を増やさない（preload は、サンドボックスの中で動き、読み込むコードを少なく保ちたい）。③失敗の `detail` に、入力の値を入れない決まり（`ValidationError`）を、検証の側で保てる（Zod の既定のメッセージは、受けた値を含む）。経路ごとに、検証関数と、型（`IpcContract`）が食い違わないことは、`satisfies` で、コンパイル時に調べる。
- **あえてやらなかったこと：** 自由な文字列（`label`・`text`・`note`・`chapterTitle`・書き出す本文）の長さの上限（設計書に決まりがない。決めるなら、画面の入力欄の上限と同時に決める）。外部リンクの URL の、認証情報（`user:pass@`）の拒否（OS の既定のブラウザに渡すだけで、設計書にない）。`import:fromPaths` の配列の件数の上限（画面からは呼べない。token の発行側〔M2-05b〕にも、未使用の token の件数の上限は置かない。理由は §6.5）。出力の検証（main が作る値なので、信頼する）。

### 6.5 main の受け口（M2-05b）

場所：`src/main/ipc/`。`sender.ts`（送信元の検査 `createSenderCheck`）、`token-registry.ts`（token の登録簿 `createTokenRegistry`）、`register.ts`（経路の登録 `registerIpc`）、`report.ts`（処理の例外のログ用の 1 行 `createErrorReporter`・`errorMessage`）。どれも Electron を import しない。使う部分だけの型（`IpcMainLike`・`InvokeEventLike`）を受けるので、試験が、本物の Electron なしに、偽物を渡して動かせる（§7.2 と同じ作り）。本物の `ipcMain`・`event` は、そのまま渡せる（`src/main/index.ts` の型検査が確かめる。配線は下の「配線」）。

- **呼び出しの流れ（`registerIpc`）：** 処理を渡された経路ごとに、`ipcMain.handle(channel, listener)` を登録する。listener は、次の順に調べる。1 つでも落ちたら、処理を呼ばずに、失敗の `Result` を返す。
  1. 送信元（`isTrustedSender(event)`。下の「送信元の検査」）。落ちたら `VALIDATION`（`detail`：`sender: …`）。
  2. 引数の数：0 個か 1 個。1 個目が `payload`。2 個以上は断る（`VALIDATION`。`detail`：`args: …`）。
  3. 入力の検証（`parseIpcInput`。§6.4）。落ちたら、その失敗（`VALIDATION`）をそのまま返す。
  4. 処理（経路ごとに渡された関数）。渡すのは、検証関数が返した新しい入力で、呼び出しの元の値ではない。token・bookId が、本当に有効か（発行の記録にあるか、蔵書にあるか）は、処理が決める（token は、下の登録簿で調べる）。

  処理が投げた例外（同期も、非同期の失敗も）は、捕まえて、`IO` の失敗に変える。`detail` は固定の文言（`処理中に予期しない例外が起きた`）で、例外のメッセージ・スタック・パスは入れない。元の例外は `onUnexpectedError(channel, error)` に渡す（main のログ用。画面には渡らない）。処理が返した失敗の `Result` は、そのまま返す。
- **処理を渡さなかった経路は、登録しない：** 経路の処理は、M2-07〜M2-10 で少しずつ足す。登録していない経路を呼ぶと、Electron が「ハンドラがない」で失敗させる。preload が、これも `Result` の失敗にそろえる（§6.3）。
- **送信元の検査（`createSenderCheck({ trustedContentsId, devServerOrigin })` が返す `isTrustedSender(event)`）：** 次の 4 つが、すべて成り立つときだけ、信頼する。
  1. `event.senderFrame` が `null` でない（フレームが消えたあとの呼び出しは断る）。
  2. `event.sender.id` が、`trustedContentsId()` と等しい（メインウインドウの `webContents.id`。ウインドウがまだない間は `null` を返し、すべて断る）。
  3. `senderFrame.parent` が `null`（最上位のフレーム。iframe は、本文の `blob:` のものも含めて断る）。
  4. `senderFrame.url` が、自アプリの画面（`isTrustedPageUrl`。`app://ui/…`。ポート・認証情報がつくものは別のものとして断る）。開発時（`devServerOrigin` がある）だけ、開発サーバーのページも信頼する。これは、`isAllowedNavigation` が最上位のフレームに許す URL と同じ集合。

  preload は、最上位のフレームにだけ付く（`nodeIntegrationInSubFrames` は、既定の `false` のまま）ので、本文の iframe は、もともと `window.readerApi` を持たない。この検査は、その前提が崩れたときの 2 重の守り。
- **token の登録簿（`createTokenRegistry({ now, randomBytes })`）：** token の発行と消費を、main のメモリの中だけでする。
  - `issue(purpose, path): string`：`randomBytes(TOKEN_BYTES)` を、小文字の 16 進 32 文字にして token とし、`{ purpose, path, expiresAt }` を記録して返す。`expiresAt` は `now() + TOKEN_TTL_MS`。できた token が `TOKEN_PATTERN` に合わなければ、例外を投げる（注入した乱数の長さの誤りなど、内部の不整合。受ける側の検証〔§6.4〕を、発行した token が通らなくなるのを防ぐ）。
  - `consume(token, purpose): Result<string, ValidationError>`：成功したら、記録したパスを返し、記録を消す（使い捨て）。失敗は `VALIDATION` で、`detail` は、`token: 発行の記録にない`（使用済み・未発行・期限が切れて掃除されたもの）、`token: 期限切れ`、`token: 用途が違う`。期限切れは、記録を消す。用途が違うときは、消さない（その token は、使われていないので）。
  - 期限：`now() < expiresAt` のあいだだけ有効。ちょうど `TOKEN_TTL_MS` 経ったときは無効。時計は、注入する単調増加の `now()`（ミリ秒。本番は `performance.now()`）。システムの時計を変えられても、期限が伸び縮みしない。
  - 掃除：`issue` のたびに、期限切れの記録を、すべて消す。使われなかった token が、溜まり続けない。`consume` は、触れた token の記録だけを消す（使ったとき、期限切れだったとき）。`recordCount()` は、いま持っている記録の数を返す（期限切れで、まだ掃除していないものを含む。掃除が働くことを、試験が確かめるための窓口）。
  - 用途（`TokenPurpose`）：`'import'`（`import:pick`・`import:fromPaths` が発行し、`import:run` が使う）、`'restore'`（`backup:pickZip` → `backup:restore`）、`'backup-save'`（`backup:pickSave` → `backup:export`）、`'markdown-save'`（`file:pickSave` → `file:writeText`）。保存先を 2 つに分けたのは、Markdown の保存先でバックアップの ZIP を書かせない（その逆も）ため。
- **配線（`src/main/index.ts`。M2-05c2）：** 起動の順序（§7.1）の 4 で、`installAppProtocol` のあと、ウインドウを作る前に、`registerIpc({ ipcMain, isTrustedSender, handlers, onUnexpectedError })` を呼ぶ。
  - `isTrustedSender`：`createSenderCheck({ trustedContentsId, devServerOrigin: securityOptions.devServerOrigin })`。`trustedContentsId` は、メインウインドウ（`createWindow` が作り、`index.ts` が参照を持つ）の `webContents.id` を返す。ウインドウがまだない間と、破棄されたあとは `null`（すべて断る）。参照は、ウインドウの `closed` で手放す。
  - `handlers`：本番では、経路ごとの処理を、M2-07〜M2-10 が足す。M2-08e1 が、`library:load`・`import:pick`・`import:fromPaths`・`import:run` を、M2-10b が、`userdata:*` の 6 経路を、M2-10c が、`library:markOpened` を足した（下の「取り込みと蔵書の経路の処理」）。処理を足していない経路は、登録しない（呼ぶと、Electron が「ハンドラがない」で失敗させ、preload が `IO` の失敗にそろえる。§6.3）。試験用ビルドだけは、§7.1 の「IPC の処理の差し替え」を通す。
  - `onUnexpectedError`：`createErrorReporter(write)` で作る。標準エラーに、`IPC の処理が、例外で終わった（<経路名>）：<メッセージ>` を 1 行で書く（`Error` はメッセージだけ。スタックは書かない。それ以外の値は、文字列にする。main のログ。画面には渡らない）。ロガーは、まだない。試験用ビルドは、これに加えて、試験が読む記録（`errors`。§7.1）にも残す。
  - 本物の `ipcMain`・`IpcMainInvokeEvent` が、`IpcMainLike`・`InvokeEventLike` に代入できることは、`src/main/index.ts` の型検査が確かめる。
- **失敗の種類：** 送信元・引数の数・入力の形・token：`VALIDATION`。処理の例外：`IO`。`AppErrorCode` に、新しい種類は足さない。
- **あえてやらなかったこと：**
  - token に、パス・用途・期限を詰めて、署名や暗号で守る案：main のメモリの登録簿で足りる。token は乱数だけで中身がなく、偽造や解析の余地がない。再起動をまたぐ token は要らない（期限は 60 秒）。
  - 使用済みと未発行を、別の失敗にすること：区別するには、使用済みの token を覚え続けることになる。画面が知りたいのは「使えなかった」ことだけなので、どちらも「発行の記録にない」とする。
  - 用途が違う token を、使ったことにして消すこと：使われていない token を失うだけで、安全は増えない。呼び出しの間違いのあとも、正しい用途で使える。
  - 未使用の token の件数の上限：token は、利用者の操作（ファイルの選択・ドロップ）でだけ発行され、60 秒で消える。画面が、操作なしに増やせる経路はない（`import:fromPaths` は preload だけが呼ぶ。§6.3）。`issue` を失敗しうる形にすると、すべての呼び出し側が、起きない失敗を扱うことになる。
  - token が衝突したときの再発行：16 バイトの乱数が、同時に有効な 1 万個の中で衝突する確率は、約 10⁻³¹ で、無視できる。
  - 処理にイベントを渡すこと：処理が、送信元に依存しないようにする。送信元の検査は、登録の部品の中の 1 か所で済ませる。
  - 経路ごとの送信元の違い（この経路は、この画面だけ、など）：画面は 1 つ、ウインドウは 1 つ（§7.1 の 5）。
  - 失敗した呼び出しの記録（`observer`）を、本番に残すこと：本番に残る仕組みが増える。記録は、試験用ビルドだけが持つ（処理に届いた呼び出しと、処理が投げた例外。§7.1「IPC の処理の差し替え」）。本番で要ると分かった時点で足す。
  - 本番に、何もしない仮の処理を置くこと：呼ぶ側（画面）に、「成功したが、何もしていない」と見える。登録しなければ、「処理がない」失敗になる。
  - `registerIpc` を、`createWindow` の中で呼ぶこと：起動の順序（§7.1）が、ウインドウの作り方に埋もれる。
  - メインウインドウの `webContents.id` を、作った時点の値で固定すること：ウインドウがない間は、すべて断る（呼び出しのたびに読む）。
  - 例外のスタックを、ログに書くこと：パスや内部の名前が、長く並ぶ。メッセージだけで、経路と原因が分かる。

#### 取り込みと蔵書の経路の処理（M2-08e1）

場所：`src/main/storage/data-session.ts`（データフォルダを開いたあとの、書き手の束）、`src/main/ipc/library-handlers.ts`（`library:load`・`library:markOpened`。M2-10c）、`src/main/ipc/import-handlers.ts`（`import:pick`・`import:fromPaths`・`import:run`）、`src/main/ipc/userdata-handlers.ts`（`userdata:*` の 6 経路。M2-10b。下の「読書データの経路の処理」）、`src/main/ipc/not-in-library.ts`（蔵書にない本の失敗 `notInLibrary()`。`library:markOpened` と `userdata:*` が、同じ失敗を返す）。どれも Electron を import しない（ダイアログは、関数として受ける。試験が、Electron なしで動かすため）。配線は `src/main/index.ts`（下の「配線」）。

```ts
interface DataSession {
  readonly generationRoot: string;  // 有効世代のフォルダ（`sets/<世代ID>`。§8.1）
  readonly workDir: string;         // 取り込み・復元の作業領域（`ReaderData/work`）
  readonly store: LibraryStore;     // 蔵書の索引（§8.3.1）
  readonly userData: UserDataStore; // 本ごとの読書データ（§8.4。M2-10b）
  readonly settings: SettingsStore; // 設定（§8.4.1。M2-10a）
  readonly queue: WriteQueue;       // 書き込みのキュー。索引と読書データで 1 つを共有する（終了時の待ち〔§7.4。M2-06〕が `drain()` で使う）
}
type DataSessionSource = () => Result<DataSession, AppError>;
declare function createDataSessionSource(holder: Pick<DataFolderHolder, 'state'>): DataSessionSource;

interface PickedFiles { readonly canceled: boolean; readonly filePaths: readonly string[] }
declare function createLibraryHandlers(deps: { session: DataSessionSource }): Pick<IpcHandlers, 'library:load' | 'library:markOpened'>;
declare function createImportHandlers(deps: {
  tokens: Pick<TokenRegistry, 'issue' | 'consume'>;
  session: DataSessionSource;
  pickEpubFiles: () => Promise<PickedFiles>;
  importBooks?: typeof importBooks;  // 既定は本物（§9.4.3）。試験が、差し替える
}): Pick<IpcHandlers, 'import:pick' | 'import:fromPaths' | 'import:run'>;
```

- **`DataSessionSource`：** 呼ばれるたびに、`holder.state()`（§7.1「データフォルダを開く」）を見る。`open` → `ok(DataSession)`。`unavailable` → `err(error)`（開けなかったときの失敗のまま。§7.1 の契約。呼ぶたびに、写しを返す）。`pending` → `err({ code: 'IO', detail: 'DATA_FOLDER_NOT_OPEN' })`（本番では起きない：画面は、データフォルダを開いたあとに作る〔§7.1 の 4〕ので、画面からの呼び出しは、`pending` の間には届かない）。
- **索引の持ち主は 1 つ：** `LibraryStore` は、`open` を最初に見たときに 1 つだけ作る（`createLibraryStore({ generationRoot, books: opened.library.books, queue })`）。同じ `opened` の間は、同じ `DataSession`（同じ `store`）を返す。持ち主が 2 つになると、取り込みの書き込みが、直列にならない（§8.3）。別の `opened` になったら（復元で世代が替わる。M5）、新しく作る。**読書データの書き手（`UserDataStore`）も、同じ時機に 1 つだけ作り（`createUserDataStore({ generationRoot, queue })`）、書き込みのキュー（`createWriteQueue()`）は、索引と読書データで 1 つを共有する**（キーは、`library` と `userdata:<bookId>` で別。終了時の待ち〔§7.4。M2-06〕が、`session.queue.drain()` で、両方の書き込みを待てる）。
- **`library:load`：** `session()` の失敗は、そのまま返す。成功なら `ok([...store.list()])`（確定した索引の、並びのままの写し。待たない。§8.3.1）。
- **`library:markOpened`（M2-10c）：** `session()` の失敗は、そのまま返す（索引に触れない）。使えるとき、`store.transact` の中で、確定した索引（`transaction.books`）に `bookId` の本があるかを見る。なければ `notInLibrary()`（`{ code: 'NOT_FOUND', detail: 'BOOK_NOT_IN_LIBRARY' }`。呼ぶたびに新しい値。書き込まない。§5.2 の契約。`userdata:*` と同じ失敗）。あれば、その本の `lastOpenedAt` だけを `at` に変えた索引（並びも、ほかの本も、ほかの項目も、変えない）を、`transaction.replace` で書き、成功なら `ok(undefined)`。書き込みに失敗したら、`replace` の失敗（`DISK_FULL`・`PERMISSION_DENIED`・`IO`。§8.2）を、そのまま返す（索引〔メモリ〕も `library.json` も、変わらない。§8.3.1）。`at` は、入力の検証（`parseIsoDateTime`。§6.4）を通った値を、そのまま入れる。元の `lastOpenedAt` より古くても置き換える。
- **読書データの経路の処理（M2-10b）：** `createUserDataHandlers({ session })` が、6 経路（`userdata:load`・`userdata:savePosition`・`userdata:upsertBookmark`・`userdata:deleteBookmark`・`userdata:upsertHighlight`・`userdata:deleteHighlight`）の処理を返す（`Pick<IpcHandlers, …>`）。どれも、はじめに `session()` を呼び、失敗なら、その失敗を返す（書き手を呼ばない）。使えるとき、`bookId` が蔵書の索引（`session.store.list()`。呼ぶたびに見る）にない本なら、`{ code: 'NOT_FOUND', detail: 'BOOK_NOT_IN_LIBRARY' }`（書き手を呼ばない。§5.2 の契約）。ある本なら、`session.userData` の同じ名前の操作に、検証ずみの入力を、そのまま渡し、結果を返す（`userdata:load` は `BookUserData`、ほかは値のない成功）。
- **取り込みの 3 経路：** はじめに `session()` を呼び、失敗なら、その失敗を返す（ダイアログを開かない・token を発行しない・token を消費しない）。
  - `import:pick`：`pickEpubFiles()` を呼ぶ。取り消された（`canceled`）か、0 件なら、`CANCELLED`。選ばれたファイルごとに、用途 `import` の token を発行して、選ばれた順の `ImportSource[]`（`{ kind: 'token', token }`）を返す。パスは、token の記録にだけ入り、返す値には入らない。
  - `import:fromPaths`：`paths` の順に、用途 `import` の token を発行して返す。`paths` は、入力の検証（§6.4）を通った、1 件以上の絶対パス。画面からは呼べない（preload の中だけ。§6.3）。
  - `import:run`：`sources` の順に、用途 `import` の token を消費して、パスの配列にする。1 つでも消費できなければ（発行の記録にない・期限切れ・用途違い・使用済み）、その失敗（`VALIDATION`）を返し、`importBooks` は呼ばない（その token より後ろの token は、消費しない）。全部消費できたら、`importBooks(paths, { workDir, generationRoot, store })`（§9.4.3）の結果（`ImportOutcome[]`）を、`ok` で返す。`importBooks` が投げた例外は、捕まえず、受け口（`registerIpc`）が `IO` にする（§6.5）。
- **ファイル選択のダイアログ（`pickEpubFiles`）：** `src/main/index.ts` が、`dialog.showOpenDialog(メインウインドウ, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'EPUB', extensions: ['epub'] }] })` を呼ぶ関数を渡す（ウインドウがないときは、ウインドウなしで呼ぶ）。呼ぶ時点で `dialog` の持ち物を引く（置き換えが届く。§15）。題名・ボタンの文言は、指定しない（OS の既定。ダイアログの文言は、UI設計書に決まりがない）。
- **設定の経路の処理（M2-10a）：** `createSettingsHandlers({ session })`（`src/main/ipc/settings-handlers.ts`）が、2 経路（`settings:load`・`settings:save`）の処理を返す（`Pick<IpcHandlers, …>`）。どちらも、`session()` の失敗は、そのまま返す。`settings:load` は `settings.load()` の結果、`settings:save` は `settings.save(settings)` の結果（成功は `undefined`）を返す。入力の検査（形と範囲）は、`registerIpc` が済ませている（§6.4）。書き手も、書く前に同じ検査をする。
- **配線（`src/main/index.ts`）：** `whenReady` の中で、データフォルダの部品（§7.1）を作ったあと、`createDataSessionSource(dataFolder)` と、token の登録簿（`createTokenRegistry({ now: () => performance.now(), randomBytes })`）を作り、上の 5 経路（`library:load`・`library:markOpened`・取り込みの 3 経路）と、読書データの 6 経路（`createUserDataHandlers({ session })`。M2-10b）の処理を、本番の処理として `registerIpc` に渡す。登録は、データフォルダを開く前のまま（処理は、呼ばれたときに、状態を見る）。強制終了の地点（`userdata:before-rename`）の、試験用ビルドでの配線は、M2-10d（実 Electron の強制終了の試験と同時）。
- **あえてやらなかったこと：**
  - 取り込みの 3 経路が、データフォルダの状態を見ずに動くこと：使えないデータフォルダに、ダイアログを開いて、利用者に選ばせても、取り込めない。先に失敗を返すほうが、無駄な操作をさせない。
  - `import:run` で、先に消費した token を、取り消して戻すこと：登録簿に、戻す操作はない。token が使えないのは、画面の作りの誤りか、期限切れ（60 秒）で、選び直せば足りる。
  - `import:run` を、同時に 2 つ呼ばれたとき、全体を直列にすること：本の登録は、索引のキューで直列になる（§8.3）。同じ本の 2 つ目は、`duplicate`。コピーと判定は、並んでよい。
  - `importBooks` の例外を、経路の側で、別の失敗にすること：受け口が、`IO` にそろえる（§6.5）。
  - 取り込みの進み具合の通知と、取り消し：要件にない（FR-LIB-01 は、取り込めること）。
  - `LibraryStore` を、`DataFolderHolder` の中に作ること：データフォルダを開く部品（M2-04）が、索引の書き込みまで持つと、開けたかどうかだけを知りたい呼び出し（`book`・`cover` のプロトコル）まで、索引の部品に依存する。束（`DataSession`）は、書き手を使う処理（取り込み・削除・設定・読書データ。M2-08e1〜M2-10）が、必要なものを取る入口。
  - `import:fromPaths`・`import:run` で、ファイルが、本当にあるか・EPUB かを、先に確かめること：判定（§9.2。`importBooks`）が、取り込むときに、1 冊ずつ行い、結果は、その本の拒否になる。
  - 読書データの 6 経路で、蔵書にある本かの確認を、書き手（`UserDataStore`）の中でやること：書き手は、蔵書（索引）を知らない（索引は `LibraryStore` の持ち物）。経路の処理が、索引で確かめて、書き手に渡す。
  - 読書データの 6 経路で、「索引で確かめる」から「書き込みが終わる」までの間に、本が削除される（M2-09）のを防ぐこと：残った `userdata/<bookId>.json` は、索引にない本のファイルとして、次の起動で回収される（§8.5 の 3）。削除の側（M2-09）が、書き込みの列を待つかどうかは、そこで決める。
  - `library:markOpened` で、本の有無を、`transact` の外（`store.list()`）で確かめ、そのあとで置き換えること：確かめてから書くまでの間に、取り込み・削除が、索引を替える。古い索引から作った置き換えが、足された本を消す（更新の取りこぼし）。確かめるのも、作るのも、`transact`（`library` のキュー。§8.3）の中でやる。
  - `library:markOpened` で、同じ日時のとき、書き込みを省くこと：画面が呼ぶのは、本を開くたびの 1 回。省く分岐を足すほどの費用でなく、「書いたはず」と「書いていない」の食い違いの置き場を、増やさない。
  - `library:markOpened` で、いまの `lastOpenedAt` より古い `at` を、断ること：OS の時計が戻ったとき、最後に開いた本が、先頭に来なくなる。契約（§5.2）は、「その本の `lastOpenedAt` だけを変える」。並べるのは、画面の側（M3-03）。
  - `library:markOpened` で、読書データ（`userdata/<bookId>.json`）に書くこと：最終閲覧日時は、索引（`Book`。§8.3.1）の項目で、読書データではない。

## 7. mainプロセス

### 7.1 起動の順序

1. 試験用ビルドに限り、`app.setPath('userData', ...)` で、環境変数 `READER_TEST_USER_DATA` が指すフォルダへ切り替える（下の「試験用ビルド」）。本番ビルドでは、この処理は取り除かれている。
2. `app.requestSingleInstanceLock()`。取れなければ終了する。2回目の起動は既存のウインドウを前面に出す（下の「単一インスタンス」。M2-06a）。
3. `app` の準備完了の前に、カスタムスキーム `app` を権限付きで登録する（§7.3）。
4. 準備完了後：セキュリティ設定（§7.2）→ プロトコルのハンドラ（§7.3）→ IPCの登録（§6.5）→ データフォルダの検証と回収（§8.5）→ ウインドウ作成。`webContents` ごとの設定（`guardWebContents`。§7.2）は、`app.on('web-contents-created')` で登録する。ウインドウより前（準備完了の前）に登録して、作られた直後の最初の読み込みから守る。
5. ウインドウは1つだけ。`webPreferences`：`contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`、`webSecurity: true`、`preload` は §6.3 の1ファイル。表示するのは `app://ui/index.html`（`APP_UI_ENTRY_URL`。§7.3）。開発時（`pnpm dev`）だけ、開発サーバーを表示する。

1 を 2 より前にする理由：単一インスタンスのロックのファイル（`SingletonLock`・`SingletonSocket`・`SingletonCookie`）は、そのときの `userData` の中に作られる（SP-07a で確認。`docs/spikes/SP-07a.md`）。切り替えがあとだと、試験が、製品のデータフォルダにロックを作る。製品のアプリが動いているあいだは試験が始まらず、試験が製品のデータフォルダにファイルを書く。切り替えを先にすれば、ロックが試験用のフォルダごとに取られ、製品と試験、試験どうしを、同時に動かせる。

#### 単一インスタンス（M2-06a）

場所：`src/main/lifecycle/single-instance.ts`。Electron に依存しない（`app` と、前面に出すウインドウは、呼ぶ側が渡す）。

```ts
interface SingleInstanceApp {
  requestSingleInstanceLock(): boolean;
  on(event: 'second-instance', listener: () => void): unknown;
}
interface FocusableWindow {
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
}
declare function acquireSingleInstance(deps: {
  app: SingleInstanceApp;
  /** メインウインドウ。まだない間と、閉じたあとは `null` */
  window: () => FocusableWindow | null;
}): 'acquired' | 'refused';
```

- **`acquired`（ロックを取れた）：** `second-instance`（あとから起動された側が、ロックを取れずに終わるとき、先に動いている側に届く）を受けたら、メインウインドウを前面に出す：最小化されていれば戻し（`restore`）、表示して（`show`）、フォーカスを移す（`focus`）。ウインドウがまだない（起動の途中）・閉じたあとは、何もしない（新しいウインドウは作らない：ウインドウは 1 つだけ。§7.1 の 5）。
- **`refused`（ロックを取れない）：** 呼ぶ側（`src/main/index.ts`）が、`app.exit(EXIT_CODE_SECOND_INSTANCE)`（0。§13）で、その場で終える。利用者が、もう 1 度起動しただけで、失敗ではない。準備完了の前の `app.exit` は、あとの処理を動かさずに終わる（SP-07a）ので、データフォルダにも、ウインドウにも、触れない。
- **呼ぶ位置：** 試験用ビルドの `userData` の切り替え（1）のあと、カスタムスキームの登録（3）の前（2）。
- **あえてやらなかったこと：** `app.quit()` で終えること（準備完了の前は、終了の手続き〔`before-quit`。§7.4〕が動かず、意味がない）。2 回目の起動の引数（開く本のパスなど）を、先の側に渡すこと（`second-instance` の引数。本を開く入口は、画面の取り込みだけ。FR-LIB-01）。ウインドウがないときに、新しいウインドウを作ること（起動の途中と、閉じる途中に、ウインドウを増やす）。ロックを取れなかった理由の通知（ダイアログ。何も出さずに、既存のウインドウが前に出ることが、通知）。

#### データフォルダを開く（M2-04）

起動の順序の 4 の「データフォルダの検証と回収」（§8.5）を、`src/main/index.ts` に配線する。開く処理と、結果を持つ状態は、Electron に依存しない部品 `src/main/storage/data-folder-holder.ts` に置く（試験は、Electron なしで動かせる）。

```ts
type DataFolderState =
  | { readonly kind: 'pending' }                                  // まだ開いていない（開いている途中も）
  | { readonly kind: 'open'; readonly opened: OpenedDataFolder }  // 開けた（検証が通り、回収もすんだ。§8.1）
  | { readonly kind: 'unavailable'; readonly error: AppError };   // 開けなかった

interface DataFolderHolder {
  /** いまの状態。 */
  readonly state: () => DataFolderState;
  /**
   * 有効世代のフォルダ（`OpenedDataFolder.generationRoot`）。`open` でないときは、例外を投げる。
   * プロトコルの `dataRoot`（§7.3）に、そのまま渡す。
   */
  readonly generationRoot: () => string;
  /**
   * データフォルダを開き（`openDataFolder`。§8.1・§8.5）、結果を持つ。何度呼んでも、開くのは 1 回だけ（同時に呼んでも）。
   * 失敗は、例外にせず、`unavailable` にする。
   */
  readonly open: () => Promise<DataFolderState>;
}

declare function createDataFolderHolder(options: {
  root: string;                                   // `<userData>/ReaderData`
  appVersion: string;                             // `meta.json` の `appVersion`
  open?: typeof openDataFolder;                   // 既定は `openDataFolder`。試験が、失敗を起こすために差し替える
  onUnexpectedError?: (error: unknown) => void;   // `open` が例外を投げたとき、元の例外を渡す（main の記録のため）
}): DataFolderHolder;

/** 開けなかったことの、標準エラーへ書く 1 行（改行で終わる）。`code` と `detail` だけで、パスは入らない。 */
declare function describeUnavailable(error: AppError): string;
```

- **配線：** 準備完了後に、`installSecurity` → `installAppProtocol`（`dataRoot` は `holder.generationRoot`）→ IPC の登録（本番の処理は、`holder` を受けて作る。§6.5「取り込みと蔵書の経路の処理」）→ `await holder.open()` → ウインドウ作成。`root` は `data-layout.ts` の `dataRootPath(app.getPath('userData'))`（`<userData>/ReaderData`）、`appVersion` は `app.getVersion()`。ウインドウは、開けても、開けなくても、作る。
- **開けたとき：** `state()` が `open`。`generationRoot()` が、有効世代のフォルダ（`ReaderData/sets/<世代ID>`）を返す。プロトコルの `book`・`cover` は、そこから `books/<bookId>/…` を読む（§7.3）。`opened`（索引の内容〔`library`〕と、回収の件数）は、束（`DataSession`。§6.5）を通して、IPC の処理（M2-08e1・M2-10）が、必要なときに読む。
- **開けなかったとき：** `state()` が `unavailable`。`error` は、`openDataFolder` の失敗のまま（`IO`〔`detail`：`ACTIVE_INVALID` など〕・`SCHEMA_UNKNOWN`・`DISK_FULL`・`PERMISSION_DENIED`）。利用者のデータには、何も書かず、何も消さない（`openDataFolder` の決まり。§8.5）。アプリは、起動する。`generationRoot()` は例外を投げ、`book`・`cover` は 503 になる（§7.3）。標準エラーへ、`describeUnavailable(error)` の 1 行を書く（`データフォルダを開けなかった：IO（ACTIVE_INVALID）` のような形）。復元を案内する画面は、ここでは作らない（バックアップと復元〔M5〕と、画面〔M3〕が足す。基本設計§6.4）。IPC の処理（M2-07〜M2-10）は、`holder.state()` が `unavailable` のとき、`error` を、そのまま失敗として返す（決め。処理を作るタスクが守る）。
- **予期しない例外：** `openDataFolder` は、失敗を `Result` で返し、例外を投げない作りだが、投げたとき（`fs` の想定外の失敗など）も、起動を止めない。`unavailable`（`error`：`{ code: 'IO', detail: 'データフォルダを開く処理で、予期しない例外が起きた' }`。元のメッセージは入れない）にして、元の例外を `onUnexpectedError` に渡す（main は、標準エラーへ書く）。
- **あえてやらなかったこと：**
  - 開けなかったとき、アプリを終了すること。復元の案内（基本設計§6.4）は、アプリの中でしかできない。終了すると、利用者は、壊れたデータを前にして、何もできない。
  - 開けなかったとき、新しい世代を作って、先へ進むこと。壊れた索引のまま新しい世代へ移ると、利用者の本が、どこにあるか分からなくなる（§8.1）。
  - 開く処理を、ウインドウの作成のあとに回すこと。「新規操作を受け付ける前に、有効世代・索引を検証する」（基本設計§6.4）。画面が先に出ると、画面からの IPC が、検証の前に届く。
  - `generationRoot` を、起動のときに 1 回だけ読んで、プロトコルに値で渡すこと。世代が替わる（復元。M5）ので、プロトコルは、要求のたびに、いまの有効世代を読む（§7.3）。
  - 開いたあとの状態を、書き換えられるようにすること（開き直す・閉じる）。復元による世代の切り替えは、M5 が、必要な形で足す。

#### 試験用ビルド

実Electronの試験は、本番とは別の「試験用ビルド」を起動する。

| 項目 | 内容 |
|---|---|
| 作り方 | `pnpm build:e2e`（`electron-vite build --mode e2e`）。出力は `out-e2e/`。出力先は、ビルドのモードで決まり、`electron.vite.config.ts` に置く（本番は `out/`、`e2e` は `out-e2e/`。3つのプロセスとも絶対パス）。本番の `pnpm build` と出力先を分け、試験用ビルドを `.app` に入れてしまわないようにする。コマンドラインの `--outDir` に相対パスは渡さない：electron-vite 6.0.0 は、相対パスを renderer だけ、その root（`src/renderer`）から解決し、`src/renderer/out-e2e/` に出てしまう（SP-07a の試験①が、画面が出ないことで見つけた。検査は `scripts/build-modes.test.ts`） |
| ビルド時の定数 | `__READER_TEST_HOOKS__`（真偽値）。`electron.vite.config.ts` が、main の `define` で、`--mode e2e` のときだけ `true`、ほかは `false` にする。試験用の仕掛け（`src/main/test-hooks/`）は、`if (__READER_TEST_HOOKS__) { … }` の中からだけ呼ぶ。本番では `false` に置き換わり、その中身と、呼ばれなくなった仕掛けのコードが、バンドルから消える |
| 確認用のページ | 試験用ビルドだけに入る、本を表示するページ。`src/renderer/adapters/foliate/e2e-host.html`・`e2e-host.ts`（foliate-js を import してよい場所に置く。§3.1 D-04）。`electron.vite.config.ts` が、`--mode e2e` のときだけ、renderer の入り口に足す。出力は `out-e2e/renderer/adapters/foliate/e2e-host.html`、アプリからは `app://ui/adapters/foliate/e2e-host.html?book=<bookId>`。本番のウインドウは、これまでどおり `app://ui/index.html` を開き、試験が、このページへ移る（遷移の判定は、自アプリ（`app://ui/…`）への遷移を許すので止まらない）。ページは、`fetch('app://book/<bookId>')` で本を取り、`<foliate-view>` で開く。状態は `data-testid="host-status"` の `data-state`（`loading`・`ready`・`error`。`error` のときは本文に理由）。試験が操作するための入り口は、`globalThis.e2eHost` の `view`（`<foliate-view>`）と `Overlayer`（foliate-js の `overlayer.js` のもの。注釈の描画の試験が、`draw-annotation` の中で、図形を作るのに使う。M1-05e。型は、同じフォルダの `foliate-js.d.ts` が宣言する。型だけで、実行時のコードは無い）だけ。URL に `csp=<方針>` があれば、その方針を `<meta http-equiv="Content-Security-Policy">` として、`<head>` へ足す（M1-05e。本を開くより前に足す）。`style-src` を、製品の CSP より狭めたときの動きを、実Electronで確かめる試験（SP-05 ⑨）のため。メタ要素の方針は、ヘッダの方針に**重ねて**働くので、緩めることはできず、狭める方向にしか使えない。製品の CSP（§7.2。`csp.ts`）は変えない（CLAUDE.md 6）。このページは試験用ビルドだけに入るので、`csp=` の口も、本番には入らない。アダプタ（M3-06）ができたら、実際の画面を使う試験に置き換えて、取り除く |
| 本の置き場 | 試験用ビルドも、本番と同じ、有効世代（`active.json` が指す世代。§8.1）のフォルダに、本を置く。試験は、起動したあとで、`tests/e2e/support/book-store.ts` の `placeBook(userDataDir, epubPath)` を呼ぶ。補助は、`ReaderData/active.json` の `generationId` を読んで、`sets/<世代ID>/books/<bookId>/book.epub` に置く（`bookId` は、本のバイト列の SHA-256 の小文字16進。基本設計§7.1）。起動（上の 4）が、ウインドウを作る前に世代を作るので、ウインドウが出たあとなら、世代は、必ずある。置いた本は、`library.json` に載せない（`app://book` は、索引を見ずに、ファイルを返す）。索引に載らない本は、次の起動の回収（§8.5）が消すので、再起動をまたぐ試験は、取り込み（M2-08e の `import:run`）で置く。M1-05c から M2-03 までは、試験用ビルドだけの仮の `dataRoot`（`testDataRoot`。`sets/e2e`）を使っていた。M2-04 で、取り除いた |
| 止めた記録 | 試験用ビルドだけの、main が止めた・断ったことの記録（§7.2 の `observer`）。`src/main/test-hooks/security-log.ts` の `installSecurityLog(globalThis)` が、記録を、main の `globalThis.__readerSecurityLog`（`SECURITY_LOG_KEY`。列挙されず、書き換えられない）に置き、`observer` を返す。`src/main/index.ts` が、`if (__READER_TEST_HOOKS__)` の中で、セキュリティの設定に渡す（画面の最初の読み込みより前に作る）。記録は `events()`（古い順の写し）と `clear()` を持ち、数の上限は付けない（上限を超えた分を捨てると、「0件」を確かめる試験が、黙って少なく数えて通ってしまう）。試験は `app.evaluate` で読む：起動の補助の `reader.security.events()`・`clear()`（テスト計画書§2.1）。試験用ビルドでなく、記録が無いときは、補助が、理由つきの例外にする。**記録が数えるのは、main まで届いたものだけ**：CSP や、本文の iframe の sandbox が、main に届く前に止めた攻撃は、入らない（§7.2）。だから、記録が空でも、攻撃が止まったことの証拠にはならず、「0件」の確認は、受け口の側（届いた要求と接続の数）と目印でも行う（SP-05。`docs/spikes/SP-05.md`） |
| 強制終了の地点 | 試験用ビルドだけの、環境変数 `READER_TEST_CRASH_AT`（`TEST_CRASH_AT_ENV`）が指す地点に来たら、後始末をせずにプロセスを終える仕掛け（テスト計画書§7.1。M2-03c）。地点の名前は、`src/shared/constants.ts` の `CRASH_POINT_NAMES`（7 つ：取り込み 3、削除 1、userdata 1、復元 2）。保存の処理は、地点に来たところで `crashPoint(name)` を呼ぶ。`CrashPoint` 型（`(name: CrashPointName) => void`）と、何もしない `noCrashPoint` は、`src/main/storage/crash-point.ts` に置く（本番にも残る、型と空の関数だけ。環境変数は見ない）。中身の `createCrashPoint(env, kill?)` は `src/main/test-hooks/crash-point.ts`：`READER_TEST_CRASH_AT` が無い・空なら `noCrashPoint`、地点の名前なら、**その地点だけで** `kill` を呼ぶ関数を返す。地点の名前でない値（打ち間違い・大文字・前後の空白）は、`refused`（理由つき）で断る：打ち間違いのまま起動すると、強制終了が起きず、試験が「終わらなかった」ことに気づかないまま、別の結果を確かめてしまうため。`kill` の既定は、`process.kill(process.pid, 'SIGKILL')`（自分に `SIGKILL` を送る）。`exit` の処理も、`before-quit` も、書き込みの続きも、何も走らない。`src/main/index.ts` が、`if (__READER_TEST_HOOKS__)` の中で `createCrashPoint(process.env)` を呼び、`refused` のときは、`prepareTestBuild` と同じく、理由を標準エラーへ書いて、`EXIT_CODE_TEST_BUILD_MISUSE` で終了する。作った関数を、保存の処理へ渡す。本番は `noCrashPoint` を渡す（配線は M2-08e。取り込みの処理を、IPC につなぐ作業で、いっしょに行う）。地点を、実際の処理の中に置くのは、その処理を作るタスク（M2-08〜M2-10、M5-06）。 |
| 採らなかった案（強制終了の地点） | ① 保存の処理の中に、`if (__READER_TEST_HOOKS__) crashPoint('…')` と直接書く案。地点が増えるたびに、同じ判定を書き、Vitest（定数が定義されない）でも、定義を足す必要がある。判定は `index.ts` の 1 か所に置き、保存の処理には、関数を渡す（注入）。② `process.exit()` で終える案。`exit` の処理が走り、本物の強制終了（電源断・kill）と違うものを試すことになる。③ `process.abort()` で終える案。OS の異常終了の報告が出て、自動の試験を止めることがある（macOS）。`SIGKILL` は、報告が出ず、後始末が走らないことが、確実。 |
| IPC の処理の差し替え | 試験用ビルドだけの、IPC の処理を、試験が差し替える仕掛け（M2-05c2）。`src/main/test-hooks/ipc-handlers.ts` の `installIpcTest(globalThis, production)` が、**すべての経路**に処理を登録するための `handlers` と、`onUnexpectedError` を返す。登録する処理は、呼ばれると、①入力を `calls` に記録し、②試験が差し込んだ動き（`behaviors[経路名]`）があれば、その動き（`ok`：値を返す、`fail`：失敗の `Result` を返す、`throw`：例外を投げる）、なければ本番の処理（`production`）を呼び、③どちらもなければ `IO`（`detail`：`試験用ビルド：この経路の処理は、まだない`）の失敗を返す。試験の入り口は、main の `globalThis.__readerIpcTest`（`IPC_TEST_KEY`。列挙されず、書き換えられない）：`behaviors`（経路名 → 動き。試験が `app.evaluate` で差し込む）、`calls`（処理に届いた呼び出し `{ channel, input }`。古い順。送信元・引数・入力の検証で止まった呼び出しは入らない）、`errors`（`onUnexpectedError` が受けた `{ channel, message }`）。`src/main/index.ts` の `setUpIpc` が、`__READER_TEST_HOOKS__` が真のときだけ、本番の処理（いまは空）を渡して作り、`registerIpc` に渡す（本番のビルドでは、定数が偽に置き換わり、仕掛けは、バンドルから消える）。関数でなく、動きの名前を差し込む作りなのは、`app.evaluate` に渡す関数は、文字列にされて main に送られ、外の変数が見えないため |
| 採らなかった案（IPC の処理の差し替え） | ① 試験が、`ipcMain.handle` で直接登録する案：`registerIpc` を通らないので、送信元の検査と入力の検証が、本物の配線で確かめられない（M2-05c1 の試験は、窓口だけを確かめるために、この方法を使う）。② 試験用ビルドだけが、本番の経路とは別の経路（`test:echo` など）を登録する案：経路の契約（§6.2）に、本番に残らない経路を足すことになり、`registerIpc` が `IPC_INVOKE_CHANNELS` だけを登録する作りも崩れる。③ 試験用の処理が、本番の処理を、常に上書きする案：M2-07 以降の、本番の処理を通す実Electronの試験が、試験用の処理に置き換わってしまう。差し替えは、試験が、その試験の中で、経路を指して行う（差し込まなければ、本番の処理が動く）。 |
| 本番に残らないことの検査 | `scripts/build-modes.test.ts` が、本番と試験用の2つをビルドし、本番のバンドルに `READER_TEST_` で始まる名前が1つもなく、試験用のバンドルにはあることを確かめる。M2-04 で取り除いた、仮の置き場（`testDataRoot`）が、どちらのバンドルにも無いことも確かめる。本番の renderer の出力に、確認用のページ（`e2e-host`）が無く、試験用の出力にはあることも確かめる。止めた記録の置き場所（`__readerSecurityLog`）と、記録の関数（`installSecurityLog`・`createSecurityLog`）も、本番のバンドルに1つもなく、試験用の `main/index.js` にだけあることを確かめる（M1-05d。`pnpm test:scripts`）。IPC の処理の差し替えの置き場所（`__readerIpcTest`）と、仕掛けの関数（`installIpcTest`）も、本番のバンドルに 1 つもなく、試験用の `main/index.js` にだけあることを確かめる（M2-05c2）。配布物の側の検査は、PKG で足す（M3-18） |
| 起動の条件 | `READER_TEST_USER_DATA` が、空でない絶対パスでなければ、データフォルダに何も触れずに、標準エラーへ理由を書いて、終了コード 64（`EXIT_CODE_TEST_BUILD_MISUSE`）で終了する。最初の案は「環境変数があれば切り替える」だった。それだと、指定を忘れた試験が、既定のデータフォルダ（製品や開発のデータ、または Electron 共通の置き場所）を使ってしまう。試験用ビルドは、製品のデータを読み書きできない作りにする |
| 採らなかった案 | 環境変数だけで切り替える仕掛けを、本番にも残す案。本番のアプリが、環境変数ひとつで、データの置き場所を変えられてしまう。ビルド時の定数にして、本番のバンドルから消した |
| 採らなかった案（止めた記録） | 記録を、ファイルや IPC で、main の外へ出す案。本番に残る仕掛け（IPC の経路）が増える。記録は main の配列だけに置き、試験が `app.evaluate` で読む。置き場所の名前を `READER_TEST_` で始める案も採らなかった：その接頭辞は、環境変数の名前の決まりで、本番に出てはならない名前の目印（`scripts/build-modes.test.ts`）。ここは globalThis のキー |

#### 開発サーバーの扱い

開発サーバーのオリジン（`devServerOrigin`）は、`app.isPackaged` が `false` で、試験用ビルドでもないときだけ、環境変数 `ELECTRON_RENDERER_URL`（`DEV_SERVER_URL_ENV`。`electron-vite dev` が設定する）から決める。値が `http:`・`https:` のURLでなければ `null`。配布した `.app` と試験用ビルドでは、環境変数があっても見ず、常に `null`。最初の実装は、環境変数があれば、本番でも、そのURLを読み込んでいた。それだと、配布したアプリが、環境変数ひとつで、開発サーバーのオリジン（通信の遮断が許してしまうオリジン）の、任意のページを表示する。試験用ビルドが見ないのは、実Electronの試験が、本番と同じ経路（`app://ui`）を確かめるため（起動の補助も、この環境変数を外す。テスト計画書§2.1）。

### 7.2 セキュリティ設定

```ts
interface SecurityOptions {
  /** 開発時（pnpm dev）の、開発サーバーのオリジン（例：http://localhost:5173）。配布した .app と試験用ビルドでは null */
  devServerOrigin: string | null;
  /** 止めた・断ったことの受け口。試験用ビルドだけが渡す（本番では渡さず、何も起きない） */
  observer?: (event: SecurityEvent) => void;
}

type SecurityEvent =
  | { kind: 'request-blocked'; url: string; resourceType: string }
  | { kind: 'permission-denied'; permission: string; origin: string; phase: 'request' | 'check' }
  | { kind: 'navigation-blocked'; url: string; isMainFrame: boolean }
  | { kind: 'window-open-denied'; url: string };

/** セッションの設定：CSP、通信の遮断、権限 */
declare function installSecurity(session: Electron.Session, options: SecurityOptions): void;
/** webContents ごとの設定：遷移、新規窓。作られるすべての webContents に付ける（§7.1 の 4） */
declare function guardWebContents(contents: Electron.WebContents, options: SecurityOptions): void;
/** 外部リンクの検査。OSへ渡してよければ、解析したあとのURL（URL.href）を返す。だめなら null */
declare function parseExternalUrl(value: unknown): string | null;
/** IPC の送信元として信頼する画面の URL か（自アプリの `app://ui/…`。開発時だけ、開発サーバーのページも。§6.5） */
declare function isTrustedPageUrl(rawUrl: string, devServerOrigin: string | null): boolean;
/** 開発サーバーのオリジンを決める（§7.1「開発サーバーの扱い」）。決まらなければ null */
declare function resolveDevServerOrigin(input: {
  env: Readonly<Record<string, string | undefined>>;
  packaged: boolean;
  testBuild: boolean;
}): string | null;
```

| 対象 | 設定 |
|---|---|
| CSP | `session.webRequest.onHeadersReceived` で、`app:` の応答に、次のCSPを付ける（応答がすでに持つ `Content-Security-Policy` は、名前の大文字小文字を問わず、取り除いてから）：`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' blob:; img-src 'self' blob: data: app:; font-src 'self' blob: data: app:; connect-src 'self' app: blob:; media-src 'none'; object-src 'none'; frame-src 'self' blob:; base-uri 'none'; form-action 'none'`。カスタムプロトコルのハンドラも、自分の応答に同じヘッダを付ける（§7.3）。両方で付けるのは、どちらかが働かなくなっても、ヘッダが欠けないようにするため（実Electron 45.6.2 では、`protocol.handle` の応答にも `onHeadersReceived` が呼ばれることを確かめた。M1-05b）。開発サーバーの応答（`pnpm dev` のときだけ）には付けない。Vite が HTML に差し込むインラインのスクリプト（React の Fast Refresh）が、`script-src 'self'` で動かなくなるため。CSP の検証は、`app://ui` から読む `pnpm build:e2e` で行う。`style-src` の `'unsafe-inline'` は、いまは外せない（M1-05e の実Electronでの確認。foliate-js が差し込む `<style>` と、本のインラインのスタイルに要る。理由と、外すための条件は、下の「本文の sandbox・style-src・アクセシビリティ検査を、実Electronで確かめた結果（M1-05e）」と§16）。M1-05c の実Electronでの確認で、本文の `blob:` 文書が、このCSPを引き継ぐことが分かった。本の CSS は、foliate-js が `blob:` の URL の `<link rel="stylesheet">` にして読み込む。`style-src` に `blob:` が無いと、これが止まり、本の `@font-face` などの指定が効かず、F-09 の難読化フォントが使えなかった。そこで、`style-src` に `blob:` を足した（M1-05f、#85。CLAUDE.md 6 に従って、利用者に確認し、「足してよい」の回答を受けた）。足したのは `style-src` の `blob:` の1つだけで、`script-src` は `'self'` のまま。`'unsafe-inline'` は元からあるので、本のインラインのスタイル（`<style>`・`style` 属性）は、足す前から効く。`blob:` が増やすのは、本の CSS を `blob:` の URL から読む道だけで、本が使える書式の力は増えない。`blob:` の URL を作れるのはスクリプトだけで、本のスクリプトは `script-src 'self'` に止められる（F-10 で確かめた。M1-05d）。`img-src`・`font-src`・`connect-src`・`frame-src` には、すでに `blob:` がある。本の CSS の中の外部のフォントの宣言は、`font-src` が止める（F-10 で確かめた。M1-05f。下の「本文の隔離を、実Electronで確かめた結果（M1-05d）」）。本の CSS を `<style>` に埋め込む変換（#85 の案B）は、採らなかった（下の「あえてやらなかったこと」） |
| 通信の遮断 | `session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] })` で、次以外を取り消す（`{ cancel: true }`）：`new URL()` で解析できて、スキームが `app:`・`data:`・`devtools:` のもの。`blob:` で、埋め込まれたURL（`blob:app://ui/<uuid>` の `app://ui/<uuid>`）が自アプリ（下の「遷移」）のもの。開発時（`devServerOrigin` が `null` でないとき）だけ、開発サーバー（`http:`・`https:` と、ホットリロードの `ws:`・`wss:`。ホストとポートが一致するもの）。解析できないURLは取り消す。取り消したら、`observer` に `request-blocked` を渡す |
| 権限 | `setPermissionRequestHandler` は `callback(false)`、`setPermissionCheckHandler` は `false` を、常に返す。拒否するたびに、`observer` に `permission-denied` を渡す |
| 遷移 | `guardWebContents` が、`will-navigate` と `will-frame-navigate` で、遷移先が自アプリでなければ、`preventDefault()` で止める。自アプリとは、`app://ui/…`（開発時は、開発サーバーのオリジンも）。サブフレームでは、これに加えて、本文の読み込みに使う `blob:app://ui/…`、`about:blank`、`about:srcdoc`。比較は、`new URL()` で解析した、スキーム・ホスト名・ポート・認証情報で行い、文字列の前方一致では比べない（`app://ui.example/`、`app://ui@example/`、`http://localhost:51730/` のような抜け道を止める）。`app:` は、WHATWG の URL では `origin` が `'null'` になるので、`origin` では比べられない。止めたら、`observer` に `navigation-blocked` を渡す。メインフレームの遷移でも、Electron は先に `will-frame-navigate` を出し、これが止められると `will-navigate` を出さずにやめる（M1-05b で、Electron 45.6.2 の実機で確かめた）。両方に同じ判定を付けるのは、どちらかの出し方が変わっても、止まるようにするため |
| 新規窓 | `guardWebContents` が、`setWindowOpenHandler` で、常に `{ action: 'deny' }` を返す。外部リンクは renderer の明示操作から `shell:openExternal` で受ける。止めたら、`observer` に `window-open-denied` を渡す |
| 外部リンク | `shell:openExternal`（§6）は、`parseExternalUrl` が返したURLだけを `shell.openExternal` に渡す。`parseExternalUrl` は、文字列で、長さが `EXTERNAL_URL_MAX_LENGTH`（§13）以内で、`new URL()` で解析でき、スキームが `http:` か `https:` のときだけ、解析したあとの `href` を返す。元の文字列ではなく `href` を渡すのは、`new URL()` が取り除く改行・タブや、スキームの大文字小文字の違いを、OSに持ち込まないため |

#### 本文の隔離を、実Electronで確かめた結果（M1-05d）

悪意のある本 F-10（テスト計画書§3.6）を、本物の経路（`app://book` → foliate-js → `blob:` の iframe）で開いて確かめた。記録は `docs/spikes/SP-05.md`。

- **スクリプトは動かない**：本文の `blob:` 文書は、このCSPを引き継ぐ（SP-05 ⑦）。インラインの `<script>`、同梱のスクリプト（`blob:` の URL で読み込まれる）、イベント属性（`<body onload>`、段落の `onclick`）、`javascript:` のリンクは、すべて `script-src 'self'` に止められ、コンソールに違反の報告が出る。目印は、変数にも属性にも、1つも残らない。属性のイベントハンドラの違反は、クリックの時ではなく、文書を解析する時に報告される。
- **フォームの送信**：foliate-js が作る iframe の `sandbox` は、`allow-same-origin allow-scripts` だけ（`allow-forms`・`allow-popups` が無い）。フォームの送信は、この sandbox が止める（コンソールに出た報告は、sandbox の文言だった。sandbox が先に働く）。CSP の `form-action 'none'` と、main の遷移の遮断（上の「遷移」）も、同じ送信を止める設計だが、本物の経路では、先に働く sandbox の陰になり、単独では確かめていない。main の遮断が、単独で止めることは、CSP も sandbox も無い窓で確かめた。
- **外部リンク（`target="_blank"`）**：foliate-js は、本文の中のリンクのクリックを、本文の中で自分で受けて（`preventDefault()`）、外部のリンクなら、`external-link` を出す。この知らせが取り消されなければ、ホスト（画面。iframe の sandbox の外）で `window.open(href, '_blank')` を呼ぶ。この呼び出しを、上の「新規窓」の `setWindowOpenHandler` が断る（`observer` に `window-open-denied` が残る）。アダプタ（M3-06）は、`external-link` を必ず取り消し、`EngineEvent` の `external-link` に変えて、利用者の操作として `shell:openExternal` へ渡す（SEC-05）。取り消さないと、foliate-js の `window.open` と、main の遮断に頼る形になる。
- **`<meta http-equiv="refresh">`**：読み込みのあと、章の文書を外部のURLへ入れ替えようとする。入れ替えは、CSP の `frame-src 'self' blob:` が止める。ただし、止まった文書は、エラーのページ（`chrome-error://chromewebdata/`）になり、その章は読めなくなる。攻撃は止まるが、章が壊れる。本文の無害化（基本設計§8.1 層2）が、`meta http-equiv="refresh"` を取り除くかは、M3-06 で決める（§16）。
- **`observer` が数えるのは、main に届いたものだけ**：CSP や、iframe の sandbox が、main に届く前に止めた攻撃は、記録に入らない。本物の経路で記録に残るのは、`window.open` のように、main が最後に止めたものだけ。だから、本物の経路の「止めた」の確認は、受け口に要求も接続も届かないこと、目印が残らないこと、CSP などが出す違反の報告で行う。main の遮断が、それだけで働くことは、CSP も sandbox も無い窓（`data:` のページ）で確かめた。
- **ブラウザプロセスが自分で出す要求は、遮断の外にある**：`webRequest` の `onBeforeRequest` は、画面・本文・遷移の要求を見る。ブラウザプロセスが自分で出す要求は、見えない。Linux の試験用ビルドは、起動すると、スペルチェックの辞書（`https://redirector.gvt1.com/edgedl/chrome/dict/en-us-10-2.bdic`）を取りにいく。`observer` の記録は空のままで、要求は、取り消されずに、ネットワークへ出た（net log で確かめた。この環境では、プロキシが拒否した）。macOS は、OS のスペルチェックを使うので、辞書を取りにいかない。SEC-02 の「0件」を、`observer` の記録だけで数えないのは、このため。M1-05g（#87）が、Chromium の通信の記録（net log。起動引数 `--log-net-log=<ファイル>`）で、アプリ全体の外向きの要求を数える。net log は、ネットワークの層で記録するので、遮断をすり抜けた要求も、ブラウザプロセスが自分で出した要求も、見える。逆に、遮断が取り消した要求は、ネットワークの層に届く前に止まるので、net log に出ない（既定のセッションの `net.fetch`・`session.fetch`・`net.request` が `ERR_BLOCKED_BY_CLIENT` になり、受け口にも net log にも残らないことを、対照の試験で確かめた）。確かめた結果：起動から本（F-03）の表示まで、net log の外向きの URL は、Linux では辞書の取得の1件だけで、ほかは0件。macOS は、既知の差を持たない（1件でも出れば、試験が失敗する）。CI の `macos` ジョブが、毎回確かめる。
- **遮断は、既定のセッションにだけ掛かる**：別のパーティションのセッション（`session.fromPartition`）から出した要求は、遮断されずに、ネットワークへ出る（対照の試験で確かめた）。製品は、別のセッションを作らない。作って要求を出せば、net log の試験が、外向きの URL として見つける。
- **本の CSS は読み込まれ、その中の外部のフォントは止まる**（M1-05f。#85）：M1-05d の時点では、本の CSS 自体が `style-src` に止められ、外部のフォントの宣言まで届かなかった。`style-src` に `blob:` を足したあと（上の「CSP」）は、本の CSS（`blob:` の URL の `<link>`）が、違反の報告なしに読み込まれる。F-10 の第2章は、本の CSS の中で、外部のフォント（`font.woff2`）を宣言し、その書体を使う段落を持つ。本物の経路で、この宣言が読まれ、フォントの取得が `font-src` に止められる（コンソールに、`font-src` の違反の報告が出る）。受け口には、要求も接続も届かない。これも、CSP が、main に届く前に止める例なので、main の `observer` の記録には、残らない。

#### 本文の sandbox・style-src・アクセシビリティ検査を、実Electronで確かめた結果（M1-05e）

F-03 を、本物の経路（`app://book` → foliate-js → `blob:` の iframe）で開いて確かめた。記録は `docs/spikes/SP-05.md`（⑧⑨⑩）。

- **⑧ `sandbox` から `allow-scripts` を外しても、動く**：foliate-js が付ける `allow-same-origin allow-scripts` の iframe と、`allow-scripts` を外した iframe（`allow-same-origin` だけ）で、同じ本を開いて、同じ操作をし、結果が同じになることを確かめた。第1章の最初の段落が画面内に出る、プログラムによる選択（`Range` → `getSelection()` の文字列）、CFI（`view.getCFI`）、検索（「灯台」の件数が期待値と一致）、`goTo` と `next`、注釈の描画（`draw-annotation` で `Overlayer.highlight` の図形が1つ）、実際のマウスのクリックによる `show-annotation`（その CFI で出る）、実際のマウスのドラッグによる選択（同じ文字列が選ばれる）。外した側で、本文のスクリプトが止まることは、コンソールの報告が変わることで確かめる（インラインの `<script>` を足すと、付けたままは CSP の「Executing inline script violates …」、外した側は「Blocked script execution in 'blob:…' because the document's frame is sandboxed …」）。**外す**。外す作業は、M3-06 のパッチ。外した状態の試験は、M3-06 のエンジン契約試験が引き継ぐ。
- **外すには、foliate-js のパッチが要る**：`sandbox` は、foliate-js が `paginator.js`・`fixed-layout.js` に、`allow-same-origin allow-scripts` と直接書いている。`vendor/foliate-js/` は直接編集しない（CLAUDE.md 5）ので、`patches/foliate-js/` にパッチを置く。確認用のページの試験は、初期化スクリプトで `Element.prototype.setAttribute` を差し替え、iframe の `sandbox` の値から `allow-scripts` を取り除いて、外した状態を作った（foliate-js も製品のコードも変えていない。試験の中だけ）。
- **`allow-scripts` を外すと、本文の window のタイマーが動かない**：外した本文の window では、`setTimeout` と `requestAnimationFrame` に渡した関数が、呼ばれない（呼ばれなかった関数ごとに、「Blocked script execution in 'blob:…' because the document's frame is sandboxed …」の報告が、すぐに出る。ホストの世界から、本文の window の `setTimeout` へ渡しても、同じだった。これは、試験にはしていない、探りの実験の結果）。マイクロタスク（`Promise`）は動く。付けたままの本文では、どちらも呼ばれる（`sp05-sandbox.spec.ts` の、腕ごとの試験⑥）。**アダプタ（M3-06）は、本文の window のタイマーを使わない**。本文の中へ入れて動かす道具（axe-core など）は、タイマーを使うと、終わらなくなる（⑩）。`frame.evaluate`（CDP の評価）そのものは、外した本文でも動く。
- **`allow-scripts` の無いフレームでの、Playwright の落とし穴**：ボタンを押したままの `page.mouse.move()` は、Playwright が、ドラッグを横取りするために、全フレームへスクリプトを入れて動かそうとするので、`allow-scripts` の無いフレームがあると、いつまでも終わらない（マウスの動きごとに、コンソールに「Blocked script execution … the document's frame is sandboxed」が出る）。`mouse.down`・`mouse.up`・`dblclick` は動く。ドラッグは、CDP の `Input.dispatchMouseEvent`（`mousePressed`、`buttons: 1` の `mouseMoved` を何度か、`mouseReleased`）で行う（補助 `tests/e2e/support/cdp-mouse.ts`）。`frame.evaluate`（CDP の評価）は、sandbox にも CSP にも止められない。
- **⑨ `style-src 'unsafe-inline'` は、いまは外せない**：確認用のページに、`style-src 'self'` だけのメタの方針を重ねて（`csp=`。§7.1）F-03 を開くと、本の組みが崩れる。列の幅が決まらず（`getComputedStyle(html).columnWidth` が `316px` から `auto`）、ページ数が7から3に減り、第1章の最初の段落の幅が 316px から 800px になる。この段落は、画面内に出たままなので、「画面内にあるか」だけでは、崩れが見えない。コンソールに「Applying inline style violates …」が出る（foliate-js の `<style>` の差し込み）。本のインラインのスタイル（`style` 属性、`<style>` 要素）も止まって効かない（重ねない側は、どちらも効く）。重ねた `style-src 'self'` は、`blob:` も許さないので、本の CSS の `<link>` も止まる（探りで確かめた。試験にはしていない）。ページ数の差には、本の CSS が効かなくなる分も入る。重ねない側のページ数は、M1-05f（`style-src` に `blob:` を足した）の前は6で、本の CSS（F-03 の `line-height: 1.8`）が効くようになって、7になった。列の幅と段落の幅は、前も後も同じ。
- **外すための条件**：foliate-js が `<style>` を差し込む場所（`paginator.js` の殻の `<style>`、本の文書の `createElement('style')`、`epub.js` の `style` 属性の書き換え）を、CSSOM（`new CSSStyleSheet()` と `adoptedStyleSheets`）に変えるパッチ。CSSOM の経路は、`style-src 'self'` だけでも、違反の報告なしに効くことを確かめた（ホストの側から、本文の文書へ `adoptedStyleSheets` で入れた色が、計算済みスタイルに出る）。パッチ全体の確認は、していない（foliate-js のコードを読んだだけ）。さらに、本のインラインのスタイルを、変換して残すか、捨てるかの決定が要る。得られるのは、スタイルのインラインの禁止だけで、外部の画像・CSS・フォントの取得は、`img-src`・`font-src`・`default-src` などが止める（F-10 の先読みは、`'unsafe-inline'` があっても止まった。M1-05d）。**いまは外さない。** 外すかは、M3-06 で、パッチの費用と一緒に決める（§16）。`style-src` に足した `blob:`（M1-05f、#85）は、`'unsafe-inline'` の代わりにならない（foliate-js の `<style>` と、本のインラインのスタイルは、インラインのまま残る）。この確認では、重ねた方針（`style-src 'self'`）が、`blob:` も止めるので、本の CSS（`blob:` の `<link>`）も、重ねた側では効かない。
- **⑩ 本文（iframe の中）のアクセシビリティ検査は、ホストの世界で axe-core を動かし、`window` だけを本文のものにして走らせる**：`@axe-core/playwright` の `AxeBuilder` は、本文には使えない。(1) 既定の動かし方は、`browserContext.newPage` を呼ぶので、Electron では `Target.createTarget: Not supported` で失敗する。(2) `setLegacyMode()` なら、Electron でも動くが、本文は見えない（見えたのはホストの要素だけ）。本文は、foliate-js の閉じた shadow root（`mode: 'closed'`。`view.js`・`paginator.js`・`fixed-layout.js`）の中の iframe にあり、`foliate-view.shadowRoot` は `null`。同じ検査が、普通の開いた同一オリジンの iframe は見つけることを、対照で確かめた。普通の Chromium（エンジン契約試験の環境）でも、本文は見えない。axe-core を、本文のフレームの中へ入れて動かす方法（`frame.evaluate(axe.source)` のあと `axe.run`）は、`allow-scripts` を付けたままなら動くが、外すと、終わらない（`axe.run` がタイマーを使い、外した本文では、タイマーが動かない。上の項）。M3-06 で外すので、採らない。**決めた方法**：axe-core の `axe.source`（文字列）を、`(function (window) { … })(<本文の window>)` で包んで、ホストの世界で評価する（本文の window は、`e2eHost.view.renderer.getContents()[0].doc.defaultView`）。axe-core は、`window` を本文のものとして、本文の文書を見るが、タイマーは、ホストの世界のものを使うので、`allow-scripts` の有無によらず終わる。走らせるのも、ホストの世界から、`<本文の window>.axe.run(<本文の文書>, { runOnly: … })`。本文の文書を、ホストの世界へ普通に入れた axe-core へ渡すと、世界をまたいで `instanceof Node` が合わず、「axe.run arguments are invalid」で失敗する（包んで入れるのは、このため）。補助は `tests/e2e/support/axe-book.ts` の `analyzeBook(window, options)`（確認用のページの `e2eHost` に頼る）。F-03 の第1章の最初のページは、`color-contrast` が、見出しと段落（`#ch-1`、`#p-1-1` など）で合格する（黒に白、21:1）。対象は、そのとき見えている範囲の要素だけで、最初のページに入らない段落（第1章の最後の段落 `#p-1-24`）は、結果に出ない。ページを移りながら走らせる仕組みは、M3-10。ホストの画面（アプリの UI）は、普通の Chromium の UI 試験で、`AxeBuilder` の既定で検査する（M3-02・M3-10）。
- **本文の検査で気をつけること**：①本文の文書の背景は、透明のまま。文字を白にしても、違反は出ず、`incomplete`（判定できなかったもの。`equalRatio`：文字も背景も #fff、比 1）に出る。だから、**`violations` と `incomplete` の両方が0件**を条件にし、検査の前に、本文の文書の背景を、テーマの不透明な色にする（暗い背景 `#101010` に白い文字は合格した）。その暗い背景で、ブラウザの既定のリンク色（`#0000ee`）は 2.02:1 の違反になった。テーマで、リンクの色も指定する（M3-10）。②低い対照（`color:#777; background:#888`）は、違反（比 1.26）として捉える。③注釈の塗り（`Overlayer`）は、ホストの殻の中の SVG で、本文の文書の外にあるので、本文のフレームの検査には映らない（暗い塗りを、黒い文字の上に重ねても、本文の検査は 21:1 のまま合格する）。注釈の塗りの比は、塗りの色と本文の背景色の、計算済みの値から計算する別の方法で測る（M3-10）。

あえてやらなかったこと。
`installSecurity` に `webContents` の守りまで持たせる案（設計書の初版の署名）。遷移と新規窓は、セッションではなく `webContents` の設定で、`session` から `webContents` を引けない。`app.on('web-contents-created')` が要り、`app` を偽物にして試験するより、`webContents` を受ける関数に分けて、1つずつ試験するほうが、簡単で確かだった。
`app:` を `ui`・`book`・`cover` のホストだけに絞る遮断。ハンドラが、ほかのホストに 404 を返すので、遮断を二重にしても、守れるものが増えない。
`devtools:` の応答にCSPを付けること。DevTools の画面は、それ自身の方針で動く。
遮断のフィルターを `<all_urls>` 以外にすること。`<all_urls>` で `app:` の要求も届くことは、実Electron 45.6.2 で確かめた。外へ出られるスキーム（`http:`・`https:`・`ws:`・`wss:`）は、すべてこのフィルターに入る。
`style-src` の `'unsafe-inline'` を、いま外すこと。foliate-js のパッチと、本のインラインのスタイルの扱いの決定が要り、得られるのは、スタイルのインラインの禁止だけ（外部の取得は、ほかのディレクティブが止める）。
`style-src` を狭めた動きを確かめるために、製品の CSP を、試験のあいだだけ変えること（CLAUDE.md 6）。確認用のページに、メタの方針を重ねる口を足し、狭める方向だけを試した。`style-src` に `blob:` を足す変更（#85）は、試験のあいだだけではなく、製品の CSP として、利用者の判断のあとに、M1-05f で入れた。
本の CSS を、`<style>` に埋め込む変換（#85 の案B）。`url()`・`@import`・`@font-face` の相対のURLを、自前で解決して書き換えることになり、foliate-js が本の資源を読む流れ（M3-06 のアダプタ）にも、手が入る。`'unsafe-inline'` は、すでにあるので、`blob:` を足しても、本が使える書式の力は増えず、この変換の費用に見合う得がない。
本文のアクセシビリティ検査に、`AxeBuilder` の既定や `setLegacyMode()` を使うこと。Electron では、前者は動かず、後者は本文が見えない。
本文のアクセシビリティ検査のために、foliate-js の閉じた shadow root を、試験のあいだだけ開くこと（`attachShadow` の差し替えなど）。本番と違う作りを確かめることになる。

### 7.3 カスタムプロトコル

```ts
/** app の準備完了前に呼ぶ（§7.1 の 3） */
declare function registerAppScheme(protocol: Pick<Electron.Protocol, 'registerSchemesAsPrivileged'>): void;
/**
 * 準備完了後に呼ぶ（§7.1 の 4）。dataRoot は、有効世代のフォルダ（ReaderData/sets/<世代ID>）を返す。
 * 実体は、`DataFolderHolder.generationRoot`（§7.1。M2-04）。開けていないとき（開く前・開けなかったとき）は、例外を投げる。
 * 世代が替わる（復元）ので、要求のたびに呼ぶ。
 */
declare function installAppProtocol(
  protocol: Pick<Electron.Protocol, 'handle'>,
  ctx: { dataRoot: () => string; appRoot: string },
): void;
/** installAppProtocol の中身。Electron に依存しない（試験は、これを呼ぶ） */
declare function createAppRequestHandler(ctx: {
  dataRoot: () => string;
  appRoot: string;
}): (request: { url: string; method: string }) => Promise<Response>;
```

- スキームの権限：`protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }])`。`bypassCSP` は付けない。`standard` と `secure` は、`app://ui` を安全なオリジン（Web Crypto が使える。基本設計§4.4）にするため、`supportFetchAPI` は `fetch` のため。`corsEnabled` は、画面（`app://ui`）から `app://book/<bookId>` を `fetch` するため：ホスト名が違うので、別オリジンの取得になる。実Electron 45.6.2 で、設計書の初版の権限（`corsEnabled` なし）だと、この `fetch` は「Failed to fetch」で失敗し、応答に `Access-Control-Allow-Origin: app://ui` を付けても直らず、`corsEnabled: true` で通ることを確かめた（M1-05b）。`corsEnabled` は、`app:` の内容を、どのオリジンの文書からも読めるようにする。読まれて困る内容（利用者の本）は `app:` だけにあり、`app:` を読める文書は、通信を遮断したセッションの中（`app://ui` と、本文の `blob:app://ui/…`）にしかなく、本文のスクリプトは CSP が止める（§7.2）。
- 経路（判定は、URLのホスト名。クエリ文字列とフラグメントは見ない）：
  - `app://ui/<path>`：アプリのUI（ビルド済みの renderer。`appRoot`）。
  - `app://book/<bookId>`：有効世代の `books/<bookId>/book.epub`。
  - `app://cover/<bookId>`：有効世代の `books/<bookId>/cover.<拡張子>`。拡張子は、`COVER_EXTENSIONS`（§13。`jpg`、`jpeg`、`png`、`gif`、`webp`）の順に探して、最初にあるもの。表紙の保存名は、取り込み（M2-08）が決める。そのとき、この定数を使い、一覧を食い違わせない。
- 処理の順序（すべての経路）。1〜5 は、ファイルに触れない判定で、Node に依存しない関数（`parseAppRequestUrl`）にする。PT は、これを確かめる。6〜7 が、実際のファイルを調べる部分で、MT が確かめる：
  1. メソッドが GET・HEAD 以外なら 405（`Allow: GET, HEAD`）。
  2. `new URL()` で解析する。解析できなければ 400。
  3. ホスト名が `ui`・`book`・`cover` のどれでもなければ 404。ホスト名の大文字小文字は区別する（`UI` は 404）。ポートか認証情報がある（`app://ui:8080/`、`app://ui@x/`）ものも 404。
  4. パスをデコードする（`decodeURIComponent` を1回だけ。2回デコードすると、`%252e` が `.` になる）。デコードできない、NUL を含む、は 400。デコードしたパスを `/` で分けた区切りに、`.` か `..` が1つでもあれば 403（外へ出ようとする要求。URL の解析が `.`・`..` を消すので、画面はこの形では要求しない。`%2e%2e%2f` のように、デコードして初めて現れる形を止める）。空の区切り（`//`、末尾の `/`）か、`\` を含む区切りが1つでもあれば 400（`\` は、macOS では区切りではないが、拒む）。
  5. `ui` は、区切りが0個（`app://ui/`。ルート自身）なら 404。`book`・`cover` は、区切りが1個で、bookId の規則（§4.1。`BOOK_ID_PATTERN`）に合わなければ 400。合えば、`books/<bookId>/book.epub`（`cover` は `books/<bookId>/cover.<拡張子>`）を、`dataRoot()` の下の相対パスにする。
  6. `fs.realpath` で、ルートと対象の、シンボリックリンクを解決し、解決した対象が、解決したルートに `path.sep` を足したもので始まらなければ 403。ルートも解決して比べるのは、ルートがシンボリックリンクの下にあるとき、解決していないルートと比べると、正しい要求を 403 にしてしまうため（macOS では `/var` が `/private/var` への別名で、`os.tmpdir()` もそこを通る）。読むのは、解決したあとのパス。
  7. ファイルでなければ（ない、フォルダ、リンクが切れている・ループ、名前が長すぎる）404。
  - `dataRoot()` が例外を投げたら 503（データフォルダが使えない。開けなかったとき〔§7.1〕や、案内画面のとき）。上のどれでもない読み取りの失敗は 500。応答の本文に、パスや例外の文面は入れない。
- 応答：`Content-Type`（下の表）、`Content-Length`、`X-Content-Type-Options: nosniff`、§7.2 のCSP。エラーの応答（`text/plain; charset=utf-8`）にも同じヘッダを付ける。HEAD は、本文なしで、同じヘッダを返す。

| 経路・拡張子 | Content-Type |
|---|---|
| `book` | `application/epub+zip` |
| `cover`・`ui` の `.png` `.jpg` `.jpeg` `.gif` `.webp` `.ico` `.svg` | `image/png`、`image/jpeg`、`image/jpeg`、`image/gif`、`image/webp`、`image/x-icon`、`image/svg+xml` |
| `ui` の `.html` | `text/html; charset=utf-8` |
| `ui` の `.js` `.mjs` | `text/javascript; charset=utf-8` |
| `ui` の `.css` | `text/css; charset=utf-8` |
| `ui` の `.json` `.map` | `application/json; charset=utf-8` |
| `ui` の `.woff2` `.woff` `.ttf` `.otf` | `font/woff2`、`font/woff`、`font/ttf`、`font/otf` |
| それ以外 | `application/octet-stream` |

あえてやらなかったこと。
ホストを `ui` ひとつにして、`app://ui/book/<bookId>` にする案。同一オリジンになり、`corsEnabled` が要らない。ただし、UI のファイルと書籍の経路が同じ名前の空間に入り、経路を足すたびに、UI のファイル名と衝突しないことを確かめる必要がある。経路名を変える設計書への影響（基本設計§4.4 ほか）も大きい。
Range 要求（部分取得）への対応。いまの用途（本全体を `fetch` して Blob にする）に要らない。音声・動画は CSP が `media-src 'none'` で止める。
ファイルの読み込みに、Electron の `net.fetch(file://…)` を使う方法。`net` は Electron の中でしか動かず、MT で試験できない。UI のファイルは `fs.readFile`（asar の中も読める。`fs.promises.realpath`・`stat` も、asar の中の経路で動く）、本と表紙は、大きいので、ストリームで返す（`new Response(Readable.toWeb(createReadStream(…)))`）。どちらも、M1-05b で、Electron 45.6.2 の実機で確かめた（`app.asar` から起動し、3 MB の本を `app://book/…` で返して、画面側で SHA-256 が一致すること、`HEAD` が長さだけを返すこと、読みかけの `fetch` を中断しても main が落ちないこと）。パッケージ後の `.app` は、ヒューズで Playwright から起動できない（環境構築・ビルド手順書§4.3）ので、この確認は、M1-05b では実験に留まる。自動試験にするのは M3-18（`out/` を `app.asar` にして、ヒューズの前の Electron で起動する）。
`path.resolve` した結果が、ルートの下にあるかの、字句だけの検査。手順4が、`.`・`..` と、区切りが空の名前を断るので、組み立てた相対パスは、字句の上でルートの外へ出られない。残る抜け道はシンボリックリンクだけで、字句の検査では見えず、手順6が見る。見えない検査を足しても、守れるものが増えない（最初の案は、この検査を手順4に置いていた）。
確かめたあとの、リンクの差し替え（確認と読み込みの時間差）の防止。データフォルダは利用者だけが書ける。読むのは、解決したあとのパスで、確かめたものを読む。
SVG の表紙。スクリプトを含みうる文書で、`<img>` で表示するぶんには動かない（CSP も止める）が、直接開かれたときの考慮が要る。取り込み（M2-08）が SVG の表紙を保存すると決めたときに、足す。

### 7.4 終了時の保存待ち

```mermaid
sequenceDiagram
    participant OS as macOS
    participant M as main
    participant R as renderer
    OS->>M: 終了要求（before-quit）
    M->>M: 終了を一旦止める
    M->>R: lifecycle:flushRequest
    R->>R: 保留中の位置・入力中の注釈を保存
    R-->>M: lifecycle:flushDone（結果）
    alt 成功、または時間切れ
        M->>OS: 終了を続ける
    else 未保存がある
        R-->>R: 未保存の選択肢を表示（基本設計§6.4）
    end
```

時間切れは `FLUSH_TIMEOUT_MS`（§13）。時間切れのときも、確定済みのデータは失われない（保存は原子的）。

#### main の側（M2-06b）

場所：`src/main/lifecycle/quit-flush.ts`。Electron に依存しない（`webContents.send`・`app`・ウインドウは、呼ぶ側が渡す）。2 つの部品。

```ts
/** 画面に、保存を頼む（`lifecycle:flushRequest`）。応え（同じ `requestId` の `lifecycle:flushDone`）を待つ */
interface FlushCoordinator {
  request(): Promise<'done' | 'timeout' | 'no-window'>;
  /** `lifecycle:flushDone` の処理（IPC に登録する）。成功を返す（知らない `requestId` は無視する） */
  readonly handlers: Pick<IpcHandlers, 'lifecycle:flushDone'>;
}
declare function createFlushCoordinator(deps: {
  send(payload: { requestId: number }): boolean; // 画面へ送る。ウインドウがない・壊れているときは false
  timeoutMs: number;                              // FLUSH_TIMEOUT_MS
  timer?: { set(callback: () => void, ms: number): unknown; clear(handle: unknown): void };
}): FlushCoordinator;

/** 終了の関門。終了の要求（`before-quit`）と、ウインドウを閉じる操作（`close`）の、どちらも、ここを通す */
interface QuitGate {
  guard(event: { preventDefault(): void }, proceed: () => void): void;
}
declare function createQuitGate(deps: {
  flush: () => Promise<unknown>;     // `FlushCoordinator.request`
  drain: () => Promise<void>;        // 書き込みのキュー（§6.5 の `queue.drain()`）。束が使えないときは、すぐ終わる
  timeoutMs: number;                 // FLUSH_TIMEOUT_MS
  onError?: (error: unknown) => void;
  timer?: …;                         // `createFlushCoordinator` と同じ
}): QuitGate;
```

- **`request()`：** 1 から増える `requestId` を作って `send` する。`send` が `false` なら `'no-window'`（待たない）。同じ `requestId` の `lifecycle:flushDone` が届けば `'done'`、`timeoutMs` で届かなければ `'timeout'`。古い依頼への応えは、無視する。
- **`guard(event, proceed)`：** 状態は 3 つ（`idle`・`flushing`・`done`）。`idle` のとき：`event.preventDefault()` で終了（または、ウインドウを閉じること）を止め、`flushing` にして、①`flush()` を `timeoutMs` まで待つ、②`drain()` を `timeoutMs` まで待つ（①の失敗・時間切れ・例外でも、②へ進む）、③`done` にして `proceed()` を呼ぶ。`flushing` のとき：`preventDefault()` だけ（2 回目の要求は、先の待ちに任せる）。`done` のとき：何もしない（要求は、そのまま通る）。例外・失敗は、`onError` に渡して、終了を続ける（終了を、保存の失敗で止めない）。
- **配線（`src/main/index.ts`）：** `app.on('before-quit', (event) => gate.guard(event, () => app.quit()))` と、メインウインドウの `close`（`(event) => gate.guard(event, () => window.close())`）。ウインドウを閉じる操作（赤いボタン）は、`window-all-closed` → `app.quit()` の前に、画面が先に壊れるので、`before-quit` だけでは、保存を頼めない。`lifecycle:flushDone` の処理は、`createProductionHandlers` に足す。
- **画面の側（M2-06c）：** 組み立ての根（`src/renderer/main.tsx`）が、`mountApp` のあと、`readerApi.lifecycle.onFlushRequest` に、位置の保存の確定（`ReaderService.flush`。本を開いていなければ、何もせず成功）を登録する。登録する処理は、`createFlushHandler(service)`（`src/renderer/application/services/flush-handler.ts`）が作る：`flush` の結果が失敗なら、例外を投げる（preload は、応えない。main は、時間切れで終える。§6.3 の「あえてやらなかったこと」）。成功なら、何も返さず終わる（preload が `lifecycle:flushDone` で応える）。窓口がない（`window.readerApi` が `undefined`。Vite 開発サーバー上の UI 試験と `pnpm dev:web`）ときは、登録しない。
  - **あえてやらなかったこと：** 失敗を、`lifecycle:flushDone` の内容で main に伝えること（未保存の選択肢は M5。いまは、失敗しても終える）。保存のほかに、入力中の注釈の確定（注釈は M4）。登録の取り消し（画面は、アプリの終わりまで 1 つで、取り消す場面がない）。
- **あえてやらなかったこと：** 保存の待ちを、終了の確認ダイアログにすること（利用者に、待たせる理由がない）。待ちの上限を、全体で 1 つにすること（①と②は、別の相手を待つので、それぞれに上限を置く。最悪でも `FLUSH_TIMEOUT_MS` の 2 倍）。`flushDone` が来ないときの、画面の強制終了の前の追加の待ち。待ち中の `close` を、あとから足して数えること（`flushing` の間は、先の待ちが終われば、ウインドウは閉じる）。保存に失敗したときの、終了の取りやめ（基本設計§6.4 の未保存の選択肢は、M5。いまは、失敗を `onError` に渡して、終える）。

preload の側（M2-05c1）：画面が登録した保存の処理（`lifecycle.onFlushRequest`）が、すべて終わったとき（何も登録がないときも）に、`lifecycle:flushDone`（`{ requestId }`）で応える。どれかが失敗したときは、応えない（§6.3）。main の側の待ち（`before-quit` を止める、時間切れ）は M2-06。

## 8. 保存（main/storage）

### 8.1 データフォルダ

`<userData>/ReaderData/`。レイアウトは基本設計§6.3。`userData` は macOS では `~/Library/Application Support/<productName>/`。

**実装の決まり（M2-03a。場所：`src/main/storage/`）：**

- **ファイルの置き場所：** `data-layout.ts`（名前とパスの組み立て）、`data-files.ts`（保存ファイルの型と検査）、`data-folder.ts`（`openDataFolder`）。
- **名前：** `active.json`・`sets/`・`work/`（取り込み・復元の作業領域。基本設計§6.4。データフォルダと同じボリュームに置くため、`ReaderData/` の直下。起動時に、中身を消す〔§8.5 の 3。M2-03b〕）。世代の中は、`meta.json`・`library.json`・`settings.json`・`books/<bookId>/`・`userdata/<bookId>.json`。
- **世代のフォルダは、`GenerationId` の規則（§4.1）に合う名前だけ。** 規則に合わない名前（Finder が作る `.DS_Store`、利用者が置いた別のフォルダ）は、世代と見なさない。
- **保存ファイルの形：** §4.5 のとおり。JSON は、インデント 2 で書き、末尾に改行を付ける（利用者が Finder で見ても読める）。型は `ActiveFile`・`MetaFile`・`LibraryFile`（`{ schemaVersion, books: Book[] }`）。検査は、`parseActiveFile`・`parseMetaFile`・`parseLibraryFile`・`parseBook`。どれも、信頼できない入力として、`unknown` を受け、型・範囲・形を調べ、既知の項目だけを持つ新しいオブジェクトを返す（知らない項目は、捨てる）。失敗は `ValidationError` で、`detail` に、どの項目かの種類だけを書く（値は入れない）。
- **`parseBook` の規則：** `id` は `parseBookId`。`title`・`originalFileName` は文字列（空でもよい）。`authors` は文字列の配列。`language` は文字列か `null`。`pageProgressionDirection` は `ltr`・`rtl`・`default`。`coverPath` は `null`、または `books/<id>/cover.<拡張子>`（`<id>` は、その本の `id`。拡張子は `COVER_EXTENSIONS`）。`fileSize` は 0 以上の安全な整数。`importedAt` は `IsoDateTime`、`lastOpenedAt` は `IsoDateTime` か `null`。`parseLibraryFile` は、同じ `id` が 2 件あれば断る。
- **版の検査（`schemaVersion`）：** 整数で、1 以上。`SCHEMA_VERSION`（§13）より大きければ、`SCHEMA_UNKNOWN`（アプリが知らない版。形も知らないので、ほかの項目は見ない）。それ以外で、`SCHEMA_VERSION` より小さい版は、移行（§8.7）の対象。初版は版 1 だけで、移行は 0 件なので、いまは起きない。
- **あえてやらなかったこと：** `Book` の項目を、見つからない・形が違うときに補って読むこと（壊れた索引を、黙って直さない。読めなければ、何も変えずに、失敗を返す〔§8.5〕）。日付の暦の検査。`settings.json` の検査（読み書きする M2-10a が足す）。`userdata/<bookId>.json` の検査（`parseUserDataFile`）は、M2-10b が足した（§8.4）。

### 8.2 原子的な書き込み

```ts
declare function writeFileAtomic(path: string, data: string | Uint8Array): Promise<Result<void, AppError>>;
```

1. 同じフォルダに一時ファイル（`.<名前>.<乱数>.tmp`）を作る。
2. 書き込み、`fsync` する。
3. `rename` で置き換える。
4. フォルダを開いて `fsync` する【推測：macOSでの効果は限定的だが害はない】。
5. 失敗したら一時ファイルを消し、`ENOSPC` は `DISK_FULL`、`EACCES`・`EPERM` は `PERMISSION_DENIED`、それ以外は `IO` を返す。

`.bak` は持たない。世代方式（§8.6）と原子的な置き換えで一貫性を保つ【推測：基本設計v0.2の「古い `.bak` を単独で復活させない」に合わせた】。

**実装の決まり（M2-02。場所：`src/main/storage/atomic-write.ts`）：**

- **ファイルの操作は、差し替えられる形にする。** `writeFileAtomic(path, data, fs?)` の第3引数 `fs` は、次の4つの操作を持つ（`AtomicFs`）。省くと、`node:fs/promises` で動く実装（`nodeAtomicFs`）を使う。試験は、書く・`fsync`・`rename` などの、どの段階でも、失敗を起こせる（MT の失敗注入。テスト計画書§5.15）。
  ```ts
  interface AtomicFileHandle {
    write(data: string | Uint8Array): Promise<void>;   // 文字列は UTF-8 で書く
    sync(): Promise<void>;                              // `fsync`
    close(): Promise<void>;
  }
  interface AtomicFs {
    createExclusive(path: string): Promise<AtomicFileHandle>;  // 新しいファイルを作って開く。同じ名前がすでにあれば失敗する（`wx`）
    rename(from: string, to: string): Promise<void>;
    remove(path: string): Promise<void>;
    syncDirectory(path: string): Promise<void>;                 // フォルダを開いて `fsync` し、閉じる
  }
  ```
- **一時ファイルの名前：** `.<名前>.<16桁の16進の乱数>.tmp`（`名前` は、置き換え先のファイル名。乱数は `crypto.randomBytes(8)`）。置き換え先と同じフォルダに作る（`rename` が、同じ装置の中で完結するため）。同じ名前がすでにあれば（`EEXIST`）、作り直さず、失敗（`IO`）にする（64 ビットの乱数が重なることは、起きない）。
- **一時ファイルの名前の見分けかた：** `isAtomicTempName(name)`（`atomic-write.ts` から出す）は、`^\..+\.[0-9a-f]{16}\.tmp$` に合う名前だけを `true` にする（先頭が `.`、末尾が `.<16桁の16進>.tmp`。桁数は、乱数のバイト数の 2 倍）。起動時の回収（§8.5）が、残った一時ファイルを見つけるのに使う。
- **順序：** 作る → 書く → `fsync` → 閉じる → `rename` → フォルダを `fsync`。閉じるのは `rename` の前（開いたままの一時ファイルを置き換えない）。
- **失敗したとき：** 置き換えの前なら、一時ファイルを閉じ（閉じていなければ）、消す。消せなくても、元の失敗を返す（消す失敗で、元の失敗を隠さない）。置き換え先のファイルは、置き換えの前の失敗では、変わらない。
- **失敗の種類：** 例外の `code` が `ENOSPC` なら `DISK_FULL`、`EACCES`・`EPERM` なら `PERMISSION_DENIED`、それ以外（`code` のない例外も）は `IO`。`detail` には、`code` の文字列だけを入れる（`code` のない例外は `UNKNOWN`）。パスは入れない（ログに、利用者名などが残らないように）。
- **フォルダの `fsync` が失敗したら、成功を返す。** 置き換えは済んでいて、電源が落ちたときに戻っても、古い完全な中身が残るだけで、壊れた中身にはならない（耐久性が、1回分、弱くなるだけ）。【決定（M2-02）：この `fsync` は、効果が限られる（上の【推測】）ので、失敗を書き込みの失敗にしない】
- **あえてやらなかったこと：** 親フォルダを作ること（`ENOENT` は `IO`。データフォルダの用意は M2-03）。同じパスへの同時の書き込みを直列にすること（呼ぶ側が、§8.3 の `WriteQueue` で直列にする。直列にしなくても、`rename` が原子的なので、置き換え後の中身は、どれか1つの書き込みの、完全な中身になる）。一時ファイルを `0o600` で作ること（既定の権限のまま。データフォルダは、利用者のホームの下）。実Electronの試験用の環境変数（`READER_TEST_FS_FAIL`。テスト計画書§7.3）での失敗注入（容量不足・権限不足の E2E〔M4-06〕が、この `AtomicFs` の差し替えの上に足す）。

### 8.3 書き込みの直列化

```ts
interface WriteQueue {
  /** 同じキー（例：'library'、'userdata:<bookId>'）の処理を順番に実行する */
  run<T>(key: string, task: () => Promise<T>): Promise<T>;
  /** 全キーの処理が終わるのを待つ（終了・バックアップ前） */
  drain(): Promise<void>;
}
```

`library.json` の更新、本ごとの `userdata` の更新は、それぞれのキーで直列化する。復元の間は全キーを止める（`BUSY` を返す）。

**実装の決まり（M2-02。場所：`src/main/storage/write-queue.ts`。`createWriteQueue(): WriteQueue`）：**

- **同じキーの処理は、呼んだ順に、1つずつ。** 前の処理が、成功でも失敗でも、終わってから、次を始める。違うキーの処理は、互いを待たずに動く。
- **`run` は、処理の結果を、そのまま呼んだ側へ返す。** 処理が値を返せば、その値。処理が拒否されても、その場で例外を投げても、同じ例外で、`run` が拒否される。失敗した処理は、同じキーのあとの処理を止めない。
- **`drain()` は、呼んだ時点で動いている処理と待っている処理が、すべて終わるのを待つ。** 待つあいだに足された処理も待つ（終わった時点で、どのキーにも、処理がない）。処理が失敗しても、`drain` は拒否されない（失敗は、その処理を呼んだ側が受け取る）。処理がなければ、すぐ終わる。
- **空になったキーの記録は、残さない。** 本ごとのキー（`userdata:<bookId>`）が、使い終わっても、記録として残り続けない。
- **あえてやらなかったこと：** 処理の中から、同じキーに処理を足して、終わりを待つこと。足した処理は、いまの処理が終わってから動くので、いまの処理が終わらず、止まる（検出はしない。呼ぶ側が避ける）。全キーを止めて、`BUSY` を返す仕組み（バックアップの書き出し・復元の間。M5-05・M5-06 が、必要になったときに、足す）。処理の時間切れ（終了時の待ちの時間切れは、`FLUSH_TIMEOUT_MS` で、呼ぶ側がかける。§7.4）。

#### 8.3.1 蔵書の索引（`LibraryStore`。M2-08c）

場所：`src/main/storage/library-store.ts`。蔵書の索引（`library.json`）を、メモリに持ち、`library` のキュー（§8.3）で直列に更新する。取り込み（§9.4.2）も、削除（M2-09）も、この入口で、索引を変える。

```ts
interface LibraryTransaction {
  /** 呼んだ時点で確定している索引。`replace` が成功すると、新しい索引になる */
  readonly books: readonly Book[];
  /** 索引を `next` に置き換える。`library.json` を原子的に置き換え（§8.2）、成功したときだけ、メモリを替える */
  replace(next: readonly Book[]): Promise<Result<void, AppError>>;
}
interface LibraryStore {
  /** 確定した索引（`replace` に成功したもの）。読むだけで、待たない */
  list(): readonly Book[];
  /** `library` のキューで、1 つずつ実行する。キューの中で、索引を読み、必要なら 1 回、置き換える */
  transact<T>(task: (transaction: LibraryTransaction) => Promise<T>): Promise<T>;
}
declare function createLibraryStore(options: {
  generationRoot: string;      // 有効世代のフォルダ（`library.json` を置く）
  books: readonly Book[];      // 検査ずみの索引（`openDataFolder` の結果。§8.1）
  queue?: WriteQueue;          // 既定は新しいキュー。アプリは、1 つを共有する（終了時の待ち。§7.4）
  fs?: AtomicFs;               // 試験が、失敗を起こすために差し替える（§8.2）
}): LibraryStore;
```

**実装の決まり：**

- **`transact` は、キー `library`（`LIBRARY_QUEUE_KEY`）で、呼んだ順に、1 つずつ動く。** `task` が拒否されても、あとの `transact` を止めない（§8.3）。`task` が `replace` を呼ばなければ、索引は変わらない。
- **`replace` の手順：** ① `{ schemaVersion: SCHEMA_VERSION, books: next }` を、`parseLibraryFile` で検査する（読むときと同じ検査。同じ `id` が 2 件あっても、断る）。形が違えば、何も書かずに `VALIDATION`。② 検査を通った写しを、`library.json` に、原子的に置き換える（§8.2。インデント 2・末尾に改行）。③ 置き換えに成功したときだけ、メモリの索引を、その写しに替える。失敗（`DISK_FULL`・`PERMISSION_DENIED`・`IO`）のときは、メモリも `library.json` も、変わらない。**確定点は、③の直前の、置き換えの成功。**
- **メモリの索引は、置き換えるたびに、新しい配列にし、本も、`authors` の配列も、複製して、凍結する（`Object.freeze`）。** `list()` が返した配列と、`transaction.books` は、あとで変わらない。呼ぶ側が、`replace` に渡した配列や、本・`authors` を、あとで書き換えても、索引には響かない（`library.json` に書かずに、確定した索引が変わることはない）。作ったときの `books` も、同じに複製する。索引が持つ本（`list()`・`transaction.books`・`replace` のあとの本）を、読む側が書き換えようとすると、例外になる（黙って、索引を壊さない）。
- **あえてやらなかったこと：** `list()` を、キューに通すこと（`replace` が成功するまで、メモリは変わらないので、いつ読んでも、確定した索引になる。取り込みの途中でも、一覧を待たせない）。ディスクから、毎回、読み直すこと（書き手は main だけ。§6.4）。`list()` を、読むたびに、複製して返すこと（凍結していれば、複製の費用がなく、書き換えは、例外で気づける）。`add`・`remove` のような、1 件ずつの操作を、ここに持つこと（取り込みは、「同じ ID があるかを確かめる → 配置する → 加える」の間に、別の処理が入る。呼ぶ側が、`transact` の中で、索引を読んで、新しい索引を作る）。壊れた索引を書くことを、呼ぶ側の注意に任せること（書いたあと、次の起動で、蔵書の全体が読めなくなる。書く入口で、読むときと同じ検査をする）。

### 8.4 userdata の部分更新

`savePosition`・`upsert*`・`delete*` は、①現在の `BookUserData` を読む、②該当の部分だけを変える、③§8.2 で書く、を `userdata:<bookId>` のキューで行う。同じIDの `upsert` は置き換え（冪等）。

**実装の決まり（M2-10b。場所：`src/main/storage/userdata-store.ts`）：**

```ts
interface UserDataStore {
  /** 読書データを読む。ファイルがなければ、空の読書データ。壊れていれば、失敗 */
  load(bookId: BookId): Promise<Result<BookUserData, AppError>>;
  savePosition(bookId: BookId, position: ReadingPosition): Promise<Result<void, AppError>>;
  upsertBookmark(bookId: BookId, bookmark: Bookmark): Promise<Result<void, AppError>>;
  deleteBookmark(bookId: BookId, id: BookmarkId): Promise<Result<void, AppError>>;
  upsertHighlight(bookId: BookId, highlight: Highlight): Promise<Result<void, AppError>>;
  deleteHighlight(bookId: BookId, id: AnnotationId): Promise<Result<void, AppError>>;
}
declare function createUserDataStore(options: {
  generationRoot: string;      // 有効世代のフォルダ（`userdata/<bookId>.json` を置く）
  queue?: WriteQueue;          // 既定は新しいキュー。アプリは、1 つを共有する（§6.5、§7.4）
  fs?: AtomicFs;               // 試験が、失敗を起こすために差し替える（§8.2）
  crashPoint?: CrashPoint;     // 既定は `noCrashPoint`（§7.1「強制終了の地点」）
}): UserDataStore;
declare const userdataQueueKey: (bookId: BookId) => string;   // `userdata:<bookId>`
declare function parseUserDataFile(value: unknown, bookId: BookId): Result<BookUserData, AppError>;   // `data-files.ts`
```

- **キュー：** 読む処理（`load`）も、書く処理も、キー `userdata:<bookId>`（`userdataQueueKey`）の `queue.run` の中で行う。同じ本の処理は、呼んだ順に 1 つずつ（`load` は、それまでに呼んだ書き込みの結果を見る）。違う本は、互いを待たない。
- **読む：** `userdata/<bookId>.json` を読む（`readJsonFile`。`json-file.ts`。ないときは `NOT_FOUND`、JSON として読めないときは `VALIDATION`、それ以外は §8.2 と同じ対応の AppError）。ファイルがなければ（`NOT_FOUND`）、空の読書データ（`schemaVersion` は `SCHEMA_VERSION`、`bookId` はその本、位置は `null`、しおり・ハイライトは空）。読めたら `parseUserDataFile` で検査する。
- **`parseUserDataFile` の規則：** `schemaVersion` は §8.1 のとおり（新しい版は `SCHEMA_UNKNOWN`）。`bookId` は、`parseBookId` を通り、引数の `bookId`（ファイルの名前の本）と同じ（違えば `VALIDATION`。別の本のファイルを、名前だけ変えて置いても、読まない）。`position` は、`null` か `parseReadingPosition`。`bookmarks`・`highlights` は、配列で、要素は `parseBookmark`・`parseHighlight`。同じ `id` が 2 件あれば `VALIDATION`。知らない項目は捨てる。
- **書く：** 読んだ現在の値に、変更を当て、`parseUserDataFile` で検査してから（書く値も、読むときと同じ検査を通る）、`writeJsonFile`（§8.1・§8.2）で置き換える。読めなかったファイル（壊れた、新しい版）は、書き換えずに、その失敗を返す。書けなかったとき（`DISK_FULL`・`PERMISSION_DENIED`・`IO`）は、ファイルは元のまま（原子的な書き込み）で、その失敗を返す。**確定点は、置き換え（`rename`）の成功。** `rename` の直前に、強制終了の地点 `userdata:before-rename`（一時ファイルを書いたあと、置き換えの前。テスト計画書§7.1）を呼ぶ（`fs` の `rename` を包む）。
- **変え方：** `savePosition` は、`position` だけを置き換える（しおり・ハイライトは、そのまま）。`upsertBookmark`・`upsertHighlight` は、同じ `id` があれば、その場所で置き換え、なければ、末尾に足す。`deleteBookmark`・`deleteHighlight` は、その `id` を除く。`id` がなければ、何も書かずに成功を返す（ファイルがなければ、作らない。再送しても、結果が変わらない。§5.2）。
- **返す値：** `load` が返すのは、そのつど読んで作った、新しい値。呼ぶ側が書き換えても、保存した内容には響かない。
- **あえてやらなかったこと：** 読んだ値を、メモリに持つこと（位置の保存は、数秒に 1 回で足りる〔M3-12a の間引き〕。小さな JSON の読み書きで済むので、キャッシュの食い違いを抱えるほうが、高くつく。遅いと分かってから、足す）。壊れたファイルを、空として読み直し、新しい中身で上書きすること（利用者のしおり・ハイライトを、黙って消す。§8.1 の方針）。`savePosition` で、古い位置（`updatedAt` が、いまの位置より前）を断ること（画面の側が、順に送る〔M3-12a〕。時計が戻ると、保存できなくなる）。同じ内容の `upsert` を、書かずに済ませること（内容が同じかを調べる手間に見合わない。冪等は、結果が同じであることで、満たす）。蔵書にある本かの確認（経路の処理が、索引で行う。§6.5）。本ごとのファイルを、位置・しおり・ハイライトで、3 つに分けること（取り込みが作る 1 つのファイルの形〔§4.5〕を、変えない）。`userdata/` のフォルダを作ること（世代を作るときに作ってある〔§8.1〕。なければ、データフォルダの異常で、`IO`〔`ENOENT`〕で返す。§8.2）。

### 8.4.1 設定の読み書き（M2-10a）

`settings:load`・`settings:save` の書き手。有効世代の `settings.json`（`Settings`。§4.4・§4.5）を、全体で 1 つのファイルとして、読む・置き換える。本ごとの読書データ（§8.4）と同じ作りで、キュー `settings`（§8.3）で直列にする。場所：`src/main/storage/settings-store.ts`。

```ts
interface SettingsStore {
  /** 設定を読む。ファイルがなければ、既定の設定（`DEFAULT_SETTINGS` の写し。ファイルは作らない）。壊れていれば、失敗 */
  load(): Promise<Result<Settings, AppError>>;
  /** 検査して、置き換える。成功は、置き換え（`rename`）が済んだこと */
  save(settings: Settings): Promise<Result<void, AppError>>;
}
declare function createSettingsStore(options: {
  generationRoot: string;      // 有効世代のフォルダ（`settings.json` を置く）
  queue?: WriteQueue;          // 既定は新しいキュー。アプリは、1 つを共有する（§6.5、§7.4）
  fs?: AtomicFs;               // 試験が、失敗を起こすために差し替える（§8.2）
}): SettingsStore;
declare const SETTINGS_QUEUE_KEY: 'settings';
declare function parseSettingsFile(value: unknown): Result<Settings, AppError>;   // `data-files.ts`
```

- **キュー：** `load` も `save` も、キー `settings`（`SETTINGS_QUEUE_KEY`）の `queue.run` の中で行う。呼んだ順に 1 つずつ（`load` は、それまでに呼んだ `save` の結果を見る）。
- **読む：** `settings.json` を読む（`readJsonFile`）。ファイルがなければ（`NOT_FOUND`）、既定の設定の写し（呼ぶ側が書き換えても、既定は変わらない）。読めたら `parseSettingsFile` で検査する。
- **`parseSettingsFile` の規則：** 版は§8.1 のとおり（新しい版は `SCHEMA_UNKNOWN`、壊れた版は `VALIDATION`）。同じ版のときは、`parseSettings`（§4.4。IPC の入力〔§6.4〕と同じ関数）で検査し、失敗は、`settings.json` の項目としての `VALIDATION`（`detail` に、どの項目か）。知らない項目は捨てる。
- **書く：** 受け取った設定を、`parseSettingsFile` で検査してから（読むときと同じ検査）、`writeJsonFile`（§8.1・§8.2）で置き換える。検査に通らなければ、ファイルに触れずに、その失敗を返す（読むときと同じ規則：新しい版は `SCHEMA_UNKNOWN`、ほかは `VALIDATION`）。書けなかったとき（`DISK_FULL`・`PERMISSION_DENIED`・`IO`）は、ファイルは元のまま（原子的な書き込み）で、その失敗を返す。**確定点は、置き換え（`rename`）の成功。**
- **読めない設定ファイルの扱い：** 壊れた・新しい版の `settings.json` は、`load` が失敗を返す。`save` は、読まずに置き換える（設定は、全体を送る：部分更新ではない）ので、壊れたファイルも、画面が送った正しい設定で置き換わる。
- **あえてやらなかったこと：** 読んだ値を、メモリに持つこと（設定は、変更のときに 1 回書くだけで、読みも起動時と画面を開くときだけ。食い違いを抱えるほうが、高くつく）。壊れた設定を、既定値で補って読むこと（利用者の設定を、黙って捨てる。§8.1 の方針。画面は、失敗の通知を出す）。項目ごとの部分更新（`Settings` は、7 項目で、画面が全体を持つ。§11.4）。強制終了の地点を足すこと（SP-08 の地点は、取り込み・削除・userdata。設定は、置き換えの前後のどちらでも、直前の確定状態か、新しい状態のどちらかで済む）。`save` が、保存した設定を返すこと（経路の出力は `undefined`。§6.2）。移行（版が上がったときの変換。§8.7）。

### 8.5 起動時の検証と回収

1. `active.json` を読む。なければ新しい世代を作り、空の `library.json`・既定の `settings.json` を置く。
2. 有効世代の `meta.json` の `schemaVersion` を確かめる。新しい版（アプリが知らない版）なら `SCHEMA_UNKNOWN` を返し、読み取りも書き込みもせずに案内画面を出す。古い版なら移行（§8.7）。
3. `library.json` に載っていない `books/<id>/`・`userdata/<id>.json` と、残った `.tmp`・作業フォルダを回収する（基本設計§6.4）。
4. 有効世代以外の `sets/<世代>/` を回収する。ただし、検証できない状態（`active.json` が読めないなど）では消さない。

**実装の決まり（M2-03a。1・2 の部分。3・4 は M2-03b。場所：`src/main/storage/data-folder.ts`）：**

```ts
declare function openDataFolder(options: {
  root: string;                                  // `<userData>/ReaderData`
  appVersion: string;                            // `meta.json` の `appVersion` に入れる
  now?: () => Date;                              // 既定は `new Date()`
  newGenerationId?: () => GenerationId;          // 既定は、日時＋乱数（`now` から）
  fs?: AtomicFs;                                 // §8.2。試験が、失敗を起こす
  removePath?: (path: string) => Promise<void>;  // 回収が、消す操作。試験が、失敗を起こす（M2-03b）
}): Promise<Result<OpenedDataFolder, AppError>>;

interface OpenedDataFolder {
  root: string;
  generationId: GenerationId;
  generationRoot: string;                        // `root/sets/<世代ID>`。§7.3 の `dataRoot`
  library: LibraryFile;                          // 読んで、検査した `library.json`
  recovery: RecoveryReport;                      // 回収の結果（M2-03b。下）
}
```

- **順序：** ①`active.json` を読む。②なければ、初期化する（下）。あれば、検査する。③`active.json` が指す世代の `meta.json`・`library.json` を、読んで、検査する。④検証が通ったときだけ、回収する（M2-03b。下）。⑤開いた結果を返す。起動時は、新規操作を受け付ける前に、これを呼ぶ（基本設計§6.4）。フォルダ（`root`・`sets/`）を作るのは、初期化のときだけ（読めない状態のときに、空のフォルダを足して、状態を変えない）。
- **初期化（`active.json` がないとき）：** `sets/<新しい世代ID>/` に、`books/`・`userdata/`（空のフォルダ）、`meta.json`（`schemaVersion`・`createdAt`・`appVersion`）、空の `library.json`（`books: []`）、既定の `settings.json`（`DEFAULT_SETTINGS`）を、§8.2 で書く。**最後に** `active.json`（`schemaVersion`・`generationId`・`switchedAt`）を §8.2 で書く。これが確定点で、途中で終わったときは、`active.json` がないので、次の起動で、もう一度、初期化する（途中の世代のフォルダは、回収が消す。下）。途中で失敗したら（容量不足など）、作りかけの世代のフォルダを消して（消せなくても、元の失敗を返す）、失敗を返す。
- **初期化してよいのは、本当に空のときだけ。** `active.json` がなくても、`sets/` に、本か userdata を持つ世代があれば、初期化しない（`active.json` だけを、利用者が消した場合に、空の世代を作って、あとの回収〔M2-03b〕が、元の世代を消すことを防ぐ）。何も作らず、何も消さずに、`IO`（`detail: 'ACTIVE_MISSING'`）を返す。「空の世代」は、`library.json` がないか、`books` が 0 件で、`books/`・`userdata/` に、何も入っていない世代。`library.json` が読めない世代は、空と見なさない。
- **`active.json` の検査：** JSON として読めない、形が違う、`generationId` が規則に合わない、指す世代のフォルダ・`meta.json`・`library.json` がない・読めない・形が違う、のどれでも、何も変えずに、`IO` を返す。`detail` は、`ACTIVE_INVALID`・`GENERATION_MISSING`・`META_INVALID`・`LIBRARY_INVALID`（どのファイルかの種類だけ）。画面への案内（復元を勧める。基本設計§6.4）は、この `detail` を使う側が決める。
- **`SCHEMA_UNKNOWN`：** `active.json`・`meta.json`・`library.json` のどれかの版が、`SCHEMA_VERSION` より大きければ、`SCHEMA_UNKNOWN` を返す。何も作らず、何も書かず、何も消さない（案内画面は、「データは変更していません」。UI設計書§8）。
- **読み書きの失敗：** `ENOSPC`・`EACCES`・`EPERM` は、§8.2 と同じく、`DISK_FULL`・`PERMISSION_DENIED`。それ以外は `IO`。読み取りの失敗にも同じ対応を使うため、§8.2 の `errnoCodeOf`・`appErrorOf`（`src/main/storage/atomic-write.ts`）を、そのフォルダの外へ出す（`export`）。同じ対応を、2 か所に書かない。
- **世代 ID の作りかた：** `<UTC の日時 yyyyMMddTHHmmssZ>-<乱数 4 バイトの16進>`（`crypto.randomBytes(4)`）。同じ名前のフォルダがすでにあれば、作り直さずに、失敗にする（32 ビットの乱数が、同じ秒に重なることは、起きない）。
- **あえてやらなかったこと：** 世代のフォルダを、一時の名前で作って、最後に名前を替えること（`active.json` が確定点なので、途中の世代は、参照されない）。`active.json` が壊れているときに、新しい世代を作って、先へ進むこと（復元を案内するために、そのまま止める）。`library.json` の `books` と、`books/` の中身の突き合わせ（回収の仕事。M2-03b）。ログへの出力。

**実装の決まり（M2-03b。3・4 の部分。場所：`src/main/storage/recovery.ts`）：**

```ts
declare function recoverDataFolder(
  target: { root: string; generationId: GenerationId; library: LibraryFile },   // 開いた結果（`OpenedDataFolder`）を、そのまま渡せる
  options?: {
    removePath?: (path: string) => Promise<void>;                              // 既定は `rm(path, { recursive: true, force: true })`
    listDirectory?: (path: string) => Promise<Dirent[]>;                       // 既定は `readdir(path, { withFileTypes: true })`。リンクでないと調べたあとに呼ぶ
  },                                                                           // どちらも、試験が、失敗を起こす（権限の失敗は、root で動く環境で、起こせない）
): Promise<RecoveryReport>;                                                    // 拒否しない

interface RecoveryReport {
  removed: number;   // 消せたものの数（フォルダも、ファイルも、1 つと数える）
  failed: number;    // 消せなかったもの・一覧を読めなかったフォルダの数（次の起動で、もう一度）
}
```

- **呼ぶ場所：** `openDataFolder` が、検証が通ったあと（初期化の完了も含む）に、呼ぶ。結果は `OpenedDataFolder.recovery`。検証できない状態（`active.json` が読めない・形が違う、指す世代がない・読めない・形が違う、`SCHEMA_UNKNOWN`、読み書きの失敗、`ACTIVE_MISSING`）では、呼ばない。何も消さない（基本設計§6.4・§6.5）。
- **消すもの（5 種類。順序は決めない。1つずつ、直列に消す）：**
  1. 残った一時ファイル（`isAtomicTempName`。§8.2。ふつうのファイルだけ）：`ReaderData/` の直下、有効世代の直下、有効世代の `userdata/`、索引に載る本の `books/<id>/` の直下。
  2. `ReaderData/work/` の中身。ここの中身は、すべて、アプリが置いたものなので、種類を問わず消す（リンクは、リンクだけが消え、リンク先は、たどらない）。`work/` 自体は残す。
  3. 索引（`library.json`）に載らない `books/<id>/`（`<id>` が `BookId` の規則に合う名前の、フォルダ）。
  4. 索引に載らない `userdata/<id>.json`（`<id>` が `BookId` の規則に合う名前の、ふつうのファイル）。
  5. 有効でない世代（`sets/` の直下の、世代 ID の規則〔§4.1〕に合う名前の、フォルダで、有効世代でないもの）。
- **消さないもの：** 上の規則に合わない名前（`.DS_Store`、`e2e`、`books/`・`userdata/` に置かれた知らないファイル）と、型が違うもの（フォルダであるべき名前のファイル、ファイルであるべき名前のフォルダ）。シンボリックリンク（`work/` の中身を除く。たどらず、消さない）。`work` がフォルダでないとき（ファイル・リンク）。索引に載る本のフォルダの中の、一時ファイル以外（`book.epub`・`cover.*`・知らないファイル）。有効世代の `active.json`・`meta.json`・`library.json`・`settings.json`。フォルダの途中がリンクのとき：`sets/` か、有効世代のフォルダ自体が、シンボリックリンクのときは、何も消さない（たどった先を、消さない）。有効世代の `books/`・`userdata/` が、リンクのときは、その先を読まず、何も消さない（`failed` に数えて、ほかを続ける）。リンクの先が、データフォルダの外でも、外を消さないため（Codex の指摘〔PR #192〕：一覧を読む操作は、リンクをたどり、読んだ名前の型の検査では、親がリンクだと分からない）。データフォルダそのもの（`root`。アプリが渡す）は、リンクでもよい（利用者が、保存先を別のディスクへ移すために、リンクにすることがある）。
- **失敗：** 消す操作や、一覧を読む操作（権限・入出力の失敗）が失敗しても、残りを続ける。失敗は `failed` に数える（`ENOENT`〔一覧を読むフォルダがない〕は、回収するものがないだけなので、数えない。フォルダであるべき名前が、ファイル・リンクのときは、一覧を読めないので、数える）。回収の失敗で、データフォルダを開くのを止めない。回収は、何度実行しても、同じ結果になる（消せなかったものは、次の起動で、もう一度消す）。
- **戻り値に、名前・パスを入れない。** パスには利用者名が入る。件数だけを返す（呼ぶ側が、ログに残せる）。
- **あえてやらなかったこと：** 消す前に、別の場所（ごみ箱・隔離フォルダ）へ退避すること（基本設計§6.4 は、回収と定める。退避の置き場の容量と、その片づけが、新しい仕事になる）。回収の失敗を、画面へ知らせること（利用者が直せることが、ない）。並べて（並列に）消すこと（回収は、起動時に1回で、件数が少ない。直列のほうが、失敗の数え方と、試験が、単純になる）。「同じ ID の再登録の前に、回収を完了する」（基本設計§6.4 の削除の行）：削除・取り込み（M2-08・M2-09）が、自分の本のフォルダの扱いとして、持つ。索引にある本の `book.epub`・`cover.*` が、あるかの検査（欠けた本の扱いは、蔵書の側の仕事）。

### 8.6 バックアップ（main/backup）

```ts
declare function exportBackup(target: string): Promise<Result<void, AppError>>;
declare function restoreBackup(zipPath: string): Promise<Result<void, AppError>>;
```

- ZIP の構成：直下に `meta.json`・`library.json`・`settings.json`、`books/<id>/book.epub`・`books/<id>/cover.*`、`userdata/<id>.json`。
- 書き出し：書き込みキューを `drain` → 全キーを止める → ZIPを一時ファイルに作る → 完成したら保存先へ置き換える → キューを再開。
- 復元の検証（すべて満たさなければ `BACKUP_INVALID`）：
  1. エントリ数が `ZIP_MAX_ENTRIES` 以下。
  2. 各エントリ名を正規化し、絶対パス・`..`・ドライブ名・バックスラッシュ・重複を含まない。シンボリックリンクのエントリを拒否する。
  3. 許可するパスの形（上の構成）に一致する。
  4. 展開しながら合計サイズを数え、`ZIP_MAX_TOTAL_BYTES` を超えたら中止する。1エントリは `ZIP_MAX_ENTRY_BYTES` 以下。
  5. `meta.json` の版を確かめ、JSONをスキーマで検証する。
  6. `library.json` の全書籍について本体があり、本体のSHA-256がIDと一致する。
- 切替：検証済みの新世代を `sets/<新世代>/` に置き、`active.json` を §8.2 で置き換える。これが確定点。

### 8.7 保存形式の移行

```ts
type Migration = { from: number; to: number; migrate(set: RawDataSet): Result<RawDataSet, AppError> };
declare const MIGRATIONS: readonly Migration[];
```

古い版は、新しい世代を作ってそこへ変換し、検証後に `active.json` を切り替える。旧世代は次回起動の回収まで残る。初版は版1だけなので、移行は0件。

## 9. 取り込み（main/import）

### 9.1 処理の型

```ts
type ImportRejectReason =
  | 'NOT_EPUB'                 // ZIPでない、mimetype が違う
  | 'CORRUPT'                  // ZIPが壊れている、container.xml・OPF・spine が読めない
  | 'UNSUPPORTED_VERSION'      // EPUB 2 など
  | 'INVALID_VERSION'          // 版値が不正
  | 'FIXED_LAYOUT'             // 1項目でも固定レイアウト
  | 'DRM'                      // 識別できたDRM
  | 'UNKNOWN_PROTECTION'       // 未知の暗号化
  | 'TOO_LARGE'                // §13 の上限を超えた
  | 'DISK_FULL'
  | 'PERMISSION_DENIED';

type ImportOutcome =
  | { status: 'imported'; book: Book; fileName: string }
  | { status: 'duplicate'; bookId: BookId; fileName: string }
  | { status: 'rejected'; reason: ImportRejectReason; fileName: string };

/** 判定を通った本から取り出す値（登録の入力。M2-08）。`src/main/import/inspect.ts`（§9.7） */
interface InspectedEpub {
  /** container.xml が指す、OPF の ZIP の中の名前（`full-path` のまま）。表紙の取り出し（M2-08）が、href の解決に使う */
  readonly packagePath: string;
  /** 書誌（§9.6.7）。欠落は正常（`title` は null、`authors` は空、`language` は null、方向は `default`、`cover` は null） */
  readonly bibliography: Bibliography;
}

declare function inspectEpub(workingCopyPath: string): Promise<Result<InspectedEpub, ImportRejectReason>>;
```

### 9.2 判定の順序

| 順 | 検査 | 失敗時 |
|---|---|---|
| 1 | ファイルサイズが `IMPORT_MAX_FILE_BYTES` 以下 | `TOO_LARGE` |
| 2 | 作業領域へコピーしながら SHA-256 を計算する（ストリーム） | `DISK_FULL`・`PERMISSION_DENIED` |
| 3 | ZIPとして開ける。最初のエントリが無圧縮の `mimetype` で、内容が `application/epub+zip` | `NOT_EPUB` |
| 4 | エントリ数・展開後サイズが上限以内（§13） | `TOO_LARGE` |
| 5 | `META-INF/container.xml` から、OPF を指す最初の `rootfile`（§9.6.3）の OPF を読める（`container.xml` と OPF の項目が、ZIP にある。XML として読めて、ルートが OPF の `package`） | `CORRUPT`。XML が §13 の上限（大きさ・深さ・数）を超えたら `TOO_LARGE` |
| 6 | OPF の `package/@version`（§9.6.4） | `3.0`・`3.1` は次へ。`数字.数字` の形で、ほかの値（`2.0`、`3.2` など）は `UNSUPPORTED_VERSION`。形が合わない値（`30`、空、属性がない）は `INVALID_VERSION` |
| 7 | 保護の判定（§9.3） | `DRM`・`UNKNOWN_PROTECTION`。`encryption.xml` が XML として読めないときは `CORRUPT`、XML の上限を超えたら `TOO_LARGE` |
| 8 | spine が1項目以上あり、各 `itemref` が manifest を参照している（§9.6.5） | `CORRUPT` |
| 9 | レイアウト：`rendition:layout` が package で `pre-paginated`、または spine の `itemref` の `properties` に `rendition:layout-pre-paginated` が1つでもある（§9.6.6） | `FIXED_LAYOUT` |
| 10 | 書誌（タイトル、著者、言語、ページ進行方向、表紙）を読む（§9.6.7）。表紙は `properties="cover-image"` の項目（なければ、EPUB 2 の `meta name="cover"` が指す項目） | 欠落は正常として扱う |

3 の「ZIPとして開ける」は、まず、ファイルの先頭の 4 バイトが ZIP の署名（`PK\x03\x04`）かで分ける（M2-07a の決め。拒否用の本 F-11〔docs/05 §3.10〕の期待値は、これに従う）。署名がない（PDF など、ZIP でないファイル。空のファイルも）ときは `NOT_EPUB`（基本設計§7.1「非対応形式」）。署名はあるが、ZIP として開けない（途中で切れている、中央ディレクトリが壊れている）ときは `CORRUPT`（同「EPUBが破損している」）。署名があるだけでは、ZIP とは決めない。

### 9.3 保護の判定

M2-07c2。判定が見るのは、ファイルの有無、暗号化の方式の値（`Algorithm`）、暗号化された資源の名前（`CipherReference` の `URI`）、`rights.xml` のルート要素の名前空間だけ。復号はしない（取り込みで、暗号化された資源の中身を読むことはない）。

| 順 | 条件 | 判定 |
|---|---|---|
| 1 | `META-INF/license.lcpl` がある | `DRM`（Readium LCP） |
| 2 | `META-INF/encryption.xml` がない | 保護なし |
| 3 | `encryption.xml` が、XML として読めない | `CORRUPT`。XML が §13 の上限（大きさ・深さ・数）を超えたら `TOO_LARGE` |
| 4 | すべての `EncryptedData` が、フォントの難読化（下）である。`EncryptedData` が 1 つもないときも、この行 | 保護なし（フォント難読化だけ） |
| 5 | 4 でない（上以外の暗号化がある）うえで、`META-INF/rights.xml` のルート要素の名前空間が、Adobe ADEPT の `http://ns.adobe.com/adept` | `DRM`（Adobe） |
| 6 | 4 でない（上以外の暗号化がある） | `UNKNOWN_PROTECTION` |

**フォントの難読化**とは、1 つの `EncryptedData` が、次の両方を満たすこと。

- `EncryptionMethod` の `Algorithm` が、`http://www.idpf.org/2008/embedding`（IDPF）か `http://ns.adobe.com/pdf/enc#RC`（Adobe）。完全一致で、前後の空白や大文字小文字を補正しない。
- 対象（`CipherReference` の `URI`）が、フォントの資源。`URI` の、最後の `.` より後ろ（拡張子）が、`ttf`・`otf`・`ttc`・`woff`・`woff2` のどれか。大文字小文字は区別しない。`.` がなければ、フォントではない。ディレクトリの名前にだけ `.` がある（`EPUB/fonts.ttf/regular`）ときは、`.` の後ろに `/` が続くので、どれにも当たらず、フォントではない。

`rights.xml` は、5 の判定のときだけ読む。読めない（XML でない、上限を超える）ときは、ADEPT とは決められないので、6 にする（断ることは同じで、理由の表示だけが違う）。`rights.xml` だけがあって、暗号化がない本は、保護なし（権利情報だけでは拒否しない。基本設計§7.1）。そのとき `rights.xml` は読まない。

**`encryption.xml` の読み方。** 名前空間 `http://www.w3.org/2001/04/xmlenc#` の `EncryptedData` を、ルート要素から、どの深さでも、文書の順に探す（ルート要素の名前は見ない）。それぞれについて、最初の `EncryptionMethod`（同じ名前空間）の `Algorithm`（名前空間のない属性）と、最初の `CipherReference` の `URI` を見る。なければ、その値は「ない」として、上の条件を満たさない扱い。本を開く側（foliate-js の `Encryption`）が、同じ探し方をする。

**確かめたこと（2026-12-12）。** 実装の前に、次の仕様と実装で確かめた。

| 値・規則 | 確かめた先 |
|---|---|
| 暗号化した資源があるなら、`encryption.xml` が要る。`mimetype`・`container.xml`・`encryption.xml`・`manifest.xml`・`metadata.xml`・`rights.xml`・`signatures.xml`・package document は、暗号化しない。したがって、保護された本でも、OPF は読める（判定表の順序「OPF を読む、版、保護」の前提） | W3C EPUB 3.3（Recommendation、2023-05-25）§4.2.6.3.2。LCP の仕様も、OPF を暗号化しないと書く |
| 難読化の方式 `http://www.idpf.org/2008/embedding`。対象の `URI` は、フォントの Core Media Type の資源 | EPUB 3.3 §4.4.5。foliate-js（`vendor/foliate-js/epub.js`）も、この値で戻す |
| Adobe の難読化 `http://ns.adobe.com/pdf/enc#RC` | EPUB の仕様にはない（Adobe の古い方式）。foliate-js と、DeDRM_tools（`ineptepub.py`）の実装で、値を確かめた |
| `META-INF/license.lcpl`：LCP のライセンス文書の置き場所（must）。LCP の検出は、このファイルの有無か、`encryption.xml` の `RetrievalMethod`（`license.lcpl#/encryption/content_key`）のどちらか。LCP は、OPF・ナビゲーション文書・NCX・表紙画像を暗号化しない | Readium LCP 仕様（`readium.org/lcp-specs/releases/lcp/latest`）§7.1・Example 1 |
| Adobe ADEPT の `rights.xml` の名前空間 `http://ns.adobe.com/adept`。暗号化の方式は、`http://www.w3.org/2001/04/xmlenc#aes128-cbc` | Adobe は、仕様を公開していない。DeDRM_tools（`ineptepub.py`）と、Readium 系の実装（`r2-shared-swift` の DRM の名前）で、値を確かめた |
| `rights.xml` は任意。ないなら、コンテナ全体の権利の管理はない | EPUB 3.3 §4.2.6.3.5 |

**あえてやらなかったこと：**

- LCP を、`encryption.xml` の `RetrievalMethod`（`license.lcpl#/encryption/content_key`）でも見つけること：LCP の仕様は、どちらの方法でもよいと言う。`license.lcpl` がない本は、`encryption.xml` の暗号化として、`UNKNOWN_PROTECTION` で断る。どちらも断ることは同じで、理由の表示が少し違うだけ。
- `EncryptedKey` を見ること：どの資源が暗号化されているかは、`EncryptedData` と `CipherReference` だけが示す。`EncryptedKey` は、鍵の運び方で、資源を指さない。
- manifest の `media-type` で、フォントかどうかを決めること：EPUB 3.3 は、こちらを求める（EPUBCheck は、Core Media Type でない書き方を誤りにする）。ただし、(1) 名前の解決（OPF からの相対、`%` の復号、`..`）が要り、それは、表紙の取り出し（M2-08）が作る。(2) 実在の本には、`application/x-font-ttf` のように、Core Media Type でない書き方をした本が多い。manifest で決めると、読める本を、保護された本として断ってしまう。拡張子なら、どちらも通る。本を開く側は、型を見ずに、`URI` の値で戻すので、通した本は読める。
- 暗号化された資源が、ZIP にあるか、本当に暗号化されているかを調べること：判定が見るのは、宣言だけ。
- `rights.xml` の中身（権利の記述）を読むこと：使うのは、ルート要素の名前空間だけ。

### 9.4 登録

基本設計§7.1 と §6.4 の確定点に従う。重複（同じ `BookId`）は既存の本と注釈を変えず `duplicate` を返す。作る順に、次の節に決まりを書く（9.4.1：コピー〔M2-08a〕、9.4.2：蔵書への登録〔M2-08c〕、9.4.3：取り込みの流れ〔M2-08d〕）。

#### 9.4.1 作業領域へのコピーと SHA-256（M2-08a）

場所：`src/main/import/copy-hash.ts`。§9.2 の 1・2。選んだファイルを、作業領域（`ReaderData/work/`。§8.1）へコピーしながら、同じバイト列の SHA-256 を計算する。判定（§9.7）と登録は、このコピーを使い、元のファイルには、触らない（読むだけ）。

```ts
interface CopiedEpub {
  readonly workPath: string; // 作業コピーのパス（作業領域の直下の `<乱数の16進16桁>.epub`）
  readonly bookId: BookId;   // 作業コピーのバイト列の SHA-256（小文字の16進64桁）
  readonly size: number;     // 作業コピーの大きさ（バイト）
}
type CopyFailure = 'NOT_EPUB' | 'CORRUPT' | 'TOO_LARGE' | 'DISK_FULL' | 'PERMISSION_DENIED';

declare function copyToWorkArea(
  sourcePath: string,
  workDir: string,
  options?: CopyOptions, // fs・maxBytes・chunkBytes・randomBytes。試験が差し替える
): Promise<Result<CopiedEpub, CopyFailure>>;
```

**手順：**

1. 元のファイルを、読み取り専用で開く。
2. 通常のファイルでなければ（フォルダ、ほか）、`NOT_EPUB`（フォルダのドロップは、実際に起きる）。
3. 大きさが `IMPORT_MAX_FILE_BYTES` を超えれば、`TOO_LARGE`。コピーを始める前に断る（作業領域に、何も作らない）。
4. 作業領域を（なければ）作り、新しいファイルを、排他的に作る。名前は、乱数 8 バイトの 16 進 16 桁に `.epub` を付けたもの。
5. `IMPORT_COPY_CHUNK_BYTES` ずつ、読んで、ハッシュに加えて、書く。**ハッシュに加えたバイト列と、書いたバイト列は、同じ 1 回の読み出しの結果**（元のファイルが、途中で書き換わっても、ID と保存した本体が食い違わない）。読んだ合計が `IMPORT_MAX_FILE_BYTES` を超えたら（開いたあとに大きくなった）、`TOO_LARGE`。
6. `fsync` して、閉じる。結果は、`workPath`・`bookId`（ハッシュの小文字 16 進）・`size`（読んだ合計。0 バイトも正常で、判定が `NOT_EPUB` にする）。

**失敗の対応：** どの失敗でも、入力と出力を（1 回ずつ）閉じ、途中の作業コピーを消して、返す（消せなくても、元の失敗を返す。残ったものは、起動時の回収〔§8.5〕が消す）。

| どこで | 例外 | 結果 |
|---|---|---|
| 元のファイル（開く・読む） | `EACCES`・`EPERM` | `PERMISSION_DENIED` |
| 同上 | それ以外（`ENOENT`〔選んだあとで消えた〕・`EIO` など） | `CORRUPT`（「構造を読み取れない」。理由の種類は、§9.1 の 10 個で足りる。増やさない） |
| 作業領域（作る・書く・`fsync`・閉じる） | `ENOSPC` | `DISK_FULL` |
| 同上 | `EACCES`・`EPERM` | `PERMISSION_DENIED` |
| 同上 | それ以外（`EEXIST`・`EIO`・`EROFS` など） | 理由にせず、例外のまま投げる。選んだファイルのせいではなく、データフォルダの異常。呼ぶ側（M2-08d・e）が、その呼び出し全体の失敗（`IO`）にする |

**あえてやらなかったこと：**

- `fs.copyFile`（OS の機能で、速くコピーできる）や、`pipeline(createReadStream, ハッシュ, createWriteStream)`：前者は、コピーと同時にハッシュを計算できない（コピーを、もう一度読むことになる）。どちらも、失敗が、元の読み取りか、作業領域の書き込みかを、分けられない（失敗の対応が、上の表のように、場所で変わる）。読み書きを、1 つの繰り返しにして、場所ごとに例外を受ける。
- 元のファイルを読んで、ハッシュを計算してから、もう一度読んでコピーすること：2 回の読み出しの間に、ファイルが変わると、ID と本体が食い違う。
- 書いたあとの、読み返しによる確認：同じバイト列を書いて `fsync` している。読み返しは、読み込みを倍にするだけ。
- 元のファイルの名前を、作業コピーの名前に使うこと：名前は、長さも文字も自由で、重なることもある。乱数だけにする（元の名前は、結果の `fileName`〔§9.1〕と、書籍の `originalFileName` に、別に持つ）。
- 同じ名前がすでにあるとき（`EEXIST`）の、名前の作り直し：64 ビットの乱数が重なることは、起きない。§8.2 と同じ。
- 開く前に、`stat` で、特殊なファイル（名前つきパイプなど）を除くこと：ファイル選択とドロップが渡すのは、利用者が選んだ、通常のファイルかフォルダ。開くと待ち続けるファイルを選ぶ使い方は、考えない。
- コピーの進み具合の通知・取消：R1 の画面（M3-04）は、1 冊ごとの結果だけを出す。200 MB のコピーは、数秒で終わる【推測】。
- シンボリックリンクを、たどらないこと：ファイル選択もドロップも、Finder が、リンクの先のファイルを示す。たどらないと、利用者が選んだ本を、取り込めない。

#### 9.4.2 蔵書への登録（M2-08c）

場所：`src/main/import/register.ts`。§9.2 の最後。受理した本（検査と、書誌の取り出しが済んだ作業コピー）を、蔵書に加える。基本設計§6.4 の取り込みの確定点と、§7.1 の 3。蔵書の索引は、§8.3.1 の `LibraryStore` を使う。

```ts
interface BookToRegister {
  book: Omit<Book, 'coverPath'>;   // `id` は作業コピーの SHA-256（§9.4.1）。`coverPath` は、下の `cover` から決める
  workPath: string;                // 作業コピー（成功すると `books/<id>/book.epub` へ移る）
  cover: { extension: CoverExtension; bytes: Uint8Array } | null; // 表紙。なければ `null`（正常）
}
type RegisterOutcome = { kind: 'imported'; book: Book } | { kind: 'duplicate' };
type RegisterFailure = 'DISK_FULL' | 'PERMISSION_DENIED';

declare function registerBook(
  input: BookToRegister,
  context: {
    generationRoot: string;        // 有効世代のフォルダ
    store: LibraryStore;
    crashPoint?: CrashPoint;       // 既定は `noCrashPoint`（§7.1「強制終了の地点」）
    fs?: PlaceFs;                  // 既定は `nodePlaceFs`。試験が、段階ごとに失敗を起こす
  },
): Promise<Result<RegisterOutcome, RegisterFailure>>;

interface PlaceFs extends AtomicFs {                // §8.2 の 4 つの操作に、2 つを足す
  makeDirectory(path: string): Promise<void>;       // 親も作る。すでにあれば、そのまま
  removeTree(path: string): Promise<void>;          // 中身ごと消す。なければ、何もしない
}
```

**手順：**

1. 地点 `import:after-copy`（作業コピーがあり、まだ何も配置していない）。
2. 本の形を、`parseBook`（§8.1）で検査する。`coverPath` は、`cover` が `null` なら `null`、あれば `books/<id>/cover.<拡張子>`。形が違えば、何も配置せずに、例外を投げる（呼ぶ側のまちがい。利用者の選んだファイルのせいではない）。
3. 以降は、`LibraryStore.transact`（キュー `library`）の中で行う：
   1. **同じ `id` が、索引にあれば、何も変えずに `duplicate`**（既存の本・注釈・`library.json` に触れない。FR-LIB-07）。作業コピーも、そのまま（呼ぶ側〔M2-08d〕が消す）。
   2. なければ、まず、同じ `id` の**前の残り**（`books/<id>/`）を消す。索引にない `id` のものは、確定しなかった配置か、削除のあとの残りで、どちらもゴミ（前の表紙などが、再登録した本に、混ざらない）。そのあとで、配置する：`books/<id>/` を作る → 表紙（あれば、`books/<id>/cover.<拡張子>`。§8.2 で書く）→ `userdata/<id>.json`（初期の中身。下。同じ名前のファイルが残っていても、置き換える。前の持ち主の注釈を、再登録した本に、引き継がない）→ 作業コピーを、`books/<id>/book.epub` へ `rename`（同じボリュームの中なので、原子的で、容量も増えない。作業領域とデータフォルダが同じボリュームにある理由。§8.1）。
   3. 地点 `import:after-place`（配置が済み、索引は、まだ変わらない）。
   4. 索引に、この本を 1 件加えた置き換え（`replace`）。**成功した時点が、取り込みの確定点。**
   5. 地点 `import:after-index`（確定の直後）。`imported`（`book` は、`coverPath` が決まった、検査ずみの本）。

**初期の `userdata/<id>.json`：** `{ schemaVersion: SCHEMA_VERSION, bookId, position: null, bookmarks: [], highlights: [] }`（§4.3。§8.1 と同じ書き方）。

**失敗したとき：** 前の残りを消すところから確定までの間に失敗したら（`replace` の失敗を含む）、配置したもの（`books/<id>/` と `userdata/<id>.json`）を消してから、返す（消せなくても、元の失敗を返す。残ったものは、起動時の回収〔§8.5〕が消す）。確定のあとの例外では、消さない（登録した本の、本体と注釈を消してしまうため）。作業コピーは、`rename` の前の失敗なら、作業領域に残る（呼ぶ側が消す）。

| どこで | 例外・失敗 | 結果 |
|---|---|---|
| 前の残りを消す・配置・索引の置き換え | `ENOSPC`（`DISK_FULL`） | `DISK_FULL` |
| 同上 | `EACCES`・`EPERM`（`PERMISSION_DENIED`） | `PERMISSION_DENIED` |
| 同上 | それ以外（`EIO`・`EROFS` など。索引の検査の失敗〔`VALIDATION`〕も） | 理由にせず、例外のまま投げる。呼ぶ側（M2-08d・e）が、その呼び出し全体の失敗（`IO`）にする |

**確定前に止まったときの状態（試験で確かめる。テスト計画書§5.26）：**

| 止まった地点 | 再起動後（回収のあと） | 再試行 |
|---|---|---|
| `import:after-copy` | 未登録。作業領域は空 | 1 冊になる |
| `import:after-place` | 未登録。`books/<id>/`・`userdata/<id>.json` は、回収で消える | 1 冊になる |
| `import:after-index` | 登録ずみ（開ける 1 冊。本体・userdata がある） | `duplicate`（既存の注釈を保つ）。1 冊のまま |

**あえてやらなかったこと：**

- 作業コピーの SHA-256 が、`book.id` と一致するかの再計算：もう一度、全体を読むことになる（200 MB）。`id` は、呼ぶ側（M2-08d）が、§9.4.1 の `bookId` を、そのまま渡す。
- `workPath` が、作業領域の中にあるかの検査：渡すのは、main の中の、自分が作ったパスだけ（renderer から、パスは来ない。IPC は token で受ける。§6.1）。
- 配置先を、一時の名前で作って、最後に名前を替えること：確定点は、索引の置き換え 1 つ。配置は、索引から参照されるまで、起動時の回収が消すゴミなので、一時の名前は要らない（名前を替える操作は、確定点を 2 つにする）。
- 電源断への耐久性のための、`books/<id>/` と `books/` のフォルダの `fsync`：基本設計§6.4 が保証する障害は、アプリの異常終了（NFR-09）。§8.2 のフォルダの `fsync` は、置き換えるファイル 1 つの分だけ。
- 作業コピーを、`copyFile` で `books/` に複製すること：容量が、200 MB 分、一時的に倍になり、時間もかかる。`rename` なら、ない。
- 削除の回収が保留中の、同じ `id` の再登録：登録の前に、保留中の回収を終えるのは、M2-09（基本設計§6.4 の削除の行）。ここでは、同じ名前のファイルがあれば、置き換えるだけ。
- `duplicate` のときの、既存の本の更新（`lastOpenedAt`・書誌の差し替え）：既存の本と注釈は、変えない（FR-LIB-07）。
- 地点 `import:after-copy` を、M2-08d の流れの、コピーの直後に置くこと：登録の入口でも、「作業コピーがあり、索引が変わっていない」状態は同じで、実 Electron の試験（M2-08e）から見える状態も、変わらない。地点の呼びかたを、登録の 1 か所に集める。

#### 9.4.3 取り込みの流れ（M2-08d）

場所：`src/main/import/import-books.ts`。§9.2 の全体を、1 冊ずつつなぐ：コピー（9.4.1）→ 判定（§9.7）→ 表紙・書誌（§9.8）→ 登録（9.4.2）。選ぶ操作（ダイアログ・ドロップ）、token、IPC は、ここでは扱わない（M2-08e）。渡されるのは、main が持つ、元のファイルのパス（renderer からは来ない。§6.1）。

```ts
interface ImportContext {
  workDir: string;               // 作業領域のフォルダ（`ReaderData/work`。§8.1）
  generationRoot: string;        // 有効世代のフォルダ
  store: LibraryStore;           // §8.3.1
  crashPoint?: CrashPoint;       // 既定は `noCrashPoint`（§7.1「強制終了の地点」）。登録（9.4.2）に渡す
  now?: () => Date;              // `Book.importedAt` の時計。既定は `() => new Date()`
  steps?: Partial<ImportSteps>;  // 各段階。既定は本物。試験が、段階ごとに、結果と例外を作るために差し替える
}

interface ImportSteps {
  readonly copy: (sourcePath: string, workDir: string) => Promise<Result<CopiedEpub, CopyFailure>>;                    // 9.4.1
  readonly inspect: (workPath: string) => Promise<Result<InspectedEpub, ImportRejectReason>>;                           // §9.7
  readonly extractCover: (workPath: string, packagePath: string, item: ManifestItem | null) => Promise<CoverImage | null>; // 9.8.2
  readonly register: (input: BookToRegister, context: RegisterContext) => Promise<Result<RegisterOutcome, RegisterFailure>>; // 9.4.2
  readonly removeWorkFile: (path: string) => Promise<void>;                                                             // 作業コピーを消す。なくても失敗しない
}

declare const nodeImportSteps: ImportSteps;  // 本物の各段階（上の 4 つの実装と、`rm(path, { force: true })`）。試験は、これを包んで、差し替える

declare function importBooks(sourcePaths: readonly string[], context: ImportContext): Promise<ImportOutcome[]>;
```

各段階は、メソッドでなく、関数の型の項目として宣言する（`unbound-method` の規則に触れずに、`nodeImportSteps` の段階を取り出して、包める）。

**手順（1 冊ずつ。`sourcePaths` の順に。前の本を終えてから、次の本に進む）：**

1. `fileName` を、`basename(sourcePath)`（フォルダの部分を含まない名前）にする。結果の `fileName` と `Book.originalFileName` は、これ（正規化も、切り詰めもしない）。
2. コピー：`copy(sourcePath, workDir)`。失敗 → `rejected`（理由は、そのまま。9.4.1 の 5 つ）。
3. 判定：`inspect(workPath)`。失敗 → `rejected`（理由は、そのまま。§9.1 の 8 つ）。
4. 表紙：`extractCover(workPath, packagePath, bibliography.cover)`。
5. 書誌：`tidyBibliography(bibliography, fileName)`（§9.8.3）。
6. 本：`{ id: bookId, 書誌の 4 項目, originalFileName: fileName, fileSize: コピーの大きさ, importedAt: now().toISOString(), lastOpenedAt: null }`（`coverPath` は、登録が、表紙から決める）。
7. 登録：`register({ book, workPath, cover }, { generationRoot, store, crashPoint })`。`imported` → `imported`（`book` は、登録が返した本）。`duplicate` → `duplicate`（`bookId`）。`DISK_FULL`・`PERMISSION_DENIED` → `rejected`（その理由）。

**結果：** 入力と同じ件数・同じ順（`結果[i]` が、`sourcePaths[i]` の結果）。入力が空なら `[]`（何も変えない。ダイアログの取消は、M2-08e が、ここへ来る前に止める）。1 冊の拒否・重複は、ほかの本を止めない。同じ呼び出しの中の、同じ中身の 2 冊目は、1 冊目が登録済みなので、`duplicate`。

**後始末：** その本の作業コピー（`copy` が返した `workPath`）は、結果が何であっても（`imported` も。登録が `rename` で移していれば、消すものはない）、その本を終える前に、消す。消すのは、そのコピー 1 つだけ（作業領域の、ほかのファイルには、触らない）。消せなくても、その本の結果は変わらない（残ったものは、起動時の回収〔§8.5〕が消す）。`copy` が失敗したときは、`copy` が、途中のコピーを消している。

**例外：** 段階が例外を投げたとき（作業コピーを読めない、データフォルダの異常など。9.4.1・9.4.2 の「例外のまま」）は、その本の作業コピーを消してから、**その例外を、そのまま投げる**。呼び出し全体の失敗で、呼ぶ側（M2-08e）が `IO` にする。あとの本は、処理しない。それまでに登録した本は、確定している（そのまま）。後始末の失敗は、元の例外を隠さない。

| どの段階が | 結果 | 作業コピー | あとの本 |
|---|---|---|---|
| `copy` が、理由を返す | その本は `rejected` | なし（`copy` が消す） | 続ける |
| `inspect` が、理由を返す | `rejected` | 消す | 続ける |
| `register` が `duplicate` | `duplicate` | 消す | 続ける |
| `register` が `DISK_FULL`・`PERMISSION_DENIED` | `rejected` | 消す | 続ける |
| `register` が `imported` | `imported` | 消すものがない（移った） | 続ける |
| どの段階でも、例外 | 全体が、その例外で失敗 | 消す（`copy` の例外では、なし） | 処理しない |

**あえてやらなかったこと：**

- 複数冊の並列処理：作業領域と、索引のキュー（§8.3）を、単純に保つ。200 MB 級の本の、コピーと展開を並べても、ディスクの帯域は、増えない。
- 重複を、判定の前に、索引で確かめて飛ばすこと：基本設計§7.1 の順序は、判定が先で、重複の確認は、排他の中（9.4.2）。飛ばすと、規則を変えた版で、前に受理した本が、判定を通らないのに、重複として出る。判定の時間は、重複のたびに払うが、結果の意味は、変わらない。
- 例外のあとも、ほかの本を続けること：データフォルダの異常は、続く。続けると、同じ異常が、本の数だけ起きる。
- 例外に、それまでの結果を持たせること：呼び出し全体が失敗したとき、画面は、蔵書を読み直す（`library:load`）。確定した本は、そこに出る。結果が、「戻り値」と「例外」の 2 つの経路になるほうが、重い。
- `Book.originalFileName` の正規化（NFC など）：表示のための、元の名前。macOS が返した名前のまま。書名の整え（§9.8.3）は、書名だけ。
- コピーの進み具合の通知・取消（9.4.1）。R1 の画面（M3-04）は、1 冊ごとの結果だけを出す。
- 判定で拒否した本の、作業コピーを残すこと：残す理由がない。

### 9.5 ZIP の読み出し（main/import）

M2-07b。§9.2 の 3・4（ZIP として開ける、`mimetype`、項目数と展開後の大きさの上限）と、必要な項目だけを読む部品。XML を読むこと（M2-07c）と、ファイルへ展開すること（表紙の取り出しは M2-08）は、ここではしない。

**ライブラリ：** `@zip.js/zip.js`（版は基本設計§3.3.1。BSD-3）。入口は `@zip.js/zip.js/lib/zip-core-native.js`（ZIPの読み書きと入出力の部品だけ。Web Worker と WebAssembly を含まない）。選んだ理由は、位置を指定して、必要な項目だけを読めること（基本設計§3.3）と、main で Worker と WebAssembly を動かさずに済むこと。展開は、実行環境の `DecompressionStream`、なければ同梱の JavaScript の実装が行う。

**根拠にした仕様：** EPUB の ZIP の容器（OCF）の条件は、EPUB 3.2 の仕様と、EPUB 3.3 の仕様（W3C Recommendation、2023-05-25。§4.3.2・§4.3.3。M2-07c2 で確かめた）の、どちらでも確かめた。同じ内容：ZIP の項目は、無圧縮（0）と Deflate（8）だけ。複数のディスクにまたがる ZIP と、ZIP の暗号化は、使わない（ZIP64 は、使ってよい）。`mimetype` は、先頭の項目で、無圧縮で、中身が `application/epub+zip` だけ（前後に、空白も BOM もない）で、ヘッダーに追加の欄がない。取り込みは、このうち、最後の「追加の欄がない」を、検査しない（下の「あえてやらなかったこと」）。

**型（`src/main/import/`）：**

```ts
/** ZIP を読むための入力（位置を指定して読む）。ファイルを読む部分を、試験で差し替えられるように分けた（zip-source.ts） */
interface ZipSource {
  readonly size: number;
  /** offset から length バイトを読む。ファイルの終わりを超える分は返さない（短くなる。length が巨大でも、終わりまでの領域しか用意しない）。読めなければ例外 */
  readAt(offset: number, length: number): Promise<Uint8Array>;
  close(): Promise<void>;
}
declare function openFileSource(path: string): Promise<ZipSource>;

/** 既定は §13 の ZIP_MAX_ENTRIES・ZIP_MAX_ENTRY_BYTES・ZIP_MAX_TOTAL_BYTES_BOOK（epub-zip.ts） */
interface ZipLimits { maxEntries: number; maxEntryBytes: number; maxTotalBytes: number }
type ZipOpenFailure = 'NOT_EPUB' | 'CORRUPT' | 'TOO_LARGE';
type ZipReadFailure = 'CORRUPT' | 'TOO_LARGE';

interface EpubZip {
  /** 項目（ディレクトリを除く）があるか。名前は完全一致 */
  has(name: string): boolean;
  /** 項目の中身を、最大 maxBytes まで読む。ない項目は ok(null) */
  readBytes(name: string, maxBytes: number): Promise<Result<Uint8Array | null, ZipReadFailure>>;
  close(): Promise<void>;
}
declare function openEpubZip(source: ZipSource, limits?: ZipLimits): Promise<Result<EpubZip, ZipOpenFailure>>;
declare function openEpubZipFile(path: string, limits?: ZipLimits): Promise<Result<EpubZip, ZipOpenFailure>>;
```

`openEpubZip` は `source` の持ち主になる。失敗を返すとき・例外を投げるときも、返す前に `source` を閉じる。`close()` は、何度呼んでもよい（入力は 1 回だけ閉じる）。`close()` のあとの `readBytes` は、入力を読まずに、例外を投げる。

**開く：** 次の順に確かめ、どれかに当たれば、その理由で失敗を返す。

1. 先頭の 4 バイトが ZIP の署名（`PK\x03\x04`）でない（4 バイトに満たない、空のファイルも）→ `NOT_EPUB`（§9.2 の下の段落）。
2. 中央ディレクトリを読めない（終端の記録がない、構造が壊れている、複数ディスクの ZIP、曖昧な ZIP〔終端の記録が複数ある、など〕、`..` を含む名前・絶対パスの名前）→ `CORRUPT`。
3. 項目（ディレクトリも数える）を、中央ディレクトリの順に 1 つずつ見る。1 つの項目について、次の順に確かめる：数が `maxEntries` を超える → `TOO_LARGE`／ヘッダーの申告の展開サイズが `maxEntryBytes` を超える → `TOO_LARGE`／申告の展開サイズの合計が `maxTotalBytes` を超える → `TOO_LARGE`／同じ名前（完全一致）の項目がすでにある → `CORRUPT`（どちらの中身を読むかが決まらないため）／局所ヘッダーの位置が 0（ZIP の先頭）の項目がすでにある → `CORRUPT`（先頭の項目が決まらないため）。超えた時点で、残りの項目は見ない。
4. 局所ヘッダーが ZIP の先頭（位置 0）にある項目が、名前が `mimetype`（完全一致）で、ディレクトリでなく、無圧縮で、展開サイズが `application/epub+zip` の長さ（20 バイト）で、中身がその文字列と完全に等しい。そうでなければ `NOT_EPUB`（位置 0 の項目がない場合も。ディレクトリの印〔属性〕が付いた `mimetype` もディレクトリとして扱う）（§9.2 の 3。EPUB 3.2 OCF の「ZIP File Requirements」が、`mimetype` を先頭・無圧縮・余白なしと定める。EPUB 3.3 の同じ節は未確認）。`mimetype` を読めなければ（CRC-32 の不一致など）`CORRUPT`。

**読む：**

1. 項目がない、またはディレクトリ → `ok(null)`。
2. 申告の展開サイズが `maxBytes` を超える → `TOO_LARGE`（読み始めない）。
3. 圧縮方式が、無圧縮（0）と Deflate（8）以外 → `CORRUPT`（EPUB 3.2 OCF が許す方式だけ。zip.js は Deflate64 なども読めるが、許さない）。
4. 展開しながら、読んだ量が `maxBytes` を超えたら、その場で止めて `TOO_LARGE`。申告と実際の展開サイズが違う、CRC-32 が合わない、ZIP の暗号化がある（EPUB 3.2 OCF は ZIP の暗号化を認めない。暗号化は `encryption.xml` で表す）、展開できない → `CORRUPT`。
5. 返す配列は、呼ぶ側のものにする（ライブラリの内部の領域と共有しない）。

**ファイルを読めないとき：** `ZipSource.readAt` が投げた例外は、判定の理由にしない。そのまま呼ぶ側へ投げる（作業コピーを読めないのは、本の問題でなく、環境の問題。`CORRUPT` と答えると、利用者が、壊れていない本を捨ててしまう）。zip.js が、読み出しの失敗を別のエラーに包んで投げ直しても、元の例外を投げる。`Error` でない値が投げられたときは、`Error`（`cause` に元の値）にして投げる。入力の読み出しに一度でも失敗したら、そのあとの失敗は、すべて、最初の例外で投げる（入力が壊れたあとの失敗を、本の問題と区別しない。`readBytes` を同時に呼んでも、読み出しの失敗が `CORRUPT` に化けない）。

**zip.js の設定：** `useWebWorkers: false`（main で Worker を起こさない）、`checkSignature: true`（CRC-32 を確かめる。zip.js の既定は `false`）。この設定は、ZIP の読み手に 1 度だけ渡し、項目の読み出しは、これを引き継ぐ（zip.js の仕様。二重に渡さない。二重だと、片方が効いていなくても、試験で気づけない）。厳しさ（`strictness`）と名前の検査（`filenameValidation`）は、既定の `balanced`。名前の符号化は、既定のまま（zip.js が、フラグのない UTF-8 の名前も UTF-8 として読むことを、M2-07b の試験で確かめる）。

**あえてやらなかったこと：**

- 厳しさを `strict` にすること：先頭・末尾の余りも断るので、取り込める本が減る。曖昧な ZIP（終端の記録が複数あるなど）は、`balanced` が断る。
- 申告の展開サイズだけを信じること：zip.js は、申告より多くは展開しないが、ライブラリの動きに頼らず、読んだ量でも止める（`LimitedWriter`）。ライブラリを上げたときに、この守りが崩れないようにするため。
- 項目の名前を、正規化・大文字小文字の無視・百分率の復号で探すこと：呼ぶ側（OPF の読み取り。M2-07c）が、決めた形に直してから、完全一致で探す。大文字小文字だけが違う名前を、重複として断ることもしない（EPUB 3.2 OCF は誤りとするが、完全一致で探す限り、害がない）。
- `mimetype` の局所ヘッダーに、追加の欄がないことの検査：EPUB 3.2 OCF は、ないことを求めるが、判定の結果が変わらず、断る本が増えるだけ。
- ファイルを、まるごとメモリに読むこと：最大 200 MB（`IMPORT_MAX_FILE_BYTES`）になる。位置を指定して、必要な所だけ読む。
- 要求どおりの大きさの領域を、読む前に用意すること：ZIP の終端の記録は、中央ディレクトリの大きさとして、巨大な嘘の値（4 GiB 近く）を書ける。zip.js は、その大きさで読もうとする。`ZipSource.readAt` は、ファイルの終わりまでに切り詰めてから、領域を用意する。
- zip.js の既定の入口（`@zip.js/zip.js`）：Worker と WebAssembly を含み、main に不要。
- `Blob` を通して読むこと（`fs.openAsBlob` など）：読み出しの失敗を、判定の理由と区別して扱えない。

### 9.6 XML の読み取りと、container.xml・OPF の読み取り（main/import）

M2-07c1。§9.2 の 5・6・8・9・10 の、XML を読む部分。ZIP から項目を取り出すこと（§9.5）と、保護の判定（§9.3）と、判定の組み立て（§9.7）は、ここではしない。ここの部品は、バイト列（XML）か、読んだ木を受け取る関数で、ファイルにも ZIP にも触らない。

#### 9.6.1 ライブラリ

`saxes` 6.0.0（ISC。依存は `xmlchars` 2.2.0〔MIT〕だけ。どちらも、インストール時のスクリプトを持たない。版は基本設計§3.3.1）を、`xml.ts` の中だけで使う。選んだ理由：

- 名前空間を解決する（`xmlns: true`）。接頭辞の違い（`opf:package` と、既定の名前空間の `package`）を、同じ要素として扱える。本を描く foliate-js も、名前空間つきで要素を探す（`getElementsByTagNameNS`）ので、同じ要素が見える。
- 仕様どおりに厳しい。sax を作り直したもので、閉じ忘れ・複数のルート・重複した属性・ルートの外の文字・定義のない実体・使えない文字を、エラーにする（saxes の README）。
- DTD の実体を展開しない（saxes の README。展開爆弾・外部の実体が、起きない。§5.23 で確かめる）。
- DOM が要らない（main に DOM はない）。純粋な JavaScript で、WebAssembly も、ネイティブの部品も使わない。
- jsdom（31 系）が使っている（`saxes ^6.0.0`）。更新は止まっている（最新の 6.0.0 の公開は 2021-11-07）が、XML 1.0 の仕様は動かない。取り替えられるように、ライブラリは `xml.ts` の中に閉じ込める。

選ばなかったもの：`sax`（saxes の元。「厳密モード」でも、整形式でない XML を受け入れる〔saxes の README〕）、`fast-xml-parser`（依存が 6 つあり、名前空間を解決しない）、`@xmldom/xmldom`（DOM を作る。木の部品は、自作で足りる）。

#### 9.6.2 木と読み方（`xml.ts`）

```ts
/** 検査用の軽い木。名前は、接頭辞を除いた名前（局所名）と、名前空間の URI で持つ */
interface XmlAttribute { readonly name: string; readonly namespace: string; readonly value: string }
interface XmlElement {
  readonly name: string;
  readonly namespace: string;                    // 名前空間の URI。なければ ''
  readonly attributes: readonly XmlAttribute[];  // 名前空間の宣言（xmlns・xmlns:x）は含めない。接頭辞のない属性の namespace は ''
  readonly children: readonly XmlElement[];
  readonly text: string;                         // 直下の文字列（子の間の文字列も、順につなげる。CDATA も含む）
}
/** 既定は §13 の IMPORT_MAX_XML_BYTES・IMPORT_MAX_XML_DEPTH・IMPORT_MAX_XML_NODES */
interface XmlLimits { readonly maxBytes: number; readonly maxDepth: number; readonly maxNodes: number }
type XmlFailure = 'CORRUPT' | 'TOO_LARGE';
declare function parseXml(bytes: Uint8Array, limits?: XmlLimits): Result<XmlElement, XmlFailure>;
```

次の順に確かめる。

1. バイト列が `maxBytes` を超える → `TOO_LARGE`（読み始めない）。ちょうど `maxBytes` なら読む。
2. UTF-8 として読む。先頭の BOM（EF BB BF）は捨てる。UTF-8 として正しくないバイト列（UTF-16 の BOM つきの文書も）→ `CORRUPT`。XML 宣言の `encoding` は見ない。
3. 先頭から読みながら、木を作る。整形式でない（閉じ忘れ、複数のルート、ルートの外の文字、重複した属性、束縛のない接頭辞、定義のない実体、使えない文字、ルートがない、空）→ `CORRUPT`。要素の入れ子が `maxDepth` を超える、または、要素と属性（名前空間の宣言も数える）の合計が `maxNodes` を超える → その場で止めて `TOO_LARGE`。整形式でないことと、上限を超えることの両方がある文書は、先に起きた方の理由にする。
4. コメント・処理命令・`DOCTYPE` は読み捨てる。`DOCTYPE` の中の実体の宣言は使わない（その実体を参照すると、定義のない実体として `CORRUPT`。外部の実体は、読みにいかない）。

`parseXml` は、XML の不備では例外を投げない（失敗を値で返す）。

木から引く、2 つの小さな関数も、`xml.ts` に置く（container.ts・opf.ts と、保護の判定〔M2-07c2〕が使う）。

```ts
/** 名前空間のない属性の値。ない → undefined。接頭辞つきの属性（`x:id`）は、別の属性として扱い、`id` としては見ない */
declare function attributeValue(element: XmlElement, name: string): string | undefined;
/** 直下の子のうち、名前空間と名前が一致するものを、出てきた順に（接頭辞は見ない。孫より深くは探さない） */
declare function childrenOf(element: XmlElement, namespace: string, name: string): readonly XmlElement[];
```

#### 9.6.3 container.xml（`container.ts`）

```ts
declare function readRootfilePath(root: XmlElement): Result<string, 'CORRUPT'>;
```

- ルートが `container`（名前空間 `urn:oasis:names:tc:opendocument:xmlns:container`）。その直下の、最初の `rootfiles` の直下にある `rootfile` のうち、`media-type` が `application/oebps-package+xml`（完全一致）の最初のものの、`full-path` を返す。
- ルートが違う、`rootfiles` がない、該当する `rootfile` がない、`full-path` がない・空 → `CORRUPT`。
- 返す文字列は、そのまま（先頭の `/` や `./` も直さない）。呼ぶ側は、その名前で、ZIP の項目を完全一致で探し（§9.5）、ない → `CORRUPT`（§9.2 の 5）。
- 「`media-type` が OPF の最初の `rootfile`」を選ぶのは、foliate-js の選び方と同じにするため（判定した OPF と、表示に使う OPF が、食い違わないように）。

#### 9.6.4 package の版（`opf.ts`）

```ts
declare function readPackageVersion(root: XmlElement): Result<'3.0' | '3.1', 'CORRUPT' | 'UNSUPPORTED_VERSION' | 'INVALID_VERSION'>;
```

- ルートが `package`（名前空間 `http://www.idpf.org/2007/opf`）でない → `CORRUPT`。
- `version` 属性（名前空間なし）の値を、文字列のまま使う（前後の空白もそのまま。数値にしない）。`3.0` または `3.1` と完全に一致 → ok。`[0-9]+\.[0-9]+`（ASCII の数字）に完全に一致して、上の 2 つでない（`2.0`、`3.2`、`4.0`、`3.10`、`03.0`、`3.00` など）→ `UNSUPPORTED_VERSION`。それ以外（属性がない、空、`30`、`3`、`3.0.1`、` 3.0`、全角の数字など）→ `INVALID_VERSION`。

#### 9.6.5 manifest と spine（`opf.ts`）

```ts
/** 属性がなければ ''（`properties` は []） */
interface ManifestItem { readonly id: string; readonly href: string; readonly mediaType: string; readonly properties: readonly string[] }
interface SpineItem { readonly idref: string; readonly properties: readonly string[] }
interface OpfStructure { readonly manifest: readonly ManifestItem[]; readonly spine: readonly SpineItem[] }
declare function readStructure(root: XmlElement): Result<OpfStructure, 'CORRUPT'>;
```

- ルートが `package`（§9.6.4）でない → `CORRUPT`。`package` の直下の、最初の `manifest` と、最初の `spine`。どちらかがない → `CORRUPT`。
- `manifest` の直下の `item` を、順に、すべて読む。`properties`（`item`・`itemref` とも）は、空白（半角の空白・タブ・改行）で分けた語の並び（空の語は捨てる）。
- `spine` の直下の `itemref` が 0 件 → `CORRUPT`。`itemref` の `idref` が、ない・空、または、同じ `id`（空でない）の `item` が `manifest` にない → `CORRUPT`。`id` が重複する `item` は、エラーにしない（`itemref` の指す先が、あることだけを確かめる）。`linear="no"` の `itemref` も数える。

#### 9.6.6 レイアウト（`opf.ts`）

```ts
declare function isFixedLayout(root: XmlElement, structure: OpfStructure): boolean;
```

次のどちらかなら `true`（§9.2 の 9）。

- `package` の直下の `metadata`（複数あれば、すべて）の直下に、`meta`（名前空間 OPF）で、`property` が `rendition:layout` で、文字列（前後の空白を除く）が `pre-paginated` のものが 1 つでもある（`refines` があるものも数える）。値は、大文字小文字を区別する。
- `structure.spine` の `itemref` の `properties` に、`rendition:layout-pre-paginated` の語が 1 つでもある。

`reflowable` の指定は、ほかの指定を打ち消さない（1 か所でも固定なら、断る）。

#### 9.6.7 書誌（`opf.ts`）

```ts
interface Bibliography {
  readonly title: string | null;                                 // 書名がないときの扱いは、取り込み（M2-08）が決める
  readonly authors: readonly string[];
  readonly language: string | null;
  readonly pageProgressionDirection: PageProgressionDirection;   // 'ltr' | 'rtl' | 'default'（§4.1）
  readonly cover: ManifestItem | null;                           // href は、OPF からの相対のまま（解決は M2-08）
}
declare function readBibliography(root: XmlElement, structure: OpfStructure): Bibliography;
```

欠落は正常で、失敗しない（§9.2 の 10）。

- 文字列は、前後の空白（半角の空白・タブ・改行）を除き、中の空白の連続を、1 つの半角の空白にする。全角の空白は触らない（姓と名の間の全角の空白を、変えない）。空になったものは、ないものとして扱う。
- `title`：`package` の直下の `metadata`（複数あれば、出てきた順に、すべて）の直下の `dc:title`（名前空間 `http://purl.org/dc/elements/1.1/`）のうち、空でない最初のもの。`authors`：同じ `dc:creator` のうち、空でないものすべて（出てきた順。重複は消さない）。`language`：同じ `dc:language` のうち、空でない最初のもの（形は確かめない）。
- `pageProgressionDirection`：`spine` の `page-progression-direction` 属性が `ltr`・`rtl`・`default` のどれか → その値。ない・ほかの値 → `default`。
- `cover`：`manifest` の、`properties` に `cover-image` の語がある最初の項目。なければ、EPUB 2 の書き方（`metadata` の直下の `meta` のうち、`name` が `cover` の最初のものの `content` が、`manifest` の `id`〔空でない〕に一致する項目。2 つ目以降の `meta` は見ない）。どちらもなければ `null`。EPUB 2 の書き方も見るのは、foliate-js が見るため（§9.2 の 10 の「`cover-image` の項目」を、広げた）。

#### 9.6.8 あえてやらなかったこと

- 名前空間を見ない探し方（接頭辞つきの名前での一致、要素をどの深さでも探すこと）：foliate-js は、名前空間つきで探す。判定が、描く側と違う要素を見ると、判定した本と、開く本が食い違う。標準の位置（`container/rootfiles/rootfile`、`package/manifest/item` など）の直下だけを見る。
- UTF-16 や、XML 宣言の `encoding` に従った読み方：foliate-js は、XML を UTF-8 の文字列として読む（zip.js の `TextWriter`）。取り込みだけが読める本は、開けない本になる。
- 木を作らずに、必要な所だけを取り出すこと（ストリーム）：保護の判定（M2-07c2）の `encryption.xml` も、同じ木を使う。メモリは、上限（深さ、要素と属性の数）で守る。実測（saxes 6.0.0、Node 26）では、1,600 万バイトの `<a/>`（約 400 万要素）を、上限なしで木にすると、約 2.6 秒・約 560 MB になる。
- XML の大きさの上限だけで守ること：小さい文書でも、要素の洪水で、メモリが膨らむ。
- DTD の実体（内部・外部）を解決すること：展開爆弾と、外部のファイルを読みにいく入口になる。
- `id` の重複・`manifest` の項目の属性の欠落の検査：本を開く側（foliate-js）が受け入れるので、取り込みで断らない。
- `fixed-layout` の `meta`、`ibooks:` などの独自の指定を見ること：判定表（§9.2 の 9）にない。要件（FR-LIB-05）の固定レイアウトは、`rendition:` の指定で決める。
- `href` の解決（OPF からの相対、`%` の復号、`..`）：表紙の取り出し（M2-08b。§9.8.1）が行う。
- `guide` の `reference type="cover"` を表紙として見ること：EPUB 2 の古い書き方。foliate-js は見るが、取り込みの書誌では見ない（その本は、一覧に表紙なしで出る。読むことには影響しない）。
- `META-INF/com.apple.ibooks.display-options.xml`・`com.kobobooks.display-options.xml` の `fixed-layout`：foliate-js は、これを見て固定レイアウトにする。判定表（§9.2 の 9）にない独自の指定なので、`rendition:` の指定がなく、この指定だけの本は、取り込めてしまう（既知）。
- package の `prefix` 属性による、接頭辞の読み替え：`rendition:` は、EPUB 3 があらかじめ決めている接頭辞だけを見る。
- 属性の値の補正（前後の空白を除く、小文字にそろえる）：`version`・`properties`・`media-type` などは、書いてあるとおりに使う。本を開く側が受け付けない書き方を、取り込みが通さないため。補正するのは、書誌の文字列（表示用）だけ。
- 前後の空白を、正規表現（`\s+$` の形）で除くこと：空白が長く続く文字列（最大 16 MB）で、時間が長さの二乗で増える（実測、Node 26：4 万文字で約 2.7 秒、8 万文字で約 9.4 秒）。1 文字ずつ見る。
- `manifest`・`spine` が複数あるとき、すべてを見ること：本を開く側（foliate-js）は、最初のものだけを見る。判定する構造と、開く構造を、そろえる。`metadata` は、固定レイアウトの見落としを避け、書誌の欠落を減らすため、すべて見る。
- 書誌の文字列の長さの制限：保存の前に、取り込み（M2-08）が決める。
- `dc:language` の形の検査、`dc:creator` の `role` による絞り込み、`title-type` による書名の選び分け：書誌は、表示のための情報で、判定に使わない。
### 9.7 判定の組み立て（main/import）

M2-07c2。§9.2 の 3〜10 を、表の順に行って、取り込みの判定（`inspectEpub`）にする。ZIP を開く部分は §9.5、XML・OPF を読む部分は §9.6、保護の判定は §9.3。ファイルのコピーと SHA-256（§9.2 の 1・2）、登録（§9.4）は、M2-08。

**型と関数（`src/main/import/`）：**

```ts
/** ZIP の項目を、XML の木にして返す。項目がなければ ok(null)（xml-entry.ts）。読む上限は IMPORT_MAX_XML_BYTES */
declare function readXmlEntry(
  zip: Pick<EpubZip, 'readBytes'>,
  name: string,
): Promise<Result<XmlElement | null, 'CORRUPT' | 'TOO_LARGE'>>;

/** 保護の判定（§9.3。protection.ts）。保護がなければ ok(null)。あれば、拒否の理由 */
declare function checkProtection(
  zip: Pick<EpubZip, 'has' | 'readBytes'>,
): Promise<Result<null, 'DRM' | 'UNKNOWN_PROTECTION' | 'CORRUPT' | 'TOO_LARGE'>>;

/** inspect.ts。`inspectEpub` は、ファイルを開いて、`inspectEpubSource` に渡す */
declare function inspectEpubSource(source: ZipSource): Promise<Result<InspectedEpub, ImportRejectReason>>;
declare function inspectEpub(workingCopyPath: string): Promise<Result<InspectedEpub, ImportRejectReason>>;
```

**手順：** 次の順に確かめ、どれかに当たれば、その理由で返す。

1. `openEpubZip(source)`（§9.5）。失敗は、その理由（`NOT_EPUB`・`CORRUPT`・`TOO_LARGE`）。
2. `META-INF/container.xml` を `readXmlEntry` で読む。ない → `CORRUPT`。`readRootfilePath`（§9.6.3）で、OPF の名前を得る。
3. OPF を、その名前と完全一致する項目として、`readXmlEntry` で読む。ない → `CORRUPT`。
4. 版（§9.6.4）：`UNSUPPORTED_VERSION`・`INVALID_VERSION`・`CORRUPT`。
5. 保護（§9.3）：`DRM`・`UNKNOWN_PROTECTION`・`CORRUPT`・`TOO_LARGE`。
6. manifest と spine（§9.6.5）：`CORRUPT`。
7. 固定レイアウト（§9.6.6）：1 か所でもあれば `FIXED_LAYOUT`。
8. 書誌（§9.6.7）を読み、`{ packagePath, bibliography }` を返す。

XML を読むときの上限は、どれも `IMPORT_MAX_XML_BYTES`（項目の大きさ）、`IMPORT_MAX_XML_DEPTH`・`IMPORT_MAX_XML_NODES`（木の深さと数。§9.6.2）。超えれば `TOO_LARGE`。

**閉じること：** 入力（`source`）は、成功・失敗（理由を返す）・例外の、どの場合も、返す前に閉じる（`inspectEpubSource` は、`source` の持ち主になる）。ZIP を開けなかったときは、`openEpubZip`（§9.5）が閉じるので、もう一度は閉じない。ZIP を開いたあとの、判定の途中で例外が出たときは、閉じるときの失敗より、元の例外を優先して投げる。成功したあと・理由を返したあとの、閉じるときの失敗は、そのまま投げる（ファイルを解放できないことを、隠さない）。

**ファイルを読めないとき：** ファイルを開けない・読めない（権限、入出力の失敗）は、判定の理由にせず、例外のまま呼ぶ側へ投げる（§9.5）。権限・ディスクの理由への対応づけは、取り込みの登録（M2-08）が行う。

**あえてやらなかったこと：**

- `inspectEpub` が、ZIP を開いたまま返すこと：登録（M2-08）は、表紙を取り出すとき、もう一度開く。判定と登録の間に、ファイルを開いたままにすると、閉じる責任が、呼ぶ側に移る。
- 判定の途中の項目（`container.xml`・OPF・`encryption.xml`・`rights.xml`）以外を読むこと：本文・画像・字体は、読まない。
- OPF の名前（`full-path`）を、正規化して探すこと：本を開く側（foliate-js）は、完全一致で探す（§9.5）。
- 検査を、並べて行うこと：表の順序が、理由の優先順位になる（版が不正な DRM の本は、`INVALID_VERSION`）。
- `inspectEpub` に、判定の部品を差し替える引数を足すこと：ZIP の入力（`ZipSource`）を差し替えられる `inspectEpubSource` で、試験に足りる。


### 9.8 書誌の整え方と、表紙の取り出し（main/import）

M2-08b。§9.2 の 10 の続き。判定（`inspectEpub`。§9.7）が返した書誌（`Bibliography`。§9.6.7）を、保存できる形（`Book` の一部。§4.2）に整え、表紙を、ZIP から取り出して、保存するバイト列と拡張子にする。表紙のファイルへの保存、`Book` の組み立て、索引への登録は、ここではしない（§9.4.2。M2-08c・d）。入れ物は、3 つの部品：`href.ts`（9.8.1）、`cover.ts`（9.8.2）、`book-info.ts`（9.8.3）。

#### 9.8.1 `href` の解決（`href.ts`）

```ts
/** OPF からの相対の `href` を、ZIP の項目の名前にする。解決できなければ `null` */
declare function resolveHref(packagePath: string, href: string): string | null;
```

`packagePath` は、`InspectedEpub.packagePath`（OPF の項目の名前。§9.1）。返す名前は、ZIP の項目と**完全一致**で探す（§9.5）。ZIP のどの項目とも、ファイルの道とも、結びつけない（名前を、ファイルの道に使わない）。

**手順（上から順に。どれかに当たれば `null`）：**

1. `href` が空。
2. `href` に、制御文字（U+0000〜U+001F、U+007F）、`\`、`?`、`#` がある。`?`（問い合わせ）と `#`（断片）は、manifest の項目の名前にならない。名前の一部としての `?`・`#` は、`%3F`・`%23` と書く（復号のあとは、許す）。
3. `href` が、スキームで始まる：英字で始まり、英数字・`+`・`-`・`.` が続いて、`:` がある（`http:`・`data:`・`file:`・`urn:`、`C:` も）。
4. `href` が `/` で始まる（絶対パス、`//ホスト`）。EPUB は、`href` を、OPF からの相対で書く。
5. `packagePath` の、最後の `/` より前（OPF のあるフォルダ）に、空・`.`・`..` の部分がある（先頭の `/` も）。`packagePath` が `/` を含まなければ、OPF のあるフォルダは、本の直下。
6. `href` を `/` で分け、各部分を `decodeURIComponent` で復号する。復号できない（`%` のあとが 16 進 2 桁でない、UTF-8 として正しくない）。
7. 復号した部分を、前から順に、OPF のあるフォルダの部分のあとに積む：`.` は飛ばす。`..` は、積んだ最後の 1 つを外す（外すものがなければ、本の外へ出るので `null`）。空の部分（`a//b`、`a/`）は `null`。`/`・`\`・制御文字を含む部分（`%2F` で、区切りを作らせない）も `null`。それ以外は積む。
8. 最後の部分が `.` か `..`（`.`、`a/.`、`a/..`）。フォルダを指す書き方で、ファイルの名前にならない。復号のあとの `.`・`..`（`%2e`）も同じ。
9. 積んだ部分を、`/` でつないで返す（最後の部分は名前で、積んだ最後は、その名前なので、空にはならない）。

復号のあとの `.`・`..`（`%2e%2e`）も、`.`・`..` として扱う（URL を読む実装が、そうするため）。大文字小文字、Unicode の正規化（NFC・NFD）は、直さない。

**あえてやらなかったこと：**

- 本の外へ出る `..` を、根で止めて、本の中として扱うこと（`new URL` の動き）：本を開く側（foliate-js）は、そうして、本の中の別の項目を読む。取り込みの表紙は、見つからない（表紙なし）ほうに倒す。本の外を指す書き方を、本の中の項目に、読み替えない。
- `/` で始まる `href`（絶対パス）を、本の根からの道として、解決すること：EPUB の `href` ではない。表紙が一覧に出ない本が、まれにあるだけで、読むことには、影響しない。
- `?`・`#` を、取り除いて解決すること：manifest の項目の `href` に、問い合わせも断片も、書かない。
- 先頭・末尾の空白を取り除くこと、`\` を `/` に読み替えること、`%` の不正な並びをそのまま使うこと：ある書き方を、別の書き方に直すと、解決した名前が、人が読む名前と、食い違う余地ができる。
- `href` を、名前の大文字小文字を無視して探すこと：ZIP の項目は、完全一致で探す（§9.5）。
- ファイルの道としての正規化（`path.posix.normalize`・`path.resolve`）：ZIP の項目の名前は、ファイルの道ではない。`path` は、`..` を、根で止める。

#### 9.8.2 表紙の取り出し（`cover.ts`）

```ts
/** 保存する表紙の拡張子。`COVER_EXTENSIONS`（§13）のうち、中身から決められるもの（`jpeg` は、`jpg` に決める）。型で、定数との食い違いを止める */
type CoverImageExtension = Extract<(typeof COVER_EXTENSIONS)[number], 'jpg' | 'png' | 'gif' | 'webp'>;

/** 保存する表紙（拡張子は、中身の先頭のバイト列で決める） */
interface CoverImage {
  readonly extension: CoverImageExtension;
  readonly bytes: Uint8Array;
}

/** 先頭のバイト列で、画像の種類を決める。対応する種類でなければ `null` */
declare function detectCoverExtension(bytes: Uint8Array): CoverImageExtension | null;

/** 表紙の項目（`Bibliography.cover`。§9.6.7）を、開いた ZIP から取り出す。取り出せなければ `null`（表紙なし。FR-LIB-02） */
declare function readCover(
  zip: Pick<EpubZip, 'readBytes'>,
  packagePath: string,
  item: ManifestItem | null,
): Promise<CoverImage | null>;

/** `source`（EPUB の ZIP）を開いて、`readCover` を行い、閉じる。`inspectEpubSource`（§9.7）と同じ持ち主の決まり */
declare function extractCoverFromSource(
  source: ZipSource,
  packagePath: string,
  item: ManifestItem | null,
): Promise<CoverImage | null>;

/** 作業コピーのファイルから、取り出す。`item` が `null` のときは、ファイルを開かない */
declare function extractCover(
  path: string,
  packagePath: string,
  item: ManifestItem | null,
): Promise<CoverImage | null>;
```

**`readCover` の手順：**

1. `item` が `null` → `null`。
2. `resolveHref(packagePath, item.href)`（9.8.1）。`null` → `null`（ZIP を読まない）。
3. その名前の項目を、`zip.readBytes(名前, IMPORT_MAX_COVER_BYTES)` で読む。項目がない・読めない（`CORRUPT`）・上限を超える（`TOO_LARGE`）→ `null`。
4. 読んだ中身の先頭のバイト列で、種類を決める（下の表）。決められない → `null`。
5. `{ extension, bytes }` を返す。

**画像の種類（先頭のバイト列）：**

| 種類 | 先頭のバイト列（16進） | `extension` |
|---|---|---|
| JPEG | `FF D8 FF` | `jpg` |
| PNG | `89 50 4E 47 0D 0A 1A 0A` | `png` |
| GIF | `47 49 46 38 37 61` または `47 49 46 38 39 61`（`GIF87a`・`GIF89a`） | `gif` |
| WebP | `52 49 46 46`（`RIFF`）、4 バイト（大きさ）を飛ばして、`57 45 42 50`（`WEBP`） | `webp` |

どれにも当たらなければ `null`（SVG・BMP・TIFF・AVIF などは、表紙にしない）。`jpeg` は、書かない（`jpg` に決める）。`COVER_EXTENSIONS` に `jpeg` があるのは、`app://cover/` が、探す名前として持つため（§7.3）。`CoverImage.extension` は、`BookToRegister.cover.extension`（§9.4.2。M2-08c）に、そのまま渡せる。

**失敗の扱い：**

| 状況 | 結果 |
|---|---|
| `item` が `null`、`href` を解決できない、項目がない、項目が壊れている（`CORRUPT`）、上限を超える（`TOO_LARGE`）、画像の種類が決められない | `null`（表紙なし。取り込みは、続ける） |
| `source` の読み出しの失敗（権限、入出力） | 例外のまま（`inspectEpubSource` と同じ。判定のあとに、同じファイルが読めなくなるのは、データフォルダの異常） |
| ZIP として開けない（判定を通ったあとの、同じファイルでは、起きないはず） | `null`（`openEpubZip` が、`source` を閉じる） |

**閉じること（`extractCoverFromSource`）：** `source` の持ち主になる。`item` が `null` のときは、ZIP を開かずに、閉じて `null`。それ以外は、成功・`null`・例外のどの場合も、返す前に 1 回だけ閉じる。ZIP を開けなかったときは、`openEpubZip` が閉じるので、もう一度は閉じない。読む途中の例外は、閉じるときの失敗より優先して投げる。成功したあと・`null` を返すときの、閉じるときの失敗は、そのまま投げる。

**あえてやらなかったこと：**

- manifest の `media-type` を信じること：宣言と中身が違う本がある。種類は、中身で決める（保存名の拡張子と、`app://cover/` が返す `Content-Type` が、中身と食い違わないように。§7.3）。宣言が、`image/svg+xml` や、ほかの種類でも、中身が上の 4 種類なら、表紙にする。
- SVG を表紙にすること：画像の中に、スクリプトや外部の参照を持てる。`img` で表示すれば動かないが、取り込む種類を増やす理由は、ない。
- 表紙の縮小・変換、画素数の上限：保存するのは、元のバイト列。一覧は、ブラウザが縮めて描く。極端に大きい画素数の画像（展開爆弾）で、描く側のメモリを使い切らせる攻撃は、ここでは止めない。一覧の描画（M3-03）が、画像の読み込みに失敗しても、代替の表紙を出す。バイト数の上限（`IMPORT_MAX_COVER_BYTES`）だけを置く。
- 表紙の先頭だけを読んで、種類を先に確かめること：保存する中身が、全部必要で、上限が小さい。種類が合わない本は、まれ。
- `guide` の `reference type="cover"`、先頭の章の最初の画像を表紙にすること：判定表にない（§9.6.8）。
- 表紙の項目の `href` の、拡張子で種類を決めること：中身で決める。
- 同じファイルを、判定（`inspectEpub`）の中で、開いたまま読むこと：判定は、ZIP を返さない（§9.7）。ここで、もう一度開く。

#### 9.8.3 書誌の整え方（`book-info.ts`）

```ts
/** `Book`（§4.2）のうち、書誌から決める項目 */
type BookInfo = Pick<Book, 'title' | 'authors' | 'language' | 'pageProgressionDirection'>;

/** 書名がなく、ファイル名からも作れないときの書名 */
declare const UNTITLED_BOOK_TITLE: '無題';

/** `fileName` は、選んだファイルの名前（フォルダの部分を含まない）。`Book.originalFileName`（§4.2）と同じ値 */
declare function tidyBibliography(bibliography: Bibliography, fileName: string): BookInfo;
```

書誌（§9.6.7）は、すでに、前後の空白を除き、中の空白の連続を 1 つの半角の空白にしている。ここでは、そのうえで、表示と保存のために、次を行う（文字列を整える部品は、書名・著者・言語で同じ）。

**文字列の整え方（上から順に）：**

1. 制御文字（Unicode の分類 `Cc`）を取り除く。ただし、`U+0009`〜`U+000D`・`U+0085`（改行・タブなど）は、半角の空白 1 つにする（単語がつながらないように）。双方向の制御（`U+202A`〜`U+202E`、`U+2066`〜`U+2069`）も取り除く（一覧の中で、前後の文字の並びを、入れ替えられないように）。書字の指定に使う、ゼロ幅の接合子（`U+200C`・`U+200D`）などは、取り除かない（ペルシア語・インドの文字・絵文字に必要）。
2. 半角の空白の連続を 1 つにし、前後の半角の空白を取り除く（全角の空白・`U+00A0` は触らない。§9.6.7 と同じ）。
3. Unicode の正規化形 NFC にする（macOS のファイル名は、濁点が分かれた形〔NFD〕で来る。絞り込み〔FR-LIB-08〕が、同じ文字を、同じに扱えるように）。
4. 上限の文字数（下）を超えるなら、先頭の「上限 − 1」文字（Unicode のコードポイント）に `…`（`U+2026`）を付けて、上限の文字数にする。ちょうど上限なら、そのまま。

**項目ごとの決まり：**

| 項目 | 決まり |
|---|---|
| `title` | 書誌の `title`（なければ `''`）を整える。空なら、`fileName` の末尾の `.epub`（大文字小文字は区別しない）を 1 つ取り除いたものを、同じに整える。それも空なら、`UNTITLED_BOOK_TITLE`（`無題`）。上限は `BOOK_TITLE_MAX_CHARS`（200）。 |
| `authors` | 書誌の `authors` の、前から順に、1 人ずつ整える。空になったものは捨てる。1 人の上限は `BOOK_AUTHOR_MAX_CHARS`（100）。人数の上限は `BOOK_MAX_AUTHORS`（20）：整えて空でない人が、上限に達したら、あとは見ない。重複は消さない（§9.6.7）。 |
| `language` | 整えたあと、`_` を `-` にする（`ja_JP` → `ja-JP`）。空、または `BOOK_LANGUAGE_MAX_CHARS`（35）を超える → `null`。`Intl.getCanonicalLocales` で、BCP 47 の形として正しいかを確かめ、正しければ、その正規の形（`EN-us` → `en-US`）。例外（形が正しくない）→ `null`。 |
| `pageProgressionDirection` | 書誌のとおり。 |

`Book.originalFileName` は、`fileName` をそのまま使う（呼ぶ側が決める。この部品は、触らない）。

**あえてやらなかったこと：**

- 書名がないとき、固定の文字（`無題`）だけにすること：蔵書に、書名のない本が何冊かあると、一覧で見分けられない。ファイル名は、利用者が付けた、見分けるための名前。ファイル名からも作れないときだけ、`無題`。
- 書名がないことを、`title` に空の文字列で保存して、表示のときに置き換えること：置き換えの規則が、一覧・絞り込み・書き出しの、画面ごとに散らばる。保存の形（`title` は、空でない文字列）を、1 か所で決める。
- 上限を超えた文字列を、断ること（取り込みの失敗にすること）：書誌は、表示のための情報で、判定に使わない（§9.6.8）。切って、取り込む。
- 上限を、UTF-16 の単位で数えること：サロゲートペア（絵文字、まれな漢字）の途中で、切ってしまう。コードポイントで数える。結合文字・絵文字の列の途中では、切れる（見た目の 1 文字が、2 つのコードポイントのとき）。字形の単位（`Intl.Segmenter`）で数えるほどの精度は、要らない。
- 全角の空白、`U+00A0`、ゼロ幅の空白（`U+200B`）、`U+FEFF` を取り除くこと：題名の中で、意味を持つことがある。表示の乱れは、画面側（`white-space` の指定）で扱える。
- 著者の重複を消すこと、`role`（著者・訳者・編者）で絞ること、`file-as`（読み）を使うこと：§9.6.8 のとおり、書誌は、表示のための情報。
- 言語の符号を、こちらの表で別の符号に直すこと（`jpn` → `ja` など）：正規の形（大文字小文字、変種の並び、ICU が持つ別名の置き換え）は、`Intl.getCanonicalLocales` に、すべて任せる。ICU のデータが、版で違うと、正規の形が変わることがあるが、保存した値は、取り込んだ時点の正規の形のままでよい（§4.2：BCP 47 の文字列）。
- 書名の、ファイル名に使えない文字の置き換え：書き出しのファイル名の作り方（M5）が、自分で決める（`EXPORT_TITLE_MAX_CHARS`。§13）。

## 10. 検索（renderer/domain/search）

### 10.1 型と関数

```ts
interface NormalizedText {
  text: string;            // 正規化後の文字列
  toOriginal: Int32Array;  // 正規化後の各UTF-16位置 → 元の文字列の位置。長さは text.length + 1
}

/** 書記素ごとに NFKC と小文字化を行い、位置の対応表を作る */
declare function normalizeWithMap(original: string): NormalizedText;

/** 検索語の正規化（位置の対応は不要） */
declare function normalizeQuery(query: string): string;

interface SearchHit {
  sectionIndex: number;
  start: number;            // 元の SectionText.text 上の位置
  end: number;
  before: string;           // 前の文脈（最大 SEARCH_CONTEXT_CHARS 文字）
  match: string;            // 元の文字列のまま
  after: string;
}

declare function findAll(section: SectionText, query: string): SearchHit[];
```

### 10.2 正規化の規則

1. `Intl.Segmenter('ja', { granularity: 'grapheme' })` で書記素に分ける。
2. 書記素ごとに `normalize('NFKC')` → `toLowerCase()` する。
3. 出力の各文字を、その書記素の開始位置に対応付ける。終端（`text.length` の位置）は元の文字列の長さに対応付ける。
4. 照合は正規化後の文字列で行い、一致した区間 `[s, e)` を `toOriginal[s]`・`toOriginal[e]` で元の位置に戻す。

半角カナと濁点（「ｶ」「ﾞ」）は、書記素の分け方によっては別の書記素になる【要確認：`Intl.Segmenter` の実装でまとまるか。まとまらない場合は、半角カナの直後の濁点・半濁点を同じ単位にまとめる処理を足す】。AC-30 の「ガ」が「ｶﾞ」全体に一致することを単体試験で確かめる。

### 10.3 検索の実行（application/services/search）

```ts
interface SearchService {
  /** 新しい検索を始める。前の検索は中止する。結果は章ごとに onBatch で届く */
  start(query: string, handlers: {
    onBatch(hits: SearchHit[]): void;
    onProgress(done: number, total: number): void;
    onDone(total: number): void;
  }): void;
  cancel(): void;
  /** 結果を選んだとき：CFIに変えて移動し、強調する */
  select(hit: SearchHit): Promise<Result<void, AppError>>;
}
```

- 検索ごとに世代番号を持ち、届いた結果の世代番号が現在と違えば捨てる（基本設計§7.4）。
- 入力の確定は、入力が止まってから `SEARCH_DEBOUNCE_MS` 後。
- 空の検索語は、一覧と強調を消すだけで検索しない。

## 11. renderer のアプリケーション層と状態

### 11.1 組み立て

```ts
interface Ports {
  storage: StoragePort;
  file: FilePort;
  shell: ShellPort;
  createEngine(): ReaderEngine;
  clock(): IsoDateTime;
  newId(): string;              // UUID v4
}

interface ElectronPortsOptions {
  createEngine: () => ReaderEngine;   // 組み立ての根（`main.tsx`）が渡す。foliate-js を import してよい場所は、`adapters/foliate` だけ（§3.1 D-04）
}

declare function createElectronPorts(api: ReaderApi, options: ElectronPortsOptions): Ports;
declare function createMemoryPorts(seed?: MemorySeed): Ports;   // UI試験用
```

`main.tsx` は、`window.readerApi` があれば Electron 用、なければメモリ用（Vite開発サーバー上のUI試験）を組み立てる。メモリ用は、試験から初期データ（`MemorySeed`）を渡せるようにする。Electron 用（`createElectronPorts`）は、M3-01c で作った（下の「Electron 用のポートの振る舞い」）。`window.readerApi` は、preload が公開する（§6.3）ので、Vite 開発サーバー上の画面には、ない。

```ts
interface MemorySeedBook {
  book: Book;
  epub?: Uint8Array;                        // 本の中身。`bookUrl` が `blob:` の URL にする。なければ、中身が空
  cover?: { bytes: Uint8Array; mediaType: string };  // 表紙の画像。`coverUrl` が `blob:` の URL にする。なければ、`null`（M3-03c）
  userData?: BookUserData;                  // なければ、空（位置なし・しおりなし・注釈なし）
}

interface MemorySeed {
  books?: MemorySeedBook[];                 // 蔵書（入れた順）
  settings?: Settings;                      // なければ `DEFAULT_SETTINGS`（§13）
  imports?: Record<string, ImportOutcome>;  // token ごとの、`importBooks` の結果
  now?: IsoDateTime;                        // `clock` が返す日時。なければ、現在の日時
  createEngine?: () => ReaderEngine;        // なければ、`createEngine` を呼ぶと例外（組み立ての誤りなので、Result にしない）
}
```

**メモリ用のポートの振る舞い**（場所：`src/renderer/adapters/memory/`。データはメモリの中だけで、ファイルには書かない。基本設計§8.1）：

- `StoragePort`：§5.2 の契約のとおり。`loadLibrary` は、蔵書を入れた順に返す（並び替えは UI の側。`domain/ordering.ts`。§11.7）。`bookUrl` は、本ごとに1つの `blob:` の URL（同じ本には同じ URL。媒体の種類は `application/epub+zip`。蔵書にない本は、中身が空）。`deleteBook` は、その本の URL も使えなくする（取得すると失敗する）。`coverUrl` は、常に `null`（表紙の画像は持たない。必要になったタスクで足す）。`exportBackup`・`restoreBackup` は `IO`（バックアップに対応しない）。`dataFolderPath` は、メモリ上であることを示す固定の文字列。
- `coverUrl`（M3-03c）：`cover` のある本には、本ごとに 1 つの `blob:` の URL（同じ本には同じ URL。媒体の種類は、シードの `mediaType`）。`cover` のない本・蔵書にない本には `null`（`Book.coverPath` は見ない：メモリ用は、パスを持たず、表紙の有無を `cover` で決める）。本を削除（`deleteBook`）すると、その本の本の URL と表紙の URL を、どちらも使えなくする。
- `importBooks`：`imports` の表のとおりに、結果を返す。`imported` は、蔵書に加わり、空の読書データができる。`duplicate`・`rejected` は、蔵書を変えない。`imported` の本がすでに蔵書にあるときも、蔵書と読書データを変えない（読書データを、空に戻して失わないため）。表にない token と、使い済みの token（1回で無効。§5.3）は `VALIDATION`。1回の呼び出しに、同じ token が2つあるときと、無効な token が1つでも混ざるときも、全体を `VALIDATION` にして、有効な token も使わない。
- `FilePort`：`pickEpubs`・`pickBackupZip`・`pickSaveTarget` は、利用者が取り消した（`CANCELLED`）。ダイアログの結果を決める仕組みは、使うタスクで足す（M3-04）。`fromDroppedFiles` は、ファイル名を token にする。`writeText` は成功する。
- `ShellPort`：どちらも成功する。
- `clock`・`newId`：`now` があれば固定の日時、なければ現在の日時。`newId` は UUID v4。
- 値の受け渡し：シード（`MemorySeed`）も、`imports` の表も、読み込むときに複製する。同じシードを複数の試験で使い回しても、片方の操作がもう片方に影響しない。

**Electron 用のポートの振る舞い**（M3-01c。場所：`src/renderer/adapters/electron/electron-ports.ts`。`window.readerApi`〔§6.3〕を、`Ports` につなぐだけの薄い層。規則は、持たない）：

- **呼び方：** ポートの関数 1 つは、窓口の関数を、ちょうど 1 つ、1 回だけ呼ぶ。引数は、そのまま渡し、返ってきた `Result` は、そのまま返す（作り直さない。失敗の形も変えない）。窓口は、拒否される Promise を返さない（§6.3）ので、ここで例外を捕まえない。

  | ポートの関数 | 呼ぶ窓口の関数 |
  |---|---|
  | `storage.loadLibrary()` | `library.load()` |
  | `storage.markOpened(bookId, at)` | `library.markOpened(bookId, at)` |
  | `storage.deleteBook(bookId)` | `library.delete(bookId)` |
  | `storage.loadSettings()`・`storage.saveSettings(settings)` | `settings.load()`・`settings.save(settings)` |
  | `storage.loadUserData(bookId)` | `userdata.load(bookId)` |
  | `storage.savePosition`・`upsertBookmark`・`deleteBookmark`・`upsertHighlight`・`deleteHighlight` | `userdata` の、同じ名前の関数 |
  | `storage.importBooks(sources)` | `import.run(sources)` |
  | `storage.exportBackup(target)`・`storage.restoreBackup(source)` | `backup.export(target)`・`backup.restore(source)` |
  | `storage.dataFolderPath()` | `app.dataFolderPath()` |
  | `file.pickEpubs()` | `import.pick()` |
  | `file.fromDroppedFiles(files)` | `import.fromDroppedFiles(files)` |
  | `file.pickBackupZip()` | `backup.pickZip()` |
  | `file.pickSaveTarget('backup', suggestedName)` | `backup.pickSave(suggestedName)` |
  | `file.pickSaveTarget('markdown', suggestedName)` | `file.pickSave('markdown', suggestedName)` |
  | `file.writeText(target, text)` | `file.writeText(target, text)` |
  | `shell.openExternal(url)`・`shell.showDataFolder()` | `shell.openExternal(url)`・`shell.showDataFolder()` |

- **URL：** `storage.bookUrl(bookId)` は `app://book/<bookId>`、`storage.coverUrl(bookId)` は `app://cover/<bookId>`（カスタムプロトコル。§7.3。`APP_SCHEME`・`APP_HOST_BOOK`・`APP_HOST_COVER`）。窓口は呼ばない。`coverUrl` は、本に表紙があるかを知らないので、常に URL を返す（`null` を返さない）。表紙のない本は、`Book.coverPath` が `null` なので、画面（M3-03c）が、その本には `coverUrl` を呼ばず、代替表紙を描く。
- **時計・識別子・エンジン：** `clock()` は、タイムゾーン付きの現在の日時（`new Date().toISOString()`）。`newId()` は、`crypto.randomUUID()`（UUID v4）。`createEngine()` は、`options.createEngine` を呼んで、その値を返す（呼ぶたびに呼ぶ）。
- **`window.readerApi` の型と、選び方：** renderer の全域の宣言（`src/renderer/window.d.ts`）で、`Window.readerApi` を `ReaderApi | undefined` とする。`main.tsx` は、あれば `createElectronPorts(window.readerApi, { createEngine })`、なければ `createMemoryPorts({ createEngine })` を、アプリの殻（`mountApp`）に渡す。
- **あえてやらなかったこと：**
  - `coverUrl` が、蔵書を覚えて、表紙のない本に `null` を返すこと：覚えた蔵書が、取り込み・削除のあとで古くなる（状態を持つ層になる）。表紙の有無は、`Book.coverPath` が、すでに持っている。
  - 失敗の再試行・通知・変換（`IO` を別の失敗にするなど）：`Result` を見て決めるのは、画面の側（M3-15 など）。
  - 窓口に渡す前の、値の検証：検証は、main の受け口（§6.3・§6.5）。ここで検証すると、2 か所になって、食い違う。
  - `createEngine` を、この層が持つこと：foliate-js を import してよい場所を増やさない。
  - 時計・識別子の差し替え（`now`）：固定は、メモリ用のポートの役目（UI試験。§15）。実 Electron の試験は、いま、固定する必要がない。

### 11.2 サービス

```ts
interface LibraryService {
  load(): Promise<Result<Book[], AppError>>;
  import(sources: ImportSource[]): Promise<Result<ImportOutcome[], AppError>>;
  markOpened(bookId: BookId): Promise<Result<void, AppError>>;      // 本を開けたとき、最終閲覧日時を、いまにする（M3-03d）
  delete(bookId: BookId): Promise<Result<void, AppError>>;
}

interface ReaderService {
  /** 本文を表示する要素（エンジンの入れ物）。UI が1回だけ置く。いつも同じ要素を返す（M3-07a） */
  element(): HTMLElement;
  open(bookId: BookId): Promise<Result<OpenedBook, AppError>>;
  close(): Promise<Result<void, AppError>>;          // 保留中の位置を保存してから閉じる（保存に失敗しても閉じる。M3-12a-1）
  /** いまの設定を、エンジンへ渡す（設定や OS の外観が変わったとき。M3-07b-1）。エンジンがまだなければ、何もしない */
  applySettings(): Promise<Result<void, AppError>>;
  flush(): Promise<Result<void, AppError>>;          // 終了時の保存依頼に応える。保留中の位置を保存して、結果を返す（M3-12a-1）
  /** 開いている本を、1つ動かす（キー操作から。M3-10b）。本が開いていない・閉じ始めた・前の移動が終わっていないときは、何もしない */
  move(move: EngineMove): Promise<void>;
  /** 目次の項目を選んだとき、その場所（`TocItem.href`）へ動かす（M3-11b）。本が開いていない・閉じ始めたときは、何もしない。失敗は、書き込み先で知らせる */
  goToHref(href: string): Promise<void>;
}

interface OpenedBook {
  book: Book;
  toc: TocItem[];
  userData: BookUserData;
  unresolvedHighlightIds: AnnotationId[];            // 位置不明
  positionRestore: PositionRestore;                  // ReaderEngine.open の戻り値（§5.4）を、そのまま渡す
}

interface PositionSaver {
  /** エンジンの位置変更を受ける。復元中は無視する */
  onRelocate(r: Relocation): void;
  setRestoring(restoring: boolean): void;
  flush(): Promise<Result<void, AppError>>;
}

// src/renderer/application/services/position-saver.ts（M3-12a-1）。本を開くたびに、その本のために1つ作る
declare function createPositionSaver(deps: {
  bookId: BookId;
  storage: Pick<StoragePort, 'savePosition'>;
  clock: () => IsoDateTime;               // `ReadingPosition.updatedAt` に入れる日時（`ports.clock`）
  onSaved: () => void;                    // 保存に成功するたび
  onFailure: (error: AppError) => void;   // 保存に失敗するたび
}): PositionSaver;

interface AnnotationService {
  addHighlight(input: { cfi: Cfi; text: string; color: HighlightColor; note: string }): Promise<Result<Highlight, AppError>>;
  updateHighlight(id: AnnotationId, patch: { color?: HighlightColor; note?: string }): Promise<Result<Highlight, AppError>>;
  deleteHighlight(id: AnnotationId): Promise<Result<void, AppError>>;
  addBookmark(label: string): Promise<Result<Bookmark, AppError>>;
  renameBookmark(id: BookmarkId, label: string): Promise<Result<Bookmark, AppError>>;
  deleteBookmark(id: BookmarkId): Promise<Result<void, AppError>>;
  /** 章順・位置順に並べる（engine.compareCfi を使う） */
  sortedHighlights(): Highlight[];
}

interface ExportService {
  exportMarkdown(): Promise<Result<void, AppError>>;  // §12
}
```

**LibraryService の作り（M3-03b・M3-04a。場所：`src/renderer/application/services/library-service.ts`）**：いまは `load`（M3-03b）と、取り込み（`import`・`pick`・`dropped`。M3-04a）。`delete`（M3-05）は、使うタスクで足す。

```ts
/** LibraryService が、蔵書の画面の状態を書き込む先。`state/library-sink.ts` の `createLibrarySink` が、libraryStore につなぐ */
interface LibrarySink {
  loading(): void;                                                   // 読み込みを始めた
  loaded(books: Book[], progress: ReadonlyMap<BookId, number>): void; // 読み込めた。progress は、読書位置のある本だけ（0〜1）
  loadFailed(error: AppError): void;                                  // 蔵書を読み込めなかった
  importStarted(total: number): void;                                 // 取り込みを始めた。全部で total 冊。1 冊目から始める（M3-04a）
  importProgress(current: number): void;                              // current 冊目（1 から数える）を始めた。2 冊目から
  importFinished(outcomes: ImportOutcome[]): void;                    // 取り込みが終わった（途中で止まったときも）。試した本の結果（試した順）
  importFailed(error: AppError): void;                                // 取り込みの呼び出し全体が失敗した。取り消し（CANCELLED）では呼ばない
  opened(bookId: BookId, at: IsoDateTime): void;                      // 本を開いたことを、索引に記録できた（M3-03d）。蔵書の中のその本の最終閲覧日時を、at にする
  markOpenedFailed(error: AppError): void;                            // 本を開いたことを、索引に記録できなかった（M3-03d）
}

declare function createLibraryService(deps: {
  storage: Pick<StoragePort, 'loadLibrary' | 'loadUserData' | 'importBooks' | 'markOpened'>;
  file: Pick<FilePort, 'pickEpubs' | 'fromDroppedFiles'>;
  sink: LibrarySink;
  /** いまの日時。`Ports.clock` を、関数で包んで渡す（取り出して呼ぶと、`this` が外れる。§11.1）。 */
  clock: () => IsoDateTime;
}): LibraryService;

interface LibraryService {
  /** 蔵書と、各本の進捗を読み込んで、`sink` に渡す。成功は、本（`loadLibrary` が返した順）を返す。 */
  load(): Promise<Result<Book[], AppError>>;
  /** 取り込み元（識別子）の本を、1 冊ずつ取り込む。成功は、試した本の結果（試した順）を返す（M3-04a） */
  import(sources: ImportSource[]): Promise<Result<ImportOutcome[], AppError>>;
  /** ［取り込む］：ダイアログで EPUB を選び、`import` する。取り消しは、何も変えず、`CANCELLED` を返す（M3-04a） */
  pick(): Promise<Result<ImportOutcome[], AppError>>;
  /** ドロップされたファイルを、`import` する（M3-04a） */
  dropped(files: File[]): Promise<Result<ImportOutcome[], AppError>>;
  /** 本を開けたことを、索引に記録する（その本の `lastOpenedAt` を、いまにする）。成功したら、蔵書の中のその本にも、同じ日時を入れる。失敗は、`sink` に知らせて、返す（M3-03d） */
  markOpened(bookId: BookId): Promise<Result<void, AppError>>;
}
```

**`load()` の規則：**

1. 呼ばれたら、`sink.loading()`。
2. `storage.loadLibrary()` が失敗なら、`sink.loadFailed(error)` を呼び、同じ失敗を返す（読書データは読まない）。保存形式の版が新しい（`SCHEMA_UNKNOWN`）ときも、同じ。専用の案内を出すのは、画面（UI設計書§8）。
3. 成功なら、本ごとに `storage.loadUserData(book.id)` を、並行して呼ぶ。**カードの進捗（UI設計書§3.1 の「35%」）の出どころは、読書データの `position.progress`**（0〜1。§4.3）。`position` のある本だけ、進捗にする（`0` も進捗。まだ動かしていない位置）。`position` が `null` の本と、読書データを読めなかった本は、進捗なし（カードは「未読」）。1 冊の読書データの失敗で、蔵書の読み込みは、失敗にしない（その本の失敗は、開くときに、`ReaderService.open` の失敗として分かる）。
4. `sink.loaded(books, progress)` を呼び、`ok(books)` を返す。`books` は、`loadLibrary` が返した順のまま（並べるのは画面。§11.7）。
5. **最後に始めた `load()` だけが、`sink` を呼ぶ。** 先に始めた `load()` が、あとから終わっても、`sink` は呼ばない（新しい読み込みの結果を、古い結果で上書きしない）。その `load()` は、自分の結果を、そのまま返す。

**`import(sources)` の規則（M3-04a）：**

1. 取り込み中（`import`・`pick`・`dropped` のどれかが、動いている間。`pick`・`dropped` は、ダイアログを開いている間やドロップを受け取る間も）に呼ばれたら、何も始めない。`sink.importFailed({ code: 'BUSY', detail: 'IMPORT_IN_PROGRESS' })` を呼び、同じ失敗を返す。`load` は、取り込み中でも呼べる。
2. `sources` が空なら、何もしない（`sink` も呼ばない）。`ok([])` を返す。
3. `sink.importStarted(sources.length)`。続けて、`sources` を先頭から 1 冊ずつ、`storage.importBooks([source])` で取り込む。1 冊の取り込みが終わるのを待ってから、次の本へ進む（全部を 1 回の `importBooks` に渡すと、main は、全部が終わるまで返さず、途中の進み具合を知らせる経路もない〔§6.5〕。1 冊ずつ呼べば、呼び出しの単位で、進み具合が分かる）。2 冊目からは、始める前に `sink.importProgress(n)`（n は、これから始める本の番号。1 から数える）。1 冊ごとの結果は、試した順に貯める。
4. 1 冊の呼び出しが失敗（`err`）なら、そこで止める（残りは、試さない）。それまでの結果は残す。失敗の例：識別子の期限切れ（`VALIDATION`）、データフォルダを開けない、main の例外（`IO`）。
5. 結果に `imported` が 1 冊でもあれば（途中で止まったときも）、`load()`（上の規則）を呼んで、蔵書と進捗を読み直す。`load` が失敗しても、`load` の規則どおり `sink.loadFailed` に出るだけで、取り込みの結果は変えない。
6. `sink.importFinished(outcomes)`。取り込み中の表示を終わらせる呼び出しで、ポートが例外を投げたときも、呼ぶ（例外は、捕まえず、そのまま呼び出し元へ出す）。
7. 4 で止めたなら、`sink.importFailed(error)` を呼び、同じ失敗を返す。そうでなければ、`ok(outcomes)`（`imported`・`duplicate`・`rejected` の、試した順）を返す。

**`pick()`・`dropped(files)` の規則（M3-04a）：** 1 の取り込み中の確認を、ダイアログを開く前（`dropped` は、`fromDroppedFiles` を呼ぶ前）にする。そのあと、`file.pickEpubs()`（`dropped` は `file.fromDroppedFiles(files)`）を呼ぶ。失敗のうち、取り消し（`CANCELLED`）は、`sink` を呼ばず、その失敗を返す（件数は変わらない）。ほかの失敗は、`sink.importFailed(error)` を呼んで返す。成功なら、その識別子で、`import` の 2 以降を行う。

**`markOpened(bookId)` の規則（M3-03d）：**

1. `at = clock()`（呼ぶたびに、読む）。
2. `storage.markOpened(bookId, at)`。
3. 失敗なら、`sink.markOpenedFailed(error)` を呼び、同じ失敗を返す（`sink.opened` は呼ばない）。
4. 成功なら、`sink.opened(bookId, at)` を呼び、`ok(undefined)` を返す。蔵書の画面の並びは、`libraryStore` の本を、最終閲覧日時の順（§11.7）に並べるので、その本が先頭になる。
5. 取り込み中（`import`・`pick`・`dropped`）でも、断らない（取り込み中は、ほかの操作ができる。UI設計書§3.1）。取り込み中の印（`busy`）を、見ない・変えない。蔵書を読み直す（`load`）ことも、しない。

**libraryStore の状態（M3-03b。§11.3）：** `status`（`'idle'`〔まだ読み込んでいない〕→ `'loading'` → `'ready'` か `'failed'`）、`error`（`'failed'` のときの失敗。ほかは `null`）、`progress`（`ReadonlyMap<BookId, number>`）。`startLoading()`・`finishLoading(books, progress)`・`failLoading(error)`。`createLibrarySink(stores)` が、`loading`・`loaded`・`loadFailed` を、この 3 つの操作につなぐ。`'failed'` のときも、前に読み込んだ `books`・`progress` は、消さない（表示するかどうかは、画面が `status` で決める）。

**取り込みの状態（M3-04a）：** `importing`（取り込み中）、`importProgress`（`{ current, total } | null`。UI設計書§3.1 の「3冊中2冊目」の、2 と 3）、`lastImport`（直近の取り込みの結果。D-01 に出す。結果が 0 件なら `null`）。`startImport(total)`（`importing` を真、`importProgress` を `{ current: 1, total }`、`lastImport` を `null` にする）・`advanceImport(current)`（`importProgress` の `current` だけを替える。取り込み中でなければ、何もしない）・`finishImport(outcomes)`（`importing` を偽、`importProgress` を `null`、`lastImport` を `outcomes`〔空なら `null`〕にする）・`dismissImportResult()`（`lastImport` を `null` にする。D-01 を閉じる。M3-04b2。ほかの状態は、変えない）。`createLibrarySink(stores)` は、`importStarted`・`importProgress`・`importFinished` を、この 3 つの操作につなぎ、`importFailed` を、通知帯に出す（`uiStore.pushNotice({ id: 'import-failed', code: error.code, detail?, retryable: false, dismissible: true })`。同じ `id` なので、続けて失敗しても、1 件に置き換わる）。引数は `Pick<Stores, 'library' | 'ui'>`。

**最終閲覧日時（M3-03d）：** `markBookOpened(bookId, at)`：蔵書（`books`）の中の、その本の `lastOpenedAt` だけを、`at` にした新しい配列にする（ほかの本は、同じ値のまま。`progress`・読み込みの状態・取り込みの状態は、変えない）。その本がないとき、すでに `at` のときは、状態を変えない（購読している側に、知らせない）。`createLibrarySink(stores)` は、`opened` を、この操作につなぎ、`markOpenedFailed` を、通知帯に出す（`uiStore.pushNotice({ id: 'mark-opened-failed', code: error.code, detail?, retryable: false, dismissible: true })`。同じ `id` なので、続けて失敗しても、1 件に置き換わる）。

**あえてやらなかったこと：**

- 進捗を、蔵書を表示したあとで読むこと。表示が 2 回になり、進捗の欄が、一瞬、すべて「未読」に見える。蔵書は、個人用で、数百冊までを見込む（1 冊の読書データの読み込みは、軽い）。遅いと分かってから、足す。
- 進捗を、蔵書の索引（`library.json`）に持たせること。位置を保存するたびに、索引も書くことになり、2 つのファイルの書き込みが、そろわなくなる（NFR-09）。
- 同時に呼ばれた `load()` を、1 つにまとめること。取り込みのあとの読み込み（M3-04）が、始まったばかりの読み込みの結果（取り込む前の蔵書）を、受け取ってしまう。
- 失敗の自動の再試行。［再試行］は、利用者が押す（UI設計書§3.1）。
- 読み込みの失敗を、通知帯（`uiStore.notices`）に出すこと。失敗は、蔵書の画面の中の表示と［再試行］（UI設計書§3.1）で伝える。通知帯にも出すと、同じ失敗が 2 か所に出る。`createLibrarySink` の `loadFailed` は、`libraryStore` だけに書く（取り込みの失敗〔`importFailed`〕だけが通知帯に出る。取り込みの失敗には、画面の中の表示場所がない）。
- 保存先（`StoragePort`）が投げる例外を、`load()` の中で捕まえること。ポートは、失敗を例外でなく `Result` で返す約束（§5）で、例外は、アダプタの不具合。捕まえると、本物の不具合が「読み込み失敗」の表示に隠れる。起動時の呼び出しは、待たずに、例外をそのまま外へ出す。
- 1 冊の読書データの失敗を、画面に出すこと。蔵書の一覧を読めたことが先で、その本の失敗は、開いたときに分かる。

**取り込みで、あえてやらなかったこと（M3-04a）：**

- 取り込み中の、もう 1 つの取り込みを、順番待ちにすること。進行表示（「3冊中2冊目」）と結果（D-01）が、どの取り込みのものか、分からなくなる。`BUSY` で断る。画面（M3-04b）は、取り込み中、［取り込む］を押せなくし、ドロップを受けない。
- 1 冊ごとに、`imported` の本を、ストアに足すこと。そのとき `load()`（起動時・［再試行］）が、足したあとに、古い結果（その本が入る前の蔵書）で上書きしうる。取り込みのあとに `load()` を 1 回呼べば、「最後に始めた読み込みだけが書く」規則（`load` の 5）で守られる。代わりに、取り込みの途中は、新しい本が一覧に出ない（進行表示の件数だけが進む）。
- 識別子を、まとめて 1 回の `importBooks` に渡すこと。進行表示ができない（main が、進み具合を知らせる経路は、要件にない。§6.5）。
- 1 冊が失敗（`err`）したあとも、続けること。失敗の原因（識別子の期限切れ、データフォルダの不具合）は、あとの本にも、同じように効く。
- 1 冊の失敗を、`rejected` の結果にすること。`rejected` は、取り込めない本の理由（§9.2）で、呼び出しの失敗は、その本の理由ではない。
- ポートが投げる例外を、捕まえること（`load` と同じ）。取り込み中の表示だけは、終わらせる。
- **既知の限界：** 識別子（token）の有効期間は 60 秒（`TOKEN_TTL_MS`）。1 冊ずつ順に取り込むので、全部で 60 秒を超える数の本（数十冊以上）を一度に選ぶと、後ろの本の識別子が切れる。切れた時点で止まり（4）、通知（`VALIDATION`）が出て、それまでの結果は残る。選び直せば、取り込み済みの本は `duplicate` になり、残りが取り込まれる。期限の扱いは、イシュー #243 で決める（有効期間はセキュリティの設定なので、このタスクでは変えない）。

**ReaderService の作り（M3-07a。場所：`src/renderer/application/services/reader-service.ts`）**：

```ts
/** ReaderService が、読書中の画面の状態を書き込む先。`state/reader-sink.ts` の `createReaderSink` が、readerStore と uiStore につなぐ */
interface ReaderSink {
  opened(book: Book, toc: TocItem[]): void;       // 本が開いた（前の本の状態は、初期値に戻す）
  closed(): void;                                 // 本を閉じた
  relocated(position: Relocation): void;          // 位置の通知（`cause` に関わらず、届いたまま）
  sectionChanged(section: SectionInfo): void;     // 表示中の文書の組み方向・ページ進行方向
  failed(error: AppError): void;                  // エンジンの `error` の通知
  restoreFailed(): void;                          // 保存した位置が使えず、本文の先頭で開いた（M3-12a-1）
  saveFailed(error: AppError): void;              // 位置の保存に失敗した（M3-12a-1）
  saved(): void;                                  // 位置の保存に成功した。保存の失敗の通知が残っていれば消す（M3-12a-1）
}

declare function createReaderService(deps: {
  ports: Ports;
  sink: ReaderSink;
  /** エンジンへ渡す、いまの設定。本を開く前と、`applySettings()` のたびに呼ぶ（M3-07b-1） */
  renderSettings: () => RenderSettings;
}): ReaderService;
```

- **層の決まり（D-02）：** `application` は `state` を import できない。サービスは、ストアを直接触らず、自分で定義した書き込み先の形（`ReaderSink`）に書く。つなぎ（`createReaderSink(stores)`。場所：`state/reader-sink.ts`）は、`state` に置く（`state` は `application` を import してよい）。`opened` は `readerStore.open`、`closed` は `readerStore.close`、`relocated` は `setPosition`、`sectionChanged` は `setSection`。`failed` は、`uiStore` の通知にする：`{ id: 'engine-error', code: error.code, detail: error.detail（あれば）, retryable: false, dismissible: true }`（通知の表示は M3-15）。位置の保存・復元の通知（M3-12a-1）：`restoreFailed()` は `{ id: 'position-restore-failed', code: 'POSITION_RESTORE_FAILED', retryable: false, dismissible: true }`、`saveFailed(error)` は `{ id: 'position-save-failed', code: error.code, detail: error.detail（あれば）, retryable: true, dismissible: false }`（UI設計書§3.2：消えるのは保存が成功したときだけ）、`saved()` は `id: 'position-save-failed'` の通知を消す。
- **エンジンは、`ports.createEngine()` で、はじめて要るとき（`element()` か `open`）に1つだけ作る。** 以後、同じものを使う（アダプタの入れ物は、本を開くたびに作り直さないので、`element()` は、いつも同じ要素を返す。UI は、1回だけ置けばよい。§5.4）。エンジンを作れない組み立て（`MemorySeed.createEngine` がない）は、組み立ての誤りなので、例外のまま通す。
- **`open(bookId)`：** ① `storage.loadLibrary()` で、蔵書にその本があるかを調べる（なければ `NOT_FOUND`。エンジンを呼ばない）。② `storage.loadUserData(bookId)` を読む。③ 前の本が開いていれば、閉じる（`close` と同じ手順）。閉じるのに失敗しても、次の本は開く（失敗は `sink.failed` で知らせる）。④ エンジンの通知を聞き始め、`engine.applySettings(renderSettings())` で、いまの設定を渡してから、`engine.open(storage.bookUrl(bookId), options)` を呼ぶ（最初の表示から、設定どおりに出る）。保存した位置があれば（`userData.position` が `null` でない）、その `cfi` を `options.lastLocation` に渡し、なければ `options` を渡さない。`applySettings` が例外を出したときも、`open` の失敗と同じに扱う（`ENGINE`）。⑤ 成功したら、この本の `PositionSaver` を作り、`setRestoring(true)` にして、`sink.opened(book, toc)` を呼び、開いている最中に届いた通知を、届いた順に sink へ渡す（位置の通知〔`relocate`〕は、`PositionSaver.onRelocate` にも渡すが、復元中なので、保存されない）。渡し終えたら、`setRestoring(false)` にする。そのあとの通知は、そのまま渡す（位置の通知は、`PositionSaver.onRelocate` にも渡す）。`positionRestore` が `'failed'` なら、`sink.restoreFailed()` を呼ぶ。失敗したら、聞くのをやめ、sink は呼ばない（読書の画面の状態は、閉じたまま）。戻り値は `OpenedBook`（`unresolvedHighlightIds` は、M4 まで空）。失敗は、`loadLibrary`・`loadUserData`・`engine.open` の `AppError` を、そのまま返す。エンジンが例外を出したときは、`ENGINE`（`detail`：例外の名前とメッセージ）にする。**エンジンを呼ぶ前にわかる失敗（①②）は、前の本を閉じる前に調べる**ので、そのときは、前の本が開いたまま残る。③以降（前の本を閉じたあと）に失敗したときは、前の本は戻らない（アダプタの `open` も、前の本を先に閉じる。§5.4）。
- **`close()`：** 聞くのをやめ、`PositionSaver.flush()` で保留中の位置を保存し、`sink.closed()` を呼び、`engine.close()` を呼ぶ。保存の失敗は、`PositionSaver` が `sink.saveFailed` で知らせるので、`close` の戻り値には入れず、閉じる手順は先へ進める。エンジンが例外を出したら、`ENGINE`（`detail`：例外の名前とメッセージ）で失敗を返す（聞くのをやめること、位置の保存、`sink.closed()` は、済んでいる）。エンジンがまだないとき（一度も開いていない）は、何もせず成功。前の本を閉じるとき（`open` の③）も、同じ手順で、位置を保存する。
- **`flush()`：** 本が開いていれば、`PositionSaver.flush()` を呼んで、その結果を返す（保存に失敗したら、その `AppError`。同じ失敗は、`sink.saveFailed` でも知らせている）。本が開いていなければ、何もせず成功。`open`・`close` と同じ列に並べる（開いている最中の本の保存は、開き終わってから）。終了の依頼（M3-12b が、main の終了の通知から呼ぶ）と、通知帯の［再試行］（M3-15）が使う。
- **`move(move)`（M3-10b）：** 本が開いていて（保存の仕組みがある間。閉じ始めたら、ない）、前の `move` が終わっているときだけ、エンジンの同名の操作（`next`・`prev`・`nextSection`・`prevSection`）を呼び、終わるまで待つ。本が開いていないとき（開いている最中も）と、前の `move` が終わっていないときは、何もせずに戻る（押しっぱなしの繰り返しで、頁めくりが溜まらない）。エンジンが例外を出したら、`ENGINE`（`detail`：例外の名前とメッセージ）の失敗にして、`sink.failed` で知らせる（キー操作には、結果を受け取る呼び出し側がない）。`open`・`close` の列には並べない（開いている最中の移動は、捨てる。閉じ始めたあとに、エンジンの列〔§5.4〕が、動いている移動の終わりを待ってから閉じる）。本の端で「進む」を呼んだときの守り（スクロール表示で、例外が出て移動が止まる不具合。#107）は、アダプタの仕事で、ここには持たない（持つと、アダプタを差し替えたとき、二重になる）。
- **`goToHref(href)`（M3-11b）：** 本が開いていて（保存の仕組みがある間。閉じ始めたら、ない）、エンジンの `goToHref(href)` を呼び、終わるまで待つ。本が開いていないとき（開いている最中も）は、何もせずに戻る。`move` と違い、前の移動が終わっていなくても、捨てずに、呼んだ順に、エンジンへ渡す（目次の項目は、押しっぱなしで溜まる操作ではなく、選んだ場所へは、必ず動かしたい。動く順序は、アダプタの列〔§5.4〕が守る）。エンジンが `err` を返したら、その `AppError`（移動先が本にないときは `NOT_FOUND`）を、例外を出したら、`ENGINE`（`detail`：例外の名前とメッセージ）の失敗にして、`sink.failed` で知らせる（目次の項目を選ぶ側に、結果を受け取る場所がない）。成功は、何も知らせない（移動先は、位置の通知〔`relocate`〕が伝える）。`open`・`close` の列には並べない（`move` と同じ）。呼んだ側へは、例外を返さない。
- **`open` と `close` は、呼んだ順に、1つずつ処理する。** `open` の途中で `close` を呼ぶと、`open` が終わってから閉じる。操作が重なっても、表示と状態が食い違わないため。アダプタの列（§5.4）と同じ考え方を、サービスの側にも持つ（アダプタを差し替えても、状態が重ならない）。
- **通知：** `relocate` は `sink.relocated`、`section-change` は `sink.sectionChanged`、`error` は `sink.failed`。それ以外（`selection`・`annotation-click`・`internal-link`・`external-link`）は、使うタスク（M4・M3-13）で足すまで、受けない。`markOpened`（最終閲覧日時。M3-03）も、そのタスクで足す。`relocate` は、`PositionSaver.onRelocate` にも渡す（M3-12a-1）。
- **`applySettings()`（M3-07b-1）：** エンジンがまだなければ、何もせず成功（エンジンを作らない。開くときに、そのときの設定を渡す）。あれば、`engine.applySettings(renderSettings())` を、すぐ呼ぶ（呼び出しの列には並べない。アダプタが、自分の列に並べるので、`open` の最中に呼ばれても、`open` が終わってから当たる。§5.4）。エンジンが例外を出したら、`ENGINE`（`detail`：例外の名前とメッセージ）で失敗を返す。
- **UI が守る順序：** アダプタは、本文の色・文字を、入れ物（`element()` の要素）が置かれた場所の CSS の変数から読むので、UI は、`element()` を `reader-view` に置いてから `open` を呼ぶ（置く前だと、`ENGINE` の `error`〔テーマの変数が読めなかった〕が届き、本文の色が当たらない）。蔵書の画面から本を開く手順（M3-03）は、画面を切り替え、置かれるのを待ってから、`open` を呼ぶ。

**設定のつなぎ（M3-07b-1）**：

```ts
// src/renderer/application/render-settings.ts
declare function toRenderSettings(settings: Settings, systemIsDark: boolean): RenderSettings;

// src/renderer/ui/settings-effects.ts
declare function startSettingsEffects(deps: {
  stores: Pick<Stores, 'settings'>;
  readerService: Pick<ReaderService, 'applySettings'>;
  root: Pick<HTMLElement, 'dataset'>;       // `<html>`
  appearance: SystemAppearance;             // `matchMedia(DARK_APPEARANCE_QUERY)`
  onFailure: (error: AppError) => void;     // `applySettings` の失敗の知らせ先（`createReaderSink(stores).failed`）
}): () => void;                             // 返す関数で、すべての購読をやめる
```

- **`toRenderSettings`：** `theme` は `resolveTheme(settings.theme, systemIsDark)`（§11.4。`system` のときだけ、OS の外観で決まる）。`fontFamily`・`fontScale`・`lineHeight`・`margin` は、そのまま。`flow` は `settings.horizontalFlow`（縦書きの固定は、アダプタの仕事。§5.4）。
- **`startSettingsEffects`：** ① 起動時に、OS の外観を `settingsStore.appearance` に入れ（`matches` が真なら `dark`）、設定のテーマを `<html data-theme>` に当てる（`applyThemePreference`）。② OS の外観が変わるたびに、`settingsStore.appearance` を入れ直す（設定が `system` でなくても聞く。エンジンへ渡す `RenderSettings` が、`appearance` から決まるため）。③ `settingsStore` の `settings` か `appearance` が変わるたび（同じ値を入れ直しただけのときは、呼ばない）、`settings.theme` が変わっていれば、前の `applyThemePreference` の返り値を呼んでから、つけ直し、`readerService.applySettings()` を呼ぶ。失敗（`Result` の失敗）は、`onFailure` に渡す。④ 返す関数は、③の購読と、②の聞き手と、最後の `applyThemePreference` の返り値を解く。`<html data-theme>` は、そのまま残す。
- **`renderSettings` の組み立て（`mountApp`。M3-07b-2）：** `() => toRenderSettings(settings.getState().settings, settings.getState().appearance === 'dark')`。

あえてやらなかったこと：
- `ReaderService` が `settingsStore` を読むこと。`application` は `state` を import できない（D-02）。読み取りの関数（`renderSettings`）を、組み立てる側から渡す。
- 設定が変わるたびに、エンジンへ渡す前に、まとめる（遅らせる）こと。連続する変更（スライダーなど）の扱いは、設定の画面を作る M3-14 で、必要なら足す。ここで遅らせると、試験が時間に頼る。
- 設定のテーマが固定のとき、OS の外観の変化では、エンジンへ渡す値が変わらないなら、渡さないこと。渡す値を、ここでも組み立てて比べる仕事が増える。OS の外観が変わるのは日に数回で、同じ内容を当て直しても、位置は動かない（アダプタが戻す）。
- `applySettings` の失敗を、サービスが `sink.failed` へ流すこと。呼んだ側が、結果を持っている（失敗を握りつぶす呼び出しは、この組み立てだけ）。サービスが流すと、呼び出し側の処理と二重になる。

**偽エンジン（M3-07a。場所：`src/renderer/adapters/fake-engine/fake-engine.ts`）**：アプリケーション層の単体試験で使う、`ReaderEngine` の作り物。

- `new FakeEngine(options?)`：`options.element`（`element()` が返す要素。単体試験は DOM を持たないので、渡されなければ、`element()` は例外）、`options.toc`・`options.positionRestore`（`open` が成功で返す値。既定は、空の目次と `'start'`）、`options.onOpen`（`open` の結果を、試験が決める。失敗を返す、終わる時機を決める、など。既定は成功）、`options.onClose`（`close` の中身を、試験が決める。例外を出す、など。既定は何もしない）。
- `calls`：呼ばれた操作を、呼ばれた順に記録する（操作の名前と引数）。`emit(event)`：購読者へ、通知を、同期的に届ける。`subscriberCount`：いま聞いている数。
- 移動・頁めくり・`applySettings` は、呼ばれたことを記録して、成功を返す。使わない操作（注釈・検索・`compareCfi`）は、呼ばれたら例外（黙って空を返すと、作り忘れに気づけない。アダプタと同じ決まり）。

あえてやらなかったこと：
- サービスが、`Stores` を直接受け取ること。`application` から `state` への import になり、D-02 に反する（型だけの import でも、依存の向きが逆になる）。
- 通知を、サービスの `subscribe` で UI に渡して、UI がストアにつなぐこと。UI が、ストアとサービスの両方を見る仕事が増える。書き込み先を1つ決めて、サービスが書くほうが、つなぐ場所が1か所になる。
- `move` を、`open`・`close` と同じ列に並べること。押しっぱなしで、キーの繰り返し（秒 30 回ほど）が、そのまま、頁めくりの列になり、キーを離したあとも、頁がめくれ続ける。移動の1回は、頁めくりの動きが終わるまでかかるので、終わっていなければ、捨てる。押した回数と、動いた回数は、押しっぱなしでは合わないが、1回ずつ押すときは合う（動きが終わるより早く、続けて押したときだけ、捨てる）。
- `move` が、成功・失敗を返すこと。呼ぶのは、キーを受ける側で、結果を使う場所がない。失敗は `sink.failed` で、通知にする。
- 偽エンジンの `element()` が、DOM を使って要素を作ること。単体試験は Node 環境で、DOM を置かない。要素が要る試験は、実際のアダプタを使う UI 試験の仕事。
- `open` が失敗したとき、前の本を開き直すこと。アダプタが、`open` の初めに、前の本を閉じるので、戻せない。代わりに、エンジンを呼ぶ前にわかる失敗（蔵書にない・読書データが読めない）は、前の本を閉じる前に調べて、前の本をそのまま残す。

**PositionSaver の規則（Q9。SP-02 ④⑦）**：保存の対象は、`Relocation.cause` が `user`（見えている範囲の始点）と `jump`（移動先の始点）の通知だけ（§5.4「通知の種類と、保存の対象」）。保存する値は、その `Relocation` の `cfi`・`progress`・`chapterTitle` と、保存を始める時刻（`clock()`）を `updatedAt` にした `ReadingPosition`。`restore` と `layout` の通知は、保存せず、保存済みの位置を保つ。位置が変わってから `POSITION_DEBOUNCE_MS` 後に保存する（変わるたびに、待ち直す）。変わり続けても、最初の未保存の変更から `POSITION_MAX_INTERVAL_MS` を超えては待たない（FR-NAV-04：強制終了で戻る位置は、最大5秒前まで。待ち時間の2つは、別々のタイマーで数える）。復元中（`setRestoring(true)` の間）に届いた通知は、`cause` に関わらず捨てる（復元中は画面の操作を受け付けないので、起きないはずの取りこぼしの保険）。保留中の位置には、触れない。ただし、復元の終わりを `view.init` の完了で区切るだけでは足りない（そのあとにも `anchor` が届く）ので、保存の対象は、`cause` で決める。位置の解決に失敗して開いた本も、復元の通知（`restore`）は保存しないので、利用者が移動する（`user`・`jump`）まで、元のCFIを保つ。

保存の手順（M3-12a-1）：
- 書き込みは1つずつ、位置が変わった順に行う（前の書き込みの終わりを待つ。古い位置が、新しい位置を上書きしない）。成功のたびに `onSaved()` を呼ぶ。
- 失敗したら、その位置を保留に戻す。ただし、それより新しい位置を受けていたら（保留にあっても、待ち時間が過ぎて書き込みの列に入っていても、すでに書けていても）、戻さずに捨てる（古い位置を戻すと、新しい位置のあとに書き直して、最新の位置を上書きする）。位置には、受けた順の番号をつけて、失敗した位置が、いちばん新しいかを調べる。`onFailure(error)` を呼ぶ。待ち時間を延ばす再試行はしない。次の位置の変更か、`flush()` で、もう一度書く。`savePosition` が例外を出したときも（ポートの契約違反）、`IO`（`detail`：例外の名前とメッセージ）の失敗として同じに扱う。
- `flush()`：2つの待ち時間をやめ、進行中の書き込みの終わりを待ち、保留中の位置があれば書いて、その結果を返す（失敗なら、その `AppError`）。保留中の位置がなければ、成功を返す。失敗のとき、`onFailure` も呼ぶ（呼ぶ側は、結果と `onFailure` のどちらか1つで知ればよい）。

あえてやらなかったこと：
- 保存の失敗が続くときの、待ち時間を延ばす再試行（バックオフ）。利用者の操作（位置の変更）と終了（`flush`）が、再試行の機会として十分で、タイマーを増やすと、試験が時間に頼る。
- 直前に保存した位置と同じなら、書かないこと。同じ位置が続けて来るのは、利用者が行き来したときだけで、書き込みは数秒に1回に収まる。比べる仕事のほうが多い。
- `updatedAt` を、位置が変わった時刻にすること。保存を始める時刻にしておけば、書き込みの順序と時刻の順が一致する。
- 閉じた（`flush` を終えた）あとの通知を、受け付けない仕組み。`ReaderService` が、閉じる前に聞くのをやめるので、届かない。
- 同じ本を開いたまま `open` し直すとき、前の本を閉じて保存したあとで、読書データを読み直すこと。読むのは、前の本を閉じる前（読めなかったときに、いまの本を開いたままにするため）。画面の遷移（蔵書 → 読書）は、先に `close` するので、保存したばかりの位置より古い位置で開くことは、ない。

**注釈の保存の規則**：保存が成功してから描画と一覧に反映する（基本設計§7.3）。失敗したら入力を保持し、再試行できる。再試行は同じIDで送る。

### 11.3 状態（Zustand）

| ストア | 持つもの | 更新する者 |
|---|---|---|
| `libraryStore` | 書籍の配列、各本の進捗、読み込みの状態と失敗、絞り込み文字列、取り込み中の状態、取り込み結果 | LibraryService（書き込み先 `LibrarySink` を通して） |
| `readerStore` | 開いている本、目次、現在位置、表示中の文書の組み方向、選択、開いているパネル、位置不明の注釈ID | ReaderService、エンジンのイベント |
| `annotationStore` | しおり、ハイライト、保存待ち・未保存の項目 | AnnotationService |
| `searchStore` | 検索語、世代番号、結果、進捗、選択中の結果 | SearchService |
| `settingsStore` | 設定、OSの外観（ライト・ダーク） | 設定画面、OSの外観変化 |
| `uiStore` | 画面（蔵書／リーダー／データ管理）、ダイアログ、通知、フォーカスの戻り先 | UI層 |

- ストアは表示用の状態だけを持つ。保存はサービスを通す。
- エンジンのインスタンスはストアに入れない（`ReaderService` が持つ）。

**作り方**（場所：`src/renderer/state/`。M3-01b。ライブラリは Zustand 5系。版は基本設計§9）：

- ストアごとに、作る関数を1つ持つ（`createLibraryStore`・`createReaderStore`・`createAnnotationStore`・`createSearchStore`・`createSettingsStore`・`createUiStore`）。`zustand/vanilla` の `createStore` で作り、`StoreApi` を返す。`createStores(initial?)` が、6つをまとめて作る（`Stores`）。`initial` は、起動時に読んだ設定（`settings`）、OS の外観（`appearance`）、最初の画面（`screen`）を渡す。モジュールの中には、ストアのインスタンスを持たない。`main.tsx` が起動時に1組を作って、UI に渡す（React への渡し方は M3-07）。サービスが書く先（`ReaderSink`。§11.2）へのつなぎは、`state/reader-sink.ts` の `createReaderSink(stores)`（M3-07a）。
- 状態と操作を、1つの型（`<名前>State`）に入れる。操作は、取り出して単独で呼べるように、プロパティの形（`open: (book, toc) => void`）で宣言する（メソッドの形にすると、`useStore(store, (state) => state.open)` が、lint の `unbound-method` に止められる）。
- 操作は、状態を置き換えるだけにする。保存・通信・エンジンの呼び出しは、サービスの仕事（§11.2）。値は、受け取った参照のまま持ち、複製しない。配列は、書き換えずに、新しい配列で置き換える。
- 採らなかった方式：(1) モジュールの中に、ストアを1つだけ持つ書き方。試験が、前の試験の状態を引きずり、並べる順で結果が変わる。(2) immer などの更新用の依存。置き換えるのは、小さい配列と値だけで、依存を増やす理由がない。

**M3-01b で作る中身**（リーダーに要るものだけ。ほかは、使うタスクで足す）：

| ストア | 状態（初期値） | 操作 |
|---|---|---|
| `readerStore` | `book: Book \| null`（`null`）、`toc: TocItem[]`（`[]`）、`position: Relocation \| null`（`null`。最後に届いた位置の通知。保存の対象かどうかは `cause`。§5.4）、`section: SectionInfo \| null`（`null`。表示中の文書の組み方向とページ進行方向）、`selection: EngineSelection \| null`（`null`）、`panel: ReaderPanel \| null`（`null`）、`unresolvedHighlightIds: AnnotationId[]`（`[]`） | `open(book, toc)`：本と目次を入れ、ほかを初期値に戻す。`close()`：すべて初期値に戻す。`setPosition`・`setSection`・`setSelection`・`setUnresolvedHighlightIds`：値を置き換える。`openPanel(panel)`：別のパネルが開いていれば、置き換える（同時に開くのは1つ。UI設計書§3.2）。`closePanel()`。`togglePanel(panel)`：開いているパネルと同じなら閉じ、違えば開く |
| `settingsStore` | `settings: Settings`（`DEFAULT_SETTINGS` の複製）、`appearance: 'light' \| 'dark'`（`'light'`。OS の外観） | `setSettings(settings)`・`setAppearance(appearance)`：置き換える |
| `uiStore` | `screen: 'library' \| 'reader' \| 'data'`（`'library'`）、`notices: Notice[]`（`[]`） | `showScreen(screen)`。`pushNotice(notice)`：同じ `id` があれば、同じ位置で置き換える。なければ、末尾に足す。`dismissNotice(id)`：消す。`id` がなければ、何もしない |
| `libraryStore` | `books: Book[]`（`[]`。読み込んだ順）、`progress: ReadonlyMap<BookId, number>`（空。読書位置のある本の進捗。M3-03b）、`status: 'idle' \| 'loading' \| 'ready' \| 'failed'`（`'idle'`。M3-03b）、`error: AppError \| null`（`null`。`'failed'` のときの失敗。M3-03b）、`filter: string`（`''`）、`importing: boolean`（`false`。M3-04a）、`importProgress: { current: number; total: number } \| null`（`null`。取り込み中の進み具合。M3-04a）、`lastImport: ImportOutcome[] \| null`（`null`。M3-04a） | `startLoading()`：`status` を `'loading'`、`error` を `null` にする。`finishLoading(books, progress)`：`books`・`progress` を置き換え、`status` を `'ready'`、`error` を `null` にする。`failLoading(error)`：`status` を `'failed'`、`error` を渡された失敗にする（`books`・`progress` は、そのまま）。`startImport(total)`・`advanceImport(current)`・`finishImport(outcomes)`：取り込みの状態を替える（M3-04a。規則は §11.2）。`dismissImportResult()`：`lastImport` を `null` にする（M3-04b2）。ほかは、M3-04 の残りで足す |
| `annotationStore`（形だけ） | `bookmarks: Bookmark[]`（`[]`）、`highlights: Highlight[]`（`[]`） | なし（M4 で足す。保存待ち・未保存の項目も、そのときに足す） |
| `searchStore`（形だけ） | `query: string`（`''`）、`generation: number`（`0`）、`progress: { done: number; total: number } \| null`（`null`） | なし（M5 で足す。結果と選択中の結果は、`SearchHit`（§10.1）を作るときに足す） |

```ts
/** 同時に開くパネルは1つ。S-02a〜e（UI設計書§3.2） */
type ReaderPanel = 'toc' | 'bookmarks' | 'annotations' | 'search' | 'settings';

/** 通知帯（UI設計書§3.2、§8）。文言は、コードから `ui/messages.ts` が引く */
type NoticeCode = AppErrorCode | 'POSITION_RESTORE_FAILED' | 'LINK_NOT_FOUND' | 'EXTERNAL_OPEN_FAILED';
interface Notice {
  id: string;            // 通知を区別する（同じ id は、置き換える）
  code: NoticeCode;
  detail?: string;       // 理由
  retryable: boolean;    // ［再試行］を出す
  dismissible: boolean;  // 閉じられる
}
```

`uiStore` の `dialog`（D-01〜D-04）と `focusReturn`（フォーカスの戻り先）は、ダイアログとパネルを作るタスク（M3-04・M3-05・M3-10）で、必要な形を決めて足す（DOM の要素そのものは、ストアに入れない）。D-01 は、`uiStore.dialog` を使わない（M3-04b2）：開いているかは、`libraryStore.lastImport` が空でないか、で決まる。2 か所に持つと、食い違う（結果があるのに閉じている、結果がないのに開いている）。フォーカスの戻り先は、ダイアログが、自分が開いている間だけ控える（§11.8）。D-02〜D-04 は、作るタスクが決める。

### 11.4 テーマ（M3-02）

UI設計書§4・§5 の色と文字を、CSS の変数で持ち、`<html data-theme>` で切り替える。規則の選択子は、`:root` に限らず `[data-theme]` にして、`data-theme` を持つ要素の中でも、同じ変数が効くようにする（M3-06c-1。エンジンが、入れ物の中に、テーマを指定した要素を作って、変数を読む。§5.4「`applySettings`」）。

| 場所 | 中身 |
|---|---|
| `renderer/styles/tokens.css` | 色の変数（`--color-*`、`--color-highlight-*`）と、文字の変数（`--font-*`）。テーマごとの規則（`[data-theme='dark']` など。`<html>` に限らず、`data-theme` を持つ要素に効く。`<html>` に属性がないときは、ライト）。値を持つのは、このファイルだけ |
| `renderer/styles/base.css` | `html`・`body` の文字・背景。`tokens.css` の変数だけを使う |
| `renderer/styles/index.css` | 上の2つを、この順に読み込む。`main.tsx` が読み込む |
| `renderer/domain/theme.ts` | `resolveTheme(preference: ThemePreference, systemIsDark: boolean): Theme`。`system` のときは、`systemIsDark` が真なら `dark`、偽なら `light`。ほかは、渡された値を返す |
| `renderer/ui/theme.ts` | `applyThemePreference(root: Pick<HTMLElement, 'dataset'>, preference: ThemePreference, appearance: SystemAppearance): () => void`。`root.dataset.theme` に、決めたテーマを入れる。設定が `system` のときだけ、`appearance` の `change` のたびに、決め直す（`light`・`dark`・`sepia` のときは、聞かない）。返す関数で、聞くのをやめる。`SystemAppearance` は、`MediaQueryList` のうち、`matches` と、`change` の `addEventListener`・`removeEventListener` だけの型。実物の `MediaQueryList` を、そのまま渡せる。`DARK_APPEARANCE_QUERY`（`'(prefers-color-scheme: dark)'`）も、ここから出す |
| `renderer/main.tsx` | 起動時に、`index.css` を読み込み、ポートと、設定と、DOM の部品を渡して `mountApp` を呼ぶ（§11.5）。テーマの適用と、設定の反映は、`startSettingsEffects`（§11.2）が受け持つ |

あえてやらなかったこと：

- テーマを、React の状態にして、部品へ渡すこと。色の変数と `data-theme` で足りる。状態にすると、テーマを変えるたびに、画面の全体が描き直される。
- OS の外観を、CSS の `prefers-color-scheme` だけで切り替えること。設定の「ライト」「セピア」を、OS の外観より優先できなくなる。
- 色の値を、TypeScript の定数にも持つこと。値の置き場所が2つになり、食い違う。試験は、CSS を読んで、値と、コントラスト比を確かめる。
- `applyThemePreference` の引数を、`HTMLElement`・`MediaQueryList` そのままの型にすること。単体試験は Node 環境で動き（DOM を置かない。`vitest.config.ts`）、作り物を渡すのに、型の読み替え（`as`）が要る。使う部分だけの型にすれば、実物は、そのまま渡せ、作り物も、読み替えなしで渡せる。
- テーマの規則の選択子を、`:root[data-theme='dark']` のまま、エンジンが、`<html>` の属性を読むこと。エンジンへ渡すテーマ（`RenderSettings.theme`）と、`<html>` の属性が、別々に決まるので、渡す順序で、色が食い違う。選択子を `[data-theme]` にすれば、エンジンは、渡されたテーマだけで色を決められる。
- 描画の前に、`index.html` のインラインのスクリプトで、テーマを決めること。CSP の `script-src 'self'` を緩める必要がある（CLAUDE.md の必ず守ること6）。起動の一瞬の色は、ここでは扱わない（ウィンドウを作る側〔main〕の課題）。

### 11.5 アプリの殻と S-02 の骨組み（M3-07b-2）

| 場所 | 中身 |
|---|---|
| `renderer/ui/app.tsx` | `mountApp(container, deps)`：ストア・窓口・設定の反映を組み立て、React の根を作って、`App` を描く。`App`：`uiStore.screen` が `reader` なら `ReaderScreen`。`library` なら `LibraryScreen`（§11.8。M3-03c）。`data` は、作るタスク（M3-16）まで、仮の表示（`data-testid="data-placeholder"` の見出し）。起動の直後の画面が出たことは、`library-screen` で確かめる（それまで目印にしていた `hello` の見出しは、M3-03c で、蔵書の画面に置き換えた） |
| `renderer/ui/reader-actions.ts` | `createReaderActions({ stores, readerService, library, sink, flush })`：画面をまたぐ操作。`openBook`（開けたら、最終閲覧日時を記録する。M3-03d）・`backToLibrary` |
| `renderer/ui/reader-screen.tsx` | `ReaderScreen`：S-02 の骨組み（上部バー、本文の領域、下部の進捗）。画面が出ている間だけ、キー操作（`installReaderKeys`）を受ける（M3-10b） |
| `renderer/ui/reader-keys.ts` | `installReaderKeys`：`document` の `keydown` を受け、規則（§11.6）で操作を決め、窓口の `move` につなぐ。`keyInputOf`・`keyTargetOf`：イベントと要素から、規則への入力を作る（M3-10b） |
| `renderer/styles/reader.css` | S-02 の配置と色。色は `var(--color-*)` だけ。`index.css` が読み込む |
| `renderer/main.tsx` | 組み立ての根。ポート（メモリ用に、`createEngine: () => new FoliateEngine()` を渡す）・設定（`DEFAULT_SETTINGS`。保存した設定を読むのは M3-14）・`document.documentElement`・`matchMedia(DARK_APPEARANCE_QUERY)` を渡して、`mountApp` を呼ぶ |

```ts
interface AppDeps {
  ports: Ports;
  settings: Settings;                      // 起動時の設定
  root: Pick<HTMLElement, 'dataset'>;      // `<html>`。`data-theme` を入れる先
  appearance: SystemAppearance;            // `matchMedia(DARK_APPEARANCE_QUERY)`
}

interface MountedApp {
  stores: Stores;
  readerService: ReaderService;
  libraryService: LibraryService;          // M3-03b
  actions: ReaderActions;
}

declare function mountApp(container: HTMLElement, deps: AppDeps): MountedApp;

interface ReaderActionsDeps {
  stores: Pick<Stores, 'ui'>;
  readerService: Pick<ReaderService, 'open' | 'close'>;
  /** 蔵書の窓口。本を開けたときの、最終閲覧日時の記録（M3-03d）。 */
  library: Pick<LibraryService, 'markOpened'>;
  sink: Pick<ReaderSink, 'failed'>;
  /** 渡した更新を、描画が終わるまで終えてから戻る。実物は React の `flushSync`。 */
  flush: (update: () => void) => void;
}

interface ReaderActions {
  openBook: (bookId: BookId) => Promise<Result<OpenedBook, AppError>>;
  backToLibrary: () => Promise<void>;
}

declare function createReaderActions(deps: ReaderActionsDeps): ReaderActions;
```

- **`mountApp` の組み立て：** ① `createStores({ settings })`。② `sink = createReaderSink(stores)`（§11.2）。③ `readerService = createReaderService({ ports, sink, renderSettings })`。`renderSettings` は、`settingsStore` の、いまの設定と外観から、`toRenderSettings`（§11.2）で作る。④ `startSettingsEffects({ stores, readerService, root, appearance, onFailure: sink.failed })`。⑤ `libraryService = createLibraryService({ storage: ports.storage, file: ports.file, sink: createLibrarySink(stores), clock: () => ports.clock() })` を作り、`libraryService.load()` を 1 回呼ぶ（待たない。結果は、ストアに入る。M3-03b）。`clock` は、関数で包む（`ports.clock` を取り出して渡すと、`this` が外れる。§11.1）。⑥ `createReaderActions({ stores, readerService, library: libraryService, sink, flush: flushSync })`（`libraryService` を、先に作る。M3-03d）。⑦ `createRoot(container).render(<App … />)`。`App` に、`stores`・`readerService`・`libraryService`・`actions` を渡す。`App` は、蔵書の画面に、`onOpenBook`（カードを押したとき。`actions.openBook(bookId)` を呼び、結果は読まない）を渡す。`MountedApp` は、`libraryService` も返す。
- **`openBook(bookId)`（画面をまたぐ操作。蔵書の画面から呼ぶ）：** ① 画面を `reader` に切り替え、描画が終わるのを待つ（`flush` の中で `showScreen('reader')`。`ReaderScreen` が、`readerService.element()` を `reader-view` に置く）。② `readerService.open(bookId)`。エンジンは、置かれた場所から色の変数を読むので、置いたあとに開く（§11.2「UI が守る順序」）。③ 失敗したら、画面を `library` に戻し、失敗を `sink.failed` で通知にして、`Result` も返す（読書の画面を、空のまま残さない。最終閲覧日時は、記録しない）。④ 開けたら、`library.markOpened(bookId)` を呼んで、終わるのを待つ（M3-03d。読書の画面は、①で出ていて、本も開いているので、待っても、利用者は待たない）。結果は読まない：失敗は、窓口が、通知にする（`LibrarySink.markOpenedFailed`）。読書は続ける。返すのは、②の `Result`。
- **`backToLibrary()`：** ① `readerService.close()`。② 失敗したら、`sink.failed` で通知にする（片付けは済んでいるので、戻る）。③ 画面を `library` に切り替える。閉じ終わってから切り替えるのは、`reader-view` が先に取り除かれると、エンジンの入れ物が、開いたまま外れるため。

**`ReaderScreen`（S-02。UI設計書§3.2）：**

| 部品 | 要素と `data-testid` | 中身 |
|---|---|---|
| 全体 | `reader-screen` | 縦に3つ並べる（上部バー・本文の領域・下部の進捗）。画面いっぱいの高さ |
| 上部バー | `header`、`reader-top-bar` | `back-to-library`（［← 蔵書］。ボタン）と、`book-title`（書名。`h1`）、`open-toc`（［目次］。ボタン。M3-11a。押されている状態を `aria-pressed` で示す）。ほかのパネルを開くボタン（`open-bookmarks` など）は、各パネルを作るタスクが、パネルと一緒に足す |
| 本文の領域 | `main`、`reader-view` | `readerService.element()` を、1回だけ置く（残りの高さを使う）。置いたまま、画面を離れるまで動かさない（動かすと、本文の iframe が作り直される） |
| 下部の進捗 | `footer`、`reader-progress-bar` | `chapter-title`（章名）と、`progress`（進捗）。「章名 ─ 42%」の形 |
| パネル（M3-11a） | `aside`、`reader-panel`（`data-panel`） | `readerStore.panel` が、中身のある種類（いまは `toc`）のときだけ出す。本文の領域に、右端から重ねる（下の「パネル」） |

- **進捗：** `readerStore.position` の `progress`（0〜1）を、百分率に丸めた整数に、`%` を付ける。位置の通知がまだないときは `0%`。
- **章名：** `readerStore.position` の `chapterTitle`。`null`（目次にない節）や、位置の通知がまだないときは、空。
- **書名：** `readerStore.book` の `title`。本がまだないときは、空。
- **色・文字：** 色は `var(--color-*)` だけ（上部バーと下部の進捗は `--color-surface`、本文の領域は `--color-bg`、文字は `--color-text`〔進捗は `--color-text-sub`〕、境界は `--color-border`）。UI の文字は `--font-size-ui`（13px）、進捗は `--font-size-sub`（12px）。フォーカス枠は、`--color-accent` の2pxの線（UI設計書§6.4。マウス操作のときも消さない）。
- **寸法：** 画面の幅いっぱい。上部バーと下部の進捗は、内容の高さ（上部バー 40px、下部の進捗 28px）で、本文の領域が、残りを使う。
- **パネル（M3-11a。`ui/reader-panel.tsx`・`ui/toc-panel.tsx`）：**
  - `ReaderPanelHost`（props：`stores`、`readerService`）：`readerStore.panel` を見て、中身を作ってある種類（いまは `toc`）のときだけ、`aside`（`reader-panel`、`data-panel` に種類）を出し、その中に、種類ごとの部品を置く。中身が無い種類（`bookmarks` など。作るタスクまで）のときは、何も出さない。`togglePanel` で、ストアの状態は、それらの種類にもなれるが、見た目は変わらない（開く手段だけがあって、中身が空の枠を、先に出さない。ほかのパネルのキーは、パネルを作るタスクがつなぐ）。
  - 配置：`ReaderScreen` の中の、`main` のあと、`footer` の前。`position: absolute` で、上部バーの下・下部の進捗の上の、右端に、幅 320px で重ねる。上部バー・下部の進捗の高さは、CSS の変数（`--reader-top-bar-height`〔40px〕・`--reader-progress-bar-height`〔28px〕）で1か所に決め、パネルの位置も、それを使う。本文の領域（`reader-view`）は、動かさず、縮めない。背景は `--color-surface`、左の境界は `--color-border` の 1px、文字は `--color-text`。中身が長いときは、パネルの中で縦にスクロールする（`overflow-y: auto`）。
  - `TocPanel`（props：`toc: TocItem[]`、`currentLabel: string | null`、`onSelect: (href: string) => void`）：見出し「目次」（`h2`）と、入れ子の一覧（`nav` の中の `ul`・`li`）。項目は、ボタン（`button`、`type="button"`、`toc-item`。`data-depth` に階層。最上位が 1）。押す（キーボードでは、フォーカスして `Enter`・`Space`）と、`onSelect(項目の href)` を呼ぶ（M3-11b）。一覧の字下げは、階層ごとに 16px。`toc` が空なら、一覧の代わりに `toc-empty`（「目次がありません」）。
  - 項目を選ぶ（M3-11b）：`ReaderPanelHost`（props：`stores`、`readerService: Pick<ReaderService, 'goToHref'>`）が、`onSelect` を `readerService.goToHref(href)` につなぐ（結果は待たない。失敗は、窓口が、通知〔`sink.failed`〕で知らせる）。選んでも、パネルは閉じない（続けて、別の項目を選べる）。階層も変えない。強調は、位置の通知の章名で決まる（現在の章の規則。下）ので、選んだ項目に移るとは限らない（別の章から節へ移ったあと、移動前の頁の先頭を指す組み直しの通知が、あとから届くことがある。#183）。マウスで押したとき、項目にフォーカスは移さない（`mousedown` の既定の動作を止める）。ボタンにフォーカスがあると、`Space` は、キー操作の規則〔§11.6〕で、頁をめくらず、そのボタンを押す。マウスで選んだあとに `Space` で読み進めると、同じ場所へ、移り直してしまうため。キーボードで項目に移った（`Tab`）ときは、ボタンのふつうの動作のまま、フォーカスは、項目に残る（本文へ戻す規則は M3-10c）。
  - 現在の章：`currentLabel`（`readerStore.position.chapterTitle`）と同じ `label` の、読む順（深さ優先）で最初の項目に、`aria-current="true"` を付ける。`null` なら、どれにも付けない。強調は、太字と、左の 3px の線（`--color-accent`）。
  - ［目次］ボタン：`readerStore.panel === 'toc'` のとき `aria-pressed="true"`。押すと `togglePanel('toc')`。キー `Cmd+1` も、同じ `togglePanel('toc')`（上の「キー操作のつなぎ」）。
  - あえてやらなかったこと：項目の `href` で、現在の章を決めること（位置の通知に `href` を持たせると、通知の型が変わり、アダプタと全試験に波及する。同名の項目が並ぶ本が実際に出たら足す）。項目を選んだあとに、パネルを閉じること（UI設計書§3.2「項目を選ぶと移動し、パネルは開いたまま」）。項目を選んだあとに、フォーカスを本文へ戻すこと（フォーカスの規則は M3-10c）。項目の見た目を、ボタンの既定（枠・背景・中央そろえ）のままにすること（一覧の見た目は、M3-11a のまま変えない。画像比較の基準画像を、これ以上作り直さないため）。パネルを、本文の領域の外側に並べて、本文を縮めること（本文の幅が変わると、組み直しの通知が起きる）。開いたときに、フォーカスをパネルへ移すこと（フォーカスの規則は M3-10c）。パネルの閉じるボタン（開くボタンとキーで閉じる。`Esc` は M3-10c）。開閉のアニメーション（§9.2）。
- **装飾の記号：** 蔵書へ戻るボタンの「←」と、章名と進捗のあいだの「─」は、`reader.css` の疑似要素（`::before`・`::after`）で足す。`content` の代替テキストは空（`'←' / ''`）にして、読み上げに出さない。要素にしない理由は、axe（`color-contrast`）が、記号だけを中身に持つ要素を「確かめられなかった」（`incomplete`）に数えるため。`aria-hidden` を付けても同じだった。

**キー操作のつなぎ（M3-10b。場所：`src/renderer/ui/reader-keys.ts`）：** 読書の画面が出ている間だけ、キーを受けて、規則（§11.6）で決めた操作を、窓口の `move` につなぐ。

```ts
/** 要素から、種類を決めるのに要る項目。DOM の `Element` が、そのまま当てはまる（試験が、作り物を渡せる） */
interface KeyTargetElement {
  tagName: string;
  isContentEditable?: boolean;
  getAttribute(name: string): string | null;
}

/** 受けるキーのイベントの、使う項目。DOM の `KeyboardEvent` が、そのまま当てはまる */
interface ReaderKeyEvent {
  key: string;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  isComposing: boolean;
  defaultPrevented: boolean;
  target: unknown;
  preventDefault(): void;
}

/** `keydown` を受ける先。DOM の `document` が、そのまま当てはまる */
interface KeyEventTarget {
  addEventListener(type: 'keydown', listener: (event: ReaderKeyEvent) => void): void;
  removeEventListener(type: 'keydown', listener: (event: ReaderKeyEvent) => void): void;
}

interface ReaderKeysDeps {
  stores: Pick<Stores, 'reader' | 'settings'>;
  readerService: Pick<ReaderService, 'move'>;
}

declare function keyInputOf(event: ReaderKeyEvent): KeyInput;
declare function keyTargetOf(target: unknown): KeyTarget;
declare function keyLayoutOf(stores: Pick<Stores, 'reader' | 'settings'>): KeyLayout | null;
/** `keydown` を受け始める。返す関数で、受けるのをやめる */
declare function installReaderKeys(target: KeyEventTarget, deps: ReaderKeysDeps): () => void;
```

- **受ける場所：** `document` の `keydown`（バブリング）。`ReaderScreen` が、出ている間（`useEffect`）だけ、`installReaderKeys(document, { stores, readerService })` で受け始め、画面を離れるとき（蔵書へ戻る）に、やめる。蔵書の画面では、受けない。本の中（iframe）で押されたキーは、アダプタが、入れ物へ転送するので、ここへ届く（§5.4「本の中で押されたキー」。M3-10e）。
- **手を出さないキー：** 変換の途中（`isComposing`）と、ほかが処理した（`defaultPrevented`）イベント。
- **本の表示（`keyLayoutOf`）：** 押した時点の、読書のストアの `section` が `null` なら `null`（本の文書が、まだ表示されていない。本を閉じると、ストアが初期値に戻り、`null` になる）。そうでなければ、`axis`・`pageProgression` は `section` のとおり。`flow` は、縦書きなら `scrolled`、横書きなら、設定（`settingsStore`）の `horizontalFlow`（`RenderSettings.flow` と同じ。縦書きをアダプタが `scrolled` に固定することも、同じ）。聞き始めるときでなく、キーを受けるたびに読む（章が変わると、縦書き・横書きが変わるので）。`flow` を使う操作（少しずつ動く）は、M3-10f まで、つないでいない。
- **要素の種類（`keyTargetOf`）：** イベントの `target` が、`tagName`（文字列）・`getAttribute`（関数）を持つ要素なら、次の表で決める。要素でなければ（`document`・`window`・`null` など）、`other`。`role` がある要素は、`role` を先に見る（`<button role="tab">` は、`widget`）。`role` は、先頭の語を、小文字にして見る（`role="slider button"` は `slider`）。タグ名・`input` の `type` も、小文字にして見る。

  | 要素 | 種類 |
  |---|---|
  | `role` が `textbox`・`searchbox`・`combobox` | `text` |
  | `role` が `radio`・`checkbox`・`tab`・`slider`・`option`・`treeitem`・`menuitem`・`menuitemcheckbox`・`menuitemradio`・`listbox`・`tree`・`tablist`・`spinbutton`・`switch` | `widget` |
  | `role` が `button`・`link` | `control` |
  | `textarea`、`isContentEditable` が真の要素、`input`（`type` が下の2行以外。`type` がなければ、文字の欄） | `text` |
  | `select`、`input` の `type` が `radio`・`checkbox`・`range` | `widget` |
  | `button`、`summary`、`href` を持つ `a`、`input` の `type` が `button`・`submit`・`reset`・`image`・`color`・`file` | `control` |
  | それ以外 | `other` |

- **操作のつなぎ：** 規則の操作のうち、`next`・`prev`・`next-section`・`prev-section` を、`readerService.move('next'｜'prev'｜'nextSection'｜'prevSection')` につなぐ。`toggle-panel` のうち、目次（`panel` が `toc`）を、`readerStore.togglePanel('toc')` につなぐ（M3-11a）。つないだ操作だけ、`preventDefault()` を呼ぶ（`Space`・`PageDown`・矢印で、ホストの文書が動かないように）。つないでいない操作は、何もせず、`preventDefault()` も呼ばない（キーは、ブラウザに残る）。つないでいない操作：少しずつ動く（M3-10f）、目次以外のパネルの開閉・検索・設定（パネルを作るタスクが、つなぐ）、しおり（M4）、文字の大きさ（M3-14）、`Esc`（M3-10c）、蔵書へ戻る（`Cmd+W`。メニューの設計のあと）。つなぐ操作を増やすときは、この表を直す。

あえてやらなかったこと：
- `ReaderScreen` の要素（React の `onKeyDown`）で受けること。何も選んでいないとき、フォーカスは `body` にあり、そこで押されたキーの `keydown` は、`ReaderScreen` の中の要素には届かない。
- 規則の入力（`KeyInput`）を、イベントの変換で作らず、`KeyboardEvent` をそのまま規則に渡すこと。規則（`domain`）が、DOM の型に依存する（D-01）。
- 要素の種類を、`closest` で祖先まで調べること。フォーカスは、いつも、その要素自身にあり、キーのイベントの `target` は、フォーカスのある要素になる。
- `Cmd+W`（蔵書へ戻る）を、ここでつなぐこと。Electron のメニューが、先にキーを受ける可能性があり、メニューの設計（M2・M3）を決めてからにする。
- 受けたキーの、繰り返し（`repeat`）を、ここで間引くこと。間引きは、窓口の `move` が、動きの終わるまで捨てることで、すでにしている（§11.2）。

あえてやらなかったこと：
- ストアやサービスを、React の Context で渡すこと。画面が1つで、props で足りる。画面が増え、受け渡しが深くなったら足す。
- `ReaderScreen` が、自分で `open` を呼ぶこと。開く順序（置いてから開く）を、画面をまたぐ操作（`openBook`）に集める。画面ごとに順序を守る仕組みを持つと、守り忘れる。
- 上部バーに章名も出すこと。章名が2か所に出ると、識別子（`chapter-title`）が重なり、試験が決まらない。章名は、下部の進捗に出す（UI設計書§3.2 の略図から、変えた点）。
- `mountApp` が `unmount` を返すこと。使う試験も、使う場面もない。
- `openBook` が、`flushSync` を直接呼ぶこと。単体試験は Node 環境（DOM なし）で動くので、「描画が終わってから開く」順序を、確かめられなくなる。`flush` を、引数で受け取り、試験が、作り物を渡す。
- 通知帯（`notice`）を、この画面に出すこと（M3-15）。失敗の通知は、`uiStore` に入るが、描画はまだない。
- パネルを開くボタンを、押しても何も起きないまま、先に置くこと。
- `main.tsx` が、`window.readerApi` の有無で、ポートを選ぶこと（M3-07b-2 の時点）。Electron 用のポートがなかった。ないものを選ぶ分岐を、先に書かなかった（M3-01c で足した。§11.1）。

### 11.6 読書のキー割り当て（M3-10a）

場所：`src/renderer/domain/reader-keys.ts`（純粋な規則。DOM を使わない。D-01）。UI設計書§6.3 の表のとおりに、キーの入力から、読書の操作を決める。キーを受ける配線（DOM のイベントを `KeyInput` に写す、要素の種類を調べる、操作をサービスにつなぐ）は、UI層（M3-10b）。

```ts
/** 規則に要る項目だけを、`KeyboardEvent` から写したもの */
interface KeyInput {
  key: string;        // `KeyboardEvent.key`（' '〔Space〕・'ArrowRight'・'PageDown'・']'・'Escape' など）
  shiftKey: boolean;
  metaKey: boolean;   // macOS の Cmd
  ctrlKey: boolean;
  altKey: boolean;
}

/** キーを受けた要素の種類。要素から調べる仕事（DOM）は、UI層 */
type KeyTarget =
  | 'text'      // 文字を入力する欄（`input`〔文字系〕・`textarea`・`contenteditable`）。文字の入力と、その中の移動を優先する
  | 'widget'    // 矢印キー・Space・PageUp・PageDown を、自分で使う部品（`select`、`input` の radio・checkbox・range、`role` が radio・tab・slider・option・treeitem・menuitem・listbox・tree・tablist・spinbutton の要素）
  | 'control'   // Space・Enter で動かす部品（`button`、`a[href]`、`summary`、`role` が button・link）。Space は部品に任せる
  | 'other';    // それ以外（本文、`body`）

/** 表示中の文書の組み方向と表示方式。本が開いていない、または、まだ通知がないときは `null` を渡す */
interface KeyLayout {
  axis: 'horizontal' | 'vertical';             // `WritingAxis`（§5.4）と同じ並び
  pageProgression: PageProgressionDirection;   // `ltr`・`rtl`・`default`（`shared`）
  flow: 'paginated' | 'scrolled';              // 実効の表示方式（`EngineFlow`。縦書きは、いつも `scrolled`）
}

type ReaderKeyAction =
  | { type: 'next' }                           // 進む（頁をめくる表示では1頁、スクロール表示では1画面）
  | { type: 'prev' }
  | { type: 'scroll-down' }                    // 横書きのスクロール表示で、少しずつ動く
  | { type: 'scroll-up' }
  | { type: 'next-section' }                   // 次の章（spine の順。向きに関係しない）
  | { type: 'prev-section' }
  | { type: 'toggle-panel'; panel: 'toc' | 'bookmarks' | 'annotations' | 'search' }   // パネルを開く・閉じる
  | { type: 'open-search' }                    // 検索パネルを開いて、入力欄へ
  | { type: 'open-settings' }                  // 表示設定を開く
  | { type: 'add-bookmark' }
  | { type: 'font-larger' }
  | { type: 'font-smaller' }
  | { type: 'font-reset' }
  | { type: 'back-to-library' }
  | { type: 'escape' };                        // ポップアップ、パネルの順に閉じる

declare function readerKeyAction(
  input: KeyInput,
  layout: KeyLayout | null,
  target: KeyTarget,
): ReaderKeyAction | null;                     // 割り当てがなければ `null`
```

`KeyLayout.axis`・`KeyLayout.flow`・`toggle-panel` の `panel` は、ポートとストアの型（`WritingAxis`・`EngineFlow`・`ReaderPanel`）と同じ値の並び。`domain` は、`application`・`state` を import できない（D-01）ので、同じ並びを書き、型の食い違いは、試験の型検査（互いに代入できること）が見つける。

**規則（上から順に、最初に合うものを使う）：**

1. `Alt` か `Ctrl` が押されていたら、`null`（OS・ブラウザのキーに任せる）。
2. `Escape`（`Cmd` と `Shift` なし）は、`escape`。入力欄の中でも使う（検索欄から、パネルを閉じられる）。
3. `Cmd` が押されているとき（`Shift` の扱いは、下の表のとおり。`target` と `layout` に関係なく使う）：

   | キー | 操作 | `Shift` |
   |---|---|---|
   | `]`・`[` | `next-section`・`prev-section` | なし |
   | `1`・`2`・`3`・`4` | `toggle-panel`（目次・しおり・注釈・検索） | なし |
   | `f` | `open-search` | なし |
   | `d` | `add-bookmark` | なし |
   | `,` | `open-settings` | なし |
   | `=`・`+` | `font-larger` | どちらでもよい（US 配列は `=`、JIS 配列は `Shift` つきの `=` や `+`） |
   | `-` | `font-smaller` | なし |
   | `0` | `font-reset` | なし |
   | `w` | `back-to-library` | なし |

   英字は、大文字小文字を区別しない（Caps Lock）。割り当てのない `Cmd` の組み合わせは `null`。
4. `Cmd` なしのキーは、次のとおり。`layout` が `null`（本が表示されていない）なら、`null`。`target` が `text` か `widget` のときも、`null`（文字入力と、部品の操作を優先する）。
   - **進む・戻る：**

     | 表示中の文書 | 進む | 戻る |
     |---|---|---|
     | 横書き・左開き（`ltr`・`default`） | `→` | `←` |
     | 横書き・右開き（`rtl`） | `←` | `→` |
     | 縦書き（`axis` が `vertical`。`pageProgression` に関係なく、右から左へ） | `←` | `→` |

     `Space`・`PageDown` は、進む。`Shift`＋`Space`・`PageUp` は、戻る（向きに関係しない）。矢印キーに `Shift` を足したものは `null`（本文の選択の操作に任せる）。
   - **使える `target`：** `Space` は `other` のときだけ（`control` のときは、部品を動かす）。矢印キー・`PageUp`・`PageDown` は、`other`・`control` のとき。
   - **少しずつ動く：** 横書きで、`flow` が `scrolled` のとき、`↓`・`↑` は `scroll-down`・`scroll-up`。そのほか（頁をめくる表示、縦書き）の `↓`・`↑` は、`null`。
   - `Home`・`End`・`Enter` など、ほかのキーは `null`。

**あえてやらなかったこと：**

- foliate-js の `goLeft()`・`goRight()` を使うこと。向きを、ページ進行方向だけで決めるので、縦書きの文書でも、横書きの向きになる（M1-01c）。向きは、組み方向（`axis`）とページ進行方向から、ここで決める。
- キーの割り当てを、利用者が変えられるようにすること。利用者は1人で、UI設計書§6 の表で足りる。
- `KeyboardEvent.code`（物理キー）で割り当てること。配列（US・JIS）が違っても、`Cmd+[`・`Cmd+=` などは、刻印された文字で覚えるので、`key` で割り当てる。
- `Cmd+O`（取り込み）・`Cmd+Q`（終了）をここに入れること。画面を問わないアプリ全体のキーで、読書の規則ではない（M3-03・M2 のメニュー）。
- `isComposing`（変換の途中）を、規則で見ること。変換の途中のキーは、UI層が、規則に渡す前に捨てる（M3-10b）。規則を、DOM のイベントの事情から離しておく。
- `control` の要素で、矢印キーを使わせないこと。ボタンは矢印キーを使わないので、本文を動かしてよい。矢印キーを使う部品は、`widget` として分ける。


### 11.7 蔵書の並び順と、カードの文字（M3-03a）

蔵書の一覧（S-01。UI設計書§3.1）に出す本の順と、カードの文字を決める、純粋な規則。DOM・Electron・foliate-js を使わない（D-01）。`StoragePort.loadLibrary` は、蔵書を入れた順に返す（§11.1）ので、並べ替えは、画面の側（蔵書のサービスとストア。M3-03b）が、この規則で行う。

```ts
// src/renderer/domain/ordering.ts
/** 蔵書を、FR-LIB-03 の順に並べた、新しい配列を返す。入力は書き換えない。 */
declare function sortBooks(books: readonly Book[]): Book[];

// src/renderer/domain/book-label.ts
/** カードの著者の行。著者が 0 件なら「著者不明」。 */
declare function authorsLabel(authors: readonly string[]): string;
/** 代替表紙に描く文字。書名の先頭の、`ALT_COVER_TITLE_CHARS` 文字。 */
declare function altCoverText(title: string): string;
```

**`sortBooks` の規則**（FR-LIB-03。基本設計§6.2）：

1. 既読（`lastOpenedAt` が `null` でない本）が先。`lastOpenedAt` の新しい順。
2. 未読（`lastOpenedAt` が `null`）は、既読のあと。`importedAt` の新しい順。未読の本の並びに、`lastOpenedAt` は関わらない（`null` なので）。既読の本の並びに、`importedAt` は関わらない。
3. 日時が同じ（同じ瞬間）の本は、書籍 ID の昇順。ID は、文字コードの順に比べる（`localeCompare` は使わない。実行する環境の言語の設定で、順が変わらないように）。
4. 日時は、`Date.parse` で瞬間（ミリ秒）にして比べる。文字列のまま比べない：`IsoDateTime` は、`Z` と `±hh:mm` の両方を通す（§4.1）ので、書き方が違うと、文字列の順と、時間の順が食い違う。ミリ秒より細かい差は、見ない（同じ瞬間とする）。
5. 結果は、入力と同じ本を、過不足なく含む。書籍 ID が重ならなければ、順は、入力の並びによらずに決まる。同じ結果を、もう一度並べても変わらない。入力の配列も、中の本も、書き換えない。空の配列は、空の配列（新しい配列）を返す。

日時は、`parseIsoDateTime`（§4.1）を通った値であること（`Date.parse` が数値を返す）。蔵書は、読み込むときに `parseLibraryFile`（§8）で検証済みなので、この規則は、日時を検証しない。

**`authorsLabel` の規則**（FR-LIB-02）：`authors` が 0 件なら、「著者不明」。それ以外は、著者を「、」でつなぐ（書き出しの「著者: …」〔§12.2〕と同じ区切り）。著者の名前は、取り込みで整えてある（空の名前は、残らない。§9.8.3）ので、ここでは整えない。

**`altCoverText` の規則**（UI設計書§3.1「書名の先頭8文字程度を、テーマの面の色の上に描く」）：書名の先頭から、`ALT_COVER_TITLE_CHARS`（§13。8）文字。数える「1文字」は、見た目の1文字（Unicode の書記素クラスター。`Intl.Segmenter` の `grapheme`）：結合文字（`e` と `´`）、異体字セレクタをつないだ漢字（`葛` と U+E0100）、ZWJ でつないだ絵文字の列を、途中で割らない。書名が `ALT_COVER_TITLE_CHARS` 文字以下なら、そのまま。空の書名は、空の文字列。

**あえてやらなかったこと：**

- 絞り込み（書名・著者。FR-LIB-08）：計画（docs/07 の M4-08）で、R2 の担当。M4-08 で、規則を、ここに足す。
- 日時の事前の検証・不正な日時の救済（`Date.parse` が `NaN` を返す本を、どこかへ寄せるなど）：検証は、読み込みの側が済ませている。ここでも見ると、検証が 2 か所になる。
- 並び順のキャッシュ・差分の更新：蔵書は、数千冊までを見込む（個人用）。並べ替えは、`n` 回の日時の解釈と、`n log n` 回の比較で、体感に出ない。遅いと分かってから、足す。
- 著者の名前の整形（空白・全角半角）：取り込みの `tidyBibliography`（§9.8.3）の仕事。画面に出す側で、もう一度整えると、保存された値と、画面の値が食い違う。
- コードポイントでの切り出し：結合文字・異体字セレクタ・ZWJ の絵文字を割って、代替表紙に、欠けた文字が出る。日本語の書名には、異体字セレクタが付く漢字（葛・辻・吉など）が、ふつうにある。
- 進捗（％・「未読」）の表示名：進捗の出どころ（読書データ。§11.2）が決まった M3-03b のあと、M3-03c で足した（§11.8）。

### 11.8 蔵書の画面（M3-03c）

S-01（UI設計書§3.1「S-01 の作り」）の部品。蔵書の状態（`libraryStore`。§11.3）を読んで描き、読み込み直し（［再試行］）を、窓口（`LibraryService.load`。§11.2）へ返す。取り込みの入口（［取り込む］・`Cmd+O`・進行表示。M3-04b1）は、この節の「取り込みの入口」。本を開く（カードを押す。M3-03d）は、この節の「本を開く」。取り込みの結果（D-01。M3-04b2）は、この節の「D-01 取り込み結果」。ドロップ（M3-04b3）は、この節の「ドロップの枠」。削除（M3-05）は、あとのタスクが足す。

| 場所 | 中身 |
|---|---|
| `renderer/domain/book-label.ts`（足す） | `progressLabel`・`progressPercent`（カードの進捗の文字と、棒の長さ） |
| `renderer/domain/grid-navigation.ts`（新規） | `moveSelection`・`isArrowKey`：矢印キーによる、カードの選択の移動（純粋な規則） |
| `renderer/ui/messages.ts`（新規） | 蔵書の画面の文言（`LIBRARY_MESSAGES`）と、版が新しいときの案内（`SCHEMA_UNKNOWN_MESSAGE`） |
| `renderer/ui/library-screen.tsx`（新規） | `LibraryScreen`：S-01 の画面（ツールバー、状態ごとの表示、カードの並び、矢印キー） |
| `renderer/ui/book-card.tsx`（新規） | `BookCard`：1 冊のカード |
| `renderer/styles/library.css`（新規） | S-01 の配置と色。色は `var(--color-*)` だけ。`index.css` が読み込む |
| `renderer/adapters/memory/`（足す） | `MemorySeedBook.cover`（表紙の画像の中身と種類）。`coverUrl` は、`cover` がある本には `blob:` の URL（本ごとに 1 つ。本を削除すると、解放する）、ない本には `null` |
| `renderer/domain/library-keys.ts`（新規。M3-04b1） | `isImportKey`：蔵書の画面の、取り込みのキー（`Cmd+O`）の規則（純粋） |
| `renderer/ui/library-keys.ts`（新規。M3-04b1） | `installLibraryKeys`：`Cmd+O` を `document` で受ける配線（`ui/reader-keys.ts` の `installReaderKeys` と同じ形。受け先とイベントの型も、そちらのもの） |
| `renderer/ui/import-button.tsx`（新規。M3-04b1） | `ImportButton`：［取り込む］。ツールバーと、0 冊の案内で、同じ部品 |
| `renderer/ui/messages.ts`（足す。M3-04b1） | `LIBRARY_MESSAGES.importButton`（「取り込む」）と、`importProgressMessage`（進行表示の文言） |
| `renderer/ui/library-screen.tsx`・`renderer/styles/library.css`（足す。M3-04b1） | ツールバーの［取り込む］と進行表示、0 冊の案内の［取り込む］、`Cmd+O`。配置と色 |
| `renderer/ui/import-result-dialog.tsx`（新規。M3-04b2） | `ImportResultDialog`：D-01 取り込み結果（ファイルごとの結果の並びと、［閉じる］。フォーカスの出入り） |
| `renderer/ui/messages.ts`（足す。M3-04b2） | `IMPORT_RESULT_MESSAGES`（見出し、［閉じる］）、`IMPORT_REJECT_MESSAGES`（取り込めなかった理由ごとの文言。UI設計書§8）、`importOutcomeMessage`（1 行の結果の文言） |
| `renderer/ui/import-button.tsx`・`renderer/ui/library-screen.tsx`・`renderer/styles/library.css`・`renderer/state/library-store.ts`（足す。M3-04b2） | ［取り込む］に、要素への参照（`buttonRef`）。画面が、`lastImport` のとき D-01 を出し、閉じると `dismissImportResult()`。`Cmd+O` は、D-01 が開いている間、何もしない。D-01 の配置と色。`dismissImportResult` |
| `renderer/ui/drop-zone.tsx`（新規。M3-04b3） | `useFileDrop`：ファイルのドラッグの受け口（画面の一番外の要素につなぐ）。`DropZone`：点線の枠と「ドロップして取り込む」 |
| `renderer/ui/messages.ts`（足す。M3-04b3） | `LIBRARY_MESSAGES.dropHere`（「ドロップして取り込む」） |
| `renderer/ui/library-screen.tsx`・`renderer/styles/library.css`（足す。M3-04b3） | 画面が、`useFileDrop` をつなぎ、枠を出す。`startPick` と同じ「取り込みを始められるか」を、ドロップも使う。画面の中からのドラッグは、始めさせない（`onDragStart`）。枠の配置と色 |

```ts
// src/renderer/domain/book-label.ts（足す）
/** カードの進捗の文字。進捗がなければ「未読」。あれば、四捨五入した整数の百分率に `%`（例：0.356 → 「36%」）。 */
declare function progressLabel(progress: number | undefined): string;
/** 進捗（0〜1）を、0〜100 の整数の百分率にする（四捨五入。範囲の外は、0 か 100 に丸める）。棒の長さにも使う。 */
declare function progressPercent(progress: number): number;

// src/renderer/domain/grid-navigation.ts
type ArrowKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';
/** `KeyboardEvent.key` が、4 つの矢印キーのどれかか（大文字・小文字も、そのまま比べる）。 */
declare function isArrowKey(key: string): key is ArrowKey;
/** 選択を、矢印キーで動かした先の番号（0 始まり）。`count`：カードの数。`columns`：1 行のカードの数。 */
declare function moveSelection(
  index: number,
  key: ArrowKey,
  columns: number,
  count: number,
): number;

// src/renderer/ui/library-screen.tsx
interface LibraryScreenProps {
  stores: Pick<Stores, 'library'>;
  libraryService: Pick<LibraryService, 'load' | 'pick' | 'dropped'>;
  /** 表紙の画像の URL（`StoragePort.coverUrl`）。`coverPath` が `null` の本には、呼ばない。 */
  coverUrl: (bookId: BookId) => string | null;
  /** カードを押した（クリック・`Enter`）。その本を開く（`ReaderActions.openBook`。§11.5）。結果は読まない（失敗は、`openBook` が、通知にする）。M3-03d */
  onOpenBook: (bookId: BookId) => void;
}

// src/renderer/ui/book-card.tsx
interface BookCardProps {
  book: Book;
  /** 読書位置の進捗（0〜1）。なければ（読書位置のない本）「未読」。 */
  progress: number | undefined;
  /** 表紙の画像の URL。表紙のない本は `null`（代替表紙）。 */
  coverUrl: string | null;
  /** `Tab` の停止位置か（選んでいるカードだけ）。 */
  tabStop: boolean;
  /** フォーカスが入った（`Tab`・クリック・矢印キー）。 */
  onSelect: () => void;
  /** 押された（クリック・`Enter`・`Space`。ボタンの標準の動き）。その本を開く。M3-03d */
  onOpen: () => void;
  /** ボタン本体。矢印キーで、フォーカスを移すために、画面が持つ。 */
  buttonRef: Ref<HTMLButtonElement>;
}

// src/renderer/domain/library-keys.ts（M3-04b1）
/** 蔵書の画面の、取り込みのキー（`Cmd+O`）か。`KeyInput` は §11.6。 */
declare function isImportKey(input: KeyInput): boolean;

// src/renderer/ui/library-keys.ts（M3-04b1）
/** `Cmd+O` を受け始める。返す関数で、受けるのをやめる。`KeyEventTarget` は、`ui/reader-keys.ts`（§11.5）のもの。 */
declare function installLibraryKeys(target: KeyEventTarget, onImport: () => void): () => void;

// src/renderer/ui/messages.ts（M3-04b1）
/** 進行表示の文言（UI設計書§3.1）。例：「3冊中2冊目」。`ImportProgress` は §11.3。 */
declare function importProgressMessage(progress: ImportProgress): string;

// src/renderer/ui/import-button.tsx（M3-04b1）
interface ImportButtonProps {
  /** `data-testid`。ツールバーと、0 冊の案内で、別の値にする（UI設計書§7）。 */
  testId: string;
  /** 取り込み中か（押せない状態か）。 */
  busy: boolean;
  /** 押された。押せない状態のときは、呼ばない。 */
  onPress: () => void;
  /** ボタンの要素（M3-04b2）。D-01 を閉じたときの、フォーカスの戻り先に使う。 */
  buttonRef?: Ref<HTMLButtonElement>;
}

// src/renderer/ui/messages.ts（M3-04b2）
/** D-01 の見出しと、［閉じる］の文言（UI設計書§3.5）。 */
declare const IMPORT_RESULT_MESSAGES: { title: string; close: string };
/** 取り込めなかった理由ごとの文言（UI設計書§8）。10 の種類のすべてに、文言がある。 */
declare const IMPORT_REJECT_MESSAGES: Readonly<Record<ImportRejectReason, string>>;
/**
 * D-01 の 1 行の結果の文言。`imported`：「追加しました」、`duplicate`：「すでに蔵書にあります」、
 * `rejected`：「取り込めません：」に、理由の文言を続ける。
 */
declare function importOutcomeMessage(outcome: ImportOutcome): string;

// src/renderer/ui/import-result-dialog.tsx（M3-04b2）
interface ImportResultDialogProps {
  /** 1 件以上。取り込んだ順（`libraryStore.lastImport`）。 */
  outcomes: readonly ImportOutcome[];
  /** 閉じた（［閉じる］・`Esc`）。結果を消す（`dismissImportResult`）。 */
  onClose: () => void;
  /** 開く前にフォーカスのあった要素が、なくなっていたときの、フォーカスの戻り先（ツールバーの［取り込む］）。 */
  fallbackFocus: RefObject<HTMLElement | null>;
}

// src/renderer/ui/messages.ts（M3-04b3）
// LIBRARY_MESSAGES.dropHere = 'ドロップして取り込む'

// src/renderer/ui/drop-zone.tsx（M3-04b3）
interface FileDropOptions {
  /** いま、ドロップを受けられるか。ドラッグの途中でも変わるので、イベントのたびに呼ぶ（描画で握った値を使わない）。 */
  canDrop: () => boolean;
  /** ファイルが落とされた（受けられる状態で、1 件以上）。 */
  onFiles: (files: File[]) => void;
}
/** `useFileDrop` が返す、画面の一番外の要素につなぐ受け口。 */
interface FileDropHandlers {
  onDragEnter: (event: DragEvent<HTMLElement>) => void;
  onDragOver: (event: DragEvent<HTMLElement>) => void;
  onDragLeave: (event: DragEvent<HTMLElement>) => void;
  onDrop: (event: DragEvent<HTMLElement>) => void;
}
/** ファイルのドラッグの受け口。`active`：枠を出す間（受けられる状態で、ファイルのドラッグが画面の上にある）。 */
declare function useFileDrop(options: FileDropOptions): { active: boolean; handlers: FileDropHandlers };
/** 覆いと、点線の枠と、「ドロップして取り込む」。マウスの相手にならず（`pointer-events: none`）、読み上げに入れない（`aria-hidden`）。 */
declare function DropZone(): ReactElement;
```

**`isImportKey` の規則**（UI設計書§6.1）：`metaKey` が真で、`shiftKey`・`ctrlKey`・`altKey` がすべて偽で、`key` が、大文字・小文字を区別せず `o` のとき、真。それ以外は偽。`key` で決める（`code` を使わない。配列が違っても、刻印の文字で覚える。§11.6 と同じ）。大文字・小文字を区別しないのは、Caps Lock のときに、`O` になりうるため。

**`moveSelection` の規則**（UI設計書§3.1「選択」、§6.2）：

1. `count` が 0 以下なら、0（選ぶカードがない。呼ぶ側は、カードがあるときだけ呼ぶ）。
2. `index` は、先に、0〜`count - 1` に収める（選んでいた本が消えたあとの、古い番号）。`columns` は、1 以上の整数に直す（有限でない値と 1 未満は 1、小数は切り捨てる。計算済みのスタイルの読み違いで、0 や `NaN` が来ても、動きが壊れないように）。
3. `ArrowRight`：1 つ後ろ（最後のカードでは動かない）。`ArrowLeft`：1 つ前（先頭では動かない）。
4. `ArrowDown`：1 行下の、同じ列（`index + columns`）。それが範囲の外のとき、`index` が最後の行にいれば、動かない。そうでなければ（最後の行が短い）、最後のカードへ動く。
5. `ArrowUp`：1 行上の、同じ列（`index - columns`）。先頭の行では、動かない。
6. 結果は、いつも 0〜`count - 1` の整数。

**`LibraryScreen` の作り：**

- **状態の読み方：** `books`・`progress`・`status`・`error` を `libraryStore` から読む。カードの順は `sortBooks(books)`（§11.7）。描き分けは、UI設計書§3.1「S-01 の作り」の、読み込み中・読み込み失敗・0 冊・カードの並び。`status` が `idle` のときも、読み込み中と同じに扱う（起動のとき、`mountApp` が `load` を呼んでから描くので、`idle` は、ふつう見えない）。
- **［再試行］：** `libraryService.load()` を呼ぶだけ（結果は、`LibrarySink` が、ストアに入れる。§11.2）。待たない。
- **選択：** 選んでいる本の ID を、画面の中の状態として持つ（`useState`。ストアには置かない：選択は、この画面が出ているあいだだけの、見た目の状態）。選んでいる本がなければ（最初、または、一覧から消えたとき）、先頭のカード。カードにフォーカスが入ったら（`focus`。`Tab`・クリック・矢印キー）、その本を選んだことにする。ロービング tabindex：選んでいるカードだけが `tabindex="0"`、ほかは `-1`（`Tab` で、一覧に入る場所が 1 つになる）。
- **矢印キー：** 一覧の入れ物（`library-grid`）の `keydown` で受ける。修飾キー（`Cmd`・`Ctrl`・`Alt`・`Shift`）つきは、何もしない。`moveSelection` で動く先を決め、その本を選び、そのカードに `focus()` する（描画を待たない：フォーカスは `tabindex="-1"` のボタンにも移せる）。修飾キーなしの矢印キーは、動かない端でも `preventDefault()` する（一覧を、矢印キーでは、スクロールさせない。端で押すたびに一覧だけが動くと、選択とスクロールがちぐはぐになる。選択が動けば、フォーカスが、見える位置まで、スクロールする）。ほかのキーは、何もせず、受け流す（`Enter` は、ボタンの動きで、クリックになる。M3-03d が、押したときの動きを足す）。
- **1 行のカードの数：** 一覧の入れ物の、計算済みの `grid-template-columns`（トラックの数）。カードの 1 つめの位置と、2 つめ以降の位置を比べて数える作りにしない（行の折り返しが、CSS の設定と食い違う）。
- **表紙：** `book.coverPath !== null` のときだけ `coverUrl(book.id)` を呼び、`null` でなければ、画像（`<img src>`。`alt` は空：書名は、すぐ下に書いてある）。画像の読み込みが失敗したら（`error` イベント）、そのカードだけ代替表紙にする（失敗した URL を、カードの中だけで持つ。URL が変われば〔本を入れ直せば〕、もう一度、画像を試す。本を並べ直しても、カードの key〔本の ID〕が同じなら、残る）。
- **カード（`BookCard`）：** 1 冊分の見た目だけを持つ（ストアも窓口も知らない。状態は、props で受ける）。カード全体が、`<button type="button">` で、中身は、すべて `<span>`（ボタンの中に置けるのは、文字の要素だけ）。表紙の箱・書名・著者・進捗の順。代替表紙と進捗の棒は、`aria-hidden`（書名と進捗の文字の繰り返しなので、読み上げに入れない）。進捗の文字は、`progressLabel`、棒の幅は、`progressPercent`（§11.7）。
- **文言：** `messages.ts` から引く。試験は、文言でなく、`data-testid` と `data-error-code` で見る。
- **取り込みの入口（M3-04b1）：** UI設計書§3.1「S-01 の取り込みの入口」の動き。窓口は `libraryService.pick()`（§11.2）。
  - **`startPick`：** 押した時点の `importing` を、ストアから読み直し（`getState()`。キーの受け口が、古い値を握らないように）、取り込み中なら、何もしない。ダイアログを開く呼び出し（`pick()`）が終わっていないときも、何もしない（画面の中の印〔`useRef`〕）。そうでなければ、印を立てて `pick()` を呼び、終わったら（成功・失敗・取り消しのどれでも）印を下ろす。結果は読まない：取り込みの状態と失敗の通知は、`LibrarySink` が、ストアに入れる（§11.2）。`pick()` が例外を投げたときは、捨てずに出す（`void` で受け、`finally` で印だけ下ろす。ポートの不具合を、隠さない）。印を `useState` にしない：ダイアログを開いている間は、macOS のシートで、ウインドウが操作できない。見た目を変える必要がなく、描き直しも要らない。
  - **［取り込む］（`ImportButton`）：** `<button type="button" className="library-import" data-testid={testId} aria-disabled={busy ? 'true' : undefined}>`。押せない状態（`busy`）のとき、`onClick` は `onPress` を呼ばない。`busy` は、`importing`。ツールバーのものは `testId="import-button"`、0 冊の案内のものは `"library-empty-import-button"`。
  - **`Cmd+O`：** この画面が出ている間だけ、`installLibraryKeys(document, startPick)` で受ける（`useEffect` で付けて、外す）。`installLibraryKeys` は、`document` の `keydown` で、`event.isComposing`（変換の途中）なら、手を出さない。`defaultPrevented`（ほかが処理済み）は、見ない（読書のキー〔§11.5〕と違う。理由は、下の「あえてやらなかったこと」）。それ以外で、`isImportKey` が真なら、`preventDefault()`（取り込み中も呼ぶ。キーを、ブラウザに渡さない）して、`onImport`（`startPick`）を呼ぶ。配線を、`ui/library-keys.ts` に分けるのは、`installReaderKeys` と同じ理由：作り物の `document` で、`preventDefault()` を呼んだかと、外したあとに受けないことを、ブラウザなしで確かめられる。
  - **進行表示：** `importProgress` が `null` でなければ、`<span className="library-import-progress" data-testid="import-progress" role="status">` に、`importProgressMessage(importProgress)` を出す。`null` なら、要素を出さない。
  - **0 冊の案内：** 入れ物（`library-empty`。`<div>`）の中に、案内の文（`library-empty-message`。`<p>`）と、［取り込む］を、この順で置く。読み込み中（`library-loading`）には、［取り込む］を置かない（読み込みが終わるまで、0 冊かどうか分からない）。ツールバーの［取り込む］は、状態によらず、いつも出す（読み込み中・読み込み失敗でも）。
- **D-01 取り込み結果（M3-04b2）：** UI設計書§3.5「D-01 取り込み結果の作り」の動き。
  - **開いているか：** `lastImport` が `null` でないとき、`ImportResultDialog` を描く（`outcomes` は `lastImport` そのもの）。`null` なら、描かない。`uiStore` には、持たない（§11.3）。取り込みを始めると（`startImport`）、`lastImport` は `null` に戻り、閉じる。
  - **閉じる：** `onClose` は、`libraryStore.dismissImportResult()` を呼ぶ（`stores.library.getState()` から）。窓口（`LibraryService`）は通さない：取り込みの処理でなく、画面の状態を消すだけ。
  - **`ImportResultDialog`：** `<dialog className="import-result" data-testid="import-result" aria-labelledby=見出しの id onCancel=…>` の中に、見出し（`<h2>`。`import-result-title`）、並び（`<ul>`。`import-result-list`）、［閉じる］（`<button type="button">`。`import-result-close`）。行は `<li data-testid="import-result-row" data-status=… data-reject-reason=…>`（`data-reject-reason` は、`rejected` のときだけ）で、中に、ファイル名（`<span>`。`import-result-name`）と、結果（`<span>`。`import-result-status`。文言は `importOutcomeMessage`）。ファイル名は、`outcome.fileName`。
  - **フォーカスの出入り：** 取り付けられたとき、1 回：①`document.activeElement` を、戻り先として控える。②`showModal()` で開く（すでに開いていれば、呼ばない）。③［閉じる］に `focus()` する（`showModal()` も、最初の操作できる要素に、フォーカスを当てるが、決まり〔UI設計書§6.4〕を、ブラウザの実装に任せない。並びがスクロールするときは、`showModal()` は、スクロールする並びのほうに当てる）。取り外されるとき：④戻り先に `focus()` する：控えた要素が、いまも画面につながっていて、`body` でないとき。そうでなければ `fallbackFocus`（ツールバーの［取り込む］。画面が、`ImportButton` の `buttonRef` で渡す）。取り外しの時点で、ダイアログは、画面からすでに外れていて、後ろの画面を押せない状態は、ブラウザが解いている。だから、`close()` は、呼ばない。
  - **`Esc`：** ブラウザは、`<dialog>` に `cancel` イベントを出し、既定では、`<dialog>` を自分で閉じる。`onCancel` で、既定を止め（`preventDefault()`）、`onClose` を呼ぶ（親が、結果を消して、この部品を取り外す）。閉じる操作は、［閉じる］のクリック（`onClose` を直接呼ぶ）と、`Esc`（`cancel`）の 2 つ。どちらも、結果を消す。`close` イベントは、受けない：ブラウザが閉じたあとに届くので、開いているかを、ブラウザと `lastImport` の 2 か所で決めることになる。`Esc` で、ブラウザに閉じさせない（`preventDefault()`）のは、そのため。
  - **`Cmd+O`：** `startPick` が、`lastImport` を、ストアから読み直し、`null` でなければ、何もしない（取り込み中・ダイアログを開いている間と同じ扱い。`Cmd+O` の `preventDefault()` は、これまでどおり呼ぶ）。
  - **見た目：** `library.css`。ダイアログは、`[open]` のときだけ、縦に並べる（見出し、並び〔`overflow-y: auto`〕、［閉じる］）。後ろの覆いは、`::backdrop`（`--color-bg` を 70% に薄めた色）。値は、UI設計書§3.5。
- **ドロップの枠（M3-04b3）：** UI設計書§3.1「S-01 のドロップの枠」の動き。窓口は `libraryService.dropped(files)`（§11.2）。
  - **取り込みを始められるか（`canStartImport`）：** `importing` が偽、`lastImport` が `null`、取り込みを始める呼び出し（`pick()`・`dropped()`）が終わっていない間でない（画面の中の印〔`useRef`〕。M3-04b1 の `picking` を、ドロップも含めて、`starting` に改める）。3 つとも、呼ばれた時点の `libraryStore.getState()` と印から読む（描画で握った値を、使わない）。`startPick` と、`useFileDrop` の `canDrop` が、同じ関数を使う。
  - **`startDrop(files)`：** 印を立てて、`libraryService.dropped(files)` を呼び、終わったら（成功・失敗のどちらでも）印を下ろす。結果は読まない（`startPick` と同じ：状態と失敗の通知は、`LibrarySink` が、ストアに入れる）。`dropped` が例外を投げたときは、捨てずに出す。
  - **`useFileDrop`：** 画面の一番外の要素（`library-screen`）に、`onDragEnter`・`onDragOver`・`onDragLeave`・`onDrop` をつなぐ（`document` や `window` で受けない。下の「あえてやらなかったこと」）。D-01 の `<dialog>` は、この要素の子孫なので、その上のドラッグも、ここへ届く。どのイベントも、先に、ファイルのドラッグか（`dataTransfer.types` に `Files`）を見る。違えば、何もしない（`preventDefault()` も呼ばない）。
    - `dragenter`：イベントの相手（`target`）を、相手の集合に足し、`dragover` と同じに受ける。
    - `dragover`（と `dragenter`）の受け方：`preventDefault()`。`dropEffect` を、`canDrop()` が真なら `copy`、偽なら `none` にする。`active` も、`canDrop()` の値にする（ドラッグの途中で、取り込みが終われば、枠が出る。始まれば、消える）。
    - `dragleave`：相手を集合から除き、画面につながっていない相手（ドラッグの途中で、画面から消えた部品。`isConnected` が偽）も除く。集合が空なら、`active` を偽にする。
    - `drop`：`preventDefault()`。ファイルは、この場で配列にする（`Array.from(dataTransfer.files)`。イベントの処理が終わると、`DataTransfer` は、中身を渡さなくなる）。集合を空にして、`active` を偽にする。`canDrop()` が真で、ファイルが 1 件以上なら、`onFiles(files)`。
  - **画面の中からのドラッグ：** 画面の一番外の要素に、`onDragStart` をつなぎ、`preventDefault()` する（`useFileDrop` の受け口には入れない。受け口は、外から入るドラッグを受ける部品）。表紙の画像など、画面の中のものを、つかんでも、ドラッグが始まらない。
  - **`DropZone`：** `active` のときだけ、画面の最後の子として描く（D-01 の後ろ）。`<div className="library-drop-zone" data-testid="drop-zone" aria-hidden="true">`（覆い）の中に、点線の枠（`<div className="library-drop-zone-frame" data-testid="drop-zone-frame">`）、その中に、文言（`<p className="library-drop-zone-message" data-testid="drop-zone-message">`。`LIBRARY_MESSAGES.dropHere`）。配置と色は、`library.css`（UI設計書§3.1）。
  - **読書の画面：** `LibraryScreen` の部品なので、読書の画面（S-02）には、ない。画面が替わると、取り外され、`active` は、捨てられる。
- **本を開く（M3-03d）：** UI設計書§3.1「S-01 から本を開く」の動き。窓口は、`onOpenBook`（`actions.openBook`。§11.5）。
  - **カード（`BookCard`）：** `<button type="button">` の `onClick` に、`onOpen` をつなぐ（クリック・`Enter`・`Space`）。画面は、`onOpen` で、`onOpenBook(book.id)` を呼ぶ。本の ID は、カードごとに閉じ込める（選択〔`selectedId`〕を、読まない。選択とは別に、押したカードの本を開く）。
  - **画面が替わる：** `openBook` が、最初に、画面を `reader` にして、描画を終えるまで待つ（§11.5）ので、カードを押した直後に、`LibraryScreen` は、画面から外れる。続けて届くクリック（押し直し・ダブルクリック）の相手の、カードは、もうない。
  - **戻ったとき：** 蔵書の画面は、取り付け直される。選択は、先頭（`selectedId` の初期値）。先頭は、最後に開いた本（記録できていれば。§11.2 の `markOpened`）。取り込み中でも、押せる（`importing` を、見ない）。

**`App` の組み立て（§11.5）：** `uiStore.screen` が `library` なら、`LibraryScreen` に、`stores`、`libraryService`、`coverUrl: (bookId) => ports.storage.coverUrl(bookId)`、`onOpenBook: (bookId) => { void actions.openBook(bookId); }` を渡す（`unbound-method` を避けるため、関数で包む。`openBook` の結果は、読まない：失敗は、`openBook` が通知にする）。

**あえてやらなかったこと：**

- `messages.ts` に、UI設計書§8 の表の全部を入れること。表にない失敗の種類（`VALIDATION`・`NOT_FOUND`・`CANCELLED`・`IMPORT_REJECTED`）の文言は、決まっていない。通知帯（M3-15）が、表の全体と、表にない種類の扱いを決めるときに、まとめて作る。ここでは、蔵書の画面が使う文言だけ。
- 選択を `libraryStore` に置くこと。選択は、この画面が出ているあいだだけの、見た目の状態。削除（M3-05）が、選んだ本の ID を要るなら、そのときに、画面の中から渡す。本を開く（M3-03d）は、押したカードの本を開くので、選択を読まない。
- 矢印キーを、`document` で受けること。一覧の外（ツールバーの入力欄など）の矢印キーを横取りする。一覧の入れ物で受ければ、フォーカスが一覧の中にあるときだけ働く。
- `Home`・`End`・`PageUp`・`PageDown`・`Cmd+A`（全選択）。UI設計書§6.2 にない。
- カードの中の `<div>`。ボタンの中に置けるのは、文字の要素（`<span>`）だけ。ブロックの見た目は、CSS（`display`）で付ける。
- 表紙の読み込みの失敗を、ストアに置くこと。そのカードの見た目だけの状態で、カードの中（`useState`）に持つ。
- 一覧の仮想化（見えるカードだけを描く）。蔵書は数千冊までを見込む（個人用）。表紙は、画像の遅延読み込み（`loading="lazy"`）にする：画面の外の画像を、先に取りに行かない。
- 表紙の画像の読み込み中の表示（骨組みの枠など）。表紙の箱の大きさは、縦横比で決まっていて、画像が来ても、動かない。
- 失敗の案内に、失敗の種類ごとの文言（`IO`・`PERMISSION_DENIED` など）を出すこと。見出しと［再試行］で足りる。版が新しいときだけは、UI設計書§8 が専用の案内を決めている。
- ツールバーの［データ管理］と絞り込み欄。［データ管理］は M3-16、絞り込み欄は M4-08 が置く。
- `Cmd+O` を、Electron のメニューの項目にすること。メニュー全体の設計が、まだない。決まったら、項目から、同じ操作（`startPick` に当たるもの）を呼ぶ。いまは、画面が `keydown` を受ける。
- ドロップの枠について（M3-04b3）：
  - ドラッグを、`document`（や `window`）で受けること。UI 試験のページには、`main.tsx` のアプリも残り、同じイベントを、2 つの画面が受ける。画面の一番外の要素で受ければ、その画面のイベントだけが届く。
  - `dragenter`・`dragleave` を、数で数えること（入れ子の部品ごとに、足して、引く）。ドラッグの途中で、部品が画面から消えると（例：読み込み中の表示が、一覧に替わる）、`dragleave` が届かず、数が合わなくなり、枠が消えない。相手の集合を持ち、画面につながっていない相手を、そのたびに除く。
  - 枠を、ドラッグの相手にすること（マウスを受ける）。枠が出た瞬間に、`dragenter` と `dragleave` が、枠と後ろの部品の間を行き来して、枠が点滅する。`pointer-events: none` にして、後ろの部品が、相手のままにする。
  - ドラッグの途中で、ファイルの種類（拡張子 `.epub`）を見分けること。ブラウザは、ドロップの前に、ファイルの名前も種類も渡さない。見分けは、取り込み（main の判定。D-01 の理由）が行う。
  - 取り込めない状態のドラッグで、枠を出して、「いまは取り込めません」と書くこと。［取り込む］と同じに、何も出さず、「落とせない」のカーソルだけで示す。
  - ファイル以外のドラッグで、`preventDefault()` を呼ぶこと。呼ぶと、「ここに落とせる」とブラウザに答え、文字列やリンクの、ドロップの既定の動きを、アプリが受けることになる。
  - 画面の中からのドラッグ（表紙の画像など）を、許すこと。画像のドラッグは、画像のファイル（`Files`）を運ぶことがあり（Chromium の `dragstart` の中身で確かめた）、ファイルのドラッグと見分けられない。自分の画面に落として、取り込みの失敗（`NOT_EPUB`）を出すことになる。画像を、`draggable="false"` にする方法は、画像だけを守る：ほかの要素（選んだ文字など）が、あとで、同じことを起こす。画面の一番外の要素で、`dragstart` を止めれば、中のものを、まとめて守れる。
  - 読書の画面（S-02）で、ファイルのドラッグを受け止めること。ドロップ領域は S-01 だけ（UI設計書§7）。既定の動き（ファイルを開く）は、遷移の拒否（基本設計§8.1）が止める。
  - フォルダのドロップを、画面で展開して、中の EPUB を探すこと。フォルダは、そのまま main に渡し、`NOT_EPUB` で断られる（§9.2）。中身を探す機能は、要件にない。
- `Cmd+O` で、ほかが処理済み（`defaultPrevented`）のキーを、見送ること。`Cmd+O` を処理するほかの部品はなく、見る理由がない。見ると、画面の試験のページ（試験用のアプリと、本体の起動処理〔`main.tsx`〕のアプリの、2 つの蔵書の画面が、`document` に付く）で、先に受けた側が `preventDefault()` し、後ろの側が手を引いて、試験用のアプリに、キーが届かなくなる。
- 読書の画面でも `Cmd+O` を受けること。進行表示と結果（D-01）は、蔵書の画面にあり、読書中に始めると、進み具合が見えない。
- ［取り込む］を、`disabled` 属性で押せなくすること。フォーカスが外れ、D-01 を閉じたあとの戻る先（UI設計書§6.4）が、なくなる。
- ダイアログを開いている間の、見た目の変更（押せない状態）。macOS のシートで、ウインドウが操作できない。続けての押下は、印（`useRef`）で捨てる。
- `pick()` の結果（`Result`）を、画面が読むこと。成功の結果は `lastImport`（D-01。M3-04b2）、失敗は通知（M3-15）に、`LibrarySink` が入れる。画面が読むと、同じ結果を、2 か所で扱う。
- `KeyboardEvent.repeat`（押し続け）の間引き。最初の押下でダイアログが開き、フォーカスがシートに移る。続けて届く分は、印が捨てる。
- 進行表示を、棒グラフや動きのある表示にすること。冊数は、多くて数十冊。文言で足りる。
- D-01 を、`uiStore.dialog` で開け閉めすること（M3-04b2）。結果は `libraryStore.lastImport` にあり、別の場所にも「開いている」を持つと、食い違う（§11.3）。開いているかは、結果があるか、で決まる。
- D-01 を、`<dialog>` でなく、`<div role="dialog">` で作ること。モーダル（後ろの画面を操作させない）、`Esc` で閉じる、フォーカスをダイアログの中に閉じ込める、を、自前で作ることになる。`<dialog>` の `showModal()` が、3 つとも、ブラウザの働きで備える。
- D-01 の外（覆い）を押して閉じること。結果を、見ないまま消してしまう（取り込めなかった理由は、ここでしか見えない）。
- 閉じたことを、`<dialog>` の `close` イベントで受けること。`close` は、ブラウザが閉じたあとに届く。開いているかを、ブラウザと `lastImport` の 2 か所で決めることになり、食い違うと、見えないダイアログが、取り込みを止め続ける（`startPick` は、`lastImport` が `null` でないと、何もしない）。`Esc` は、その手前の `cancel` で受ける。
- 取り外すときに、`close()` を呼ぶこと。取り外しの時点で、ダイアログは画面から外れていて、ブラウザが、最前面から外し、後ろの画面を押せる状態に戻している。呼んでも、何も起きない。
- 閉じたあとの結果を残して、開き直せるようにすること。取り込めた本は、蔵書にある。取り込めなかった理由は、その場で読むもので、残す要件（FR-LIB-05）がない。
- 結果の集計の文（「3 冊中 2 冊を追加しました」など）。UI設計書§3.5 にない。ファイルごとの行で足りる（数十冊まで）。
- フォーカスの戻り先を、ストア（`uiStore.focusReturn`）に置くこと。DOM の要素を、ストアに入れない（§11.3）。D-01 が、自分の開いている間だけ、控える。
- 取り込みが途中で止まったとき（失敗の通知が出るとき）に、D-01 を出さないこと。止まる前に取り込めた本は、蔵書に入っている。どれが入ったかを、見せる。
- 本を開くとき、`readerService.open` の前に、最終閲覧日時を記録すること（M3-03d）。開けなかった本（壊れた本・開けない本）が、先頭に来る。基本設計§7 の状態表（「開けた時点で `lastOpenedAt` を更新」）に反する。
- 最終閲覧日時の記録を、`ReaderService.open` の中でやること。読書の窓口は、本を開く・閉じる・位置を保存することを持つ。蔵書の索引（別のファイル・別の書き手）まで書くと、読書の窓口が、蔵書の保存を知ることになる（依存が増える）。画面をまたぐ操作（`openBook`）が、2 つの窓口を呼ぶ順序を持つ。
- 記録に失敗したとき、読書を止めること・開き直すこと。記録は、蔵書の並びのための、補助の情報。失敗は、通知にして（`markOpenedFailed`）、読書は続ける。
- 戻るたびに、蔵書を読み直すこと（`load()`）。蔵書の全部の本の、読書データを読む（数百冊まで。§11.2）のに対し、替わるのは、開いた 1 冊の `lastOpenedAt` だけ。記録できたときに、ストアのその 1 冊を替える（`markBookOpened`）。本を読み進めたあとの、カードの進捗（「35%」）を、戻ったときに更新することは、この作業の外（M3-03e〔#257〕。位置を保存する側が、進捗を知らせるか、戻るときに読み直すか、費用と食い違いの危険を比べて決める）。
- 読み込み（`load()`）の途中で記録できたとき、その読み込みの結果が、記録した日時を、古い値に戻すことの防止。起きるのは、取り込みのあとの読み込み（数十ミリ秒〜1 秒）の間に、カードを押したときだけで、索引（`library.json`）は正しい。蔵書の画面のストアが、次の読み込みまで、古いだけ。防ぐ仕組み（読み込みの結果の、再適用など）の費用に、見合わない。
- 戻ったとき、先頭のカードに、フォーカスを入れること。「閉じたら、開いたときの要素にフォーカスを戻す」（UI設計書§6.4）は、パネル・ポップアップ・ダイアログの規則で、画面の切り替えは、含まない（M3-10c がフォーカスの規則を決めるとき、扱う）。
- 押したカードを、「開いている」と見せること（押した直後の、薄い表示など）。画面は、すぐ読書の画面に替わる。

## 12. Markdown書き出し

### 12.1 ファイル名

`<書名>_ハイライト_<YYYYMMDD>.md`。書名の中の、ファイル名に使えない文字（`/`、`:`、制御文字）と前後の空白を取り除き、長さを `EXPORT_TITLE_MAX_CHARS` 文字までに切る。空になったら `book`。

### 12.2 形式

```markdown
# <書名>

著者: <著者1>、<著者2>        （0件なら「著者不明」）
書き出し日時: <ISO 8601>

## <章名>                     （章名がなければ「章名なし」）

> <原文。複数行は各行の先頭に「> 」>

- メモ: <メモ>                （空なら行を出さない）
- 色: <色の識別子>
- 作成日時: <ISO 8601>

## 位置を特定できない注釈       （該当があれば最後に）
```

並びは `AnnotationService.sortedHighlights()` の順。位置不明の注釈は、保存されている章名で、最後の節にまとめる。原文中の Markdown の記号はエスケープしない（引用として読めることを優先する）【推測】。

## 13. 定数

場所：`src/shared/constants.ts`。【Q7】の値は SP-06 の実測後（検索以外の分。M3-19）に決める。それまでは下の仮の値を使い、試験はこの定数を参照する。

| 名前 | 仮の値 | 意味 |
|---|---|---|
| `SCHEMA_VERSION` | 1 | 保存形式の版 |
| `MIN_SCHEMA_VERSION` | 1 | 保存形式の、最初の版。これより小さい版は、ありえない（壊れている。§8.1。M2-03a）。値は仮ではなく、確定 |
| `IMPORT_MAX_FILE_BYTES` | 200 MB【Q7】 | 取り込める最大のファイルサイズ |
| `ZIP_MAX_ENTRIES` | 10,000【Q7】 | EPUB・バックアップZIPの最大エントリ数 |
| `ZIP_MAX_ENTRY_BYTES` | 200 MB【Q7】 | 1エントリの最大展開サイズ |
| `ZIP_MAX_TOTAL_BYTES_BOOK`・`ZIP_MAX_TOTAL_BYTES_BACKUP` | 1 GB【Q7】・50 GB【Q7】 | 合計の最大展開サイズ（書籍・バックアップ） |
| `IMPORT_COPY_CHUNK_BYTES` | 1 MiB | 作業領域へのコピーで、1 回に読み書きする大きさ（§9.4.1）。値は仮ではなく、確定（小さすぎると、呼び出しが増える。大きすぎると、メモリと、1 回の待ちが増える） |
| `IMPORT_MAX_XML_BYTES` | 16 MB【Q7】 | 取り込みで読む XML（container.xml・OPF・encryption.xml など）1 つの、最大の大きさ（§9.6.2） |
| `IMPORT_MAX_XML_DEPTH` | 64【Q7】 | XML の要素の入れ子の、最大の深さ（§9.6.2） |
| `IMPORT_MAX_XML_NODES` | 200,000【Q7】 | XML の要素と属性（名前空間の宣言も数える）の、合計の最大数（§9.6.2）。項目が 1 万の本の OPF・`encryption.xml` は、約 10 万以下の見込み【推測】の、約 2 倍 |
| `IMPORT_MAX_COVER_BYTES` | 16 MB | 取り込みで取り出す表紙の画像 1 つの、最大の大きさ（§9.8.2）。超える表紙は、表紙なし（取り込みは続ける）。値は仮（利用者の本で、足りなければ上げる） |
| `BOOK_TITLE_MAX_CHARS` | 200 | 書名の、最大の文字数（Unicode のコードポイント。§9.8.3）。超えたら、切って `…` を付ける |
| `BOOK_AUTHOR_MAX_CHARS` | 100 | 著者 1 人の名前の、最大の文字数（同上） |
| `BOOK_MAX_AUTHORS` | 20 | 保存する著者の、最大の人数（§9.8.3） |
| `BOOK_LANGUAGE_MAX_CHARS` | 35 | 言語の指定（BCP 47）の、最大の文字数（§9.8.3）。RFC 5646 の §4.4.1 が、長さに上限を置く実装に、少なくとも扱うよう求める長さ（言語・文字・地域・異形の各部分の、最大の長さの和）。これより長い指定は、`null` にする |
| `POSITION_DEBOUNCE_MS` | 1,000 | 位置の保存をまとめる待ち時間 |
| `POSITION_MAX_INTERVAL_MS` | 5,000 | 連続移動中の最大保存間隔（Q9） |
| `FLUSH_TIMEOUT_MS` | 3,000 | 終了時の保存待ちの上限 |
| `EXIT_CODE_SECOND_INSTANCE` | 0 | 2 回目の起動を断って終えるときの終了コード（§7.1。失敗ではない） |
| `SEARCH_DEBOUNCE_MS` | 250 | 検索語の入力が止まってから検索を始めるまで |
| `SEARCH_CONTEXT_CHARS` | 30 | 検索結果の前後の文脈の文字数 |
| `TOKEN_TTL_MS` | 60,000 | ファイル選択の識別子の有効期間 |
| `TOKEN_BYTES` | 16 | ファイル選択の識別子（token）を作る乱数のバイト数（M2-05b）。`TOKEN_PATTERN` の長さ（16進 32 文字）と対になる。値は仮ではなく、確定 |
| `EXTERNAL_URL_MAX_LENGTH` | 2,048 | 外部に渡すURLの最大長 |
| `CFI_MAX_LENGTH` | 4,096 | CFI の最大の長さ（UTF-16 の単位。§4.1）。保存ファイルと IPC に、巨大な文字列を入れさせない。foliate-js が作る CFI は、数十〜数百文字の見込み【推測】 |
| `EXPORT_TITLE_MAX_CHARS` | 80 | 書き出しファイル名の書名部分の最大文字数 |
| `ALT_COVER_TITLE_CHARS` | 8 | 代替表紙に描く、書名の先頭の文字数（見た目の1文字。書記素クラスター。§11.7）。UI設計書§3.1 の「先頭8文字程度」。値は仮（M3-03c の画像比較で、カードに収まる長さを確かめる） |
| `FONT_SCALE_RANGE` | 0.75〜2.0、0.125刻み | 文字サイズ |
| `LINE_HEIGHT_RANGE` | 1.2〜2.4、0.1刻み | 行間 |
| `MARGIN_RANGE` | 0〜5の段階 | 余白 |
| `BODY_BASE_FONT_SIZE_PX` | 18 | 本文の文字の基準の大きさ（px）。文字サイズの倍率を掛けて、`html` の `font-size` にする（UI設計書§5。§5.4「`applySettings`」）。値は仮ではなく、確定 |
| `MARGIN_STEP_PX` | 16 | 余白の1段階の大きさ（px）。段階を掛けて、本文の `padding-inline` にする（UI設計書§5）。値は仮ではなく、確定 |
| `DEFAULT_SETTINGS` | §4.4 の既定値（`schemaVersion` は `SCHEMA_VERSION`、`theme` は `system`、`fontFamily` は `book`、`fontScale` は 1、`lineHeight` は 1.7、`margin` は 2、`horizontalFlow` は `paginated`） | 設定ファイルがないときの、設定の初期値。値は仮ではなく、確定 |
| `TEST_USER_DATA_ENV` | `'READER_TEST_USER_DATA'` | 試験用ビルドで、データフォルダを指す環境変数の名前（§7.1）。値は仮ではなく、確定 |
| `EXIT_CODE_TEST_BUILD_MISUSE` | 64 | 試験用ビルドが、データフォルダの指定を受けられずに終了するときの終了コード（§7.1）。値は仮ではなく、確定 |
| `TEST_CRASH_AT_ENV` | `'READER_TEST_CRASH_AT'` | 試験用ビルドで、強制終了の地点を指す環境変数の名前（§7.1）。値は仮ではなく、確定 |
| `CRASH_POINT_NAMES` | `['import:after-copy', 'import:after-place', 'import:after-index', 'delete:after-index', 'userdata:before-rename', 'restore:before-switch', 'restore:after-switch']` | 強制終了の地点の名前（テスト計画書§7.1 の表。順も同じ）。`CrashPointName` 型の元。値は仮ではなく、確定 |
| `APP_SCHEME` | `'app'` | アプリ専用のURLのスキーム（§7.3）。値は仮ではなく、確定 |
| `APP_HOST_UI`・`APP_HOST_BOOK`・`APP_HOST_COVER` | `'ui'`・`'book'`・`'cover'` | `app:` の経路のホスト名（§7.3）。値は仮ではなく、確定 |
| `APP_UI_ENTRY_URL` | `'app://ui/index.html'` | ウインドウが最初に表示するURL（§7.1）。値は仮ではなく、確定 |
| `DEV_SERVER_URL_ENV` | `'ELECTRON_RENDERER_URL'` | 開発サーバーのURLを指す環境変数の名前（`electron-vite dev` が設定する。§7.1）。値は仮ではなく、確定 |
| `BOOK_ID_PATTERN` | `/^[0-9a-f]{64}$/` | BookId の規則（§4.1）。`parseBookId`（M2-01）と、プロトコルの経路の判定（§7.3）が、同じものを使う。値は仮ではなく、確定 |
| `COVER_EXTENSIONS` | `['jpg', 'jpeg', 'png', 'gif', 'webp']` | 表紙の保存名の拡張子。この順に探す（§7.3）。取り込み（M2-08）が保存名を決めるときも、これを使う。値は仮ではなく、確定 |
| `GENERATION_ID_PATTERN` | `/^[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}$/` | GenerationId の規則（§4.1）。`parseGenerationId`（M2-03a）が使う。値は仮ではなく、確定 |
| `UUID_V4_PATTERN` | `/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/` | `BookmarkId`・`AnnotationId` の規則（§4.1）。`parseBookmarkId`・`parseAnnotationId`（M2-05a）が使う。値は仮ではなく、確定 |
| `TOKEN_PATTERN` | `/^[0-9a-f]{32}$/` | ファイル選択の識別子（token）の形（§5.3）。乱数 16 バイトの小文字の16進。M2-05a の検証と、M2-05b の発行が、同じものを使う。値は仮ではなく、確定 |
| `FILE_NAME_MAX_LENGTH` | 255 | 保存ダイアログへ渡す、ファイル名の候補の最大の長さ（UTF-16 の単位。macOS の `NAME_MAX` と同じ。§6.4）。値は仮ではなく、確定 |

表の MB・GB は、2進の単位（1 MB＝1,048,576 バイト、1 GB＝1,073,741,824 バイト）。名前の末尾で単位が分かる：`_MS` はミリ秒、`_BYTES` はバイト、`_CHARS` は文字数、`_LENGTH` は UTF-16 の単位の長さ。範囲を持つ定数（`FONT_SCALE_RANGE`・`LINE_HEIGHT_RANGE`・`MARGIN_RANGE`）は、`{ min, max, step }` の形で持つ。`LINE_HEIGHT_RANGE` の刻み 0.1 は、2進の小数で正確に表せないので、値が刻みに合うかの判定には、誤差を許す（設定の検証。M2-05）。

## 14. エッジケース

| 状況 | 振る舞い |
|---|---|
| 目次のない本 | 目次パネルに「目次がありません」。本文は開ける |
| 表紙のない本 | 代替表紙（書名を描いた画面部品）を表示する |
| タイトルのない本 | 元のファイル名（拡張子なし）を書名として使う |
| 本文が画像だけの章 | 表示する。検索は0件。注釈は作れない（選択できる文字がない） |
| 非常に長い1章（単一章で数MB） | 表示する。性能はSP-06で測る |
| 同じ本を2回ドロップ | 2件目は `duplicate` |
| 取り込み中にアプリを終了 | 基本設計§6.4の確定点に従う。次回起動で作業領域を回収 |
| 外部リンクが `mailto:`・`file:`・`javascript:` | 何もしない（OSへ渡さない）。通知も出さない |
| 本文内リンクの先が spine にない | 「リンク先が見つかりません」と通知し、位置を保つ |
| 章の読み込み中に、画面の大きさが変わった | foliate-js が、捕まえられない例外（`TypeError`）を出すことがあるが、読み込みの終わりに描き直されるので、表示は正しい。利用者には何も出さない（SP-00 ⑤） |
| 選択範囲が2つの章にまたがる | 起きない。章は1つずつ別の文書（iframe）で表示し、選択は1つの文書の中に収まる（SP-00 ⑥）。範囲の端が別の文書にあったときは、注釈を作らない |
| 保存中に容量不足 | 入力を保持し、未保存を表示する（基本設計§6.4） |
| 起動時に `schemaVersion` が新しい | 読み書きせず、案内画面を出す（§8.5） |
| OSの外観がダーク・ライトに変わった | 設定が `system` なら、テーマを切り替える |

## 15. 試験のための決まりごと

| 決まり | 内容 |
|---|---|
| 要素の目印 | 試験で操作・確認する要素には `data-testid` を付ける。名前は UI設計書の部品一覧に合わせる |
| 本文の目印 | 合成EPUBの段落には `id="p-<章>-<段落>"` を付け、試験は「画面内にあるか」を `getBoundingClientRect` で判定する |
| 時刻 | `Ports.clock` を差し替えて固定する |
| 乱数 | `Ports.newId` を差し替えて固定する |
| データフォルダ | 実Electronの試験は、試験用ビルド（§7.1）を、`READER_TEST_USER_DATA` に一時フォルダを指定して起動する。起動の補助（`tests/e2e/support/reader-app.ts`）が、起動のたびに新しい一時フォルダを作り、終了のあとで消す（起動に失敗したときは、その場で消す）。指定がないと、試験用ビルドは起動しない |
| ダイアログ | 実Electronの試験では、main の `dialog.showOpenDialog`・`showSaveDialog` を Playwright の `electronApp.evaluate` で置き換え、選択・取消の結果だけを返す。起動の補助が、起動の直後に置き換える（置き換え忘れて、本物のダイアログが開き、試験が止まるのを防ぐ）。結果を積まずに呼ばれたら、本物を開かず、例外にする。呼ばれたときの引数も記録する |
| 外部ブラウザ | 実Electronの試験では `shell.openExternal` を、起動の補助が置き換え、呼ばれたURLと回数を記録する。本物のブラウザは開かない |
| 置き換えが届く書き方 | main のコードは、`dialog.showOpenDialog(…)`・`shell.openExternal(…)` のように、呼ぶ時点で `dialog`・`shell` の持ち物を引く。`const { showOpenDialog } = dialog` のように、取り出して持つと、置き換えが届かない |
| 起動のときの呼び出し | 実Electronの画面は、起動のとき、自分で `library:load` を 1 回呼ぶ（`mountApp` が、蔵書を読み込む。§11.5）。この呼び出しは、IPC の処理の記録（`reader.ipc.calls()`。§7.1）にも入るので、起動の補助が、起動の直後に、その呼び出しが記録に入るのを待ち（記録の中身を見て待つ。固定の時間は待たない）、記録の呼び出しを空にしてから、試験に渡す。試験が見る呼び出しの記録は、試験が起こした呼び出しだけになる（`errors` は空にしない。起動のときの例外は、隠さない）。起動のときに呼ぶ経路が増えたら、補助の `STARTUP_IPC_CHANNELS` に足す（足し忘れると、起動の補助が、記録の食い違いを示して落ちる）。起動のときの呼び出しが「1 回だけ」であることは、UI 試験（テスト計画書§5.33）が確かめる |

## 16. 未確定事項

| 項目 | 確定方法 |
|---|---|
| foliate-js で、表示していない章のテキスト取得と CFI 変換ができるか（§5.4） | SP-04 |
| 本文の無害化が、差し込み口（book の `transformTarget` の `data` イベント。SP-00 ⑦で確認）で、実際に効くか（基本設計§8.1 層2） | SP-05 |
| `style-src 'unsafe-inline'` を外すか（いまは外せない。外すには、foliate-js のパッチ（CSSOM の `adoptedStyleSheets`）と、本のインラインのスタイルの扱いの決定が要る。得られるのはスタイルのインラインの禁止だけ。SP-05 ⑨、§7.2） | M3-06（パッチの費用と一緒に決める） |
| 本文の iframe の `sandbox` から `allow-scripts` を外す（外しても動くことは、SP-05 ⑧で確かめた。foliate-js が `sandbox` を直接書いているので、`patches/foliate-js/` のパッチが要る。§7.2） | M3-06 |
| 本文の無害化（基本設計§8.1 層2）が、`<meta http-equiv="refresh">` を取り除くか（取り除かないと、CSP が入れ替えを止めても、その章が、エラーのページになる。§7.2） | M3-06 |
| 章の読み込み中に画面の大きさの通知が重なると出る foliate-js の例外（SP-00 ⑤）を、許すか、`patches/foliate-js/` で直すか（直すなら、`View.render` が、本文のない文書では何もしない。これとは別の、遅れて動く処理の例外〔本を閉じたあと・本文が無い文書〕は、パッチ 0001 で直した。§3.3） | M3-06 |
| 半角カナと濁点の書記素の扱い（§10.2） | 単体試験 |
| 保護の判定のアルゴリズム値・名前空間（§9.3） | 実装前に仕様で確認 |
| §13 の【Q7】の値 | SP-06（検索以外の分。M3-19） |

## 参考資料

- [R1] foliate-js：https://github.com/johnfactotum/foliate-js
- [R2] Electron セキュリティ：https://www.electronjs.org/docs/latest/tutorial/security
- [R3] Electron protocol：https://www.electronjs.org/docs/latest/api/protocol
- [R4] Electron webUtils（`getPathForFile`）：https://www.electronjs.org/docs/latest/api/web-utils
- [R5] Electron 32 のリリース（`File.path` の削除）：https://www.electronjs.org/blog/electron-32-0
- [R6] Playwright Electron：https://playwright.dev/docs/api/class-electron
- [R7] W3C EPUB 3.3：https://www.w3.org/TR/epub-33/
- [R8] EPUB CFI：https://w3c.github.io/epub-specs/epub33/epubcfi/
