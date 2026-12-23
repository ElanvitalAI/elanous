import { readResourceLedgerShared, resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { foldWorld } from '../resource-ledger/world-registry.js';
import { kstDay } from './vm-roster.js';

export type FixedEvidence = { workKind: string; spotUnfitReason: string; reviewDate: string; majorReason?: string };

export function fixedEvidence(root: string, now: Date) {
  const rows = new Map<string, FixedEvidence>();
  for (const a of foldWorld(readResourceLedgerShared(resourceLedgerPath(root)), now).actors) {
    if (!['host', 'vm'].includes(a.kind) || a.meta.preemptible || a.meta.market === 'spot' || a.meta.kind === 'service'
      || ['removed', 'retired'].includes(String(a.meta.registryState))) continue;
    const j = a.meta.justification as FixedEvidence | undefined;
    if (j) rows.set(a.host ?? a.id.replace(/^(host|vm):/u, ''), j);
  }
  return rows;
}

export function fixedApproved(j: FixedEvidence | undefined, now: Date, additional: boolean) {
  if (!j || typeof j.workKind !== 'string' || !j.workKind.trim() || typeof j.spotUnfitReason !== 'string'
    || !j.spotUnfitReason.trim() || typeof j.reviewDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(j.reviewDate)) return false;
  const due = new Date(j.reviewDate);
  return Number.isFinite(+due) && due.toISOString().slice(0, 10) === j.reviewDate && j.reviewDate > kstDay(now)
    && (!additional || (typeof j.majorReason === 'string' && !!j.majorReason.trim()));
}
