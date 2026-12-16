import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

// 実行時のふるまいでなく、ソースの文字の並びを調べる検査である。
// 画面の組み立て(page.tsx と DashboardGrid.tsx)は JSX で書かれていて、node のテストからは
// 読み込めない。ビルド済みのページからも、どの枠にどのパネルが入ったかは読み取れない
// (5 つのパネルはどれも canvas 1 個を描く)。そのため、組み立ての書き方そのものを調べる。

const PAGE = 'app/page.tsx';
const GRID = 'components/DashboardGrid.tsx';

// コメントを外したコードを返す。コメントの言い回しを変えただけで検査が落ちないようにするため。
// 文字列の中の // 以降も落とすが、対象の 2 つのファイルは URL などを文字列に持たない。
function readCode(file: string): string {
  const path = fileURLToPath(new URL(`../${file}`, import.meta.url));
  return readFileSync(path, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
}

describe('Home の組み立て', () => {
  // 枠の位置と大きさは slot の名前で決まる。対応が入れ替わっても型は通り、画面も崩れないので、
  // 縦長の枠に折れ線が入るような取り違えは、目で見るまで分からない。
  const PANEL_OF_SLOT: Readonly<Record<string, string>> = {
    timeseries: 'TimeseriesPanel',
    gauge: 'GaugePanel',
    log: 'LogStreamPanel',
    scatter: 'Scatter3DPanel',
    depgraph: 'DependencyGraphPanel',
    commit: 'CommitGraphPanel',
  };

  it('6 つの slot に、それぞれ決まったパネルを渡す', () => {
    const page = readCode(PAGE);
    for (const [slot, panel] of Object.entries(PANEL_OF_SLOT)) {
      assert.match(
        page,
        new RegExp(`\\b${slot}\\s*:\\s*<${panel}\\b`),
        `${PAGE} が、slot「${slot}」に <${panel}> を渡していない。slot とパネルの対応を直す。対応を変えると決めたなら、このテストの表も直す。`,
      );
    }
  });

  // 枠は見出しを持たない。Home が持つのは slot と中身の対応だけで、題名から中身を選ぶ形に戻さない。
  it('枠の題名の文字列を持たない', () => {
    const page = readCode(PAGE);
    const titles = ['Log Stream', 'Commit Graph', 'Timeseries', 'Dependency Graph', 'Utilization', 'Scatter 3D'];
    // 文字列か JSX の本文として書かれた題名だけを拾う。TimeseriesPanel のような識別子は拾わない。
    const found = titles.filter((title) => new RegExp(`['"\`>]\\s*${title}\\s*['"\`<]`).test(page));
    assert.deepEqual(
      found,
      [],
      `${PAGE} に枠の題名(${found.join(', ')})がある。枠は見出しを持たないので、題名の定数と、題名で中身を選ぶ分岐は書かない。`,
    );
  });
});

describe('DashboardGrid', () => {
  // slot の欠落と余分な鍵は、panels の型が止める(wails build の型検査で落ちる)。
  // 同じ誤りを実行時にも検査すると、決まりが 2 か所に分かれ、片方だけが直される。
  it('枠の数を実行時に検査しない(console への出力と Children の数え上げが無い)', () => {
    const grid = readCode(GRID);
    const found = grid.match(/\bconsole\s*\.\s*\w+|\bChildren\s*\.\s*\w+/g) ?? [];
    assert.deepEqual(
      found,
      [],
      `${GRID} に実行時の検査(${found.join(', ')})がある。6 枠がそろうことは panels の型(Record<DashboardSlot, …>)で保証し、実行時の検査は書かない。`,
    );
  });
});
