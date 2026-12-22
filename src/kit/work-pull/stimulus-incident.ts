// kit/work-pull/stimulus-incident — WORK-STIMULUS-PULL supply-hole detector wired to INCIDENT-ONE-OWNER-CLOCK (kit/incident).
//
// When a READY unclaimed cell maintains high stimulus (`>= supply_hole.min_stimulus`) for at least
// `supply_hole.unclaimed_min` minutes with nobody claiming it, that cell is a supply hole.
// Rather than silently sitting unclaimed or flooding mails, this module opens ONE INCIDENT-ONE-OWNER-CLOCK case
// (`key = supply-hole:<cellId>`, single named owner, YAML severity & clock) and resolves it automatically once claimed/closed.
// 세 얼굴: 관측 = kit/incident case rows (`supply-hole:<cellId>` · owner · deadlineAt · step) ⊕ detectSupplyHoles ·
//          판단 근거 = graphs/policies/work-pull.yaml `stimulus.supply_hole` + cellStimulus (deterministic, 0 LLM) ·
//          수복과 인계 = kit/incident ladder climbs on expired clock; resolving closes the case when a hand claims/closes the cell.
import type { BoardCell } from '../../steward/space/work-next.js';
import { raiseAll, readIncidents, resolve, type Incident, type IncidentIo, type IncidentNotice, type RaiseResult } from '../incident/index.js';
import type { SeatRolesPolicy } from '../seat-area/index.js';
import { cellAreaOf, cellStimulus, type StimulusPolicy } from './stimulus.js';
import { predecessorsSatisfied } from './predecessors.js';

export const SUPPLY_HOLE_KEY_PREFIX = 'supply-hole:';

export interface SupplyHole {
  readonly key: string;
  readonly cellId: string;
  readonly area: string;
  readonly owner: string;
  readonly stimulus: number;
  readonly ageMin: number;
  readonly detail: string;
}

export interface DetectSupplyHolesInput {
  readonly nowMs: number;
  readonly policy: StimulusPolicy;
  readonly boardIndex?: number;
  readonly rosterRank?: ReadonlyMap<string, number>;
  /** True when the cell is currently unclaimed/claimable. Absent = unowned or coordinator-owned without a live writer. */
  readonly isUnclaimed?: (cell: BoardCell) => boolean;
  readonly isCoordinator?: (seat: string) => boolean;
  readonly seatRoles?: SeatRolesPolicy;
  /** WORK-PULL-CROSS-VERSION-PREDECESSOR: cell statuses across other release boards (e.g. 0.3.38-0.4.1 green/done). */
  readonly externalStatusById?: ReadonlyMap<string, string>;
}

const ownerSeat = (owner: string | undefined): string => (owner ?? '').split('/')[0]!.trim().toUpperCase();

/** Pure detection of high-stimulus cells that stayed unclaimed past `supply_hole.unclaimed_min`. */
export function detectSupplyHoles(cells: readonly BoardCell[], input: DetectSupplyHolesInput): SupplyHole[] {
  const { policy, nowMs } = input;
  if (!policy.enabled) return [];
  const statusById = new Map(cells.map((c) => [c.id, c.status]));
  const holes: SupplyHole[] = [];

  for (const cell of cells) {
    if (cell.status !== 'yellow') continue;
    if (cell.dispatchKind === 'decision' || cell.dispatchKind === 'umbrella') continue;
    if (!predecessorsSatisfied(cell, statusById, input.externalStatusById)) continue;

    const unclaimed = input.isUnclaimed
      ? input.isUnclaimed(cell)
      : (!cell.owner || cell.owner === '-' || cell.owner.toLowerCase() === 'none'
        || (Boolean(input.isCoordinator?.(ownerSeat(cell.owner))) && !cell.writer));
    if (!unclaimed) continue;

    const score = cellStimulus(cell, {
      nowMs,
      ...(input.boardIndex !== undefined ? { boardIndex: input.boardIndex } : {}),
      ...(input.rosterRank?.has(cell.id) ? { rosterRank: input.rosterRank.get(cell.id)! } : {}),
      unclaimed: true,
    }, policy);

    if (score.stimulus < policy.supplyHole.minStimulus || score.ageMin < policy.supplyHole.unclaimedMin) continue;

    const area = cellAreaOf(cell, {
      ...(input.isCoordinator ? { isCoordinator: input.isCoordinator } : {}),
      ...(input.seatRoles ? { seatRoles: input.seatRoles } : {}),
    });
    const rawOwner = ownerSeat(cell.owner);
    const owner = rawOwner && rawOwner !== '-' && rawOwner !== 'NONE' && input.isCoordinator?.(rawOwner)
      ? rawOwner
      : policy.supplyHole.ownerFallback;

    holes.push({
      key: `${SUPPLY_HOLE_KEY_PREFIX}${cell.id}`,
      cellId: cell.id,
      area,
      owner,
      stimulus: score.stimulus,
      ageMin: score.ageMin,
      detail: `supply hole ${cell.id} (area ${area} · stimulus ${score.stimulus.toFixed(2)} ≥ ${policy.supplyHole.minStimulus} · unclaimed ${Math.round(score.ageMin)}m ≥ ${policy.supplyHole.unclaimedMin}m)`,
    });
  }

  return holes.sort((a, b) => b.stimulus - a.stimulus || b.ageMin - a.ageMin || a.cellId.localeCompare(b.cellId));
}

