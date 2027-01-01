import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { hostObservation, liveHostHealthTick, loadHostObservationPolicy, recordHostObservations } from '../../../kit/host-liveness/observations.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Process lifecycle (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd):
// n/a; this scene changes ledger/mail handoff only and starts no host processes.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-HOST-FAILURE-TO-HEAL-PROOF',
  title: 'Reconciled host failure reaches HEAL once without a software repair or CEO mail',
  async run(ctx) {
    const root = ctx.universeRoot, ledgerPath = join(root, 'world.jsonl');
    const policy = loadHostObservationPolicy(), now = new Date();
    const host = `synthetic-failed-${ctx.seed}`, healthy = `synthetic-ready-${ctx.seed}`;
    const maintenance = `synthetic-maintenance-${ctx.seed}`;
    const unclassified = `synthetic-unclassified-${ctx.seed}`;
    for (const name of [host, healthy, maintenance, unclassified]) {
      const added = writeHost({ op: 'add', host: name, by: 'GUARDIAN', reason: 'Synthetic fixture', addTags: ['role:test'],
        health: name === maintenance ? policy.downHealth : policy.readyHealth }, { ledgerPath, now });
      if (added.result !== 'applied') return simWorldFailure('Could not seed synthetic host');
    }
    const reconcileDir = join(root, 'host-registry', 'reconcile');
    mkdirSync(reconcileDir, { recursive: true });
    writeFileSync(join(reconcileDir, 'last.json'), JSON.stringify({
      at: now.toISOString(),
      measured: ['aws'],
      unavailable: [],
      matches: [{ host, provider: 'aws', state: 'stopped' }],
    }));
    const failure = (at: Date) => hostObservation({ host, signal: 'ssh', ok: false,
      source: 'sim:transport', by: 'GUARDIAN', at: at.toISOString(), detail: 'class=ssh-refused' });
    const selfProbeFailure = (at: Date) => hostObservation({ host, signal: 'ssh', ok: false,
      source: 'guardian:self-probe', by: 'GUARDIAN', at: at.toISOString(), detail: 'class=ssh-refused alt=lan-fail(192.168.1.9)' });
    recordHostObservations(Array.from({ length: policy.downAfterConsecutiveFail }, (_, i) =>
      failure(new Date(now.getTime() - (policy.downAfterConsecutiveFail - i) * policy.probeTimeoutSec * 1000))), ledgerPath);
    const tick = () => liveHostHealthTick(now, { ledgerPath, stateRoot: root, leases: [],
      probe: name => name === host ? [selfProbeFailure(now)] : [],
      gateway: () => 'absent',
    });
    const first = tick(), second = tick();
    const rows = failures(root), row = rows[0];
    const store = openMsgStore(join(root, 'msg', 'messages.db'));
    let checks: Record<string, boolean>;
    try {
      checks = {
        reconciled: first.applied.some(t => t.host === host && t.to === policy.downHealth),
        classified: first.downAging?.some(d => d.host === host && d.class === 'ssh-refused') === true,
        handedOff: rows.length === 1 && row?.kind === 'host' && row.ref === host && row.owner === 'HEAL' && row.status === 'routed',
        evidence: JSON.parse(row?.evidence ?? '{}').class === 'ssh-refused',
        deduped: row?.count === 1 && first.healHandoffs?.[0]?.id === row.id && second.healHandoffs?.[0]?.id === row.id,
        oneMail: store.list('HEAL').length === 1 && store.list('HEAL')[0]?.body.includes(row?.id ?? 'missing') === true,
        noSoftwareRepair: !row?.goalId && !row?.cell && store.list('RECOVERY').length === 0,
        noCeoNoise: store.list('CEO').length === 0,
      };
    } finally { store.close(); }
    // A transport observer need not know the SSH class; the reconciler's down transition is sufficient.
    recordHostObservations(Array.from({ length: policy.downAfterConsecutiveFail }, (_, i) => hostObservation({
      host: unclassified, signal: 'push', ok: false, rc: 128, source: 'sim:transport', by: 'GUARDIAN',
      at: new Date(now.getTime() - (policy.downAfterConsecutiveFail - i) * policy.probeTimeoutSec * 1000).toISOString(),
    })), ledgerPath);
    const third = tick();
    checks.unclassified = third.applied.some(t => t.host === unclassified && t.to === policy.downHealth)
      && failures(root).some(r => r.ref === unclassified && r.owner === 'HEAL' && r.status === 'routed');
    // A second actual ready → down transition still counts, even while the first repair is open.
    const next = new Date(now.getTime() + (policy.downAfterConsecutiveFail + 1) * policy.probeTimeoutSec * 1000);
    const restored = writeHost({ op: 'set', host, by: 'GUARDIAN', reason: 'Synthetic recovery',
      health: policy.readyHealth }, { ledgerPath, now });
    recordHostObservations(Array.from({ length: policy.downAfterConsecutiveFail }, (_, i) =>
      failure(new Date(next.getTime() - i * policy.probeTimeoutSec * 1000))), ledgerPath);
    const again = liveHostHealthTick(next, { ledgerPath, stateRoot: root, leases: [], probe: () => [] });
    checks.recurrence = restored.result === 'applied' && again.applied.some(t => t.host === host && t.to === policy.downHealth)
      && failures(root).some(r => r.id === row?.id && r.count === 2);
    ctx.recorder.event('host-failure-to-heal', { checks, first, second, third, rows });
    const failed = Object.keys(checks).filter(k => !checks[k]);
    return failed.length ? simWorldFailure('Host failure handoff failed: ' + failed.join(', ')) : { ok: true };
  },
}];
