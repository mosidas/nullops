'use client';

import { useEffect, useRef } from 'react';
import type { main } from '../../wailsjs/go/models';
import { type CommitFrame, laneAlpha, mergeCommits, planCommitFrame, truncateToWidth } from '../lib/commitgraph';
import { loadSnapshot, subscribeCommits } from '../lib/feed';
import { recordFrame } from '../lib/framestats';

/** 計測器へ渡すパネル名。 */
const PANEL_NAME = 'commit';

/**
 * このパネルが読むコミットの形。
 *
 * 生成された main.Commit はメソッド convertValues を持つクラスだが、
 * イベントで届く payload も Snapshot の戻り値も素の JSON であって
 * インスタンスではない。
 */
type Commit = Pick<main.Commit, 'seq' | 'id' | 'lane' | 'parents' | 'branch' | 'summary'>;

/**
 * トークンの解決に失敗したときの退避先。
 *
 * 16 進の直値を置かないのは、色の正本を globals.css の @theme に一本化する
 * 規律のため。Scatter3DPanel.tsx と同じ折衷を採る。
 */
const FALLBACK_COMMIT_COLOR = 'white';
const FALLBACK_TEXT_COLOR = 'white';
const FALLBACK_DIM_COLOR = 'gray';
const FALLBACK_BACKGROUND_COLOR = 'transparent';

/** 描画に使う色。マウント時に 1 度だけ解決する。 */
type PanelColors = { commit: string; text: string; dim: string; background: string };

/** コミットの点の半径（CSS ピクセル）と、レーンの間隔に対する上限の比。 */
const DOT_RADIUS = 3;
const DOT_RADIUS_LANE_RATIO = 0.32;

/** 親への線の太さ（CSS ピクセル）。 */
const EDGE_WIDTH = 1.4;

/** 文字の大きさ（CSS ピクセル）と、ブランチ名と要約のあいだの余白。 */
const FONT_SIZE = 11;
const TEXT_GAP = 6;

/** 右端に残す余白。文字が枠の縁に触れないようにする。 */
const RIGHT_PADDING = 6;

/**
 * 等幅フォントのトークンが解決できなかったときの退避先。
 *
 * 色と違い @theme のトークンは font-family であり、空文字のまま
 * ctx.font へ渡すと代入が黙って無視される。
 */
const FALLBACK_FONT_FAMILY = 'monospace';

/**
 * @theme のトークンを実行時に解決する。
 *
 * Canvas 2D は CSS クラスを解釈せず色文字列を要求するため、トークンへ従う
 * 手段が getComputedStyle による解決に限られる。
 */
function readToken(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value === '' ? fallback : value;
}

/**
 * 擬似コミット履歴を Canvas 2D へ描く。
 */
export function CommitGraphPanel(): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // 履歴を state に置かないのは、1.5 秒ごとの更新で React の再描画を起こす必要が
  // ないため。描画は requestAnimationFrame のループが ref を読んで行う
  // （CLAUDE.md TypeScript 規約）。
  const commitsRef = useRef<Commit[]>([]);
  // 描画領域の CSS 上の寸法。バッキングストアの画素数と分けて持つのは、
  // 配置の計算を CSS ピクセルで行い、devicePixelRatio を変換行列側へ寄せるため。
  const viewRef = useRef({ width: 0, height: 0 });

  // キャンバスの寸法を枠と devicePixelRatio へ追随させる。
  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) {
      return;
    }

    const resize = (): void => {
      const rect = canvas.getBoundingClientRect();
      viewRef.current = { width: rect.width, height: rect.height };
      // 0 のときは属性を書き換えない。0 の canvas への setTransform は
      // 意味が無く、描画側は viewRef の 0 を見てフレームを飛ばす。
      if (rect.width === 0 || rect.height === 0) {
        return;
      }
      const dpr = window.devicePixelRatio || 1;
      const w = Math.round(rect.width * dpr);
      const h = Math.round(rect.height * dpr);
      // 同じ値の代入でも canvas はバッファを捨てて内容が消えるため、変化時だけ書く。
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
    };

    resize();

    // ウィンドウの resize ではなく要素を観測するのは、枠の寸法が
    // グリッドの再配置でも変わり、window の resize だけでは取り逃すため。
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    // アンマウントで観測を止める。
    return () => {
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    // スナップショットより先に購読を始めるのは、取得中に届いたフレームを
    // 落とさないため。
    const unsubscribe = subscribeCommits((batch) => {
      commitsRef.current = mergeCommits(commitsRef.current, batch);
    });

    loadSnapshot()
      .then((snapshot) => {
        // Seq を鍵に併合する。取得のあいだに購読側が新しいコミットを受けている
        // 場合があり、無条件に上書きすると表示が巻き戻る。
        commitsRef.current = mergeCommits(commitsRef.current, snapshot.commits);
      })
      .catch((reason: unknown) => {
        // 画面にエラーを出さず空の履歴で開始する。以後の更新イベントで表示は埋まる。
        console.error('初期スナップショットの取得に失敗した。空のコミット履歴で開始する:', reason);
      });

    // アンマウントで購読を解除する。
    return unsubscribe;
  }, []);

  // 描画のループ。
  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) {
      return;
    }
    const ctx = canvas.getContext('2d');
    if (ctx === null) {
      // 画面にエラーを出さず、枠は空のまま残す。
      console.error('Canvas の 2D コンテキストを取得できない。コミットグラフの描画を行わない');
      return;
    }

    // 色はマウント時に 1 度だけ読む。毎フレーム読むと描画のたびに
    // スタイル計算が走る。
    const colors: PanelColors = {
      commit: readToken('--color-accent-commit', FALLBACK_COMMIT_COLOR),
      text: readToken('--color-text', FALLBACK_TEXT_COLOR),
      dim: readToken('--color-text-dim', FALLBACK_DIM_COLOR),
      background: readToken('--color-surface-1', FALLBACK_BACKGROUND_COLOR),
    };
    // 色と同じくマウント時に 1 度だけ組み立てる。
    const font = `${FONT_SIZE}px ${readToken('--font-mono', FALLBACK_FONT_FAMILY)}`;

    // 前フレームの描画条件。変化していなければ描き直さない。
    let drawnSeq = -1;
    let drawnWidth = -1;
    let drawnHeight = -1;
    let handle = 0;

    const frame = (): void => {
      handle = window.requestAnimationFrame(frame);
      // 早期 return より前に記録する。描き直しを省いたフレームも 1 枚として
      // 数えないと、パネルごとのフレーム間隔が比較できなくなるため。
      recordFrame(PANEL_NAME, performance.now());

      const view = viewRef.current;
      if (view.width === 0 || view.height === 0) {
        // 0 除算で NaN を画面へ出さない。
        return;
      }

      const commits = commitsRef.current;
      const latestSeq = commits.length === 0 ? 0 : commits[0].seq;
      if (latestSeq === drawnSeq && view.width === drawnWidth && view.height === drawnHeight) {
        // 静止した図であり、同じ画を描き直しても 6 パネル同時稼働時の負荷が
        // 増えるだけである。
        return;
      }
      drawnSeq = latestSeq;
      drawnWidth = view.width;
      drawnHeight = view.height;

      render(ctx, canvas, view, commits, colors, font);
    };

    handle = window.requestAnimationFrame(frame);
    // アンマウントでループを止める。止めないと外れた
    // キャンバスへ描き続け、パネルの数だけ無駄なフレームが積み上がる。
    return () => {
      window.cancelAnimationFrame(handle);
    };
  }, []);

  // 枠いっぱいに広げる。block にするのは、inline 要素の行下の余白で
  // 枠がわずかに縦へ溢れ、ページ側にスクロールバーが出るのを防ぐため。
  return <canvas ref={canvasRef} className="block h-full w-full" />;
}

