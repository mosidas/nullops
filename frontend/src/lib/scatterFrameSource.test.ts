import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

// 実行時のふるまいでなく、ソースの文字の並びを調べる検査である。
// 3D 散布図の 1 フレームを描く関数は React の部品(.tsx)の中に在り、node のテストからは
// 読み込めない。ここで見るのは、関数の名前と括弧の入れ子だけで決まる性質に限る:
// 名前の付いた関数の本体に、ある呼び出しが在るか・無いか・何箇所か、どのループの中か。
// 局所変数の名前と式の形は見ない。

// 作業ディレクトリに依らず同じ木を読むため、このファイルの場所から辿る。
const SRC_DIR = fileURLToPath(new URL('..', import.meta.url));
const SCATTER_PANEL = 'components/Scatter3DPanel.tsx';
const SCATTER_PANES = 'lib/scatterPanes.ts';
const LABELS = 'lib/labels.ts';
const ORBIT = 'lib/orbit.ts';

/**
 * コメントを空白に、文字列の中身を空白に置き換えたソースを返す。長さと改行の位置は変えない。
 *
 * コメントは「毎フレームは呼ばない」のように、禁じる呼び出しの名前そのものを書く。それを
 * 呼び出しと数えないためである。引用符とバッククォートは残すので、文字列が在ること自体は読める。
 */
function blankCommentsAndStrings(source: string): string {
  const out: string[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && (next === '/' || next === '*')) {
      const found = next === '/' ? source.indexOf('\n', i) : source.indexOf('*/', i + 2);
      const stop = found < 0 ? source.length : next === '/' ? found : found + 2;
      for (; i < stop; i += 1) {
        out.push(source[i] === '\n' ? '\n' : ' ');
      }
    } else if (ch === "'" || ch === '"' || ch === '`') {
      out.push(ch);
      i += 1;
      // 引用符の文字列は行をまたがない。JSX の本文のアポストロフィを開き引用符と取り違えても、
      // その行で打ち切る。
      while (i < source.length && source[i] !== ch && (ch === '`' || source[i] !== '\n')) {
        if (source[i] === '\\' && i + 1 < source.length) {
          out.push(' ');
          i += 1;
        }
        out.push(source[i] === '\n' ? '\n' : ' ');
        i += 1;
      }
      if (source[i] === ch) {
        out.push(ch);
        i += 1;
      }
    } else {
      out.push(ch);
      i += 1;
    }
  }
  return out.join('');
}

