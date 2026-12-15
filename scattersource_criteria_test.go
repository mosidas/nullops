package main

import (
	"math"
	"testing"
)

// 点群の生成器が、点の作り方を変えても保つ性質を確かめる。
// scattersource_test.go の同じ題のテストより厳しい条件で調べるものを、ここに分けて置く。

// Next を 1000 回連続で呼ぶ間、すべての点の座標が -1.0 以上 1.0 以下に収まる。
//
// TestScatterSourceKeepsPointsInUnitCube は、位相が 120 回で 1 周して同じ幾何へ戻ることを
// 前提に 120 回で止める。こちらは実装の周期を前提にせず 1000 回まで回す。生成器が周期を
// またいで溜まる状態(乱歩による漂いなど)を持つようになったとき、120 回を過ぎてから
// 範囲を出る点を捕まえるためである。
func TestScatterSourceKeepsCoordinatesInRangeFor1000Frames(t *testing.T) {
	// 画面へ送る点をすべて調べるため、点数は既定の scatterPointCount にする。
	s := newTestScatterSource(t, scatterPointCount)

	for frame := range 1000 {
		cloud := s.Next().(ScatterCloud)
		for i, p := range cloud.Points {
			for axis, v := range [3]float64{p.X, p.Y, p.Z} {
				// NaN は大小の比較がつねに false になるので、別に調べる。
				if math.IsNaN(v) || v < -1.0 || v > 1.0 {
					t.Fatalf("フレーム %d の点 %d の %c が -1.0〜1.0 の外にある: %v", frame, i, "XYZ"[axis], v)
				}
			}
		}
	}
}

// Next は、直前のフレームと少なくとも 1 点の座標が異なる点群を返す。
//
// TestScatterSourcePointsMoveEachFrame は点の全体(C を含む)を比べるので、色値だけが
// 変わる点群でも通る。こちらは X・Y・Z だけを比べ、形が止まって色だけが流れる状態を落とす。
func TestScatterSourceCoordinatesMoveEachFrame(t *testing.T) {
	s := newTestScatterSource(t, 64)
	prev := s.Next().(ScatterCloud)

	// 位相の 1 周に 1 回を足し、周の終わりから始まりへ戻る継ぎ目の組まで比べる。
	for frame := range scatterPhaseSteps + 1 {
		cur := s.Next().(ScatterCloud)
		moved := false
		for i := range cur.Points {
			p, q := cur.Points[i], prev.Points[i]
			if p.X != q.X || p.Y != q.Y || p.Z != q.Z {
				moved = true
				break
			}
		}
		if !moved {
			t.Fatalf("フレーム %d でどの点の座標も変わらなかった", frame)
		}
		prev = cur
	}
}
