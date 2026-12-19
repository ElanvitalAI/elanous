// kit/work-pull/roster-lift — ROSTER-SUPPLY-FOLLOW-RANK (0.4.20 P0 · CEO 12-19 15:4x «로스터 우선순위 시 자동 공급·자동 구현이
// 안 되는 것도 오류»). 12-19 14:08 OP ranked the C-level demo cells 6~14 on the 0.4.20 roster; 1.5 h later no hand had claimed
// any of them while hands kept claiming rank 17+. Probe (live workNext deps · writes stubbed): every ranked demo cell was
// `unmet-predecessors`, and its open predecessors (RTCU-NATIVE-PERMISSIONS-MAC · RTCU-WEAVE-PLAY-NODE ·
// RTCU-AUTO-CAPTURE-WINDOWS-LIVE · ATELIER-MOTION-CAPTURE-INGEST …) carried NO rank — so the pull ordered them after every
// ranked rank-17+ cell and the demo chain never started. The fleet conductor read no rank at all (priority only).
//
// The rule (one, shared by every supply path): a ranked cell's still-open predecessors inherit its place — they go right
// before it (deepest first), ahead of every later-ranked cell. A predecessor that is green/done (this board or another
// version) is not lifted. The roster's own order is never changed otherwise. Pure.
//
// 세 얼굴: 관측 = `rosterBlocked` names every ranked cell that no supply path can take and why («roster-blocked:<reason>») ·
// 판단 근거 = predecessor statuses only (rules, no LLM) · 수복과 인계 = the lifted predecessors are what hands and the fleet take
// next; a reason a hand cannot fix (contract · umbrella predecessor · stranded board) goes to BRD on the blocked row.
import type { RosterRankLike } from './index.js';

export interface LiftCell { readonly id: string; readonly status?: string; readonly predecessors?: readonly string[] }

const done = (s: string | undefined): boolean => s === 'green' || s === 'done';

/** The rank with every open predecessor of a ranked cell lifted to just before it (deepest predecessor first). Integer ranks
 *  0..n-1 · `liftedFor` names, for each lifted id, the ranked cell that pulled it up. Unranked cells stay unranked. An absent /
 *  empty rank returns as is. Cycles are cut (a cell is placed once). */
export function liftRosterRank(
  rank: ReadonlyMap<string, number> | undefined,
  cells: readonly LiftCell[],
  externalStatusById?: ReadonlyMap<string, string>,
): { rank: ReadonlyMap<string, number> | undefined; liftedFor: ReadonlyMap<string, string> } {
  const liftedFor = new Map<string, string>();
  if (!rank || rank.size === 0) return { rank, liftedFor };
  const byId = new Map(cells.map((c) => [c.id, c]));
  const statusOf = (id: string): string | undefined => byId.get(id)?.status ?? externalStatusById?.get(id);
  const order: string[] = [];
  const placed = new Set<string>();
  const visit = (id: string, root: string, onPath: Set<string>): void => {
    if (placed.has(id) || onPath.has(id)) return;
    onPath.add(id);
    for (const p of byId.get(id)?.predecessors ?? []) {
      if (done(statusOf(p)) || !byId.has(p)) continue;   // satisfied, or not on this board (another board's pull lifts it)
      visit(p, root, onPath);
    }
    onPath.delete(id);
    if (placed.has(id)) return;
    placed.add(id);
    order.push(id);
    if (id !== root && !rank.has(id)) liftedFor.set(id, root);
    else if (id !== root && rank.has(id) && rank.get(id)! > rank.get(root)!) liftedFor.set(id, root);
  };
  const ranked = [...rank.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);
  for (const id of ranked) visit(id, id, new Set());
  const out = new Map<string, number>();
  order.forEach((id, i) => out.set(id, i));
  return { rank: out, liftedFor };
}

/** The open predecessors of `cell` (not green/done here or on another version) — what a `roster-blocked` row names. */
export function openPredecessors(cell: LiftCell, statusById: ReadonlyMap<string, string>, externalStatusById?: ReadonlyMap<string, string>): string[] {
  return (cell.predecessors ?? []).filter((p) => !done(statusById.get(p) ?? externalStatusById?.get(p)));
}

/** A rank in either shape → a Map (for callers holding a persisted record). */
export function rankMap(rank: RosterRankLike | undefined | null): ReadonlyMap<string, number> | undefined {
  if (!rank || typeof rank !== 'object') return undefined;
  if (rank instanceof Map) return rank;
  return new Map(Object.entries(rank as Readonly<Record<string, number>>).filter(([, v]) => typeof v === 'number' && Number.isFinite(v)));
}
