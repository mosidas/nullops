#!/bin/sh
# ユニバーサルビルドの build/bin/nullops.app を作り、Sparkle とバージョンを入れて scripts/sign.sh で署名する。
# 第 1 引数でバージョン(`v1.2.3` か `1.2.3`)を受け取る。省略時は 0.0.0。
set -eu
cd "$(dirname "$0")/.."

version=${1:-0.0.0}
version=${version#v}
echo "bundle.sh: version=$version"

wails build -clean -platform darwin/universal
app=build/bin/nullops.app

# ditto は framework の中のシンボリックリンクを保つ。XPCServices はサンドボックスのアプリだけが使うので外す。
swift package --package-path build/darwin/sparkle-framework resolve
sparkle=build/darwin/sparkle-framework/.build/artifacts/sparkle/Sparkle
mkdir -p "$app/Contents/Frameworks"
ditto "$sparkle/Sparkle.xcframework/macos-arm64_x86_64/Sparkle.framework" "$app/Contents/Frameworks/Sparkle.framework"
rm -rf "$app/Contents/Frameworks/Sparkle.framework/XPCServices" "$app/Contents/Frameworks/Sparkle.framework/Versions/B/XPCServices"
# Sparkle(MIT)の著作権表示を配布物に入れる。
cp "$sparkle/LICENSE" "$app/Contents/Resources/Sparkle-LICENSE"

# wails build にバージョンを渡すフラグが無いため Info.plist を直接書く。
plutil -replace CFBundleShortVersionString -string "$version" "$app/Contents/Info.plist"
plutil -replace CFBundleVersion -string "$version" "$app/Contents/Info.plist"

# Info.plist の書き換えで wails build の署名が無効になるため最後に署名し直す。
scripts/sign.sh "$app"
