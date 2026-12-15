import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { Label } from './labels.ts';
import { buildGroundImage, buildLabelImages } from './scatterImages.ts';

// scatterImages.ts は document.createElement('canvas') で画像を作る。node には document が無いので、
// 呼び出しと代入を記録するだけの canvas を返す document を、テストのあいだだけ置く。
// 見るのは、画像の寸法と、何をどの状態で描いたかまで。画素の見た目は、実際のウィンドウで見る。

type Call = { name: string; args: readonly unknown[]; state: Readonly<Record<string, unknown>> };
type Surface = { canvas: object; calls: Call[] };

/**
 * 記録用の canvas を返す document を置き、作られた canvas の一覧を返す。
 * `withContext` が false のときは、getContext が null を返す(2D コンテキストを取れない環境)。
 */
function installDocument(withContext: boolean): Surface[] {
  const surfaces: Surface[] = [];
  const createElement = (): object => {
    let state: Record<string, unknown> = {};
    const calls: Call[] = [];
    const context = new Proxy(
      {},
      {
        get(_target, key): unknown {
          const name = String(key);
          if (name in state) {
            return state[name];
          }
          return (...args: unknown[]): unknown => {
            calls.push({ name, args, state: { ...state } });
            if (name === 'createImageData') {
              const [width, height] = args;
              assert.ok(typeof width === 'number' && typeof height === 'number');
              return { width, height, data: new Uint8ClampedArray(width * height * 4) };
            }
            if (name === 'measureText') {
              // 1 文字 7.3 px と決めておき、幅の切り上げを見られるようにする。
              return { width: String(args[0]).length * 7.3 };
            }
            return undefined;
          };
        },
        set(_target, key, value: unknown): boolean {
          state[String(key)] = value;
          return true;
        },
      },
    );
    let width = 0;
    let height = 0;
    // 実際の canvas は、寸法を書き換えると描画の状態(書体・色・不透明度)を初期値へ戻す。同じにしておく。
    const canvas = {
      get width(): number {
        return width;
      },
      set width(value: number) {
        width = value;
        state = {};
      },
      get height(): number {
        return height;
      },
      set height(value: number) {
        height = value;
        state = {};
      },
      getContext: (): unknown => (withContext ? context : null),
    };
    surfaces.push({ canvas, calls });
    return canvas;
  };
  Object.defineProperty(globalThis, 'document', { value: { createElement }, configurable: true });
  return surfaces;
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

function callsOf(surfaces: readonly Surface[], canvas: object, name: string): Call[] {
  const surface = surfaces.find((s) => s.canvas === canvas);
  assert.ok(surface !== undefined, '返された画像が、このテストの document が作った canvas でない。');
  return surface.calls.filter((call) => call.name === name);
}

const LOW = { r: 10, g: 20, b: 30 };
const HIGH = { r: 110, g: 140, b: 170 };

function label(text: string, fontPx: number): Label {
  const zero = { x: 0, y: 0, z: 0 };
  return { kind: 'tick', text, fontPx, pane: 'zNeg', anchor: zero, along: zero, up: zero };
}

const LABELS: readonly Label[] = [label('0.50', 13), label('Elevation', 14)];

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'document');
});

describe('2D コンテキストを取れないとき', () => {
  // 画像を作れなくても、パネルは止めない。null を受けた描画の側が、地をべた塗りにし、ラベルを省く。
  it('地の画像を作らずに null を返し、console.error に残す', () => {
    installDocument(false);
    const { result, errors } = collectErrors(() => buildGroundImage(100, 50, LOW, HIGH));
    assert.equal(result, null, '2D コンテキストを取れないのに、地の画像を返した。');
    assert.equal(errors.length, 1, `console.error への記録が ${errors.length} 件。1 件のはず。`);
  });

  it('ラベルの画像を作らずに null を返し、console.error に残す', () => {
    installDocument(false);
    const { result, errors } = collectErrors(() => buildLabelImages(LABELS, 2, 'white'));
    assert.equal(result, null, '2D コンテキストを取れないのに、ラベルの画像を返した。');
    assert.equal(errors.length, 1, `console.error への記録が ${errors.length} 件。1 件のはず。`);
  });
});

