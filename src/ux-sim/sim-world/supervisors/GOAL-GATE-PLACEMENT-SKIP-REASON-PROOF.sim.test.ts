import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatchRoom, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { recordSlotCapacityPolicy, recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';

test.each(['room-0', 'overloaded'] as const)('placement retains %s and readiness exclusions', reason => {
  const root = mkdtempSync('/tmp/placement-skips-');
  const ledger = join(root, 'world.jsonl');
  const env = { RESOURCE_FACTS_LEDGER: ledger, RESOURCE_FACTS_POLICY: join(root, 'policy.json'), ELANOUS_STATE_DIR: root };
  const saved = Object.keys(env).map(k => [k, process.env[k]] as const);
  Object.assign(process.env, env);
  try {
    // Remove seeded gate roles so only the three synthetic actors enter the lane.
    writeFileSync(env.RESOURCE_FACTS_POLICY, JSON.stringify({ hosts: Object.fromEntries(DEFAULT_HOSTS.map(h => [h.host, { roles: [] }])) }));
    const now = Date.now(), at = new Date(now).toISOString();
    const hosts = ['full', 'offline', 'available'];
    for (const host of hosts) recordWorldEvents([{ event: 'world-actor', at, by: 'loop:guardian',
      actor: { id: 'host:' + host, host, kind: 'host', mode: 'owner', registered: true, owner: 'RES',
        meta: { roles: ['gate'], health: host === 'offline' ? 'unhealthy' : 'healthy', registryHealth: 'ready',
          ncpu: 32, load1: host === 'full' && reason === 'overloaded' ? 64 : 1, memAvailGb: 123, factsAt: at } } }], ledger);
    if (reason === 'room-0') recordSlotCapacityPolicy({ kind: 'host', host: 'full', capacity: 0 }, new Date(now), ledger); // 출처: #48559 GATE-PLACEMENT-SKIP-REASON C1 · synthetic zero-room host
    resetResourceFactsCache();
    const store = liveDeskStore(root), kinds = loadJobKinds();
    const { job } = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '42', head: 'a'.repeat(40) } }, now);
    const report = dispatchOnce(store, kinds, { ...liveDispatchRoom(root, now, store), laneCap: () => null,
      nowMs: now, runnerHost: 'caller', alive: () => true, kill() {}, launch: () => 1 });
    expect(report.launched.map(j => j.host)).toEqual(['available']);
    const row = readFileSync(join(root, 'gate-desk/events.jsonl'), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line)).find(e => e.ev === 'placement' && e.key === job.key);
    // A capacity row exhausted by held slots is reported as lease-held (TEST-RUN-ROOM-UNDER-HAND-LEASES).
    const skipReason = reason === 'room-0' ? 'lease-held' : reason;
    expect(row.skipped).toEqual({ full: skipReason, offline: 'not-ready' });
    expect(row.skipReasonCounts).toEqual({ [skipReason]: 1, 'not-ready': 1 });

    const events: Record<string, unknown>[] = [];
    const place = gatePlacement(now, { event: event => events.push(event) });
    const candidates = [{ host: 'full' }, { host: 'available' }];
    expect(place({ kind: 'heavy-remote', purpose: 'full-gate', candidates })).toEqual(['available']);
    expect(events[0]).toMatchObject({ skipped: { full: reason, offline: 'not-ready' }, skipReasonCounts: { [reason]: 1, 'not-ready': 1 } });
    expect(place({ kind: 'pregate-light', purpose: 'pregate', candidates, allows: () => false })).toEqual([]);
    expect(events[1]?.skipReasonCounts).toEqual({ 'tag-mismatch': 2 });
  } finally {
    for (const [k, v] of saved) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    resetResourceFactsCache();
    rmSync(root, { recursive: true, force: true });
  }
});
