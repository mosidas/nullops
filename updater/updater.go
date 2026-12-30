// Package updater は、配布した版のアプリを新しい版へ更新する。
//
// macOS では、アプリに同梱した Sparkle.framework を実行時に読み込む。リンクしないのは、
// 同梱の無い wails dev・go test・Windows・Linux でも同じコードをビルドして動かすため。
package updater
