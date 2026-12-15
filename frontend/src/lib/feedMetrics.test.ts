import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { afterEach, describe, it, type TestContext } from 'node:test';

// 折れ線とタコメータが使う購読(subscribeMetrics)を、Wails のランタイム抜きで動かす。
//
// feed.ts は、wails build が生成するモジュール(frontend/wailsjs)を import する。生成物は
// ウィンドウの中でしか動かず、拡張子なしの指定は node では解決もできない。import の解決を
// 差し替えて、このファイルの中の代役を読ませる。代役は data: の URL で渡す。生成物が
// 在るかどうかで結果を変えないため。

type Listener = (...data: unknown[]) => void;

// イベント名ごとの、登録中のリスナー。本物のランタイムと同じく、EventsOn の戻り値は
// 登録したリスナー 1 個だけを外し、EventsOff はそのイベント名のリスナーをすべて外す。
// 後者まで真似るのは、購読の解除が EventsOff に書き換わったとき、同じイベントを聞く
// もう 1 枚のパネルが止まることを、テストで見えるようにするため。
const listeners = new Map<string, Listener[]>();

const runtimeDouble = {
  on(eventName: string, listener: Listener): () => void {
    listeners.set(eventName, [...(listeners.get(eventName) ?? []), listener]);
    return () => {
      listeners.set(
        eventName,
        (listeners.get(eventName) ?? []).filter((registered) => registered !== listener),
      );
    };
  },
  off(eventName: string): void {
    listeners.delete(eventName);
  },
};

/** Go がイベントを 1 回送ったことにする。本物と同じく、payload は 1 個だけ渡す。 */
function emit(eventName: string, payload: unknown): void {
  for (const listener of [...(listeners.get(eventName) ?? [])]) {
    listener(payload);
  }
}

// 代役のモジュールは別のモジュールとして評価されるので、上の変数を直に参照できない。
// グローバルの 1 個の名前を経由して渡す。
const DOUBLE_KEY = '__nullopsFeedMetricsRuntimeDouble';
Reflect.set(globalThis, DOUBLE_KEY, runtimeDouble);

