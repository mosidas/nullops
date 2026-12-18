import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AXIS_NAME,
  ELEVATION_RANGE,
  elevationLabels,
  formatTick,
  isLabelDrawable,
  type Label,
  type LabelFrame,
  labelFrame,
  TICK_COUNT,
  tickValues,
} from './labels.ts';
import { PANES, type Vec3, WALL_IDS, wallWeights } from './panes.ts';
import { FILL, type Projected, SCATTER_PITCH } from './project.ts';

const VIEW = { width: 640, height: 480 };

function projected(): Projected {
  return { sx: 0, sy: 0, scale: 0, depth: 0 };
}

function scratch(): [Projected, Projected, Projected] {
  return [projected(), projected(), projected()];
}

function frame(): LabelFrame {
  return { a: 0, b: 0, c: 0, d: 0, e: 0, f: 0, shrink: 0 };
}

/** projectPoint と独立に、同じ投影の式を書き下してモデル座標を CSS px に落とす(FOCAL = 3.2)。 */
function manualProject(p: Vec3, yaw: number, pitch: number): { sx: number; sy: number; scale: number } {
  const x1 = p.x * Math.cos(yaw) + p.z * Math.sin(yaw);
  const z1 = -p.x * Math.sin(yaw) + p.z * Math.cos(yaw);
  const y2 = p.y * Math.cos(pitch) - z1 * Math.sin(pitch);
  const z2 = p.y * Math.sin(pitch) + z1 * Math.cos(pitch);
  const scale = 3.2 / (3.2 - z2);
  const radius = (Math.min(VIEW.width, VIEW.height) / 2) * FILL;
  return { sx: VIEW.width / 2 + x1 * scale * radius, sy: VIEW.height / 2 - y2 * scale * radius, scale };
}

function near(actual: number, expected: number, tol: number, message: string): void {
  assert.ok(Math.abs(actual - expected) <= tol, `${message}: ${actual} vs ${expected}`);
}

describe('tickValues / formatTick', () => {
  it('[-0.10, 2.08] を 3 等分した 4 値を昇順で返す', () => {
    const values = tickValues(ELEVATION_RANGE, TICK_COUNT);
    assert.equal(values.length, 4);
    for (let k = 0; k < 4; k += 1) near(values[k], -0.1 + (k * 2.18) / 3, 1e-9, `k=${k}`);
    for (let k = 1; k < 4; k += 1) assert.ok(values[k] > values[k - 1]);
  });

  it('小数第 2 位で書き、負の 0 を出さない', () => {
    assert.deepEqual(tickValues(ELEVATION_RANGE, TICK_COUNT).map(formatTick), ['-0.10', '0.63', '1.35', '2.08']);
    assert.equal(formatTick(-0.001), '0.00');
  });
});

describe('elevationLabels', () => {
  it('面ごとに目盛り 4 個と軸名 1 個の計 5 個を作る', () => {
    for (const wall of WALL_IDS) {
      const out = elevationLabels(wall, 'right', []);
      assert.equal(out.length, 5);
      assert.deepEqual(
        out.map((l) => l.kind),
        ['tick', 'tick', 'tick', 'tick', 'name'],
      );
      assert.deepEqual(
        out.map((l) => l.text),
        ['-0.10', '0.63', '1.35', '2.08', AXIS_NAME],
      );
      for (const l of out) assert.equal(l.pane, wall);
    }
  });

  it('錨は side 側の縦の辺から外側へ 0.06 離れ、目盛りは y = -1 + 2k/3、軸名は y = 0 に置く', () => {
    const pane = PANES.zNeg;
    const right = elevationLabels('zNeg', 'right', []);
    const left = elevationLabels('zNeg', 'left', []);
    for (let k = 0; k < 4; k += 1) {
      near(right[k].anchor.x, pane.origin.x + pane.along.x * 2.06, 1e-12, 'right x');
      near(left[k].anchor.x, pane.origin.x - pane.along.x * 0.06, 1e-12, 'left x');
      near(right[k].anchor.y, -1 + (2 * k) / 3, 1e-12, 'y');
      assert.equal(right[k].anchor.z, pane.origin.z);
    }
    assert.equal(right[4].anchor.y, 0);
    assert.equal(right[0].fontPx, 13);
    assert.equal(right[4].fontPx, 14);
    assert.equal(right[0].along, pane.along);
    assert.equal(right[0].up, pane.up);
  });

  it('out を空にしてから書き、同じ配列を返す', () => {
    const out: Label[] = [];
    elevationLabels('xNeg', 'right', out);
    const again = elevationLabels('xPos', 'right', out);
    assert.equal(again, out);
    assert.equal(out.length, 5);
    assert.equal(out[0].pane, 'xPos');
  });
});

