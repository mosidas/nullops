import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildRamp } from './palette.ts';

describe('点の色の表の不透明度', () => {
  // 点は奥行きの順に並べ替えずに描くので、奥の帯を薄く、手前の帯を濃くして前後を見分けさせる。
  // 既存のテストは、色文字列の不透明度を定数 BAND_ALPHA と比べるので、定数を変えても通る。
  // 濃さを変えるときは、奥の点が手前の点を覆って読めなくならないかを画面で見てから、この数値を直す。
  it('色文字列に焼き込む不透明度が、奥・中・手前の帯で 0.45・0.7・1.0', () => {
    const ramp = buildRamp([
      { r: 0, g: 0, b: 0 },
      { r: 255, g: 255, b: 255 },
    ]);

    const alphaOf = (color: string): number => {
      const m = /,\s*([0-9.]+)\)$/.exec(color);
      assert.ok(m !== null, `色文字列の末尾から不透明度を読み取れない: ${color}`);
      return Number(m[1]);
    };
    // 帯の中では全段が同じ不透明度なので、帯ごとに値の種類へ畳む。
    const alphasPerBand = ramp.map((band) => [...new Set(band.map(alphaOf))]);

    assert.deepEqual(
      alphasPerBand,
      [[0.45], [0.7], [1]],
      '帯ごとの不透明度が、奥 0.45・中 0.7・手前 1.0 でない(帯の数が 3 でない場合もここで失敗する)',
    );
  });
});
