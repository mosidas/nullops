/**
 * 依存グラフの世代の取り込みと、モデル座標をキャンバス座標へ写す配置・塗りの色を決める純関数群。
 *
 * 描画コンポーネントから分離するのは、配置の計算と Canvas への副作用を
 * 分けておく規律のため。ノードの座標そのものは Go 側が
 * 生成し、ここでは写像だけを行う。
 */

/** キャンバス上のノードの中心と半径。 */
export type NodePlacement = { cx: number; cy: number; radius: number };

/**
 * 描画領域の短辺のうち、単位正方形（各軸 -1〜1）の半分に割り当てる比。
 *
 * 1.0 にすると座標 ±1 のノードが枠の縁に接し、円とラベルが切れる。
 * ノードの半径とラベルのぶんを残す値にする。
 */
const FIT_RATIO = 0.42;

/**
 * ノードの半径の下限と、負荷 1.0 で足される幅（いずれも描画領域の短辺に対する比）。
 *
 * hub クラスタは 14 ノードがスプレッド半径 0.32 の円内に密集する。
 * 旧値（0.022 / 0.032）のままだと高負荷ノードの円が
 * 隣接ノードと塗り潰し合うほど重なるおそれがあるため、旧値の 65% へ縮小した
 * 暫定値にする。最終値は配布ビルドの目視で決める。
 */
const RADIUS_BASE_RATIO = 0.0143;
const RADIUS_LOAD_RATIO = 0.0208;

/** ノードの半径の下限（CSS ピクセル）。小さい枠でも円が消えないようにする。 */
const MIN_RADIUS = 1.5;

/**
 * モデル座標（各軸 -1〜1）と負荷を、キャンバス上の中心座標と半径へ写す。
 *
 * y を反転させるのは、モデル座標が上向きを正とするのに対して
 * Canvas の y 軸が下向きを正であるため。
 */
export function placeNode(x: number, y: number, load: number, view: { width: number; height: number }): NodePlacement {
  const short = Math.min(view.width, view.height);
  const scale = short * FIT_RATIO;

  return {
    cx: view.width / 2 + x * scale,
    cy: view.height / 2 - y * scale,
    // 負荷が大きいノードほど大きくする。
    // 下限を置くのは、負荷 0 のノードが点にならず円として読めるようにするため。
    radius: Math.max(short * (RADIUS_BASE_RATIO + RADIUS_LOAD_RATIO * load), MIN_RADIUS),
  };
}

/**
 * 2 値を比 t で混ぜる。t が 0 なら a、1 なら b をそのまま返す。
 *
 * 端点を条件分岐で返すのは、a + (b - a) * t が t = 1 でも浮動小数の
 * 丸めにより b と厳密には一致しないため。
 */
export function lerp(a: number, b: number, t: number): number {
  if (t <= 0) {
    return a;
  }
  if (t >= 1) {
    return b;
  }
  return a + (b - a) * t;
}

/**
 * 補間のための 2 世代ぶんのグラフと、最新が届いた時刻。
 *
 * 1 つの値にまとめて持つのは、3 つを別々に更新すると描画側が
 * 世代の食い違った組み合わせを読みうるため。
 */
export type GraphGenerations<G> = { previous: G; latest: G; arrivedAt: number };

/**
 * 新しいグラフを取り込む。Seq が進んでいないものは捨てる。
 *
 * 購読とスナップショットの取得が同じ世代・古い世代を重ねて運ぶため、
 * Seq が大きいほうだけを描画対象にする。
 */
export function advanceGraph<G extends { seq: number }>(
  current: GraphGenerations<G>,
  incoming: G,
  now: number,
): GraphGenerations<G> {
  if (incoming.seq <= current.latest.seq) {
    return current;
  }
  return { previous: current.latest, latest: incoming, arrivedAt: now };
}

/** 配置に要るノードの形。GraphNode のほかの欄は読まない。 */
type NodeLike = { id: string; x: number; y: number; load: number };

/**
 * 最新の世代のノードを、直前の世代からの補間の比 t で配置し、placements へ書く。
 *
 * 索引と出力の Map を呼び出し側から受け取るのは、毎フレーム呼ばれるため、
 * Map を作り直さないため。
 */
export function placeNodes(
  previousNodes: readonly NodeLike[],
  latestNodes: readonly NodeLike[],
  t: number,
  view: { width: number; height: number },
  previousById: Map<string, NodeLike>,
  placements: Map<string, NodePlacement>,
): void {
  previousById.clear();
  for (const node of previousNodes) {
    previousById.set(node.id, node);
  }

  placements.clear();
  for (const node of latestNodes) {
    const previous = previousById.get(node.id);
    if (previous === undefined) {
      // 直前の世代に居ないノードは補間せず最新の座標をそのまま使う。
      // 原点から飛んでくるように見せないため。
      placements.set(node.id, placeNode(node.x, node.y, node.load, view));
      continue;
    }
    // 負荷も混ぜるのは、半径だけが毎秒 1 回跳ねると座標を補間した意味が
    // 消えるため。座標の補間が要件で、半径はその見え方に従う。
    placements.set(
      node.id,
      placeNode(lerp(previous.x, node.x, t), lerp(previous.y, node.y, t), lerp(previous.load, node.load, t), view),
    );
  }
}

/** 健康状態ごとの塗りの色。dim は 3 値以外に使う。 */
export type HealthColors = { ok: string; warn: string; down: string; dim: string };

/**
 * 健康状態を色へ写す。ok・warn・down を互いに異なる色にする。
 *
 * 未知の値を ok ではなく dim へ落とすのは、Go 側が 3 値以外を返しえない契約
 * を破ったときに、正常として見過ごさないため。
 */
export function healthColor(health: string, colors: HealthColors): string {
  switch (health) {
    case 'ok':
      return colors.ok;
    case 'warn':
      return colors.warn;
    case 'down':
      return colors.down;
    default:
      return colors.dim;
  }
}