function readCode(file: string): string {
  return blankCommentsAndStrings(readFileSync(join(SRC_DIR, file), 'utf8'));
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

type FunctionBody = { file: string; name: string; code: string; start: number; end: number };

/** モジュールの直下で宣言された関数 name の本体(波括弧の内側)の範囲を返す。 */
function functionBody(file: string, name: string): FunctionBody {
  const code = readCode(file);
  const hint = `${file} の関数 ${name} を読み取れない。名前を変えたか別のファイルへ移したなら、このテストの対象の一覧を直す。`;
  const head = new RegExp(`\\bfunction ${name}\\(`).exec(code);
  assert.ok(head !== null, hint);
  const paramsClose = matchingClose(code, head.index + head[0].length - 1);
  const bodyOpen = code.indexOf('{', paramsClose);
  assert.ok(bodyOpen > paramsClose, hint);
  // 引数の閉じ括弧と本体の間は、戻り値の型だけのはず。型に波括弧があると、型を本体と取り違える。
  assert.match(code.slice(paramsClose + 1, bodyOpen), /^\s*(?::[^{}=;]+)?$/, hint);
  return { file, name, code, start: bodyOpen + 1, end: matchingClose(code, bodyOpen) };
}

function bodyText(body: FunctionBody): string {
  return body.code.slice(body.start, body.end);
}

/** 範囲の中で pattern に合う箇所を、「ファイル:行: その行」の形で返す。失敗のメッセージに出すため。 */
function findInBody(body: FunctionBody, pattern: RegExp): string[] {
  const original = readFileSync(join(SRC_DIR, body.file), 'utf8').split('\n');
  const found: string[] = [];
  for (const m of bodyText(body).matchAll(pattern)) {
    const line = body.code.slice(0, body.start + m.index).split('\n').length;
    found.push(`  ${body.file}:${line}: ${original[line - 1].trim()}`);
  }
  return found;
}

type Span = { start: number; end: number };

/** text の中の for 文の本体(波括弧の内側)の範囲を、現れる順に返す。 */
function forBodies(text: string): Span[] {
  return [...text.matchAll(/\bfor\s*\(/g)].map((m) => {
    const headerClose = matchingClose(text, m.index + m[0].length - 1);
    const open = text.indexOf('{', headerClose);
    assert.match(
      text.slice(headerClose + 1, open),
      /^\s*$/,
      '波括弧の無い for 文がある。この検査は for 文の波括弧の入れ子でループの内と外を見分けるので、本体を波括弧で囲む。',
    );
    return { start: open + 1, end: matchingClose(text, open) };
  });
}

function contains(span: Span, at: number): boolean {
  return span.start <= at && at < span.end;
}

describe('点を描くループの中の色の切り替え', () => {
  // Canvas の fillStyle の切り替えは、回数がそのままフレーム時間に乗る。点は数千あるのに、色は
  // 構造・奥行きの帯・段の組み合わせ(数百)しか無い。点ごとに代入すると、切り替えが点の数に
  // 比例して増える。色の番号で並べてから、番号ごとに 1 回だけ代入して、その色の点を続けて描く。
  // 面に落とす影(scatterPanes.ts)の同じ決まりは、偽の Canvas で実行するテストが見ている。
  it('render は、点を 1 個描くループの中では fillStyle を代入しない(代入は色のまとまりごと)', () => {
    const body = functionBody(SCATTER_PANEL, 'render');
    const text = bodyText(body);
    const loops = forBodies(text);
    const assignments = [...text.matchAll(/\bfillStyle\s*=(?!=)/g)].map((m) => m.index);
    // いちばん内側の for 文を選ぶ。後ろに現れるものほど内側になる。
    const pointLoops = [...text.matchAll(/\bfillRect\(/g)]
      .map((m) => loops.filter((loop) => contains(loop, m.index)).at(-1))
      .filter((loop) => loop !== undefined);

    // 点の描画が見つからないと、下の検査は調べるものが無いまま通ってしまう。
    assert.ok(
      pointLoops.length > 0 && assignments.length > 0,
      `${SCATTER_PANEL} の render に、for 文の中の fillRect( か、fillStyle の代入が見つからない。点を描く場所を移したなら、この検査の対象も移す。`,
    );
    for (const loop of pointLoops) {
      const inside = assignments.filter((at) => contains(loop, at));
      assert.equal(
        inside.length,
        0,
        `${SCATTER_PANEL} の render が、点を 1 個描くループの中で fillStyle を代入している。色の切り替えが点の数(数千)だけ起き、フレーム時間が悪化する。代入を 1 つ外側の、色の番号を回すループへ出し、番号ごとに 1 回だけ代入する。\n${findInBody(body, /\bfillStyle\s*=(?!=)/g).join('\n')}`,
      );
    }
  });
});

describe('1 フレームの描画が呼ばないもの', () => {
  // 器(投影の結果を受ける配列、並べ替えの作業領域、面とラベルの器)・色の表・画像は、作るたびに
  // 数千要素の配列や数百本の文字列を割り当てる。トークンの解決は getComputedStyle でスタイルの
  // 再計算を起こしうる。毎フレーム行うと、毎秒 60 回その費用を払い、GC の停止がフレームの間隔を乱す。
  // 作るのは、マウント時と、点群の長さ・枠の寸法・devicePixelRatio が変わったときだけにする。
  // 「new やリテラルが無いこと」を見る検査は、これらの関数の呼び出しを見つけない(呼び出しの
  // 行には new が現れない)ので、名前で見る。作る関数を増やしたら、ここに足す。
  const MAKERS: readonly { name: string; file: string }[] = [
    { name: 'createProjectedCloud', file: 'lib/project.ts' },
    { name: 'allocateBuffers', file: SCATTER_PANEL },
    { name: 'createScene', file: SCATTER_PANES },
    { name: 'elevationLabels', file: LABELS },
    { name: 'createOrbit', file: ORBIT },
    { name: 'buildRamp', file: 'lib/palette.ts' },
    { name: 'buildShadowRamp', file: 'lib/palette.ts' },
    { name: 'rotateHue', file: 'lib/palette.ts' },
    { name: 'toColorString', file: 'lib/palette.ts' },
    { name: 'buildPalettes', file: SCATTER_PANEL },
    { name: 'buildShadowPalettes', file: SCATTER_PANES },
    { name: 'buildGroundImage', file: 'lib/scatterImages.ts' },
    { name: 'buildLabelImages', file: 'lib/scatterImages.ts' },
    { name: 'rebuildImages', file: SCATTER_PANEL },
    { name: 'buildNoise', file: 'lib/noise.ts' },
    { name: 'readToken', file: SCATTER_PANEL },
    { name: 'readColors', file: SCATTER_PANES },
    { name: 'readStops', file: SCATTER_PANES },
  ];
  // getComputedStyle はブラウザの関数で、このリポジトリに定義が無い。
  const FORBIDDEN_CALLS = new RegExp(`\\b(?:${MAKERS.map((m) => m.name).join('|')}|getComputedStyle)\\(`, 'g');

  // 一覧の名前が古くなると、下の検査は何も見つけないまま通ってしまう。
  it('作る関数の一覧の名前が、いまのコードに定義されている', () => {
    const stale = MAKERS.filter(({ name, file }) => !new RegExp(`\\bfunction ${name}\\(`).test(readCode(file))).map(
      ({ name, file }) => `${file} の ${name}`,
    );
    assert.deepEqual(
      stale,
      [],
      `作る関数の一覧に、定義が見つからない名前がある: ${stale.join('、')}。名前を変えたか別のファイルへ移したなら、このテストの一覧を直す。`,
    );
  });

  // 1 フレームを描く関数と、そこから毎フレーム呼ぶ関数のうち、作る関数を import できる場所に在るもの。
  const targets: readonly { file: string; name: string }[] = [
    { file: SCATTER_PANEL, name: 'render' },
    { file: SCATTER_PANES, name: 'drawPane' },
    { file: LABELS, name: 'labelFrame' },
  ];

  for (const { file, name } of targets) {
    it(`${name}(${file})の本体が、器・色の表・画像を作る関数と、トークンの解決を呼ばない`, () => {
      const found = findInBody(functionBody(file, name), FORBIDDEN_CALLS);
      assert.deepEqual(
        found,
        [],
        `${name} が、1 フレームごとに器・色の表・画像を作るか、トークンを解決している。作るのはマウント時と、点群の長さ・枠の寸法が変わったときだけにして、${name} には作ったものを引数で渡す。\n${found.join('\n')}`,
      );
    });
  }
});

describe('画像を貼る回数', () => {
  // 画像を貼るのは、地の 1 回と、ラベル 1 個につき 1 回。ラベルは縦 4 面で 20 個あり、ラベルごとの
  // 呼び出しを 1 回足すと、変換を挟んだ drawImage が 1 フレームに 20 回増える。
  // 文字の並びしか見ないので、ループの中かどうかは判定しない。呼び出しが増えたことをここで止め、
  // 1 フレームの回数を見積もったうえで数を直させる。
  it('Scatter3DPanel.tsx の drawImage( は、地とラベルの 2 箇所だけにある', () => {
    const code = readCode(SCATTER_PANEL);
    const whole: FunctionBody = { file: SCATTER_PANEL, name: '', code, start: 0, end: code.length };
    const found = findInBody(whole, /\bdrawImage\(/g);
    assert.equal(
      found.length,
      2,
      `drawImage( が 2 箇所でない。地は 1 回、ラベルは 1 個につき 1 回で貼る(縁取りや影の重ね貼りを足さない)。ラベルごとでない画像を足すときは、1 フレームの回数を見積もって、このテストの数を直す。\n${found.join('\n')}`,
    );
  });
});

describe('視点を動かす関数の中で、何も作らない', () => {
  // advanceOrbit は毎フレーム、dragBy はポインタが動くたびに呼ばれる。その中でオブジェクト・
  // 配列・関数・文字列を作ると、呼ばれる回数だけごみが出て、GC の停止がフレームの間隔を乱す。
  // 視点は createOrbit が 1 度だけ作り、4 つの関数はそれをその場で書き換える。「その場で書き換えて
  // 戻り値を持たない」ことは実行するテストが見ているが、途中で作って捨てるものは戻り値に現れない。
  const CREATIONS: readonly { what: string; pattern: RegExp }[] = [
    { what: 'new', pattern: /\bnew\b/g },
    { what: '関数(=> か function)', pattern: /=>|\bfunction\b/g },
    { what: 'テンプレート文字列', pattern: /`/g },
    { what: '配列のリテラル', pattern: /(?:[=(,:?]|\breturn)\s*\[/g },
    { what: 'オブジェクトのリテラル', pattern: /(?:[=(,?]|\breturn)\s*\{/g },
    { what: 'スプレッド', pattern: /\.\.\./g },
    {
      what: '配列か文字列を作るメソッド',
      pattern:
        /\.(?:map|filter|slice|concat|flat|flatMap|split|join|toString|toFixed|padStart|padEnd|repeat|keys|values|entries)\(|\bArray\.(?:from|of)\(|\bObject\.(?:keys|values|entries|assign|fromEntries)\(|\bJSON\.|\bString\(/g,
    },
    { what: '文字列の連結', pattern: /['"]\s*\+|\+\s*['"]/g },
  ];

  for (const name of ['advanceOrbit', 'beginDrag', 'dragBy', 'endDrag']) {
    it(`${name}(${ORBIT})の本体に、オブジェクト・配列・関数・文字列を作る書き方が無い`, () => {
      const body = functionBody(ORBIT, name);
      const found: string[] = [];
      for (const { what, pattern } of CREATIONS) {
        for (const at of findInBody(body, pattern)) {
          found.push(`${at}  ← ${what}`);
        }
      }
      assert.deepEqual(
        found,
        [],
        `${name} の中で、呼ばれるたびに何かを作っている。視点の値は、引数で受けた orbit の項目へ数値のまま書く。作っていないのに掛かったときは、このテストの判定を直す。\n${found.join('\n')}`,
      );
    });
  }
});
