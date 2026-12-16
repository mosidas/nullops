import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { afterEach, describe, it, mock } from 'node:test';

// コミットと依存グラフの購読(subscribeCommits・subscribeGraph)を、Wails のランタイム抜きで動かす。
//
// feed.ts は、wails build が生成する wailsjs の 2 つのモジュールを import する。node には
// WebView のランタイムが無く、生成物も拡張子なしの指定では解決できないので、解決の段で
// 代役のモジュールへ差し替える。差し替えは feed.ts を読み込む前に登録する必要があり、
// 静的な import は登録より先に評価されるため、feed.ts は下で動的に読み込む。

type Listener = (...data: unknown[]) => void;

type RuntimeStub = {
  eventsOn: (eventName: string, callback: Listener) => () => void;
  eventsOff: (eventName: string) => void;
};

// イベント名ごとのリスナー。本物のランタイムと同じく、EventsOn の戻り値はそのリスナーだけを外し、
// EventsOff はそのイベント名のリスナーをすべて外す。
const listeners = new Map<string, Set<Listener>>();

const runtimeStub: RuntimeStub = {
  eventsOn(eventName, callback) {
    const set = listeners.get(eventName) ?? new Set<Listener>();
    listeners.set(eventName, set);
    set.add(callback);
    return () => {
      set.delete(callback);
    };
  },
  eventsOff(eventName) {
    listeners.delete(eventName);
  },
};

// 代役のモジュールは data: の URL で渡すので、このファイルの変数を直に参照できない。
// グローバルに置いた 1 個の物体を経由して、上のリスナーの表へつなぐ。
const STUB_KEY = 'nullopsWailsRuntimeStub';
Object.defineProperty(globalThis, STUB_KEY, { value: runtimeStub });

function stubModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`;
}

const RUNTIME_MODULE = stubModule(`
  const stub = globalThis[${JSON.stringify(STUB_KEY)}];
  export const EventsOn = (eventName, callback) => stub.eventsOn(eventName, callback);
  export const EventsOff = (eventName) => stub.eventsOff(eventName);
  export const EventsOffAll = () => { throw new Error('EventsOffAll は代役に無い'); };
`);

// このファイルは初期表示の取得を調べない。import を満たすためだけに置く。
const APP_MODULE = stubModule(`
  export const Snapshot = () => Promise.reject(new Error('Snapshot は代役に無い'));
