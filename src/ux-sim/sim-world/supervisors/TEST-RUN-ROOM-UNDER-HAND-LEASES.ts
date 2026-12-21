import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { activeHostSlots } from '../../../kit/stage-slots/live.js';
import { reservedTestSlots, testReserveShare } from '../../../kit/stage-slots/test-reserve.js';
import { slotLeaseRecords, type ResourceLedgerEvent } from '../../../resource-ledger/resource-ledger.js';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { laneRoomByHost } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario } from '../types.js';

// Observed incident: 16 eight-core idle spots, 8 hand leases each, 500 queued facts.
export function reserveScene(root: string, share = testReserveShare(), load1: number | undefined = 0.15, released = false) {
  const now = Date.UTC(2026, 11, 21, 18, 13);
  const hosts = Array.from({ length: 16 }, (_, n) => `worker-${n}`);
  const events: ResourceLedgerEvent[] = [];
  for (const host of hosts) for (let slot = 0; slot < 8; slot++) {
    const requestId = `${host}-${slot}`;
    const leaseId = `slot:host:${requestId}`;
    const at = new Date(now - 60_000).toISOString();
    const request = { requestId, kind: 'host' as const, host, runId: requestId, consumer: 'fleet', purpose: 'hand-placement', ttlMs: 3_600_000 };
    events.push({ event: 'lease.requested', at, requestId, request },
      { event: 'lease.granted', at, ...request, leaseId, expiresAt: new Date(now + 3_600_000).toISOString() });
    if (released) events.push({ event: 'lease.released', at, leaseId, reason: 'done' });
  }
  const active = activeHostSlots(events, slotLeaseRecords, now);
  const hands = activeHostSlots(events, slotLeaseRecords, now, true);
  const laneHosts = hosts.map(host => ({ host, ok: true, why: 'ready', capacity: 8, active: active.get(host) ?? 0,
    handActive: hands.get(host) ?? 0, testReserve: reservedTestSlots(['gate', 'hand', 'test', 'test-shard'], 8, share), ncpu: 8, load1 }));
  const skipped: Record<string, string> = {};
  const room = laneRoomByHost(laneHosts, 0.75, 1, () => 8, () => undefined, undefined, skipped, 'test-run');
  const kinds = parseJobKinds(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
  const store = fileDeskStore(root, () => now);
  for (let pr = 1; pr <= 500; pr++) submit(store, kinds, { kind: 'pr-facts', by: 'JUDGE-BUTLER',
    params: { pr: String(pr), head: 'a'.repeat(40), old: 'none', policy: 'sim' } }, now - 101 * 60_000);
  const dispatch = () => dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'control', alive: () => true, kill: () => {},
    launch: () => 7, room: lane => lane === 'test-run' ? room : [], registryHosts: () => new Set(hosts) });
  const first = dispatch();
  const second = dispatch();
  return { first, second, skipped, room, jobs: store.list(), kinds, now };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-TEST-RUN-ROOM-UNDER-HAND-LEASES-PROOF',
  title: 'Idle hand-leased hosts launch facts within their protected test share',
  async run(ctx) {
    const result = reserveScene(ctx.universeRoot);
    ctx.recorder.event('desk.dispatch', { launched: result.first.launched.length, repeated: result.second.launched.length });
    if (result.first.launched.length !== 32 || result.second.launched.length !== 0) throw new Error('Reserved dispatch proof failed');
    return { ok: true };
  },
}];
