package main

import (
	"math"
	"testing"
)

// 針の位置は Value、中央の数値は Display から描く。newGaugeReading が Value を
// 落としたり作り変えたりすると、数値は正しいのに針だけが別の位置を指す。
// 範囲とゾーンだけを見る検査は Value が 0 に固定されても通るので、渡した値そのものを見る。
func TestNewGaugeReadingKeepsValueAsGiven(t *testing.T) {
	for _, value := range []float64{0, 0.25, zoneElevatedFrom, zoneCriticalFrom, 1} {
		got, err := newGaugeReading(1, value, "utilization")
		if err != nil {
			t.Fatalf("value=%v で newGaugeReading が失敗した: %v", value, err)
		}
		if got.Value != value {
			t.Errorf("value=%v の Value = %v。針の位置は Value から決めるので、渡した値をそのまま持たせる", value, got.Value)
		}
		// Display は Value の百分率。両者が食い違うと、針と数値が別の使用率を示す。
		if math.Abs(got.Display-got.Value*gaugeDisplayMax) > 1e-9 {
			t.Errorf("value=%v の Display = %v。Value(%v) の百分率と一致しない", value, got.Display, got.Value)
		}
	}
}