`);

registerHooks({
  resolve(request, context, nextResolve) {
    if (request.endsWith('/wailsjs/runtime/runtime')) {
      return { url: RUNTIME_MODULE, shortCircuit: true };
    }
    if (request.endsWith('/wailsjs/go/main/App')) {
      return { url: APP_MODULE, shortCircuit: true };
    }
    // feed.ts が隣のモジュールを拡張子なしで import しても読めるよう、相対の指定に .ts を補う
    // (バンドラはこの形を解決するが、node は解決しない)。
    const extensionless = request.startsWith('.') && !/\.[a-z]+$/.test(request);
    return nextResolve(extensionless ? `${request}.ts` : request, context);
  },
});

const feedModule = import('./feed.ts');

/** Go 側が EventsEmit で送ったのと同じ形で、購読中のリスナーへ payload を届ける。 */
function emit(eventName: string, payload: unknown): void {
  for (const listener of [...(listeners.get(eventName) ?? [])]) {
    listener(payload);
  }
}

const COMMIT_EVENT = 'nullops:commit';
const GRAPH_EVENT = 'nullops:graph';

const VALID_COMMITS = [
  { seq: 1, id: 'a1b2c3d', lane: 0, parents: [], branch: 'main', summary: 'chore: bump lockfile' },
];
const VALID_GRAPH = { seq: 1, nodes: [], edges: [] };

afterEach(() => {
  mock.restoreAll();
  listeners.clear();
});

describe('subscribeCommits', () => {
  // 形の違う payload をコールバックへ通すと、パネルは配列として併合しようとして例外を出す。
  // 擬似のダッシュボードに本物のエラーを出さないため、コンソールへの記録だけに留める。
  it('配列でない payload ではコールバックを呼ばず、1 件ごとに console.error へ記録する', async () => {
    const { subscribeCommits } = await feedModule;
    const errors = mock.method(console, 'error', () => {});
    const received: unknown[] = [];
    const unsubscribe = subscribeCommits((commits) => received.push(commits));

    const malformed: unknown[] = [undefined, null, 'a1b2c3d', 7, { seq: 1 }];
    for (const payload of malformed) {
      emit(COMMIT_EVENT, payload);
    }
    assert.deepEqual(received, [], '配列でない payload がコールバックへ届いた');
    assert.equal(errors.mock.callCount(), malformed.length);

    // 購読そのものが届いていない(イベント名の食い違いなど)ために呼ばれなかったのではないことを、
    // 正しい形の payload が届くことで確かめる。
    emit(COMMIT_EVENT, VALID_COMMITS);
    assert.deepEqual(received, [VALID_COMMITS]);
    assert.equal(errors.mock.callCount(), malformed.length, '正しい形の payload で console.error が出た');

    unsubscribe();
  });
});

describe('subscribeGraph', () => {
  // パネルは nodes と edges の両方を走査する。片方でも配列でなければ、描画の途中で例外になる。
  it('nodes と edges のどちらかが配列でない payload ではコールバックを呼ばず、1 件ごとに console.error へ記録する', async () => {
    const { subscribeGraph } = await feedModule;
    const errors = mock.method(console, 'error', () => {});
    const received: unknown[] = [];
    const unsubscribe = subscribeGraph((graph) => received.push(graph));

    const malformed: unknown[] = [
      undefined,
      null,
      'graph',
      [],
      { seq: 1 },
      { seq: 1, nodes: [] },
      { seq: 1, edges: [] },
      { seq: 1, nodes: {}, edges: [] },
      { seq: 1, nodes: [], edges: 'none' },
    ];
    for (const payload of malformed) {
      emit(GRAPH_EVENT, payload);
    }
    assert.deepEqual(received, [], 'グラフの形でない payload がコールバックへ届いた');
    assert.equal(errors.mock.callCount(), malformed.length);

    emit(GRAPH_EVENT, VALID_GRAPH);
    assert.deepEqual(received, [VALID_GRAPH]);
    assert.equal(errors.mock.callCount(), malformed.length, '正しい形の payload で console.error が出た');

    unsubscribe();
  });
});

describe('購読の解除', () => {
  // パネルはアンマウントのときに、購読の戻り値を呼ぶ。解除の後にコールバックが動くと、
  // 外れたパネルの描画の対象を書き換え続ける。イベント名ごとに全部を外す作りにすると、
  // 同じイベントを購読しているほかの部品まで止まる。
  it('戻り値を呼ぶと、その購読のコールバックだけが以後呼ばれなくなる', async () => {
    const { subscribeCommits, subscribeGraph } = await feedModule;

    const commitCalls = { removed: 0, kept: 0 };
    const removeCommits = subscribeCommits(() => {
      commitCalls.removed += 1;
    });
    const keepCommits = subscribeCommits(() => {
      commitCalls.kept += 1;
    });
    const graphCalls = { removed: 0, kept: 0 };
    const removeGraph = subscribeGraph(() => {
      graphCalls.removed += 1;
    });
    const keepGraph = subscribeGraph(() => {
      graphCalls.kept += 1;
    });

    emit(COMMIT_EVENT, VALID_COMMITS);
    emit(GRAPH_EVENT, VALID_GRAPH);
    assert.deepEqual(commitCalls, { removed: 1, kept: 1 });
    assert.deepEqual(graphCalls, { removed: 1, kept: 1 });

    removeCommits();
    removeGraph();
    emit(COMMIT_EVENT, VALID_COMMITS);
    emit(GRAPH_EVENT, VALID_GRAPH);
    assert.deepEqual(commitCalls, { removed: 1, kept: 2 }, 'コミットの購読の解除が、自分だけを外していない');
    assert.deepEqual(graphCalls, { removed: 1, kept: 2 }, 'グラフの購読の解除が、自分だけを外していない');

    keepCommits();
    keepGraph();
  });
});
