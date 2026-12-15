import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

// フレーム時間の計測器(framestats.ts)を、どの部品がどう呼ぶかを調べる。
//
// 計測器そのもののふるまいは framestats.test.ts が実行して確かめる。ここで見るのは
// 呼び出す側で、部品は JSX と拡張子なしの import を含むために node で読み込めない。
// そのためソースを文字として読む。コメントは先に取り除く(部品のコメントは、呼ばない
// 理由を説明するために関数の名前を書くので、それを呼び出しと数えない)。

// 作業ディレクトリに依らず同じ木を読むため、このファイルの場所から辿る。
const SRC_DIR = fileURLToPath(new URL('..', import.meta.url));

const FRAMESTATS = 'lib/framestats.ts';

type Source = { file: string; code: string };

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

function readAppSources(): Source[] {
  const sources: Source[] = [];
  const entries = readdirSync(SRC_DIR, { recursive: true, encoding: 'utf8' }).sort();
  for (const entry of entries) {
    const file = entry.split(sep).join('/');
    // テストは配布物に入らない。計測器を動かして確かめるために、有効にもする。
    if ((!file.endsWith('.ts') && !file.endsWith('.tsx')) || file.includes('.test.ts')) {
      continue;
    }
    sources.push({ file, code: stripComments(readFileSync(join(SRC_DIR, entry), 'utf8')) });
  }
  return sources;
}

const APP_SOURCES = readAppSources();
const COMPONENTS = APP_SOURCES.filter((s) => s.file.startsWith('components/'));

function count(code: string, pattern: RegExp): number {
  return [...code.matchAll(pattern)].length;
}

const RECORD_CALL = /\brecordFrame\s*\(/g;
const ANIMATION_LOOP = /\brequestAnimationFrame\s*\(/g;

/**
 * recordFrame の第 1 引数(パネル名)を文字列として読む。
 *
 * 文字列の直値でも、同じファイルの const でもよい。定数の名前は問わない。
 */
function recordedPanelName(source: Source): string {
  const call = /\brecordFrame\s*\(\s*([^,)]+?)\s*,/.exec(source.code);
  assert.ok(
    call,
    `${source.file}: recordFrame の第 1 引数を読めない。引数の形を変えたなら、この検査の読み方を合わせる`,
  );
  const argument = call[1];

  const literal = /^['"`]([^'"`]+)['"`]$/.exec(argument);
  if (literal) {
    return literal[1];
  }
  const declaration = new RegExp(`\\bconst\\s+${argument}\\s*(?::\\s*string\\s*)?=\\s*['"\`]([^'"\`]+)['"\`]`).exec(
    source.code,
  );
  assert.ok(
    declaration,
    `${source.file}: recordFrame へ渡す ${argument} の値を読めない。パネル名は、同じファイルの文字列の const か直値で渡す`,
  );
  return declaration[1];
}

describe('フレーム時間を記録する部品', () => {
  const looping = COMPONENTS.filter((s) => count(s.code, ANIMATION_LOOP) > 0);
  const others = COMPONENTS.filter((s) => count(s.code, ANIMATION_LOOP) === 0);

  // 計測は、5 つのパネルのうち p95 が悪いものを探すために行う。ループを持つ部品が
  // 記録をやめると、その部品は報告から黙って消え、重くなっても気付けない。
  // 2 箇所で呼ぶと、1 フレームを 2 つの間隔に割って、実際より速く見える。
  it('描画のループ(requestAnimationFrame)を持つ部品は、recordFrame を 1 箇所で呼ぶ', () => {
    assert.ok(looping.length > 0, '描画のループを持つ部品が 1 個も見つからない');
    const wrong = looping
      .map((s) => ({ file: s.file, calls: count(s.code, RECORD_CALL) }))
      .filter((s) => s.calls !== 1);
    assert.deepEqual(
      wrong,
      [],
      'recordFrame の呼び出しが 1 箇所でない部品がある。ループのコールバックの先頭で、フレームごとに 1 回だけ呼ぶ',
    );
  });

  // 報告はパネル名ごとに 1 列を作る。名前が重なると 2 つの部品の間隔が 1 列に混ざる。
  // 名前は docs/frame-stats.md の手順が読む列の見出しでもある。
  it('パネル名は部品ごとに異なり、commit・depgraph・gauge・scatter・timeseries の 5 つである', () => {
    const names = looping.filter((s) => count(s.code, RECORD_CALL) > 0).map((s) => recordedPanelName(s));
    assert.deepEqual(
      [...names].sort(),
      ['commit', 'depgraph', 'gauge', 'scatter', 'timeseries'],
      '報告に出るパネル名が変わった。部品を足したり名前を変えたりしたなら、docs/frame-stats.md の説明とこの一覧を合わせる',
    );
  });

  // ログのパネルは、DOM と React の再描画で進み、フレームごとのループを持たない。
  // そこで記録すると、間隔はイベントの到着間隔(数百ミリ秒)になり、同じ報告の p95 を壊す。
  it('描画のループを持たない部品は、recordFrame を呼ばない', () => {
    const calling = others.filter((s) => count(s.code, RECORD_CALL) > 0).map((s) => s.file);
    assert.deepEqual(
      calling,
      [],
      'フレームごとのループを持たない部品が recordFrame を呼んでいる。イベントの到着や再描画の間隔を、フレーム時間の報告に混ぜない',
    );
  });
});

describe('計測の開始', () => {
  // 計測を有効にする 2 つの口。モジュールの関数と、コンソールへ載せる関数。
  const ENABLERS = ['setFrameStatsEnabled', 'enableFrameStats'];

  // 何も操作しない間は計測の負荷を掛けない。始めるのは、コンソールで
  // window.nullops.enableFrameStats() を打った人だけにする。
  it('アプリのコードは、自分で計測を有効にしない', () => {
    // 口の名前が変わると、下の走査は何も見つけないまま通ってしまう。先に名前が在ることを見る。
    const framestats = APP_SOURCES.find((s) => s.file === FRAMESTATS);
    assert.ok(framestats, `${FRAMESTATS} が無い。場所を変えたなら、この検査の定数を合わせる`);
    for (const name of ENABLERS) {
      assert.ok(
        new RegExp(`\\b${name}\\b`).test(framestats.code),
        `${FRAMESTATS} に ${name} が無い。計測を有効にする口の名前を変えたなら、この検査の一覧を合わせる`,
      );
    }

    // window.nullops?.enableFrameStats?.() のような、省略可能な呼び出しの形も数える。
    const call = new RegExp(`\\b(?:${ENABLERS.join('|')})\\s*(?:\\?\\.)?\\s*\\(`);
    const enabling = APP_SOURCES.filter((s) => s.file !== FRAMESTATS && call.test(s.code)).map((s) => s.file);
    assert.deepEqual(
      enabling,
      [],
      '計測を有効にする呼び出しが、計測器の外に在る。起動しただけで計測が走らないよう、有効にする操作はコンソールからに限る。画面に切り替えの口を足すなら、この検査を直す',
    );
  });
});
