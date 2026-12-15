import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

// 実行時のふるまいでなく、ソースの文字の並びを調べる検査である。
// 描画の決まりの多くは Canvas の呼び出しの形で決まり、DOM の無い node のテストでは
// 実行して確かめられないため、決まりを破る書き方そのものを探す。

// 作業ディレクトリに依らず同じ木を読むため、このファイルの場所から辿る。
const SRC_DIR = fileURLToPath(new URL('..', import.meta.url));
const FRONTEND_DIR = fileURLToPath(new URL('../..', import.meta.url));

const PALETTE = 'lib/palette.ts';
const SCATTER_PANEL = 'components/Scatter3DPanel.tsx';

type SourceLine = { file: string; line: number; text: string };

function readSourceLines(): SourceLine[] {
  const lines: SourceLine[] = [];
  const entries = readdirSync(SRC_DIR, { recursive: true, encoding: 'utf8' }).sort();
  for (const entry of entries) {
    if (!entry.endsWith('.ts') && !entry.endsWith('.tsx')) {
      continue;
    }
    const file = entry.split(sep).join('/');
    const texts = readFileSync(join(SRC_DIR, entry), 'utf8').split('\n');
    for (let i = 0; i < texts.length; i += 1) {
      lines.push({ file, line: i + 1, text: texts[i] });
    }
  }
  return lines;
}

const SOURCE = readSourceLines();
// アプリに載るコード。テストは配布物に入らないので、通信と WebGL の決まりの対象にしない。
const APP_SOURCE = SOURCE.filter((l) => !l.file.includes('.test.ts'));
const SCATTER_SOURCE = SOURCE.filter((l) => l.file === SCATTER_PANEL);

function matching(lines: SourceLine[], pattern: RegExp): SourceLine[] {
  return lines.filter((l) => pattern.test(l.text));
}

function listing(lines: SourceLine[]): string {
  return lines.map((l) => `  ${l.file}:${l.line}: ${l.text.trim()}`).join('\n');
}

describe('走査の対象', () => {
  // 走査が空振りすると、「無いこと」を調べる検査がすべて通ってしまう。
  it('src の下の .ts と .tsx を読めている', () => {
    const files = new Set(SOURCE.map((l) => l.file));
    for (const file of [PALETTE, SCATTER_PANEL, 'lib/policy.test.ts']) {
      assert.ok(files.has(file), `走査の対象に ${file} が入っていない(読めたのは ${files.size} 個)`);
    }
  });
});

