package main

import (
	"fmt"
	"html"
	"io/fs"
	"reflect"
	"regexp"
	"strings"
	"testing"
)

// このファイルのテストは、アプリに埋め込むビルド済みのページ(frontend/dist)を読む。
//
// 格子の配置や題名は、コンポーネントを描画した結果として決まる。node のテストは .tsx を
// 読み込めないので、wails build が書き出した HTML と CSS を、アプリが実際に配る形のまま調べる。
// 調べるのは最後にビルドした生成物である。frontend/src を変えた後に wails build を省くと、
// 変える前のページを調べることになる。

// builtPageHint は、失敗の原因がビルドの古さかもしれないことを伝える文。
const builtPageHint = "このテストは埋め込んだ frontend/dist(wails build の生成物)を読む。frontend/src を変えた後は、wails build の後に go test を実行する"

// builtPageHTML は、ビルド済みのページの HTML を返す。
func builtPageHTML(t *testing.T) string {
	t.Helper()

	data, err := assets.ReadFile("frontend/dist/index.html")
	if err != nil {
		t.Fatalf("frontend/dist/index.html を読めなかった: %v。%s", err, builtPageHint)
	}
	return string(data)
}

// builtPageCSS は、ビルド済みのスタイルシートをすべてつないで返す。
// ファイル名はビルドのたびに変わるハッシュを含むので、拡張子で探す。
func builtPageCSS(t *testing.T) string {
	t.Helper()

	var css strings.Builder
	err := fs.WalkDir(assets, "frontend/dist", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() || !strings.HasSuffix(path, ".css") {
			return nil
		}
		data, err := assets.ReadFile(path)
		if err != nil {
			return err
		}
		css.Write(data)
		css.WriteString("\n")
		return nil
	})
	if err != nil {
		t.Fatalf("frontend/dist のスタイルシートを読めなかった: %v。%s", err, builtPageHint)
	}
	if css.Len() == 0 {
		t.Fatalf("frontend/dist に .css が 1 個も無い。%s", builtPageHint)
	}
	return css.String()
}

var (
	builtPageGridTagPattern    = regexp.MustCompile(`<[a-z]+[^>]*grid-template-areas[^>]*>`)
	builtPageStylePattern      = regexp.MustCompile(`style="([^"]*)"`)
	builtPageClassPattern      = regexp.MustCompile(`class="([^"]*)"`)
	builtPageAreaRowPattern    = regexp.MustCompile(`"([^"]*)"`)
	builtPageSectionTagPattern = regexp.MustCompile(`<section[^>]*>`)
	builtPageGridAreaPattern   = regexp.MustCompile(`grid-area:\s*([a-z][a-z0-9-]*)`)
)

// builtPageGridTag は、格子の入れ物(grid-template-areas を持つ要素)の開始タグを返す。
func builtPageGridTag(t *testing.T, page string) string {
	t.Helper()

	tags := builtPageGridTagPattern.FindAllString(page, -1)
	if len(tags) != 1 {
		t.Fatalf("grid-template-areas を持つ要素が %d 個、期待 1 個。6 枠は 1 個の格子に名前付きの領域で配置する。%s",
			len(tags), builtPageHint)
	}
	return tags[0]
}

// builtPageArea は、格子の上で 1 つの名前が占める範囲。列と行は 1 始まり。
type builtPageArea struct {
	col, cols int
	row, rows int
	cells     int
}

