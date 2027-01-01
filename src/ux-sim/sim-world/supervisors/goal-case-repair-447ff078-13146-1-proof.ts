import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { liveDispatchRoom, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { resolveGateRemoteSettings } from '../../../self-implement/gate-remote.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-447FF078-13146-1-PROOF',
  title: 'Closed hosts retain their waiting reasons',
  async run(ctx) {
    const now = 1_700_000_000_000, kinds = loadJobKinds(), store = fileDeskStore(join(ctx.universeRoot, 'desk'), () => now);
    for (let i = 0; i < 4; i++) {
      const job = submit(store, kinds, { kind: 'e4-evidence', by: 'sim', params: { cell: `running-${i}`, version: 'sim', build: 'sim' } }, now).job;
      store.write({ ...job, status: 'running', host: 'host-a', startedAt: new Date(now).toISOString() });
    }
    const queued = submit(store, kinds, { kind: 'e4-evidence', by: 'sim', params: { cell: 'waiting', version: 'sim', build: 'sim' } }, now).job;
    const facts = ['host-a', 'host-b'].map(host => ({ host, hq: false, roles: ['hand'] as const, paid: false, paidApproved: false, health: 'healthy' as const, priority: 0, load1: 0, ncpu: 16, loadAt: new Date(now).toISOString(), note: null, source: 'default' as const, tags: [], readiness: { verdict: 'ready' as const, at: new Date(now).toISOString(), failed: [] }, capability: { userns: { ok: true, at: new Date(now).toISOString(), last_pass: new Date(now).toISOString(), probe: 'probeUserns', detail: 'passed' } } }));
    const capacity = liveDispatchRoom(ctx.universeRoot, now, store, {
      laneHosts: [
        { host: 'host-a', ok: true, why: '', capacity: null, active: 0, load1: 0, ncpu: 16 },
        { host: 'host-b', ok: true, why: '', capacity: null, active: 0, load1: 99, ncpu: 4 },
      ], facts, settings: { ...resolveGateRemoteSettings(undefined), hostCaps: { 'host-a': 4, 'host-b': 4 } },
    });
    const observed = capacity.room('test-run');
    let launches = 0;
    const result = dispatchOnce(store, kinds, { ...capacity, nowMs: now, runnerHost: 'hq', registryHosts: () => new Set(['host-a', 'host-b', 'host-c']), launch: () => { launches++; return 1; }, alive: () => true, kill: () => {} });
    const why = result.waiting?.find(w => w.key === queued.key)?.why;
    ctx.recorder.event('closed-host-wait', { why, launches, observed, status: store.read(queued.key)?.status });
    if (launches !== 0 || result.launched.length !== 0 || store.read(queued.key)?.status !== 'queued') return { ok: false, diff: 'waiting job launched or was lost' };
    if (why !== 'room-0, host-a busy (4 slots; 4/4 used), host-b overloaded, host-c seats unread, no seat available') return { ok: false, diff: `incorrect waiting reason: ${why}; room: ${JSON.stringify(observed)}` };
    const closed = capacity.roomClosed('test-run');
    if (closed['host-b'] !== 'overloaded' || capacity.roomZero('test-run').overloaded !== 1 || observed.some(h => h.host === 'host-b')) return { ok: false, diff: `overloaded host was not closed: ${JSON.stringify(closed)}` };
    return { ok: true };
  },
}];
