import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

// コミットグラフと依存グラフのパネルの、呼び出しの順と置き場所を調べる。
//
// どちらのパネルも Canvas と React の効果の中で動き、DOM の無い node のテストでは
// 実行できない。ここで調べるのは、実行しなくてもソースの並びだけで決まる性質に限る。
// 局所変数の名前には頼らず、関数の名前と、括弧の入れ子だけを手がかりにする。

const SRC_DIR = fileURLToPath(new URL('..', import.meta.url));

const COMMIT_PANEL = 'components/CommitGraphPanel.tsx';
const DEPGRAPH_PANEL = 'components/DependencyGraphPanel.tsx';

/**
 * コメントを除いたソースを返す。
 *
 * コメントの中の関数名や括弧を呼び出しと数えないため。文字列の中の // も削るが、
 * 対象の 2 つのパネルは // を含む文字列を持たない。
 */
function readCode(file: string): string {
  return readFileSync(join(SRC_DIR, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
}

/** open の位置の開き括弧に対応する閉じ括弧の位置を返す。 */
function matchingClose(code: string, open: number): number {
  const opener = code[open];
  const closer = opener === '(' ? ')' : '}';
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === opener) {
      depth += 1;
    } else if (code[i] === closer) {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  assert.fail(`${open} 文字目の ${opener} に対応する ${closer} が無い`);
}

type Span = { start: number; end: number };

/** トップレベルの function 宣言の本文(波括弧の内側)の範囲を返す。 */
function functionBodySpan(code: string, file: string, name: string): Span {
  const at = code.search(new RegExp(`\\bfunction ${name}\\(`));
  assert.ok(at >= 0, `${file} に function ${name} が無い。関数の名前を変えたなら、この検査の名前も合わせる。`);
  // 引数の型に { width: number } のような波括弧が入るので、引数の括弧を閉じた後の波括弧を本文の始まりとする。
  const paramsClose = matchingClose(code, code.indexOf('(', at));
  const open = code.indexOf('{', paramsClose);
  return { start: open + 1, end: matchingClose(code, open) };
}

function functionBody(code: string, file: string, name: string): string {
  const span = functionBodySpan(code, file, name);
  return code.slice(span.start, span.end);
}

/** pattern に一致した位置をすべて返す。 */
function positions(code: string, pattern: RegExp): number[] {
  return [...code.matchAll(pattern)].map((m) => m.index);
}

/** code の中の for 文の本体(波括弧の内側)の範囲を、外側から順に返す。 */
function forBodies(code: string): Span[] {
  return positions(code, /\bfor\s*\(/g).map((at) => {
    const headerClose = matchingClose(code, code.indexOf('(', at));
    const open = code.indexOf('{', headerClose);
    return { start: open + 1, end: matchingClose(code, open) };
  });
}

function contains(span: Span, at: number): boolean {
  return span.start <= at && at < span.end;
}

/** at を含む for 文のうち、いちばん内側のものを返す。 */
function innermostFor(spans: readonly Span[], at: number): Span | undefined {
  return spans.filter((span) => contains(span, at)).at(-1);
}

/** at を含む行を、前後の空白を除いて返す。失敗のメッセージに、該当の行を出すため。 */
function lineAt(code: string, at: number): string {
  const start = code.lastIndexOf('\n', at) + 1;
  const end = code.indexOf('\n', at);
  return code.slice(start, end < 0 ? code.length : end).trim();
}

describe('依存グラフのノードの塗り', () => {
  const code = readCode(DEPGRAPH_PANEL);
  const body = functionBody(code, DEPGRAPH_PANEL, 'drawNodes');
  const loops = forBodies(body);
  const arcs = positions(body, /\.arc\(/g);
  const assignments = positions(body, /\.fillStyle\s*=(?!=)/g);

  // 円を描く呼び出しか代入が見つからないと、下の検査は調べるものが無いまま通ってしまう。
  function assertTargetsFound(): void {
    assert.ok(arcs.length > 0, 'drawNodes に arc( の呼び出しが無い。円を描く場所を移したなら、この検査の対象も移す。');
    assert.ok(
      assignments.length > 0,
      'drawNodes に fillStyle の代入が無い。色を決める場所を移したなら、この検査の対象も移す。',
    );
  }

  // Canvas の fillStyle の切り替えは、回数がそのままフレーム時間に乗る。健康状態は数種類しか無いのに、
  // 円ごとに代入すると、切り替えがノードの数に比例して増える。
  it('円を 1 個描くたびには fillStyle を代入しない(色の切り替えは健康状態のまとまりごと)', () => {
    assertTargetsFound();
    for (const arc of arcs) {
      const loop = innermostFor(loops, arc);
      assert.ok(
        loop !== undefined,
        'drawNodes の arc( の呼び出しが for 文の中に無い。この検査は for 文の入れ子で「円ごと」を見分ける。ループの書き方を変えたなら、この検査の見分け方も合わせる。',
      );
      const inside = assignments.filter((at) => contains(loop, at));
      assert.deepEqual(
        inside.map((at) => lineAt(body, at)),
        [],
        'drawNodes が、円を描くループの中で fillStyle を代入している。色の切り替えがノードの数だけ起き、ノードを増やすとフレーム時間が悪化する。ノードを健康状態でまとめ、まとまりごとに 1 回だけ代入してから、そのまとまりの円を描く。',
      );
    }
  });

  // 健康状態ごとのまとまりを入れる Map は、割り当てを避けるためにフレームをまたいで使い回す。
  // 前のフレームにだけ在った健康状態は、空のまとまりとして残る。空のまとまりでも代入すると、
  // そのフレームに存在しない健康状態のぶんまで色を切り替えることになる。
  it('ノードが 1 個も無いまとまりは、fillStyle を代入する前に読み飛ばす', () => {
    assertTargetsFound();
    for (const at of assignments) {
      const loop = innermostFor(loops, at);
      assert.ok(
        loop !== undefined,
        'drawNodes の fillStyle の代入が、まとまりを回すループの外に在る。塗り方を変えたなら、空のまとまりで代入しないことを別の形で確かめ、この検査を直す。',
      );
      const before = body.slice(loop.start, at);
      assert.ok(
        /\.length\b/.test(before),
        'drawNodes が、まとまりの長さを見ずに fillStyle を代入している。使い回す Map には前のフレームの健康状態が空のまま残るので、いまのフレームに無い健康状態でも色を切り替えてしまう。代入の前に、長さが 0 のまとまりを読み飛ばす(continue するか、長さの条件で囲む)。',
      );
    }
  });
});

describe('依存グラフの描く順', () => {
  // 後から描いたものが上に重なる。線を後に描くと、ノードの円の上を線が横切る。
  it('render は、エッジを描いてからノードを描く', () => {
    const body = functionBody(readCode(DEPGRAPH_PANEL), DEPGRAPH_PANEL, 'render');
    const edges = positions(body, /\bdrawEdges\(/g);
    const nodes = positions(body, /\bdrawNodes\(/g);
    assert.ok(
      edges.length > 0 && nodes.length > 0,
      'render に drawEdges( か drawNodes( の呼び出しが無い。関数の名前を変えたなら、この検査の名前も合わせる。',
    );
    assert.ok(
      Math.max(...edges) < Math.min(...nodes),
      'render が、ノードを描いた後でエッジを描いている。線がノードの円の上に重なる。drawEdges を drawNodes より前に呼ぶ。',
    );
  });
});

const PANELS = [
  { file: COMMIT_PANEL, subscribe: 'subscribeCommits' },
  { file: DEPGRAPH_PANEL, subscribe: 'subscribeGraph' },
] as const;

describe('デザイントークンの解決', () => {
  for (const { file } of PANELS) {
    const code = readCode(file);
    // 定義(function readToken)を除いた、呼び出しの位置。
    const calls = positions(code, /(?<!function )\breadToken\(/g);

    // getComputedStyle はスタイルの再計算を起こしうる。描画のループの中で呼ぶと、
    // 毎フレームその費用を払う。色とフォントはマウントのあいだ変わらないので、
    // ループを始める前に 1 度だけ読む。
    it(`${file}: getComputedStyle は readToken の中だけで呼び、readToken は描画のループを始める前にだけ呼ぶ`, () => {
      assert.ok(
        calls.length > 0,
        `${file} に readToken( の呼び出しが無い。関数の名前を変えたなら、この検査の名前も合わせる。`,
      );
      // フレームごとに動く関数は、requestAnimationFrame に渡している名前から探す。
      // その関数の定義より後ろに在る呼び出しは、関数の中か、そこから呼ばれる描画の関数の中に在る。
      const frameCallback = code.match(/\brequestAnimationFrame\(\s*([A-Za-z_$][\w$]*)\s*\)/)?.[1];
      assert.ok(
        frameCallback !== undefined,
        `${file} に、名前の付いた関数を渡す requestAnimationFrame( の呼び出しが無い。描画のループの書き方を変えたなら、この検査のループの探し方も合わせる。`,
      );
      const frameStart = code.search(new RegExp(`\\b(?:const|let|function)\\s+${frameCallback}\\b`));
      assert.ok(frameStart >= 0, `${file} に、requestAnimationFrame へ渡している ${frameCallback} の定義が無い。`);

      const readTokenBody = functionBodySpan(code, file, 'readToken');
      const outside = positions(code, /\bgetComputedStyle\(/g).filter((at) => !contains(readTokenBody, at));
      assert.equal(
        outside.length,
        0,
        `${file} が、readToken の外で getComputedStyle を ${outside.length} 箇所で呼んでいる。トークンは readToken で読み、描画のループを始める前に変数へ入れる。`,
      );

      const late = calls.filter((at) => at > frameStart);
      assert.equal(
        late.length,
        0,
        `${file} が、描画のループの中かその先で readToken を ${late.length} 箇所で呼んでいる。フレームごとに getComputedStyle が走る。色とフォントは、フレームごとに動く関数を定義する前に 1 度だけ読んで変数に持ち、描画の関数へは値を渡す。`,
      );
    });

    // トークンの名前が globals.css に無いと、readToken は退避色を返し、パネルは
    // 例外も警告も出さずに white や gray で描く。名前の打ち間違いと、トークンの改名の
    // 取り残しを、画面を見る前に止める。
    it(`${file}: readToken に渡すトークンの名前が、すべて globals.css の @theme に定義されている`, () => {
      const names = [...code.matchAll(/(?<!function )\breadToken\(\s*'(--[^']+)'/g)].map((m) => m[1]);
      assert.equal(
        names.length,
        calls.length,
        `${file} の readToken の呼び出しに、トークンの名前を文字列で直に渡していないものがある。名前を直に書かないと、この検査は定義の有無を調べられない。`,
      );

      const css = readFileSync(join(SRC_DIR, 'app/globals.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      const themeAt = css.indexOf('@theme');
      assert.ok(themeAt >= 0, 'globals.css に @theme が無い。');
      const themeOpen = css.indexOf('{', themeAt);
      const theme = css.slice(themeOpen + 1, matchingClose(css, themeOpen));
      const defined = new Set([...theme.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));

      const missing = names.filter((name) => !defined.has(name));
      assert.deepEqual(
        missing,
        [],
        `${file} が読むトークンが globals.css の @theme に無い。無いトークンは退避色で描かれ、エラーにならない。globals.css に定義を足すか、readToken に渡す名前を直す。`,
      );
    });
  }
});

describe('購読と初期表示の取得の順', () => {
  for (const { file, subscribe } of PANELS) {
    // 取得を先に始めると、応答を待つあいだに送出された更新は、購読がまだ無いので捨てられる。
    // 取得した内容より新しい 1 件が欠け、次の送出まで表示が古いままになる。
    it(`${file}: ${subscribe} を呼んでから loadSnapshot を呼ぶ`, () => {
      const code = readCode(file);
      const subscribed = positions(code, new RegExp(`\\b${subscribe}\\(`, 'g'));
      const loaded = positions(code, /\bloadSnapshot\(/g);
      assert.ok(
        subscribed.length > 0 && loaded.length > 0,
        `${file} に ${subscribe}( か loadSnapshot( の呼び出しが無い。関数の名前を変えたなら、この検査の名前も合わせる。`,
      );
      assert.ok(
        Math.min(...subscribed) < Math.min(...loaded),
        `${file} が、${subscribe} より前に loadSnapshot を呼んでいる。取得のあいだに届いた更新を取りこぼす。購読を始めてから取得する。`,
      );
    });
  }
});
