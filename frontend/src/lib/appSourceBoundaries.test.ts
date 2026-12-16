import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

// 実行時のふるまいでなく、ソースの文字の並びを調べる検査である。
// ここで見る決まりは、破っても画面が動き、ほかのテストも通るものである: 色を別の書き方で直に書く、
// 購読の解除にイベント名ごと外す API を使う、計算のモジュールが DOM や React に触れる。
// どれも、禁じる書き方がアプリのコードに在るか無いかだけを見る。

// 作業ディレクトリに依らず同じ木を読むため、このファイルの場所から辿る。
const SRC_DIR = fileURLToPath(new URL('..', import.meta.url));

/**
 * コメントを空白に置き換えたソースを返す。blankStrings が真なら、文字列の中身も空白にする。
 *
 * コメントは、使わない理由を説明するために、禁じる書き方そのものを書く。それを違反と数えない
 * ためである。長さと改行の位置は変えないので、行の番号は元のソースと同じになる。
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

/** code は文字列を残したもの、skeleton は文字列の中身も空白にしたもの。 */
type Source = { file: string; raw: string; code: string; skeleton: string };

function readAppSources(): Source[] {
  const sources: Source[] = [];
  const entries = readdirSync(SRC_DIR, { recursive: true, encoding: 'utf8' }).sort();
  for (const entry of entries) {
    const file = entry.split(sep).join('/');
    // テストは配布物に入らない。代役や期待値として、禁じる書き方を文字列に書くこともある。
    if ((!file.endsWith('.ts') && !file.endsWith('.tsx')) || file.includes('.test.ts')) {
      continue;
    }
    const raw = readFileSync(join(SRC_DIR, entry), 'utf8');
    sources.push({ file, raw, code: blankSource(raw, false), skeleton: blankSource(raw, true) });
  }
  return sources;
}

const APP_SOURCES = readAppSources();

function sourceOf(file: string): Source {
  const source = APP_SOURCES.find((s) => s.file === file);
  assert.ok(source !== undefined, `${file} が無い。場所か名前を変えたなら、この検査の定数を合わせる。`);
  return source;
}

/** text の中で pattern に合う箇所を、「ファイル:行: 元のソースのその行」の形で返す。 */
function findIn(source: Source, text: string, pattern: RegExp): string[] {
  const original = source.raw.split('\n');
  return [...text.matchAll(pattern)].map((m) => {
    const line = text.slice(0, m.index).split('\n').length;
    return `  ${source.file}:${line}: ${original[line - 1].trim()}`;
  });
}

