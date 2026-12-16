import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

// 実行時のふるまいでなく、ソースの文字の並びを調べる検査である。
// ポインタの受け手は React の部品(.tsx)の効果の中に在り、node のテストからは読み込めない。
// 視点の状態機械(orbit.ts)は実行するテストが見ているので、ここでは部品の側の配線だけを見る:
// どのイベントをどの関数で受けるか、登録と解除が対になっているか、受け手が状態機械のどの関数を呼ぶか。
// 受け手の名前は固定せず、登録の呼び出しに書かれた名前から定義を探す。

// 作業ディレクトリに依らず同じ木を読むため、このファイルの場所から辿る。
const SRC_DIR = fileURLToPath(new URL('..', import.meta.url));
const SCATTER_PANEL = 'components/Scatter3DPanel.tsx';

/**
 * コメントを空白に置き換えたソースを返す。blankStrings が真なら、文字列の中身も空白にする。
 *
 * コメントは、受けるイベントの名前や呼ばない関数の名前を、説明のために書く。それを登録や
 * 呼び出しと数えないためである。長さと改行の位置は変えないので、文字列を残した結果と
 * 空白にした結果のあいだで、同じ位置を指せる。
 */
function blankSource(source: string, blankStrings: boolean): string {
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
          out.push(blankStrings ? ' ' : source[i]);
          i += 1;
        }
        out.push(blankStrings && source[i] !== '\n' ? ' ' : source[i]);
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

/** code は文字列を残したもの、skeleton は文字列の中身も空白にしたもの。括弧の対応は skeleton で数える。 */
type Source = { file: string; code: string; skeleton: string };

function readSource(file: string): Source {
  const raw = readFileSync(join(SRC_DIR, file), 'utf8');
  return { file, code: blankSource(raw, false), skeleton: blankSource(raw, true) };
}

function readAppSources(): Source[] {
  const sources: Source[] = [];
  const entries = readdirSync(SRC_DIR, { recursive: true, encoding: 'utf8' }).sort();
  for (const entry of entries) {
    const file = entry.split(sep).join('/');
    // テストは配布物に入らない。イベントの受け手の代役を、解除せずに登録することもある。
    if ((!file.endsWith('.ts') && !file.endsWith('.tsx')) || file.includes('.test.ts')) {
      continue;
    }
    sources.push(readSource(file));
  }
  return sources;
}

