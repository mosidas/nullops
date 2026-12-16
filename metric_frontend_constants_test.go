package main

import (
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// 折れ線の保持数と計器のゾーンの境界は、Go と TypeScript に別々に書いてある
// (Wails のバインディングは型だけを生成し、定数を運ばない)。片方だけ変えても
// どちらのビルドも通り、画面だけが食い違う。ここで 2 つの言語の値を突き合わせる。

// metricFrontendBlockComment と metricFrontendLineComment は、TypeScript のコメント。
//
// 定数の名前は説明のコメントにも現れる。コメントを先に取り除くのは、
// コメントの中の「名前 = 値」の例を定義と読み違えないため。
var (
	metricFrontendBlockComment = regexp.MustCompile(`(?s)/\*.*?\*/`)
	metricFrontendLineComment  = regexp.MustCompile(`//[^\n]*`)
)

// metricFrontendNumber は、frontend のソースから `const <name> = <数値>` の数値を読む。
//
// コンポーネントを node で読み込めない(JSX と拡張子なしの import を含む)ので、
// 文字として読む。空白の入れ方・型注釈・export の有無は問わない。
func metricFrontendNumber(t *testing.T, path, name string) float64 {
	t.Helper()

	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%s を読めない: %v", path, err)
	}
	code := metricFrontendBlockComment.ReplaceAllString(string(raw), "")
	code = metricFrontendLineComment.ReplaceAllString(code, "")

	pattern := regexp.MustCompile(`\bconst\s+` + regexp.QuoteMeta(name) + `\s*(?::\s*number\s*)?=\s*([0-9][0-9_.]*)\s*;`)
	found := pattern.FindAllStringSubmatch(code, -1)
	if len(found) != 1 {
		t.Fatalf("%s に、数値の直値で書いた const %s の定義が %d 個ある(1 個を期待)。名前や書き方を変えたなら、この検査の読み方を合わせる", path, name, len(found))
	}
	v, err := strconv.ParseFloat(strings.ReplaceAll(found[0][1], "_", ""), 64)
	if err != nil {
		t.Fatalf("%s の %s を数値に読めない: %v", path, name, err)
	}
	return v
}

// 画面が持つ点数の上限が Go の保持数より小さいと、初期表示で受け取った履歴の古い側を
// 黙って捨てる。大きいと、Go が捨てた後も画面だけが点を持ち続け、開き直すたびに
// 折れ線の長さが変わる。
func TestTimeseriesPanelPointLimitMatchesMetricCapacity(t *testing.T) {
	const path = "frontend/src/components/TimeseriesPanel.tsx"

	if got := metricFrontendNumber(t, path, "MAX_POINTS"); got != appMetricCapacity {
		t.Errorf("%s の MAX_POINTS = %v で、app.go の appMetricCapacity は %d。保持数を変えるときは両方を同じ値にする", path, got, appMetricCapacity)
	}
}

// 帯を塗る位置は画面が持ち、読みに付けるゾーンは Go が判定する。境界が食い違うと、
// Go が critical と判定した読みの針が、画面では別の色の帯を指す。
func TestGaugePanelZoneBoundariesMatchGaugeZones(t *testing.T) {
	const path = "frontend/src/components/GaugePanel.tsx"

	tests := []struct {
		name   string
		want   float64
		goName string
	}{
		{"ZONE_ELEVATED_FROM", zoneElevatedFrom, "zoneElevatedFrom"},
		{"ZONE_CRITICAL_FROM", zoneCriticalFrom, "zoneCriticalFrom"},
	}
	for _, tt := range tests {
		if got := metricFrontendNumber(t, path, tt.name); got != tt.want {
			t.Errorf("%s の %s = %v で、metric.go の %s は %v。境界を変えるときは両方を同じ値にする", path, tt.name, got, tt.goName, tt.want)
		}
	}
}