describe('labelFrame', () => {
  const eps = 0.01;

  it('a・b は along の微分の単位ベクトル × k、c・d は up の微分の単位ベクトルの符号反転 × k', () => {
    const [label] = elevationLabels('zNeg', 'right', []);
    const out = labelFrame(label, 0, SCATTER_PITCH, VIEW, 1, scratch(), frame());
    const o = manualProject(label.anchor, 0, SCATTER_PITCH);
    const a = manualProject({ x: label.anchor.x + eps, y: label.anchor.y, z: label.anchor.z }, 0, SCATTER_PITCH);
    const u = manualProject({ x: label.anchor.x, y: label.anchor.y + eps, z: label.anchor.z }, 0, SCATTER_PITCH);
    const ax = (a.sx - o.sx) / eps;
    const ay = (a.sy - o.sy) / eps;
    const ux = (u.sx - o.sx) / eps;
    const uy = (u.sy - o.sy) / eps;
    const la = Math.hypot(ax, ay);
    const lu = Math.hypot(ux, uy);
    near(out.a, (ax / la) * o.scale, 1e-6, 'a');
    near(out.b, (ay / la) * o.scale, 1e-6, 'b');
    near(out.c, (-ux / lu) * o.scale, 1e-6, 'c');
    near(out.d, (-uy / lu) * o.scale, 1e-6, 'd');
  });

  it('e・f は錨の投影の sx・sy、shrink は |along の微分| / (scale × radius)', () => {
    const labels = elevationLabels('xPos', 'right', []);
    for (const label of labels) {
      const out = labelFrame(label, 0.7, SCATTER_PITCH, VIEW, 2, scratch(), frame());
      const o = manualProject(label.anchor, 0.7, SCATTER_PITCH);
      near(out.e, o.sx, 1e-9, 'e');
      near(out.f, o.sy, 1e-9, 'f');
      const a = manualProject(
        { x: label.anchor.x + label.along.x * eps, y: label.anchor.y, z: label.anchor.z + label.along.z * eps },
        0.7,
        SCATTER_PITCH,
      );
      const la = Math.hypot((a.sx - o.sx) / eps, (a.sy - o.sy) / eps);
      const radius = (Math.min(VIEW.width, VIEW.height) / 2) * FILL;
      near(out.shrink, la / (o.scale * radius), 1e-6, 'shrink');
    }
  });

  it('画像の高さ (0, fontPx × dpr) を (a, b, c, d) で写した長さが fontPx × scale になる。dpr = 1 と 2 の両方', () => {
    const labels = elevationLabels('zPos', 'right', []);
    for (const dpr of [1, 2]) {
      for (const label of labels) {
        const out = labelFrame(label, 2.4, SCATTER_PITCH, VIEW, dpr, scratch(), frame());
        const o = manualProject(label.anchor, 2.4, SCATTER_PITCH);
        const h = label.fontPx * dpr;
        const len = Math.hypot(out.c * h, out.d * h);
        near(len, label.fontPx * o.scale, 1e-6, `dpr=${dpr}`);
      }
    }
  });

  it('yaw を 1° 刻みで 1 周したとき、重みが正の面のラベルはすべて a ≥ 0', () => {
    const perWall = WALL_IDS.map((wall) => elevationLabels(wall, 'right', []));
    const weights = new Float64Array(4);
    const s = scratch();
    const out = frame();
    // 既定ピッチの反転(4.1)前後のどちらでも成り立つことを確かめる。
    for (const pitch of [-0.42, 0.42]) {
      for (let deg = 0; deg <= 360; deg += 1) {
        const yaw = (deg * Math.PI) / 180;
        wallWeights(yaw, weights);
        for (let w = 0; w < 4; w += 1) {
          if (weights[w] <= 0) continue;
          for (const label of perWall[w]) {
            labelFrame(label, yaw, pitch, VIEW, 1, s, out);
            assert.ok(out.a >= 0, `${WALL_IDS[w]} deg=${deg} pitch=${pitch} a=${out.a}`);
          }
        }
      }
    }
  });

  it('yaw を変えると a〜f の少なくとも 1 つが変わる', () => {
    const [label] = elevationLabels('zNeg', 'right', []);
    const at0 = labelFrame(label, 0, SCATTER_PITCH, VIEW, 1, scratch(), frame());
    const at5 = labelFrame(label, 0.5, SCATTER_PITCH, VIEW, 1, scratch(), frame());
    const changed = (['a', 'b', 'c', 'd', 'e', 'f'] as const).some((key) => at0[key] !== at5[key]);
    assert.ok(changed);
  });

  it('同じ引数につねに同じ値を書き、out と scratch をそのまま使う', () => {
    const [label] = elevationLabels('xNeg', 'right', []);
    const s = scratch();
    const out = frame();
    const first = labelFrame(label, 1.1, SCATTER_PITCH, VIEW, 2, s, out);
    assert.equal(first, out);
    const snapshot = { ...out };
    const [s0, s1, s2] = s;
    labelFrame(label, 1.1, SCATTER_PITCH, VIEW, 2, s, out);
    assert.deepEqual(out, snapshot);
    assert.equal(s[0], s0);
    assert.equal(s[1], s1);
    assert.equal(s[2], s2);
  });

  it('yaw・pitch が NaN のときは 0 とみなす', () => {
    const [label] = elevationLabels('zNeg', 'right', []);
    const nan = labelFrame(label, Number.NaN, Number.NaN, VIEW, 1, scratch(), frame());
    const zero = labelFrame(label, 0, 0, VIEW, 1, scratch(), frame());
    assert.deepEqual(nan, zero);
  });

  it('重み 0 の面(手前を向く面)では a が負になりうる。描画側はこれを描かない', () => {
    // zNeg は yaw = π で手前を向き(重み 0)、文字が鏡像になる向きに投影される。
    const [label] = elevationLabels('zNeg', 'right', []);
    const out = labelFrame(label, Math.PI, SCATTER_PITCH, VIEW, 1, scratch(), frame());
    assert.ok(out.a < 0);
  });
});

