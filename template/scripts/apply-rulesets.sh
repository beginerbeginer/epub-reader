#!/usr/bin/env bash
# GitHub のルールセット（main の保護、v* タグの保護）を、リポジトリに取り込む。
# テンプレートからコピーされるのはファイルだけなので、保護の設定は、この手順で別に行う。
#
# 使い方：
#   scripts/apply-rulesets.sh 所有者/リポジトリ            # 何をするかを表示するだけ（既定）
#   scripts/apply-rulesets.sh 所有者/リポジトリ --apply    # 実際に作成する
#
# 前提：gh CLI にログイン済みで、そのリポジトリの管理者権限があること。
# 同じ名前のルールセットが既にあれば、作らずに止まる（上書きしない）。
set -euo pipefail

repo="${1:-}"
mode="${2:-}"
if [[ -z "$repo" || "$repo" != */* ]]; then
  echo "使い方: $0 所有者/リポジトリ [--apply]" >&2
  exit 2
fi
if [[ -n "$mode" && "$mode" != "--apply" ]]; then
  echo "不明な引数です: $mode" >&2
  exit 2
fi

dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/../rulesets" && pwd)"

for file in "$dir"/*.json; do
  name="$(basename "$file" .json)"
  if [[ "$mode" != "--apply" ]]; then
    echo "[dry-run] $repo にルールセット '$name' を作成します（$file）"
    continue
  fi
  existing="$(gh api "repos/$repo/rulesets" --jq ".[] | select(.name == \"$(jq -r .name "$file")\") | .id")"
  if [[ -n "$existing" ]]; then
    echo "同じ名前のルールセットが既にあります（id=$existing）。上書きしません: $name" >&2
    exit 1
  fi
  gh api --method POST "repos/$repo/rulesets" --input "$file" --jq '"作成しました: \(.name) (id=\(.id))"'
done

if [[ "$mode" != "--apply" ]]; then
  echo "実際に作成するには --apply を付けてください。"
fi
