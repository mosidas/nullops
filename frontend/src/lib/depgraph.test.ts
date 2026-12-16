import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lerp, placeNode } from './depgraph.ts';

// 条件分岐の無い式 a + (b - a) * t は、t = 1 でも浮動小数の丸めで b と一致しない組がある。
// 先頭の 3 組がそれに当たる(0.2 + (0.9 - 0.2) は 0.8999999999999999)。端点の分岐を
// 外したときに落ちるよう、この組を必ず含める。
const PAIRS: readonly (readonly [number, number])[] = [
  [0.2, 0.9],
  [-0.3, 0.1],
  [0.093, 0.418],
  [0, 1],
  [-1, 1],
  [0.5, 0.5],
];

describe('lerp', () => {
  it('比が 0 なら始点、1 なら終点と厳密に一致する', () => {
    for (const [a, b] of PAIRS) {
      assert.equal(lerp(a, b, 0), a, `lerp(${a}, ${b}, 0)`);
      assert.equal(lerp(a, b, 1), b, `lerp(${a}, ${b}, 1)`);
    }
  });

  // 次のグラフの到着が送出の間隔より遅れると、経過時間から求めた比は 1 を超える。
  // そのまま外挿すると、ノードが最新の座標を通り過ぎて流れていく。
  it('比が 1 を超えても終点のまま、行き過ぎない', () => {
    for (const [a, b] of PAIRS) {
      for (const t of [1.0001, 1.5, 60, Number.POSITIVE_INFINITY]) {
        assert.equal(lerp(a, b, t), b, `lerp(${a}, ${b}, ${t})`);
      }
    }
  });

  it('別の引数の呼び出しを挟んでも、同じ引数には同じ値を返す', () => {
    for (const [a, b] of PAIRS) {
      for (const t of [0, 0.3, 0.75, 1, 2]) {
        const first = lerp(a, b, t);
        lerp(b + 0.25, a - 0.5, 1 - t);
        assert.equal(lerp(a, b, t), first, `lerp(${a}, ${b}, ${t})`);
      }
    }
  });
});

describe('placeNode', () => {
  const VIEWS = [
    { width: 50, height: 80 },
    { width: 240, height: 240 },
    { width: 325, height: 310 },
    { width: 1440, height: 900 },
  ] as const;

  it('別の引数の呼び出しを挟んでも、同じ引数には同じ値を返す', () => {
    for (const view of VIEWS) {
      for (const [x, y] of [
        [0, 0],
        [-1, 1],
        [1, -1],
        [0.3, -0.7],
      ]) {
        for (const load of [0, 0.25, 0.5, 1]) {
          const first = placeNode(x, y, load, view);
          placeNode(-x + 0.1, y / 2, 1 - load, { width: view.width + 17, height: view.height + 5 });
          assert.deepEqual(placeNode(x, y, load, view), first);
        }
      }
    }
  });

  it('渡された枠の寸法を書き換えない', () => {
    const view = Object.freeze({ width: 325, height: 310 });
    assert.doesNotThrow(() => placeNode(0.3, -0.7, 0.5, view));
  });
});
