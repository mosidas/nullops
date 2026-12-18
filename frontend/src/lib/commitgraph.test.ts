import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  commitLaneX,
  commitRowLayout,
  commitRowY,
  laneAlpha,
  MAX_COMMITS,
  mergeCommits,
  planCommitFrame,
  type TextMeasurer,
  truncateToWidth,
  visibleCommitCount,
} from './commitgraph.ts';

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

type Commit = { seq: number; lane: number; parents: number[]; from?: string };

/** Seq が from から to までの、主線だけの履歴を新しい順で作る。 */
function mainLine(from: number, to: number): Commit[] {
  const out: Commit[] = [];
  for (let seq = to; seq >= from; seq -= 1) {
    out.push({ seq, lane: 0, parents: seq > 1 ? [seq - 1] : [] });
  }
  return out;
}

describe('mergeCommits', () => {
  // 購読を先に始めるので、スナップショットの応答には、購読で届いたものと同じコミットが入りうる。
  it('購読とスナップショットのコミットを Seq で併合し、同じ Seq を 1 件だけ残す', () => {
    const subscribed: Commit[] = [
      { seq: 6, lane: 0, parents: [5], from: 'subscribe' },
      { seq: 5, lane: 0, parents: [4], from: 'subscribe' },
    ];
    const snapshot = mainLine(1, 5).map((c) => ({ ...c, from: 'snapshot' }));
    const merged = mergeCommits(subscribed, snapshot);
    assert.deepEqual(
      merged.map((c) => c.seq),
      [6, 5, 4, 3, 2, 1],
    );
    // 同じ Seq は incoming の側(ここではスナップショット)が残る。
    assert.equal(merged.find((c) => c.seq === 5)?.from, 'snapshot');
  });

  it('新しい順に並べ、上限の 120 件を超えたら古い側を捨てる', () => {
    assert.equal(MAX_COMMITS, 120);
    const atLimit = mergeCommits([], mainLine(1, 120));
    assert.equal(atLimit.length, 120);
    assert.equal(atLimit.at(-1)?.seq, 1);

    const over = mergeCommits(mainLine(1, 120), [{ seq: 121, lane: 0, parents: [120] }]);
    assert.equal(over.length, 120);
    assert.equal(over[0].seq, 121);
    assert.equal(over.at(-1)?.seq, 2);
  });
});

describe('planCommitFrame の行', () => {
  const VIEW = { width: 325, height: 160 };

  it('枠に収まる件数(高さ ÷ 行の高さ)だけ描き、履歴がそれより少なければ全件を描く', () => {
    const rows = Math.floor(VIEW.height / commitRowLayout(VIEW, 1).rowHeight);
    assert.equal(rows, 10);
    const many = planCommitFrame(VIEW, mainLine(1, 30));
    assert.equal(many.count, rows);
    assert.equal(many.dots.length, rows);

    const few = planCommitFrame(VIEW, mainLine(1, 3));
    assert.equal(few.count, 3);
    assert.equal(few.dots.length, 3);
  });

  it('描く行はすべて枠の内側にある', () => {
    for (const view of [VIEW, { width: 325, height: 167 }, { width: 240, height: 33 }]) {
      const frame = planCommitFrame(view, mainLine(1, 120));
      for (const dot of frame.dots) {
        assert.ok(dot.y > 0 && dot.y < view.height, `view=${JSON.stringify(view)} y=${dot.y}`);
      }
      // 次の 1 行を足すと枠からはみ出す。
      assert.ok(commitRowY(frame.count, frame.layout) + frame.layout.rowHeight / 2 > view.height);
    }
  });

  // 枠が 1 行の高さより低くても 0 件にはしない(visibleCommitCount が 1 に切り上げる)。
  it('枠が 1 行の高さより低いときも、最新の 1 件を描く', () => {
    const frame = planCommitFrame({ width: 325, height: 8 }, mainLine(1, 5));
    assert.equal(frame.count, 1);
  });

  it('新しい順の配列の 0 番目を上端に置き、添字が進むほど下へ並べる', () => {
    const commits = mergeCommits([], mainLine(1, 30));
    const frame = planCommitFrame(VIEW, commits);
    for (let i = 1; i < frame.count; i += 1) {
      assert.ok(frame.dots[i].y > frame.dots[i - 1].y, `行 ${i}`);
      assert.ok(commits[i].seq < commits[i - 1].seq, `行 ${i}`);
    }
    assert.equal(frame.dots[0].y, commitRowY(0, frame.layout));
  });
});

