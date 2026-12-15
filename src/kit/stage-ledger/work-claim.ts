// kit/stage-ledger/work-claim — ASSIGN-ONE-DOOR (WORK-CLAIM-ALIAS): `eln work claim <cell>` = the caller asks DSP's assign door
// for ONE named cell. The same rules as `eln work next` (steward/space/work-next.ts workNext: WIP 1 · ready · single writer ·
// area · blocks · the CAS write that records the request ⊕ result rows) with the pool narrowed to that cell: the caller's own
// cells stay in view (WIP 1 answers first), every other open cell is out — never a different cell.
// Refusals: an umbrella / decision cell (code 2 — not work; its children are) · no such cell / not open (code 5) · not
// claimable for the caller (code 3 — the work next breakdown says why).
import { workNext, type BoardCell, type WorkNextDeps, type WorkNextResult } from '../../steward/space/work-next.js';
import { sharedSeatWipCapacity } from '../../seat/wip-writer.js';
import { isNeverWork } from './assign.js';

export type WorkClaimResult = WorkNextResult | { readonly code: 2 | 5; readonly line: string };
const seatOf = (s: string | undefined): string => (s ?? '').split('/')[0]!.trim().toUpperCase();

export function workClaim(seatRaw: string, cellId: string, deps: WorkNextDeps, opts: { scope?: string } = {}): WorkClaimResult {
  const seat = seatOf(seatRaw);
  const id = cellId.trim();
  const all = deps.cells();
  const cell = all.find((c) => c.id === id);
  if (!cell) return { code: 5, line: `work claim: no cell ${id} on ${deps.version}` };
  if (isNeverWork(cell)) return { code: 2, line: `work claim: ${id} is a ${cell.dispatchKind} cell — not work (its child cells are) · eln work next hands you a READY cell` };
  if (cell.status !== 'yellow') return { code: 5, line: `work claim: ${id} is ${cell.status} — only an open (yellow) cell is claimed` };
  const mineOrTarget = (c: BoardCell): boolean => c.id === id || c.status !== 'yellow' || seatOf(c.owner) === seat || seatOf(c.writer?.seat) === seat;
  const narrowed: WorkNextDeps = { ...deps, cells: () => sharedSeatWipCapacity(seat) === undefined ? all.filter(mineOrTarget) : all, hintOf: (c) => (c.id === id ? seat : deps.hintOf?.(c)) };
  const r = workNext(seat, narrowed, { ...opts, targetCell: id });
  if (r.code === 3) return { code: 3, line: `work claim: ${id} is not claimable for ${seat} — ${r.breakdown ?? r.line}`, ...(r.breakdown ? { breakdown: r.breakdown } : {}) };
  return r;
}
