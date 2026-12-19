import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadLeases, saveLeases, type Lease } from '../../../res-graphs/burst.js';
import { keepLease } from '../../../res-graphs/keep-lease.js';
import { judgeRoster, loadVmRosterPolicy, type VmRow } from '../../../res-graphs/vm-roster.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LEASE-KEEP-FROM-ACTIVE-MANUAL-PROOF',
  title: 'Keep a running manual VM in place without idle stop or manual renewal',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'res');
    mkdirSync(root, { recursive: true });
    const ledger = resourceLedgerPath(ctx.universeRoot);
    const policy = loadVmRosterPolicy(), manual = policy.manualStart;
    const now = new Date('2026-12-19T03:00:00Z');
    const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000).toISOString();
    const host = `sim-${ctx.seed}`, startedAt = at(1 - manual.leaseTtlMin);
    const lease: Lease = { host, id: `L-${host}-original`, state: 'active', adopted: true, budgetUsd: null,
      requestedAt: startedAt, startedAt, endsAt: at(1), ttlMin: manual.leaseTtlMin,
      requester: manual.requester, reason: `${manual.reasonPrefix} hand work` };
    const vm: VmRow = { host, provider: 'sim', name: host, type: 'sim', status: 'running',
      inMap: true, protect: false, hourlyUsd: 1 };
    const judge = (busy: boolean, time = now) => judgeRoster([{ ...vm, busy, jobBusy: busy }], loadLeases(root),
      { [host]: { idleSince: at(-policy.idleMin) } }, policy, time).map(d => `${d.act}:${d.kind}`);
    const justification = { workKind: 'review', spotUnfitReason: 'two interrupted runs', reviewDate: '2026-12-21' };
    const input = { host, until: at(1440), requester: 'operator', reason: 'review window', ...justification };

    saveLeases(root, [lease]);
    const before = [judge(false), judge(true)];
    keepLease(root, ledger, input, now);
    const rows = loadLeases(root), kept = rows[0]!;
    const after = [judge(false), judge(false, new Date(at(2))), judge(true, new Date(at(1439)))];
    const actor = foldWorld(readResourceLedger(ledger), now).actors.find(a => a.host === host);
    const receipts = readFileSync(join(root, 'receipts.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));

    // A conflicting owner must still veto the operation even with a manual row present.
    const other = { ...lease, id: `L-${host}-other`, reason: 'reserved work' };
    saveLeases(root, [lease, other]);
    let refusal = '';
    try { keepLease(root, ledger, input, now); } catch (error) { refusal = (error as Error).message; }
    const seen = {
      before, after, rows: rows.length, id: kept.id, state: kept.state, startedAt: kept.startedAt,
      reason: kept.reason, requester: kept.requester, endsAt: kept.endsAt, ttlMin: kept.ttlMin,
      receipts: receipts.map(r => [r.kind, r.from, r.lease]), world: [actor?.meta.keepLease, actor?.meta.justification],
      refusal, unchanged: loadLeases(root).map(l => l.reason),
    };
    ctx.recorder.event('manual-lease-keep', seen);
    const want = {
      before: [['stop:idle'], ['lease:manual-renew']], after: [['none:keep'], ['none:keep'], ['none:busy']],
      rows: 1, id: lease.id, state: 'active', startedAt, reason: `${policy.keepReasonPrefix} ${input.reason}`,
      requester: input.requester, endsAt: input.until, ttlMin: manual.leaseTtlMin + 1439,
      receipts: [['lease-converted', 'manual-start', lease.id]], world: [lease.id, justification],
      refusal: `keep refused: ${host} has a live active lease ${other.id} (reserved work) — stop it first`,
      unchanged: [lease.reason, other.reason],
    };
    return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true }
      : { ok: false, reason: 'manual lease conversion', diff: JSON.stringify({ seen, want }) };
  },
}];
