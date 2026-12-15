package main

import (
	"math"
	"math/rand"
	"testing"
)

// 点群の生成器が、位相の 1 周(scatterPhaseSteps 回の Next)と、それを超える回数で保つ性質を確かめる。
//
// scattersource_test.go の地形のテストは 1 回目(位相 0)の点群だけを照合する。位相 0 では
// 「位相を使わない実装」と「位相を 2 倍で使う実装」が正しい実装と同じ値になるので、
// 位相の扱いを誤っても通る。ここでは 1 周のすべての位相で照合する。

// Snapshot を挟んでも、次の Next が返す点群は変わらない。
//
// TestScatterSourceSnapshotDoesNotMutate は Snapshot どうしを比べるので、Snapshot が位相を
// 進めても通る。位相は Snapshot の戻り値に現れないため、同じ種の生成器を 2 つ並べ、
// 片方だけ Snapshot を挟んで、Next の結果を比べる。
func TestScatterSourceSnapshotDoesNotAdvancePhase(t *testing.T) {
	const pointCount = 64
	plain := newScatterSource(pointCount, rand.New(rand.NewSource(7)))
	probed := newScatterSource(pointCount, rand.New(rand.NewSource(7)))

	for frame := range 5 {
		for range 3 {
			probed.Snapshot()
		}
		want := plain.Next().(ScatterCloud)
		got := probed.Next().(ScatterCloud)

		if got.Seq != want.Seq {
			t.Fatalf("フレーム %d: Snapshot を挟んだ生成器の Seq が変わった: got %d want %d", frame, got.Seq, want.Seq)
		}
		for i := range want.Points {
			if got.Points[i] != want.Points[i] {
				t.Fatalf("フレーム %d の点 %d: Snapshot を挟んだ生成器の点が変わった(Snapshot が位相を進めている): got %+v want %+v",
					frame, i, got.Points[i], want.Points[i])
			}
		}
	}
}

// 地形の点は、位相の 1 周のどのフレームでも、そのフレームの位相の高さ場に載り、床と天井の間にある。
func TestScatterSourceTerrainFollowsHeightFieldAtEveryPhase(t *testing.T) {
	s := newTestScatterSource(t, 600)

	for range scatterPhaseSteps {
		cloud := s.Next().(ScatterCloud)
		phase := phaseOfSeq(cloud.Seq)
		for i, p := range cloud.Points {
			if p.S != 0 {
				continue
			}
			h := terrainHeight(s.peaks[:], p.X, p.Z, phase)
			if math.Abs(p.Y-h) > 1e-4 {
				t.Fatalf("フレーム %d の点 %d の高さが、そのフレームの位相の高さ場と食い違う: y=%v h=%v", cloud.Seq, i, p.Y, h)
			}
			if p.Y < terrainFloor || p.Y > terrainTop {
				t.Fatalf("フレーム %d の点 %d の高さが [%v, %v] の外にある: %v", cloud.Seq, i, terrainFloor, terrainTop, p.Y)
			}
		}
	}
}

// 地形の高さは位相で変わる。半周後の点群には、1 回目と高さの異なる地形の点がある。
//
// 上の照合は生成器と同じ terrainHeight で期待値を作るので、terrainHeight が位相を
// 読まなくなっても通る。地形が止まった状態は、このテストで捕まえる。
// 座標の全体が動くことを見るテストは、球が回るだけで通るので、地形の代わりにならない。
func TestScatterSourceTerrainHeightChangesWithPhase(t *testing.T) {
	s := newTestScatterSource(t, 600)
	first := s.Next().(ScatterCloud)

	var half ScatterCloud
	for range scatterPhaseSteps / 2 {
		half = s.Next().(ScatterCloud)
	}

	for i, p := range half.Points {
		if p.S == 0 && p.Y != first.Points[i].Y {
			return
		}
	}
	t.Fatalf("半周後(フレーム %d)の地形の点の高さが、すべて 1 回目と同じである", half.Seq)
}

// 地形の点の色値は、位相の 1 周のどのフレームでも、そのフレームの高さを床〜天井で 0〜1 に直した値に一致する。
//
// 色値を位相 0 の高さから作ると、1 回目の点群では正しい値と区別がつかない。
func TestScatterSourceTerrainColorValueFollowsHeightAtEveryPhase(t *testing.T) {
	s := newTestScatterSource(t, 600)

	for range scatterPhaseSteps {
		cloud := s.Next().(ScatterCloud)
		for i, p := range cloud.Points {
			if p.S != 0 {
				continue
			}
			want := (p.Y - terrainFloor) / (terrainTop - terrainFloor)
			if math.Abs(p.C-want) > 1e-3 {
				t.Fatalf("フレーム %d の点 %d の色値が、そのフレームの高さと食い違う: got %v want %v(y=%v)", cloud.Seq, i, p.C, want, p.Y)
			}
		}
	}
}

// Next を 1000 回連続で呼ぶ間、すべての点の色値が 0.0 以上 1.0 以下、構造の識別子が 0・1・2 に収まる。
//
// TestScatterSourceKeepsCoordinatesInRangeFor1000Frames は座標だけを見る。色値と構造を見る
// TestScatterSourceKeepsPointsInUnitCube は 120 回で止まる。位相の 1 周を過ぎてから範囲を
// 出る色値(周をまたいで溜まる値から色を作った場合など)は、どちらも捕まえない。
func TestScatterSourceKeepsColorValueAndStructureInRangeFor1000Frames(t *testing.T) {
	s := newTestScatterSource(t, 600)

	for frame := range 1000 {
		cloud := s.Next().(ScatterCloud)
		for i, p := range cloud.Points {
			// NaN は大小の比較がつねに false になるので、別に調べる。
			if math.IsNaN(p.C) || p.C < 0.0 || p.C > 1.0 {
				t.Fatalf("フレーム %d の点 %d の色値が 0.0〜1.0 の外にある: %v", frame, i, p.C)
			}
			if p.S > 2 {
				t.Fatalf("フレーム %d の点 %d の構造の識別子が 0・1・2 のどれでもない: %d", frame, i, p.S)
			}
		}
	}
}

// 位相の 1 周の後、点群の全体が 1 回目と同じ値へ戻る。
//
// 生成器が Next をまたいで持つ状態を位相の段数だけに保っていることを確かめる。これが成り立てば、
// 1 周のあいだの幾何の照合が、それ以降のすべてのフレームに及ぶ。周をまたいで溜まる状態
// (中心の漂い、乱歩など)を足すと、点群は少しずつ崩れるが、座標の範囲のテストは
// 切り詰めのために通り続ける。その崩れを、1 周ぶんの完全な一致で捕まえる。
// 位相を浮動小数で積まず段数で持つので、誤差の幅を取らずに比べられる。
func TestScatterSourceRepeatsAfterOnePeriod(t *testing.T) {
	s := newTestScatterSource(t, 600)
	first := s.Next().(ScatterCloud)

	var last ScatterCloud
	for range scatterPhaseSteps {
		last = s.Next().(ScatterCloud)
	}

	if want := first.Seq + scatterPhaseSteps; last.Seq != want {
		t.Fatalf("1 周後の Seq が期待と異なる: got %d want %d", last.Seq, want)
	}
	for i := range first.Points {
		if last.Points[i] != first.Points[i] {
			t.Fatalf("1 周後の点 %d が 1 回目と一致しない(Next をまたいで溜まる状態がある): got %+v want %+v",
				i, last.Points[i], first.Points[i])
		}
	}
}
