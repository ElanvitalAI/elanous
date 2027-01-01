// LAND-REPAIR-HAND-POOL (0.4.19 P0 · OP 12-18 12:5x) — the land graph's repair cells on the hand pool, one writer per PR.
// S (12-18 12:5x KST): `eln work next` = «일감 0» while 237 P0 LAND-REPAIR-<N> cells sat off the hand pool (work-pull.yaml
//   ownership.off_pool_lanes) · `eln seat assign` refused them «live-writer» because the PR under repair (#N) counted as a
//   competing writer of its own repair cell · landing fell 28/h → 9/h with 7 of 19 hands idle.
// A: one reader every door shares — the prefix of graphs/loop-agents/land-steward/repair-cell.yaml (cell.id_prefix · the one
//   literal) ⊕ `ownership.repair_cells.fleet_seats` of graphs/policies/work-pull.yaml —
//   · {@link repairTargetPr} / {@link isRepairTargetRef}: the PR under repair is never a competing writer of its cell
//     (seat assign path writers · work next / claim open-PR hold) · every OTHER live PR still refuses.
//   · {@link repairLeaseWhy}: a live lease on <prefix>N held by a seat outside `fleet_seats` is a hand lease — the fleet
//     proposal, the repair lane (landing-heal · `eln land repair` · TRAIN-MANAGER's lane lever) and the train smart-merge yield
//     with `hand-lease <seat>` (one writer per PR).
// 세 얼굴: 관측 = the skip rows name `hand-lease <seat>` (repair-lane fleetClaimed · conductor cell-busy-skip · train skipped) /
//   판단 근거 = the nexus cell-writer lease ledger ⊕ this policy (rules only) / 수복과 인계 = the hand's lease ends (or goes silent)
//   → the fleet / repair lane takes the PR again on the next tick.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { pullPolicyPath } from './policy.js';
import { repairCellPolicyPath } from '../../land-graph/repair-cell.js';

export interface RepairYieldPolicy {
  /** repair cell id prefix (`LAND-REPAIR-`) — the cell id is prefix + PR number. */
  readonly prefix: string;
  /** lease-holder globs that are the fleet's own repair bodies (case-insensitive · `*` = any run). */
  readonly fleetSeats: readonly string[];
}

/** `prefix` = land-steward repair-cell.yaml `cell.id_prefix` · `raw` = work-pull.yaml `ownership.repair_cells`. */
export function parseRepairYieldPolicy(prefix: unknown, raw: unknown): RepairYieldPolicy {
  if (typeof prefix !== 'string' || !/^[A-Z][A-Z0-9-]*-$/.test(prefix.trim())) throw new Error('repair-cell policy: cell.id_prefix must be UPPER-KEBAB ending in «-»');
  if (raw !== undefined && raw !== null && (typeof raw !== 'object' || Array.isArray(raw))) throw new Error('work-pull policy: ownership.repair_cells must be a mapping');
  const fs = (raw as Record<string, unknown> | null | undefined)?.fleet_seats ?? [];
  if (!Array.isArray(fs) || fs.some((x) => typeof x !== 'string' || !x.trim())) throw new Error('work-pull policy: ownership.repair_cells.fleet_seats must be a list of strings');
  return { prefix: prefix.trim(), fleetSeats: (fs as string[]).map((x) => x.trim()) };
}

let memo: { p: RepairYieldPolicy | undefined } | undefined;
/** The shipped policy (read once): the prefix from repair-cell.yaml ⊕ the fleet seats from work-pull.yaml · unreadable = undefined
 *  (callers keep their pre-policy rule: every live PR competes · every lease is `fleet-claimed`). */
export function loadRepairYieldPolicy(paths?: { readonly pull: string; readonly cell: string }): RepairYieldPolicy | undefined {
  if (!paths && memo) return memo.p;
  let p: RepairYieldPolicy | undefined;
  try {
    const pull = parse(readFileSync(paths?.pull ?? pullPolicyPath(), 'utf8')) as { ownership?: { repair_cells?: unknown } } | null;
    const cell = parse(readFileSync(paths?.cell ?? repairCellPolicyPath(), 'utf8')) as { cell?: { id_prefix?: unknown } } | null;
    p = parseRepairYieldPolicy(cell?.cell?.id_prefix, pull?.ownership?.repair_cells);
  } catch { p = undefined; }
  if (!paths) memo = { p };
  return p;
}

/** The PR number a repair cell repairs (`LAND-REPAIR-47849` → 47849) · null = not a repair cell. */
export function repairTargetPr(cellId: string, p: RepairYieldPolicy | undefined): number | null {
  if (!p) return null;
  const id = cellId.trim().toUpperCase();
  if (!id.startsWith(p.prefix)) return null;
  const m = /^(\d+)$/.exec(id.slice(p.prefix.length));
  const n = m ? Number(m[1]) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** True when `ref` (`#N` or a PR number) is the PR this repair cell repairs — never a competing writer of its own cell. */
export function isRepairTargetRef(cellId: string, ref: string | number, p: RepairYieldPolicy | undefined): boolean {
  const n = repairTargetPr(cellId, p);
  if (n === null) return false;
  return typeof ref === 'number' ? ref === n : ref.trim() === `#${n}`;
}

/** The writers that block `seat` from `cellId`: live · another seat · not the PR under repair. One rule for every door. */
export function competingWriters<W extends { readonly live: boolean; readonly seat?: string; readonly ref: string }>(
  writers: readonly W[], seat: string, cellId: string, p: RepairYieldPolicy | undefined): W[] {
  return writers.filter((w) => w.live && w.seat !== seat && !isRepairTargetRef(cellId, w.ref, p));
}

const globRe = (glob: string): RegExp =>
  new RegExp(`^${glob.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');

/** A lease holder that is the fleet's own repair body (policy `fleet_seats`). */
export function isFleetRepairSeat(seat: string, p: RepairYieldPolicy | undefined): boolean {
  return !!p && p.fleetSeats.some((g) => globRe(g).test(seat.trim()));
}

/** Why a repair body skips a PR whose repair cell has a live lease: `hand-lease <seat>` (a hand writes it) · `fleet-claimed <seat>`
 *  (the fleet's own batch) · no policy = the pre-policy `fleet-claimed` line. */
export function repairLeaseWhy(seat: string, p: RepairYieldPolicy | undefined): string {
  const s = seat.trim().toUpperCase();
  return p && !isFleetRepairSeat(s, p) ? `hand-lease ${s}` : `fleet-claimed ${s}`;
}

/** The hand lease a fleet repair goal yields to: `hand-lease <seat>` when `lease` is live and held outside `fleet_seats` · null = none. */
export function handLeaseWhy(cellId: string, lease: { readonly seat: string } | undefined, p: RepairYieldPolicy | undefined): string | null {
  if (!lease || repairTargetPr(cellId, p) === null || isFleetRepairSeat(lease.seat, p)) return null;
  return `hand-lease ${lease.seat.trim().toUpperCase()}`;
}
