import { bodyCost, bodyCostPolicy, bodyRoom } from '../../../resource-ledger/body-cost.js';
import { bodyCostRecorder } from '../../../resource-ledger/body-cost-recorder.js';
import { resourceLedgerPath, readResourceLedger, requestSlotLease, slotLeaseRecords, recordSlotCapacityPolicy } from '../../../resource-ledger/resource-ledger.js';
import { capacityWaste } from '../../../resource-ledger/body-capacity-waste.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import type { SimWorldScenario } from '../types.js';
const epoch = Date.parse('2026-12-22T00:00:00Z');
export async function replayBodyCost(root: string, edge: 'measured' | 'stale' | 'oom' | 'waste') {
  const path = resourceLedgerPath(root), host = { freeGib: 62, freeCores: 32 };
  const read = (now = epoch) => bodyCost('codex', 'implement', 'linux', { path, now });
  const baseline = bodyRoom(read(), host);
  const complete = (id: string, gib: number, outcome: 'completed' | 'oom' = 'completed') => {
    let now = epoch - 1000;
    const meter = bodyCostRecorder({ id, kind: 'codex', verb: 'implement', platform: 'linux', brain: 'fixture',
      hostClass: 'fixture', coverage: 'cgroup' }, { path, now: () => now });
    meter.observe({ gib, cpuSeconds: 0, scratchGib: 0 }); now = epoch;
    meter.observe({ gib, cpuSeconds: .5, scratchGib: .1 }); meter.end(outcome); meter.end(outcome);
  };
  complete('first', .3);
  const sparse = read();
  if (sparse.source !== 'estimated' || bodyRoom(sparse, host) !== baseline) return false;
  for (let i = 1; i < 20; i++) complete(`mission-${i}`, .3 + i * 1.5 / 19);
  const measured = read(), room = bodyRoom(measured, host);
  const expectedP95 = .3 + 18 * 1.5 / 19;
  if (measured.buckets[0]?.peakGib.p95 !== expectedP95 || measured.gib !== expectedP95 * measured.margin) return false;
  if (measured.source !== 'measured' || room <= baseline || measured.samples !== 20
    || readResourceLedger(path).filter(e => e.event === 'body-cost').length !== 20) return false;
  if (edge === 'stale') {
    const stale = read(epoch + bodyCostPolicy().fresh_ms + 1);
    return stale.source === 'estimated' && bodyRoom(stale, host) === baseline;
  }
  if (edge === 'oom') {
    recordSlotCapacityPolicy({ kind: 'host', host: 'fixture', capacity: 1 }, new Date(epoch), path);
    const lease = requestSlotLease({ requestId: 'running', kind: 'host', host: 'fixture', runId: 'running', consumer: 'fixture', purpose: 'work', ttlMs: 60000, env: { imageFresh: true, namespace: 'fixture', providersAvailable: 1 } },
      { path, now: new Date(epoch), policy: { capacity: 1, writtenBy: 'RES' } });
    if (lease.status !== 'granted') return false;
    complete('oom', 20, 'oom'); complete('oom', .3); const spiked = read();
    return spiked.gib === 25 && bodyRoom(spiked, host) < room && spiked.lastFailure?.id === 'oom'
      && slotLeaseRecords(readResourceLedger(path)).some(r => r.leaseId === lease.leaseId && r.state === 'active');
  }
  if (edge === 'waste') {
    const key = 'stage-slots.yaml#stages.fleet-impl.ceiling', initial = opsNumber(key, root);
    const rows = Array.from({ length: 11 }, (_, i) => ({ at: epoch - 600000 + i * 60000, waiting: 1010,
      usedRatio: .1, freeGib: 62, freeCores: 32, room: initial + 10, limit: initial }));
    const first = await capacityWaste(rows, { stateRoot: root, now: epoch });
    const replay = await capacityWaste(rows, { stateRoot: root, now: epoch });
    return first.acted === true && first.binding === key && opsNumber(key, root) === initial + 1
      && replay.acted === false && first.kpi.idleGib === 62;
  }
  return measured.gib > 1.8 && measured.gib < 3;
}
export const simWorldScenarios: readonly SimWorldScenario[] = (['measured', 'stale', 'oom', 'waste'] as const).map(edge => ({
  id: edge === 'measured' ? 'GOAL-BODY-COST-MEASURED-LEDGER-PROOF' : `BODY-COST-${edge.toUpperCase()}`,
  title: `Body cost ledger: ${edge}`,
  async run(ctx) {
    const ok = await replayBodyCost(ctx.universeRoot, edge);
    ctx.recorder.event('body-cost.proof', { edge, ok });
    return ok ? { ok: true as const } : { ok: false as const, diff: `body-cost ${edge} failed` };
  },
}));
