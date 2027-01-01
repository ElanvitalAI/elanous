// AN-OPEN-PULL-REQUEST-KEEPS-ITS-GOAL. S: a goal whose 90 minutes ran out hands its commits over, and HQ makes a pull request of them. C: when that pull request was
// made ready or merged before the goal's own checks ran, the goal forgot its number and went out again. 12-31: 28 hand-overs, 12 merged, 5 of those goals back on the
// board; one body found nothing to change, one opened a second pull request beside the first. Q: when is such a goal sent again?
// A: not while its pull request is open. Merged: only its checks are measured, on main, and what they leave open goes out as the rest. Closed: it is free again.
// 세 얼굴: 관측 = events kept-pr · kept-pr-closed · clock-merged-check · clock-merged-end / 판단 근거 = the number, the branch, the red scenes / 수복과 인계 = the rest, by takeRest
import { goalTextContract } from './index.js';
import type { ConductorDeps, GoalRow, Ledger } from './graph-nodes.js';
import { repairPrOf } from './index.js';

export interface KeptPr { readonly pr: number; readonly head: string; readonly branch: string }
/** What the goal's checks said of main. `red` and `unread` name scenes. */
export interface MergedCheck { readonly tests: boolean; readonly red?: readonly string[]; readonly unread?: readonly string[] }
/** Only a goal that nobody works on is asked about: the others end by their own road. */
const WAITS = new Set<GoalRow['status']>(['routed', 'written', 'verified', 'autopsy', 'card', 'carded']);
export const waitsForPr = (g: GoalRow): boolean => !!g.openedPr && WAITS.has(g.status);

/** Whose is this pull request? Another goal's number is never taken: that goal ends it. */
export function ownPr(d: ConductorDeps, l: Ledger, g: GoalRow, saved: KeptPr, branch: string | undefined): boolean {
  if (branch !== undefined ? branch !== saved.branch : !g.clockHead?.own) return false;
  return !Object.values(l.goals).some(x => x.id !== g.id && repairPrOf(x.id, d.policy) === null && (x.pr === saved.pr || x.openedPr?.pr === saved.pr || x.clockHead?.pr === saved.pr));
}

/** Null = the goal's words name no condition that could stay open. */
export function restOfMerged(g: GoalRow, pr: number, seen: MergedCheck | null, why: string): string | null {
  const contract = g.contract ?? goalTextContract(g.goal);
  if (!contract) return seen && (!seen.tests || seen.red?.length) ? `REST: REMAINING — ${line(g.done)} (not-done: its checks are red on main after #${pr})` : null;
  const red = new Set(seen?.red), unread = new Set(seen?.unread), open: string[] = [];
  const said = (p: { kind: string; ref?: string }): string | null => {
    const scene = p.kind === 'sim' ? p.ref : p.kind === 'synthetic' ? / sim run (\S+)/u.exec(p.ref ?? '')?.[1] : undefined;
    if (!seen) return `not-measured: ${line(why)}`;
    if (p.kind === 'test') return seen.tests ? null : `not-done: its test is red on main after #${pr}`;
    if (!scene) return `not-measured: #${pr} is on main, this condition names no test and no scene`;
    return red.has(scene) ? `not-done: ${scene} is red on main after #${pr}` : unread.has(scene) ? `not-measured: ${scene} could not run there` : null;
  };
  for (const r of contract.core) { const s = said(r.proof); if (s) open.push(`${r.id}: ${line(r.claim)} (${s})`); }
  // A bound that is red on a scene no condition above names, or a test only the goal's text names.
  if (!open.length && seen) {
    for (const e of [...contract.edges.map(x => ({ id: x.id, text: x.case, proof: x.proof })), ...(contract.universe ?? []).map(x => ({ id: x.id, text: x.event, proof: x.proof }))]) {
      const s = said(e.proof); if (s) open.push(`${e.id}: ${line(e.text)} (${s})`);
    }
    if (!open.length && !seen.tests) for (const r of contract.core) open.push(`${r.id}: ${line(r.claim)} (not-done: a test of the goal is red on main after #${pr})`);
  }
  return open.length ? `REST: REMAINING — ${open.join('; ')}` : null;
}
const line = (s: string): string => s.replace(/\s+/gu, ' ').trim();

export function forgetClock(g: GoalRow): void {
  for (const k of ['clockHead', 'clockLocal', 'clockResume', 'clockResumeAt', 'clockWaitSince', 'clockNoteSince', 'clockSeatSince', 'clockOuterSince', 'clockOuterProgressAt'] as const) delete g[k];
}
