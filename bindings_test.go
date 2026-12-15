package main

import (
	"reflect"
	"testing"
)

// Wails は、Bind に渡した値の公開メソッドをすべて、フロントエンドから呼べる関数として生成する。
// App に公開メソッドを足すと、それだけで画面のコードから呼べる口が増える。
// 雛形に付いていた挨拶のメソッドのような、画面が使わない口を残さないために、一覧を固定する。
func TestAppExposesOnlySnapshotToFrontend(t *testing.T) {
	typ := reflect.TypeOf(NewApp())

	got := make([]string, 0, typ.NumMethod())
	for i := range typ.NumMethod() {
		got = append(got, typ.Method(i).Name)
	}

	want := []string{"Snapshot"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("App の公開メソッドが %v、期待 %v。フロントエンドから呼ばせないメソッドは非公開(小文字の名前)にする。呼ばせると決めたなら、このテストの一覧に足す",
			got, want)
	}
}