// builtPageGrid は、格子の列数・行数と、名前ごとの範囲を返す。
func builtPageGrid(t *testing.T, page string) (columns, rows int, areas map[string]builtPageArea) {
	t.Helper()

	style := builtPageStylePattern.FindStringSubmatch(builtPageGridTag(t, page))
	if style == nil {
		t.Fatalf("格子の入れ物に style 属性が無い。%s", builtPageHint)
	}
	decl := html.UnescapeString(style[1])
	start := strings.Index(decl, "grid-template-areas")
	if start < 0 {
		t.Fatalf("格子の領域の宣言(grid-template-areas)が style 属性に無い。宣言の書き方を変えたなら、このテストの読み方を直す。%s", builtPageHint)
	}
	decl = decl[start+len("grid-template-areas"):]
	decl = strings.TrimPrefix(strings.TrimSpace(decl), ":")
	if end := strings.Index(decl, ";"); end >= 0 {
		decl = decl[:end]
	}

	lines := builtPageAreaRowPattern.FindAllStringSubmatch(decl, -1)
	if len(lines) == 0 {
		t.Fatalf("grid-template-areas に行が 1 つも無い: %q。%s", decl, builtPageHint)
	}

	type bounds struct{ minCol, maxCol, minRow, maxRow, cells int }
	seen := map[string]*bounds{}
	for r, line := range lines {
		names := strings.Fields(line[1])
		if r == 0 {
			columns = len(names)
		} else if len(names) != columns {
			t.Fatalf("grid-template-areas の %d 行目が %d 列、1 行目は %d 列。どの行も同じ列数にする。%s",
				r+1, len(names), columns, builtPageHint)
		}
		for c, name := range names {
			b := seen[name]
			if b == nil {
				b = &bounds{minCol: c + 1, maxCol: c + 1, minRow: r + 1, maxRow: r + 1}
				seen[name] = b
			}
			b.minCol = min(b.minCol, c+1)
			b.maxCol = max(b.maxCol, c+1)
			b.maxRow = max(b.maxRow, r+1)
			b.cells++
		}
	}

	areas = map[string]builtPageArea{}
	for name, b := range seen {
		area := builtPageArea{
			col: b.minCol, cols: b.maxCol - b.minCol + 1,
			row: b.minRow, rows: b.maxRow - b.minRow + 1,
			cells: b.cells,
		}
		// 名前付きの領域は矩形でなければ、ブラウザが宣言ごと無効にする。
		if area.cells != area.cols*area.rows {
			t.Fatalf("領域 %s が矩形でない(%d セル、外接する矩形は %d 列 × %d 行)。%s",
				name, area.cells, area.cols, area.rows, builtPageHint)
		}
		areas[name] = area
	}
	return columns, len(lines), areas
}

// builtPagePanelAreas は、枠(section)が占める領域の名前を、ページに現れる順に返す。
func builtPagePanelAreas(t *testing.T, page string) []string {
	t.Helper()

	var names []string
	for _, tag := range builtPageSectionTagPattern.FindAllString(page, -1) {
		m := builtPageGridAreaPattern.FindStringSubmatch(html.UnescapeString(tag))
		if m == nil {
			t.Fatalf("領域の指定(grid-area)を持たない枠がある: %s。%s", tag, builtPageHint)
		}
		names = append(names, m[1])
	}
	if len(names) == 0 {
		t.Fatalf("ページに枠(section)が 1 個も無い。%s", builtPageHint)
	}
	return names
}

func TestBuiltPageTitleIsNullops(t *testing.T) {
	page := builtPageHTML(t)

	m := regexp.MustCompile(`<title>([^<]*)</title>`).FindStringSubmatch(page)
	if m == nil {
		t.Fatalf("ページに title が無い。frontend/src/app/layout.tsx の metadata.title を nullops にする。%s", builtPageHint)
	}
	if got := html.UnescapeString(m[1]); got != "nullops" {
		t.Errorf("ページの title が %q、期待 %q。frontend/src/app/layout.tsx の metadata.title を直す。%s", got, "nullops", builtPageHint)
	}
}

func TestBuiltPageDescriptionIsNotTheScaffoldDefault(t *testing.T) {
	page := builtPageHTML(t)

	m := regexp.MustCompile(`<meta name="description" content="([^"]*)"`).FindStringSubmatch(page)
	if m == nil || strings.TrimSpace(m[1]) == "" {
		t.Fatalf("ページに description が無い(または空)。frontend/src/app/layout.tsx の metadata.description に、このアプリの説明を書く。%s", builtPageHint)
	}
	// 雛形が入れる題名と説明は、どちらもこの語を含む。
	if strings.Contains(strings.ToLower(page), "create next app") {
		t.Errorf("ページに雛形の文言(create next app)が残っている。frontend/src/app/layout.tsx の metadata を、このアプリの題名と説明にする。%s", builtPageHint)
	}
}

// 6 枠の位置と大きさ。中央の 3D 散布図を最も大きくし、上に折れ線の帯、左にログの縦長、
// 右上にタコメータ、右に依存グラフとコミットグラフを積む。
func TestBuiltPageGridPlacesSixPanels(t *testing.T) {
	columns, rows, got := builtPageGrid(t, builtPageHTML(t))

	if columns != 12 || rows != 8 {
		t.Errorf("格子が %d 列 × %d 行、期待 12 列 × 8 行。%s", columns, rows, builtPageHint)
	}

	want := map[string]builtPageArea{
		"timeseries": {col: 1, cols: 10, row: 1, rows: 2, cells: 20},
		"gauge":      {col: 11, cols: 2, row: 1, rows: 2, cells: 4},
		"log":        {col: 1, cols: 4, row: 3, rows: 6, cells: 24},
		"scatter":    {col: 5, cols: 5, row: 3, rows: 6, cells: 30},
		"depgraph":   {col: 10, cols: 3, row: 3, rows: 3, cells: 9},
		"commit":     {col: 10, cols: 3, row: 6, rows: 3, cells: 9},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("領域の配置が違う。\n got: %s\nwant: %s\n配置を変えると決めたなら、このテストの表も直す。%s",
			builtPageAreasString(got), builtPageAreasString(want), builtPageHint)
	}
}