function moduleUrl(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`;
}

const RUNTIME_URL = moduleUrl(
  [
    `const double = globalThis[${JSON.stringify(DOUBLE_KEY)}];`,
    'export function EventsOn(eventName, callback) { return double.on(eventName, callback); }',
    'export function EventsOff(eventName, ...more) { for (const name of [eventName, ...more]) double.off(name); }',
  ].join('\n'),
);
// このファイルは初期表示の取得を調べない。import を満たすためだけに置く。
const APP_URL = moduleUrl(
  "export function Snapshot() { return Promise.reject(new Error('Snapshot is not available in this test')); }",
);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('/wailsjs/runtime/runtime')) {
      return { url: RUNTIME_URL, shortCircuit: true };
    }
    if (specifier.endsWith('/wailsjs/go/main/App')) {
      return { url: APP_URL, shortCircuit: true };
    }
    // feed.ts が隣のモジュールを拡張子なしで import しても読めるよう、相対の指定に .ts を補う
    // (バンドラはこの形を解決するが、node は解決しない)。
    const extensionless = specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier);
    return nextResolve(extensionless ? `${specifier}.ts` : specifier, context);
  },
});

// 差し替えを登録した後に読み込む。静的な import は登録より先に解決されてしまう。
const { subscribeMetrics } = await import('./feed.ts');

// Go の生成器が送るイベント名。両側で同じ文字列でなければ、フレームは 1 個も届かない。
const METRIC_EVENT = 'nullops:metric';

/** Go が送る 1 フレームと同じ形の payload。 */
function metricPayload(seq: number): unknown {
  return {
    series: [
      { id: 'cpu', unit: '%', display: 41.5 },
      { id: 'mem', unit: 'GiB', display: 12.3 },
      { id: 'net', unit: 'Mbps', display: 880 },
    ],
    point: { seq, values: [0.4, 0.5, 0.6] },
    gauge: { seq, value: 0.4, display: 40, zone: 'nominal', label: 'utilization' },
  };
}

/** 購読して、届いたフレームを配列で読めるようにする。 */
function subscribeCollecting(): { received: unknown[]; unsubscribe: () => void } {
  const received: unknown[] = [];
  const unsubscribe = subscribeMetrics((frame) => {
    received.push(frame);
  });
  return { received, unsubscribe };
}

/** console.error を黙らせ、呼ばれた回数を読めるようにする。 */
function captureErrors(t: TestContext): () => number {
  const error = t.mock.method(console, 'error', () => {});
  return () => error.mock.callCount();
}

afterEach(() => {
  listeners.clear();
});

describe('subscribeMetrics', () => {
  it('nullops:metric で届いたフレームを、送られた順に、そのままコールバックへ渡す', (t) => {
    const errors = captureErrors(t);
    const { received } = subscribeCollecting();
    const first = metricPayload(1);
    const second = metricPayload(2);

    emit(METRIC_EVENT, first);
    emit(METRIC_EVENT, second);
    // ほかのフィードのイベントは、形が同じでも受け取らない。
    emit('nullops:log', metricPayload(3));

    assert.equal(received.length, 2);
    assert.equal(received[0], first);
    assert.equal(received[1], second);
    assert.equal(errors(), 0);
  });

  it('フレームの形でない payload は、コールバックへ渡さず、console.error に 1 回ずつ記録する', (t) => {
    const errors = captureErrors(t);
    const { received } = subscribeCollecting();

    // パネルは受け取ったフレームの point と gauge と series をそのまま読む。欠けたものを
    // 渡すと、描画の途中で例外になって、そのパネルが止まる。
    const { series, point, gauge } = metricPayload(1) as { series: unknown; point: unknown; gauge: unknown };
    const malformed: unknown[] = [
      undefined,
      null,
      'frame',
      42,
      {},
      { series, point },
      { series, gauge },
      { point, gauge },
      { series, point: null, gauge },
      { series, point, gauge: null },
      { series: 'cpu', point, gauge },
    ];
    for (const [i, payload] of malformed.entries()) {
      emit(METRIC_EVENT, payload);
      assert.equal(received.length, 0, `${i} 番目の payload がコールバックへ渡った: ${JSON.stringify(payload)}`);
      assert.equal(errors(), i + 1, `${i} 番目の payload を console.error に記録していない`);
    }

    // 形の崩れた payload の後も、購読は生きている。
    const valid = metricPayload(2);
    emit(METRIC_EVENT, valid);
    assert.deepEqual(received, [valid]);
    assert.equal(errors(), malformed.length);
  });

  it('戻り値を呼ぶと、その購読のコールバックは以後呼ばれない', (t) => {
    captureErrors(t);
    const { received, unsubscribe } = subscribeCollecting();

    emit(METRIC_EVENT, metricPayload(1));
    unsubscribe();
    emit(METRIC_EVENT, metricPayload(2));

    assert.equal(received.length, 1, '解除した後のフレームがコールバックへ渡った');
  });

  it('2 つの購読の片方を解除しても、もう片方にはフレームが届き続ける', (t) => {
    captureErrors(t);
    // 折れ線とタコメータの 2 枚が、同じイベントを別々に購読する。
    const timeseries = subscribeCollecting();
    const gauge = subscribeCollecting();

    emit(METRIC_EVENT, metricPayload(1));
    timeseries.unsubscribe();
    emit(METRIC_EVENT, metricPayload(2));
    emit(METRIC_EVENT, metricPayload(3));

    assert.equal(timeseries.received.length, 1, '解除した側にフレームが届いた');
    assert.equal(
      gauge.received.length,
      3,
      '片方の解除で、もう片方の購読まで外れた。解除は EventsOn の戻り値で行い、イベント名のリスナーをすべて外す EventsOff を使わない',
    );
  });
});
