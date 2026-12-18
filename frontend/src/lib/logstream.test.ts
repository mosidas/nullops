import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MAX_LOG_LINES, mergeLogLines } from './logstream.ts';

type Line = { seq: number; text: string };

/** from から to までの Seq の行を昇順で作る。text でどちらの側から来た行かを見分ける。 */
function lines(from: number, to: number, text = 'base'): Line[] {
  const out: Line[] = [];
  for (let seq = from; seq <= to; seq += 1) {
    out.push({ seq, text });
  }
  return out;
}

function seqs(list: readonly Line[]): number[] {
  return list.map((line) => line.seq);
}

describe('mergeLogLines', () => {
  it('受信した行は、表示中の行より新しければ末尾に足される', () => {
    const shown = lines(1, 3);
    const received = { seq: 4, text: 'received' };
    const merged = mergeLogLines(shown, [received]);
    assert.deepEqual(seqs(merged), [1, 2, 3, 4]);
    assert.equal(merged.at(-1), received);
  });

  // 上限ちょうどでは 1 行も捨てない。上限を 1 つずらす誤りは、ここと次の検査のどちらかで落ちる。
  it('上限の 300 行ちょうどまでは捨てない', () => {
    assert.equal(MAX_LOG_LINES, 300);
    const merged = mergeLogLines(lines(1, 299), lines(300, 300));
    assert.equal(merged.length, 300);
    assert.equal(merged[0].seq, 1);
  });

  it('300 行を超えたら、古い側を捨てて最新の 300 行を残す', () => {
    const appended = mergeLogLines(lines(1, 300), lines(301, 301));
    assert.equal(appended.length, 300);
    assert.equal(appended[0].seq, 2);
    assert.equal(appended.at(-1)?.seq, 301);

    // スナップショットのように 1 度に多く届いても、残すのは Seq の大きい側の 300 行。
    const bulk = mergeLogLines([], lines(1, 500));
    assert.deepEqual(seqs(bulk), seqs(lines(201, 500)));
  });

  // 購読を先に始めるので、スナップショットの応答より前に、それより新しい行が届いていることがある。
  // パネルは、スナップショットの行を base に、受信済みの行を incoming に渡す。
  it('スナップショットと受信済みの行を Seq の昇順で併合し、重なった Seq は 1 行にする', () => {
    const snapshot = lines(1, 5, 'snapshot');
    const received = [
      { seq: 7, text: 'received' },
      { seq: 4, text: 'received' },
      { seq: 6, text: 'received' },
      { seq: 5, text: 'received' },
    ];
    const merged = mergeLogLines(snapshot, received);
    assert.deepEqual(seqs(merged), [1, 2, 3, 4, 5, 6, 7]);
  });

  it('同じ Seq は、incoming の側の行を残す', () => {
    const merged = mergeLogLines(lines(1, 3, 'base'), lines(2, 3, 'incoming'));
    assert.deepEqual(
      merged.map((line) => line.text),
      ['base', 'incoming', 'incoming'],
    );
  });

  // 表示中より古い Seq の行は、末尾ではなく Seq の位置に入る。
  it('表示中の行より古い Seq の行は、Seq の順の位置に入る', () => {
    const merged = mergeLogLines(
      [
        { seq: 1, text: 'a' },
        { seq: 3, text: 'c' },
      ],
      [{ seq: 2, text: 'b' }],
    );
    assert.deepEqual(seqs(merged), [1, 2, 3]);
  });

  // React の state の更新関数に渡すので、前の state を書き換えると、React が変化を見落とす。
  it('渡された配列を書き換えない', () => {
    const base = Object.freeze(lines(1, 300));
    const incoming = Object.freeze(lines(250, 310));
    assert.doesNotThrow(() => mergeLogLines(base, incoming));
  });
});
