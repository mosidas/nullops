import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

// 実行時のふるまいでなく、ソースの文字の並びを調べる検査である。Scatter3DPanel.tsx は React の部品で、
// node のテストからは読み込めず、1 フレームを描く関数もその中にある。ここでは、呼び出しや
// クラス名が「在るか・無いか・何箇所か」だけを見る。順や条件は、文字の並びからは決められないので見ない。

const PANEL = 'components/Scatter3DPanel.tsx';
const PANES = 'lib/scatterPanes.ts';

type SourceLine = { file: string; line: number; text: string };

/**
 * コメントを空白に置き換えたソースを、行に分けて返す。
 * コメントは「fillText を毎フレーム呼ばない」のように、禁じる語そのものを書くため、数えない。
 */
function readCode(file: string): SourceLine[] {
  const raw = readFileSync(fileURLToPath(new URL(`../${file}`, import.meta.url)), 'utf8');
  const withoutBlocks = raw.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '));
  return withoutBlocks.split('\n').map((text, i) => ({ file, line: i + 1, text: text.replace(/\/\/.*$/, '') }));
}

const PANEL_CODE = readCode(PANEL);
const PANES_CODE = readCode(PANES);
// 1 フレームのあいだに実行されるコード。フレームを描く関数と、そこから呼ぶ面 1 枚の描画。
const FRAME_CODE = [...PANEL_CODE, ...PANES_CODE];

function matching(lines: readonly SourceLine[], pattern: RegExp): SourceLine[] {
  return lines.filter((l) => pattern.test(l.text));
}

function listing(lines: readonly SourceLine[]): string {
  return lines.map((l) => `  ${l.file}:${l.line}: ${l.text.trim()}`).join('\n');
}

describe('走査の対象', () => {
  // 走査が空振りすると、「無いこと」を調べる検査がすべて通ってしまう。
  it('2 つのファイルから、コメントでない描画の呼び出しを読めている', () => {
    assert.ok(matching(PANEL_CODE, /\bdrawImage\(/).length > 0, `${PANEL} に drawImage( の呼び出しが見つからない。`);
    assert.ok(matching(PANES_CODE, /\bfillRect\(/).length > 0, `${PANES} に fillRect( の呼び出しが見つからない。`);
  });
});

describe('canvas の要素のクラス', () => {
  function canvasElement(): string {
    const elements = PANEL_CODE.map((l) => l.text)
      .join('\n')
      .match(/<canvas\b[\s\S]*?\/>/g);
    assert.ok(elements !== null && elements.length === 1, `${PANEL} の canvas の要素が 1 個でない。`);
    return elements[0];
  }

  // touch-action: none が無いと、指やトラックパッドのドラッグをブラウザがスクロールや選択として
  // 先に処理し、ポインタの移動が途中で届かなくなる。
  it('touch-none を持つ', () => {
    assert.match(
      canvasElement(),
      /\btouch-none\b/,
      'canvas に touch-none のクラスが無い。ドラッグがページのスクロールや選択に取られて、視点を回せなくなる。className に touch-none を付ける。',
    );
  });

  // つかんで回せることを、ドラッグを始める前からカーソルで示す。ドラッグ中の grabbing は style で上書きする。
  it('cursor-grab を持つ', () => {
    assert.match(
      canvasElement(),
      /\bcursor-grab\b/,
      'canvas に cursor-grab のクラスが無い。自動回転のあいだのカーソルが、つかめることを示さない。className に cursor-grab を付ける。',
    );
  });
});

describe('1 フレームの描画で呼ぶもの', () => {
  // 面とラベルは同じ重みで濃さを決める。別々に求めると三角関数の評価が増え、
  // 片方だけ式を変えたときに、面とラベルの出方がずれる。
  it('面の重みを求める wallWeights( の呼び出しは 1 箇所', () => {
    const found = matching(FRAME_CODE, /\bwallWeights\(/);
    assert.equal(
      found.length,
      1,
      `wallWeights( の呼び出しが ${found.length} 箇所ある。面の重みはフレームに 1 度だけ求め、面の描画とラベルの描画で同じ結果を読む。\n${listing(found)}`,
    );
  });

  // ラベルは面に沿わせて毎フレーム変形する。文字をそのつど描かず、1 度だけ焼いた画像を貼ることで、
  // フレームの中の文字の描画を無くす。
  it('文字を描く fillText・strokeText を呼ばない', () => {
    const found = matching(FRAME_CODE, /\b(?:fillText|strokeText)\(/);
    assert.equal(
      found.length,
      0,
      `フレームの描画で文字を描いている。ラベルの文字は scatterImages.ts が画像に 1 度だけ焼き、フレームでは drawImage で貼る。\n${listing(found)}`,
    );
  });

  // 点と影の描く順は、色の番号を数えて並べる。比較ソートは点の数に対して重く、比較の関数を
  // フレームごとに作ることにもなる。
  it('並べ替えに sort・toSorted を呼ばない', () => {
    const found = matching(FRAME_CODE, /\.(?:sort|toSorted)\(/);
    assert.equal(
      found.length,
      0,
      `フレームの描画で比較ソートを呼んでいる。点と影の順は、色の番号ごとの数を数えて並べる(作業領域の counts と order を使う)。\n${listing(found)}`,
    );
  });
});

describe('scatterPanes.ts の不透明度と変換', () => {
  // 面 1 枚の描画は、呼び出し側が置いた globalAlpha(面の重み)と基底の変換(devicePixelRatio の拡大)の
  // 下で描く。ここで書き換えると、次の面やその後の点の描画まで、濃さや拡大が変わる。
  it('globalAlpha を代入しない', () => {
    const found = matching(PANES_CODE, /\bglobalAlpha\s*[-+*/]?=(?!=)/);
    assert.equal(
      found.length,
      0,
      `${PANES} が globalAlpha を代入している。面の不透明度は、Scatter3DPanel.tsx が面の重みを代入して決める。濃さを変えたいときは、色文字列の不透明度か、呼び出し側の重みを変える。\n${listing(found)}`,
    );
  });

  it('setTransform・transform・resetTransform を呼ばない', () => {
    const found = matching(PANES_CODE, /\b(?:setTransform|transform|resetTransform)\(/);
    assert.equal(
      found.length,
      0,
      `${PANES} が変換を操作している。基底の拡大を置くのは Scatter3DPanel.tsx のフレームの頭の 1 箇所だけで、面の描画は投影済みの座標をそのまま描く。\n${listing(found)}`,
    );
  });
});
