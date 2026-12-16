package main

import (
	"context"
	"testing"
	"time"
)

// logSource と scenario のテストは、小さい容量と固定の保持時間で仕組みを確かめる。
// アプリが実際に使う値は startup が渡すので、startup を通した App で確かめる。

// 保持する行数は、画面を開いた直後のスナップショットでログの枠へ出せる行数を決める。
// ログの枠は新しい側の 300 行を表示するので、保持がそれより少ないと枠が埋まらない。
func TestStartupLogSourceKeepsLatest500Lines(t *testing.T) {
	a, _ := newTestApp()
	a.startup(context.Background())
	// 送出のゴルーチンを止めてから行を作る。動かしたままだと、作った行の数を数えられない。
	stopApp(t, a)

	const want = 500
	var lastSeq uint64
	for range want + 100 {
		lines, ok := a.logs.Next().([]LogLine)
		if !ok || len(lines) != 1 {
			t.Fatalf("Next の戻り値が長さ 1 の []LogLine でない: %#v", lines)
		}
		lastSeq = lines[0].Seq
	}

	got := a.Snapshot().Log
	if len(got) != want {
		t.Fatalf("%d 行を超えて作った後の Snapshot().Log が %d 行、期待 %d 行。startup が newLogSource へ渡す容量を %d にする",
			want, len(got), want, want)
	}
	if got[len(got)-1].Seq != lastSeq {
		t.Errorf("末尾の行の Seq = %d、最後に作った行は %d。保持するのは新しい側の %d 行である", got[len(got)-1].Seq, lastSeq, want)
	}
	if first := got[0].Seq; first != lastSeq-want+1 {
		t.Errorf("先頭の行の Seq = %d、期待 %d。上限を超えたら古い側から捨てる", first, lastSeq-want+1)
	}
}

// フェーズが変わると、ログに流れる道具の名前と語彙が切り替わる。
// 1 つのフェーズを保つ時間の範囲は、その切り替わりの間隔を決める。
func TestStartupScenarioHoldsEachPhaseFor15To45Seconds(t *testing.T) {
	a, _ := newTestApp()
	a.startup(context.Background())
	defer stopApp(t, a)

	// 保持時間は実時間で 15 秒以上あり、フェーズの切り替わりを待って測れない。
	// startup が作った scenario が受け取った範囲を読む(作った後は書き換わらない値である)。
	sc := a.logs.sc
	if sc.minHold != 15*time.Second || sc.maxHold != 45*time.Second {
		t.Errorf("startup が作った scenario の保持時間の範囲が %v〜%v、期待 15s〜45s。startup が newScenario へ渡す下限と上限を直す",
			sc.minHold, sc.maxHold)
	}
}
