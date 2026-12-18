/**
 * コミットグラフの履歴の併合と、行と列の配置・線の濃さ・文字の切り詰めを決める純関数群。
 *
 * 描画コンポーネントから分離するのは、配置の計算と Canvas への副作用を
 * 分けておく規律のため。
 * レーンの割り当てそのものは Go 側の責務であり、ここでは行わない。
 */

/** 行の刻みと列の刻み。1 フレームぶんの配置をまとめて持つ。 */
export type CommitRowLayout = {
  rowHeight: number;
  laneStep: number;
  laneOriginX: number;
  textOriginX: number;
};

/** 行の高さ（CSS ピクセル）。等幅の 1 行が窮屈にならない下限として置く。 */
const ROW_HEIGHT = 16;

/** レーンどうしの横の間隔（CSS ピクセル）。点の直径より広く取る。 */
const LANE_STEP = 11;

/** 最初のレーンの中心を左端からどれだけ離すか（CSS ピクセル）。 */
const LANE_ORIGIN_X = 9;

/** レーンの列と文字の始まりのあいだの余白（CSS ピクセル）。 */
const TEXT_GAP = 10;

/**
 * 描画領域とレーン数から行と列の刻みを決める。
 *
 * 刻みを枠の寸法に比例させず定数にするのは、枠が縦に伸びたときに
 * 行を太らせるのではなく行数を増やすほうが、履歴として読めるため。
 * 幅にだけ追随させるのは、レーンの列が文字の領域を潰さないようにするため。
 */
export function commitRowLayout(view: { width: number; height: number }, laneCount: number): CommitRowLayout {
  const lanes = Math.max(1, laneCount);
  // レーンの列に使ってよい幅は枠の 4 割まで。狭い枠でレーンが増えても
  // ブランチ名と要約の領域が消えないようにする。
  const maxLaneWidth = Math.max(LANE_STEP, view.width * 0.4);
  const laneStep = Math.min(LANE_STEP, maxLaneWidth / lanes);
  const laneOriginX = Math.min(LANE_ORIGIN_X, view.width / 2);

  return {
    rowHeight: ROW_HEIGHT,
    laneStep,
    laneOriginX,
    textOriginX: laneOriginX + laneStep * (lanes - 1) + TEXT_GAP,
  };
}

/**
 * 行の添字（0 が最新・上端）を y 座標へ写す。
 *
 * 行の中心を返すのは、点も文字のベースラインもこの位置を基準に置くため。
 */
export function commitRowY(index: number, layout: CommitRowLayout): number {
  return layout.rowHeight * (index + 0.5);
}

/** レーン番号を x 座標へ写す。0（主線）が最も左になる。 */
export function commitLaneX(lane: number, layout: CommitRowLayout): number {
  return layout.laneOriginX + layout.laneStep * lane;
}

/**
 * 枠に収まる行数を返す。
 *
 * 1 以上に切り上げるのは、枠が行の高さより低いときに 0 件を返して
 * 図が完全に消えるのを防ぐため。実際に描くかどうか（寸法が 0 のとき）は
 * 呼び出し側が判断する。
 */
export function visibleCommitCount(view: { width: number; height: number }, layout: CommitRowLayout): number {
  return Math.max(1, Math.floor(view.height / layout.rowHeight));
}

/** 併合と配置に要るコミットの形。Commit のほかの欄は読まない。 */
type CommitLike = { seq: number; lane: number; parents: readonly number[] };

/**
 * 保持するコミットの上限。Go 側の appCommitCapacity と対にする。
 *
 * フロントエンド側でも上限を持つのは、購読が続くかぎり配列が伸び続けるのを
 * 防ぐため。Go 側が捨てた古いコミットを画面に残す意味は無い。
 */
export const MAX_COMMITS = 120;

/**
 * 届いたコミットを既存の履歴へ併合し、新しい順に並べた配列を返す。
 *
 * Seq を鍵に重複を 1 件へ潰すのは、購読とスナップショットの取得が
 * 同じコミットを重ねて運ぶため。
 */
export function mergeCommits<T extends { seq: number }>(current: readonly T[], incoming: readonly T[]): T[] {
  const bySeq = new Map<number, T>();
  for (const commit of current) {
    bySeq.set(commit.seq, commit);
  }
  for (const commit of incoming) {
    bySeq.set(commit.seq, commit);
  }
  // 新しい順。描画は 0 番目を上端に置く。
  const merged = Array.from(bySeq.values()).sort((a, b) => b.seq - a.seq);
  merged.length = Math.min(merged.length, MAX_COMMITS);
  return merged;
}