export interface SyncSupplyHolesResult {
  readonly holes: readonly SupplyHole[];
  readonly opened: readonly RaiseResult[];
  readonly merged: readonly RaiseResult[];
  readonly resolved: readonly Incident[];
  readonly notices: readonly IncidentNotice[];
}

/**
 * Synchronize detected supply holes into the shared INCIDENT-ONE-OWNER-CLOCK ledger (`kit/incident`):
 *   - Opens (or idempotently merges) one incident per supply hole with a single named owner and clock.
 *   - Resolves any previously open `supply-hole:*` incident whose cell is no longer a supply hole.
 */
export function syncSupplyHoleIncidents(
  io: IncidentIo,
  holes: readonly SupplyHole[],
  now: Date,
  policy: StimulusPolicy,
): SyncSupplyHolesResult {
  return syncSupplyHoleIncidentsCore(io, holes, now, policy, true);
}

/** Synchronize detected supply holes while optionally skipping resolution on partial board reads (`allowResolve=false`). */
export function syncSupplyHoleIncidentsWithResolveGuard(
  io: IncidentIo,
  holes: readonly SupplyHole[],
  now: Date,
  policy: StimulusPolicy,
  allowResolve: boolean,
): SyncSupplyHolesResult {
  return syncSupplyHoleIncidentsCore(io, holes, now, policy, allowResolve);
}

function syncSupplyHoleIncidentsCore(
  io: IncidentIo,
  holes: readonly SupplyHole[],
  now: Date,
  policy: StimulusPolicy,
  allowResolve: boolean,
): SyncSupplyHolesResult {
  const opened: RaiseResult[] = [];
  const merged: RaiseResult[] = [];
  const resolved: Incident[] = [];
  const notices: IncidentNotice[] = [];
  const activeKeys = new Set<string>();

  for (const hole of holes) activeKeys.add(hole.key);
  const results = raiseAll(io, holes.map(hole => ({
    key: hole.key,
    owner: hole.owner,
    severity: policy.supplyHole.severity,
    clockMin: policy.supplyHole.clockMin,
    by: policy.supplyHole.detector,
    detail: hole.detail,
    refs: [`cell:${hole.cellId}`],
  })), now);
  for (const res of results) {
    if (res.outcome === 'opened') opened.push(res);
    else if (res.outcome === 'merged') merged.push(res);
    for (const n of res.notices) notices.push(n);
  }

  if (allowResolve) {
    for (const inc of readIncidents(io)) {
      if (inc.state === 'resolved') continue;
      if (!inc.key.startsWith(SUPPLY_HOLE_KEY_PREFIX)) continue;
      if (activeKeys.has(inc.key)) continue;
      const closed = resolve(io, inc.key, {
        by: policy.supplyHole.detector,
        why: 'supply hole cleared (cell claimed, resolved, or below threshold)',
      }, now);
      if (closed) resolved.push(closed);
    }
  }

  return { holes, opened, merged, resolved, notices };
}
