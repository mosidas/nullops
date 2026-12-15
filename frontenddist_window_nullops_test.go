package main

import (
	"io/fs"
	"strings"
	"testing"
)

// フレーム時間の計測は、配布するアプリのコンソールから window.nullops の関数を呼んで始める。
// ビルドの設定(本番向けの枝刈りや、環境による分岐)でこの口が消えると、計測の手段が
// 配布物から無くなるが、画面には何も出ないので気付けない。アプリに埋め込むページ
// そのものを読んで、口が残っていることを見る。
//
// 読むのは frontend/dist(wails build が書き出したページ)である。ソースを直しただけでは
// 中身が変わらないので、ビルドの後に実行する。
func TestBuiltPageKeepsWindowNullopsFrameStatsFunctions(t *testing.T) {
	const rebuild = "この検査は埋め込み済みのページ(frontend/dist)を読むので、wails build の後に実行する"

	// コンソールから打つ名前。短縮されると呼べなくなるので、文字のまま残っている必要がある。
	wanted := []string{"window.nullops", "enableFrameStats", "disableFrameStats", "frameReport"}
	foundIn := map[string]string{}
	scripts := 0

	err := fs.WalkDir(assets, "frontend/dist", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() || !strings.HasSuffix(path, ".js") {
			return nil
		}
		body, err := fs.ReadFile(assets, path)
		if err != nil {
			return err
		}
		scripts++
		for _, name := range wanted {
			if _, done := foundIn[name]; !done && strings.Contains(string(body), name) {
				foundIn[name] = path
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("埋め込んだページを読めない: %v。%s", err, rebuild)
	}
	if scripts == 0 {
		t.Fatalf("埋め込んだページにスクリプトが 1 個も無い。%s", rebuild)
	}

	for _, name := range wanted {
		if _, ok := foundIn[name]; !ok {
			t.Errorf("埋め込んだページのスクリプト %d 個のどれにも %q が無い。配布するアプリのコンソールから計測を始められない。frontend/src/lib/framestats.ts が window.nullops へ関数を載せる処理を、ビルドの種類で分岐させない。%s", scripts, name, rebuild)
		}
	}
}