describe('色を関数の書き方で直に書かない', () => {
  // 色の定義を 1 箇所に保つため、色は globals.css のトークンに集め、実行時に読む。# と 16 進数で
  // 書いた色と、不透明度を焼き込んだ色文字列のテンプレートは、別の検査が見ている。ここは、
  // その 2 つに掛からない書き方(成分を並べる rgb と、色相で書く hsl)を止める。
  it('rgb( と hsl( で書いた色が、アプリのコードに無い', () => {
    // 走査が空振りすると、何も見つけないまま通ってしまう。色文字列を作る関数が読めていることを見る。
    assert.match(
      sourceOf('lib/palette.ts').code,
      /\bfunction toColorString\(/,
      'lib/palette.ts に toColorString が無い。色文字列を作る場所を変えたなら、この検査の直し方の案内も合わせる。',
    );

    const found = APP_SOURCES.flatMap((s) => findIn(s, s.code, /\b(?:rgb|hsla?)\(/g));
    assert.deepEqual(
      found,
      [],
      `色を rgb( か hsl( で直に書いている。色は globals.css のトークンに書いて、実行時に読む。成分から色文字列を作るときは、palette.ts の toColorString を使う。\n${found.join('\n')}`,
    );
  });
});

describe('イベントの購読の解除', () => {
  // Wails の EventsOff と EventsOffAll は、そのイベント名に付いたリスナーをすべて外す。折れ線と
  // タコメータは同じイベントを聞くので、片方が外れるときに呼ぶと、もう片方の購読まで切れて、
  // 表示が止まる。feed.ts の購読の関数は実行するテストが見ているが、部品が直に呼ぶことは見ていない。
  it('アプリのコードは EventsOff・EventsOffAll を使わない', () => {
    assert.match(
      sourceOf('lib/feed.ts').code,
      /\bEventsOn\b/,
      'lib/feed.ts に EventsOn が無い。購読の仕方を変えたなら、この検査が探す名前を合わせる。',
    );

    const found = APP_SOURCES.flatMap((s) => findIn(s, s.code, /\bEventsOff(?:All)?\b/g));
    assert.deepEqual(
      found,
      [],
      `EventsOff か EventsOffAll を使っている。同じイベントを聞くほかのパネルの購読まで外れる。解除は、feed.ts の購読の関数(subscribe…)が返した関数を、効果のクリーンアップで呼ぶ。\n${found.join('\n')}`,
    );
  });
});

describe('lib の計算のモジュールの依存', () => {
  // lib/ の下のモジュールは、配置・投影・色・視点の計算を部品から切り出したもので、DOM も React も
  // 無い node のテストで実行して確かめる。window や document に触れる分岐は、テストがその分岐を
  // 通らない限り例外も出ず、確かめられないコードとして残る。React や Wails の値を import しても、
  // テストは通ってしまう。外の世界に触れるのは、次の 3 つに限る。増やすと決めたときは、理由を
  // 確かめたうえでこの一覧に足す。
  const BOUNDARY_MODULES: readonly string[] = [
    // Wails のイベントとバインディングを包む。
    'lib/feed.ts',
    // コンソールから計測を操作する関数を window.nullops に載せる。
    'lib/framestats.ts',
    // document.createElement でオフスクリーンの canvas を作る。
    'lib/scatterImages.ts',
  ];

  function calculationModules(): Source[] {
    for (const file of BOUNDARY_MODULES) {
      sourceOf(file);
    }
    const modules = APP_SOURCES.filter((s) => s.file.startsWith('lib/') && !BOUNDARY_MODULES.includes(s.file));
    // 走査が空振りすると、違反が 0 件のまま通ってしまう。
    for (const file of ['lib/orbit.ts', 'lib/project.ts', 'lib/palette.ts']) {
      assert.ok(
        modules.some((s) => s.file === file),
        `計算のモジュールの走査に ${file} が入っていない(読めたのは ${modules.length} 個)。`,
      );
    }
    return modules;
  }

  // 型だけの import(import type)は、実行時に消えるので数えない。Go の型(wailsjs/go/models)は
  // 型としてだけ読める。
  it('lib/ の外から値を import しない(import してよいのは、同じ lib/ のモジュールだけ)', () => {
    const found: string[] = [];
    for (const source of calculationModules()) {
      const statements = [
        ...source.code.matchAll(/\b(?:import|export)\s+(?!type\b)[^;'"`]*?\bfrom\s*(['"])([^'"]+)\1/g),
        ...source.code.matchAll(/\bimport\s*\(?\s*(['"])([^'"]+)\1/g),
      ];
      for (const m of statements) {
        if (!/^\.\/[\w.-]+$/.test(m[2])) {
          const line = source.code.slice(0, m.index).split('\n').length;
          found.push(`  ${source.file}:${line}: '${m[2]}'`);
        }
      }
    }
    assert.deepEqual(
      found,
      [],
      `lib/ の計算のモジュールが、lib/ の外から値を import している。React・Wails・部品に依存すると、node のテストで確かめられない。外から要る値は、呼び出す部品が読んで引数で渡す。型だけなら import type にする。\n${found.join('\n')}`,
    );
  });

  it('window・document・getComputedStyle に触れない', () => {
    const found = calculationModules().flatMap((s) =>
      findIn(s, s.skeleton, /(?<![.\w$])(?:window|document|getComputedStyle)\b/g),
    );
    assert.deepEqual(
      found,
      [],
      `lib/ の計算のモジュールが、DOM に触れている。node のテストはその分岐を実行できず、確かめられないコードが残る。DOM から読む値(寸法・devicePixelRatio・トークンの値)は、部品が読んで引数で渡す(トークンは、読む関数を引数で受ける)。\n${found.join('\n')}`,
    );
  });
});
