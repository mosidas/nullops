import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

// 実行時のふるまいでなく、ソースの文字の並びを調べる検査である。
// 点群を描く関数は画面の部品(.tsx)の中にあり、node のテストからは読み込めない。また、
// 「何も作らない」ことは、実行しても戻り値に現れない。そこで、決まりを破る書き方そのものを探す。
// 文字の並びしか見ないので、対象の関数が呼ぶ先の関数は、一覧に名前を書いたものだけを見る。

const SRC_DIR = fileURLToPath(new URL('..', import.meta.url));
const SCATTER_PANEL = 'components/Scatter3DPanel.tsx';
const PROJECT = 'lib/project.ts';

/**
 * コメントを空白に、文字列の中身を空白に置き換えたソースを返す。長さと改行の位置は変えない。
 *
 * コメントや文字列の中の語(「new」など)を、コードと取り違えないためである。引用符と
 * バッククォートは残すので、文字列があること自体は判定できる。
 */
function blankCommentsAndStrings(source: string): string {
  const out: string[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && (next === '/' || next === '*')) {
      const end = next === '/' ? source.indexOf('\n', i) : source.indexOf('*/', i + 2) + 2;
      const stop = end < i ? source.length : end;
      for (; i < stop; i += 1) {
        out.push(source[i] === '\n' ? '\n' : ' ');
      }
    } else if (ch === "'" || ch === '"' || ch === '`') {
      out.push(ch);
      i += 1;
      while (i < source.length && source[i] !== ch) {
        if (source[i] === '\\') {
          out.push(' ');
          i += 1;
        }
        out.push(source[i] === '\n' ? '\n' : ' ');
        i += 1;
      }
      out.push(ch);
      i += 1;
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

/** `open` の位置の括弧に対応する閉じ括弧の位置を返す。 */
function matchingClose(code: string, open: number, openCh: string, closeCh: string): number {
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === openCh) {
      depth += 1;
    } else if (code[i] === closeCh) {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

type FunctionBody = { file: string; name: string; code: string; start: number; end: number };

/** モジュールの直下で宣言された関数 `name` の本体(波括弧の内側)の範囲を返す。 */
function functionBody(file: string, name: string): FunctionBody {
  const code = readCode(file);
  const hint = `${file} の関数 ${name} を読み取れない。名前を変えたか別のファイルへ移したなら、このテストの対象の一覧を直す。`;
  const head = new RegExp(`\\bfunction ${name}\\(`).exec(code);
  assert.ok(head !== null, hint);
  const paramsOpen = head.index + head[0].length - 1;
  const paramsClose = matchingClose(code, paramsOpen, '(', ')');
  const bodyOpen = code.indexOf('{', paramsClose);
  assert.ok(paramsClose > paramsOpen && bodyOpen > paramsClose, hint);
  // 引数の閉じ括弧と本体の間は、戻り値の型だけのはず。型に波括弧があると、型を本体と取り違える。
  assert.match(code.slice(paramsClose + 1, bodyOpen), /^\s*(?::[^{}=;]+)?$/, hint);
  const bodyClose = matchingClose(code, bodyOpen, '{', '}');
  assert.ok(bodyClose > bodyOpen + 1, hint);
  return { file, name, code, start: bodyOpen + 1, end: bodyClose };
}

/** 範囲の中で `pattern` に合う箇所を、「ファイル:行: その行」の形で返す。 */
function findInBody(body: FunctionBody, pattern: RegExp): string[] {
  const original = readFileSync(join(SRC_DIR, body.file), 'utf8').split('\n');
  const found: string[] = [];
  for (const m of body.code.slice(body.start, body.end).matchAll(pattern)) {
    const line = body.code.slice(0, body.start + m.index).split('\n').length;
    found.push(`  ${body.file}:${line}: ${original[line - 1].trim()}`);
  }
  return found;
}

describe('点群を描く関数の中で、何も作らない', () => {
  // 点群の 1 フレームは、点の数(数千)ぶんのループを数本回す。その中でオブジェクト・配列・関数・
  // 文字列を作ると、毎秒 60 回 × 点の数だけごみが出て、GC の停止がフレームの間隔を乱す。
  // 器(投影の結果を受ける配列、並べ替えの作業領域)は、マウント時か点群の長さが変わったとき
  // だけ作り、関数には引数で渡す。色文字列は、マウント時に表にしておく。
  const CREATIONS: { what: string; pattern: RegExp }[] = [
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

  // 1 フレームの描画と、そこから毎フレーム呼ぶ関数。呼ぶ先は名前で追わないので、
  // render から毎フレーム呼ぶ関数を増やしたら、ここに足す。
  const targets: { file: string; name: string }[] = [
    { file: SCATTER_PANEL, name: 'render' },
    { file: PROJECT, name: 'projectPoint' },
    { file: PROJECT, name: 'projectPoints' },
    { file: PROJECT, name: 'projectPointsOnto' },
    { file: 'lib/scatterPanes.ts', name: 'drawPane' },
    { file: 'lib/labels.ts', name: 'labelFrame' },
    { file: 'lib/panes.ts', name: 'wallWeights' },
  ];

  for (const { file, name } of targets) {
    it(`${name}(${file})の本体に、オブジェクト・配列・関数・文字列を作る書き方が無い`, () => {
      const body = functionBody(file, name);
      const found: string[] = [];
      for (const { what, pattern } of CREATIONS) {
        for (const at of findInBody(body, pattern)) {
          found.push(`${at}  ← ${what}`);
        }
      }
      assert.deepEqual(
        found,
        [],
        `${name} の中で、1 フレームごとに何かを作っている。器は呼び出し側で 1 度だけ作って引数で渡し、色文字列はマウント時の表から引く。作っていないのに掛かったときは、このテストの判定を直す。\n${found.join('\n')}`,
      );
    });
  }
});

describe('点 1 つの描画', () => {
  // 点は、1 個につき fillRect の正方形 1 回で描く。点の数が数千あるので、点ごとの呼び出しを
  // 1 回増やすだけで、1 フレームの描画の呼び出しが倍になる。
  // 文字の並びしか見ないので、ループの中かどうかは判定しない。呼び出しが増えたことをここで
  // 止め、1 フレームの回数を見積もったうえで数を直させる。
  it('Scatter3DPanel.tsx の fillRect( は、地の退避のべた塗りと点の 2 箇所だけにある', () => {
    const code = readCode(SCATTER_PANEL);
    const whole: FunctionBody = { file: SCATTER_PANEL, name: '', code, start: 0, end: code.length };
    const found = findInBody(whole, /\bfillRect\(/g);
    assert.equal(
      found.length,
      2,
      `fillRect( が 2 箇所でない。点は 1 個につき 1 回で描く(縁取りや重ね描きを足さない)。点ごとでない矩形を足すときは、1 フレームの回数を見積もって、このテストの数を直す。\n${found.join('\n')}`,
    );
  });
});
