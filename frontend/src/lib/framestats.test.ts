import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, type TestContext } from 'node:test';

// 計測器は、モジュールに 1 つだけの状態(有効か・標本・前回の報告の時刻)を持ち、
// 読み込んだ時点で window.nullops へ関数を載せる。テストどうしで状態を持ち越さないよう、
// テストごとにクエリを変えて読み込み、別のインスタンスを作る。

type FrameStats = typeof import('./framestats.ts');
type ConsoleApi = NonNullable<Window['nullops']>;

let instance = 0;

async function loadFreshFrameStats(): Promise<FrameStats> {
  instance += 1;
  const loaded: FrameStats = await import(`./framestats.ts?instance=${instance}`);
  return loaded;
}

/** node には window が無い。計測器が関数を載せる先として、空の物体を window に置く。 */
function installWindow(existing?: ConsoleApi): { nullops?: ConsoleApi } {
  const stub: { nullops?: ConsoleApi } = existing === undefined ? {} : { nullops: existing };
  Object.defineProperty(globalThis, 'window', { value: stub, configurable: true, writable: true });
  return stub;
}

/** コンソールに載った関数を取り出す。載っていなければ、その場で失敗させる。 */
function consoleApi(stub: { nullops?: ConsoleApi }): Required<ConsoleApi> {
  const api = stub.nullops;
  assert.ok(api, 'window.nullops が無い');
  const { enableFrameStats, disableFrameStats, frameReport } = api;
  assert.equal(typeof enableFrameStats, 'function', 'window.nullops.enableFrameStats が関数でない');
  assert.equal(typeof disableFrameStats, 'function', 'window.nullops.disableFrameStats が関数でない');
  assert.equal(typeof frameReport, 'function', 'window.nullops.frameReport が関数でない');
  assert.ok(enableFrameStats && disableFrameStats && frameReport);
  return { enableFrameStats, disableFrameStats, frameReport };
}

/** console.info を黙らせ、出た行を配列で読めるようにする。 */
function captureInfo(t: TestContext): () => string[] {
  const info = t.mock.method(console, 'info', () => {});
  return () => info.mock.calls.map((call) => call.arguments.map(String).join(' '));
}

// process.env.NODE_ENV は型の上で読み取り専用なので、Reflect で書き換える。
function setNodeEnv(value: string | undefined): void {
  if (value === undefined) {
    Reflect.deleteProperty(process.env, 'NODE_ENV');
  } else {
    Reflect.set(process.env, 'NODE_ENV', value);
  }
}

const DISABLED = '[framestats] disabled';
const NO_SAMPLES = '[framestats] no samples';

let originalNodeEnv: string | undefined;

beforeEach(() => {
  originalNodeEnv = process.env.NODE_ENV;
});

afterEach(() => {
  setNodeEnv(originalNodeEnv);
  Reflect.deleteProperty(globalThis, 'window');
});

describe('何も操作しない間は計測しない', () => {
  it('読み込んだだけでは無効で、recordFrame を呼び続けても報告を出さず、標本も残さない', async (t) => {
    const lines = captureInfo(t);
    installWindow();
    const stats = await loadFreshFrameStats();

    assert.equal(stats.frameReport(), DISABLED);
    // 60 Hz で 19 秒ぶん。有効なら報告の周期を 3 回またぐ長さ。
    for (let now = 1000; now <= 20000; now += 16) {
      stats.recordFrame('scatter', now);
    }
    assert.deepEqual(lines(), [], '無効の間に console.info へ行が出た');
    assert.equal(stats.frameReport(), DISABLED);

    // 無効の間の呼び出しが内部に残っていれば、有効にした直後の報告や最初の間隔に現れる。
    stats.setFrameStatsEnabled(true);
    assert.equal(stats.frameReport(), NO_SAMPLES);
    stats.recordFrame('scatter', 20016);
    assert.equal(stats.frameReport(), '[framestats] scatter n=0', '無効の間の時刻から間隔を作った');
    assert.deepEqual(lines(), [], '無効の間の時刻を起点に、周期の報告を出した');
  });

  // 開発用のビルドでだけ動く作りにすると、負荷を見たい配布用のビルドで測れない。
  // 逆に配布用でだけ止める作りにすると、開発中は何もしなくても計測が走る。
  for (const nodeEnv of ['production', 'development', undefined]) {
    it(`NODE_ENV が ${nodeEnv ?? '未設定'} でも、既定は無効で、有効にすれば測る`, async (t) => {
      const lines = captureInfo(t);
      setNodeEnv(nodeEnv);
      installWindow();
      const stats = await loadFreshFrameStats();

      assert.equal(stats.frameReport(), DISABLED);
      for (let now = 1000; now <= 12000; now += 16) {
        stats.recordFrame('gauge', now);
      }
      assert.deepEqual(lines(), []);
      assert.equal(stats.frameReport(), DISABLED);

      stats.setFrameStatsEnabled(true);
      stats.recordFrame('gauge', 20000);
      stats.recordFrame('gauge', 20016);
      assert.equal(stats.frameReport(), '[framestats] gauge n=1 mean=16.0 p95=16.0 max=16.0');
    });
  }
});

