package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"regexp"
	"strconv"
	"testing"
)

// ウィンドウの地色は、ページが描かれる前の一瞬だけ見える。ページの地色と違うと、
// 起動のたびに色が切り替わって見える。色は Go(main.go)と CSS(globals.css)に
// 別々に書いてあり、片方だけ直しても型検査もビルドも止めないので、ここで突き合わせる。

// windowBackgroundSurfaceToken は、ページの地色を定める CSS のトークン。
const windowBackgroundSurfaceToken = "--color-surface-0"

// windowBackgroundTokenRGB は、globals.css のトークンの色を R・G・B の 3 つの整数で返す。
func windowBackgroundTokenRGB(t *testing.T) [3]int64 {
	t.Helper()

	const path = "frontend/src/app/globals.css"
	css, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%s を読めない: %v", path, err)
	}
	// コメントを先に取り除く。説明のために書いた「名前: 色」の例を、定義と読み違えないため。
	code := regexp.MustCompile(`(?s)/\*.*?\*/`).ReplaceAll(css, nil)
	pattern := regexp.MustCompile(regexp.QuoteMeta(windowBackgroundSurfaceToken) + `\s*:\s*#([0-9a-fA-F]{6})\s*;`)
	found := pattern.FindAllSubmatch(code, -1)
	if len(found) != 1 {
		t.Fatalf("%s に、6 桁の 16 進で書いた %s の定義が %d 個ある(1 個を期待)。トークンの名前か色の書き方を変えたなら、この検査の読み方を合わせる", path, windowBackgroundSurfaceToken, len(found))
	}

	var rgb [3]int64
	for i := range rgb {
		v, err := strconv.ParseInt(string(found[0][1][i*2:i*2+2]), 16, 0)
		if err != nil {
			t.Fatalf("%s の %s を数値に読めない: %v", path, windowBackgroundSurfaceToken, err)
		}
		rgb[i] = v
	}
	return rgb
}

// windowBackgroundOptionRGB は、main.go の BackgroundColour に書いた R・G・B を返す。
//
// 構文木から読むのは、wails.Run を呼ばずに(ウィンドウを開かずに)値を得るため。
func windowBackgroundOptionRGB(t *testing.T) [3]int64 {
	t.Helper()

	file, err := parser.ParseFile(token.NewFileSet(), "main.go", nil, 0)
	if err != nil {
		t.Fatalf("main.go を構文木に読めない: %v", err)
	}

	got := map[string]int64{}
	ast.Inspect(file, func(n ast.Node) bool {
		option, ok := n.(*ast.KeyValueExpr)
		if !ok {
			return true
		}
		key, ok := option.Key.(*ast.Ident)
		if !ok || key.Name != "BackgroundColour" {
			return true
		}
		ast.Inspect(option.Value, func(n ast.Node) bool {
			field, ok := n.(*ast.KeyValueExpr)
			if !ok {
				return true
			}
			name, nameOK := field.Key.(*ast.Ident)
			lit, litOK := field.Value.(*ast.BasicLit)
			if !nameOK || !litOK || lit.Kind != token.INT {
				return true
			}
			v, err := strconv.ParseInt(lit.Value, 0, 0)
			if err != nil {
				t.Fatalf("main.go の BackgroundColour の %s を数値に読めない: %v", name.Name, err)
			}
			got[name.Name] = v
			return true
		})
		return false
	})

	var rgb [3]int64
	for i, channel := range []string{"R", "G", "B"} {
		v, ok := got[channel]
		if !ok {
			t.Fatalf("main.go の BackgroundColour から %s を読めない(読めたのは %v)。整数の直値でない書き方に変えたなら、この検査の読み方を合わせる", channel, got)
		}
		rgb[i] = v
	}
	return rgb
}

func TestWindowBackgroundColourMatchesPageSurfaceToken(t *testing.T) {
	want := windowBackgroundTokenRGB(t)
	got := windowBackgroundOptionRGB(t)

	if got != want {
		t.Errorf("main.go の BackgroundColour が R,G,B = %v で、globals.css の %s は %v。起動の直後に地色が切り替わって見えるので、両方を同じ色にする", got, windowBackgroundSurfaceToken, want)
	}
}
