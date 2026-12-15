package main

import (
	"math/rand"
	"reflect"
	"testing"
)

// 画面を開き直すたびに Snapshot が呼ばれる。その回数で以後のフレームが変わると、
// 折れ線の続きが「誰かが初期表示を取ったか」に左右される。
//
// Snapshot を続けて呼んで戻り値を比べるだけでは、番号や乱数を内部で進める実装を
// 見逃す(進んだ結果は次の Next にしか現れない)。同じ種の生成器を 2 つ並べ、
// 片方だけ Next の合間に Snapshot を呼んで、返るフレームの列を比べる。
func TestMetricSourceSnapshotBetweenNextsKeepsFrameSequence(t *testing.T) {
	const seed = 11
	plain := newMetricSource(8, rand.New(rand.NewSource(seed)))
	watched := newMetricSource(8, rand.New(rand.NewSource(seed)))

	// 保持数(8)を超えて回し、古い点を捨て始めた後も同じであることまで見る。
	for i := range 20 {
		for range 3 {
			watched.Snapshot()
		}
		want, ok := plain.Next().(MetricFrame)
		if !ok {
			t.Fatalf("%d 回目: Next の戻り値が MetricFrame でない", i+1)
		}
		got, ok := watched.Next().(MetricFrame)
		if !ok {
			t.Fatalf("%d 回目: Next の戻り値が MetricFrame でない", i+1)
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("%d 回目のフレームが、Snapshot を呼んだ側だけ変わった。Snapshot は番号・乱数・系列の値を進めない。\n got: %+v\nwant: %+v", i+1, got, want)
		}
	}

	if got, want := watched.Snapshot(), plain.Snapshot(); !reflect.DeepEqual(got, want) {
		t.Errorf("保持している履歴が、Snapshot を呼んだ側だけ変わった。\n got: %+v\nwant: %+v", got, want)
	}
}
