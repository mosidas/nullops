package main

import (
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// feed パッケージは Wails を import しない決まり。
//
// feed は、生成器を各自の間隔で回して 1 フレームずつ送り出す駆動の仕組みで、送り先は
// Emitter のインターフェースで受け取る。Wails の実行時は、ウィンドウを開いたアプリの中でしか
// 動かない。feed が Wails を直に import すると、GUI を起動せずに feed を動かすテストが
// 書けなくなる。テストのファイルも対象にする。テストが import しても、同じことが起きる。
func TestFeedPackageDoesNotImportWails(t *testing.T) {
	fset := token.NewFileSet()
	seen := map[string]bool{}

	err := filepath.WalkDir("feed", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() || !strings.HasSuffix(path, ".go") {
			return nil
		}
		// import の宣言より後ろは読まない。決まりは import の経路だけで判定できる。
		file, err := parser.ParseFile(fset, path, nil, parser.ImportsOnly)
		if err != nil {
			return err
		}
		seen[filepath.ToSlash(path)] = true

		for _, imp := range file.Imports {
			imported, err := strconv.Unquote(imp.Path.Value)
			if err != nil {
				return err
			}
			if imported == "github.com/wailsapp/wails" || strings.HasPrefix(imported, "github.com/wailsapp/wails/") {
				t.Errorf("%s が %q を import している。feed は Wails に依存しない(GUI を起動せずに動かしてテストするため)。フロントエンドへの送信は feed.Emitter 越しに行い、Wails を呼ぶ実装はルートのパッケージ(emitter.go の wailsEmitter)に置く",
					fset.Position(imp.Pos()), imported)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("feed の下の Go のファイルを読めなかった: %v", err)
	}

	// 走査が空振りすると、違反が 0 件のまま通ってしまう。
	for _, want := range []string{"feed/feed.go", "feed/runner.go", "feed/runner_test.go"} {
		if !seen[want] {
			t.Fatalf("走査の対象に %s が入っていない(読めたのは %d 個)。ファイルの名前を変えたなら、この一覧を直す", want, len(seen))
		}
	}
}