/**
 * レーンの上限。Go 側の commitMaxLanes と対にする。
 *
 * 配置の初回計算で使う。実際に使われているレーン数は描く直前に数え直す。
 */
const MAX_LANES = 4;

/** コミットの点の中心。 */
export type CommitDot = { x: number; y: number; lane: number };

/** 子から親への線。lane は線の濃さを決めるレーン。 */
export type CommitEdge = { fromX: number; fromY: number; toX: number; toY: number; lane: number };

/** 1 回の描画の配置。dots の添字は行の添字と同じ。 */
export type CommitFrame = { count: number; layout: CommitRowLayout; dots: CommitDot[]; edges: CommitEdge[] };

/**
 * 新しい順のコミットから、1 回の描画の配置を決める。
 *
 * 描くたびに配列を作るのは、描き直しが Seq か枠の寸法が変わったときに限られ、
 * フレームごとには起きないため。
 */
export function planCommitFrame(view: { width: number; height: number }, commits: readonly CommitLike[]): CommitFrame {
  // 行の高さはレーン数に依らないが、そこへ寄りかからないよう 2 段で決める。
  // まず上限のレーン数で枠に収まる行数を出し、その範囲で実際に使われている
  // レーン数を数え直してから配置を確定する。
  const provisional = commitRowLayout(view, MAX_LANES);
  const count = Math.min(visibleCommitCount(view, provisional), commits.length);

  let usedLanes = 1;
  for (let i = 0; i < count; i += 1) {
    usedLanes = Math.max(usedLanes, commits[i].lane + 1);
  }
  const layout = commitRowLayout(view, usedLanes);

  // 親の行位置を引くための索引。描画範囲の外の親は線を引かない。
  const rowBySeq = new Map<number, number>();
  const dots: CommitDot[] = [];
  for (let i = 0; i < count; i += 1) {
    rowBySeq.set(commits[i].seq, i);
    dots.push({ x: commitLaneX(commits[i].lane, layout), y: commitRowY(i, layout), lane: commits[i].lane });
  }

  const edges: CommitEdge[] = [];
  for (let i = 0; i < count; i += 1) {
    const commit = commits[i];
    for (const parentSeq of commit.parents) {
      const parentRow = rowBySeq.get(parentSeq);
      if (parentRow === undefined) {
        continue;
      }
      const parent = commits[parentRow];
      edges.push({
        fromX: dots[i].x,
        fromY: dots[i].y,
        toX: dots[parentRow].x,
        toY: dots[parentRow].y,
        // 線の濃さは子と親の浅いほうのレーンに合わせる。主線から枝が出る箇所を
        // 薄い側に引きずられて見失わないようにするため。
        lane: Math.min(commit.lane, parent.lane),
      });
    }
  }

  return { count, layout, dots, edges };
}

/** レーン 0（主線）と、それ以外のレーンの不透明度。 */
const ALPHA_MAIN_LANE = 1.0;
const ALPHA_SIDE_LANE = 0.5;

/** レーン 0（主線）を最も強く描く。 */
export function laneAlpha(lane: number): number {
  return lane === 0 ? ALPHA_MAIN_LANE : ALPHA_SIDE_LANE;
}

/** 切り詰めた文字列の末尾に付ける印。画面に出る文字は英語のまま扱う。 */
const ELLIPSIS = '...';

/**
 * 文字列の幅を測るもの。CanvasRenderingContext2D をそのまま渡せる形にする。
 *
 * 幅を測る関数を作って渡さないのは、描くたびに関数を作らないため。
 */
export type TextMeasurer = { measureText(text: string): { width: number } };

/**
 * 指定した幅に収まるところまで文字列を切り詰め、切ったことを印で示す。
 *
 * 二分探索で測るのは、等幅フォントが解決できず 1 文字の幅が一定にならない
 * 場合でも正しく収めるため。1 行あたりの measureText の回数は log に留まる。
 */
export function truncateToWidth(measurer: TextMeasurer, text: string, maxWidth: number): string {
  if (maxWidth <= 0) {
    return '';
  }
  if (measurer.measureText(text).width <= maxWidth) {
    return text;
  }

  let fits = 0;
  let upper = text.length;
  while (fits < upper) {
    const mid = Math.ceil((fits + upper) / 2);
    if (measurer.measureText(text.slice(0, mid) + ELLIPSIS).width <= maxWidth) {
      fits = mid;
    } else {
      upper = mid - 1;
    }
  }
  // 印すら収まらないときは何も描かない。印だけが並ぶ行にしても情報が無い。
  return fits === 0 ? '' : text.slice(0, fits) + ELLIPSIS;
}
