// LAND-REPAIR-STALE-OWNERS — DSP observes absence in durable tick marks. Only the unclaim action writes.
import { evidencePrNumbers, parseRepairPrNumber } from '../../../scripts/release-loop/repair-pr-landed.js';
import { cellWriterLeasePath, fileLeaseStore, indexActiveLeases } from '../../nexus/cell-writer-lease.js';
import { unassignItem } from '../../release-loop/checklist.js';
import { prNamesCell } from '../../steward/space/cell-wait.js';
import { handsUnknown, type WorkerCensus } from '../../worker/census.js';
import { isLiveWorker } from '../../worker/profile.js';
import { liveSeatRoles, seatRuleOf } from '../seat-area/index.js';
import type { WorkNextContext } from './board-walk-live.js';
import { declaresCell, hasCoordinatorAuthority, liveWriter } from './index.js';
import { canonSeat } from './seat-wip.js';

export interface OwnerRelease {
  cell: string;
  seat: string;
  release(): boolean;
}

const prefix = 'absent-owner:';

export function staleOwners(ctx: WorkNextContext, root: string, version: string, census: WorkerCensus,
  marks: Record<string, string>, asking: ReadonlySet<string>): OwnerRelease[] {
  const roles = liveSeatRoles();
  const { policy } = ctx.pull;
  if (handsUnknown(census)) {
    // An unreadable hand pool breaks the policy's continuous absence window.
    for (const key of Object.keys(marks)) if (key.startsWith(prefix)) delete marks[key];
    return [];
  }
  if (roles.error || ctx.pull.error) return [];
  const grace = (policy.absentOwnerGraceMin ?? policy.writerLeaseMin) * 60_000;
  const cutoff = ctx.now - grace;
  const present = new Set([...asking, ...census.unobserved.map(u => u.seat)].map(canonSeat));
  for (const p of census.profiles) {
    if (p.seat && (isLiveWorker(p) || (p.heartbeatAt !== null && p.heartbeatAt >= cutoff))) present.add(canonSeat(p.seat));
  }
  const tracking = new Set<string>();
  const candidates = ctx.cells(version).flatMap(cell => {
    if (cell.status !== 'yellow' || !cell.owner) return [];
    const seat = canonSeat(cell.owner.split('/')[0]!.trim().toUpperCase());
    if (present.has(seat) || policy.ownership?.supervisorSeats.includes(seat)
      || hasCoordinatorAuthority(ctx.ladder.depthOf(seat), policy)) return [];
    // Unknown labels default to pool hands for routing. Releasing needs an explicit hand rule.
    const role = seatRuleOf(seat, roles.policy);
    if (role.key === 'default' || role.rule.kind !== 'hand' || !role.rule.pool) return [];
    const key = prefix + seat;
    tracking.add(key);
    const since = Date.parse(marks[key] ?? '');
    if (!Number.isFinite(since) || since > ctx.now) marks[key] = new Date(ctx.now).toISOString();
    if (!(since < cutoff) || !(Date.parse(cell.updatedAt) < cutoff) ||
      liveWriter(cell, { nowMs: ctx.now }, policy)) return [];
    return [{ cell, seat, owner: cell.owner }];
  });
  for (const key of Object.keys(marks)) if (key.startsWith(prefix) && !tracking.has(key)) delete marks[key];
  if (!candidates.length) return [];

  // The bounded snapshot throws on stale/incomplete input. Protect drafts and unsigned PRs too.
  const fresh = ctx.openPrs().filter(pr => !(Date.parse(pr.updatedAt) < cutoff));
  const store = fileLeaseStore(cellWriterLeasePath(root));
  const held = indexActiveLeases(store.read(), ctx.now);
  return candidates.flatMap(({ cell, seat, owner }) => {
    if (held(version, cell.id)) return [];
    const refs = new Set([parseRepairPrNumber(cell.id), ...evidencePrNumbers(cell.evidence)]);
    if (fresh.some(pr => refs.has(pr.number) || prNamesCell(pr, cell.id) || declaresCell(pr.body, cell.id))) return [];
    return [{
      cell: cell.id, seat,
      release() {
        if (indexActiveLeases(store.read(), ctx.now)(version, cell.id)) return false;
        return unassignItem(version, cell.id, {
          actor: 'DSP', reason: 'owner-dead-lease', expectedYellow: { owner, updatedAt: cell.updatedAt },
        }).outcome === 'unassigned';
      },
    }];
  });
}