// builtPageAreasString は、領域の一覧を名前の決まった順で 1 行にする。
func builtPageAreasString(areas map[string]builtPageArea) string {
	var parts []string
	for _, name := range []string{"timeseries", "gauge", "log", "scatter", "depgraph", "commit"} {
		if a, ok := areas[name]; ok {
			parts = append(parts, fmt.Sprintf("%s=列 %d から %d 本・行 %d から %d 本", name, a.col, a.cols, a.row, a.rows))
		}
	}
	for name, a := range areas {
		switch name {
		case "timeseries", "gauge", "log", "scatter", "depgraph", "commit":
		default:
			parts = append(parts, fmt.Sprintf("%s=列 %d から %d 本・行 %d から %d 本", name, a.col, a.cols, a.row, a.rows))
		}
	}
	return strings.Join(parts, ", ")
}

// 枠の順は、領域の左上のセルを上から下、同じ行なら左から右に並べた順にする。
// 画面の上の位置は領域の名前で決まるので、順が崩れても見た目は変わらず、目で見ても気づけない。
func TestBuiltPagePanelsFollowReadingOrder(t *testing.T) {
	got := builtPagePanelAreas(t, builtPageHTML(t))

	want := []string{"timeseries", "gauge", "log", "scatter", "depgraph", "commit"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("枠の順が %v、期待 %v。frontend/src/components/DashboardGrid.tsx が枠を並べる順を直す。%s", got, want, builtPageHint)
	}
}

// 名前付きの領域は、入れ物の宣言と枠の指定の両方がそろって初めて効く。
// 枠が宣言に無い名前を指すと、その枠は格子の外(暗黙のトラック)へ流れて画面が崩れる。
func TestBuiltPageEveryPanelOccupiesItsOwnDeclaredArea(t *testing.T) {
	page := builtPageHTML(t)
	_, _, declared := builtPageGrid(t, page)
	css := builtPageCSS(t)

	used := map[string]int{}
	for _, name := range builtPagePanelAreas(t, page) {
		used[name]++
		if _, ok := declared[name]; !ok {
			t.Errorf("枠が指す領域 %s が、格子の grid-template-areas に無い。DashboardGrid.tsx の宣言と Panel.tsx の指定の名前をそろえる。%s",
				name, builtPageHint)
		}
		// Tailwind は、ソースに書かれたクラス名だけを CSS に出す。クラス名を文字列の連結で
		// 組み立てると、HTML にはクラスが付くのに CSS に規則が無く、領域の指定が効かない。
		if !regexp.MustCompile(`grid-area:\s*` + regexp.QuoteMeta(name) + `\s*[;}]`).MatchString(css) {
			t.Errorf("枠の領域 %s を指定する規則(grid-area:%s)が、ビルド済みの CSS に無い。Panel.tsx のクラス名を、組み立てずにそのまま書く。%s",
				name, name, builtPageHint)
		}
	}
	for name := range declared {
		if used[name] != 1 {
			t.Errorf("領域 %s を占める枠が %d 個、期待 1 個。1 つの領域に 1 つの枠を置く。%s", name, used[name], builtPageHint)
		}
	}
}

// 主役の 3D 散布図を、脇役の依存グラフより大きい枠に置く。配置を作り直しても保つ大小である。
func TestBuiltPageScatterAreaIsLargerThanDependencyGraphArea(t *testing.T) {
	_, _, areas := builtPageGrid(t, builtPageHTML(t))

	scatter, okScatter := areas["scatter"]
	depgraph, okDepgraph := areas["depgraph"]
	if !okScatter || !okDepgraph {
		t.Fatalf("格子に scatter か depgraph の領域が無い。%s", builtPageHint)
	}
	if scatter.cells <= depgraph.cells {
		t.Errorf("scatter の領域が %d セル、depgraph が %d セル。3D 散布図の枠を依存グラフの枠より大きくする。%s",
			scatter.cells, depgraph.cells, builtPageHint)
	}
}

