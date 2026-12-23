import { agentKept, readyHoldOf, type TriagePr, type PrTriagePolicy } from './index.js';
import { fleetProtections, type FleetFacts, type FleetPr, type FleetTriagePolicy } from './fleet-triage.js';
import { security4Hits } from '../../judge-butler/done-when.js';

// Only an explicit, unambiguous declaration can identify a shipped cell.
export function cleanupCell(p: TriagePr): string | undefined {
  const title = /\(([A-Z][A-Z0-9_-]*-[A-Z0-9_-]+)\)\s*$/.exec(p.title)?.[1];
  const lines = (p.body ?? '').split(/\r?\n/).filter(l => /^\s*(?:칸|Cell):/i.test(l));
  const body = lines.length === 1 && /^\s*(?:칸|Cell):\s*([A-Z][A-Z0-9_-]*-[A-Z0-9_-]+)\s*$/.exec(lines[0]!)?.[1];
  if (lines.length && (!body || (title && title !== body))) return;
  const id = title || body || p.cell?.id;
  if (id && (!p.cell || p.cell.id === id) && /^[A-Z][A-Z0-9_-]*-[A-Z0-9_-]+$/.test(id)) return id;
}

export function staleRed(p: TriagePr, now: number, hours: number): boolean {
  const last = Math.max(p.headAt?.at ?? NaN, p.updatedAt ? Date.parse(p.updatedAt) : NaN, p.redAt ?? NaN);
  return !!p.sameHeadRed && !p.green && now - last >= hours * 3_600_000;
}

export type Cleanup = { action: 'close' | 'recover' | 'rebase'; why: string };

export function cleanupOf(p: TriagePr, f: FleetPr, fact: FleetFacts | undefined, policy: PrTriagePolicy,
  fleet: FleetTriagePolicy, now: number, hours: number): Cleanup | undefined {
  if (fact?.head !== p.head || f.crossRepo || f.landRepairOpen || p.cell === undefined || p.held ||
      p.reviewFail !== false || readyHoldOf(p, policy) || p.labels.some(l => /security|sec-?4/i.test(l)) ||
      p.landRefusals.some(c => ['security-finding', 'review-fail', 'review-required'].includes(c)) ||
      p.redSteps.some(s => /security/i.test(s)) || security4Hits(p.files ?? []).length ||
      policy.keepTitleMarkers.some(m => p.title.toLowerCase().includes(m)) ||
      (p.labels.some(l => policy.keepLabels.includes(l)) && !agentKept(p, policy))) return;
  if (fleetProtections({ ...f, triageCls: 'wait' }, fleet, policy.closeCellStatuses).hard.length) return;
  // TRIAGE-CLOSE-NEEDS-GIT-PROOF: a landed cell or a registered scene names the same work, it does not prove it: a live PR of the same
  // cell that only shares files stays open. Close only when git shows the change in main (same patch, or merge = main).
  if ((fact.patchIdInMain || fact.inMain) && fact.landed && (!fact.landed.startsWith('cell ') || fact.landed === 'cell ' + cleanupCell(p)))
    return { action: 'close', why: 'Already on main: ' + fact.landed };
  if (staleRed(p, now, hours))
    return { action: 'recover', why: 'Same-head RED with no activity for at least ' + hours + ' hours' };
  if (fact.conflict && !fact.patchIdInMain && !fact.inMain) return { action: 'rebase', why: 'Rebase repair requested: conflict with main' };
}