/** open の位置の開き括弧に対応する閉じ括弧の位置を返す。 */
function matchingClose(skeleton: string, open: number): number {
  const opener = skeleton[open];
  const closer = opener === '(' ? ')' : '}';
  let depth = 0;
  for (let i = open; i < skeleton.length; i += 1) {
    if (skeleton[i] === opener) {
      depth += 1;
    } else if (skeleton[i] === closer) {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  assert.fail(`${open} 文字目の ${opener} に対応する ${closer} が無い`);
}

type Listener = { target: string; type: string; handler: string; at: number };

/** 「相手.addEventListener('種類', 受け手)」の形の呼び出しを、相手・種類・受け手に分けて返す。 */
function listenerCalls(source: Source, method: 'addEventListener' | 'removeEventListener'): Listener[] {
  const pattern = new RegExp(
    `([\\w$.?]+)\\s*\\.\\s*${method}\\(\\s*(['"\`])([^'"\`]+)\\2\\s*,\\s*([^,)]*?)\\s*[,)]`,
    'g',
  );
  return [...source.code.matchAll(pattern)].map((m) => ({
    target: m[1].replaceAll('?', ''),
    type: m[3],
    handler: m[4],
    at: m.index,
  }));
}

function describeListener(file: string, method: string, l: Listener): string {
  return `  ${file}: ${l.target}.${method}('${l.type}', ${l.handler})`;
}

describe('イベントリスナーの登録と解除', () => {
  const sources = readAppSources();

  // 部品が外れた後もリスナーが残ると、外れた canvas と視点の状態を掴んだまま、イベントのたびに
  // 受け手が動く。解除は、登録と同じ相手・同じ種類・同じ関数でなければ効かない
  // (種類や関数が 1 つでも違うと、removeEventListener は何もせずに終わる)。
  it('アプリのコードが登録したリスナーは、同じ相手・同じ種類・同じ関数で解除する', () => {
    let registered = 0;
    const unreadable: string[] = [];
    const unmatched: string[] = [];
    for (const source of sources) {
      const added = listenerCalls(source, 'addEventListener');
      const removed = listenerCalls(source, 'removeEventListener');
      registered += added.length;

      // 種類を変数で渡すなど、上の形で読めない呼び出しがあると、対を調べないまま通ってしまう。
      const calls = [...source.code.matchAll(/\.\s*(?:add|remove)EventListener\(/g)].length;
      if (calls !== added.length + removed.length) {
        unreadable.push(
          `  ${source.file}: 呼び出し ${calls} 箇所のうち、読めたのは ${added.length + removed.length} 箇所`,
        );
      }

      const key = (l: Listener): string => `${l.target} ${l.type} ${l.handler}`;
      const rest = removed.map(key);
      for (const l of added) {
        const at = rest.indexOf(key(l));
        if (at < 0) {
          unmatched.push(`${describeListener(source.file, 'addEventListener', l)} ← 解除が無い`);
        } else {
          rest.splice(at, 1);
        }
      }
      const addedKeys = added.map(key);
      for (const l of removed) {
        const at = addedKeys.indexOf(key(l));
        if (at < 0) {
          unmatched.push(`${describeListener(source.file, 'removeEventListener', l)} ← 登録が無い`);
        } else {
          addedKeys.splice(at, 1);
        }
      }
    }

    assert.ok(
      registered > 0,
      'addEventListener の呼び出しが 1 つも見つからない。検査の読み方が、いまの書き方に合っていない。',
    );
    assert.deepEqual(
      unreadable,
      [],
      `イベントの種類を文字列で直に書いていない登録か解除がある。直に書かないと、この検査は対を調べられない。\n${unreadable.join('\n')}`,
    );
    assert.deepEqual(
      unmatched,
      [],
      `登録と解除が対になっていないリスナーがある。部品が外れた後も受け手が動き続ける。効果のクリーンアップで、登録と同じ相手・同じ種類・同じ関数を removeEventListener に渡す。\n${unmatched.join('\n')}`,
    );
  });
});

describe('3D 散布図のポインタの受け手', () => {
  const panel = readSource(SCATTER_PANEL);
  const added = listenerCalls(panel, 'addEventListener');

  /**
   * 種類 type のイベントに登録した受け手の本体を返す。
   *
   * 受け手が名前なら、同じファイルの定義(const 名前 = (…) => {…} か function 名前(…) {…})の
   * 波括弧の内側を返す。その場に書いた関数なら、登録の呼び出しの引数の全体を返す。
   */
  function handlerBody(type: string): string {
    const listener = added.find((l) => l.type === type);
    assert.ok(
      listener !== undefined,
      `${SCATTER_PANEL} に、${type} を文字列で直に書いた addEventListener の登録が無い。このイベントを受けないと、ドラッグが始まらないか、終わらないまま残る。`,
    );
    const hint = `${SCATTER_PANEL} の ${type} の受け手 ${listener.handler} の定義を読み取れない。受け手の書き方を変えたなら、この検査の読み方を合わせる。`;

    if (!/^[A-Za-z_$][\w$]*$/.test(listener.handler)) {
      const open = panel.skeleton.indexOf('(', listener.at);
      return panel.skeleton.slice(open + 1, matchingClose(panel.skeleton, open));
    }
    const definition = new RegExp(`\\b(?:const|let|function)\\s+${listener.handler.replaceAll('$', '\\$')}\\b`).exec(
      panel.skeleton,
    );
    assert.ok(definition !== null, hint);
    const paramsOpen = panel.skeleton.indexOf('(', definition.index);
    assert.ok(paramsOpen >= 0, hint);
    const bodyOpen = panel.skeleton.indexOf('{', matchingClose(panel.skeleton, paramsOpen));
    assert.ok(bodyOpen >= 0, hint);
    return panel.skeleton.slice(bodyOpen + 1, matchingClose(panel.skeleton, bodyOpen));
  }

  // 視点の状態機械(orbit.ts)は、beginDrag で自動回転を止め、endDrag で再開する。
  // 終わりを 4 つのイベントで受けるのは、どれか 1 つしか届かない終わり方があるため:
  // 枠の中で離す(pointerup)、OS がジェスチャを奪う(pointercancel)、キャプチャを失う
  // (lostpointercapture)、ドラッグの途中でほかのアプリへ切り替える(blur)。受けそこねると、
  // 状態が drag のまま残り、自動回転が止まったままになる。
  const WIRING: readonly { type: string; calls: string; why: string }[] = [
    { type: 'pointerdown', calls: 'beginDrag', why: 'ドラッグが始まらず、視点を動かせない' },
    { type: 'pointermove', calls: 'dragBy', why: 'ドラッグしても視点が動かない' },
    { type: 'pointerup', calls: 'endDrag', why: '離しても自動回転へ戻らない' },
    { type: 'pointercancel', calls: 'endDrag', why: 'OS がジェスチャを奪った後、自動回転が止まったままになる' },
    { type: 'lostpointercapture', calls: 'endDrag', why: 'キャプチャを失った後、自動回転が止まったままになる' },
    { type: 'blur', calls: 'endDrag', why: 'ドラッグの途中でアプリを切り替えると、自動回転が止まったままになる' },
  ];

  for (const { type, calls, why } of WIRING) {
    it(`${type} の受け手は ${calls} を呼ぶ`, () => {
      assert.match(
        handlerBody(type),
        new RegExp(`\\b${calls}\\(`),
        `${SCATTER_PANEL} の ${type} の受け手が ${calls}( を呼んでいない。${why}。受け手の中で、視点の状態機械の ${calls} を呼ぶ。`,
      );
    });
  }

  // 主ボタン以外(右クリック・中クリック)と副ポインタ(マルチタッチの 2 本目の指)でドラッグを
  // 始めると、コンテキストメニューの操作や 2 本指のジェスチャで視点が飛ぶ。
  it('pointerdown の受け手は、button と isPrimary を読んでから beginDrag を呼ぶ', () => {
    const body = handlerBody('pointerdown');
    const begin = body.search(/\bbeginDrag\(/);
    assert.ok(begin >= 0, `${SCATTER_PANEL} の pointerdown の受け手に beginDrag( の呼び出しが無い。`);
    const guard = body.slice(0, begin);
    const missing = ['button', 'isPrimary'].filter((name) => !new RegExp(`\\b${name}\\b`).test(guard));
    assert.deepEqual(
      missing,
      [],
      `${SCATTER_PANEL} の pointerdown の受け手が、beginDrag を呼ぶ前に PointerEvent の ${missing.join('・')} を読んでいない。主ボタン以外や 2 本目の指でも視点が動く。受け手の先頭で、主ボタン(button が 0)でないイベントと、主ポインタ(isPrimary)でないイベントを読み飛ばす。`,
    );
  });

  // setPointerCapture は、すでに離されたポインタなどに対して例外を投げる。受け手は beginDrag を
  // 呼んだ後なので、例外をそのまま逃がすと状態が drag のまま残り、キャプチャが無いので pointerup も
  // 取り逃して、自動回転が止まったままになる。
  it('setPointerCapture は try の中で呼び、その catch で endDrag を呼ぶ', () => {
    const captures = [...panel.skeleton.matchAll(/\.\s*setPointerCapture\(/g)].map((m) => m.index);
    assert.ok(
      captures.length > 0,
      `${SCATTER_PANEL} に setPointerCapture( の呼び出しが無い。キャプチャしないと、枠の外へ出たポインタの移動と解放が届かない。`,
    );

    const tries = [...panel.skeleton.matchAll(/\btry\s*\{/g)].map((m) => {
      const open = m.index + m[0].length - 1;
      const close = matchingClose(panel.skeleton, open);
      const handler = /^\s*catch\s*(?:\([^)]*\))?\s*\{/.exec(panel.skeleton.slice(close + 1));
      const catchOpen = handler === null ? -1 : close + handler[0].length;
      const catchBody =
        catchOpen < 0 ? '' : panel.skeleton.slice(catchOpen + 1, matchingClose(panel.skeleton, catchOpen));
      return { open, close, catchBody };
    });

    for (const at of captures) {
      // いちばん内側の try を選ぶ。後ろに在るものほど内側になる。
      const enclosing = tries.filter((t) => t.open < at && at < t.close).at(-1);
      assert.ok(
        enclosing !== undefined,
        `${SCATTER_PANEL} の setPointerCapture( が try の中に無い。例外が出ると、状態が drag のまま残って自動回転が止まる。try で囲み、catch で endDrag を呼んで自動回転へ戻す。`,
      );
      assert.match(
        enclosing.catchBody,
        /\bendDrag\(/,
        `${SCATTER_PANEL} の setPointerCapture( を囲む try の catch が、endDrag( を呼んでいない。キャプチャに失敗したドラッグが drag のまま残る。catch で endDrag を呼んで自動回転へ戻す。`,
      );
    }
  });
});
