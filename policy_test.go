package main

import (
	"errors"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// policySource は構文木に読んだ Go のファイル 1 個。
type policySource struct {
	path string
	file *ast.File
}

// policySkipDirs は走査しないディレクトリ。
//
// frontend と build は npm と wails の生成物を置く場所で、このリポジトリが書いた
// Go のコードを持たない。node_modules の中の他人の .go を決まりの対象にしないために外す。
var policySkipDirs = map[string]bool{"frontend": true, "build": true}

// loadPolicySources は、モジュールの中のテストでない .go をすべて構文木に読む。
//
// 型検査まで行わず構文だけを読むのは、決まりが import の経路・コメントの有無・
// 引数の並びで判定でき、frontend/dist の埋め込みを解決する必要が無いため。
// テストのファイルを外すのは、決まりがアプリの振る舞いに掛かるもので、
// この検査のようにテストがファイルを読むことまで禁じないため。
func loadPolicySources(t *testing.T) (*token.FileSet, []policySource) {
	t.Helper()

	fset := token.NewFileSet()
	var sources []policySource
	err := filepath.WalkDir(".", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if path != "." && (strings.HasPrefix(d.Name(), ".") || policySkipDirs[d.Name()]) {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		file, err := parser.ParseFile(fset, path, nil, parser.ParseComments)
		if err != nil {
			return err
		}
		sources = append(sources, policySource{path: filepath.ToSlash(path), file: file})
		return nil
	})
	if err != nil {
		t.Fatalf("Go のファイルを読めなかった: %v", err)
	}

	// 走査が空振りすると、どの決まりも違反 0 件で通ってしまう。
	// 根のパッケージと feed の両方を読めたことを、ここで固定する。
	seen := map[string]bool{}
	for _, s := range sources {
		seen[s.path] = true
	}
	for _, want := range []string{"main.go", "feed/runner.go"} {
		if !seen[want] {
			t.Fatalf("走査の対象に %s が入っていない(読めたのは %d 個)", want, len(sources))
		}
	}
	return fset, sources
}

// policyForbiddenImport は、アプリのコードが import してはならないパッケージかを返す。
//
// このアプリは実在のシステム情報を読まず、外部へも通信しない。画面に出す値は
// すべて生成器が作る。ファイル・環境変数・プロセス・ユーザー・ネットワークへ届く
// 標準パッケージを import の段で止めれば、呼び出しを 1 つずつ追わずに済む。
// runtime を入れるのは、CPU の数やメモリの使用量を読めるため(メトリクスの生成器が
// 実測値を混ぜる、いちばん近い経路になる)。Wails の runtime は別の import パスなので掛からない。
func policyForbiddenImport(path string) bool {
	switch path {
	case "net", "os", "os/exec", "os/user", "syscall", "runtime", "io/ioutil":
		return true
	}
	return strings.HasPrefix(path, "net/") || strings.HasPrefix(path, "runtime/")
}

func TestPolicyNoSystemOrNetworkImports(t *testing.T) {
	fset, sources := loadPolicySources(t)

	for _, s := range sources {
		for _, imp := range s.file.Imports {
			path, err := strconv.Unquote(imp.Path.Value)
			if err != nil {
				t.Fatalf("%s の import を読めなかった: %v", s.path, err)
			}
			if policyForbiddenImport(path) {
				t.Errorf("%s が %q を import している。このアプリは実在のシステム情報を読まず、外部へも通信しない。画面に出す値は擬似データの生成器で作る",
					fset.Position(imp.Pos()), path)
			}
		}
	}
}

// policyDocless は、doc コメントの無い公開の識別子を「位置: 名前」の形で集める。
//
// 対象は関数・メソッド・型・定数・変数。括弧でまとめた const・var・type は、
// まとめ全体のコメントがあれば、中の識別子はそれで説明されたものと見なす
// (feed の事前条件違反の error のように、1 つの説明で足りる並びがあるため)。
// 非公開の型の公開メソッド(生成器の EventName など)も対象にする。feed.Source を
// 満たすための契約であり、呼び出し側が読む説明が要る。
func policyDocless(fset *token.FileSet, sources []policySource) []string {
	var found []string
	for _, s := range sources {
		for _, decl := range s.file.Decls {
			switch d := decl.(type) {
			case *ast.FuncDecl:
				if d.Name.IsExported() && d.Doc == nil {
					found = append(found, fset.Position(d.Pos()).String()+": "+d.Name.Name)
				}
			case *ast.GenDecl:
				if d.Tok == token.IMPORT || d.Doc != nil {
					continue
				}
				for _, spec := range d.Specs {
					switch sp := spec.(type) {
					case *ast.TypeSpec:
						if sp.Name.IsExported() && sp.Doc == nil {
							found = append(found, fset.Position(sp.Pos()).String()+": "+sp.Name.Name)
						}
					case *ast.ValueSpec:
						if sp.Doc != nil {
							continue
						}
						for _, name := range sp.Names {
							if name.IsExported() {
								found = append(found, fset.Position(name.Pos()).String()+": "+name.Name)
							}
						}
					}
				}
			}
		}
	}
	return found
}

func TestPolicyExportedIdentifiersHaveDoc(t *testing.T) {
	fset, sources := loadPolicySources(t)

	for _, missing := range policyDocless(fset, sources) {
		t.Errorf("%s に doc コメントが無い。公開の識別子には godoc コメントを書く", missing)
	}
}

// policyContextName は、そのファイルで context パッケージを指す名前を返す。
// import していなければ空文字。別名を付けた import も拾う。
func policyContextName(file *ast.File) string {
	for _, imp := range file.Imports {
		if imp.Path.Value != `"context"` {
			continue
		}
		if imp.Name != nil {
			return imp.Name.Name
		}
		return "context"
	}
	return ""
}

func TestPolicyContextIsFirstParameter(t *testing.T) {
	fset, sources := loadPolicySources(t)

	for _, s := range sources {
		ctxPkg := policyContextName(s.file)
		if ctxPkg == "" {
			continue
		}
		isContext := func(expr ast.Expr) bool {
			sel, ok := expr.(*ast.SelectorExpr)
			if !ok || sel.Sel.Name != "Context" {
				return false
			}
			pkg, ok := sel.X.(*ast.Ident)
			return ok && pkg.Name == ctxPkg
		}

		// 関数の宣言だけでなく型(インターフェースのメソッド・関数型のフィールド・
		// 関数リテラル)も見る。App.newEmitter のように、関数型で受け渡す場所にも
		// 同じ並びを求めるため。
		ast.Inspect(s.file, func(n ast.Node) bool {
			ft, ok := n.(*ast.FuncType)
			if !ok || ft.Params == nil || len(ft.Params.List) == 0 {
				return true
			}
			// 第 1 引数が context.Context なら、2 個目以降にもう 1 つあっても違反にしない。
			// 決まりが求めるのは、キャンセルを伝える引数を先頭で探せることである。
			if isContext(ft.Params.List[0].Type) {
				return true
			}
			for _, field := range ft.Params.List[1:] {
				if isContext(field.Type) {
					t.Errorf("%s: context.Context が第 1 引数に無い。キャンセルを伝える context.Context は第 1 引数に置く",
						fset.Position(field.Pos()))
				}
			}
			return true
		})
	}
}

// devcontainer を置かない決まり。
//
// Wails のビルドには各 OS の WebView のツールチェーン(macOS では Xcode の
// コマンドラインツール)が必要で、コンテナの中にはそれが無い。
func TestPolicyNoDevcontainer(t *testing.T) {
	for _, path := range []string{".devcontainer", ".devcontainer.json"} {
		_, err := os.Lstat(path)
		if err == nil {
			t.Errorf("%s がある。devcontainer は置かない(Wails のビルドに必要な各 OS の WebView のツールチェーンが、コンテナの中には無い)", path)
			continue
		}
		if !errors.Is(err, fs.ErrNotExist) {
			t.Errorf("%s の有無を調べられなかった: %v", path, err)
		}
	}
}

// wails build の生成物をリポジトリに含めない決まり。
//
// frontend/dist と frontend/wailsjs は、wails build がビルドのたびに作り直す。
func TestPolicyGitignoreListsBuildOutputs(t *testing.T) {
	data, err := os.ReadFile(".gitignore")
	if err != nil {
		t.Fatalf(".gitignore を読めなかった: %v", err)
	}

	ignored := map[string]bool{}
	for _, line := range strings.Split(string(data), "\n") {
		// 先頭と末尾の / の有無は同じディレクトリを指すので、そろえてから比べる。
		ignored[strings.Trim(strings.TrimSpace(line), "/")] = true
	}
	for _, want := range []string{"frontend/dist", "frontend/wailsjs"} {
		if !ignored[want] {
			t.Errorf(".gitignore に %s が無い。wails build の生成物はリポジトリに含めない", want)
		}
	}
}
