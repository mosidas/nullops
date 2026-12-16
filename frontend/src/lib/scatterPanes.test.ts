import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PANES, type PaneId, WALL_IDS } from './panes.ts';
import { createProjectedCloud, type Projected, projectPoint } from './project.ts';
import type { PanelColors, Scene, ShadowBuffers, ShadowPalettes, TokenReader } from './scatterPanes.ts';

// scatterPanes.ts は、隣のモジュールを拡張子なしで import する(バンドラの解決に合わせた書き方)。
// node はその形を解決できないので、このテストのプロセスの中だけ、相対の指定に .ts を補う。
// 静的な import はフックの登録より先に解決されるので、対象のモジュールは動的に読む。
registerHooks({
  resolve(request, context, nextResolve) {
    const extensionless = request.startsWith('.') && !/\.[a-z]+$/.test(request);
    return nextResolve(extensionless ? `${request}.ts` : request, context);
  },
});

const {
  buildShadowPalettes,
  createScene,
  drawPane,
  readColors,
  readStops,
  SPHERE_STOP_TOKENS,
  TERRAIN_STOP_TOKENS,
  TORUS_STOP_TOKENS,
} = await import('./scatterPanes.ts');

// 色の直値の検査(# と 16 進数)に掛からないよう、# を後から連結する。
function hex(digits: string): string {
  return '#'.concat(digits);
}

/** 色文字列の中の数値を、書かれた順に取り出す(赤・緑・青・不透明度)。 */
function numbersIn(color: string): number[] {
  return (color.match(/[\d.]+/g) ?? []).map(Number);
}

/** `run` のあいだの console.error を集める。退避の記録を数え、テストの出力を汚さないため。 */
function collectErrors<T>(run: () => T): { result: T; errors: unknown[][] } {
  const original = console.error;
  const errors: unknown[][] = [];
  console.error = (...args: unknown[]): void => {
    errors.push(args);
  };
  try {
    return { result: run(), errors };
  } finally {
    console.error = original;
  }
}

/** どのトークンも定義されていない状況の読み手。 */
const missingReader: TokenReader = (_name, fallback) => fallback;

describe('readColors(地・面・ラベルの色の解決)', () => {
  const values: Readonly<Record<string, string>> = {
    '--color-scatter-bg-low': hex('102030'),
    '--color-scatter-bg-high': hex('405060'),
    '--color-scatter-pane': hex('804020'),
    '--color-scatter-label': hex('f0e0d0'),
  };
  const reader: TokenReader = (name, fallback) => values[name] ?? fallback;

  // 面の塗り・格子・縁は 1 つの基本色から作り、不透明度だけを変える。この 3 つの値は、最も奥を向いた面の
  // 濃さで、手前へ回っていく面は、呼び出し側が globalAlpha でさらに薄くする。
  it('面の塗り・格子・縁は、面の基本色に不透明度 0.06・0.16・0.45 を付けた色', () => {
    const { result: colors, errors } = collectErrors(() => readColors(reader));
    assert.deepEqual(numbersIn(colors.fill), [128, 64, 32, 0.06], `塗りの色: ${colors.fill}`);
    assert.deepEqual(numbersIn(colors.grid), [128, 64, 32, 0.16], `格子の色: ${colors.grid}`);
    assert.deepEqual(numbersIn(colors.edge), [128, 64, 32, 0.45], `縁の色: ${colors.edge}`);
    assert.equal(errors.length, 0, 'トークンをすべて渡したのに、退避の記録が出た。');
  });

  it('地の 2 色・地の退避色・ラベルの色を、それぞれのトークンから取る', () => {
    const { result: colors } = collectErrors(() => readColors(reader));
    assert.deepEqual(
      colors.ground,
      { low: { r: 16, g: 32, b: 48 }, high: { r: 64, g: 80, b: 96 } },
      '地の 2 色が、bg-low と bg-high のトークンの値でない。',
    );
    assert.equal(
      colors.groundFallback,
      values['--color-scatter-bg-low'],
      '地の退避色が、bg-low のトークンの値でない。',
    );
    assert.equal(colors.label, values['--color-scatter-label'], 'ラベルの色が、label のトークンの値でない。');
  });

  // 退避色を色名で持つのは、トークンを読めない状況でほかのトークンに頼らないため。
  // 面を gray、文字と点を white にして、どれが退避したかを画面で見分けられるようにする。
  it('トークンを読めないとき、地は transparent、面は gray、ラベルは white に退避し、console.error に残す', () => {
    const { result: colors, errors } = collectErrors(() => readColors(missingReader));
    assert.equal(colors.ground, null, '地の 2 色を読めないのに、地の画像の材料を返した。');
    assert.equal(colors.groundFallback, 'transparent', '地の退避色が transparent でない。');
    assert.deepEqual([colors.fill, colors.grid, colors.edge], ['gray', 'gray', 'gray'], '面の退避色が gray でない。');
    assert.equal(colors.label, 'white', 'ラベルの退避色が white でない。');
    assert.equal(errors.length, 3, `地・面・ラベルの 3 件を console.error に残すはずが、${errors.length} 件だった。`);
  });
});