describe('buildGroundImage(地の画像)', () => {
  // 地は不透明な画像で枠全体を覆う。フレームの描画は、前のフレームを消さずにこの画像を重ねるので、
  // 透けた画素や覆い残しがあると、前のフレームの点が残って見える。
  it('枠の寸法の画像を、2 色のあいだの不透明な画素から、滑らかに拡大して作る', () => {
    const surfaces = installDocument(true);
    const { result: ground, errors } = collectErrors(() => buildGroundImage(100, 50, LOW, HIGH));
    assert.equal(errors.length, 0);
    assert.ok(ground !== null, '2D コンテキストを取れるのに、地の画像を返さなかった。');
    assert.deepEqual([ground.width, ground.height], [100, 50], '地の画像が、渡した枠の寸法でない。');

    const puts = surfaces.flatMap((surface) => surface.calls.filter((call) => call.name === 'putImageData'));
    assert.equal(puts.length, 1, '元になる小さな画像を 1 度だけ書くはずが、そうなっていない。');
    const pixels = puts[0].args[0];
    assert.ok(typeof pixels === 'object' && pixels !== null && 'data' in pixels);
    const data = pixels.data;
    assert.ok(data instanceof Uint8ClampedArray && data.length > 0);
    const reds = new Set<number>();
    for (let offset = 0; offset < data.length; offset += 4) {
      const [r, g, b, a] = data.subarray(offset, offset + 4);
      assert.ok(
        r >= LOW.r && r <= HIGH.r && g >= LOW.g && g <= HIGH.g && b >= LOW.b && b <= HIGH.b,
        `地の画素 (${r}, ${g}, ${b}) が、渡した 2 色のあいだに無い。`,
      );
      assert.equal(a, 255, '地の画素が不透明でない。前のフレームが透けて残る。');
      reds.add(r);
    }
    assert.ok(reds.size > 1, '地の画素がすべて同じ色。2 色のあいだの むら になっていない。');

    const draws = callsOf(surfaces, ground, 'drawImage');
    assert.equal(draws.length, 1, '小さな画像を枠の寸法へ拡大する drawImage が 1 回でない。');
    assert.deepEqual(draws[0].args.slice(1), [0, 0, 100, 50], '拡大した画像が、枠全体を覆っていない。');
    assert.equal(draws[0].state.imageSmoothingEnabled, true, '拡大を滑らかにしていない。粒が四角く見える。');
  });
});

describe('buildLabelImages(ラベルの画像)', () => {
  // 文字は画像に 1 度だけ焼き、フレームの描画では画像を貼る。高さを fontPx × devicePixelRatio の
  // 画素数にするのは、高解像度の画面で文字がぼやけないようにするため。
  it('ラベルと同じ並びで、高さが fontPx × devicePixelRatio の画像に、文字を 1 度ずつ焼く', () => {
    const surfaces = installDocument(true);
    const { result: images, errors } = collectErrors(() => buildLabelImages(LABELS, 2, 'label-color'));
    assert.equal(errors.length, 0);
    assert.ok(images !== null, '2D コンテキストを取れるのに、ラベルの画像を返さなかった。');
    assert.equal(images.length, 2, 'ラベルと同じ数の画像を返していない。');
    assert.deepEqual(
      images.map((image) => image.height),
      [26, 28],
      '画像の高さが fontPx × devicePixelRatio(13 × 2・14 × 2)でない。',
    );
    // 記録用の canvas は 1 文字を 7.3 px と測る。4 文字は 29.2 → 30、9 文字は 65.7 → 66。
    assert.deepEqual(
      images.map((image) => image.width),
      [30, 66],
      '画像の幅が、測った文字の幅の切り上げでない。',
    );

    images.forEach((image, i) => {
      const texts = callsOf(surfaces, image, 'fillText');
      assert.equal(texts.length, 1, `${LABELS[i].text}: 文字を焼く fillText が 1 回でない。`);
      assert.deepEqual(
        texts[0].args,
        [LABELS[i].text, 0, image.height],
        `${LABELS[i].text}: 文字を画像の下端に合わせて焼いていない。`,
      );
      const state = texts[0].state;
      assert.equal(state.textBaseline, 'bottom');
      assert.equal(state.fillStyle, 'label-color', `${LABELS[i].text}: 文字の色が、渡した色でない。`);
      assert.equal(state.globalAlpha, 0.9, `${LABELS[i].text}: 文字の不透明度が 0.9 でない。`);
      // 寸法を決めた後に書体を設定し直していないと、canvas の初期の書体(10 px)で焼かれる。
      assert.ok(
        typeof state.font === 'string' && state.font.startsWith(`bold ${image.height}px `),
        `${LABELS[i].text}: 焼くときの書体が、太字で画像の高さの大きさでない: ${String(state.font)}`,
      );
    });
  });

  it('devicePixelRatio が整数でないとき、高さを切り上げる', () => {
    installDocument(true);
    const { result: images } = collectErrors(() => buildLabelImages(LABELS, 1.5, 'label-color'));
    assert.ok(images !== null);
    assert.deepEqual(
      images.map((image) => image.height),
      [20, 21],
      '画像の高さが、13 × 1.5 = 19.5 と 14 × 1.5 = 21 の切り上げでない。',
    );
  });
});
