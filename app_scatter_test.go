package main

import (
	"context"
	"testing"
)

// startup が組み立てた点群の生成器が、画面へ供給する点数で動くことを確かめる。
//
// TestSnapshotAfterStartupHasScatterPoints は生成器を自分で作って差し替えるので、
// startup が生成器へ渡す点数を見ていない。

// startupScatterPointCount は、startup の後に Snapshot が返す点群の点数を返す。
func startupScatterPointCount(t *testing.T) int {
	t.Helper()

	a, _ := newTestApp()
	a.startup(context.Background())
	defer stopApp(t, a)

	// 駆動が最初の点群を作るのは送出間隔(1 秒)の後なので、待たずにここで 1 フレーム作る。
	// Next は生成器の mutex で守られており、駆動と並行に呼んでよい。
	a.scatter.Next()
	return len(a.Snapshot().Scatter.Points)
}

// startup の後の Snapshot は、scatterPointCount 個の点を持つ。
func TestStartupScatterSourceUsesScatterPointCount(t *testing.T) {
	if got := startupScatterPointCount(t); got != scatterPointCount {
		t.Fatalf("startup の後の点数が scatterPointCount と異なる(startup が別の点数で生成器を作っている): got %d want %d",
			got, scatterPointCount)
	}
}

// startup の後に画面へ届く点数は、2000 以上 8192 以下である。
//
// 下限は点群が面として見える密度、上限は全パネルを同時に動かしたときの描画の負荷から決めた。
// TestScatterPointCountWithinBudget は点数を下限・上限の定数と比べるので、定数を一緒に
// 動かすと通る。ここでは実際に届く点数を、数値と比べる。範囲を変えるときは、描画の
// フレーム時間を測り直してから、この数値を直す。
func TestStartupScatterPointCountWithinRenderBudget(t *testing.T) {
	const (
		minPoints = 2000
		maxPoints = 8192
	)
	if got := startupScatterPointCount(t); got < minPoints || got > maxPoints {
		t.Fatalf("startup の後の点数が %d〜%d の外にある: %d", minPoints, maxPoints, got)
	}
}
