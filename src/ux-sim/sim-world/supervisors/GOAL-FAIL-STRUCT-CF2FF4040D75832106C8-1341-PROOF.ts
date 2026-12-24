import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { hostObservation, liveHostHealthTick, loadHostObservationPolicy, recordHostObservations } from '../../../kit/host-liveness/observations.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// No process lifecycle. Only the network boundary is synthetic.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-CF2FF4040D75832106C8-1341-PROOF',
  title: 'Loss of a worker and persistent timeouts create one owned incident per worker',
  async run(ctx) {
    const root = ctx.universeRoot, ledgerPath = join(root, 'world.jsonl');
    const policy = loadHostObservationPolicy(), now = new Date();
    const [lost, stale, service, retired] = ['lost', 'stale', 'service', 'retired'].map(k => `sim-${k}-${ctx.seed}`) as [string, string, string, string];
    for (const host of [lost, stale, service, retired]) {
      const args = { host, by: 'GUARDIAN', reason: 'synthetic transport fixture' };
      const added = writeHost({ ...args, op: 'add', addTags: [host === service ? 'role:service' : 'role:test'],
        health: host === lost ? policy.readyHealth : policy.downHealth }, { ledgerPath, now });
      if (added.result !== 'applied') return simWorldFailure(JSON.stringify(added));
      if (host === retired && writeHost({ ...args, op: 'retire' }, { ledgerPath, now }).result !== 'applied')
        return simWorldFailure('retirement refused');
    }
    const timeout = (host: string, at: Date) => hostObservation({ host, at: at.toISOString(), by: 'GUARDIAN',
      source: 'sim:transport', signal: 'ssh', ok: false, detail: host === lost ? 'class=timeout' : 'class=unknown timeout' });
    recordHostObservations([lost, stale, service, retired].flatMap(host =>
      Array.from({ length: policy.downAfterConsecutiveFail }, (_, i) =>
        timeout(host, new Date(now.getTime() - (policy.downAfterConsecutiveFail - i) * policy.probeTimeoutSec * 1000)))), ledgerPath);
    const tick = (at: Date) => liveHostHealthTick(at, { ledgerPath, stateRoot: root, leases: [],
      probe: host => [timeout(host, at)] });
    const first = tick(now);
    const journal = () => readFileSync(join(root, 'failure-inbox.jsonl'), 'utf8');
    const initial = journal();
    const later = tick(new Date(now.getTime() + (policy.silentDownRedMin + 1) * 60_000));
    const rows = failures(root), store = openMsgStore(join(root, 'msg', 'messages.db'));
    try {
      const checks = {
        lost: first.applied.some(t => t.host === lost && t.to === policy.downHealth),
        aged: later.downAging?.some(d => d.host === stale && d.red && d.class === 'unknown'),
        scoped: rows.length === 2 && [lost, stale].every(h => rows.some(r => r.ref === h)),
        owned: rows.every(r => r.owner === 'HEAL' && r.status === 'routed' && r.count === 1),
        stable: journal() === initial,
        mail: store.list('HEAL').length === 2,
        retired: !later.probed.includes(retired),
      };
      ctx.recorder.event('transport-outage', { checks, rows });
      const failed = Object.keys(checks).filter(k => !checks[k as keyof typeof checks]);
      return failed.length ? simWorldFailure('Transport regression ' + failed.join(', ')) : { ok: true };
    } finally { store.close(); }
  },
}];