describe('色の直値を .ts と .tsx に書かない', () => {
  // 色の定義を 1 箇所に保つため、色は globals.css のトークンに集め、実行時に CSS 変数として
  // 読む。トークンを読めないときの退避色は色名('white'・'gray'・'transparent' など)で
  // 書くので、この検査には掛からない。
  it('# と 16 進数で書いた色が無い', () => {
    const found = matching(SOURCE, /#[0-9a-fA-F]{3,8}\b/);
    assert.equal(
      found.length,
      0,
      `色の直値がある。色は globals.css のトークンに書いて実行時に読む。テストで色の文字列が要るときは # を後から連結する。\n${listing(found)}`,
    );
  });

  // 不透明度を焼き込んだ色文字列は、palette.ts の toColorString だけが作る。
  // テストは期待値として同じ形の文字列を書くので、対象から外す。
  it('rgba( は palette.ts のテンプレートの 1 箇所だけにある', () => {
    const found = matching(APP_SOURCE, /rgba\(/);
    assert.ok(
      found.length === 1 && found[0].file === PALETTE && found[0].text.includes('`rgba($'),
      `rgba( の出現が palette.ts のテンプレートの 1 箇所でない。不透明度を付けた色は toColorString で作る。\n${listing(found)}`,
    );
  });
});

describe('外部へ通信せず、WebGL を使わない', () => {
  // 画面に出す値は、Go の生成器が作って Wails のイベントで届ける。フロントエンドが
  // 自分で取りに行く経路を作らない。
  it('fetch・XMLHttpRequest・WebSocket を使わない', () => {
    const found = matching(APP_SOURCE, /\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b/);
    assert.equal(
      found.length,
      0,
      `通信の API を使っている。このアプリは外部へ通信しない。値は Wails のイベントとバインディングで受け取る。\n${listing(found)}`,
    );
  });

  // 描画は Canvas 2D だけで行う。WebView の上での WebGL の動作と、パネルを同時に動かした
  // ときの負荷を読み切れないため、3D 散布図も 2D への自前の投影で描く。
  it('WebGL のコンテキストを取らない', () => {
    const found = matching(APP_SOURCE, /getContext\(\s*['"`](?:experimental-)?webgl/);
    assert.equal(
      found.length,
      0,
      `WebGL のコンテキストを取っている。描画は getContext('2d') だけで行う。\n${listing(found)}`,
    );
  });
});

describe('Scatter3DPanel の変換と不透明度', () => {
  // 基底の変換は devicePixelRatio の拡大で、フレームの頭で 1 度だけ置く。ほかの場所で
  // setTransform を呼ぶと基底を置き換えてしまい、それ以降の描画が拡大を失う。
  it('setTransform( は基底の拡大の 1 箇所だけにある', () => {
    const found = matching(SCATTER_SOURCE, /setTransform\(/);
    assert.equal(
      found.length,
      1,
      `setTransform( が 1 箇所でない。ラベルごとの変換は save と restore で挟んだ transform で基底に合成する。\n${listing(found)}`,
    );
  });

  it('transform( は save( と restore( の間にある', () => {
    const marks = matching(SCATTER_SOURCE, /\b(?:save|restore|transform)\(/).filter(
      (l) => !l.text.includes('setTransform'),
    );
    const transforms = marks.filter((l) => l.text.includes('transform('));
    assert.ok(transforms.length > 0, 'transform( の呼び出しが見つからない。検査の対象が変わっていないかを調べる。');
    for (const t of transforms) {
      const at = marks.indexOf(t);
      const before = at > 0 ? marks[at - 1].text : '';
      const after = at + 1 < marks.length ? marks[at + 1].text : '';
      assert.ok(
        before.includes('save(') && after.includes('restore('),
        `transform( が save( と restore( に挟まれていない。合成した変換が次のラベルの描画に残る。\n${listing([t])}`,
      );
    }
  });

  // 面の塗り・格子・縁・影は重みそのもの、ラベルは重みの 3 乗で描く。面と同じ重みにすると、
  // 回転の半分を超える区間で 2 面ぶんの目盛りが 2 列並ぶ。3 乗なら、面が正対に近いときだけ
  // ラベルがはっきり出る。出口で 1 に戻すのは、床を重み 1 で描くため。
  it('globalAlpha の代入は、面が重み、ラベルが重みの 3 乗で、出口で 1 に戻す', () => {
    const found = matching(SCATTER_SOURCE, /globalAlpha = /);
    const rightSides = found.map((l) => l.text.split('globalAlpha = ')[1].trim());
    assert.deepEqual(
      rightSides,
      ['w;', '1;', 'w * w * w;', '1;'],
      `globalAlpha の代入の右辺が、面のループの w と 1、ラベルのループの w * w * w と 1 の並びでない。\n${listing(found)}`,
    );
  });
});

describe('円弧の描画の回数', () => {
  // Canvas 2D の arc は、fillRect に比べて 1 回の呼び出しが重い。要素の数だけ呼ぶと、
  // 5 つのパネルが同時に動くときのフレーム時間の p95(20 ms)を超える。点群は、点ごとの
  // arc を fillRect に替えたことで、点の数を 23 倍に増やしても p95 が変わらなかった。
  // 今ある呼び出しは、数が小さく決まっているもの(ノード・コミット・計器の帯と軸)に限る。
  // 文字の並びしか見ないので、ループの中かどうかは判定しない。呼び出しを足したことを
  // ここで止め、回数を見積もったうえで一覧を直させる。
  const ALLOWED_ARC_CALLS: Readonly<Record<string, number>> = {
    'components/CommitGraphPanel.tsx': 1,
    'components/DependencyGraphPanel.tsx': 1,
    'components/GaugePanel.tsx': 2,
  };

  it('arc・arcTo・ellipse の呼び出しが、許可した一覧から増えていない', () => {
    const found = matching(APP_SOURCE, /\b(?:arc|arcTo|ellipse)\(/);
    const counts: Record<string, number> = {};
    for (const l of found) {
      counts[l.file] = (counts[l.file] ?? 0) + 1;
    }
    const added = Object.keys(counts).filter((file) => counts[file] > (ALLOWED_ARC_CALLS[file] ?? 0));
    assert.deepEqual(
      added,
      [],
      `円弧の呼び出しが増えた: ${added.join(', ')}。数の多い小さな印(粒子・点)は fillRect で描き、fillStyle の代入は色ごとにまとめる。要素の数だけ arc を呼ぶと、フレーム時間の p95 が悪化する。数が小さく決まっている円弧を足すときは、1 フレームの回数を見積もって、このテストの一覧を直す。\n${listing(found)}`,
    );
  });
});

describe('依存', () => {
  // 描画ライブラリを入れず、Canvas 2D で自前に描く。静的エクスポートへライブラリを
  // 取り込めるかと、WebView での負荷を、依存を増やすたびに確かめ直すことになるため。
  // 増やすと決めたときは、理由を確かめたうえでこの一覧に名前を足す。
  // 版は dependabot が上げるので、名前だけを比べる。
  const ALLOWED_DEPENDENCIES: readonly string[] = ['next', 'react', 'react-dom'];

  function readDependencyNames(): string[] {
    const pkg: unknown = JSON.parse(readFileSync(join(FRONTEND_DIR, 'package.json'), 'utf8'));
    if (typeof pkg !== 'object' || pkg === null || !('dependencies' in pkg)) {
      return [];
    }
    const dependencies = pkg.dependencies;
    if (typeof dependencies !== 'object' || dependencies === null) {
      return [];
    }
    return Object.keys(dependencies);
  }

  it('package.json の dependencies が、許可した一覧から増えていない', () => {
    const added = readDependencyNames().filter((name) => !ALLOWED_DEPENDENCIES.includes(name));
    assert.deepEqual(
      added,
      [],
      `dependencies に、許可した一覧に無いパッケージがある: ${added.join(', ')}。描画は Canvas 2D で自前に行う。入れると決めたときは、このテストの一覧に足す。`,
    );
  });
});
