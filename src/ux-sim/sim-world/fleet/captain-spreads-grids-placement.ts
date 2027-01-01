// ELAN-ASK-RUN-E49849FA-AC23-4299-B132-83B549B2BD2C-3: placement order and an explicit wait.
import { join } from 'node:path';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { dispatchOnce, fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPTAIN-SPREADS-GRIDS-PLACEMENT',
  title: 'guardian placement prefers local then spot then fixed room and explains waiting',
  async run(ctx) {
    const now = Date.now();
    const at = new Date(now).toISOString();
    const readiness = { verdict: 'ready' as const, at, failed: [], repoLagH: 0,
      passed: ['base', 'work_tree', 'git_identity', 'impl_role', 'worker_identity', 'data_disk', 'repo_fresh', 'relay_status', 'pty_spawn'] };
    const facts = [
      { host: 'fixed', paid: true, paidApproved: true },
      { host: 'spot', paid: true, paidApproved: true, preemptible: true },
      { host: 'local', paid: false, paidApproved: false },
    ].map(f => ({ ...f, roles: ['hand'], hq: false, health: 'healthy', priority: 0, ncpu: 32, loadAt: at, load1: 0,
      memAvailGb: 256, diskFreeMb: 65536, note: null, source: 'ledger', readiness, capability: healMeasurements(readiness, null) }));
    const order = gatePlacement(now, { event() {} }, ctx.universeRoot, { slots: null, facts: facts as never })({
      purpose: 'ta-launch', kind: 'fleet-batch', action: 'fleet-goal', candidates: facts.map(f => ({ host: f.host })),
    });
    ctx.recorder.event('placement-order', { order });
    if (JSON.stringify(order) !== JSON.stringify(['local', 'spot', 'fixed'])) return simWorldFailure(`unexpected placement order: ${JSON.stringify(order)}`);

    const store = fileDeskStore(join(ctx.universeRoot, 'desk'), () => now);
    const kinds = loadJobKinds();
    const job = submit(store, kinds, { kind: 'e4-evidence', by: 'sim', params: { cell: 'waiting', version: 'sim', build: 'sim' } }, now).job;
    const result = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'hq',
      room: () => [{ host: 'host-a', free: 0, slotCap: 4, tags: ['capability:userns'] }],
      registryHosts: () => new Set(['host-a']), launch: () => 1, alive: () => true, kill: () => {} });
    const why = result.waiting?.find(row => row.key === job.key)?.why;
    ctx.recorder.event('no-room', { launched: result.launched, why });
    if (result.launched.length !== 0 || why !== 'host-a: room-0 (available 0, need 1)') return simWorldFailure(`unexpected no-room result: ${JSON.stringify({ launched: result.launched, why })}`);
    return { ok: true as const };
  },
}];