describe('planCommitFrame の点と線', () => {
  const VIEW = { width: 325, height: 160 };

  // 新しい順。6 は 5(レーン 0)と 4(レーン 1)を親に持つマージ、4 は 2 から枝分かれした。
  const HISTORY: readonly Commit[] = [
    { seq: 6, lane: 0, parents: [5, 4] },
    { seq: 5, lane: 0, parents: [3] },
    { seq: 4, lane: 1, parents: [2] },
    { seq: 3, lane: 0, parents: [2] },
    { seq: 2, lane: 0, parents: [1] },
    { seq: 1, lane: 0, parents: [] },
  ];

  it('各コミットの点を、そのレーンの列に置く。レーンが大きいほど右の列になる', () => {
    const frame = planCommitFrame(VIEW, HISTORY);
    HISTORY.forEach((commit, i) => {
      assert.equal(frame.dots[i].x, commitLaneX(commit.lane, frame.layout), `seq=${commit.seq}`);
      assert.equal(frame.dots[i].y, commitRowY(i, frame.layout), `seq=${commit.seq}`);
    });
    assert.ok(frame.dots[2].x > frame.dots[0].x);
  });

  it('親ごとに 1 本、子の点から親の点へ線を引く', () => {
    const frame = planCommitFrame(VIEW, HISTORY);
    const dot = (seq: number) => frame.dots[HISTORY.findIndex((c) => c.seq === seq)];
    const expected = [
      [6, 5],
      [6, 4],
      [5, 3],
      [4, 2],
      [3, 2],
      [2, 1],
    ].map(([child, parent]) => ({
      fromX: dot(child).x,
      fromY: dot(child).y,
      toX: dot(parent).x,
      toY: dot(parent).y,
    }));
    assert.deepEqual(
      frame.edges.map(({ fromX, fromY, toX, toY }) => ({ fromX, fromY, toX, toY })),
      expected,
    );
  });

  it('描く範囲の外にある親へは線を引かない', () => {
    // 3 行しか入らない枠。4 の親 2 と、3 の親 2 は範囲の外。
    const view = { width: 325, height: 48 };
    const frame = planCommitFrame(view, HISTORY);
    assert.equal(frame.count, 3);
    assert.deepEqual(
      frame.edges.map((e) => [e.fromY, e.toY]),
      [
        [commitRowY(0, frame.layout), commitRowY(1, frame.layout)],
        [commitRowY(0, frame.layout), commitRowY(2, frame.layout)],
      ],
    );
  });

  // 列の幅は描く範囲のコミットが使うレーンの数で決める。範囲の外の枝のレーンで、文字の領域を削らない。
  it('列の配置は、描く範囲のコミットが使うレーンの数で決める', () => {
    const view = { width: 325, height: 48 };
    const history: Commit[] = [
      { seq: 5, lane: 0, parents: [4] },
      { seq: 4, lane: 0, parents: [3] },
      { seq: 3, lane: 0, parents: [2] },
      { seq: 2, lane: 3, parents: [1] },
      { seq: 1, lane: 0, parents: [] },
    ];
    const frame = planCommitFrame(view, history);
    assert.deepEqual(frame.layout, commitRowLayout(view, 1));

    const wide = planCommitFrame(view, [{ seq: 6, lane: 2, parents: [5] }, ...history]);
    assert.deepEqual(wide.layout, commitRowLayout(view, 3));
  });
});

describe('レーンの濃さ', () => {
  it('レーン 0 を、ほかのどのレーンより高い不透明度で描く', () => {
    for (const lane of [1, 2, 3]) {
      assert.ok(laneAlpha(0) > laneAlpha(lane), `lane=${lane}`);
    }
  });

  it('点はそのコミットのレーン、線は子と親の小さいほうのレーンの濃さで描く', () => {
    const history: Commit[] = [
      { seq: 3, lane: 0, parents: [2] },
      { seq: 2, lane: 1, parents: [1] },
      { seq: 1, lane: 0, parents: [] },
    ];
    const frame = planCommitFrame({ width: 325, height: 160 }, history);
    assert.deepEqual(
      frame.dots.map((d) => d.lane),
      [0, 1, 0],
    );
    // 3(レーン 0)→ 2(レーン 1)、2(レーン 1)→ 1(レーン 0)。どちらも主線に触れる線。
    assert.deepEqual(
      frame.edges.map((e) => e.lane),
      [0, 0],
    );
  });
});

describe('truncateToWidth', () => {
  // 1 文字 6 px の等幅を模す。
  const MONO: TextMeasurer = { measureText: (text) => ({ width: text.length * 6 }) };
  // 文字ごとに幅が違う場合。等幅のフォントが解決できなかったときに当たる。
  const PROPORTIONAL: TextMeasurer = {
    measureText: (text) => ({ width: [...text].reduce((sum, ch) => sum + (ch === 'W' ? 11 : ch === '.' ? 3 : 5), 0) }),
  };

  it('幅に収まる文字列は、そのまま返す', () => {
    assert.equal(truncateToWidth(MONO, 'feature/login', 13 * 6), 'feature/login');
  });

  it('幅を超える文字列は、印 ... を付けて幅に収まる最も長い先頭で切る', () => {
    for (const measurer of [MONO, PROPORTIONAL]) {
      const text = 'fix: WWW retry the flaky upload step';
      for (let max = 30; max < measurer.measureText(text).width; max += 7) {
        const cut = truncateToWidth(measurer, text, max);
        assert.ok(cut.endsWith('...'), `max=${max} cut=${cut}`);
        const kept = cut.slice(0, -3);
        assert.ok(text.startsWith(kept), `max=${max} cut=${cut}`);
        assert.ok(measurer.measureText(cut).width <= max, `max=${max} cut=${cut}`);
        // 1 文字多く残すと幅を超える。
        const longer = `${text.slice(0, kept.length + 1)}...`;
        assert.ok(measurer.measureText(longer).width > max, `max=${max} cut=${cut}`);
      }
    }
  });

  it('幅が 0 以下か、印すら収まらないときは空文字を返す', () => {
    assert.equal(truncateToWidth(MONO, 'release', 0), '');
    assert.equal(truncateToWidth(MONO, 'release', -5), '');
    // 印 ... は 18 px。1 文字と印で 24 px なので、23 px では何も描かない。
    assert.equal(truncateToWidth(MONO, 'release', 23), '');
    assert.equal(truncateToWidth(MONO, 'release', 24), 'r...');
  });
});
