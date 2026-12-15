import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

// 折れ線とタコメータのパネルの、呼び出しの順と置き場所を調べる。
//
// どちらのパネルも Canvas と React の効果の中で動き、DOM の無い node のテストでは
// 実行できない。ここで調べるのは、実行しなくてもソースの並びだけで決まる性質に限る。
// 局所変数の名前には頼らず、呼び出す関数の名前と、その位置だけを手がかりにする。

// 作業ディレクトリに依らず同じ木を読むため、このファイルの場所から辿る。
const SRC_DIR = fileURLToPath(new URL('..', import.meta.url));

const PANELS = ['components/TimeseriesPanel.tsx', 'components/GaugePanel.tsx'] as const;

/**
 * コメントを除いたソースを返す。
 *
 * コメントは、理由の説明のために関数やトークンの名前を書く。それを呼び出しと数えないため。
 * 文字列の中の // も削るが、対象の 2 つのパネルは // を含む文字列を持たない。
 */
function readCode(file: string): string {
  return readFileSync(join(SRC_DIR, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
}

/** pattern に一致した位置をすべて返す。 */
function positions(code: string, pattern: RegExp): number[] {
  return [...code.matchAll(pattern)].map((m) => m.index);
}

/** at を含む行を、前後の空白を除いて返す。失敗のメッセージに、該当の行を出すため。 */
function lineAt(code: string, at: number): string {
  const start = code.lastIndexOf('\n', at) + 1;
  const end = code.indexOf('\n', at);
  return code.slice(start, end < 0 ? code.length : end).trim();
}

/** open の位置の波括弧に対応する閉じ括弧の位置を返す。 */
function matchingBrace(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '{') {
      depth += 1;
    } else if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  assert.fail(`${open} 文字目の { に対応する } が無い`);
}

describe('購読と初期表示の取得の順', () => {
  for (const file of PANELS) {
    // 取得を先に始めると、応答を待つあいだに届いたフレームは、購読がまだ無いので捨てられる。
    // 折れ線は 1 点が欠け、針は次のフレームまで古い値を指す。
    it(`${file}: subscribeMetrics を呼んでから loadSnapshot を呼ぶ`, () => {
      const code = readCode(file);
      const subscribed = positions(code, /\bsubscribeMetrics\s*\(/g);
      const loaded = positions(code, /\bloadSnapshot\s*\(/g);
      assert.ok(
        subscribed.length > 0 && loaded.length > 0,
        `${file} に subscribeMetrics( か loadSnapshot( の呼び出しが無い。関数の名前を変えたなら、この検査の名前も合わせる`,
      );
      assert.ok(
        Math.min(...subscribed) < Math.min(...loaded),
        `${file} が、subscribeMetrics より前に loadSnapshot を呼んでいる。取得のあいだに届いたフレームを取りこぼす。購読を始めてから取得する`,
      );
    });
  }
});

describe('デザイントークンの解決', () => {
  for (const file of PANELS) {
    const code = readCode(file);

    // getComputedStyle はスタイルの再計算を起こしうる。描画のループの中で呼ぶと、毎フレーム
    // その費用を払う。色とフォントはマウントのあいだ変わらないので、ループを始める前に 1 度だけ読む。
    it(`${file}: getComputedStyle は readToken の中だけで呼び、readToken は描画のループを始める前にだけ呼ぶ`, () => {
      // 定義(function readToken)を除いた、呼び出しの位置。
      const calls = positions(code, /(?<!function )\breadToken\s*\(/g);
      assert.ok(
        calls.length > 0,
        `${file} に readToken( の呼び出しが無い。関数の名前を変えたなら、この検査の名前も合わせる`,
      );

      const definedAt = code.search(/\bfunction readToken\s*\(/);
      assert.ok(
        definedAt >= 0,
        `${file} に function readToken が無い。定義の形を変えたなら、この検査の探し方も合わせる`,
      );
      // 引数の括弧を閉じた後の波括弧が、本文の始まり。
      const bodyOpen = code.indexOf('{', code.indexOf(')', definedAt));
      const bodyClose = matchingBrace(code, bodyOpen);
      const outside = positions(code, /\bgetComputedStyle\s*\(/g).filter((at) => at < bodyOpen || at > bodyClose);
      assert.deepEqual(
        outside.map((at) => lineAt(code, at)),
        [],
        `${file} が、readToken の外で getComputedStyle を呼んでいる。トークンは readToken で読み、描画のループを始める前に変数へ入れる`,
      );

      // フレームごとに動く関数は、requestAnimationFrame に渡している名前から探す。その関数の
      // 定義より後ろに在る呼び出しは、関数の中か、そこから呼ばれる描画の関数の中に在る。
      const frameCallback = code.match(/\brequestAnimationFrame\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/)?.[1];
      assert.ok(
        frameCallback !== undefined,
        `${file} に、名前の付いた関数を渡す requestAnimationFrame( の呼び出しが無い。描画のループの書き方を変えたなら、この検査のループの探し方も合わせる`,
      );
      const frameStart = code.search(new RegExp(`\\b(?:const|let|function)\\s+${frameCallback}\\b`));
      assert.ok(frameStart >= 0, `${file} に、requestAnimationFrame へ渡している ${frameCallback} の定義が無い`);

      const late = calls.filter((at) => at > frameStart);
      assert.deepEqual(
        late.map((at) => lineAt(code, at)),
        [],
        `${file} が、描画のループの中かその先で readToken を呼んでいる。フレームごとに getComputedStyle が走る。色とフォントは、フレームごとに動く関数を定義する前に 1 度だけ読んで変数に持ち、描画の関数へは値を渡す`,
      );
    });

    // トークンの名前が globals.css に無いと、readToken は退避色を返し、パネルは例外も警告も
    // 出さずに white や gray で描く。名前の打ち間違いと、トークンの改名の取り残しを、
    // 画面を見る前に止める。
    it(`${file}: 文字列で書いたトークンの名前が、すべて globals.css の @theme に定義されている`, () => {
      // トークンは、配列にまとめてから readToken へ渡すものも在る。readToken の引数に限らず、
      // ファイルの中の「--」で始まる文字列をすべて集める。
      const names = [...code.matchAll(/['"`](--[a-z0-9-]+)['"`]/g)].map((m) => m[1]);
      assert.ok(
        names.length > 0,
        `${file} に、-- で始まるトークンの名前の文字列が無い。名前の持ち方を変えたなら、この検査の集め方も合わせる`,
      );

      const css = readFileSync(join(SRC_DIR, 'app/globals.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      const themeAt = css.indexOf('@theme');
      assert.ok(themeAt >= 0, 'globals.css に @theme が無い');
      const themeOpen = css.indexOf('{', themeAt);
      const theme = css.slice(themeOpen + 1, matchingBrace(css, themeOpen));
      const defined = new Set([...theme.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));

      const missing = names.filter((name) => !defined.has(name));
      assert.deepEqual(
        missing,
        [],
        `${file} が読むトークンが globals.css の @theme に無い。無いトークンは退避色で描かれ、エラーにならない。globals.css に定義を足すか、パネルに書いた名前を直す`,
      );
    });
  }
});
