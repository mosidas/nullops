/**
 * ログストリームパネルが保持する行の併合。
 *
 * パネルから切り出すのは、行の併合と上限を、DOM の無い node のテストで確かめるため。
 */

/** 表示行数の上限。古い行から捨てる。 */
export const MAX_LOG_LINES = 300;

/** 併合に要る行の形。LogLine のほかの欄は読まない。 */
type Sequenced = { seq: number };

/**
 * Seq の昇順で併合し、同一 Seq を 1 行だけ残す。同じ Seq は incoming の行を残す。
 *
 * 購読とスナップショットは時間の窓が重なるため（購読を先に始めてから
 * スナップショットを取る）、同じ行が両方に現れうる。Seq は Go 側が
 * 1 から 1 ずつ採番する一意な番号なので、これを鍵に重複を落とす。
 * 併合の結果は新しい順ではなく古い順のまま MAX_LOG_LINES 行へ切り詰める。
 */
export function mergeLogLines<T extends Sequenced>(base: readonly T[], incoming: readonly T[]): T[] {
  const bySeq = new Map<number, T>();
  for (const line of base) {
    bySeq.set(line.seq, line);
  }
  for (const line of incoming) {
    bySeq.set(line.seq, line);
  }
  const merged = Array.from(bySeq.values()).sort(compareSeq);
  // 先頭（古い側）を落とす。表示は末尾へ追加され続けるため、上限を超えた分は
  // 画面の外にある古い行である。
  return merged.length > MAX_LOG_LINES ? merged.slice(merged.length - MAX_LOG_LINES) : merged;
}

// 併合のたびに比較関数を作り直さないため、モジュールの定数として持つ。
function compareSeq(a: Sequenced, b: Sequenced): number {
  return a.seq - b.seq;
}