// ログの 1 行は、時刻・道具・重大度の固定幅の列の右に本文を置く。枠の幅が全体の 3 分の 1 のとき、
// ウィンドウを下限の幅まで縮めると本文の列は 110 px ほどになる。これより狭い枠にはしない。
func TestBuiltPageLogAreaSpansAtLeastOneThirdOfTheColumns(t *testing.T) {
	columns, _, areas := builtPageGrid(t, builtPageHTML(t))

	log, ok := areas["log"]
	if !ok {
		t.Fatalf("格子に log の領域が無い。%s", builtPageHint)
	}
	if log.cols*3 < columns {
		t.Errorf("log の領域が %d 列のうち %d 列で、3 分の 1 に届かない(12 列なら 4 列以上にする)。%s", columns, log.cols, builtPageHint)
	}
}

// 枠は見出しを持たない。どの枠にも見出しの行を並べると、実在の監視画面より単調に見えるため。
func TestBuiltPageHasNoHeadingElements(t *testing.T) {
	page := builtPageHTML(t)

	if found := regexp.MustCompile(`<h[1-6][\s>]`).FindAllString(page, -1); len(found) > 0 {
		t.Errorf("ページに見出しの要素が %d 個ある(%s)。枠にもパネルにも見出しを描かない。%s",
			len(found), strings.Join(found, " "), builtPageHint)
	}
}

// ウィンドウを下限まで縮めても、配置を別の形へ切り替えない。同じ比のまま縮める。
func TestBuiltPageLayoutHasNoWidthDependentVariants(t *testing.T) {
	page := builtPageHTML(t)

	tags := append([]string{builtPageGridTag(t, page)}, builtPageSectionTagPattern.FindAllString(page, -1)...)
	// Tailwind の、画面や入れ物の幅で切り替わる変種の接頭辞。
	variant := regexp.MustCompile(`^(?:sm|md|lg|xl|[0-9]+xl|max-[^:]+|min-[^:]+|@[^:]*):`)
	for _, tag := range tags {
		class := builtPageClassPattern.FindStringSubmatch(tag)
		if class == nil {
			continue
		}
		for _, name := range strings.Fields(html.UnescapeString(class[1])) {
			if variant.MatchString(name) {
				t.Errorf("格子か枠のクラスに、幅で切り替わる変種 %q がある。6 枠の配置は、ウィンドウの大きさに依らず 1 つにする。%s", name, builtPageHint)
			}
		}
	}

	// クラスの変種を使わずに、スタイルシートへ直に書いた切り替えも拾う。
	// CSS の全体を見るので、格子と枠の外の要素に付けた変種もここで落ちる。
	if found := regexp.MustCompile(`@media[^{]*width[^{]*`).FindAllString(builtPageCSS(t), -1); len(found) > 0 {
		t.Errorf("ビルド済みの CSS に、幅で切り替わる規則がある(%s)。この画面は、ウィンドウの大きさに依らず 1 つの配置で描く。格子と枠に限らず、幅で切り替わる変種と @media をどこにも書かない。%s",
			strings.Join(found, " / "), builtPageHint)
	}
}

// 配色は暗い 1 系統だけにする。真似る対象(コンパイラや CI の出力)に明るい配色が無く、
// 2 系統を調整しても画面の目的に役立たない。
func TestBuiltStylesDoNotSwitchOnColorScheme(t *testing.T) {
	css := builtPageCSS(t)

	if strings.Contains(css, "prefers-color-scheme") {
		t.Errorf("ビルド済みの CSS に prefers-color-scheme の分岐がある。globals.css の @media と、クラスの dark: の変種を外す。%s", builtPageHint)
	}
}

// 書体は OS に入っている等幅の書体だけを使う。Web フォントを読み込むと、ビルドか実行のどちらかが
// ネットワークに依存する。このアプリは外部へ通信しない。
func TestBuiltStylesLoadNoWebFonts(t *testing.T) {
	css := builtPageCSS(t)

	if strings.Contains(css, "@font-face") {
		t.Errorf("ビルド済みの CSS に @font-face がある。フォントのファイルを読み込まず、globals.css の --font-mono に OS 内蔵の書体を並べる(next/font も使わない)。%s", builtPageHint)
	}
	if strings.Contains(css, "@import") {
		t.Errorf("ビルド済みの CSS に @import が残っている。実行時に別のスタイルシートを取りに行くので、外部の CSS やフォントを @import しない。%s", builtPageHint)
	}
}