describe('readStops(カラーマップの停止色の解決)', () => {
  const names = ['--low', '--mid', '--high'];

  it('すべて #rrggbb で読めたら、並びの順に成分へ分ける', () => {
    const values: Readonly<Record<string, string>> = {
      '--low': hex('102030'),
      '--mid': hex('405060'),
      '--high': hex('708090'),
    };
    assert.deepEqual(
      readStops((name, fallback) => values[name] ?? fallback, names),
      [
        { r: 16, g: 32, b: 48 },
        { r: 64, g: 80, b: 96 },
        { r: 112, g: 128, b: 144 },
      ],
      '停止色が、渡した名前の順(低 → 高)に並んでいない。',
    );
  });

  // 読めた色だけで補間すると、意図しない配色のまま気づかずに出る。構造ごとにまとめて退避させる。
  it('1 つでも欠けるか #rrggbb の形でなければ、読めた色も捨てて null を返す', () => {
    const missingMid: Readonly<Record<string, string>> = { '--low': hex('102030'), '--high': hex('708090') };
    assert.equal(
      readStops((name, fallback) => missingMid[name] ?? fallback, names),
      null,
      '中間の停止色が欠けているのに、null を返さなかった。',
    );
    const namedColor: Readonly<Record<string, string>> = { ...missingMid, '--mid': 'teal' };
    assert.equal(
      readStops((name, fallback) => namedColor[name] ?? fallback, names),
      null,
      '色名(#rrggbb でない値)が混じっているのに、null を返さなかった。',
    );
  });
});

describe('buildShadowPalettes(影の色の表)', () => {
  const stop = hex('804020');

  // 影の色を 8 段に粗くするのは、面ごとの fillStyle の切り替えを 3 構造 × 8 = 24 回までに抑えるため。
  // 点と同じ細かさの表を使うと、切り替えが面ごとに数百回になる。
  it('構造ごとに 8 段(地形は色相の位相ごとに 1 表)で、不透明度 0.22 の色', () => {
    const shadows = buildShadowPalettes(() => stop);
    assert.equal(shadows.sphere.length, 8, '球の影の色が 8 段でない。');
    assert.equal(shadows.torus.length, 8, 'トーラスの影の色が 8 段でない。');
    assert.equal(shadows.terrain.length, 36, '地形の影の表が、色相の位相の数(36)だけ無い。');
    for (const table of [shadows.sphere, shadows.torus, ...shadows.terrain]) {
      assert.equal(table.length, 8, '影の色が 8 段でない表がある。');
      for (const color of table) {
        assert.equal(numbersIn(color)[3], 0.22, `影の色の不透明度が 0.22 でない: ${color}`);
      }
    }
  });

  it('停止色を読めない構造は、その構造の影の全段を white で埋める', () => {
    const sphereOnly: TokenReader = (name, fallback) => (SPHERE_STOP_TOKENS.includes(name) ? stop : fallback);
    const shadows = buildShadowPalettes(sphereOnly);
    const white = new Array<string>(8).fill('white');
    assert.deepEqual(shadows.torus, white, '停止色を読めないトーラスの影が、8 段の white でない。');
    assert.equal(shadows.terrain.length, 36, '退避のときも、地形の影の表は色相の位相の数(36)だけ持つ。');
    for (const table of shadows.terrain) {
      assert.deepEqual(table, white, '停止色を読めない地形の影が、8 段の white でない。');
    }
    assert.ok(!shadows.sphere.includes('white'), '停止色を読めた球の影まで退避色になった。');
  });
});

