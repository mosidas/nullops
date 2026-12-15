import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { approach, dialAngle, dialGeometry, plotArea, plotX, plotY, visiblePointCount } from './metrics.ts';

// 枠の寸法の型は metrics.ts の外へ出ていないので、関数の引数から取る。
type View = Parameters<typeof plotArea>[0];

// 折れ線とタコメータのパネルは、枠の寸法が変わるたびにこれらの関数で配置を決め直す。
// 枠の寸法は ResizeObserver が決めるので、横長・縦長・余白より小さい枠のどれも実際に来る。
const VIEWS: readonly View[] = [
  { width: 1404, height: 190 },
  { width: 262, height: 190 },
  // 作図領域の幅が点の間隔で割り切れない枠。
  { width: 301, height: 200 },
  { width: 120, height: 400 },
  // 余白の合計より小さい枠。作図領域の幅と高さが 0 になる。
  { width: 10, height: 10 },
];

function label(view: View): string {
  return `枠 ${view.width}×${view.height}`;
}

describe('折れ線の配置', () => {
  it('作図領域は枠の内側に収まり、幅と高さが負にならない', () => {
    for (const view of VIEWS) {
      const area = plotArea(view);
      assert.ok(area.left >= 0 && area.top >= 0, `${label(view)}: 左上が枠の外 ${JSON.stringify(area)}`);
      assert.ok(Number.isFinite(area.width) && area.width >= 0, `${label(view)}: 幅 ${area.width}`);
      assert.ok(Number.isFinite(area.height) && area.height >= 0, `${label(view)}: 高さ ${area.height}`);
      // 余白より大きい枠では、右端と下端も枠の内側に在る。
      if (area.width > 0) {
        assert.ok(area.left + area.width <= view.width, `${label(view)}: 右端が枠の外 ${JSON.stringify(area)}`);
      }
      if (area.height > 0) {
        assert.ok(area.top + area.height <= view.height, `${label(view)}: 下端が枠の外 ${JSON.stringify(area)}`);
      }
    }
  });

  it('値 1 は作図領域の上端、値 0 は下端に写り、値が大きいほど上になる', () => {
    for (const view of VIEWS) {
      const area = plotArea(view);
      assert.equal(plotY(1, area), area.top, label(view));
      assert.equal(plotY(0, area), area.top + area.height, label(view));
      // キャンバスの縦座標は下が正なので、「上」は座標が小さいほう。
      let below = plotY(0, area);
      for (const value of [0.25, 0.5, 0.75, 1]) {
        const y = plotY(value, area);
        assert.ok(y <= below, `${label(view)}: 値 ${value} が、より小さい値より下に写った(${y} > ${below})`);
        below = y;
      }
    }
  });

  it('最古の点は左端、最新の点は右端に写り、新しい点ほど右になる', () => {
    for (const view of VIEWS) {
      const area = plotArea(view);
      const count = 5;
      assert.equal(plotX(0, count, area), area.left, label(view));
      assert.equal(plotX(count - 1, count, area), area.left + area.width, label(view));
      for (let i = 1; i < count; i += 1) {
        assert.ok(
          plotX(i, count, area) >= plotX(i - 1, count, area),
          `${label(view)}: 添字 ${i} が ${i - 1} より左に写った`,
        );
      }
    }
  });

  it('点が 1 個のときは左端を返し、NaN を返さない', () => {
    // 点の数から 1 を引いた数で割るので、1 個のときに何もしないと 0 で割る。
    for (const view of VIEWS) {
      const area = plotArea(view);
      assert.equal(plotX(0, 1, area), area.left, label(view));
    }
  });

  it('枠に収まる点数は 1 以上の整数で、幅が 0 の作図領域でも 1 を返す', () => {
    for (const view of VIEWS) {
      const count = visiblePointCount(plotArea(view));
      assert.ok(Number.isInteger(count) && count >= 1, `${label(view)}: ${count}`);
    }
    assert.equal(visiblePointCount(plotArea({ width: 10, height: 10 })), 1);
  });

  it('枠が広いほど、収まる点数は減らない', () => {
    // 点の間隔に下限を置いて点数を決める。広い枠で点数が減るなら、間隔の計算が逆になっている。
    let previous = 0;
    for (const width of [10, 100, 262, 300, 1404]) {
      const count = visiblePointCount(plotArea({ width, height: 190 }));
      assert.ok(count >= previous, `幅 ${width}: ${count} 点で、より狭い枠の ${previous} 点より少ない`);
      previous = count;
    }
    assert.ok(previous > 1, `幅 1404 の枠に ${previous} 点しか収まらない`);
  });

  it('同じ引数には、続けて呼んでも、ほかの呼び出しを挟んでも、同じ値を返す', () => {
    // パネルは毎フレームこれらを呼ぶ。前の呼び出しを覚えて結果を変える実装だと、
    // データも枠も変わっていないのに線が動く。
    for (const view of VIEWS) {
      const sample = () => ({
        area: plotArea(view),
        x: plotX(3, 10, plotArea(view)),
        y: plotY(0.3, plotArea(view)),
        count: visiblePointCount(plotArea(view)),
      });
      const first = sample();
      assert.deepEqual(sample(), first, `${label(view)}: 続けて呼んだら値が変わった`);

      const other = plotArea({ width: 999, height: 777 });
      plotX(7, 9, other);
      plotY(0.9, other);
      visiblePointCount(other);
      assert.deepEqual(sample(), first, `${label(view)}: 別の枠の計算を挟んだら値が変わった`);
    }
  });
});

