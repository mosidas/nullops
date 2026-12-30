#!/bin/sh
# 検証のコマンドを決まった順に通す。最初に失敗した段で止まり、その段の名前を出す。
#
# 順を固定するのは、main.go が frontend/dist を go:embed するため。wails build より前に
# go vet と go test を実行すると、埋め込む先が無くて失敗する。
set -eu
cd "$(dirname "$0")/.."

# 第 1 引数のディレクトリで残りの引数のコマンドを実行する。
# サブシェルで実行するのは、段の中の cd を次の段へ持ち越さないため。
stage() {
  dir=$1
  shift
  echo "check.sh: [$dir] $*"
  if ! (cd "$dir" && "$@"); then
    echo "check.sh: 「$*」の段で失敗した" >&2
    exit 1
  fi
}

# 時間の掛かる npm ci と wails build を始める前に、道具が無いことを知らせる。
if ! command -v wails >/dev/null 2>&1; then
  cat >&2 <<'EOF'
check.sh: wails が PATH に無い。go.mod と同じ版を、次のコマンドで入れる。
  go install github.com/wailsapp/wails/v2/cmd/wails@"$(go list -m -f '{{.Version}}' github.com/wailsapp/wails/v2)"
入れた先("$(go env GOPATH)/bin")を PATH に入れてから、もう一度実行する。
EOF
  exit 1
fi

# npm ci は node_modules を消して入れ直すので、すでにあるときは省く。
# 手元で繰り返し実行するときに、毎回の入れ直しを待たないため。
if [ ! -d frontend/node_modules ]; then
  stage frontend npm ci
fi

# macOS では、配布と同じ .app(Sparkle の同梱と署名を含む)を作れることまで確かめる。
if [ "$(uname)" = Darwin ]; then
  stage . scripts/bundle.sh
else
  stage . wails build
fi
stage . go vet ./...
# -race を付けるのは、生成器の Next と Snapshot を並行に呼ぶテストが、
# 競合の検出器が有効なときだけデータ競合を見つけるため。
stage . go test -race ./...
stage frontend npm test
stage frontend npm run lint

echo "check.sh: すべての段が通った"
