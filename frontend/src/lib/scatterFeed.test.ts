import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { beforeEach, describe, it, mock } from 'node:test';

// feed.ts は Wails が生成するバインディング(wailsjs/)を読み込む。その実体はアプリの WebView の
// 中でしか動かないので、このファイルの中だけで読み込み先を差し替え、購読の登録を記録する
// 偽物に向ける。製品のコードと npm test のコマンドは変えない。

type Listener = (...data: unknown[]) => void;
type Registration = { eventName: string; listener: Listener; cancelled: boolean };

// 偽物を data: の URL のモジュールにするのは、テストの補助のファイルを増やさずに、feed.ts と
// このテストが同じモジュール(同じ registrations)を読めるようにするため。
const RUNTIME_STUB_URL = `data:text/javascript,${encodeURIComponent(`
  export const registrations = [];
  export function EventsOn(eventName, listener) {
    const registration = { eventName, listener, cancelled: false };
    registrations.push(registration);
    return () => {
      registration.cancelled = true;
    };
  }
`)}`;
// 初期表示の取得は、ここでは呼ばない。読み込みが通るように名前だけを用意する。
const APP_STUB_URL = `data:text/javascript,${encodeURIComponent(`
  export function Snapshot() {
    return Promise.reject(new Error('このテストでは Snapshot を呼ばない'));
  }
`)}`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('/wailsjs/runtime/runtime')) {
      return { url: RUNTIME_STUB_URL, shortCircuit: true };
    }
    if (specifier.endsWith('/wailsjs/go/main/App')) {
      return { url: APP_STUB_URL, shortCircuit: true };
    }
    // feed.ts が隣のモジュールを拡張子なしで import しても読めるよう、相対の指定に .ts を補う
    // (バンドラはこの形を解決するが、node は解決しない)。
    const extensionless = specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier);
    return nextResolve(extensionless ? `${specifier}.ts` : specifier, context);
  },
});

// 差し替えは、登録より後に読み込むモジュールにだけ効く。静的な import は登録より先に
// 解決されるので、対象は登録の後に動的に読む。
const { subscribeScatter } = await import('./feed.ts');
const runtimeStub: { registrations: Registration[] } = await import(RUNTIME_STUB_URL);
const registrations = runtimeStub.registrations;

describe('subscribeScatter', () => {
  beforeEach(() => {
    registrations.length = 0;
  });

  // Go の側は、同じ文字列を TestScatterSourceEventName が固定している。両側のテストが同じ
  // 文字列を持つので、片方だけ名前を変えると、変えた側のテストが失敗する。名前がずれると、
  // 点群は送られ続けるのに画面には 1 点も出ない。
  it('点群の更新を nullops:scatter の名前で購読する', () => {
    subscribeScatter(() => {});

    assert.deepEqual(
      registrations.map((r) => r.eventName),
      ['nullops:scatter'],
      'subscribeScatter が登録したイベント名が、Go の scatterEventName と違う。名前を変えるときは、Go の側とこのテストを一緒に直す。',
    );
  });

  it('点群の形の payload を、受け手へそのまま渡す', () => {
    const received: unknown[] = [];
    subscribeScatter((cloud) => {
      received.push(cloud);
    });

    const cloud = { seq: 3, points: [{ x: 0, y: 0, z: 0, s: 1, c: 0.5 }] };
    registrations[0].listener(cloud);

    assert.equal(received.length, 1, '点群の形の payload が受け手に届いていない');
    assert.equal(received[0], cloud, '受け手に届いた点群が、イベントの payload と別のオブジェクトになっている');
  });

  // 形の違う payload をそのまま渡すと、描画のループが points を読んだところで例外になり、
  // パネルが止まる。画面にはエラーを出さない決まりなので、渡さずにコンソールへ記録する。
  it('点群の形でない payload は受け手へ渡さず、コンソールに記録する', () => {
    const received: unknown[] = [];
    subscribeScatter((cloud) => {
      received.push(cloud);
    });
    const logged = mock.method(console, 'error', () => {});

    try {
      const malformed: unknown[] = [undefined, null, 42, 'points', {}, { points: 'x' }, [{ x: 0, y: 0, z: 0 }]];
      for (let i = 0; i < malformed.length; i += 1) {
        registrations[0].listener(malformed[i]);
        assert.equal(received.length, 0, `点群の形でない payload(${i} 番目)が受け手に届いた`);
        assert.equal(logged.mock.callCount(), i + 1, `点群の形でない payload(${i} 番目)を、コンソールに記録していない`);
      }
    } finally {
      logged.mock.restore();
    }
  });

  // 同じイベントをほかの場所でも購読できるように、解除は自分の購読だけに効かせる。
  it('戻り値を呼ぶと、その購読だけが解除される', () => {
    const unsubscribeFirst = subscribeScatter(() => {});
    subscribeScatter(() => {});

    unsubscribeFirst();

    assert.deepEqual(
      registrations.map((r) => r.cancelled),
      [true, false],
      'subscribeScatter の戻り値が、自分の購読の解除になっていない。EventsOn が返す解除の関数をそのまま返す。',
    );
  });
});