describe('コンソールからの操作', () => {
  it('window.nullops.enableFrameStats() の後の recordFrame から標本を積み、frameReport() がその時点の報告を返す', async (t) => {
    const lines = captureInfo(t);
    const stub = installWindow();
    const stats = await loadFreshFrameStats();
    const api = consoleApi(stub);

    // 有効にする前の時刻は、最初の間隔の起点にしない。
    stats.recordFrame('gauge', 500);
    api.enableFrameStats();
    // 戻り値が無いので、切り替わったことは 1 行で知らせる。
    assert.deepEqual(lines(), ['[framestats] enabled']);
    assert.equal(api.frameReport(), NO_SAMPLES);

    stats.recordFrame('gauge', 1000);
    assert.equal(api.frameReport(), '[framestats] gauge n=0');
    stats.recordFrame('gauge', 1016);
    stats.recordFrame('gauge', 1036);
    assert.equal(api.frameReport(), '[framestats] gauge n=2 mean=18.0 p95=20.0 max=20.0');
    // コンソールの関数とモジュールの関数は、同じ状態を読む。
    assert.equal(api.frameReport(), stats.frameReport());
  });

  it('有効な間は、前の報告から 5 秒たった recordFrame で、パネルごとの n・mean・p95・max を 1 行で出す', async (t) => {
    const lines = captureInfo(t);
    const stub = installWindow();
    const stats = await loadFreshFrameStats();
    consoleApi(stub).enableFrameStats();
    const before = lines().length;

    // 2 つのパネルが同じ時刻に 1 フレームずつ進む。周期の起点は最初の呼び出しの 1000。
    for (let now = 1000; now < 6000; now += 20) {
      stats.recordFrame('timeseries', now);
      stats.recordFrame('commit', now);
    }
    assert.equal(lines().length, before, '5 秒たつ前に報告を出した');

    stats.recordFrame('timeseries', 6000);
    assert.deepEqual(lines().slice(before), [
      '[framestats] commit n=249 mean=20.0 p95=20.0 max=20.0 | timeseries n=250 mean=20.0 p95=20.0 max=20.0',
    ]);

    // 同じ周期のうちは、ほかのパネルの呼び出しでもう 1 行出さない。
    stats.recordFrame('commit', 6000);
    stats.recordFrame('timeseries', 6020);
    assert.equal(lines().length, before + 1, '5 秒に 2 行以上出した');
  });

  it('平均・p95・最大を、パネルごとに分けて、パネル名の順に並べる', async (t) => {
    captureInfo(t);
    const stub = installWindow();
    const stats = await loadFreshFrameStats();
    const api = consoleApi(stub);
    api.enableFrameStats();

    // scatter は 1〜100 ms の間隔を 1 個ずつ。平均 50.5、最大 100。p95 は、小さい順に
    // 並べた 100 個の 96 番目(下から 95% を越えた最初の値)で、最大とは別の値になる。
    let now = 1000;
    stats.recordFrame('scatter', now);
    for (let interval = 100; interval >= 1; interval -= 1) {
      now += interval;
      stats.recordFrame('scatter', now);
    }
    // depgraph は 10 ms を 3 個。ほかのパネルの間隔が混ざれば、ここが 10.0 でなくなる。
    for (const at of [1000, 1010, 1020, 1030]) {
      stats.recordFrame('depgraph', at);
    }

    assert.equal(
      api.frameReport(),
      '[framestats] depgraph n=3 mean=10.0 p95=10.0 max=10.0 | scatter n=100 mean=50.5 p95=96.0 max=100.0',
    );
  });

  it('無効な間、window.nullops.frameReport() は disabled を返す', async (t) => {
    captureInfo(t);
    const stub = installWindow();
    const stats = await loadFreshFrameStats();
    const api = consoleApi(stub);

    assert.equal(api.frameReport(), DISABLED);
    stats.recordFrame('gauge', 1000);
    stats.recordFrame('gauge', 1016);
    assert.equal(api.frameReport(), DISABLED);
  });

  it('window.nullops.disableFrameStats() の後は記録も報告も止まり、貯めた標本を捨てる', async (t) => {
    const lines = captureInfo(t);
    const stub = installWindow();
    const stats = await loadFreshFrameStats();
    const api = consoleApi(stub);

    api.enableFrameStats();
    for (const at of [1000, 1016, 1032, 1048]) {
      stats.recordFrame('gauge', at);
    }
    assert.equal(api.frameReport(), '[framestats] gauge n=3 mean=16.0 p95=16.0 max=16.0');

    api.disableFrameStats();
    assert.deepEqual(lines(), ['[framestats] enabled', DISABLED]);
    assert.equal(api.frameReport(), DISABLED);

    // 無効にした後は、周期をまたいでも報告を出さない。
    for (let now = 2000; now <= 30000; now += 16) {
      stats.recordFrame('gauge', now);
    }
    assert.equal(lines().length, 2, '無効にした後に console.info へ行が出た');

    // 無効にする前の 3 個が残っていれば、ここに n=3 が出る。
    api.enableFrameStats();
    assert.equal(api.frameReport(), NO_SAMPLES);
  });

  it('無効にして再び有効にしたとき、止めていた間をまたぐ間隔を標本に入れない', async (t) => {
    const lines = captureInfo(t);
    const stub = installWindow();
    const stats = await loadFreshFrameStats();
    const api = consoleApi(stub);

    api.enableFrameStats();
    stats.recordFrame('gauge', 1000);
    stats.recordFrame('gauge', 1016);
    api.disableFrameStats();
    api.enableFrameStats();
    const before = lines().length;

    // 前回の最後の時刻(1016)を起点にすると、88984 ms の間隔が 1 個入って平均と最大を壊す。
    stats.recordFrame('gauge', 90000);
    assert.equal(api.frameReport(), '[framestats] gauge n=0');
    stats.recordFrame('gauge', 90016);
    assert.equal(api.frameReport(), '[framestats] gauge n=1 mean=16.0 p95=16.0 max=16.0');
    // 報告の周期も測り直す。止める前の時刻を起点に「5 秒たった」と数えない。
    assert.equal(lines().length, before, '止めていた間を周期に数えて報告を出した');
  });
});

describe('window.nullops への取り付け', () => {
  it('NODE_ENV が production でも、3 つの関数を載せる', async (t) => {
    captureInfo(t);
    setNodeEnv('production');
    const stub = installWindow();
    await loadFreshFrameStats();

    const api = consoleApi(stub);
    api.enableFrameStats();
    assert.equal(api.frameReport(), NO_SAMPLES);
  });

  it('先に在る window.nullops を置き換えず、同じ物体へ関数を足す', async (t) => {
    captureInfo(t);
    // 同じ名前空間を先に使っている値。型に無いプロパティなので Reflect で置く。
    const existing: ConsoleApi = {};
    Reflect.set(existing, 'other', 'kept');
    const stub = installWindow(existing);
    await loadFreshFrameStats();

    assert.equal(stub.nullops, existing, 'window.nullops が別の物体に置き換わった');
    assert.equal(Reflect.get(existing, 'other'), 'kept');
    consoleApi(stub);
  });

  it('window が無い環境(サーバ側の描画)でも、例外を出さずに読み込める', async () => {
    // ページは静的に書き出すので、ビルドのときに window の無い node がこのモジュールを評価する。
    const stats = await loadFreshFrameStats();
    assert.equal(stats.frameReport(), DISABLED);
  });
});