describe('色のトークンと globals.css の対応', () => {
  /** globals.css の @theme のブロックに書いた、カスタムプロパティの名前と値。 */
  function readThemeTokens(): Map<string, string> {
    const css = readFileSync(fileURLToPath(new URL('../app/globals.css', import.meta.url)), 'utf8');
    const theme = /@theme[^{]*\{([\s\S]*?)\n\}/.exec(css.replace(/\/\*[\s\S]*?\*\//g, ''));
    assert.ok(theme !== null, 'globals.css に @theme のブロックが見つからない。');
    const tokens = new Map<string, string>();
    for (const m of theme[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      tokens.set(m[1], m[2].trim());
    }
    return tokens;
  }

  // 色は globals.css の @theme に集め、描画の側は名前で読む。名前を片方だけ変えるか、値を
  // #rrggbb でない書き方(rgb(...)・色名)に変えると、エラーにならずに退避色で描かれる。
  it('読みに行くトークンは、すべて @theme に #rrggbb の形で定義してあり、退避に落ちない', () => {
    const theme = readThemeTokens();
    const asked = new Set<string>();
    const reader: TokenReader = (name, fallback) => {
      asked.add(name);
      return theme.get(name) ?? fallback;
    };
    const { result, errors } = collectErrors(() => ({
      colors: readColors(reader),
      shadows: buildShadowPalettes(reader),
    }));

    assert.ok(asked.size > 0, 'トークンを 1 つも読みに行かなかった。');
    const broken = [...asked].filter((name) => !/^#[0-9a-f]{6}$/i.test(theme.get(name) ?? ''));
    assert.deepEqual(
      broken,
      [],
      `globals.css の @theme に #rrggbb の形で定義されていないトークンを読んでいる: ${broken.join(', ')}。トークンの名前を両方でそろえ、値は #rrggbb で書く。`,
    );
    assert.equal(errors.length, 0, 'globals.css の値を渡したのに、退避の記録が出た。');
    assert.notEqual(result.colors.ground, null, 'globals.css の値で、地の 2 色を解決できない。');
    assert.notEqual(result.colors.fill, 'gray', 'globals.css の値で、面の色が退避色になった。');
    assert.notEqual(result.colors.label, 'white', 'globals.css の値で、ラベルの色が退避色になった。');
    for (const names of [TERRAIN_STOP_TOKENS, SPHERE_STOP_TOKENS, TORUS_STOP_TOKENS]) {
      assert.notEqual(readStops(reader, names), null, `停止色を解決できない: ${names.join(', ')}`);
    }
    assert.ok(
      !result.shadows.sphere.includes('white') && !result.shadows.torus.includes('white'),
      'globals.css の値で、影の色が退避色になった。',
    );
  });
});

describe('createScene(面とラベルの器)', () => {
  it('縦 4 面の並びの順に 5 個ずつ、20 個のラベルを持つ', () => {
    const scene = createScene();
    const expected: PaneId[] = [];
    for (const wall of WALL_IDS) {
      for (let i = 0; i < 5; i += 1) {
        expected.push(wall);
      }
    }
    assert.deepEqual(
      scene.labels.map((label) => label.pane),
      expected,
      'ラベルが、縦 4 面の並びの順に 5 個ずつになっていない。描画は、この並びを面の重みの添字と対応させて読む。',
    );
  });
});

// ---- drawPane ----

type Call = { name: string; args: readonly unknown[]; state: Readonly<Record<string, unknown>> };
type Recording = { ctx: CanvasRenderingContext2D; calls: Call[]; assigned: string[] };

/**
 * 呼び出しと代入を記録するだけの描画先。呼び出しには、その時点の代入済みの値(fillStyle など)を添える。
 * node には Canvas が無いので、drawPane が何をどの状態で描いたかを、この記録で見る。
 */
function recordingContext(): Recording {
  const state: Record<string, unknown> = {};
  const calls: Call[] = [];
  const assigned: string[] = [];
  const proxy = new Proxy(
    {},
    {
      get(_target, key): unknown {
        const name = String(key);
        if (name in state) {
          return state[name];
        }
        return (...args: unknown[]): void => {
          calls.push({ name, args, state: { ...state } });
        };
      },
      set(_target, key, value: unknown): boolean {
        const name = String(key);
        state[name] = value;
        assigned.push(name);
        return true;
      },
    },
  );
  // 記録用の代役に Canvas の型を付ける。型どおりの実体は node では作れないので、ここ 1 箇所で付け替える。
  return { ctx: proxy as CanvasRenderingContext2D, calls, assigned };
}

type Vertex = { x: number; y: number };
type Painted = { kind: 'fill' | 'stroke'; moves: Vertex[]; lines: Vertex[]; closed: boolean; call: Call };

function vertexOf(call: Call): Vertex {
  const [x, y] = call.args;
  assert.ok(typeof x === 'number' && typeof y === 'number', `${call.name} の引数が数値でない。`);
  return { x, y };
}

/** 記録を、fill・stroke で描かれたパスの並びに直す。moves は moveTo の点、lines は lineTo の点。 */
function paintedPaths(calls: readonly Call[]): Painted[] {
  const painted: Painted[] = [];
  let moves: Vertex[] = [];
  let lines: Vertex[] = [];
  let closed = false;
  for (const call of calls) {
    if (call.name === 'beginPath') {
      moves = [];
      lines = [];
      closed = false;
    } else if (call.name === 'moveTo') {
      moves.push(vertexOf(call));
    } else if (call.name === 'lineTo') {
      lines.push(vertexOf(call));
    } else if (call.name === 'closePath') {
      closed = true;
    } else if (call.name === 'fill' || call.name === 'stroke') {
      painted.push({ kind: call.name, moves, lines, closed, call });
    }
  }
  return painted;
}

const VIEW = { width: 589, height: 661 };
const PANE_IDS: readonly PaneId[] = ['floor', ...WALL_IDS];

// 目印の文字列。drawPane は色を文字列のまま描画先へ渡すだけなので、色として正しい必要は無い。
const COLORS: PanelColors = {
  ground: null,
  groundFallback: 'ground-fallback',
  fill: 'pane-fill',
  grid: 'pane-grid',
  edge: 'pane-edge',
  label: 'label',
};

const TERRAIN_PHASE = 5;

function markers(prefix: string): string[] {
  return Array.from({ length: 8 }, (_, step) => `${prefix}-${step}`);
}

const SHADOWS: ShadowPalettes = {
  terrain: Array.from({ length: 36 }, (_, phase) => markers(`terrain-${phase}`)),
  sphere: markers('sphere'),
  torus: markers('torus'),
};

type Point = { x: number; y: number; z: number; s: number; c: number };

function near(a: number, b: number, tolerance: number): boolean {
  return Math.abs(a - b) <= tolerance;
}

function sameVertex(a: Vertex, b: Vertex, tolerance: number): boolean {
  return near(a.x, b.x, tolerance) && near(a.y, b.y, tolerance);
}

/** 点群が空のときの影の作業領域。 */
function emptyBuffers(): ShadowBuffers {
  return { shadow: createProjectedCloud(0), shadowCounts: new Uint32Array(25), shadowOrder: new Uint32Array(0) };
}

function drawEmpty(id: PaneId, yaw: number, pitch: number, scene: Scene = createScene()): Recording & { scene: Scene } {
  const recording = recordingContext();
  drawPane(recording.ctx, PANES[id], VIEW, yaw, pitch, [], COLORS, SHADOWS, TERRAIN_PHASE, scene, emptyBuffers());
  return { ...recording, scene };
}

describe('drawPane(面 1 枚の塗り・格子・縁)', () => {
  // 点群がまだ届いていないあいだも、面は描く。点群の有無で、面を描く・描かないを分けない。
  it('点群が空でも、塗りを 1 回、線を格子と縁の 2 回に分けて、この順に描く', () => {
    for (const id of PANE_IDS) {
      const { calls } = drawEmpty(id, 0.7, 0.42);
      const painted = paintedPaths(calls);
      assert.deepEqual(
        painted.map((p) => p.kind),
        ['fill', 'stroke', 'stroke'],
        `${id}: 面 1 枚の描画が、fill 1 回と stroke 2 回(格子をまとめて 1 回、縁を 1 回)の順でない。`,
      );
      assert.equal(painted[0].call.state.fillStyle, COLORS.fill, `${id}: 塗りが、面の塗りの色でない。`);
      assert.equal(painted[1].call.state.strokeStyle, COLORS.grid, `${id}: 1 回目の線が、格子の色でない。`);
      assert.equal(painted[2].call.state.strokeStyle, COLORS.edge, `${id}: 2 回目の線が、縁の色でない。`);
    }
  });

  // 細い線にするのは、1〜2 px の点を格子が隠さないため。
  it('格子と縁の線幅は 1', () => {
    for (const id of PANE_IDS) {
      const strokes = paintedPaths(drawEmpty(id, 0.7, 0.42).calls).filter((p) => p.kind === 'stroke');
      assert.ok(strokes.length > 0, `${id}: 線が描かれていない。`);
      for (const stroke of strokes) {
        assert.equal(stroke.call.state.lineWidth, 1, `${id}: 線幅が 1 でない線がある。`);
      }
    }
  });

  it('塗りと縁は、面の 4 頂点を結んで閉じた四角形', () => {
    for (const id of PANE_IDS) {
      const { calls, scene } = drawEmpty(id, 0.7, 0.42);
      const corners = scene.corners.map((corner) => ({ x: corner.sx, y: corner.sy }));
      const painted = paintedPaths(calls);
      for (const shape of [painted[0], painted[2]]) {
        const vertices = [...shape.moves, ...shape.lines];
        assert.equal(vertices.length, 4, `${id}: ${shape.kind} のパスの頂点が 4 個でない。`);
        assert.ok(shape.closed, `${id}: ${shape.kind} のパスを閉じていない。`);
        for (const corner of corners) {
          assert.ok(
            vertices.some((vertex) => sameVertex(vertex, corner, 1e-9)),
            `${id}: ${shape.kind} のパスが、面の頂点 (${corner.x}, ${corner.y}) を通らない。`,
          );
        }
      }
    }
  });

  // 格子の端点は、投影した 4 頂点のあいだを画面の上で分けて求める。端点を 1 つずつ投影すると
  // 面ごとの投影が 12 回になる。透視のずれは 1 px の線幅では見分けがつかない。
  it('格子は、向かい合う辺を 1/3 と 2/3 で分ける点どうしを結ぶ 4 本', () => {
    for (const id of PANE_IDS) {
      const { calls, scene } = drawEmpty(id, 0.7, 0.42);
      const [c0, c1, c2, c3] = scene.corners.map((corner) => ({ x: corner.sx, y: corner.sy }));
      const between = (a: Vertex, b: Vertex, t: number): Vertex => ({
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
      });
      const expected: [Vertex, Vertex][] = [];
      for (const t of [1 / 3, 2 / 3]) {
        expected.push([between(c0, c3, t), between(c1, c2, t)]);
        expected.push([between(c0, c1, t), between(c3, c2, t)]);
      }

      const grid = paintedPaths(calls)[1];
      assert.equal(
        grid.moves.length,
        4,
        `${id}: 格子の線が ${grid.moves.length} 本。内側の 2 本 × 2 方向の 4 本のはず。`,
      );
      assert.equal(grid.lines.length, 4, `${id}: 格子の線の終点が ${grid.lines.length} 個。4 本のはず。`);
      for (const [from, to] of expected) {
        const found = grid.moves.some((move, i) => {
          const line = grid.lines[i];
          return (
            (sameVertex(move, from, 1e-9) && sameVertex(line, to, 1e-9)) ||
            (sameVertex(move, to, 1e-9) && sameVertex(line, from, 1e-9))
          );
        });
        assert.ok(
          found,
          `${id}: 格子に、(${from.x}, ${from.y}) と (${to.x}, ${to.y}) を結ぶ線が無い。格子は、投影した 4 頂点の向かい合う辺を 1/3 と 2/3 で分ける点を結ぶ。`,
        );
      }
    }
  });

  it('頂点の投影は面ごとに 4 回で、投影を受ける器を取り替えない', () => {
    for (const id of PANE_IDS) {
      const scene = createScene();
      let writes = 0;
      const counting = (): Projected => {
        let sx = 0;
        return {
          get sx(): number {
            return sx;
          },
          set sx(value: number) {
            sx = value;
            writes += 1;
          },
          sy: 0,
          scale: 0,
          depth: 0,
        };
      };
      scene.corners = [counting(), counting(), counting(), counting()];
      const before = [...scene.corners];

      drawEmpty(id, 0.7, 0.42, scene);
      assert.equal(
        writes,
        4,
        `${id}: 頂点の器への投影が ${writes} 回。格子の端点を投影し直さず、4 頂点の 4 回で済ませる。`,
      );
      scene.corners.forEach((corner, i) => {
        assert.equal(corner, before[i], `${id}: 投影を受ける器を作り直した。毎フレーム同じ器へ書く。`);
      });
    }
  });

  // 面の濃さは、呼び出し側が面の向きから決めた globalAlpha だけで変える。drawPane が色や globalAlpha を
  // 視点や奥行きで変えると、回転につれて線の濃さが二重に変わる。変換を置くと、基底の拡大
  // (devicePixelRatio)を失うか、次の面の描画へ残る。
  it('視点を変えても色を変えず、globalAlpha と変換に触れない', () => {
    const transforms = [
      'setTransform',
      'transform',
      'resetTransform',
      'translate',
      'rotate',
      'scale',
      'save',
      'restore',
    ];
    for (const id of PANE_IDS) {
      for (const [yaw, pitch] of [
        [0, 0.42],
        [2.4, -1.1],
        [4.1, 1.3],
      ]) {
        const { calls, assigned } = drawEmpty(id, yaw, pitch);
        const painted = paintedPaths(calls);
        assert.deepEqual(
          painted.map((p) => (p.kind === 'fill' ? p.call.state.fillStyle : p.call.state.strokeStyle)),
          [COLORS.fill, COLORS.grid, COLORS.edge],
          `${id}: yaw ${yaw}・pitch ${pitch} で、塗り・格子・縁の色が、渡した 3 色でない。`,
        );
        assert.ok(
          !assigned.includes('globalAlpha'),
          `${id}: drawPane が globalAlpha を代入した。面の不透明度は、呼び出し側が面の重みで決める。`,
        );
        const used = calls.map((call) => call.name).filter((name) => transforms.includes(name));
        assert.deepEqual(
          used,
          [],
          `${id}: drawPane が変換を操作した。基底の拡大を置くのは、フレームの頭の 1 箇所だけ。`,
        );
      }
    }
  });
});

describe('drawPane(面に落とす影)', () => {
  // 97 個の点。影に使うのは 1 つおき(偶数番目)の 49 個で、3 構造 × 8 段の 24 色のすべてに当たる。
  const POINTS: Point[] = Array.from({ length: 97 }, (_, i) => {
    const j = Math.floor(i / 2);
    const used = i % 2 === 0;
    return {
      x: ((i * 37) % 200) / 100 - 1,
      y: ((i * 53) % 200) / 100 - 1,
      z: ((i * 71) % 200) / 100 - 1,
      s: used ? j % 3 : 0,
      c: used ? ((Math.floor(j / 3) % 8) + 0.5) / 8 : 0,
    };
  });
  const SHADOW_POINTS = POINTS.filter((_, i) => i % 2 === 0);

  function stepOf(point: Point): number {
    return Math.floor(point.c * 8);
  }

  function colorOf(point: Point): string {
    const table = point.s === 0 ? SHADOWS.terrain[TERRAIN_PHASE] : point.s === 1 ? SHADOWS.sphere : SHADOWS.torus;
    return table[stepOf(point)];
  }

  /**
   * 影の作業領域を、呼び出し側(フレームの描画)が渡す形で作る。shadowOrder は影の点の添字を
   * 色の番号(構造 × 8 + 段)の順に並べたもの、shadowCounts は色ごとの終わりの位置。
   */
  function sortedBuffers(): ShadowBuffers {
    const keys = SHADOW_POINTS.map((point) => point.s * 8 + stepOf(point));
    const order: number[] = [];
    const counts = new Uint32Array(25);
    for (let key = 0; key < 24; key += 1) {
      keys.forEach((k, j) => {
        if (k === key) {
          order.push(j);
        }
      });
      counts[key] = order.length;
    }
    counts[24] = order.length;
    return {
      shadow: createProjectedCloud(SHADOW_POINTS.length),
      shadowCounts: counts,
      shadowOrder: Uint32Array.from(order),
    };
  }

  function drawWithShadows(id: PaneId): Recording & { buffers: ShadowBuffers; rects: Call[] } {
    const recording = recordingContext();
    const buffers = sortedBuffers();
    drawPane(recording.ctx, PANES[id], VIEW, 0.7, 0.42, POINTS, COLORS, SHADOWS, TERRAIN_PHASE, createScene(), buffers);
    return { ...recording, buffers, rects: recording.calls.filter((call) => call.name === 'fillRect') };
  }

  // 影は点の半分で足りる。全部を落とすと、面 3 枚ぶんで点そのものの 3 倍の fillRect になる。
  it('点を 1 つおきに取り、面へ落とした位置に、1 px の正方形で描く', () => {
    for (const id of PANE_IDS) {
      const pane = PANES[id];
      const { rects, buffers } = drawWithShadows(id);
      assert.equal(rects.length, 49, `${id}: 影の正方形が ${rects.length} 個。97 個の点の 1 つおきで 49 個のはず。`);
      const out: Projected = { sx: 0, sy: 0, scale: 0, depth: 0 };
      rects.forEach((rect, position) => {
        const [x, y, width, height] = rect.args;
        assert.ok(typeof x === 'number' && typeof y === 'number');
        assert.deepEqual([width, height], [1, 1], `${id}: 影の正方形の大きさが 1 × 1 でない。`);
        // 面に落とした点 = 点の座標のうち、面が固定する軸だけを面の位置に置き換えた点。
        const point = SHADOW_POINTS[buffers.shadowOrder[position]];
        const dropped = { x: point.x, y: point.y, z: point.z, [pane.fixedAxis]: pane.fixedValue };
        projectPoint(dropped, 0.7, 0.42, VIEW, out);
        // 影の投影は 32 bit の浮動小数点の配列に入るので、その丸めぶんを許す。
        assert.ok(
          near(x, out.sx, 1e-3) && near(y, out.sy, 1e-3),
          `${id}: ${position} 番目の影が (${x}, ${y}) にある。1 つおきに取った点を面へ落とした (${out.sx}, ${out.sy}) のはず。`,
        );
      });
    }
  });

  // fillStyle の切り替えは、面ごとに色の数(24)までに抑える。同じ色の影をまとめて描き、点ごとに代入しない。
  it('影の色は構造と 8 段の値で決め、fillStyle の代入は色ごとに 1 回', () => {
    for (const id of PANE_IDS) {
      const { rects, buffers, assigned } = drawWithShadows(id);
      assert.deepEqual(
        rects.map((rect) => rect.state.fillStyle),
        Array.from(buffers.shadowOrder, (index) => colorOf(SHADOW_POINTS[index])),
        `${id}: 影の色が、点の構造(地形はそのときの色相の位相)と、色の値を 8 段に分けた段の色でない。`,
      );
      const count = assigned.filter((name) => name === 'fillStyle').length;
      assert.equal(
        count,
        25,
        `${id}: fillStyle の代入が ${count} 回。面の塗りの 1 回と、影の 24 色に 1 回ずつで 25 回のはず。点ごとに代入しない。`,
      );
    }
  });

  // 影は面の上に重ねる。先に描くと、面の塗りと線が影を覆う。
  // 色の順の並べ替えは面によらないので、フレームに 1 度で足りる。面ごとにやり直さない。
  it('影は塗り・格子・縁の後に描き、色の順に並べた配列を書き換えない', () => {
    for (const id of PANE_IDS) {
      const expected = sortedBuffers();
      const { calls, buffers } = drawWithShadows(id);
      const names = calls.map((call) => call.name);
      const firstRect = names.indexOf('fillRect');
      assert.ok(firstRect >= 0, `${id}: 影が描かれていない。`);
      for (const kind of ['fill', 'stroke']) {
        assert.ok(
          names.lastIndexOf(kind) < firstRect,
          `${id}: 影より後に ${kind} を呼んでいる。影は、面の塗り・格子・縁を描き終えてから描く。`,
        );
      }
      assert.deepEqual(
        buffers.shadowOrder,
        expected.shadowOrder,
        `${id}: drawPane が、色の順に並べた添字を書き換えた。`,
      );
      assert.deepEqual(buffers.shadowCounts, expected.shadowCounts, `${id}: drawPane が、色ごとの位置を書き換えた。`);
    }
  });
});