describe('タコメータの配置', () => {
  it('文字盤の円は枠の内側に収まる', () => {
    for (const view of VIEWS) {
      const dial = dialGeometry(view);
      assert.ok(dial.radius > 0, `${label(view)}: 半径 ${dial.radius}`);
      assert.ok(dial.cx - dial.radius >= 0 && dial.cx + dial.radius <= view.width, `${label(view)}: 左右にはみ出す`);
      assert.ok(dial.cy - dial.radius >= 0, `${label(view)}: 上にはみ出す`);
    }
  });

  it('値 0 は目盛りの開始角、値 1 は終了角に写り、値が大きいほど時計回りに進む', () => {
    for (const view of VIEWS) {
      const dial = dialGeometry(view);
      assert.equal(dialAngle(0, dial), dial.startAngle, label(view));
      assert.equal(dialAngle(1, dial), dial.endAngle, label(view));
      // キャンバスの角度は時計回りが正。針が逆に振れないことを見る。
      assert.ok(dial.endAngle > dial.startAngle, `${label(view)}: 終了角が開始角より手前`);
      let previous = dialAngle(0, dial);
      for (const value of [0.25, 0.5, 0.75, 1]) {
        const angle = dialAngle(value, dial);
        assert.ok(angle >= previous, `${label(view)}: 値 ${value} の角度が、より小さい値の角度より手前`);
        previous = angle;
      }
    }
  });

  it('同じ引数には、続けて呼んでも、ほかの呼び出しを挟んでも、同じ値を返す', () => {
    // 針は毎フレーム approach で目標へ寄せる。同じ引数で値が変わると、目標に着いた針が揺れ続ける。
    for (const view of VIEWS) {
      const sample = () => ({
        dial: dialGeometry(view),
        angle: dialAngle(0.3, dialGeometry(view)),
        next: approach(0.2, 0.7, 0.18),
      });
      const first = sample();
      assert.deepEqual(sample(), first, `${label(view)}: 続けて呼んだら値が変わった`);

      const other = dialGeometry({ width: 999, height: 777 });
      dialAngle(0.9, other);
      approach(0.9, 0.1, 0.5);
      assert.deepEqual(sample(), first, `${label(view)}: 別の枠の計算を挟んだら値が変わった`);
    }
  });
});
