import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { commitLaneX, commitRowLayout, commitRowY, visibleCommitCount } from './commitgraph.ts';

type View = { width: number; height: number };

// 1 px 未満の枠から全画面まで。狭い枠を入れるのは、レーンの列の幅を枠の幅から割り出す
// 計算が、幅の小さいところで 0 や負に倒れやすいため。
const VIEWS: readonly View[] = [
  { width: 0.5, height: 0.5 },
  { width: 1, height: 1 },
  { width: 20, height: 10 },
  { width: 240, height: 240 },
  { width: 325, height: 310 },
  { width: 1440, height: 900 },
];

// Go 側のレーンの上限は 4 本。上限を上げたときにも刻みが潰れないことを見るため、多い側も入れる。
const LANE_COUNTS: readonly number[] = [1, 2, 3, 4, 8, 100];

describe('commitRowLayout', () => {
  it('どの枠の寸法とレーン数でも、行の高さとレーンの間隔が 0 より大きい有限値になる', () => {
    for (const view of VIEWS) {
      for (const laneCount of LANE_COUNTS) {
        const layout = commitRowLayout(view, laneCount);
        const where = `view=${JSON.stringify(view)} laneCount=${laneCount} layout=${JSON.stringify(layout)}`;
        assert.ok(Number.isFinite(layout.rowHeight) && layout.rowHeight > 0, `rowHeight が正の有限値でない: ${where}`);
        assert.ok(Number.isFinite(layout.laneStep) && layout.laneStep > 0, `laneStep が正の有限値でない: ${where}`);
      }
    }
  });
});

describe('コミットグラフの配置の関数は、引数だけから値を決める', () => {
  // 同じ引数の呼び出しのあいだに別の引数の呼び出しを挟む。直前の呼び出しを覚えて
  // 使い回す作りになったとき、続けて 2 回呼ぶだけでは同じ値が返って見逃すため。
  it('別の引数の呼び出しを挟んでも、同じ引数には同じ値を返す', () => {
    const other = commitRowLayout({ width: 33, height: 77 }, 3);

    for (const view of VIEWS) {
      for (const laneCount of LANE_COUNTS) {
        const first = commitRowLayout(view, laneCount);
        commitRowLayout({ width: view.width + 13, height: view.height + 29 }, laneCount + 1);
        const second = commitRowLayout(view, laneCount);
        assert.deepEqual(second, first);

        for (const index of [0, 1, 7, 119]) {
          const y = commitRowY(index, first);
          commitRowY(index + 1, other);
          assert.equal(commitRowY(index, first), y);
        }
        for (const lane of [0, 1, 2, 3]) {
          const x = commitLaneX(lane, first);
          commitLaneX(lane + 1, other);
          assert.equal(commitLaneX(lane, first), x);
        }
        const count = visibleCommitCount(view, first);
        visibleCommitCount({ width: view.width, height: view.height + 160 }, other);
        assert.equal(visibleCommitCount(view, first), count);
      }
    }
  });

  // 描画のループは同じ配置を行の数だけ読み直す。関数が引数を書き換えると、
  // 2 行目以降が 1 行目と違う配置で描かれる。凍結した引数への書き込みは例外になる。
  it('渡された枠の寸法と配置を書き換えない', () => {
    const view = Object.freeze({ width: 325, height: 310 });
    const layout = Object.freeze(commitRowLayout(view, 4));

    assert.doesNotThrow(() => {
      commitRowLayout(view, 4);
      commitRowY(3, layout);
      commitLaneX(2, layout);
      visibleCommitCount(view, layout);
    });
  });
});
