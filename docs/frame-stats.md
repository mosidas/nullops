# フレーム時間の計測

5 パネル(`commit`・`depgraph`・`gauge`・`scatter`・`timeseries`)のフレーム時間(n・mean・p95・max)を、配布ビルドで計測する手順である。描画の負荷を変える変更をした開発者が、変更の前後で行う。

## 前提

- macOS で行う。Web インスペクタを開くキーが macOS のものである。
- Go・Node.js・Wails CLI がインストール済みである(nullops の README の [ソースからビルドする](../README.md#ソースからビルドする) の 1.)。
- 計測は配布ビルドで行う。`wails build` だけで作ったアプリはコンソールを開けないため、`-devtools` を付けてビルドする。

## 計測する

1. `wails build -devtools` を実行する。`build/bin` にアプリができる。
2. できたアプリを開く。ダッシュボードが表示される。
3. ⌘⇧F12 を押す。Web インスペクタが開く。
4. コンソールで `window.nullops.enableFrameStats()` を実行する。5 秒ごとに、5 パネルの n・mean・p95・max が出力される。
