// swift-tools-version: 6.0
// アプリに同梱する Sparkle の版を決める。scripts/bundle.sh がここから取得し、Dependabot がここを更新する。
import PackageDescription

let package = Package(
  name: "sparkle-framework",
  dependencies: [
    .package(url: "https://github.com/sparkle-project/Sparkle", from: "2.11.2")
  ]
)
