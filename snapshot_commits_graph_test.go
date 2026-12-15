package main

import (
	"context"
	"reflect"
	"testing"
)

// コミット履歴と依存グラフについて、App.Snapshot が起動の直後に返す形と、
// 呼び出しが生成器の状態を変えないことを確かめる。
// app_test.go の同じ題のテストより厳しい条件で調べるものを、ここに分けて置く。

// Next を 1 度も呼んでいない commitSource の Snapshot は、nil でなく長さ 0 のスライスを返す。
//
// コミットの最初の送出は起動の 1500 ミリ秒後で、それまでに画面が初期表示を取りに来る。
// nil を返すと JSON で null になり、配列を前提に併合するフロントエンドが例外を出す。
func TestCommitSourceSnapshotBeforeNextIsEmptyNotNil(t *testing.T) {
	s := newTestCommitSource(t, 8)

	got := s.Snapshot()
	if got == nil {
		t.Fatal("Next を呼ぶ前の Snapshot が nil。長さ 0 のスライスでなければならない")
	}
	if len(got) != 0 {
		t.Fatalf("Next を呼ぶ前の Snapshot の件数 = %d, 期待 0", len(got))
	}
}

// startup の直後(どの生成器も最初の送出をする前)の Snapshot は、コミットにも
// グラフにも nil を含まない。
//
// app_test.go のテストは、生成器が無い状態か、コミットを何件か作った後の状態で
// Snapshot を呼ぶ。「生成器は在るが、コミットがまだ 0 件」という起動の直後の状態は、
// App.Snapshot がスライスを写し直す作り(append など)に変わると nil になり、そこでしか現れない。
func TestAppSnapshotRightAfterStartupHasNoNilCommitsOrGraph(t *testing.T) {
	a, _ := newTestApp()
	a.startup(context.Background())
	defer stopApp(t, a)

	got := a.Snapshot()
	if got.Commits == nil {
		t.Error("startup の直後の Snapshot().Commits が nil。空配列でなければならない")
	}
	if got.Graph.Nodes == nil || got.Graph.Edges == nil {
		t.Error("startup の直後の Snapshot().Graph の Nodes / Edges が nil。空配列でなければならない")
	}
}

// Snapshot を繰り返し呼んでも、保持しているコミットとグラフの中身が変わらず、
// 生成器の内部の通し番号も進まない。
//
// 戻り値どうしを比べるだけでは、内部の通し番号だけが進む変更を見逃す。通し番号は
// 次の Next の戻り値にしか現れないので、Snapshot の後に Next を 1 回呼んで確かめる。
func TestAppSnapshotKeepsCommitsAndGraphState(t *testing.T) {
	const generated = 3

	a, _ := newTestApp()
	a.commits = newTestCommitSource(t, 8)
	a.graph = newTestGraphSource(t)
	for range generated {
		a.commits.Next()
		a.graph.Next()
	}

	before := a.Snapshot()
	for range 5 {
		a.Snapshot()
	}
	after := a.Snapshot()

	if !reflect.DeepEqual(before.Commits, after.Commits) {
		t.Errorf("Snapshot が保持しているコミットを変えた:\n前 %+v\n後 %+v", before.Commits, after.Commits)
	}
	if !reflect.DeepEqual(before.Graph, after.Graph) {
		t.Errorf("Snapshot がグラフを変えた:\n前 %+v\n後 %+v", before.Graph, after.Graph)
	}

	if got, want := nextCommit(t, a.commits).Seq, uint64(generated+1); got != want {
		t.Errorf("Snapshot の後の最初のコミットの Seq = %d, 期待 %d(Snapshot が通し番号を進めている)", got, want)
	}
	if got, want := nextGraph(t, a.graph).Seq, uint64(generated+1); got != want {
		t.Errorf("Snapshot の後の最初のグラフの Seq = %d, 期待 %d(Snapshot が通し番号を進めている)", got, want)
	}
}