/**
 * 1 フレームを描く。
 *
 * 描画対象は canvas のバッキングストアで、配置は CSS ピクセルで行うため、
 * devicePixelRatio ぶんの拡大は変換行列で吸収する。
 */
function render(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  view: { width: number; height: number },
  commits: readonly Commit[],
  colors: PanelColors,
  font: string,
): void {
  const scaleX = canvas.width / view.width;
  const scaleY = canvas.height / view.height;
  ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
  ctx.clearRect(0, 0, view.width, view.height);
  ctx.fillStyle = colors.background;
  ctx.fillRect(0, 0, view.width, view.height);

  if (commits.length === 0) {
    return;
  }

  const frame = planCommitFrame(view, commits);

  drawEdges(ctx, frame, colors);
  drawDots(ctx, frame, colors);
  drawLabels(ctx, commits, frame, view, colors, font);
}

/** 各コミットから、描画範囲にある親へ線を引く。点より先に描いて円の下へ回す。 */
function drawEdges(ctx: CanvasRenderingContext2D, frame: CommitFrame, colors: PanelColors): void {
  ctx.strokeStyle = colors.commit;
  ctx.lineWidth = EDGE_WIDTH;

  for (const edge of frame.edges) {
    ctx.globalAlpha = laneAlpha(edge.lane);
    ctx.beginPath();
    ctx.moveTo(edge.fromX, edge.fromY);
    if (edge.fromX === edge.toX) {
      ctx.lineTo(edge.toX, edge.toY);
    } else {
      // レーンをまたぐときだけ曲げる。折れ線にすると分岐とマージの向きが
      // 直角になり、履歴の枝分かれとして読みにくい。
      const midY = (edge.fromY + edge.toY) / 2;
      ctx.bezierCurveTo(edge.fromX, midY, edge.toX, midY, edge.toX, edge.toY);
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

/** 各コミットの点を、その Lane に対応する列へ置く。 */
function drawDots(ctx: CanvasRenderingContext2D, frame: CommitFrame, colors: PanelColors): void {
  // レーンが詰まった狭い枠でも円どうしが重ならないよう、間隔に対して頭打ちにする。
  const radius = Math.min(DOT_RADIUS, frame.layout.laneStep * DOT_RADIUS_LANE_RATIO);
  ctx.fillStyle = colors.commit;

  for (const dot of frame.dots) {
    ctx.globalAlpha = laneAlpha(dot.lane);
    ctx.beginPath();
    ctx.arc(dot.x, dot.y, radius, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/** 各行にブランチ名と要約を添える。いずれも枠の幅で切り詰める。 */
function drawLabels(
  ctx: CanvasRenderingContext2D,
  commits: readonly Commit[],
  frame: CommitFrame,
  view: { width: number; height: number },
  colors: PanelColors,
  font: string,
): void {
  ctx.font = font;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  const rightEdge = view.width - RIGHT_PADDING;
  const textOriginX = frame.layout.textOriginX;

  for (let i = 0; i < frame.count; i += 1) {
    const commit = commits[i];
    const y = frame.dots[i].y;

    // ブランチ名は要約より先に切る。どの枝の変更かのほうが、要約の末尾より
    // 履歴として読む価値が高い。
    ctx.fillStyle = colors.dim;
    const branch = truncateToWidth(ctx, commit.branch, rightEdge - textOriginX);
    ctx.fillText(branch, textOriginX, y);

    const summaryX = textOriginX + ctx.measureText(branch).width + TEXT_GAP;
    ctx.fillStyle = colors.text;
    ctx.fillText(truncateToWidth(ctx, commit.summary, rightEdge - summaryX), summaryX, y);
  }
}
