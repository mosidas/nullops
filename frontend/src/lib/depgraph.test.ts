import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  advanceGraph,
  type GraphGenerations,
  type HealthColors,
  healthColor,
  lerp,
  type NodePlacement,
  placeNode,
  placeNodes,
} from './depgraph.ts';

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

type Graph = { seq: number; from: string };

describe('advanceGraph', () => {
  const EMPTY: Graph = { seq: 0, from: 'empty' };
  const start = (): GraphGenerations<Graph> => ({ previous: EMPTY, latest: EMPTY, arrivedAt: 0 });

  it('Seq が大きいグラフを最新にし、それまでの最新を直前の世代へ送る', () => {
    const first = advanceGraph(start(), { seq: 3, from: 'snapshot' }, 100);
    const second = advanceGraph(first, { seq: 4, from: 'subscribe' }, 250);
    assert.deepEqual(second, {
      previous: { seq: 3, from: 'snapshot' },
      latest: { seq: 4, from: 'subscribe' },
      arrivedAt: 250,
    });
  });

  // 購読を先に始めるので、スナップショットの応答が、購読で届いた世代より古いことがある。
  it('Seq が最新以下のグラフは捨て、表示を巻き戻さない', () => {
    const current = advanceGraph(start(), { seq: 5, from: 'subscribe' }, 100);
    assert.equal(advanceGraph(current, { seq: 4, from: 'snapshot' }, 200), current);
    assert.equal(advanceGraph(current, { seq: 5, from: 'snapshot' }, 200), current);
  });
});

type Node = { id: string; x: number; y: number; load: number };

describe('placeNodes', () => {
  const VIEW = { width: 400, height: 300 };
  const scratch = () => ({ previousById: new Map<string, Node>(), placements: new Map<string, NodePlacement>() });

  it('直前の世代に居るノードは、比 t で補間した座標に置く', () => {
    const { previousById, placements } = scratch();
    const previous: Node[] = [{ id: 'api', x: -0.5, y: 0.2, load: 0.1 }];
    const latest: Node[] = [{ id: 'api', x: 0.5, y: -0.2, load: 0.9 }];
    placeNodes(previous, latest, 0.25, VIEW, previousById, placements);
    assert.deepEqual(
      placements.get('api'),
      placeNode(lerp(-0.5, 0.5, 0.25), lerp(0.2, -0.2, 0.25), lerp(0.1, 0.9, 0.25), VIEW),
    );
  });

  it('直前の世代に無い ID のノードは補間せず、最新の座標に置く', () => {
    const { previousById, placements } = scratch();
    const previous: Node[] = [{ id: 'api', x: -0.5, y: 0.2, load: 0.1 }];
    const latest: Node[] = [
      { id: 'api', x: 0.5, y: -0.2, load: 0.9 },
      { id: 'cache', x: 0.7, y: 0.6, load: 0.4 },
    ];
    for (const t of [0, 0.25, 0.5, 1]) {
      placeNodes(previous, latest, t, VIEW, previousById, placements);
      assert.deepEqual(placements.get('cache'), placeNode(0.7, 0.6, 0.4, VIEW), `t=${t}`);
    }
  });

  // 索引と出力の Map は、フレームをまたいで使い回す。
  it('前の呼び出しの索引と配置を残さない', () => {
    const { previousById, placements } = scratch();
    placeNodes(
      [{ id: 'cache', x: -1, y: -1, load: 0 }],
      [
        { id: 'db', x: 0.1, y: 0.1, load: 0.5 },
        { id: 'cache', x: 0.3, y: 0.3, load: 0.5 },
      ],
      0.5,
      VIEW,
      previousById,
      placements,
    );
    // 次の世代で cache が新しく現れた扱いになる。前の呼び出しの索引に残った cache で補間しない。
    placeNodes(
      [{ id: 'db', x: 0.1, y: 0.1, load: 0.5 }],
      [
        { id: 'db', x: 0.2, y: 0.2, load: 0.5 },
        { id: 'queue', x: 0.6, y: -0.4, load: 0.2 },
      ],
      0.5,
      VIEW,
      previousById,
      placements,
    );
    assert.deepEqual([...placements.keys()], ['db', 'queue']);
    assert.deepEqual(placements.get('queue'), placeNode(0.6, -0.4, 0.2, VIEW));

    placeNodes(
      [{ id: 'db', x: 0.2, y: 0.2, load: 0.5 }],
      [{ id: 'cache', x: 0.3, y: 0.3, load: 0.5 }],
      0.5,
      VIEW,
      previousById,
      placements,
    );
    assert.deepEqual(placements.get('cache'), placeNode(0.3, 0.3, 0.5, VIEW));
  });
});

describe('healthColor', () => {
  const COLORS: HealthColors = { ok: 'OK-COLOR', warn: 'WARN-COLOR', down: 'DOWN-COLOR', dim: 'DIM-COLOR' };

  it('ok・warn・down を、それぞれの色へ写す', () => {
    assert.equal(healthColor('ok', COLORS), 'OK-COLOR');
    assert.equal(healthColor('warn', COLORS), 'WARN-COLOR');
    assert.equal(healthColor('down', COLORS), 'DOWN-COLOR');
  });

  it('3 値以外は dim へ写し、正常の色にしない', () => {
    for (const health of ['', 'unknown', 'OK']) {
      assert.equal(healthColor(health, COLORS), 'DIM-COLOR', `health=${JSON.stringify(health)}`);
    }
  });

  // パネルは ok・warn・down の色をトークンから読む。トークンの値が重なると、健康状態を色で見分けられない。
  it('依存グラフのパネルが ok・warn・down に読むトークンが、globals.css で互いに異なる値を持つ', () => {
    const panel = readFileSync(
      fileURLToPath(new URL('../components/DependencyGraphPanel.tsx', import.meta.url)),
      'utf8',
    );
    const css = readFileSync(fileURLToPath(new URL('../app/globals.css', import.meta.url)), 'utf8').replace(
      /\/\*[\s\S]*?\*\//g,
      '',
    );
    const values = (['ok', 'warn', 'down'] as const).map((health) => {
      const token = new RegExp(`\\b${health}:\\s*readToken\\(\\s*'(--[^']+)'`).exec(panel)?.[1];
      assert.ok(
        token !== undefined,
        `DependencyGraphPanel.tsx に ${health}: readToken('--…') が無い。色の読み方を変えたなら、この検査も合わせる。`,
      );
      const value = new RegExp(`(?<![\\w-])${token}\\s*:\\s*([^;]+);`).exec(css)?.[1].trim().toLowerCase();
      assert.ok(value !== undefined, `globals.css に ${token} の宣言が無い。`);
      return `${health}=${token}=${value}`;
    });
    assert.equal(
      new Set(values.map((v) => v.split('=')[2])).size,
      3,
      `健康状態の色に同じ値がある(${values.join(', ')})。`,
    );
  });
});