describe('isLabelDrawable', () => {
  // 描ける条件をすべて満たす変換。各検査で 1 つずつ崩す。
  const drawable = (): LabelFrame => ({ a: 0.5, b: 0, c: 0, d: -0.5, e: 0, f: 0, shrink: 0.8 });

  it('鏡像にならず、潰れず、8 px 以上のラベルは描く', () => {
    assert.equal(isLabelDrawable(drawable(), 13, 1), true);
  });

  it('a が負(鏡像)のラベルは描かない。a = 0 は描く', () => {
    assert.equal(isLabelDrawable({ ...drawable(), a: -1e-9 }, 13, 1), false);
    assert.equal(isLabelDrawable({ ...drawable(), a: 0 }, 13, 1), true);
  });

  it('shrink が 0.35 未満のラベルは描かない。0.35 ちょうどは描く', () => {
    assert.equal(isLabelDrawable({ ...drawable(), shrink: 0.3499 }, 13, 1), false);
    assert.equal(isLabelDrawable({ ...drawable(), shrink: 0.35 }, 13, 1), true);
  });

  it('fontPx × 錨の scale が 8 未満のラベルは描かない。8 ちょうどは描く', () => {
    assert.equal(isLabelDrawable(drawable(), 13, 7.99 / 13), false);
    assert.equal(isLabelDrawable(drawable(), 16, 0.5), true);
    assert.equal(isLabelDrawable(drawable(), 14, 0.5), false);
  });

  // 重み 0 の面は描画のループで飛ばすが、この判定だけでも鏡像を描かないことを見る。
  it('yaw = π で手前を向く面の鏡像のラベルは描かない', () => {
    const s = scratch();
    for (const label of elevationLabels('zNeg', 'right', [])) {
      const out = labelFrame(label, Math.PI, SCATTER_PITCH, VIEW, 1, s, frame());
      assert.equal(isLabelDrawable(out, label.fontPx, s[0].scale), false, label.text);
    }
  });

  it('yaw を 1° 刻みで 1 周したとき、重みが正の面のラベルは鏡像として捨てない', () => {
    const perWall = WALL_IDS.map((wall) => elevationLabels(wall, 'right', []));
    const weights = new Float64Array(4);
    const s = scratch();
    const out = frame();
    let checked = 0;
    for (let deg = 0; deg <= 360; deg += 1) {
      const yaw = (deg * Math.PI) / 180;
      wallWeights(yaw, weights);
      for (let w = 0; w < 4; w += 1) {
        if (weights[w] <= 0) continue;
        for (const label of perWall[w]) {
          labelFrame(label, yaw, SCATTER_PITCH, VIEW, 1, s, out);
          // 鏡像以外の 2 条件を満たすときだけ、描くかどうかが a で決まる。
          if (out.shrink < 0.35 || label.fontPx * s[0].scale < 8) continue;
          assert.equal(isLabelDrawable(out, label.fontPx, s[0].scale), true, `${WALL_IDS[w]} deg=${deg}`);
          checked += 1;
        }
      }
    }
    // 2 条件で全部を飛ばすと、この検査は何も見ないまま通る。
    assert.ok(checked > 360, `見たラベルが ${checked} 個しか無い`);
  });
});
