import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

// feed.ts は Wails が生成するバインディング(frontend/wailsjs)を import する。生成物は
// ウィンドウの中でしか動かないので、import の解決を差し替えて、このファイルの中の偽物を読ませる。
// 偽物は data: の URL で渡す。生成物のファイルが在るかどうかに、テストの結果を左右させないため。

type Listener = (...data: unknown[]) => void;

type FakeWails = {
  /** イベント名ごとの、登録中のリスナー。 */
  listeners: Map<string, Listener[]>;
  /** イベント名に紐づく全リスナーを外す API が呼ばれた記録。 */
  offCalls: string[][];
  /** Snapshot の束縛の代わり。テストごとに差し替える。 */
  snapshot: () => Promise<unknown>;
  on(eventName: string, listener: Listener): () => void;
  emit(eventName: string, ...data: unknown[]): void;
};

const fakeWails: FakeWails = {
  listeners: new Map(),
  offCalls: [],
  snapshot: () => Promise.resolve({}),
  // 本物の EventsOn と同じく、登録したリスナー 1 個だけを外す関数を返す。
  on(eventName, listener) {
    const registered = this.listeners.get(eventName) ?? [];
    registered.push(listener);
    this.listeners.set(eventName, registered);
    return () => {
      const current = this.listeners.get(eventName) ?? [];
      this.listeners.set(
        eventName,
        current.filter((l) => l !== listener),
      );
    };
  },
  emit(eventName, ...data) {
    for (const listener of [...(this.listeners.get(eventName) ?? [])]) {
      listener(...data);
    }
  },
};

// 偽物のモジュールは別のモジュールとして評価されるので、この変数を直に参照できない。
// グローバルの 1 個の名前を経由して渡す。
const FAKE_KEY = '__nullopsFeedLogFakeWails';
Reflect.set(globalThis, FAKE_KEY, fakeWails);

function moduleUrl(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`;
}

const FAKE_APP_URL = moduleUrl(`export function Snapshot() { return globalThis.${FAKE_KEY}.snapshot(); }`);
const FAKE_RUNTIME_URL = moduleUrl(
  [
    `export function EventsOn(eventName, callback) { return globalThis.${FAKE_KEY}.on(eventName, callback); }`,
    `export function EventsOff(...eventNames) { globalThis.${FAKE_KEY}.offCalls.push(eventNames); }`,
  ].join('\n'),
);

registerHooks({
  resolve(request, context, nextResolve) {
    if (request.endsWith('wailsjs/go/main/App')) {
      return { url: FAKE_APP_URL, shortCircuit: true };
    }
    if (request.endsWith('wailsjs/runtime/runtime')) {
      return { url: FAKE_RUNTIME_URL, shortCircuit: true };
    }
    // feed.ts が隣のモジュールを拡張子なしで import しても読めるよう、相対の指定に .ts を補う
    // (バンドラはこの形を解決するが、node は解決しない)。
    const extensionless = request.startsWith('.') && !/\.[a-z]+$/.test(request);
    return nextResolve(extensionless ? `${request}.ts` : request, context);
  },
});

// 差し替えを登録した後に読み込む。静的な import は登録より先に解決されてしまう。
const { loadSnapshot, subscribeLog } = await import('./feed.ts');

// Go の logsource.go の logEventName と同じ文字列。両側でそろっていなければ、ログは 1 行も届かない。
const LOG_EVENT = 'nullops:log';

function logLine(seq: number): Record<string, unknown> {
  return { seq, atMs: 1_700_000_000_000 + seq, tool: 'cargo', phase: 'build', level: 'info', text: `line ${seq}` };
}

beforeEach(() => {
  fakeWails.listeners.clear();
  fakeWails.offCalls.length = 0;
  fakeWails.snapshot = () => Promise.resolve({});
});

afterEach(() => {
  mock.restoreAll();
});

describe('subscribeLog', () => {
  it('nullops:log を購読し、届いた行の配列をそのまま渡す', () => {
    const received: unknown[] = [];
    subscribeLog((lines) => received.push(lines));

    assert.deepEqual(
      [...fakeWails.listeners.keys()],
      [LOG_EVENT],
      `購読したイベント名が ${LOG_EVENT} でない。Go の logsource.go の logEventName と同じ文字列にする。`,
    );

    const batch = [logLine(1)];
    fakeWails.emit(LOG_EVENT, batch);
    assert.deepEqual(received, [batch], '届いた行の配列が、受け取る側の関数へ 1 回だけ渡っていない。');
  });

  it('戻り値を呼ぶと、その購読だけが止まり、同じイベントのほかの購読は続く', () => {
    const first: unknown[] = [];
    const second: unknown[] = [];
    const unsubscribeFirst = subscribeLog((lines) => first.push(lines));
    subscribeLog((lines) => second.push(lines));

    unsubscribeFirst();
    fakeWails.emit(LOG_EVENT, [logLine(1)]);

    assert.equal(first.length, 0, '解除した購読に行が届いた。subscribeLog は EventsOn が返した解除の関数を返す。');
    assert.equal(
      second.length,
      1,
      '解除していない購読まで止まった。イベント名に紐づく全リスナーを外す API(EventsOff)で解除しない。',
    );
    assert.deepEqual(
      fakeWails.offCalls,
      [],
      'EventsOff を呼んだ。同じイベントを購読するほかのパネルの購読まで切れるので、EventsOn が返した関数で解除する。',
    );
  });

  it('配列でない payload は渡さず、console.error に 1 回だけ記録する', () => {
    // 画面には本物のエラーを出さない。擬似ダッシュボードの上では、実在の障害と見分けがつかなくなるため。
    const errors = mock.method(console, 'error', () => {});
    const received: unknown[] = [];
    subscribeLog((lines) => received.push(lines));

    fakeWails.emit(LOG_EVENT, { seq: 1 });

    assert.equal(
      received.length,
      0,
      '配列でない payload を受け取る側へ渡した。パネルは配列として扱うので、描画で落ちる。',
    );
    assert.equal(
      errors.mock.callCount(),
      1,
      '配列でない payload を console.error に記録していない(または 2 回以上記録した)。',
    );
  });
});

describe('loadSnapshot', () => {
  it('Snapshot の束縛が返した値で解決する', async () => {
    const snapshot = { log: [logLine(1), logLine(2)] };
    fakeWails.snapshot = () => Promise.resolve(snapshot);

    assert.equal(
      await loadSnapshot(),
      snapshot,
      'loadSnapshot が、Snapshot の束縛が返した値と別の値で解決した。束縛の戻り値を、加工せずにそのまま返す。',
    );
  });

  it('Snapshot の束縛の失敗を握りつぶさず、呼び出し側へ伝える', async () => {
    // パネルは失敗を受けて console.error に記録し、0 行で始める。ここで握りつぶすと、
    // パネルは空のスナップショットを正常な値として扱ってしまい、失敗の記録が残らない。
    const failure = new Error('binding is not ready');
    fakeWails.snapshot = () => Promise.reject(failure);

    await assert.rejects(
      loadSnapshot(),
      (reason) => reason === failure,
      'loadSnapshot が、Snapshot の束縛の失敗を呼び出し側へ伝えなかった。失敗を catch せず、束縛の Promise をそのまま返す。',
    );
  });
});
