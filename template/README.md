# project-template

新しいプロジェクトを、同じ作法（AIへの指示、試験の方針、AIどうしの相互レビュー、リリース管理）で始めるためのひな形です。`epub-reader` で作った資料のうち、どのプロジェクトでも使える部分だけを取り出しています。

## 入っているもの

| ファイル | 内容 |
|---|---|
| `CLAUDE.md` | AIへの指示の骨組み。`<<...>>` を埋めて使う |
| `AGENTS.md` | Codex など向けの入口。本文は `CLAUDE.md` に1つだけ置く |
| `docs/tdd-workflow.md` | TDD の進め方（T.Wada 流：テストリスト、Red → Green → Refactor、仮実装・三角測量・明白な実装） |
| `docs/code-comments.md` | コードコメントの書き方（T.Wada 流：コメントには「あえてやらなかったこと」。ラベルは付けない） |
| `docs/test-policy.md` | 試験の方針（手動テストなし、画像比較、追跡、不安定な試験） |
| `docs/codex-harness.md` | Claude Code と Codex の相互レビューの原則と流れ |
| `docs/release-management.md` | 版、タグ、変更履歴、リリースの手順 |
| `CHANGELOG.md`、`package.json` | 変更履歴の雛形、版の元 |
| `.github/pull_request_template.md` | PRテンプレート |
| `.github/workflows/check-version.yml` | 版の一致を検査するCI |
| `scripts/check-version.ts`（と試験） | `package.json`・`CHANGELOG.md`・タグの版を比べる。依存なし |
| `rulesets/`、`scripts/apply-rulesets.sh` | `main` とタグ `v*` の保護の設定 |
| `.gitignore` | 生成物・秘密情報を除外 |
| `user/CLAUDE.md` | ユーザー全体のルールの案。`~/.claude/CLAUDE.md` に置く |

入れていないもの（プロジェクトごとに作る）：要件定義書、設計書、受け入れ基準、実装計画、試験データ、技術選定。

## 使い方

### A. このフォルダから新しいリポジトリを作る（今すぐできる）

```bash
cp -R template/ ../my-new-project      # 隠しファイル（.github など）も含めてコピーされる
cd ../my-new-project
git init -b main && git add -A && git commit -m "chore: プロジェクトのひな形を追加"
gh repo create my-new-project --private --source=. --push
```

### B. テンプレートリポジトリにする（推奨）

1. 上の手順で、`project-template`（名前は仮）というリポジトリを作る。**非公開**を勧める（設計の考え方が入るため）。
2. GitHub の設定画面で「Template repository」にチェックを入れる。
3. 以後は `gh repo create 名前 --template 所有者/project-template --private --clone` で作る。

### 作ったあとにやること

1. `grep -rn '<<' .` で、埋める場所を探す。`CLAUDE.md` から埋める。
2. `package.json` の `name` を直す。
3. 保護の設定を取り込む（テンプレートからは、ファイルしかコピーされない）：

   ```bash
   scripts/apply-rulesets.sh 所有者/名前            # 何をするかの表示だけ
   scripts/apply-rulesets.sh 所有者/名前 --apply    # 実際に作成（管理者権限が必要）
   ```

   `main` の保護は、必須チェック `check-version` を指定している。CIのジョブを増やしたら、`rulesets/main-protection.json` に足す。
4. 試験が動くようになったら、`docs/test-policy.md` の §2 と、`CLAUDE.md` のコマンド表を埋める。

### ユーザー全体のルール

`user/CLAUDE.md` を読んで、自分向けに直してから、`~/.claude/CLAUDE.md` に置く。

```bash
mkdir -p ~/.claude && cp user/CLAUDE.md ~/.claude/CLAUDE.md
```

すでにある場合は、上書きせずに中身を見比べて統合する。

## 状態（確認済み・未確認）

| 項目 | 状態 |
|---|---|
| `scripts/check-version.ts` と試験（6件） | Node.js 22.23 で実行して合格を確認 |
| `scripts/apply-rulesets.sh` の既定（表示のみ）、JSON の構文 | 確認済み |
| `scripts/apply-rulesets.sh --apply`、ルールセットの項目名 | **未確認**（実際のリポジトリに対して実行していない）。最初は、練習用の非公開リポジトリで試す |
| `.github/workflows/check-version.yml` | **未確認**（GitHub Actions で実行していない） |
| `docs/codex-harness.md` の Codex コマンド | **未確認**（元の資料と同じく、使う前に確かめる） |

## 次の段階

このひな形を1回使って、使いづらい点を直してから、立ち上げ用のスキル（`/kickoff`：要件の聞き取りから、要件、設計、試験計画、実装計画までを作る流れ）にする。
