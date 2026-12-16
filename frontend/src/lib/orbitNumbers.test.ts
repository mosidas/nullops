import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { advanceOrbit, beginDrag, createOrbit, dragBy, endDrag, type Orbit } from './orbit.ts';
import { SCATTER_PITCH } from './project.ts';

// 視点の速さ・限界・時間を、数値で固定する。orbit.test.ts は期待値を orbit.ts の定数の式で
// 書くので、定数を書き換えても通るものが多い。操作の手ごたえ(1 px で何 rad 回るか、どこで止まるか、
// 毎秒何 rad 回るか、何 ms で戻るか)は画面の設計で決めた値なので、ここでは関数を呼んだ結果を数値と比べる。

const TOLERANCE = 1e-12;

/** ドラッグ中の視点を作る。 */
function draggingOrbit(): Orbit {
  const orbit = createOrbit();
  beginDrag(orbit);
  return orbit;
}

/** 縦へ `dyPx` 動かしてから離した視点(ピッチの復帰が始まった状態)を作る。 */
function releasedOrbit(dyPx: number): Orbit {
  const orbit = draggingOrbit();
  dragBy(orbit, 0, dyPx);
  endDrag(orbit);
  return orbit;
}

/** 100 ms のフレームを `count` 回進める。100 ms は 1 フレームとして扱う上限で、切り詰めに掛からない。 */
function advanceFrames(orbit: Orbit, count: number): void {
  for (let i = 0; i < count; i += 1) {
    advanceOrbit(orbit, 100);
  }
}

describe('ドラッグの回転量', () => {
  it('横へ 100 px 動かすと、ヨーが 1 rad 増える', () => {
    const orbit = draggingOrbit();
    dragBy(orbit, 100, 0);
    assert.ok(
      Math.abs(orbit.yaw - 1) < TOLERANCE,
      `横 100 px でヨーが ${orbit.yaw} rad 増えた。1 px あたり 0.01 rad のはず。`,
    );
  });

  it('縦へ 50 px 動かすと、ピッチが 0.5 rad 増える', () => {
    const orbit = draggingOrbit();
    const before = orbit.pitch;
    dragBy(orbit, 0, 50);
    assert.ok(
      Math.abs(orbit.pitch - before - 0.5) < TOLERANCE,
      `縦 50 px でピッチが ${orbit.pitch - before} rad 増えた。1 px あたり 0.01 rad のはず。`,
    );
  });

  // 真上・真下(±π/2)まで回すと奥行きが消えて画が反転して見えるので、手前の ±1.45 rad で止める。
  it('ピッチは +1.45 rad と -1.45 rad で止まる', () => {
    const orbit = draggingOrbit();
    dragBy(orbit, 0, 100000);
    assert.equal(orbit.pitch, 1.45, '下へ大きく動かしたときのピッチの上限が 1.45 rad でない。');
    dragBy(orbit, 0, -200000);
    assert.equal(orbit.pitch, -1.45, '上へ大きく動かしたときのピッチの下限が -1.45 rad でない。');
  });
});

describe('自動回転の速さ', () => {
  it('1 秒でヨーが 0.24 rad 増える', () => {
    const orbit = createOrbit();
    advanceFrames(orbit, 10);
    assert.ok(Math.abs(orbit.yaw - 0.24) < TOLERANCE, `1 秒でヨーが ${orbit.yaw} rad 増えた。毎秒 0.24 rad のはず。`);
  });

  // ドラッグを離した直後から、ピッチを戻しているあいだも同じ速さで回る。待ち時間や減速を入れない。
  it('ピッチを戻しているあいだも、1 秒でヨーが 0.24 rad 増える', () => {
    const orbit = releasedOrbit(60);
    const before = orbit.yaw;
    advanceFrames(orbit, 10);
    assert.notEqual(
      orbit.pitch,
      SCATTER_PITCH,
      '1 秒の時点でピッチの復帰が終わっていて、復帰中の速さを見られていない。',
    );
    assert.ok(
      Math.abs(orbit.yaw - before - 0.24) < TOLERANCE,
      `復帰中の 1 秒でヨーが ${orbit.yaw - before} rad 増えた。毎秒 0.24 rad のはず。`,
    );
  });

  // 最小化などで描画が止まると、復帰した最初のフレームの経過時間が数秒になる。
  // そのまま進めると点群が一気に回り、ピッチの復帰も見えないうちに終わる。
  it('長く止まった後の 1 フレームは、100 ms ぶんだけ進める', () => {
    const orbit = releasedOrbit(60);
    const before = orbit.yaw;
    advanceOrbit(orbit, 5000);
    assert.ok(
      Math.abs(orbit.yaw - before - 0.024) < TOLERANCE,
      `5000 ms の 1 フレームでヨーが ${orbit.yaw - before} rad 増えた。100 ms ぶんの 0.024 rad のはず。`,
    );
    assert.notEqual(
      orbit.pitch,
      SCATTER_PITCH,
      '5000 ms の 1 フレームでピッチの復帰が終わった。復帰の時間も 100 ms ぶんだけ進める。',
    );
  });
});

describe('ドラッグを離した後のピッチの復帰', () => {
  // 途中の値(750 ms の時点の補間)は orbit.test.ts が見ている。ここでは、既定のピッチに着く時刻を見る。
  // 着く手前で既定のピッチへ揃えてしまうと、戻りの終わりで画が跳ぶ。
  it('離してから 1500 ms でちょうど既定のピッチに戻り、1499 ms ではまだ戻っていない', () => {
    const orbit = releasedOrbit(60);
    advanceFrames(orbit, 14);
    advanceOrbit(orbit, 99);
    assert.notEqual(
      orbit.pitch,
      SCATTER_PITCH,
      '1499 ms の時点で既定のピッチに戻っている。復帰には 1500 ms を掛ける。',
    );
    advanceOrbit(orbit, 1);
    assert.equal(orbit.pitch, SCATTER_PITCH, '1500 ms の時点で既定のピッチに戻っていない。復帰は 1500 ms で終える。');
  });

  // 戻る途中でつかみ直したとき、既定のピッチや離した時点の値へ跳ばない。
  it('戻る途中でドラッグを始めると、その時点のピッチから動かせる', () => {
    const orbit = releasedOrbit(50);
    advanceFrames(orbit, 2);
    const midway = orbit.pitch;
    assert.notEqual(midway, SCATTER_PITCH, '200 ms の時点で復帰が終わっていて、途中の値を取れていない。');

    beginDrag(orbit);
    dragBy(orbit, 0, 10);
    assert.ok(
      Math.abs(orbit.pitch - (midway + 0.1)) < TOLERANCE,
      `つかみ直して縦へ 10 px 動かしたピッチが ${orbit.pitch}。つかんだ時点の ${midway} から 0.1 rad 増えるはず。`,
    );
    const held = orbit.pitch;
    advanceOrbit(orbit, 100);
    assert.equal(orbit.pitch, held, 'ドラッグ中に復帰の続きが進んだ。');
  });
});

describe('視点の初期値', () => {
  // 既定のピッチは、床を上から見下ろす +0.42 rad。戻りの始点も同じ値にそろえ、
  // 最初のドラッグより前に復帰の補間が走っても、既定の画から外れないようにする。
  it('戻りの始点が、既定のピッチと同じ +0.42 rad', () => {
    assert.equal(createOrbit().returnFrom, 0.42, '初期の視点の、戻りの始点が +0.42 rad でない。');
  });
});
