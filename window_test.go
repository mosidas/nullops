package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// windowOptionValues は、main.go が Wails へ渡すウィンドウの設定のうち、整数で書かれた項目を返す。
//
// ウィンドウを開いて測る手段がテストには無いので、wails.Run へ渡す options.App の
// 構文木から値を読む。値は整数のリテラルか、整数のリテラルで定義した定数を受け付ける。
// 定数へ名前を付けるだけの書き換えで、このテストを落とさないため。
func windowOptionValues(t *testing.T) map[string]int {
	t.Helper()

	paths, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatalf("Go のファイルを列挙できなかった: %v", err)
	}

	fset := token.NewFileSet()
	consts := map[string]int{}
	var mainFile *ast.File
	for _, path := range paths {
		if strings.HasSuffix(path, "_test.go") {
			continue
		}
		file, err := parser.ParseFile(fset, path, nil, 0)
		if err != nil {
			t.Fatalf("%s を読めなかった: %v", path, err)
		}
		if path == "main.go" {
			mainFile = file
		}
		for _, decl := range file.Decls {
			gen, ok := decl.(*ast.GenDecl)
			if !ok || gen.Tok != token.CONST {
				continue
			}
			for _, item := range gen.Specs {
				vs, ok := item.(*ast.ValueSpec)
				if !ok {
					continue
				}
				for i, name := range vs.Names {
					if i >= len(vs.Values) {
						continue
					}
					if n, ok := windowIntLiteral(vs.Values[i]); ok {
						consts[name.Name] = n
					}
				}
			}
		}
	}
	if mainFile == nil {
		t.Fatal("main.go が無い。ウィンドウの設定を wails.Run へ渡す場所を移したなら、このテストの読む先を直す")
	}

	values := map[string]int{}
	found := false
	ast.Inspect(mainFile, func(n ast.Node) bool {
		lit, ok := n.(*ast.CompositeLit)
		if !ok {
			return true
		}
		sel, ok := lit.Type.(*ast.SelectorExpr)
		if !ok || sel.Sel.Name != "App" {
			return true
		}
		if pkg, ok := sel.X.(*ast.Ident); !ok || pkg.Name != "options" {
			return true
		}
		found = true
		for _, el := range lit.Elts {
			kv, ok := el.(*ast.KeyValueExpr)
			if !ok {
				continue
			}
			key, ok := kv.Key.(*ast.Ident)
			if !ok {
				continue
			}
			if n, ok := windowIntLiteral(kv.Value); ok {
				values[key.Name] = n
			} else if ident, ok := kv.Value.(*ast.Ident); ok {
				if n, ok := consts[ident.Name]; ok {
					values[key.Name] = n
				}
			}
		}
		return false
	})
	if !found {
		t.Fatal("main.go に options.App の構造体リテラルが無い。ウィンドウの設定を wails.Run へ渡す書き方を変えたなら、このテストの読み方を直す")
	}
	return values
}

// windowIntLiteral は、式が整数のリテラルならその値を返す。
func windowIntLiteral(expr ast.Expr) (int, bool) {
	lit, ok := expr.(*ast.BasicLit)
	if !ok || lit.Kind != token.INT {
		return 0, false
	}
	n, err := strconv.Atoi(lit.Value)
	if err != nil {
		return 0, false
	}
	return n, true
}

// 起動時の大きさと下限は、6 枠の格子の比と、ログの本文の列に残る幅をこの数値で見積もって決めた。
// どちらかを変えると、縦長のログの枠で本文が読めない幅まで縮むことがある。
func TestWindowOpensAt1440x900AndStopsShrinkingAt1100x720(t *testing.T) {
	got := windowOptionValues(t)

	tests := []struct {
		field string
		want  int
		role  string
	}{
		{field: "Width", want: 1440, role: "起動時の幅"},
		{field: "Height", want: 900, role: "起動時の高さ"},
		{field: "MinWidth", want: 1100, role: "縮められる幅の下限"},
		{field: "MinHeight", want: 720, role: "縮められる高さの下限"},
	}
	for _, tt := range tests {
		value, ok := got[tt.field]
		if !ok {
			t.Errorf("main.go の options.App に %s(%s)が整数で書かれていない。%s: %d を、整数のリテラルか整数の定数で書く",
				tt.field, tt.role, tt.field, tt.want)
			continue
		}
		if value != tt.want {
			t.Errorf("main.go の options.App の %s(%s)が %d。%d に戻す。大きさを変えると決めたなら、下限の大きさで 6 枠が読めることを画面で確かめてから、このテストの値を直す",
				tt.field, tt.role, value, tt.want)
		}
	}
}
