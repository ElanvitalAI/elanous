// ONDEMAND-KEEP-LEASE-DOOR (12-19 · aws2 / ONDEMAND-VM-1 intake) — the one door that keeps a fixed on-demand host on purpose.
// Before: `eln res lease adopt` sent a host outside the burst pool to the vm-lease path (its stop = resource-group DELETE), the
// guardian only wrote manual-start leases (240 min · stop after 30 min idle), and nothing wrote the world host
// meta.justification {workKind · spotUnfitReason · reviewDate} the daily on-demand review reads (only a kpi string).
// keepLease writes both in one step:
//   · a burst-ledger lease whose reason starts with the vm-roster keep prefix (`keep:`) — vm-roster judges it «keep» while it
//     lasts and, once it expires, stops the VM through its own stop actuator (cloud-vm stop · never a delete) · no rail permit
//     and no burst-host row (it is not burst capacity)
//   · a world-actor row for the host: meta.justification ⊕ alwaysOn — the guardian's daily world-on-demand-review reads it
//     (keep until reviewDate · drain-proposal after)
// Extend keep leases or convert roster manual starts in place · any other live lease refuses (that lease's owner decides).
import { loadLeases, mintLeaseId, receipt, saveLeases, type Lease } from './burst.js';
import { kstDay, loadVmRosterPolicy } from './vm-roster.js';
import { readResourceLedger, recordWorldEvents } from '../resource-ledger/resource-ledger.js';
import { foldWorld } from '../resource-ledger/world-registry.js';

export interface KeepLeaseInput {
  host: string; until: string; reason: string; requester: string;
  workKind: string; spotUnfitReason: string; reviewDate: string;
}
export type KeepLeaseResult = { lease: Lease; extended: boolean; actorId: string; justification: { workKind: string; spotUnfitReason: string; reviewDate: string } };

const LIVE = ['requested', 'active', 'draining'];

export function keepLease(root: string, ledgerPath: string, input: KeepLeaseInput, now: Date,
  keepPrefix?: string): KeepLeaseResult {
  const host = input.host.trim();
  if (!/^[a-zA-Z0-9][\w.-]{0,62}$/u.test(host)) throw new Error('keep refused: host name');
  const end = Date.parse(input.until);
  if (!/^\d{4}-\d{2}-\d{2}T/u.test(input.until) || Number.isNaN(end) || end <= now.getTime()) throw new Error('keep refused: --until must be an ISO time after now');
  const reason = input.reason.trim(), workKind = input.workKind.trim(), spotUnfitReason = input.spotUnfitReason.trim();
  if (!reason) throw new Error('keep refused: --reason is required');
  if (!workKind || !spotUnfitReason) throw new Error('keep refused: --work-kind and --spot-unfit (measured) are required');
  const rd = input.reviewDate;
  const parsed = /^\d{4}-\d{2}-\d{2}$/u.test(rd) ? new Date(`${rd}T00:00:00Z`) : null;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== rd) throw new Error('keep refused: --review-date YYYY-MM-DD');
  if (rd <= kstDay(now)) throw new Error('keep refused: --review-date must be after today (KST) — a due review is a drain proposal');

  const policy = loadVmRosterPolicy();
  keepPrefix ??= policy.keepReasonPrefix;
  const leases = loadLeases(root);
  const live = leases.filter(l => l.host === host && !l.local && LIVE.includes(l.state));
  const manual = (l: Lease) => String(l.reason ?? '').startsWith(policy.manualStart.reasonPrefix);
  const other = live.find(l => !manual(l) && !String(l.reason ?? '').startsWith(keepPrefix));
  if (other) throw new Error(`keep refused: ${host} has a live ${other.state} lease ${other.id} (${String(other.reason ?? '').slice(0, 40)}) — stop it first`);
  const endsAt = new Date(end).toISOString();
  const keep = live.find(manual) ?? live[0];
  let lease: Lease, extended = false;
  if (keep) {
    const converting = manual(keep);
    keep.endsAt = endsAt; keep.reason = `${keepPrefix} ${reason}`; keep.requester = input.requester;
    keep.ttlMin = Math.round((end - Date.parse(keep.startedAt ?? keep.requestedAt)) / 60_000);
    lease = keep; extended = !converting;
    saveLeases(root, leases);
    const transition = converting ? { kind: 'lease-converted', from: 'manual-start' } : { kind: 'lease-renewed' };
    receipt(root, { ...transition, lease: keep.id, host, endsAt, reason: keep.reason }, now);
  } else {
    lease = { id: mintLeaseId(leases, 'L', host, now), host, ttlMin: Math.round((end - now.getTime()) / 60_000), budgetUsd: null,
      reason: `${keepPrefix} ${reason}`, requester: input.requester, state: 'active', requestedAt: now.toISOString(), startedAt: now.toISOString(),
      endsAt, adopted: true };
    saveLeases(root, [...leases, lease]);
    receipt(root, { kind: 'lease-adopted', lease: lease.id, host, endsAt, reason: lease.reason }, now);
  }

  // the host's existing world actor (a vm row first) carries the justification · none yet → a host row
  const actors = foldWorld(readResourceLedger(ledgerPath), now).actors.filter(a => (a.host ?? a.id.replace(/^(host|vm):/u, '')) === host
    && (a.kind === 'vm' || a.kind === 'host'));
  const actor = actors.find(a => a.kind === 'vm') ?? actors[0];
  const actorId = actor?.id ?? `host:${host}`;
  const justification = { workKind, spotUnfitReason, reviewDate: rd };
  recordWorldEvents([{ event: 'world-actor', at: now.toISOString(), by: input.requester,
    actor: { id: actorId, kind: actor?.kind === 'vm' ? 'vm' : 'host', mode: 'owner', registered: true, host,
      meta: { justification, alwaysOn: true, keepLease: lease.id } } }], ledgerPath);
  return { lease, extended, actorId, justification };
}
